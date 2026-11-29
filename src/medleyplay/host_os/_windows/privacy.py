"""Whether a file or folder is this account's alone, on Windows."""

import os
import sys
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
