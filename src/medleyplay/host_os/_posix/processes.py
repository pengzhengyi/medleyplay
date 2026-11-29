"""Children in process groups of their own, on macOS and Linux."""

import contextlib
import os
import shlex
import signal
import subprocess  # nosec B404 -- only the core's own children
import sys
from collections.abc import Callable, Sequence
from typing import Final, NoReturn

assert sys.platform != "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as POSIX only

# A new session puts the child in a process group of its own, away from the
# server's terminal, so Ctrl+C reaches the server alone.
NEW_SESSION: Final = True
CREATION_FLAGS: Final = 0
HANDS_DOWN_DESCRIPTORS: Final = True


class ChildTree:
    """A child and every process it starts: its process group."""

    def __init__(self, process: subprocess.Popen[str]) -> None:
        """Follow `process`, which leads its own process group."""
        self._group = process.pid

    def kill(self) -> None:
        """Kill every process in the group, if it still exists."""
        _kill_group(self._group)

    def close(self) -> None:
        """Let the tree go; a process group needs nothing released."""


def end_stale(pid: int, still_running: Callable[[], bool]) -> None:
    """End the process group a crashed server's child `pid` led."""
    del still_running
    _kill_group(pid)


def end_own_tree() -> NoReturn:
    """End this process and every process it started."""
    os.killpg(os.getpgrp(), signal.SIGKILL)
    os._exit(1)  # pragma: no cover -- the group's kill ends this process first


def _kill_group(group: int) -> None:
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(group, signal.SIGKILL)


def command_line(args: Sequence[str]) -> str:
    """Return `args` as one would type them in a POSIX shell."""
    return shlex.join(args)
