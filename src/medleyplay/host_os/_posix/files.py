"""Opening, reading and syncing files on macOS and Linux."""

import os
import sys
from pathlib import Path
from typing import Final

assert sys.platform != "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as POSIX only

OPEN_NOFOLLOW: Final = os.O_NOFOLLOW
OPEN_NONBLOCK: Final = os.O_NONBLOCK
OPEN_BINARY: Final = 0
OPEN_FOLDER: Final = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def read_at(descriptor: int, size: int, offset: int) -> bytes:
    """Read up to `size` bytes at `offset`, leaving the descriptor's position alone."""
    return os.pread(descriptor, size, offset)


def sync_folder(folder: Path) -> None:
    """Make the folder's entries durable, such as a name just linked or replaced."""
    descriptor = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
