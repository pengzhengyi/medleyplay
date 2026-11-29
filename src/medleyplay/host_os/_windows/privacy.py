"""Whether a file or folder is this account's alone, on Windows."""

import contextlib
import ctypes
import functools
import os
import subprocess  # nosec B404 -- the system's own icacls, without a shell
import sys
from ctypes import wintypes
from pathlib import Path
from typing import Final

assert sys.platform == "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as Windows only

# Windows has no owner or mode to check on a Unix socket, so nothing listens on one.
PRIVATE_SOCKETS: Final = False


def owned_privately(info: os.stat_result) -> bool:
    """Return true: Windows has no owner or mode in a stat result to check.

    The runtime and data folders are in the account's profile, which only the account,
    the system and administrators can open.
    """
    del info
    return True


_SYSTEM: Final = "*S-1-5-18"
_ADMINISTRATORS: Final = "*S-1-5-32-544"
_FULL_CONTROL: Final = ":(OI)(CI)F"
_TOOL_TIMEOUT: Final = 30


def _system_tool(name: str) -> str:
    return str(Path(os.environ.get("SYSTEMROOT", r"C:\Windows")) / "System32" / name)


_TOKEN_QUERY: Final = 0x0008
_TOKEN_USER: Final = 1

_advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
_kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
_current_process = _kernel32.GetCurrentProcess
_current_process.argtypes = ()
_current_process.restype = wintypes.HANDLE
_open_token = _advapi32.OpenProcessToken
_open_token.argtypes = (wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE))
_open_token.restype = wintypes.BOOL
_token_information = _advapi32.GetTokenInformation
_token_information.argtypes = (
    wintypes.HANDLE,
    ctypes.c_int,
    ctypes.c_void_p,
    wintypes.DWORD,
    ctypes.POINTER(wintypes.DWORD),
)
_token_information.restype = wintypes.BOOL
_sid_text = _advapi32.ConvertSidToStringSidW
_sid_text.argtypes = (ctypes.c_void_p, ctypes.POINTER(wintypes.LPWSTR))
_sid_text.restype = wintypes.BOOL
_local_free = _kernel32.LocalFree
_local_free.argtypes = (ctypes.c_void_p,)
_local_free.restype = ctypes.c_void_p
_close_handle = _kernel32.CloseHandle
_close_handle.argtypes = (wintypes.HANDLE,)
_close_handle.restype = wintypes.BOOL


def _checked(succeeded: int) -> None:
    if not succeeded:
        raise ctypes.WinError(ctypes.get_last_error())


@functools.cache
def _own_sid() -> str:
    """Return this account's security identifier, such as `S-1-5-21-…-1001`."""
    token = wintypes.HANDLE()
    _checked(_open_token(_current_process(), _TOKEN_QUERY, ctypes.byref(token)))
    try:
        size = wintypes.DWORD()
        # The first call fails, saying how large the account's TOKEN_USER is.
        _token_information(token, _TOKEN_USER, None, 0, ctypes.byref(size))
        user = ctypes.create_string_buffer(size.value)
        _checked(_token_information(token, _TOKEN_USER, user, size, ctypes.byref(size)))
        # TOKEN_USER begins with a pointer to the SID.
        sid = ctypes.cast(user, ctypes.POINTER(ctypes.c_void_p))[0]
        text = wintypes.LPWSTR()
        _checked(_sid_text(sid, ctypes.byref(text)))
        try:
            return str(text.value)
        finally:
            _local_free(text)
    finally:
        _close_handle(token)


def make_private_folder(path: Path) -> None:
    """Create the folder `path`, and any parents, readable by this account alone.

    A new folder gets a protected access list for this account, the system and
    administrators, so a folder on another drive doesn't inherit access for every
    signed-in account. If that fails, a folder this call made is removed again, so
    the next start tries again rather than keeping a folder others may read. An empty
    folder made beforehand gets the same list; one that already holds files is left
    as it is.
    """
    made = not path.is_dir()
    if not made and any(path.iterdir()):
        return
    path.mkdir(parents=True, exist_ok=True)
    try:
        subprocess.run(  # noqa: S603  # nosec B603 -- the system's icacls, fixed arguments
            [
                _system_tool("icacls.exe"),
                str(path),
                "/inheritance:r",
                "/grant:r",
                f"*{_own_sid()}{_FULL_CONTROL}",
                f"{_SYSTEM}{_FULL_CONTROL}",
                f"{_ADMINISTRATORS}{_FULL_CONTROL}",
            ],
            capture_output=True,
            check=True,
            timeout=_TOOL_TIMEOUT,
        )
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        if made:
            with contextlib.suppress(OSError):
                path.rmdir()
        message = f"Could not make {path} private to this account: {type(error).__name__}."
        raise PermissionError(message) from error
