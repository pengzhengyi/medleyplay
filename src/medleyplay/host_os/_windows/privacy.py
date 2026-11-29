"""Whether a file or folder is this account's alone, on Windows."""

import os
import sys

assert sys.platform == "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as Windows only


def owned_privately(info: os.stat_result) -> bool:
    """Return true: Windows has no owner or mode in a stat result to check.

    The runtime and data folders are in the account's profile, which only the account,
    the system and administrators can open.
    """
    del info
    return True
