"""Where things are on Windows."""

import os
import sys
from pathlib import Path

assert sys.platform == "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as Windows only


def runtime_root() -> Path:
    """Return the folder holding each server's runtime folder, in the account's profile."""
    local = os.environ.get("LOCALAPPDATA")
    base = Path(local) if local else Path.home() / "AppData" / "Local"
    return base / "medleyplay" / "run"


def runtime_prefix() -> str:
    """Return how the runtime folders begin; the profile is this account's alone."""
    return "medleyplay-"


def user_home() -> Path:
    """Return the account's profile folder."""
    return Path.home()


def canonical_folder(folder: Path) -> Path:
    """Resolve the path, which on Windows also gives each existing part its stored case."""
    return folder.resolve()


def spelling_key(folder: Path) -> str:
    """Return one name for every spelling of the folder; NTFS ignores case."""
    return str(canonical_folder(folder)).casefold()


def names_a_stream(path: Path) -> bool:
    """Return whether `path` names an alternate data stream, as a `:` after its drive does."""
    return ":" in str(path)[len(path.drive) :]
