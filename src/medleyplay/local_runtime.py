"""Private per-user paths and locks for a server's local controls."""

import fcntl
import os
import pwd
import re
import stat
import sys
import unicodedata
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from hashlib import sha256
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Final

# The short path fits macOS Unix sockets, and every per-user directory is checked.
_ROOT: Final = Path("/tmp")  # noqa: S108  # nosec B108
_GET_MAC_FILE_PATH: Final = 50
_MAC_PATH_MAX: Final = 1024
_INSTANCE_KEY: Final = re.compile(r"[0-9a-f]{24}")
_SERVER_ID: Final = re.compile(rb"[1-9][0-9]{0,62}\n")


class LocalControlError(Exception):
    """Report a refused local operation without a traceback."""


def instance_key(data_dir: Path) -> str:
    """Return a short identifier for the canonical data directory."""
    return _key(canonical_folder(data_dir))


def canonical_folder(folder: Path) -> Path:
    """Resolve the existing path spelling and preserve any not-yet-created suffix."""
    resolved = folder.resolve()
    return _mac_path(resolved) if sys.platform == "darwin" else resolved


def _mac_path(resolved: Path) -> Path:
    existing = resolved
    while not existing.exists() and existing != existing.parent:
        existing = existing.parent
    try:
        descriptor = os.open(existing, os.O_RDONLY | os.O_DIRECTORY)
        try:
            found = fcntl.fcntl(descriptor, _GET_MAC_FILE_PATH, b"\0" * _MAC_PATH_MAX)
        finally:
            os.close(descriptor)
    except OSError:
        return resolved
    return Path(os.fsdecode(found.split(b"\0", 1)[0])) / resolved.relative_to(existing)


def _key(path: Path) -> str:
    return sha256(os.fsencode(path)).hexdigest()[:24]


def _migration_key(data_dir: Path) -> str:
    name = str(canonical_folder(data_dir))
    if sys.platform == "darwin":
        # A destination can be absent when locked and later opened with another spelling.
        name = unicodedata.normalize("NFD", name).casefold()
    return _key(Path(name))


def _directory_for(key: str) -> Path:
    return _ROOT / f"medleyplay-{os.getuid()}-{key}"


def runtime_dir(data_dir: Path) -> Path:
    """Name the instance's private runtime directory without creating it."""
    return _directory_for(instance_key(data_dir))


def private_runtime(data_dir: Path, *, create: bool = False) -> Path:
    """Return the instance's runtime directory after checking its owner and mode."""
    return _private_directory(runtime_dir(data_dir), create=create)


def runtime_directories() -> Iterator[Path]:
    """Find this user's private runtime directories without changing any of them."""
    prefix = f"medleyplay-{os.getuid()}-"
    for path in _ROOT.glob(f"{prefix}*"):
        if not _INSTANCE_KEY.fullmatch(path.name.removeprefix(prefix)):
            continue
        try:
            yield _private_directory(path, create=False)
        except (OSError, LocalControlError):
            continue


def _private_directory(path: Path, *, create: bool) -> Path:
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        message = f"MedleyPlay needs a private runtime directory owned by this user: {path}."
        raise LocalControlError(message)
    return path


@contextmanager
def runtime_lock(data_dir: Path, name: str, *, shared: bool = False) -> Iterator[None]:
    """Hold an instance lock or refuse without waiting."""
    directory = (
        _directory_for(_migration_key(data_dir)) if name == "data.lock" else runtime_dir(data_dir)
    )
    path = _private_directory(directory, create=True) / name
    mode = fcntl.LOCK_SH if shared else fcntl.LOCK_EX
    with _file_lock(path, mode | fcntl.LOCK_NB, busy_target=data_dir):
        yield


@contextmanager
def _file_lock(path: Path, mode: int, *, busy_target: Path | None = None) -> Iterator[None]:
    descriptor = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        _check_private_file(descriptor, path)
        try:
            fcntl.flock(descriptor, mode)
        except BlockingIOError as error:
            message = (
                f"Another operation is using {busy_target}. Stop it first or wait for it to finish."
            )
            raise LocalControlError(message) from error
        yield
    finally:
        os.close(descriptor)


def _check_private_file(descriptor: int, path: Path) -> None:
    info = os.fstat(descriptor)
    if (
        not stat.S_ISREG(info.st_mode)
        or info.st_uid != os.getuid()
        or info.st_mode & 0o077
        or info.st_nlink != 1
    ):
        message = f"MedleyPlay needs a private regular file owned by this user: {path}."
        raise LocalControlError(message)


def allocate_server_id() -> int:
    """Reserve the next per-user ID before publishing a server's readiness."""
    state = _id_state_folder()
    state.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    directory = _private_directory(state, create=True)
    path = directory / "next-server-id"
    with _file_lock(directory / "server-id.lock", fcntl.LOCK_EX):
        identifier = _next_id(path)
        with NamedTemporaryFile(dir=directory, prefix=".next-id-", delete=False) as stream:
            temporary = Path(stream.name)
            try:
                stream.write(f"{identifier + 1}\n".encode())
                stream.flush()
                os.fsync(stream.fileno())
                temporary.replace(path)
            finally:
                temporary.unlink(missing_ok=True)
        _sync_directory(directory)
        _sync_directory(directory.parent)
        return identifier


def _id_state_folder() -> Path:
    # Foreground and launchd processes must use the same state, even with different environments.
    return Path(pwd.getpwuid(os.getuid()).pw_dir) / ".local" / "state" / "medleyplay"


def _sync_directory(directory: Path) -> None:
    descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _next_id(path: Path) -> int:
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    except FileNotFoundError:
        return 1
    with os.fdopen(descriptor, "rb") as stream:
        _check_private_file(stream.fileno(), path)
        value = stream.read(65)
    if not _SERVER_ID.fullmatch(value):
        message = "The private server ID counter is invalid."
        raise LocalControlError(message)
    return int(value)


def console_running(data_dir: Path) -> bool:
    """Check whether the server still holds its console lock, including during shutdown."""
    try:
        path = private_runtime(data_dir) / "console.lock"
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return False
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            message = f"Will not use an unexpected console lock: {path}."
            raise LocalControlError(message)
        try:
            fcntl.flock(descriptor, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
        return False
    finally:
        os.close(descriptor)


@contextmanager
def data_access(data_dir: Path) -> Iterator[None]:
    """Keep the data directory usable by this process and unavailable for a move."""
    with runtime_lock(data_dir, "data.lock", shared=True):
        yield


@contextmanager
def data_migration(source: Path, destination: Path) -> Iterator[None]:
    """Exclude database access to either end of a data move."""
    with ExitStack() as locks:
        selected = {_migration_key(path): path for path in (source, destination)}
        for key in sorted(selected):
            locks.enter_context(runtime_lock(selected[key], "data.lock"))
        yield
