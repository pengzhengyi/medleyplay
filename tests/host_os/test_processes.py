"""A child ends together with everything it started, on every system."""

import os
import subprocess  # nosec B404 -- the test starts its own interpreter
import sys
import time
from pathlib import Path

import pytest

from medleyplay.host_os.locks import is_locked
from medleyplay.host_os.processes import (
    CREATION_FLAGS,
    NEW_SESSION,
    ChildTree,
    command_line,
    end_stale,
)

# A child that, once told to go, starts a grandchild holding a lock on argv[1], then
# waits for its input to close; the lock shows whether the grandchild still lives, the
# same way on every system. Like a real child, it starts nothing before its first input.
_PARENT = """
import subprocess, sys, time
from medleyplay.host_os.locks import is_locked
sys.stdin.readline()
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


def _start_parent(lock: Path) -> subprocess.Popen[str]:
    lock.touch()
    return subprocess.Popen(  # noqa: S603  # nosec B603 -- this interpreter, a fixed script
        [sys.executable, "-c", _PARENT, str(lock), _GRANDCHILD],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        start_new_session=NEW_SESSION,
        creationflags=CREATION_FLAGS,
    )


def _wait_for_grandchild(child: subprocess.Popen[str]) -> None:
    assert child.stdin is not None
    assert child.stdout is not None
    child.stdin.write("go\n")
    child.stdin.flush()
    assert child.stdout.readline() == "ready\n"


def _close_pipes(child: subprocess.Popen[str]) -> None:
    for pipe in (child.stdin, child.stdout):
        if pipe is not None:
            pipe.close()


def test_killing_a_child_also_ends_the_process_it_started(tmp_path: Path) -> None:
    lock = tmp_path / "lock"
    child = _start_parent(lock)
    tree = ChildTree(child)
    try:
        _wait_for_grandchild(child)

        tree.kill()
        child.wait(10)

        assert _released(lock)
    finally:
        tree.close()
        _close_pipes(child)


@pytest.mark.windows_only
def test_closing_a_child_tree_on_windows_ends_everything_in_it(tmp_path: Path) -> None:
    lock = tmp_path / "lock"
    child = _start_parent(lock)
    tree = ChildTree(child)
    try:
        _wait_for_grandchild(child)

        tree.close()
        child.wait(10)

        assert _released(lock)
    finally:
        _close_pipes(child)


@pytest.mark.windows_only
def test_a_stale_child_is_waited_for_on_windows_not_killed_by_its_id() -> None:
    asked: list[float] = []

    def still_running() -> bool:
        asked.append(time.monotonic())
        return len(asked) < 3

    end_stale(os.getpid(), still_running)

    assert len(asked) == 3


@pytest.mark.posix_only
def test_a_command_is_shown_as_a_posix_shell_reads_it() -> None:
    assert command_line(["medleyplay", "--data-dir", "/Users/al/My Music"]) == (
        "medleyplay --data-dir '/Users/al/My Music'"
    )


@pytest.mark.windows_only
def test_a_command_is_shown_as_a_windows_prompt_reads_it() -> None:
    assert command_line(["medleyplay", "--data-dir", "C:\\Users\\al\\My Music"]) == (
        'medleyplay --data-dir "C:\\Users\\al\\My Music"'
    )
