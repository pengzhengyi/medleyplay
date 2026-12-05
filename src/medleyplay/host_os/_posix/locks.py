"""Advisory file locks on macOS and Linux, through `flock`."""

import fcntl
import sys

from medleyplay.host_os.lock_errors import LockBusyError

assert sys.platform != "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as POSIX only


def lock(descriptor: int, *, shared: bool = False, wait: bool = False) -> None:
    """Lock the whole open file; without `wait`, raise `LockBusyError` if another holds it."""
    mode = (fcntl.LOCK_SH if shared else fcntl.LOCK_EX) | (0 if wait else fcntl.LOCK_NB)
    try:
        fcntl.flock(descriptor, mode)
    except BlockingIOError as error:
        raise LockBusyError from error


def unlock(descriptor: int) -> None:
    """Release the lock this descriptor holds, before it closes."""
    fcntl.flock(descriptor, fcntl.LOCK_UN)
