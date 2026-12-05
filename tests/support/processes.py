"""Whether a process is still running, asked the same way on every system."""

import ctypes
import os
import sys
from typing import Final

_SYNCHRONIZE: Final = 0x00100000
_QUERY_LIMITED_INFORMATION: Final = 0x1000
_WAIT_TIMEOUT: Final = 0x102


def is_running(pid: int) -> bool:
    """Return whether process `pid` still runs."""
    if sys.platform == "win32":
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        handle = kernel32.OpenProcess(_SYNCHRONIZE | _QUERY_LIMITED_INFORMATION, False, pid)  # noqa: FBT003
        if not handle:
            return False
        try:
            return bool(kernel32.WaitForSingleObject(handle, 0) == _WAIT_TIMEOUT)
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True
