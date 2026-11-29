"""Where things are on Windows."""

import sys
from pathlib import Path

assert sys.platform == "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as Windows only


def user_home() -> Path:
    """Return the account's profile folder."""
    return Path.home()


def canonical_folder(folder: Path) -> Path:
    """Resolve the path, which on Windows also gives each existing part its stored case."""
    return folder.resolve()


def spelling_key(folder: Path) -> str:
    """Return one name for every spelling of the folder; NTFS ignores case."""
    return str(canonical_folder(folder)).casefold()
