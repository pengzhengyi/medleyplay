"""Opening, reading and syncing files on Windows."""

import os
import sys
from pathlib import Path
from typing import Final

assert sys.platform == "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as Windows only

# Windows has no flag to refuse a link, and every open is already non-blocking.
OPEN_NOFOLLOW: Final = 0
OPEN_NONBLOCK: Final = 0
OPEN_FOLDER: Final = os.O_RDONLY


def read_at(descriptor: int, size: int, offset: int) -> bytes:
    """Read up to `size` bytes at `offset`; each caller owns its descriptor's position."""
    os.lseek(descriptor, offset, os.SEEK_SET)
    return os.read(descriptor, size)


def sync_folder(folder: Path) -> None:
    """Do nothing: Windows has no way to sync a folder, and NTFS journals its entries."""
    del folder
