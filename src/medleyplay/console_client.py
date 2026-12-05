"""Use the existing application API over the selected server's private local socket."""

import contextlib
import http.client
import json
import os
import socket
import stat
import unicodedata
from collections.abc import Iterator
from dataclasses import dataclass
from http import HTTPStatus
from http.cookies import SimpleCookie
from pathlib import Path
from typing import BinaryIO, Final, Literal, override
from urllib.parse import urlencode

from pydantic import JsonValue, TypeAdapter, ValidationError

from medleyplay.download_limits import MAX_DOWNLOAD_BYTES
from medleyplay.host_os.files import OPEN_NOFOLLOW, OPEN_NONBLOCK
from medleyplay.local_runtime import (
    LocalControlError,
    canonical_folder,
    instance_key,
    runtime_dir,
    runtime_directories,
)
from medleyplay.web.console_ingress import (
    CONSOLE_UNAVAILABLE,
    GENERATION_HEADER,
    READY_PATH,
    STOP_PATH,
    console_available,
    console_socket,
    socket_path,
)
from medleyplay.web.deps import SESSION_COOKIE

_JSON: Final = TypeAdapter(JsonValue)
_LIMIT: Final = 8 * 1024 * 1024


def safe_text(text: str) -> str:
    """Keep terminal control characters out of messages read from another process."""
    return "".join(char for char in text if unicodedata.category(char)[0] != "C")


class ConsoleUnavailableError(LocalControlError):
    """The selected instance did not answer on its private socket."""


class ConsoleTargetChangedError(LocalControlError):
    """The socket now belongs to a different run."""


class ConsoleSessionExpiredError(LocalControlError):
    """The Account session is no longer valid for this live server."""


class _Connection(http.client.HTTPConnection):
    def __init__(self, path: Path, *, timeout: float = 5) -> None:
        super().__init__("localhost", timeout=timeout)
        self._path = path

    @override
    def connect(self) -> None:
        if not console_available():
            raise LocalControlError(CONSOLE_UNAVAILABLE)
        stream = socket.socket(socket.AF_UNIX)
        try:
            stream.settimeout(self.timeout)
            stream.connect(str(self._path))
        except OSError:
            stream.close()
            raise
        self.sock = stream


@dataclass(frozen=True)
class Readiness:
    """Identify the live process answering for the selected data directory."""

    pid: int
    version: str
    generation: str | None = None
    host: str | None = None
    port: int | None = None
    background: bool = False
    account_api: bool = True
    stopping: bool = False
    captured: bool = False
    server_id: int | None = None
    name: str | None = None

    def summary(self) -> dict[str, JsonValue]:
        """Report process information without the stop credential."""
        return {
            "id": self.server_id,
            "name": self.name,
            "pid": self.pid,
            "version": self.version,
            "host": self.host,
            "port": self.port,
            "background": self.background,
            "account_api": self.account_api,
            "captured": self.captured or self.background,
            "state": "stopping" if self.stopping else "ready",
        }


class ConsoleClient:
    """Hold only an in-memory Account session for a single local instance."""

    def __init__(self, data_dir: Path, *, server_id: int | None = None) -> None:
        """Select the instance without probing or creating its data directory."""
        self.data_dir = canonical_folder(data_dir)
        self._server_id = server_id
        self._cookie: str | None = None
        self._session_generation: str | None = None

    def ready(self, *, timeout: float = 5) -> Readiness:
        """Check readiness without sending credentials."""
        with self._connect(timeout=timeout) as (_, ready):
            return ready

    @contextlib.contextmanager
    def pinned(self, server_id: int | None) -> Iterator[None]:
        """Check the selected ID on connections opened with a cached session."""
        original = self._server_id
        if server_id is not None:
            self._server_id = server_id
        try:
            yield
        finally:
            self._server_id = original

    @contextlib.contextmanager
    def _connect(self, *, timeout: float = 5) -> Iterator[tuple[_Connection, Readiness]]:
        try:
            connection = _Connection(socket_path(self.data_dir), timeout=timeout)
            with contextlib.closing(connection):
                reply, _ = _request(connection, "GET", READY_PATH)
                ready = _readiness(reply, self.data_dir)
                if connection.sock is None:
                    message = "The selected server closed its console connection."
                    raise ConsoleUnavailableError(message)
                self._verify_target(ready)
                yield connection, ready
        except (OSError, http.client.HTTPException) as error:
            message = "No local console answered for this folder."
            raise ConsoleUnavailableError(message) from error

    def _verify_target(self, ready: Readiness) -> None:
        if self._cookie is not None and self._session_generation != ready.generation:
            message = "The server restarted. Sign in again with server login."
            raise ConsoleSessionExpiredError(message)
        if self._server_id is not None and ready.server_id != self._server_id:
            message = "The selected server ID has changed. Run medleyplay server list."
            raise ConsoleTargetChangedError(message)

    def request_stop(self, generation: str) -> None:
        """Ask the selected generation to shut down, with no account session or signal."""
        with self._connect() as (connection, ready):
            if generation != ready.generation:
                message = "The selected server changed before shutdown. No stop was sent."
                raise LocalControlError(message)
            _request(connection, "POST", STOP_PATH, headers={GENERATION_HEADER: generation})

    def sign_in(self, username: str, password: str) -> JsonValue:
        """Start a session through the usual Account sign-in."""
        self.close()
        with self._connect() as (connection, ready):
            if not ready.account_api:
                message = "Start this server with --console to enable Account operations."
                raise LocalControlError(message)
            result, cookie = _request(
                connection,
                "POST",
                "/api/session",
                json.dumps({"username": username, "password": password}).encode(),
                {"Content-Type": "application/json"},
            )
        self._cookie = cookie
        self._session_generation = ready.generation
        if not cookie:
            message = "The server did not start an Account session."
            raise LocalControlError(message)
        return result

    def close(self) -> None:
        """Sign out this session when possible and forget the token."""
        if self._cookie is not None:
            with contextlib.suppress(LocalControlError):
                self.call("DELETE", "/api/session")
            self._cookie = None
            self._session_generation = None

    def call(self, method: str, path: str, body: JsonValue = None) -> JsonValue:
        """Make one API call; do not retry an uncertain write."""
        headers = self._headers()
        payload = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            payload = json.dumps(body).encode()
        with self._connect() as (connection, _):
            reply, _ = _request(connection, method, path, payload, headers)
            return reply

    def import_audio(self, track: int, file: Path) -> JsonValue:
        """Stream a regular local file into the existing authorized upload route."""
        descriptor = os.open(file, os.O_RDONLY | OPEN_NONBLOCK | OPEN_NOFOLLOW)
        with os.fdopen(descriptor, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_DOWNLOAD_BYTES:
                message = "Choose a non-empty regular audio file at most 1 GiB."
                raise LocalControlError(message)
            headers = self._headers()
            headers["Content-Length"] = str(info.st_size)
            with self._connect() as (connection, _):
                path = f"/api/tracks/{track}/download?{urlencode({'name': file.name})}"
                result, _ = _request(connection, "PUT", path, stream, headers)
                return result

    def downloads(self) -> list[JsonValue]:
        """List active and recently failed download Jobs, with safe server messages."""
        active = self.call("GET", "/api/downloads")
        recent = self.call("GET", "/api/jobs")
        rows: list[JsonValue] = list(active) if isinstance(active, list) else []
        if isinstance(recent, list):
            rows.extend(
                {"job": job}
                for job in recent
                if isinstance(job, dict)
                and job.get("kind") == "download_source"
                and job.get("state") == "failed"
            )
        return rows

    def _headers(self) -> dict[str, str]:
        return {} if self._cookie is None else {"Cookie": f"{SESSION_COOKIE}={self._cookie}"}


def observe(client: ConsoleClient) -> dict[str, JsonValue]:
    """Report one readiness snapshot without assuming a missing socket means stopped."""
    reply: dict[str, JsonValue] = {"schema": 1, "data_dir": str(client.data_dir)}
    try:
        ready = client.ready()
    except ConsoleUnavailableError as error:
        return {**reply, "state": "unavailable", "detail": str(error)}
    return {**reply, **ready.summary()}


def discover() -> list[tuple[Path, Readiness]]:
    """Find live servers that answer from the expected owner-private socket."""
    servers: list[tuple[Path, Readiness]] = []
    for candidate in runtime_directories():
        with contextlib.suppress(OSError, http.client.HTTPException, LocalControlError, ValueError):
            found = _discover_at(candidate)
            if found is not None:
                servers.append(found)
    return sorted(servers, key=lambda row: row[0])


def folder_for_server_id(server_id: int) -> Path:
    """Resolve a live ID without selecting a stale or ambiguous target."""
    matches = [
        path
        for path, ready in discover()
        if ready.generation is not None and ready.server_id == server_id
    ]
    if not matches:
        message = f"No live server has ID {server_id}. Run medleyplay server list."
        raise LocalControlError(message)
    if len(matches) != 1:
        message = f"Server ID {server_id} is ambiguous. Select the data folder instead."
        raise LocalControlError(message)
    return matches[0]


def server_for_name(name: str) -> tuple[Path, int]:
    """Resolve a live name to the folder and ID of one verified run."""
    matches = [
        (path, ready.server_id)
        for path, ready in discover()
        if ready.generation is not None and ready.server_id is not None and ready.name == name
    ]
    if not matches:
        message = f"No live server is named {name!r}. Run medleyplay server list."
        raise LocalControlError(message)
    if len(matches) != 1:
        message = f"The live server name {name!r} is ambiguous. Select the server by ID instead."
        raise LocalControlError(message)
    return matches[0]


def _discover_at(candidate: Path) -> tuple[Path, Readiness] | None:
    with contextlib.closing(_Connection(console_socket(candidate), timeout=0.25)) as connection:
        reply, _ = _request(connection, "GET", READY_PATH)
    if not isinstance(reply, dict) or not isinstance(path := reply.get("data_dir"), str):
        return None
    data_dir = Path(path)
    if not data_dir.is_absolute() or runtime_dir(data_dir) != candidate:
        return None
    return data_dir, _readiness(reply, data_dir)


def _readiness(reply: JsonValue, data_dir: Path) -> Readiness:
    if isinstance(reply, dict) and reply.get("instance") == instance_key(data_dir):
        pid, version = reply.get("pid"), reply.get("version")
        if reply.get("schema") == 1 and type(pid) is int and isinstance(version, str):
            host, port, generation = reply.get("host"), reply.get("port"), reply.get("generation")
            server_id, name = reply.get("id"), reply.get("name")
            return Readiness(
                pid,
                version,
                generation=generation if isinstance(generation, str) else None,
                host=host if isinstance(host, str) else None,
                port=port if type(port) is int else None,
                background=reply.get("background") is True,
                account_api=reply.get("account_api", True) is True,
                stopping=reply.get("stopping") is True,
                captured=reply.get("captured") is True,
                server_id=server_id if type(server_id) is int and server_id > 0 else None,
                name=name if isinstance(name, str) else None,
            )
    message = "The console did not identify itself as the selected MedleyPlay instance."
    raise ConsoleUnavailableError(message)


def _request(
    connection: _Connection,
    method: str,
    path: str,
    body: bytes | BinaryIO | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[JsonValue, str | None]:
    connection.request(method, path, body=body, headers=headers or {})
    response = connection.getresponse()
    payload = response.read(_LIMIT + 1)
    source: Literal["auth", "operation"] = "auth" if path == "/api/session" else "operation"
    if len(payload) > _LIMIT:
        message = "The console reply is too large."
        raise LocalControlError(message)
    if response.status >= HTTPStatus.BAD_REQUEST:
        _failed(response.status, payload, private=source == "auth")
    try:
        reply = _JSON.validate_json(payload) if payload else None
    except ValidationError:
        message = "The local server did not return a valid response."
        raise LocalControlError(message) from None
    cookie = SimpleCookie()
    for key, value in response.getheaders():
        if key.lower() == "set-cookie":
            cookie.load(value)
    session = cookie.get(SESSION_COOKIE)
    return reply, session.value if session else None


def _failed(status: int, payload: bytes, *, private: bool) -> None:
    message = f"The server refused the request (HTTP {status})."
    if not private and status != HTTPStatus.UNPROCESSABLE_CONTENT:
        with contextlib.suppress(ValidationError):
            reply = _JSON.validate_json(payload)
            if isinstance(reply, dict) and isinstance(detail := reply.get("detail"), str):
                message = safe_text(detail)[:512] or message
    if not private and status == HTTPStatus.UNAUTHORIZED:
        raise ConsoleSessionExpiredError(message)
    raise LocalControlError(message)
