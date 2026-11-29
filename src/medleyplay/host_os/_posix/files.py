"""Opening, reading, syncing and replacing files on macOS and Linux."""

import os
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Final

assert sys.platform != "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as POSIX only

OPEN_NOFOLLOW: Final = os.O_NOFOLLOW
OPEN_NONBLOCK: Final = os.O_NONBLOCK
OPEN_BINARY: Final = 0
_OPEN_READ: Final = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
_OPEN_FOLDER: Final = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def open_read(path: Path) -> int:
    """Open a file to read its bytes, refusing a symbolic link."""
    return os.open(path, _OPEN_READ)


def read_at(descriptor: int, size: int, offset: int) -> bytes:
    """Read up to `size` bytes at `offset`, leaving the descriptor's position alone."""
    return os.pread(descriptor, size, offset)


def sync_file(descriptor: int, path: Path) -> None:
    """Make the contents of the file open as `descriptor`, named `path`, durable."""
    del path
    os.fsync(descriptor)


def sync_folder(folder: Path) -> None:
    """Make the folder's entries durable, such as a name just linked or replaced."""
    descriptor = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def replace(source: Path, target: Path) -> None:
    """Give `source` the name `target` at once, replacing any file there."""
    source.replace(target)


def remove(path: Path, *, missing_ok: bool = False) -> None:
    """Remove the file `path`."""
    try:
        path.unlink()
    except FileNotFoundError:
        if not missing_ok:
            raise


class Folder:
    """An open folder: its entries are reached through it even if its name moves."""

    def __init__(self, descriptor: int) -> None:
        """Wrap a descriptor open on a folder; `open_folder` closes it."""
        self._descriptor = descriptor

    def names(self) -> tuple[str, ...]:
        """Return the name of every entry in the folder."""
        with os.scandir(self._descriptor) as entries:
            return tuple(entry.name for entry in entries)

    def stat(self, name: str) -> os.stat_result:
        """Describe the entry `name` itself, not what a link there points to."""
        return os.stat(name, dir_fd=self._descriptor, follow_symlinks=False)

    def open_read(self, name: str) -> int:
        """Open the file `name` to read its bytes, refusing a symbolic link."""
        return os.open(name, _OPEN_READ, dir_fd=self._descriptor)

    def sync_file(self, descriptor: int, name: str) -> None:
        """Make the contents of the file `name`, open as `descriptor`, durable."""
        del name
        os.fsync(descriptor)

    def link(self, name: str, target: "Folder", target_name: str) -> None:
        """Give the file `name` a second name, `target_name`, in `target`."""
        os.link(
            name,
            target_name,
            src_dir_fd=self._descriptor,
            dst_dir_fd=target._descriptor,  # noqa: SLF001 -- the same class
            follow_symlinks=False,
        )

    def remove(self, name: str) -> None:
        """Remove the file `name`."""
        os.unlink(name, dir_fd=self._descriptor)

    def sync(self) -> None:
        """Make the folder's entries durable, such as a name just linked."""
        os.fsync(self._descriptor)

    @contextmanager
    def folder(self, name: str) -> Iterator["Folder"]:
        """Open the folder `name` inside this one, refusing a symbolic link."""
        descriptor = os.open(name, _OPEN_FOLDER, dir_fd=self._descriptor)
        try:
            yield Folder(descriptor)
        finally:
            os.close(descriptor)


@contextmanager
def open_folder(path: Path) -> Iterator[Folder]:
    """Open the folder `path`, refusing a symbolic link in its last part."""
    descriptor = os.open(path, _OPEN_FOLDER)
    try:
        yield Folder(descriptor)
    finally:
        os.close(descriptor)
