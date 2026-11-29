"""Whether a file or folder is this account's alone, on macOS and Linux."""

import os
import stat
import sys

assert sys.platform != "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as POSIX only


def owned_privately(info: os.stat_result) -> bool:
    """Return whether this account owns it and no other account may read or write it."""
    return info.st_uid == os.getuid() and not stat.S_IMODE(info.st_mode) & 0o077
