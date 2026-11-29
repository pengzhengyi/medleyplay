"""Whether a file or folder is this account's alone, on Windows."""

import contextlib
import csv
import functools
import os
import subprocess  # nosec B404 -- the system's own icacls and whoami, without a shell
import sys
from pathlib import Path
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


_SYSTEM: Final = "*S-1-5-18"
_ADMINISTRATORS: Final = "*S-1-5-32-544"
_FULL_CONTROL: Final = ":(OI)(CI)F"
_TOOL_TIMEOUT: Final = 30


def _system_tool(name: str) -> str:
    return str(Path(os.environ.get("SYSTEMROOT", r"C:\Windows")) / "System32" / name)


@functools.cache
def _own_sid() -> str:
    # `whoami /user` prints one CSV row: the account's name and its SID.
    printed = subprocess.run(  # noqa: S603  # nosec B603 -- the system's whoami, fixed arguments
        [_system_tool("whoami.exe"), "/user", "/fo", "csv", "/nh"],
        capture_output=True,
        check=True,
        text=True,
        timeout=_TOOL_TIMEOUT,
    ).stdout
    [[_, sid]] = list(csv.reader(printed.splitlines()))
    return sid


def make_private_folder(path: Path) -> None:
    """Create the folder `path`, and any parents, readable by this account alone.

    A new folder gets a protected access list for this account, the system and
    administrators, so a folder on another drive doesn't inherit access for every
    signed-in account. If that fails, a folder this call made is removed again, so
    the next start tries again rather than keeping a folder others may read. An empty
    folder made beforehand gets the same list; one that already holds files is left
    as it is.
    """
    made = not path.is_dir()
    if not made and any(path.iterdir()):
        return
    path.mkdir(parents=True, exist_ok=True)
    try:
        subprocess.run(  # noqa: S603  # nosec B603 -- the system's icacls, fixed arguments
            [
                _system_tool("icacls.exe"),
                str(path),
                "/inheritance:r",
                "/grant:r",
                f"*{_own_sid()}{_FULL_CONTROL}",
                f"{_SYSTEM}{_FULL_CONTROL}",
                f"{_ADMINISTRATORS}{_FULL_CONTROL}",
            ],
            capture_output=True,
            check=True,
            timeout=_TOOL_TIMEOUT,
        )
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        if made:
            with contextlib.suppress(OSError):
                path.rmdir()
        message = f"Could not make {path} private to this account: {type(error).__name__}."
        raise PermissionError(message) from error
