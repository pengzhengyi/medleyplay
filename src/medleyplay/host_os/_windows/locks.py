"""File locks on Windows, through `LockFileEx`.

A lock belongs to the process that took it, and Windows releases it when that
process closes the file or ends.
"""

import ctypes
import msvcrt
import sys
from ctypes import wintypes
from typing import Final

from medleyplay.host_os.lock_errors import LockBusyError

assert sys.platform == "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as Windows only

_FAIL_IMMEDIATELY: Final = 0x1
_EXCLUSIVE: Final = 0x2
_LOCK_VIOLATION: Final = 33
_WHOLE_FILE: Final = 0xFFFFFFFF


class _Overlapped(ctypes.Structure):
    _fields_ = (
        ("internal", ctypes.c_void_p),
        ("internal_high", ctypes.c_void_p),
        ("offset", wintypes.DWORD),
        ("offset_high", wintypes.DWORD),
        ("event", wintypes.HANDLE),
    )


_kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
_lock_file_ex = _kernel32.LockFileEx
_lock_file_ex.argtypes = (
    wintypes.HANDLE,
    wintypes.DWORD,
    wintypes.DWORD,
    wintypes.DWORD,
    wintypes.DWORD,
    ctypes.POINTER(_Overlapped),
)
_lock_file_ex.restype = wintypes.BOOL
_unlock_file_ex = _kernel32.UnlockFileEx
_unlock_file_ex.argtypes = (
    wintypes.HANDLE,
    wintypes.DWORD,
    wintypes.DWORD,
    wintypes.DWORD,
    ctypes.POINTER(_Overlapped),
)
_unlock_file_ex.restype = wintypes.BOOL


def lock(descriptor: int, *, shared: bool = False, wait: bool = False) -> None:
    """Lock the whole open file; without `wait`, raise `LockBusyError` if another holds it."""
    flags = (0 if shared else _EXCLUSIVE) | (0 if wait else _FAIL_IMMEDIATELY)
    overlapped = _Overlapped()
    handle = msvcrt.get_osfhandle(descriptor)
    if _lock_file_ex(handle, flags, 0, _WHOLE_FILE, _WHOLE_FILE, ctypes.byref(overlapped)):
        return
    code = ctypes.get_last_error()
    if code == _LOCK_VIOLATION:
        raise LockBusyError
    raise ctypes.WinError(code)


def unlock(descriptor: int) -> None:
    """Release the lock this descriptor holds, before it closes, as Windows advises."""
    overlapped = _Overlapped()
    handle = msvcrt.get_osfhandle(descriptor)
    if not _unlock_file_ex(handle, 0, _WHOLE_FILE, _WHOLE_FILE, ctypes.byref(overlapped)):
        raise ctypes.WinError(ctypes.get_last_error())
