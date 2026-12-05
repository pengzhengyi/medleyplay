"""Opening, reading, syncing and replacing files on Windows.

The C runtime opens a file without delete sharing, so while it is open nobody can
rename, replace or delete it. Every file the server reads is opened with read, write
and delete sharing instead, and a file is replaced with POSIX semantics, so a reader
keeps the old file as it would on macOS and Linux. Antivirus and the search indexer
still hold files briefly, so replacing or removing one is retried for up to a second.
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

from medleyplay.host_os.file_errors import FileBusyError

assert sys.platform == "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as Windows only

# Windows has no flag to refuse a link, and every open is already non-blocking.
OPEN_NOFOLLOW: Final = 0
OPEN_NONBLOCK: Final = 0
# Without it, the C runtime reads in text mode: it turns CR LF into LF and stops at 0x1A.
OPEN_BINARY: Final = os.O_BINARY

_GENERIC_READ: Final = 0x80000000
_GENERIC_WRITE: Final = 0x40000000
_DELETE: Final = 0x00010000
_SHARE_READ_WRITE_DELETE: Final = 0x1 | 0x2 | 0x4
_OPEN_EXISTING: Final = 3
_NORMAL: Final = 0x80
_INVALID_HANDLE: Final = ctypes.c_void_p(-1).value
_ACCESS_DENIED: Final = 5
_SHARING_VIOLATION: Final = 32
_NOT_SUPPORTED: Final = 50
_INVALID_PARAMETER: Final = 87
_RENAME_INFO_EX: Final = 22
_REPLACE_IF_EXISTS: Final = 0x1
_POSIX_SEMANTICS: Final = 0x2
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
_reopen = _kernel32.ReOpenFile
_reopen.argtypes = (wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD)
_reopen.restype = wintypes.HANDLE
_flush = _kernel32.FlushFileBuffers
_flush.argtypes = (wintypes.HANDLE,)
_flush.restype = wintypes.BOOL
_set_information = _kernel32.SetFileInformationByHandle
_set_information.argtypes = (wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD)
_set_information.restype = wintypes.BOOL
_close_handle = _kernel32.CloseHandle
_close_handle.argtypes = (wintypes.HANDLE,)
_close_handle.restype = wintypes.BOOL


class _RenameInfo(ctypes.Structure):
    # FILE_RENAME_INFO; its name runs on past the end of the structure.
    _fields_ = (
        ("flags", wintypes.DWORD),
        ("root_directory", wintypes.HANDLE),
        ("name_length", wintypes.DWORD),
        ("name", wintypes.WCHAR * 1),
    )


def _failure(what: str) -> OSError:
    # The Windows error code picks the errno and the subclass, so a missing file is
    # a FileNotFoundError as it would be from `os.open`.
    code = ctypes.get_last_error()
    return OSError(None, ctypes.FormatError(code), what, code)


def _checked_handle(handle: int | None, what: str) -> int:
    if handle is None or handle == _INVALID_HANDLE:
        raise _failure(what)
    return int(handle)


def _shared_handle(path: Path, access: int) -> int:
    handle = _create_file(
        str(path), access, _SHARE_READ_WRITE_DELETE, None, _OPEN_EXISTING, _NORMAL, None
    )
    return _checked_handle(handle, str(path))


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


def sync_file(descriptor: int) -> None:
    """Make the file open as `descriptor` durable, whatever its name is now.

    A descriptor open only for reading can't be flushed, so the same file is opened
    again for writing; flushing that handle flushes the file itself.
    """
    what = f"the file open as descriptor {descriptor}"
    reopened = _reopen(
        msvcrt.get_osfhandle(descriptor), _GENERIC_WRITE, _SHARE_READ_WRITE_DELETE, 0
    )
    handle = _checked_handle(reopened, what)
    try:
        if not _flush(handle):
            raise _failure(what)
    finally:
        _close_handle(handle)


def sync_folder(folder: Path) -> None:
    """Do nothing: Windows has no way to sync a folder, and NTFS journals its entries."""
    del folder


def _once(action: Callable[[], object]) -> None:
    try:
        action()
    except PermissionError as error:
        if error.winerror in {_ACCESS_DENIED, _SHARING_VIOLATION}:
            raise FileBusyError(
                error.errno, error.strerror, error.filename, error.winerror, error.filename2
            ) from error
        raise


def _retried(action: Callable[[], object]) -> None:
    deadline = time.monotonic() + _RETRY_FOR
    while True:
        try:
            _once(action)
        except FileBusyError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(_RETRY_EVERY)
        else:
            return


def _rename_replacing(source: Path, target: Path) -> None:
    """Rename `source` over `target` with POSIX semantics, through `source`'s handle.

    A reader of the old `target` keeps its file. `os.replace` refuses a target that
    is open, even one opened with delete sharing.
    """
    name = str(target.absolute()).encode("utf-16-le")
    buffer = ctypes.create_string_buffer(ctypes.sizeof(_RenameInfo) + len(name))
    info = _RenameInfo.from_buffer(buffer)
    info.flags = _REPLACE_IF_EXISTS | _POSIX_SEMANTICS
    info.root_directory = None
    info.name_length = len(name)
    ctypes.memmove(ctypes.addressof(info) + _RenameInfo.name.offset, name, len(name))
    handle = _shared_handle(source, _DELETE)
    try:
        if not _set_information(handle, _RENAME_INFO_EX, buffer, len(buffer)):
            raise _failure(str(source))
    finally:
        _close_handle(handle)


def _replace_once(source: Path, target: Path) -> None:
    try:
        _rename_replacing(source, target)
    except OSError as error:
        if error.winerror not in {_INVALID_PARAMETER, _NOT_SUPPORTED}:
            raise
        # FAT and exFAT have no POSIX semantics: there a target that is open can't be
        # replaced until its reader closes it.
        source.replace(target)


def replace(source: Path, target: Path) -> None:
    """Give `source` the name `target` at once, replacing any file there.

    A reader that opened the old file keeps its contents. A file held without delete
    sharing is waited for up to a second, then `FileBusyError` is raised.
    """
    _retried(lambda: _replace_once(source, target))


def remove(path: Path, *, missing_ok: bool = False) -> None:
    """Remove the file `path`.

    A file held without delete sharing is waited for up to a second, then
    `FileBusyError` is raised.
    """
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

    def link(self, name: str, target: "Folder", target_name: str) -> None:
        """Give the file `name` a second name, `target_name`, in `target`."""
        os.link(self._path / name, target._path / target_name)  # noqa: SLF001 -- the same class

    def remove(self, name: str) -> None:
        """Remove the file `name` without waiting; a busy file raises `FileBusyError`."""
        _once((self._path / name).unlink)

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
