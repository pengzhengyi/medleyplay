"""The size limit of the files a process writes, on macOS and Linux."""

import errno
import resource
import signal
import sys
from collections.abc import Iterator
from contextlib import contextmanager

from medleyplay.host_os.limit_errors import FileTooLargeError

assert sys.platform != "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as POSIX only


@contextmanager
def file_size_limit(max_bytes: int) -> Iterator[None]:
    """Refuse writes past `max_bytes` in this process and its children, then restore the limit.

    A write past the limit raises `FileTooLargeError` instead of ending the process.
    """
    previous = resource.getrlimit(resource.RLIMIT_FSIZE)
    soft, hard = previous
    limit = max_bytes if soft == resource.RLIM_INFINITY else min(max_bytes, soft)
    handler = signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
    try:
        resource.setrlimit(resource.RLIMIT_FSIZE, (limit, hard))
        yield
    except OSError as error:
        if error.errno != errno.EFBIG:
            raise
        raise FileTooLargeError from error
    finally:
        resource.setrlimit(resource.RLIMIT_FSIZE, previous)
        signal.signal(signal.SIGXFSZ, handler)
