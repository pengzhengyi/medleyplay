"""A background server is discoverable across invocations and can stop itself safely."""

import json
import os
import socket
import subprocess
import sys
import threading
from pathlib import Path
from unittest.mock import Mock

import pytest

from medleyplay import console_background, local_runtime
from medleyplay.__main__ import main
from medleyplay.console_background import start_background
from medleyplay.console_client import ConsoleClient, ConsoleUnavailableError, Readiness
from medleyplay.console_logs import read_server_log
from medleyplay.console_service import MacService, ServiceState
from medleyplay.local_runtime import LocalControlError, runtime_lock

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


def test_background_server_is_found_and_stopped_by_a_different_invocation(tmp_path: Path) -> None:
    data = tmp_path / "disposable-library"
    data.mkdir()
    (data / "medleyplay.toml").write_text(
        """
        [[mode.checks]]
        url = "http://127.0.0.1:1/medleyplay-test"
        status = 204
        """,
        encoding="utf-8",
    )
    with socket.socket() as available:
        available.bind(("127.0.0.1", 0))
        port = str(available.getsockname()[1])
    client = ConsoleClient(data)
    try:
        start = _command("server", "start", "--data-dir", str(data), "--safe-mode", "--port", port)
        assert start.returncode == 0, start.stderr
        ready = client.ready()
        listing = _command("server", "list", "--json")
        listed = json.loads(listing.stdout)["servers"]
        [instance] = [row for row in listed if row["data_dir"] == str(data)]
        _assert_info_by_id(str(instance["id"]), ready.pid)
        assert (instance["pid"], instance["background"], instance["port"]) == (
            ready.pid,
            True,
            int(port),
        )
        refused = _command("server", "start", "--data-dir", str(data), "--port", port)
        assert refused.returncode != 0
        assert client.ready().pid == ready.pid
        preview = _command("server", "stop", "--data-dir", str(data), "--dry-run", "--yes")
        assert preview.returncode == 0
        assert client.ready().pid == ready.pid
        received: list[bytes] = []

        def detach(chunk: bytes) -> None:
            received.append(chunk)
            raise KeyboardInterrupt

        read_server_log(data, 150, detach, watch=True)
        assert b"Started server process" in b"".join(received)
        assert client.ready().pid == ready.pid
    finally:
        try:
            client.ready()
        except ConsoleUnavailableError:
            pass
        else:
            stopped = _command("server", "stop", "--data-dir", str(data), "--yes")
            assert stopped.returncode == 0, stopped.stderr
    listed_after = json.loads(_command("server", "list", "--json").stdout)["servers"]
    assert [row for row in listed_after if row["data_dir"] == str(data)] == []


def _assert_info_by_id(server_id: str, expected_pid: int) -> None:
    addressed = _command("server", "info", "--id", server_id, "--json")
    assert addressed.returncode == 0, addressed.stderr
    assert json.loads(addressed.stdout)["pid"] == expected_pid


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
