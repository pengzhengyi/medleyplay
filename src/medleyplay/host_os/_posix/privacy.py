"""Whether a file or folder is this account's alone, on macOS and Linux."""

import os
import stat
import sys
from pathlib import Path
from typing import Final

assert sys.platform != "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as POSIX only

# A Unix socket in a private folder, checked for its owner, reaches this account alone.
PRIVATE_SOCKETS: Final = True


def owned_privately(info: os.stat_result) -> bool:
    """Return whether this account owns it and no other account may read or write it."""
    return info.st_uid == os.getuid() and not stat.S_IMODE(info.st_mode) & 0o077


def make_private_folder(path: Path) -> None:
    """Create the folder `path`, and any parents, readable by this account alone."""
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
