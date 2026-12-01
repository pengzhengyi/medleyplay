"""Capture bounded service logs and read them without taking over the process."""

import logging
import os
import stat
import time
from collections.abc import Callable, Iterator
from contextlib import ExitStack, contextmanager, suppress
from io import TextIOWrapper
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import BinaryIO, Final, override

from medleyplay.console_client import (
    ConsoleClient,
    ConsoleTargetChangedError,
    ConsoleUnavailableError,
    Readiness,
)
from medleyplay.host_os.files import OPEN_BINARY, OPEN_NOFOLLOW, OPEN_NONBLOCK, open_read
from medleyplay.host_os.privacy import owned_privately
from medleyplay.local_runtime import LocalControlError, console_running, private_runtime

_LOG_BYTES: Final = 1024 * 1024
_BACKUPS: Final = 2
_CHUNK: Final = 8192
_INTERVAL: Final = 0.2


class _RunEndedError(Exception):
    """The selected run cannot be verified after reading a log batch."""


class _RotatingLog(RotatingFileHandler):
    @override
    def format(self, record: logging.LogRecord) -> str:
        return super().format(record)[:16_384]

    @override
    def _open(self) -> TextIOWrapper:
        flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | OPEN_BINARY | OPEN_NOFOLLOW | OPEN_NONBLOCK
        descriptor = _owned(os.open(self.baseFilename, flags, 0o600))
        # Lines end in `\n` on every system, as the reader splits them.
        return os.fdopen(descriptor, "a", encoding="utf-8", errors="backslashreplace", newline="")

    @override
    def shouldRollover(self, record: logging.LogRecord) -> bool:
        if self.stream is None:
            self.stream = self._open()
        size = os.fstat(self.stream.fileno()).st_size
        message = self.format(record).encode(errors="backslashreplace")
        return size > 0 and size + len(message) + 1 > self.maxBytes


def server_log(folder: Path) -> Path:
    """Return the file a server on `folder` captures its messages in."""
    return private_runtime(folder) / "server.log"


@contextmanager
def capture_logs(folder: Path) -> Iterator[None]:
    """Capture application messages for a detached or managed server."""
    path = server_log(folder)
    handler = _RotatingLog(path, maxBytes=_LOG_BYTES, backupCount=_BACKUPS, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    root = logging.getLogger()
    existing, level = root.handlers[:], root.level
    root.handlers = [handler]
    root.setLevel(logging.INFO)
    try:
        yield
    finally:
        root.handlers = existing
        root.setLevel(level)
        handler.close()


def read_server_log(
    folder: Path,
    lines: int,
    write: Callable[[bytes], None],
    *,
    watch: bool = False,
    server_id: int | None = None,
) -> None:
    """Print the log tail and optionally watch this server until it stops."""
    client = ConsoleClient(folder, server_id=server_id)
    ready = _log_target(client, server_id, watch=watch)
    if ready is not None and (server_id is not None or watch):
        write = _checked_writer(client, ready.generation, write)
    try:
        path = server_log(client.data_dir)
        with ExitStack() as opened:
            log = opened.enter_context(_read(path))
            after = _try_ready(client) if ready is not None else None
            if ready is not None and (
                after is None or (after.generation, after.pid) != (ready.generation, ready.pid)
            ):
                message = "The selected server changed before its log could be opened."
                raise LocalControlError(message)
            if lines:
                write(_tail(path, log, lines))
            else:
                log.seek(0, os.SEEK_END)
            if watch and ready and ready.generation:
                _watch(path, log, client, ready.generation, write)
    except FileNotFoundError as error:
        message = "No captured log exists for this folder. Check the original launcher."
        raise LocalControlError(message) from error
    except _RunEndedError as error:
        if not watch:
            message = "The selected server changed before its log could be read."
            raise LocalControlError(message) from error
    except KeyboardInterrupt:
        return


def _log_target(client: ConsoleClient, server_id: int | None, *, watch: bool) -> Readiness | None:
    ready = _try_ready(client)
    if server_id is not None and ready is None:
        message = f"Server ID {server_id} is no longer live. Run medleyplay server list."
        raise LocalControlError(message)
    if ready is not None and not (ready.captured or ready.background):
        message = "This server has no captured log. Check its original terminal or launcher."
        raise LocalControlError(message)
    if watch and (ready is None or ready.generation is None):
        message = "No running server with a verifiable log answered for this folder."
        raise LocalControlError(message)
    return ready


def _checked_writer(
    client: ConsoleClient, generation: str | None, write: Callable[[bytes], None]
) -> Callable[[bytes], None]:
    def checked(data: bytes) -> None:
        after = _try_ready(client)
        if after is None or generation != after.generation:
            raise _RunEndedError
        write(data)

    return checked


def _try_ready(client: ConsoleClient) -> Readiness | None:
    with suppress(ConsoleUnavailableError, ConsoleTargetChangedError):
        return client.ready(timeout=0.25)
    return None


def _tail(path: Path, log: BinaryIO, lines: int) -> bytes:
    recent = _read_lines(log)
    for rotation in range(1, _BACKUPS + 1):
        if len(recent) >= lines:
            break
        with suppress(FileNotFoundError), _read(path.with_suffix(f".log.{rotation}")) as archived:
            recent = _read_lines(archived) + recent
    return b"".join(recent[-lines:])


def _read_lines(log: BinaryIO) -> list[bytes]:
    offset = max(0, os.fstat(log.fileno()).st_size - _LOG_BYTES)
    log.seek(offset)
    lines = log.read(_LOG_BYTES).splitlines(keepends=True)
    return lines[1:] if offset else lines


def _watch(
    path: Path,
    log: BinaryIO,
    client: ConsoleClient,
    generation: str,
    write: Callable[[bytes], None],
) -> None:
    with ExitStack() as rotated:
        while True:
            _drain(log, write)
            try:
                ready = client.ready(timeout=0.25)
            except ConsoleTargetChangedError:
                return
            except ConsoleUnavailableError:
                ready = None
            if ready is not None and ready.generation == generation:
                replacement = _next_log(path, log, rotated, write)
                if replacement is not log:
                    log = replacement
                    _drain(log, write)
            elif ready is not None or not console_running(client.data_dir):
                return
            time.sleep(_INTERVAL)


def _drain(log: BinaryIO, write: Callable[[bytes], None]) -> None:
    while chunk := log.read(_CHUNK):
        write(chunk)


def _next_log(
    path: Path, log: BinaryIO, rotated: ExitStack, write: Callable[[bytes], None]
) -> BinaryIO:
    with suppress(FileNotFoundError), ExitStack() as replacement:
        newer = replacement.enter_context(_read(path))
        if not os.path.samestat(os.fstat(log.fileno()), os.fstat(newer.fileno())):
            _drain(log, write)
            rotated.close()
            rotated.enter_context(replacement.pop_all())
            return newer
    return log


@contextmanager
def _read(path: Path) -> Iterator[BinaryIO]:
    # Shared, so the server can still rotate the log a reader is following.
    with os.fdopen(_owned(open_read(path)), "rb") as stream:
        yield stream


def _owned(descriptor: int) -> int:
    info = os.fstat(descriptor)
    if not stat.S_ISREG(info.st_mode) or not owned_privately(info) or info.st_nlink != 1:
        os.close(descriptor)
        message = "Will not use an unexpected server log."
        raise LocalControlError(message)
    return descriptor
