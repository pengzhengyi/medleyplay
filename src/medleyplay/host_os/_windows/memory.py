"""A process's peak memory on Windows."""

import ctypes
import sys
from ctypes import wintypes

assert sys.platform == "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as Windows only


class _MemoryCounters(ctypes.Structure):
    _fields_ = (
        ("cb", wintypes.DWORD),
        ("page_fault_count", wintypes.DWORD),
        ("peak_working_set_size", ctypes.c_size_t),
        ("working_set_size", ctypes.c_size_t),
        ("quota_peak_paged_pool_usage", ctypes.c_size_t),
        ("quota_paged_pool_usage", ctypes.c_size_t),
        ("quota_peak_non_paged_pool_usage", ctypes.c_size_t),
        ("quota_non_paged_pool_usage", ctypes.c_size_t),
        ("pagefile_usage", ctypes.c_size_t),
        ("peak_pagefile_usage", ctypes.c_size_t),
    )


_kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
_kernel32.GetCurrentProcess.restype = wintypes.HANDLE
_memory_info = _kernel32.K32GetProcessMemoryInfo
_memory_info.argtypes = (wintypes.HANDLE, ctypes.POINTER(_MemoryCounters), wintypes.DWORD)
_memory_info.restype = wintypes.BOOL


def peak_memory() -> int:
    """Return this process's peak committed memory, in bytes.

    The working set can be trimmed by the system, so its peak can understate what
    the process used; the peak of its committed memory can't.
    """
    counters = _MemoryCounters()
    counters.cb = ctypes.sizeof(counters)
    if not _memory_info(_kernel32.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
        raise ctypes.WinError(ctypes.get_last_error())
    return int(counters.peak_pagefile_usage)
