"""Whole-file locks that work the same way on every system.

A lock is held until its descriptor closes or its process ends.
"""

import os
import sys
from pathlib import Path

from medleyplay.host_os.lock_errors import LockBusyError

if sys.platform == "win32":
    from medleyplay.host_os._windows.locks import lock, unlock
else:
    from medleyplay.host_os._posix.locks import lock, unlock

__all__ = ["LockBusyError", "is_locked", "lock", "unlock"]


def is_locked(path: Path) -> bool:
    """Return whether some process holds the lock on `path`; a missing file is not held."""
    try:
        descriptor = os.open(path, os.O_RDWR)
    except FileNotFoundError:
        return False
    try:
        lock(descriptor)
    except LockBusyError:
        return True
    else:
        unlock(descriptor)
    finally:
        os.close(descriptor)
    return False
