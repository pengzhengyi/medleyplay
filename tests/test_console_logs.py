"""Captured logs stay bounded, private, and independent of the live process."""

import logging
import time
from pathlib import Path

import pytest

from medleyplay import console_logs, local_runtime
from medleyplay.__main__ import main
from medleyplay.console_client import (
    ConsoleClient,
    ConsoleTargetChangedError,
    ConsoleUnavailableError,
    Readiness,
)
from medleyplay.console_logs import capture_logs, read_server_log
from medleyplay.local_runtime import private_runtime


def test_log_tail_reads_rotated_files_and_escapes_terminal_controls(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(local_runtime, "_ROOT", tmp_path)
    monkeypatch.setattr(console_logs, "_LOG_BYTES", 140)
    folder = tmp_path / "library"
    runtime = private_runtime(folder, create=True)
    with capture_logs(folder):
        logging.getLogger("test.output").info("oldest %s", "a" * 75)
        logging.getLogger("test.output").info("first %s", "b" * 75)
        logging.getLogger("test.output").info("second \x1b[2J")

    assert main(["server", "log", "--lines", "2", "--data-dir", str(folder)]) == 0

    lines = capsys.readouterr().out.splitlines()
    assert len(lines) == 2
    assert "first " in lines[0]
    assert lines[1].endswith(r"second \x1b[2J")
    assert (runtime / "server.log.1").is_file()
    assert all(path.stat().st_size <= 140 for path in runtime.glob("server.log*"))


def test_log_watch_follows_rotation_and_detaches_without_waiting_for_other_server(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(local_runtime, "_ROOT", tmp_path)
    monkeypatch.setattr(console_logs, "_LOG_BYTES", 100)
    folder = tmp_path / "library"
    private_runtime(folder, create=True)
    generation = "original"
    ticks = 0
    received: list[bytes] = []
    logger = logging.getLogger("test.watch")

    def ready(_: ConsoleClient, *, timeout: float = 5) -> Readiness:
        return Readiness(42, "0.0.0", generation=generation, captured=True)

    def tick(_: float) -> None:
        nonlocal ticks, generation
        ticks += 1
        if ticks == 1:
            logger.info("rotated %s", "b" * 50)
        else:
            generation = "replacement"
        assert ticks <= 2

    monkeypatch.setattr(ConsoleClient, "ready", ready)
    monkeypatch.setattr(time, "sleep", tick)
    with capture_logs(folder):
        logger.info("before watch %s", "a" * 50)

        read_server_log(folder, 0, received.append, watch=True)

    output = b"".join(received)
    assert b"before watch" not in output
    assert output.count(b"rotated") == 1
    assert ticks == 2


def test_no_captured_log_gives_actionable_feedback_when_runtime_does_not_exist(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def unavailable(_: ConsoleClient, *, timeout: float = 5) -> Readiness:
        raise ConsoleUnavailableError

    monkeypatch.setattr(ConsoleClient, "ready", unavailable)
    monkeypatch.setattr(local_runtime, "_ROOT", tmp_path)
    folder = tmp_path / "library"

    assert main(["server", "log", "--data-dir", str(folder)]) == 1

    assert "No captured log exists" in capsys.readouterr().err
    assert list(tmp_path.iterdir()) == []


def test_log_watch_does_not_emit_a_successors_output_from_the_same_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(local_runtime, "_ROOT", tmp_path)
    folder = tmp_path / "library"
    private_runtime(folder, create=True)
    generation = "original"
    logger = logging.getLogger("test.successor")
    received: list[bytes] = []

    def ready(_: ConsoleClient, *, timeout: float = 5) -> Readiness:
        return Readiness(42, "0.0.0", generation=generation, captured=True, server_id=7)

    def start_successor(_: float) -> None:
        nonlocal generation
        generation = "replacement"
        logger.info("new server")

    monkeypatch.setattr(ConsoleClient, "ready", ready)
    monkeypatch.setattr(time, "sleep", start_successor)
    with capture_logs(folder):
        logger.info("previous server")

        read_server_log(folder, 0, received.append, watch=True, server_id=7)

    assert received == []


def test_log_watch_exits_when_a_successor_holds_the_lock_but_writes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(local_runtime, "_ROOT", tmp_path)
    monkeypatch.setattr(console_logs, "console_running", lambda _: True)
    folder = tmp_path / "library"
    private_runtime(folder, create=True)
    replaced = False

    def ready(_: ConsoleClient, *, timeout: float = 5) -> Readiness:
        if replaced:
            raise ConsoleTargetChangedError
        return Readiness(42, "0.0.0", generation="original", captured=True, server_id=7)

    def start_successor(_: float) -> None:
        nonlocal replaced
        assert not replaced, "The log watch must end when a newer process answers."
        replaced = True

    monkeypatch.setattr(ConsoleClient, "ready", ready)
    monkeypatch.setattr(time, "sleep", start_successor)
    received: list[bytes] = []
    with capture_logs(folder):
        read_server_log(folder, 0, received.append, watch=True, server_id=7)

    assert replaced
    assert received == []
