"""A process's peak memory on macOS and Linux."""

import resource
import sys
from typing import Final

assert sys.platform != "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as POSIX only

# ru_maxrss is in bytes on macOS and in KiB on Linux.
_MAXRSS_UNIT: Final = 1 if sys.platform == "darwin" else 1024


def peak_memory() -> int:
    """Return this process's peak resident memory, in bytes."""
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * _MAXRSS_UNIT
