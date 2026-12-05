"""Local control for the optional macOS LAN listener and its private Uvicorn ingress."""

import asyncio
import contextlib
import hashlib
import os
import socket
import stat
import subprocess  # nosec B404 -- fixed macOS signature verifier, without a shell
import sys
import tempfile
from collections.abc import AsyncIterator, Iterator
from pathlib import Path
from typing import Final, Literal, cast, override

import uvicorn
from pydantic import BaseModel, Field, ValidationError
from starlette.types import ASGIApp
from uvicorn.protocols.http.h11_impl import H11Protocol

from medleyplay.application.lan_sharing import LanSharing
from medleyplay.application.network import is_private_lan_address
from medleyplay.config import ConfigError
from medleyplay.domain.errors import MedleyplayError
from medleyplay.web.share_ingress import ShareIngress

SHARE_EXECUTABLE: Final = "medleyplay-share"
MAX_LAN_PORT: Final = 65535
_LOCAL_PEERPID: Final = 2
_SOL_LOCAL: Final = 0
_START_TIMEOUT: Final = 10.0
_STOP_TIMEOUT: Final = 2.0
_CONTROL_TIMEOUT: Final = 20.0
_CONTROL_LIMIT: Final = 2048
_RUNTIME_ROOT: Final = Path("/tmp")  # noqa: S108  # nosec B108
"""Short base for sockets, each in a separately checked private directory."""


def signed_executable(bundle: Path) -> Path:
    """Return the listener from a valid, locally signed Medleyplay Share bundle."""
    bundle = bundle.resolve()
    executable = bundle / "Contents" / "MacOS" / SHARE_EXECUTABLE
    if not executable.is_file():
        message = f"Medleyplay Share executable not found: {executable}"
        raise ConfigError(message)
    try:
        subprocess.run(  # noqa: S603  # nosec B603
            [
                "/usr/bin/codesign",
                "--verify",
                "--strict",
                '-R=identifier "org.medleyplay.share"',
                str(bundle),
            ],
            check=True,
            capture_output=True,
            timeout=_START_TIMEOUT,
        )
    except (OSError, subprocess.SubprocessError) as error:
        message = f"Medleyplay Share needs a valid local signature: {bundle}"
        raise ConfigError(message) from error
    return executable


class ShareRequest(BaseModel):
    """Request sent by the local `medleyplay share` command."""

    action: Literal["start", "stop", "status"]
    address: str | None = None
    port: int | None = Field(default=None, ge=1, le=MAX_LAN_PORT)


class ShareReply(BaseModel):
    """Result of a sharing command, including an error the CLI can display."""

    message: str
    ok: bool = True


class ShareControl:
    """Own the optional child listener and serve commands on an owner-only Unix socket."""

    def __init__(
        self,
        data_dir: Path,
        executable: Path | None,
        allowed_hosts: tuple[str, ...],
        *,
        port: int = 8000,
        bundle: Path | None = None,
    ) -> None:
        """Use `executable` as the sole process allowed to open the private ingress."""
        self._data_dir = data_dir
        self._executable = executable
        self._allowed = frozenset(allowed_hosts)
        self._port = port
        self._bundle = bundle
        self._private: str | None = None
        self._process: asyncio.subprocess.Process | None = None
        self._policy: LanSharing | None = None

    @property
    def available(self) -> bool:
        """Return whether the signed helper passed startup verification."""
        return self._executable is not None

    @property
    def port(self) -> int:
        """Return the managed server's port."""
        return self._port

    def permits(self, address: str) -> bool:
        """Return whether `address` is private and in the startup Host list."""
        return address in self._allowed and is_private_lan_address(address)

    def listening(self) -> bool:
        """Return whether the child is still running."""
        return self._process is not None and self._process.returncode is None

    def owns_peer(self, transport: asyncio.BaseTransport) -> bool:
        """Check the macOS kernel's peer PID against the running child."""
        process = self._process
        raw = cast("socket.socket | None", transport.get_extra_info("socket"))
        if process is None or raw is None or self._policy is None or self._policy.address() is None:
            return False
        try:
            pid = raw.getsockopt(_SOL_LOCAL, _LOCAL_PEERPID, 4)
        except OSError:
            return False
        return int.from_bytes(pid, sys.byteorder, signed=True) == process.pid

    @contextlib.contextmanager
    def bind(self, port: int) -> Iterator[tuple[socket.socket, socket.socket, str]]:
        """Bind one loopback browser socket and one private helper socket."""
        with (
            tempfile.TemporaryDirectory(prefix="medleyplay-ingress-", dir=_RUNTIME_ROOT) as work,
            socket.socket(socket.AF_INET, socket.SOCK_STREAM) as local,
            socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as private,
        ):
            path = str(Path(work) / "ingress.sock")
            local.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            local.bind(("127.0.0.1", port))
            private.bind(path)
            Path(path).chmod(0o600)
            self._private = path
            yield local, private, path

    @contextlib.asynccontextmanager
    async def serve(self, policy: LanSharing) -> AsyncIterator[None]:
        """Start the command listener, then close it and stop Share on exit."""
        path = _control_socket(self._data_dir)
        _prepare_control_socket(path)
        server = await asyncio.start_unix_server(self._reply, path, limit=_CONTROL_LIMIT)
        self._policy = policy
        try:
            async with server, policy.serving():
                path.chmod(0o600)
                yield
        finally:
            self._policy = None
            with contextlib.suppress(OSError):
                path.parent.rmdir()

    async def _reply(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            try:
                async with asyncio.timeout(_CONTROL_TIMEOUT):
                    request = ShareRequest.model_validate_json(await reader.readline())
            except (TimeoutError, ValidationError, ValueError):
                reply = ShareReply(message="Invalid LAN sharing command.", ok=False)
            else:
                reply = await self._command(request)
            writer.write(reply.model_dump_json().encode() + b"\n")
            await writer.drain()
        except ConnectionError:
            return
        finally:
            writer.close()

    async def _command(self, request: ShareRequest) -> ShareReply:
        policy = self._policy
        if policy is None:
            return ShareReply(message="The LAN sharing control is stopping.", ok=False)
        try:
            if request.action == "stop":
                await policy.stop()
            elif request.action == "start":
                return ShareReply(message=await policy.start_manual(request.address, request.port))
        except MedleyplayError as error:
            return ShareReply(message=str(error), ok=False)
        return ShareReply(message=policy.address() or "LAN sharing is off.")

    async def prepare(self) -> bool:
        """Recheck the signature before attempting to open a listener."""
        if self._executable is None:
            return False
        if self._bundle is not None:
            try:
                self._executable = await asyncio.to_thread(signed_executable, self._bundle)
            except ConfigError:
                self._executable = None
                return False
        return True

    async def open(self, address: str, port: int) -> bool:
        """Start the prepared helper on the verified address."""
        if self._private is None or self._executable is None:
            return False
        endpoint = f"{address}:{port}"
        try:
            self._process = await asyncio.create_subprocess_exec(
                str(self._executable),
                "-bind",
                endpoint,
                "-private",
                self._private,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
            )
            if self._process.stdout is not None:
                line = await asyncio.wait_for(self._process.stdout.readline(), _START_TIMEOUT)
                return line == endpoint.encode() + b"\n" and self._process.returncode is None
        except (OSError, TimeoutError):
            return False
        return False

    async def close(self) -> None:
        """Reap the helper after closing its control pipe."""
        process = self._process
        if process is None:
            return
        if process.stdin is not None:
            process.stdin.close()
        try:
            await asyncio.wait_for(process.wait(), _STOP_TIMEOUT)
        except TimeoutError:
            with contextlib.suppress(ProcessLookupError):
                process.kill()
            await process.wait()
        self._process = None


def _control_socket(data_dir: Path) -> Path:
    key = hashlib.sha256(os.fsencode(data_dir.resolve())).hexdigest()[:20]
    return _RUNTIME_ROOT / f"medleyplay-share-{os.getuid()}-{key}" / "control.sock"  # noqa: TID251 -- LAN sharing runs on macOS alone


def _prepare_control_socket(path: Path) -> None:
    path.parent.mkdir(mode=0o700, exist_ok=True)
    info = path.parent.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:  # noqa: TID251 -- LAN sharing runs on macOS alone
        message = f"LAN sharing requires a private control directory: {path.parent}"
        raise ConfigError(message)
    with contextlib.suppress(FileNotFoundError):
        info = path.lstat()
        if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid():  # noqa: TID251 -- LAN sharing runs on macOS alone
            message = f"LAN sharing will not replace {path}."
            raise ConfigError(message)
        path.unlink()


def share_command(data_dir: Path, request: ShareRequest) -> ShareReply:
    """Send a command to the server for this data folder over its private socket."""
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(_CONTROL_TIMEOUT)
            client.connect(str(_control_socket(data_dir)))
            client.sendall(request.model_dump_json(exclude_none=True).encode() + b"\n")
            with client.makefile("rb") as stream:
                return ShareReply.model_validate_json(stream.readline(_CONTROL_LIMIT))
    except OSError as error:
        message = (
            "Could not reach LAN sharing controls for this Library. Check the running server "
            "and its data folder. If it started without a Share helper, restart it with "
            "--shareable or --share-helper PATH."
        )
        raise ConfigError(message) from error
    except ValidationError as error:
        message = "The server returned an invalid LAN sharing response. Check its status."
        raise ConfigError(message) from error


def run_managed(
    server: uvicorn.Server,
    app: ASGIApp,
    control: ShareControl,
    port: int,
    *,
    console: socket.socket | None = None,
) -> None:
    """Run one Uvicorn instance on loopback and on the authenticated helper socket."""

    class PrivateProtocol(H11Protocol):
        @override
        def connection_made(self, transport: asyncio.BaseTransport) -> None:
            super().connection_made(cast("asyncio.Transport", transport))
            if self.server == (path, None) and not control.owns_peer(transport):
                transport.close()

    with control.bind(port) as (local, private, path):
        config = server.config
        config.app = ShareIngress(app, path)
        config.http = PrivateProtocol
        config.ws = "none"
        sockets = [local, private] if console is None else [local, private, console]
        server.run(sockets=sockets)
