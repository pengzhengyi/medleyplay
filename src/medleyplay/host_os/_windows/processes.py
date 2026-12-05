"""Children in Job Objects of their own, on Windows.

Each child is assigned to a new Job Object that ends every process in it when its
last handle closes. Every process the child starts joins the same Job Object, so
killing it ends a downloader too, and a server that dies takes its children with it.
"""

import ctypes
import os
import subprocess  # nosec B404 -- only the core's own children
import sys
import threading
import time
from collections.abc import Callable, Sequence
from ctypes import wintypes
from typing import Final, NoReturn

assert sys.platform == "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as Windows only

# Its own process group keeps Ctrl+C from reaching the child, and no window opens
# for it when the server runs without a console.
NEW_SESSION: Final = False
CREATION_FLAGS: Final = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
HANDS_DOWN_DESCRIPTORS: Final = False

_EXTENDED_LIMIT_INFORMATION: Final = 9
_KILL_ON_JOB_CLOSE: Final = 0x2000
_SET_QUOTA_AND_TERMINATE: Final = 0x0100 | 0x0001
_STALE_WAIT: Final = 10.0
_STALE_POLL: Final = 0.1
_NOT_INHERITED: Final = False


class _BasicLimits(ctypes.Structure):
    _fields_ = (
        ("per_process_user_time_limit", ctypes.c_int64),
        ("per_job_user_time_limit", ctypes.c_int64),
        ("limit_flags", wintypes.DWORD),
        ("minimum_working_set_size", ctypes.c_size_t),
        ("maximum_working_set_size", ctypes.c_size_t),
        ("active_process_limit", wintypes.DWORD),
        ("affinity", ctypes.c_size_t),
        ("priority_class", wintypes.DWORD),
        ("scheduling_class", wintypes.DWORD),
    )


class _IoCounters(ctypes.Structure):
    _fields_ = tuple(
        (name, ctypes.c_uint64)
        for name in ("reads", "writes", "others", "read_bytes", "written_bytes", "other_bytes")
    )


class _ExtendedLimits(ctypes.Structure):
    _fields_ = (
        ("basic", _BasicLimits),
        ("io", _IoCounters),
        ("process_memory_limit", ctypes.c_size_t),
        ("job_memory_limit", ctypes.c_size_t),
        ("peak_process_memory_used", ctypes.c_size_t),
        ("peak_job_memory_used", ctypes.c_size_t),
    )


_kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
_create_job = _kernel32.CreateJobObjectW
_create_job.argtypes = (ctypes.c_void_p, wintypes.LPCWSTR)
_create_job.restype = wintypes.HANDLE
_set_information = _kernel32.SetInformationJobObject
_set_information.argtypes = (wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD)
_set_information.restype = wintypes.BOOL
_open_process = _kernel32.OpenProcess
_open_process.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
_open_process.restype = wintypes.HANDLE
_assign = _kernel32.AssignProcessToJobObject
_assign.argtypes = (wintypes.HANDLE, wintypes.HANDLE)
_assign.restype = wintypes.BOOL
_terminate = _kernel32.TerminateJobObject
_terminate.argtypes = (wintypes.HANDLE, wintypes.UINT)
_terminate.restype = wintypes.BOOL
_close_handle = _kernel32.CloseHandle
_close_handle.argtypes = (wintypes.HANDLE,)
_close_handle.restype = wintypes.BOOL


def _checked(result: int | None) -> int:
    if not result:
        raise ctypes.WinError(ctypes.get_last_error())
    return result


class ChildTree:
    """A child and every process it starts: a Job Object of its own."""

    def __init__(self, process: subprocess.Popen[str]) -> None:
        """Put `process` in a new Job Object that ends everything in it once closed.

        The child must start nothing until the server first writes to it, so no
        process it starts escapes the Job Object.
        """
        self._process = process
        # The server may kill a child from a request thread while its supervisor
        # also ends it; the lock keeps the handle from being used once closed.
        self._lock = threading.Lock()
        self._job: int | None = _checked(_create_job(None, None))
        limits = _ExtendedLimits()
        limits.basic.limit_flags = _KILL_ON_JOB_CLOSE
        try:
            _checked(
                _set_information(
                    self._job,
                    _EXTENDED_LIMIT_INFORMATION,
                    ctypes.byref(limits),
                    ctypes.sizeof(limits),
                )
            )
            handle = _checked(_open_process(_SET_QUOTA_AND_TERMINATE, _NOT_INHERITED, process.pid))
            try:
                _checked(_assign(self._job, handle))
            finally:
                _close_handle(handle)
        except OSError:
            self.close()
            raise

    def kill(self) -> None:
        """Kill every process in the Job Object, or the child alone if that fails."""
        with self._lock:
            if self._job is not None and _terminate(self._job, 1):
                return
        self._process.kill()

    def close(self) -> None:
        """Release the Job Object, which ends anything still in it."""
        with self._lock:
            if self._job is not None:
                _close_handle(self._job)
                self._job = None


def end_stale(pid: int, still_running: Callable[[], bool]) -> None:
    """Wait for a crashed server's child `pid` to end, as its Job Object makes it.

    A process id may already name another process, so it is never killed by id.
    """
    del pid
    deadline = time.monotonic() + _STALE_WAIT
    while still_running() and time.monotonic() < deadline:
        time.sleep(_STALE_POLL)


def end_own_tree() -> NoReturn:
    """End this process; its Job Object, held by the server, ends what it started."""
    os._exit(1)


def command_line(args: Sequence[str]) -> str:
    """Return `args` as one would type them at a Windows prompt."""
    return subprocess.list2cmdline(args)
