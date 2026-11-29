"""A whole-file lock refuses a second holder until the first lets go, on every system."""

import os
import subprocess  # nosec B404 -- the test starts its own interpreter
import sys
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest

from medleyplay.host_os.locks import LockBusyError, is_locked, lock, unlock

_HOLDER = """
import os, sys
from medleyplay.host_os.locks import lock
descriptor = os.open(sys.argv[1], os.O_RDWR)
lock(descriptor)
print("locked", flush=True)
sys.stdin.read()
"""


@contextmanager
def _descriptor(path: Path) -> Iterator[int]:
    descriptor = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        yield descriptor
    finally:
        os.close(descriptor)


@contextmanager
def _held_by_another_process(path: Path) -> Iterator[None]:
    """Run a child Python that locks `path` and holds it until its input closes."""
    holder = subprocess.Popen(  # noqa: S603  # nosec B603 -- this interpreter, a fixed script
        [sys.executable, "-c", _HOLDER, str(path)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert holder.stdout is not None
        assert holder.stdout.readline() == "locked\n"
        yield
    finally:
        if holder.stdin is not None:
            holder.stdin.close()
        holder.wait(timeout=10)
        if holder.stdout is not None:
            holder.stdout.close()


def test_a_second_exclusive_lock_is_refused_while_the_first_is_held(tmp_path: Path) -> None:
    path = tmp_path / "lock"
    with _descriptor(path) as first, _descriptor(path) as second:
        lock(first)

        with pytest.raises(LockBusyError):
            lock(second)


def test_shared_locks_are_held_together_and_refuse_an_exclusive_one(tmp_path: Path) -> None:
    path = tmp_path / "data.lock"
    with _descriptor(path) as first, _descriptor(path) as second, _descriptor(path) as third:
        lock(first, shared=True)
        lock(second, shared=True)

        with pytest.raises(LockBusyError):
            lock(third)


def test_closing_the_holder_lets_another_take_the_lock(tmp_path: Path) -> None:
    path = tmp_path / "lock"
    with _descriptor(path) as first:
        lock(first)
    with _descriptor(path) as second:
        lock(second)

        assert is_locked(path)


def test_unlocking_lets_another_take_the_lock_while_the_file_stays_open(tmp_path: Path) -> None:
    path = tmp_path / "lock"
    with _descriptor(path) as first, _descriptor(path) as second:
        lock(first)

        unlock(first)

        lock(second)


def test_a_waiting_lock_is_taken_once_the_other_process_lets_go(tmp_path: Path) -> None:
    path = tmp_path / "lock"
    path.touch()
    taken = threading.Event()

    def wait_for_the_lock(descriptor: int) -> None:
        lock(descriptor, wait=True)
        taken.set()

    with _descriptor(path) as descriptor:
        waiter = threading.Thread(target=wait_for_the_lock, args=(descriptor,), daemon=True)
        with _held_by_another_process(path):
            waiter.start()
            waited = not taken.wait(0.5)
        waiter.join(10)

        assert (waited, taken.is_set()) == (True, True)


@pytest.mark.windows_only
def test_unlocking_a_file_no_lock_holds_is_an_error_on_windows(tmp_path: Path) -> None:
    with _descriptor(tmp_path / "lock") as descriptor, pytest.raises(OSError, match="lock"):
        unlock(descriptor)


def test_a_missing_file_is_not_locked(tmp_path: Path) -> None:
    assert not is_locked(tmp_path / "missing")


def test_a_file_no_one_holds_is_not_locked(tmp_path: Path) -> None:
    path = tmp_path / "lock"
    path.touch()

    assert not is_locked(path)


def test_a_lock_another_process_holds_is_seen_until_that_process_lets_go(tmp_path: Path) -> None:
    path = tmp_path / "lock"
    path.touch()

    with _held_by_another_process(path):
        held = is_locked(path)

    assert (held, is_locked(path)) == (True, False)
