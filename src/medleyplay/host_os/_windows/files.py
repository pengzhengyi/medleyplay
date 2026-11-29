"""Opening, reading, syncing and replacing files on Windows.

The C runtime opens a file without delete sharing, so while it is open nobody can
rename, replace or delete it. Every file the server reads is opened with read, write
and delete sharing instead. Antivirus and the search indexer still hold files
briefly, so replacing or removing one is retried for up to a second.
"""

import ctypes
import errno
import msvcrt
import os
import stat
import sys
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from ctypes import wintypes
from pathlib import Path
from typing import Final

assert sys.platform == "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as Windows only

# Windows has no flag to refuse a link, and every open is already non-blocking.
OPEN_NOFOLLOW: Final = 0
OPEN_NONBLOCK: Final = 0
# Without it, the C runtime reads in text mode: it turns CR LF into LF and stops at 0x1A.
OPEN_BINARY: Final = os.O_BINARY

_GENERIC_READ: Final = 0x80000000
_GENERIC_WRITE: Final = 0x40000000
_SHARE_READ_WRITE_DELETE: Final = 0x1 | 0x2 | 0x4
_OPEN_EXISTING: Final = 3
_NORMAL: Final = 0x80
_INVALID_HANDLE: Final = ctypes.c_void_p(-1).value
_ACCESS_DENIED: Final = 5
_SHARING_VIOLATION: Final = 32
_RETRY_FOR: Final = 1.0
_RETRY_EVERY: Final = 0.05

_kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
_create_file = _kernel32.CreateFileW
_create_file.argtypes = (
    wintypes.LPCWSTR,
    wintypes.DWORD,
    wintypes.DWORD,
    ctypes.c_void_p,
    wintypes.DWORD,
    wintypes.DWORD,
    wintypes.HANDLE,
)
_create_file.restype = wintypes.HANDLE
_flush = _kernel32.FlushFileBuffers
_flush.argtypes = (wintypes.HANDLE,)
_flush.restype = wintypes.BOOL
_close_handle = _kernel32.CloseHandle
_close_handle.argtypes = (wintypes.HANDLE,)
_close_handle.restype = wintypes.BOOL


def _failure(path: Path) -> OSError:
    # The Windows error code picks the errno and the subclass, so a missing file is
    # a FileNotFoundError as it would be from `os.open`.
    code = ctypes.get_last_error()
    return OSError(None, ctypes.FormatError(code), str(path), code)


def _shared_handle(path: Path, access: int) -> int:
    handle = _create_file(
        str(path), access, _SHARE_READ_WRITE_DELETE, None, _OPEN_EXISTING, _NORMAL, None
    )
    if handle is None or handle == _INVALID_HANDLE:
        raise _failure(path)
    return int(handle)


def open_read(path: Path) -> int:
    """Open a file to read its bytes, letting others rename, replace or delete it."""
    handle = _shared_handle(path, _GENERIC_READ)
    try:
        return msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except OSError:
        _close_handle(handle)
        raise


def read_at(descriptor: int, size: int, offset: int) -> bytes:
    """Read up to `size` bytes at `offset`; each caller owns its descriptor's position."""
    os.lseek(descriptor, offset, os.SEEK_SET)
    return os.read(descriptor, size)


def sync_file(descriptor: int, path: Path) -> None:
    """Make the file `path` durable through a write handle, which flushes the file itself.

    A descriptor open only for reading can't be flushed on Windows.
    """
    del descriptor
    handle = _shared_handle(path, _GENERIC_WRITE)
    try:
        if not _flush(handle):
            raise _failure(path)
    finally:
        _close_handle(handle)


def sync_folder(folder: Path) -> None:
    """Do nothing: Windows has no way to sync a folder, and NTFS journals its entries."""
    del folder


def _retried(action: Callable[[], object]) -> None:
    deadline = time.monotonic() + _RETRY_FOR
    while True:
        try:
            action()
        except PermissionError as error:
            busy = error.winerror in {_ACCESS_DENIED, _SHARING_VIOLATION}
            if not busy or time.monotonic() >= deadline:
                raise
            time.sleep(_RETRY_EVERY)
        else:
            return


def replace(source: Path, target: Path) -> None:
    """Give `source` the name `target` at once, replacing any file there.

    A reader that opened the old file shared keeps its contents.
    """
    _retried(lambda: source.replace(target))


def remove(path: Path, *, missing_ok: bool = False) -> None:
    """Remove the file `path`."""
    try:
        _retried(path.unlink)
    except FileNotFoundError:
        if not missing_ok:
            raise


class Folder:
    """A folder reached by its path: Windows can't open a folder as a descriptor."""

    def __init__(self, path: Path) -> None:
        """Name the folder at `path`; `open_folder` checks it is one."""
        self._path = path

    def names(self) -> tuple[str, ...]:
        """Return the name of every entry in the folder."""
        with os.scandir(self._path) as entries:
            return tuple(entry.name for entry in entries)

    def stat(self, name: str) -> os.stat_result:
        """Describe the entry `name` itself, not what a link there points to."""
        return (self._path / name).stat(follow_symlinks=False)

    def open_read(self, name: str) -> int:
        """Open the file `name` to read its bytes, shared."""
        return open_read(self._path / name)

    def sync_file(self, descriptor: int, name: str) -> None:
        """Make the contents of the file `name` durable."""
        sync_file(descriptor, self._path / name)

    def link(self, name: str, target: "Folder", target_name: str) -> None:
        """Give the file `name` a second name, `target_name`, in `target`."""
        os.link(self._path / name, target._path / target_name)  # noqa: SLF001 -- the same class

    def remove(self, name: str) -> None:
        """Remove the file `name`."""
        remove(self._path / name)

    def sync(self) -> None:
        """Do nothing: Windows has no way to sync a folder, and NTFS journals its entries."""

    @contextmanager
    def folder(self, name: str) -> Iterator["Folder"]:
        """Reach the folder `name` inside this one."""
        with open_folder(self._path / name) as inside:
            yield inside


@contextmanager
def open_folder(path: Path) -> Iterator[Folder]:
    """Reach the folder `path`, which must exist and be a folder."""
    if not stat.S_ISDIR(path.stat().st_mode):
        raise NotADirectoryError(errno.ENOTDIR, os.strerror(errno.ENOTDIR), str(path))
    yield Folder(path)
