"""Restrict the owner-private socket to console requests."""

import os
import re
import socket
import stat
from collections.abc import Callable, Iterator
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Final
from uuid import uuid4

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

from medleyplay import __version__
from medleyplay.console_settings import CONFIG_PATH
from medleyplay.host_os.privacy import PRIVATE_SOCKETS
from medleyplay.local_runtime import (
    LocalControlError,
    canonical_folder,
    instance_key,
    private_runtime,
    runtime_lock,
)

READY_PATH: Final = "/_medleyplay_console"
STOP_PATH: Final = f"{READY_PATH}/stop"
GENERATION_HEADER: Final = "x-medleyplay-generation"
BACKGROUND_ENV: Final = "MEDLEYPLAY_BACKGROUND"
_STATE: Final = "medleyplay_local_console"
_GET: Final = re.compile(
    r"/api/(?:me|mode|storage(?:/inspection)?|jobs(?:/[1-9][0-9]*)?|"
    r"links/lookups(?:/[1-9][0-9]*)?|downloads(?:/[1-9][0-9]*/diagnostics)?|"
    r"tracks/[1-9][0-9]*/download)"
)
_POST: Final = re.compile(
    r"/api/(?:session|links/lookups(?:/[1-9][0-9]*)?|jobs/[1-9][0-9]*/(?:retry|cancel))"
)
_PUT: Final = re.compile(r"/api/tracks/[1-9][0-9]*/download")


def console_peer(request: Request) -> bool:
    """Return whether the request arrived over the private console transport."""
    return getattr(request.state, _STATE, False) is True


def socket_path(data_dir: Path) -> Path:
    """Return the path to the owner-private console socket if it exists."""
    return console_socket(private_runtime(data_dir))


def console_socket(runtime: Path) -> Path:
    """Check the socket in an already verified private runtime directory."""
    path = runtime / "console.sock"
    _check_socket(path)
    return path


def _check_socket(path: Path) -> None:
    info = path.lstat()
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:  # noqa: TID251 -- the console is off where Unix sockets aren't private
        message = f"Will not use an unexpected console socket: {path}."
        raise LocalControlError(message)


CONSOLE_UNAVAILABLE: Final = (
    "The private console is unavailable on this system. "
    "Start and stop the server from the app that launched it."
)


def console_available() -> bool:
    """Return whether the private console's socket can be kept to this account here."""
    return PRIVATE_SOCKETS


@contextmanager
def bind_console(data_dir: Path) -> Iterator[tuple[socket.socket, Path]]:
    """Bind the owner-private socket without replacing an active listener."""
    with runtime_lock(data_dir, "console.lock"), socket.socket(socket.AF_UNIX) as listener:
        path = private_runtime(data_dir) / "console.sock"
        try:
            _check_socket(path)
        except FileNotFoundError:
            pass
        else:
            with socket.socket(socket.AF_UNIX) as probe:
                probe.settimeout(1)
                try:
                    probe.connect(str(path))
                except ConnectionRefusedError:
                    path.unlink()
                else:
                    message = "A console is already listening on this data directory."
                    raise LocalControlError(message)
        listener.bind(str(path))
        try:
            path.chmod(0o600)
            yield listener, path
        finally:
            with suppress(FileNotFoundError):
                path.unlink()


@dataclass(frozen=True)
class ServerListener:
    """Describe the listening address and available console operations."""

    host: str
    port: int
    background: bool
    account_api: bool
    shutdown: Callable[[], None]
    captured: bool = False
    server_id: int | None = None
    name: str | None = None


class ConsoleIngress:
    """Pass allowlisted requests from the private socket to the existing signed-in API."""

    def __init__(
        self,
        app: ASGIApp,
        path: Path,
        data_dir: Path,
        listener: ServerListener | None = None,
    ) -> None:
        """Bind this ingress to the socket address, not to client-supplied headers."""
        self._app = app
        self._path = str(path)
        self._identity = instance_key(data_dir)
        self._data_dir = canonical_folder(data_dir)
        self._listener = listener
        self._generation = uuid4().hex
        self.stop_requested = False

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Reject unrelated routes and report readiness only on the private socket."""
        if scope["type"] != "http" or scope.get("server") != (self._path, None):
            await self._app(scope, receive, send)
            return
        method, path = scope["method"], scope["path"]
        if method == "GET" and path == READY_PATH:
            reply = {
                "schema": 1,
                "instance": self._identity,
                "pid": os.getpid(),
                "version": __version__,
                "data_dir": str(self._data_dir),
            }
            if self._listener is not None:
                reply.update(
                    generation=self._generation,
                    host=self._listener.host,
                    port=self._listener.port,
                    background=self._listener.background,
                    account_api=self._listener.account_api,
                    stopping=self.stop_requested,
                    captured=self._listener.captured,
                    id=self._listener.server_id,
                    name=self._listener.name,
                )
            await JSONResponse(reply, headers={"Cache-Control": "no-store"})(scope, receive, send)
        elif method == "POST" and path == STOP_PATH and self._listener is not None:
            if self._may_stop(scope):
                self.stop_requested = True
                await Response(status_code=202)(scope, receive, send)
                self._listener.shutdown()
            else:
                await Response(status_code=409)(scope, receive, send)
        elif (self._listener is None or self._listener.account_api) and _allowed(method, path):
            state = {**scope.get("state", {}), _STATE: True}
            await self._app({**scope, "state": state}, receive, send)
        else:
            await Response(status_code=404)(scope, receive, send)

    def _may_stop(self, scope: Scope) -> bool:
        if any(name == b"origin" for name, _ in scope["headers"]):
            return False
        supplied = [value for name, value in scope["headers"] if name == GENERATION_HEADER.encode()]
        return supplied == [self._generation.encode()]


def _allowed(method: str, path: str) -> bool:
    match method:
        case "GET":
            return path == CONFIG_PATH or _GET.fullmatch(path) is not None
        case "POST":
            return _POST.fullmatch(path) is not None
        case "PUT":
            return path.startswith(f"{CONFIG_PATH}/") or _PUT.fullmatch(path) is not None
        case "DELETE":
            return path == "/api/session"
        case _:
            return False
