"""A background server is discoverable across invocations and can stop itself safely."""

import json
import os
import socket
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock

import pytest

from medleyplay import console_background, local_runtime
from medleyplay.__main__ import main
from medleyplay.console_background import start_background, stop_instance
from medleyplay.console_client import ConsoleClient, ConsoleUnavailableError, Readiness
from medleyplay.console_logs import read_server_log
from medleyplay.console_service import MacService, ServiceState
from medleyplay.local_runtime import LocalControlError, console_running, runtime_lock
from medleyplay.web.console_ingress import bind_console

# Background servers are found and stopped through the console.
pytestmark = pytest.mark.posix_only


def _command(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(  # noqa: S603 -- the installed test command and test inputs
        (sys.executable, "-m", "medleyplay", *args),
        check=False,
        capture_output=True,
        env={**os.environ, "NO_COLOR": "1"},
        text=True,
        timeout=100,
    )


@pytest.fixture
def detached_runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Keep the CLI and its detached child on private test paths."""
    # Unix socket paths have a short limit.
    with TemporaryDirectory(prefix="medley-test-", dir="/tmp") as directory:
        runtime = Path(directory)
        state = tmp_path / "server-state"
        (tmp_path / "sitecustomize.py").write_text(  # cspell:ignore sitecustomize
            f"""
from pathlib import Path
from medleyplay import local_runtime

local_runtime._ROOT = Path({str(runtime)!r})
local_runtime._id_state_folder = lambda: Path({str(state)!r})
""",
            encoding="utf-8",
        )
        python_path = os.environ.get("PYTHONPATH")
        monkeypatch.setenv(
            "PYTHONPATH", str(tmp_path) + (os.pathsep + python_path if python_path else "")
        )
        monkeypatch.setattr(local_runtime, "_ROOT", runtime)
        yield


def _disposable_library(folder: Path) -> Path:
    folder.mkdir()
    (folder / "medleyplay.toml").write_text(
        """
        [[mode.checks]]
        url = "http://127.0.0.1:1/medleyplay-test"
        status = 204
        """,
        encoding="utf-8",
    )
    return folder


def _free_port() -> str:
    with socket.socket() as available:
        available.bind(("127.0.0.1", 0))
        return str(available.getsockname()[1])


def test_background_server_is_found_and_stopped_by_a_different_invocation(
    tmp_path: Path, detached_runtime: None
) -> None:
    data = _disposable_library(tmp_path / "disposable-library")
    port = _free_port()
    client = ConsoleClient(data)
    name = "studio"
    with _running_server(data, port, name) as ready:
        listing = _command("server", "list", "--json")
        listed = json.loads(listing.stdout)["servers"]
        [instance] = [row for row in listed if row["data_dir"] == str(data)]
        _assert_addressable_instance(instance, name, ready.pid)
        assert (instance["pid"], instance["background"], instance["port"]) == (
            ready.pid,
            True,
            int(port),
        )
        refused = _command("server", "start", "--data-dir", str(data), "--port", port)
        assert refused.returncode != 0
        _assert_duplicate_name_refused(tmp_path / "other", port, name)
        assert client.ready().pid == ready.pid
        preview = _command("server", "stop", "--data-dir", str(data), "--dry-run", "--yes")
        assert preview.returncode == 0
        assert client.ready().pid == ready.pid
        _assert_log_can_detach(data)
        assert client.ready().pid == ready.pid
        _stop_by_name(name)
    listed_after = json.loads(_command("server", "list", "--json").stdout)["servers"]
    assert [row for row in listed_after if row["data_dir"] == str(data)] == []
    assert _command("server", "info", "--name", name).returncode == 1


def test_stopping_a_server_releases_its_name_for_the_next_launch(
    tmp_path: Path, detached_runtime: None
) -> None:
    first = _disposable_library(tmp_path / "first")
    second = _disposable_library(tmp_path / "second")
    port = _free_port()

    with _running_server(first, port, "studio") as original:
        _stop_by_name("studio")
        with _running_server(second, port, "studio") as successor:
            _assert_info_by_name("studio", successor.pid)
            assert original.server_id != successor.server_id


def test_stop_finishes_even_when_a_successor_has_not_started_listening(
    tmp_path: Path, detached_runtime: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = tmp_path / "library"
    client = ConsoleClient(folder, server_id=17)
    with ExitStack() as original, ExitStack() as successor:
        original.enter_context(bind_console(folder))

        def stop_original(generation: str) -> None:
            assert generation == "original"
            original.close()
            successor.enter_context(bind_console(folder))

        def waiting(_: float) -> None:
            pytest.fail("The successor does not need to answer for the original stop to finish.")

        monkeypatch.setattr(client, "request_stop", stop_original)
        monkeypatch.setattr(time, "sleep", waiting)

        stop_instance(client, Readiness(42, "0.0.0", generation="original", server_id=17))

        assert console_running(folder)


@contextmanager
def _running_server(folder: Path, port: str, name: str) -> Iterator[Readiness]:
    client = ConsoleClient(folder)
    try:
        start = _command(
            "server",
            "start",
            "--data-dir",
            str(folder),
            "--safe-mode",
            "--port",
            port,
            "--as",
            name,
        )
        assert start.returncode == 0, start.stderr
        yield client.ready()
    finally:
        try:
            client.ready()
        except ConsoleUnavailableError:
            pass
        else:
            stopped = _command("server", "stop", "--data-dir", str(folder), "--yes")
            assert stopped.returncode == 0, stopped.stderr


def _assert_log_can_detach(folder: Path) -> None:
    received: list[bytes] = []

    def detach(chunk: bytes) -> None:
        received.append(chunk)
        raise KeyboardInterrupt

    read_server_log(folder, 150, detach, watch=True)
    assert b"Started server process" in b"".join(received)


def _assert_info_by_id(server_id: str, expected_pid: int) -> None:
    addressed = _command("server", "info", "--id", server_id, "--json")
    assert addressed.returncode == 0, addressed.stderr
    assert json.loads(addressed.stdout)["pid"] == expected_pid


def _assert_addressable_instance(instance: dict[str, object], name: str, pid: int) -> None:
    assert instance["name"] == name
    _assert_info_by_id(str(instance["id"]), pid)
    _assert_info_by_name(name, pid)


def _assert_info_by_name(name: str, expected_pid: int) -> None:
    named = _command("server", "info", "--name", name.upper(), "--json")
    assert named.returncode == 0, named.stderr
    assert json.loads(named.stdout)["pid"] == expected_pid


def _stop_by_name(name: str) -> None:
    stopped = _command("server", "stop", "--name", name, "--yes")
    assert stopped.returncode == 0, stopped.stderr


def _assert_duplicate_name_refused(folder: Path, port: str, name: str) -> None:
    collision = _command("server", "start", "--data-dir", str(folder), "--port", port, "--as", name)
    assert collision.returncode != 0
    assert f"The server name {name!r} is already in use." in collision.stderr


@pytest.mark.parametrize("exit_status", [None, 17], ids=["unconfirmed", "exited"])
def test_background_start_distinguishes_a_readiness_timeout_from_an_exited_child(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    exit_status: int | None,
) -> None:
    child = Mock(spec=subprocess.Popen)
    child.pid = 42
    child.poll.return_value = exit_status
    reaped = threading.Event()
    child.wait.side_effect = lambda **_: reaped.set()
    monkeypatch.setattr(console_background, "_WAIT", 0)
    monkeypatch.setattr(local_runtime, "_ROOT", tmp_path)
    monkeypatch.setattr(console_background, "_check_start", lambda _: None)
    monkeypatch.setattr(subprocess, "Popen", lambda *_, **_options: child)
    expected = "No stop was sent" if exit_status is None else "exited with status 17"

    with pytest.raises(LocalControlError, match=expected):
        start_background(tmp_path / "library", 8000, safe_mode=True)

    child.terminate.assert_not_called()
    child.kill.assert_not_called()
    if exit_status is None:
        assert reaped.wait(timeout=1)
    else:
        child.wait.assert_not_called()


@pytest.mark.parametrize("legacy_other_pid", [False, True])
def test_stop_refuses_unverified_foreground_instances_even_with_a_service_definition(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    *,
    legacy_other_pid: bool,
) -> None:
    def ready(_: ConsoleClient) -> Readiness:
        if legacy_other_pid:
            return Readiness(27, "0.0.0")
        raise ConsoleUnavailableError

    def unexpected(*_: object) -> None:
        pytest.fail("A service for a different or stopped process cannot stop this server")

    monkeypatch.setattr(local_runtime, "_ROOT", tmp_path)
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(ConsoleClient, "ready", ready)
    stopped = ServiceState(registered=True, pid=28 if legacy_other_pid else None)
    monkeypatch.setattr(MacService, "state", lambda _: stopped)
    monkeypatch.setattr(MacService, "stop_owned", unexpected)
    monkeypatch.setattr(MacService, "act", unexpected)
    data = tmp_path / "library"

    with runtime_lock(data, "console.lock"):
        code = main(["server", "stop", "--data-dir", str(data), "--yes"])

    output = capsys.readouterr()
    assert code == 1
    assert not output.out
    expected = "No verifiable server" if legacy_other_pid else "No stop was sent"
    assert expected in output.err
