"""A child ends together with everything it started, on every system."""

import os
import subprocess  # nosec B404 -- the test starts its own interpreter
import sys
import time
from pathlib import Path

import pytest

from medleyplay.host_os.locks import is_locked
from medleyplay.host_os.processes import CREATION_FLAGS, NEW_SESSION, ChildTree, end_stale

# A child that starts a grandchild holding a lock on argv[1], then waits for its input to
# close; the lock shows whether the grandchild still lives, the same way on every system.
_PARENT = """
import subprocess, sys, time
from medleyplay.host_os.locks import is_locked
grandchild = subprocess.Popen([sys.executable, "-c", sys.argv[2], sys.argv[1]])
while not is_locked(__import__("pathlib").Path(sys.argv[1])):
    time.sleep(0.05)
print("ready", flush=True)
sys.stdin.read()
"""
_GRANDCHILD = """
import os, sys, time
from medleyplay.host_os.locks import lock
lock(os.open(sys.argv[1], os.O_RDWR))
time.sleep(120)
"""


def _released(path: Path) -> bool:
    deadline = time.monotonic() + 10
    while is_locked(path) and time.monotonic() < deadline:
        time.sleep(0.05)
    return not is_locked(path)


def test_killing_a_child_also_ends_the_process_it_started(tmp_path: Path) -> None:
    path = tmp_path / "lock"
    path.touch()
    child = subprocess.Popen(  # noqa: S603  # nosec B603 -- this interpreter, a fixed script
        [sys.executable, "-c", _PARENT, str(path), _GRANDCHILD],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        start_new_session=NEW_SESSION,
        creationflags=CREATION_FLAGS,
    )
    tree = ChildTree(child)
    try:
        assert child.stdout is not None
        assert child.stdout.readline() == "ready\n"

        tree.kill()
        child.wait(10)

        assert _released(path)
    finally:
        tree.close()
        for pipe in (child.stdin, child.stdout):
            if pipe is not None:
                pipe.close()


@pytest.mark.windows_only
def test_a_stale_child_is_waited_for_on_windows_not_killed_by_its_id() -> None:
    asked: list[float] = []

    def still_running() -> bool:
        asked.append(time.monotonic())
        return len(asked) < 3

    end_stale(os.getpid(), still_running)

    assert len(asked) == 3
