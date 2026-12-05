"""Private per-user paths and locks for a server's local controls."""

import os
import re
import stat
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from hashlib import sha256
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Final

from medleyplay.host_os.files import OPEN_NOFOLLOW, OPEN_NONBLOCK, remove, replace, sync_folder
from medleyplay.host_os.locations import canonical_folder as canonical_spelling
from medleyplay.host_os.locations import runtime_prefix, runtime_root, spelling_key, user_home
from medleyplay.host_os.locks import LockBusyError, lock, unlock
from medleyplay.host_os.privacy import owned_privately

# The short path fits macOS Unix sockets, and every per-user directory is checked.
_ROOT: Final = runtime_root()
_INSTANCE_KEY: Final = re.compile(r"[0-9a-f]{24}")
_SERVER_ID: Final = re.compile(rb"[1-9][0-9]{0,62}\n")
_NAME: Final = re.compile(r"[a-z][a-z0-9-]{0,31}")


class LocalControlError(Exception):
    """Report a refused local operation without a traceback."""


class DataFolderInUseError(LocalControlError):
    """Another server or operation holds the data folder's lock."""


class LiveNameInUseError(LocalControlError):
    """Another server holds the live name."""

    def __init__(self, name: str) -> None:
        """Report the name that another process holds."""
        super().__init__(f"The server name {name!r} is already in use.")


def normalize_name(name: str) -> str:
    """Normalize a server or profile name, such as `Studio` to `studio`."""
    normalized = name.lower()
    if not name.isascii() or not _NAME.fullmatch(normalized):
        message = "Use 1 to 32 ASCII letters, digits, or hyphens, starting with a letter."
        raise LocalControlError(message)
    return normalized


@contextmanager
def hold_live_name(name: str) -> Iterator[None]:
    """Reserve one server name until its process releases the lock."""
    name = normalize_name(name)
    state = _id_state_folder()
    state.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    directory = _private_directory(
        _private_directory(state, create=True) / "live-names", create=True
    )
    with ExitStack() as held:
        try:
            held.enter_context(private_file_lock(directory / name, wait=False))
        except DataFolderInUseError as error:
            raise LiveNameInUseError(name) from error
        yield


def instance_key(data_dir: Path) -> str:
    """Return a short identifier for the canonical data directory."""
    return _key(canonical_folder(data_dir))


def canonical_folder(folder: Path) -> Path:
    """Resolve the existing path spelling and preserve any not-yet-created suffix."""
    return canonical_spelling(folder)


def _key(path: Path) -> str:
    return sha256(os.fsencode(path)).hexdigest()[:24]


def _migration_key(data_dir: Path) -> str:
    # A destination can be absent when locked and later opened with another spelling.
    return _key(Path(spelling_key(data_dir)))


def _directory_for(key: str) -> Path:
    return _ROOT / f"{runtime_prefix()}{key}"


def runtime_dir(data_dir: Path) -> Path:
    """Name the instance's private runtime directory without creating it."""
    return _directory_for(instance_key(data_dir))


def private_runtime(data_dir: Path, *, create: bool = False) -> Path:
    """Return the instance's runtime directory after checking its owner and mode."""
    return _private_directory(runtime_dir(data_dir), create=create)


def runtime_directories() -> Iterator[Path]:
    """Find this user's private runtime directories without changing any of them."""
    prefix = runtime_prefix()
    for path in _ROOT.glob(f"{prefix}*"):
        if not _INSTANCE_KEY.fullmatch(path.name.removeprefix(prefix)):
            continue
        try:
            yield _private_directory(path, create=False)
        except (OSError, LocalControlError):
            continue


def _private_directory(path: Path, *, create: bool) -> Path:
    if create:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.mkdir(mode=0o700, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or not owned_privately(info):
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
    with private_file_lock(path, shared=shared, wait=False, busy_target=data_dir):
        yield


@contextmanager
def private_file_lock(
    path: Path, *, shared: bool = False, wait: bool, busy_target: Path | None = None
) -> Iterator[None]:
    """Lock a regular file in an already verified private directory."""
    descriptor = os.open(path, os.O_CREAT | os.O_RDWR | OPEN_NOFOLLOW | OPEN_NONBLOCK, 0o600)
    try:
        _check_private_file(descriptor, path)
        try:
            lock(descriptor, shared=shared, wait=wait)
        except LockBusyError as error:
            message = (
                f"Another operation is using {busy_target}. Stop it first or wait for it to finish."
            )
            raise DataFolderInUseError(message) from error
        yield
    finally:
        os.close(descriptor)


def _check_private_file(descriptor: int, path: Path) -> None:
    info = os.fstat(descriptor)
    if not stat.S_ISREG(info.st_mode) or not owned_privately(info) or info.st_nlink != 1:
        message = f"MedleyPlay needs a private regular file owned by this user: {path}."
        raise LocalControlError(message)


def allocate_server_id() -> int:
    """Reserve the next per-user ID before publishing a server's readiness."""
    state = _id_state_folder()
    state.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    directory = _private_directory(state, create=True)
    path = directory / "next-server-id"
    with private_file_lock(directory / "server-id.lock", wait=True):
        identifier = _next_id(path)
        _write_replacing(path, f"{identifier + 1}\n".encode(), prefix=".next-id-")
        sync_folder(directory)
        sync_folder(directory.parent)
        return identifier


def _id_state_folder() -> Path:
    # Foreground and launchd processes must use the same state, even with different environments.
    return user_home() / ".local" / "state" / "medleyplay"


def _next_id(path: Path) -> int:
    try:
        descriptor = os.open(path, os.O_RDONLY | OPEN_NONBLOCK | OPEN_NOFOLLOW)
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
        descriptor = os.open(path, os.O_RDONLY | OPEN_NOFOLLOW | OPEN_NONBLOCK)
    except FileNotFoundError:
        return False
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or not owned_privately(info):
            message = f"Will not use an unexpected console lock: {path}."
            raise LocalControlError(message)
        try:
            lock(descriptor, shared=True)
        except LockBusyError:
            return True
        unlock(descriptor)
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


def _write_replacing(path: Path, contents: bytes, *, prefix: str) -> None:
    """Give `path` the new `contents` at once, through a synced file beside it.

    The file is closed before it takes the name: Windows can't rename a file
    Python still has open.
    """
    temporary: Path | None = None
    try:
        with NamedTemporaryFile(dir=path.parent, prefix=prefix, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(contents)
            stream.flush()
            os.fsync(stream.fileno())
        replace(temporary, path)
    finally:
        if temporary is not None:
            remove(temporary, missing_ok=True)
