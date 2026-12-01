"""The console only authenticates on the selected instance's private listener."""

import socket
import threading
import time
from io import StringIO
from pathlib import Path

import pytest
import requests
import uvicorn
from pydantic import JsonValue

from medleyplay.__main__ import main
from medleyplay.config import Config
from medleyplay.console_client import ConsoleClient, ConsoleUnavailableError
from medleyplay.console_commands import repl_sessions
from medleyplay.console_settings import CONFIG_PATH
from medleyplay.domain.settings import ALBUM_MINUTES
from medleyplay.local_runtime import LocalControlError
from medleyplay.server import Settings, build_app, build_services, open_database
from medleyplay.web.console_ingress import (
    GENERATION_HEADER,
    READY_PATH,
    STOP_PATH,
    ConsoleIngress,
    ServerListener,
    bind_console,
)
from tests.support.factories import PASSWORD, NewAccountFactory


@pytest.mark.posix_only
@pytest.mark.parametrize("account_api", [False, True])
def test_console_lifecycle_is_private_and_account_endpoints_remain_opt_in(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    account_api: bool,
) -> None:
    _create_console_accounts(tmp_path)
    app = build_app(Settings(tmp_path, ("localhost", "127.0.0.1"), safe_mode=True))
    stopped = threading.Event()
    with bind_console(tmp_path) as (private, path), socket.create_server(("127.0.0.1", 0)) as tcp:
        port = tcp.getsockname()[1]
        listener = ServerListener(
            "127.0.0.1",
            port,
            background=False,
            account_api=account_api,
            shutdown=stopped.set,
            server_id=17,
        )
        server = uvicorn.Server(
            uvicorn.Config(
                ConsoleIngress(app, path, tmp_path, listener),
                http="h11",
                ws="none",
                proxy_headers=False,
                log_level="error",
                timeout_graceful_shutdown=1,
            )
        )
        running = threading.Thread(
            target=server.run, kwargs={"sockets": [private, tcp]}, daemon=True
        )
        running.start()
        try:
            _wait_for_listener(server, running)

            client = ConsoleClient(tmp_path)
            ready = client.ready()
            assert ready.pid > 0
            assert ready.generation is not None
            _assert_wrong_id_refused(tmp_path)
            with pytest.raises(LocalControlError, match="changed before shutdown"):
                client.request_stop("older-generation")
            assert not stopped.is_set()
            _assert_only_private(port, ready.generation)
            assert not stopped.is_set()
            if account_api:
                _assert_account_controls(client, monkeypatch)
            else:
                with pytest.raises(LocalControlError, match="--console"):
                    client.sign_in("alice", PASSWORD)
                with pytest.raises(LocalControlError, match="HTTP 404"):
                    client.call("GET", "/api/storage")
                with pytest.raises(LocalControlError, match="HTTP 404"):
                    client.call("GET", CONFIG_PATH)
            with pytest.raises(ConsoleUnavailableError):
                ConsoleClient(tmp_path / "other").ready()
            client.request_stop(ready.generation)
            assert stopped.wait(timeout=2)
        finally:
            server.should_exit = True
            running.join(timeout=5)
        assert not running.is_alive()


def _create_console_accounts(folder: Path) -> None:
    """Create Alice and Bob on a disposable Library with no external checks."""
    (folder / "medleyplay.toml").write_text(
        """
        multiple_accounts = true
        [[mode.checks]]
        url = "http://127.0.0.1:1/medleyplay-test"
        status = 204
        """,
        encoding="utf-8",
    )
    engine = open_database(folder)
    try:
        accounts = build_services(engine, folder, config=Config(multiple_accounts=True)).accounts
        admin = accounts.create_first_admin(NewAccountFactory.admin())
        accounts.create_account(admin.account, NewAccountFactory.member())
    finally:
        engine.dispose()


def _wait_for_listener(server: uvicorn.Server, running: threading.Thread) -> None:
    deadline = time.monotonic() + 8
    while not server.started and running.is_alive() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert server.started


def _assert_only_private(port: int, generation: str) -> None:
    with requests.Session() as session:
        session.trust_env = False
        address = f"http://127.0.0.1:{port}"
        over_tcp = session.get(f"{address}{READY_PATH}", timeout=3)
        assert over_tcp.headers["Content-Type"].startswith("text/html")
        assert session.get(f"{address}/api/storage", timeout=3).status_code == 401
        assert session.get(f"{address}{CONFIG_PATH}", timeout=3).status_code == 404
        tcp_stop = session.post(
            f"{address}{STOP_PATH}",
            headers={GENERATION_HEADER: generation},
            timeout=3,
        )
        assert tcp_stop.status_code != 202


def _assert_wrong_id_refused(folder: Path) -> None:
    client = ConsoleClient(folder, server_id=18)
    with pytest.raises(LocalControlError, match="The selected server ID has changed"):
        client.ready()
    with pytest.raises(LocalControlError, match="The selected server ID has changed"):
        client.sign_in("alice", PASSWORD)


def _assert_account_endpoints(client: ConsoleClient) -> None:
    with pytest.raises(LocalControlError, match="Sign in first"):
        client.call("GET", "/api/storage")
    client.sign_in("alice", PASSWORD)
    storage = client.call("GET", "/api/storage")
    assert isinstance(storage, dict)
    assert "free" in storage
    with pytest.raises(LocalControlError, match="HTTP 404"):
        client.call("GET", "/api/accounts")
    client.close()
    with pytest.raises(LocalControlError, match="Sign in first"):
        client.call("GET", "/api/storage")


def _assert_account_controls(client: ConsoleClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _assert_account_endpoints(client)
    _assert_config_access(client)
    _assert_shell_login(client, monkeypatch)
    _assert_config_edit_and_reset(client, monkeypatch)


def _assert_config_access(client: ConsoleClient) -> None:
    with pytest.raises(LocalControlError, match="Sign in first"):
        client.call("GET", CONFIG_PATH)

    client.sign_in("bob", PASSWORD)
    entries = client.call("GET", CONFIG_PATH)
    assert isinstance(entries, dict)
    assert sorted(entries) == [
        "live.album_minutes",
        "live.mode",
        "live.split_albums",
        "live.storage_limit",
    ]
    with pytest.raises(LocalControlError, match="Only an admin"):
        client.call("PUT", f"{CONFIG_PATH}/live.mode", {"value": "offline", "revision": 0})


def _assert_shell_login(client: ConsoleClient, monkeypatch: pytest.MonkeyPatch) -> None:
    sign_ins: list[str] = []

    def password(prompt: str) -> str:
        sign_ins.append(prompt)
        return PASSWORD

    by_id = ["--id", "17"]
    by_path = ["--data-dir", str(client.data_dir)]
    with monkeypatch.context() as terminal, repl_sessions():
        terminal.setattr("sys.stdin.isatty", lambda: True)
        terminal.setattr("getpass.getpass", password)

        assert main(["server", "login", *by_id, "--username", "alice"]) == 0
        assert main(["storage", *by_path, "--json"]) == 0
        assert main(["config", "info", "live.mode", *by_id, "--json"]) == 0
        assert sign_ins == ["Password: "]
        assert main(["server", "logout", *by_id, "--dry-run"]) == 0
        assert main(["storage", *by_id, "--json"]) == 0
        assert sign_ins == ["Password: "]
        assert main(["server", "logout", *by_path]) == 0
        terminal.setattr("sys.stdin.isatty", lambda: False)
        assert main(["storage", *by_id, "--json"]) == 1
        assert sign_ins == ["Password: "]


def _assert_config_edit_and_reset(client: ConsoleClient, monkeypatch: pytest.MonkeyPatch) -> None:
    client.sign_in("alice", PASSWORD)
    first = client.call("PUT", f"{CONFIG_PATH}/live.album_minutes", {"value": 25, "revision": 0})
    assert first == {"value": 25, "default": ALBUM_MINUTES, "revision": 1}
    limit = client.call("PUT", f"{CONFIG_PATH}/live.storage_limit", {"value": 2048, "revision": 1})
    assert limit == {"value": 2048, "default": None, "revision": 2}

    with pytest.raises(LocalControlError, match="read them again"):
        client.call("PUT", f"{CONFIG_PATH}/live.album_minutes", {"value": None, "revision": 1})
    monkeypatch.setattr("sys.stdin", StringIO(f"{PASSWORD}\n"))
    assert (
        main(
            [
                "config",
                "reset",
                "live.storage_limit",
                "--data-dir",
                str(client.data_dir),
                "--username",
                "alice",
                "--password-stdin",
                "--yes",
            ]
        )
        == 0
    )

    current = client.call("GET", CONFIG_PATH)
    assert isinstance(current, dict)
    assert current["live.storage_limit"] == {"value": None, "default": None, "revision": 3}
    assert current["live.album_minutes"] == {"value": 25, "default": ALBUM_MINUTES, "revision": 3}
    client.close()


def test_download_listing_keeps_recent_failures_without_other_types_of_jobs(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def call(_: ConsoleClient, method: str, path: str) -> JsonValue:
        assert method == "GET"
        if path == "/api/downloads":
            return [{"track_id": 8, "job": {"id": 9, "state": "running"}}]
        assert path == "/api/jobs"
        return [
            {"id": 12, "kind": "download_source", "state": "failed", "failure_kind": "held"},
            {"id": 13, "kind": "lookup_video", "state": "failed"},
        ]

    monkeypatch.setattr(ConsoleClient, "call", call)

    rows = ConsoleClient(tmp_path).downloads()

    assert rows == [
        {"track_id": 8, "job": {"id": 9, "state": "running"}},
        {"job": {"id": 12, "kind": "download_source", "state": "failed", "failure_kind": "held"}},
    ]
