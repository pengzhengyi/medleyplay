"""Where things are on macOS and Linux."""

import fcntl
import os
import pwd
import sys
import unicodedata
from pathlib import Path
from typing import Final

assert sys.platform != "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as POSIX only

_GET_MAC_FILE_PATH: Final = 50
_MAC_PATH_MAX: Final = 1024


def runtime_root() -> Path:
    """Return the folder holding each server's private runtime folder.

    The short path keeps a Unix socket's path within macOS's limit; each folder in it
    is checked to belong to this account alone.
    """
    return Path("/tmp")  # noqa: S108  # nosec B108


def runtime_prefix() -> str:
    """Return how this account's runtime folders begin, which no other account shares."""
    return f"medleyplay-{os.getuid()}-"


def user_home() -> Path:
    """Return the account's home folder from the system, whatever `HOME` says."""
    return Path(pwd.getpwuid(os.getuid()).pw_dir)


def canonical_folder(folder: Path) -> Path:
    """Resolve the existing path's spelling and keep any part not yet created."""
    resolved = folder.resolve()
    return _mac_path(resolved) if sys.platform == "darwin" else resolved


def spelling_key(folder: Path) -> str:
    """Return one name for every spelling of the folder the file system treats as the same.

    A Mac's file system ignores case and Unicode normalization; Linux's ignores neither.
    """
    name = str(canonical_folder(folder))
    return unicodedata.normalize("NFD", name).casefold() if sys.platform == "darwin" else name


def _mac_path(resolved: Path) -> Path:
    existing = resolved
    while not existing.exists() and existing != existing.parent:
        existing = existing.parent
    try:
        descriptor = os.open(existing, os.O_RDONLY | os.O_DIRECTORY)
        try:
            found = fcntl.fcntl(descriptor, _GET_MAC_FILE_PATH, b"\0" * _MAC_PATH_MAX)
        finally:
            os.close(descriptor)
    except OSError:
        return resolved
    return Path(os.fsdecode(found.split(b"\0", 1)[0])) / resolved.relative_to(existing)


def names_a_stream(path: Path) -> bool:
    """Return false: a `:` in a POSIX path is part of a name."""
    del path
    return False
