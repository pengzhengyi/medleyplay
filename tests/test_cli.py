"""The command line: `python -m medleyplay`."""

# cspell:ignore delenv

import asyncio
import contextlib
import io
import json
import re
import runpy
import shutil
import socket
import subprocess  # nosec B404 -- the test starts the server's own module
import sys
import tempfile
import threading
import time
import urllib.request
from collections.abc import Iterator
from importlib.metadata import version
from io import StringIO
from pathlib import Path
from typing import Final, Never

import pytest
import uvicorn
from fastapi.testclient import TestClient
from pydantic import JsonValue
from starlette.types import ASGIApp, Receive, Scope, Send

from medleyplay.__main__ import SHUTDOWN_GRACE_SECONDS, announce_ready, main, server_config
from medleyplay.application.devices import Visit
from medleyplay.console_client import ConsoleClient, Readiness
from medleyplay.console_logs import server_log
from medleyplay.console_service import MacService
from medleyplay.domain.devices import Admission
from medleyplay.exit_codes import FOLDER_IN_USE, PORT_BUSY
from medleyplay.host_os.processes import CREATION_FLAGS
from medleyplay.lan_sharing import ShareControl
from medleyplay.local_runtime import data_migration
from medleyplay.server import (
    Settings,
    build_app,
    build_services,
    hold_instance_lock,
    open_database,
)
from tests.support.api import HOST_PEER, set_up_as_alice
from tests.support.factories import PASSWORD, NewAccountFactory


def test_version_flag_prints_the_installed_package_version(
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert main(["--version"]) == 0
    output = capsys.readouterr().out
    assert output == f"medleyplay {version('medleyplay')}\n"
    assert re.fullmatch(r"medleyplay \d+\.\d+\.\d+\S*\n", output)


def test_running_the_module_with_version_exits_successfully(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(sys, "argv", ["medleyplay", "--version"])
    # runpy warns when the module it is about to execute is already imported.
    monkeypatch.delitem(sys.modules, "medleyplay.__main__")

    with pytest.raises(SystemExit) as exit_info:
        runpy.run_module("medleyplay", run_name="__main__")

    assert exit_info.value.code == 0
    assert capsys.readouterr().out.startswith("medleyplay ")


@pytest.mark.usefixtures("data_dir")
def test_no_arguments_exits_successfully() -> None:
    assert main([]) == 0


def test_status_json_does_not_create_a_data_directory(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    missing = tmp_path / "not-started"

    assert main(["status", "--data-dir", str(missing), "--json"]) == 0

    reply = json.loads(capsys.readouterr().out)
    assert reply["data_dir"] == str(missing)
    assert reply["state"] == "unavailable"
    assert not missing.exists()


@pytest.mark.parametrize(
    "command",
    [
        pytest.param(("serve", "--console", "--dry-run"), marks=pytest.mark.posix_only),
        ("--dry-run", "service", "start"),
        ("server", "stop", "--yes", "--dry-run"),
        ("service", "restart", "--yes", "--dry-run"),
        ("server", "start", "--safe-mode", "--port", "8123", "--dry-run"),
        ("server", "log", "--dry-run"),
        pytest.param(("service", "install", "--dry-run", "--yes"), marks=pytest.mark.posix_only),
        ("reset-password", "alice", "--dry-run"),
        ("devices", "--dry-run", "choose", "allow-all"),
        ("share", "start", "192.168.1.40", "--dry-run"),
        ("share", "stop", "--dry-run"),
        ("download", "lookup", "BV1Xx41117Tz", "--dry-run"),
        ("download", "--dry-run", "confirm", "14", "--part", "2", "--yes"),
        ("download", "import", "6", "missing.m4a", "--yes", "--dry-run"),
        ("download", "retry", "12", "--yes", "--dry-run"),
        ("download", "cancel", "12", "--yes", "--dry-run"),
        ("migrate", "data", "--to", "not-created", "--apply", "--yes", "--dry-run"),
        pytest.param(
            (
                "migrate",
                "service",
                "--python",
                "/not-an-executable",
                "--apply",
                "--yes",
                "--dry-run",
            ),
            marks=pytest.mark.posix_only,
        ),
        ("move-data", "not-created", "--dry-run"),
    ],
)
def test_dry_runs_do_not_authenticate_take_locks_start_services_or_create_data(
    command: tuple[str, ...],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    directory = tmp_path / "nonexistent"

    def unexpected(*_: object, **_kwargs: object) -> Never:
        pytest.fail("A preview must stop before connecting, starting a service, or taking a lock")

    for boundary in (
        "medleyplay.__main__.data_access",
        "medleyplay.console_commands.data_migration",
        "medleyplay.__main__._share",
        "medleyplay.console_service.runtime_lock",
        "medleyplay.console_service._launch",
        "medleyplay.console_lifecycle.start_background",
        "medleyplay.console_lifecycle.read_server_log",
    ):
        monkeypatch.setattr(boundary, unexpected)
    monkeypatch.setattr(MacService, "handoff_plan", unexpected)
    monkeypatch.setattr(ConsoleClient, "ready", unexpected)
    monkeypatch.setattr(ConsoleClient, "sign_in", unexpected)
    monkeypatch.setattr(ConsoleClient, "call", unexpected)

    code = main(
        ["--data-dir", str(directory), *command], serve=unexpected, read_password=unexpected
    )

    assert code == 0
    result = capsys.readouterr()
    assert f"Dry run for {directory}:" in result.out
    assert not directory.exists()


def test_download_dry_run_json_does_not_print_the_supplied_link(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert (
        main(
            [
                "--data-dir",
                str(tmp_path),
                "download",
                "--json",
                "lookup",
                "https://example.test/a?token=private",
                "--dry-run",
            ]
        )
        == 0
    )

    output = capsys.readouterr().out
    assert "token=private" not in output
    assert json.loads(output) == {
        "schema": 1,
        "dry_run": True,
        "action": "download.lookup",
        "data_dir": str(tmp_path),
        "detail": "Queue a lookup for the supplied link or code.",
    }


def test_storage_json_keeps_the_account_prompt_off_stdout(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    class TerminalInput(StringIO):
        def isatty(self) -> bool:
            return True

    def call(_: ConsoleClient, method: str, path: str, body: JsonValue = None) -> JsonValue:
        assert (method, path) == ("GET", "/api/storage")
        assert body is None
        return {"free": 1024}

    monkeypatch.setattr(sys, "stdin", TerminalInput("alice\n"))
    monkeypatch.setattr("getpass.getpass", lambda _: PASSWORD)
    monkeypatch.setattr(ConsoleClient, "ready", lambda _: Readiness(1, "0.0.0"))
    monkeypatch.setattr(ConsoleClient, "sign_in", lambda *_: None)
    monkeypatch.setattr(ConsoleClient, "call", call)

    assert main(["storage", "--json", "--data-dir", str(tmp_path)]) == 0

    output = capsys.readouterr()
    assert json.loads(output.out) == {"free": 1024}
    assert "Account:" in output.err


@pytest.fixture
def data_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("MEDLEYPLAY_DATA_DIR", str(tmp_path))
    return tmp_path


def _answers(*answers: str) -> Iterator[str]:
    return iter(answers)


def _household_with_alice(data_dir: Path) -> None:
    """Create Alice, the first admin, in the database in `data_dir`."""
    engine = open_database(data_dir)
    build_services(engine, data_dir).accounts.create_first_admin(NewAccountFactory.admin())
    engine.dispose()


def test_serve_starts_the_server_on_the_requested_address(data_dir: Path) -> None:
    started: list[tuple[Settings, str, int]] = []

    exit_code = main(
        ["serve", "--host", "127.0.0.1", "--port", "8123"],
        serve=lambda settings, host, port: started.append((settings, host, port)),
    )

    assert exit_code == 0
    [(settings, host, port)] = started
    assert (settings.data_dir, host, port) == (data_dir, "127.0.0.1", 8123)


@pytest.mark.usefixtures("data_dir")
def test_serve_listens_on_every_interface_at_port_8000_by_default() -> None:
    started: list[tuple[str, int]] = []

    main(["serve"], serve=lambda _, host, port: started.append((host, port)))

    assert started == [("0.0.0.0", 8000)]  # noqa: S104 -- the default under test


@pytest.mark.usefixtures("data_dir")
def test_serve_passes_on_stopping_when_its_input_closes() -> None:
    started: list[bool] = []

    main(
        ["serve", "--stop-on-stdin-close"],
        serve=lambda settings, _, __: started.append(settings.stop_on_stdin_close),
    )

    assert started == [True]


@pytest.mark.usefixtures("data_dir")
def test_serve_refuses_the_console_where_the_system_keeps_none(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr("medleyplay.__main__.console_available", lambda: False)
    started: list[Settings] = []

    exit_code = main(["serve", "--console"], serve=lambda settings, _, __: started.append(settings))

    assert (exit_code != 0, started) == (True, [])
    assert "console is unavailable on this system" in capsys.readouterr().err


@pytest.mark.usefixtures("data_dir")
def test_serve_refuses_to_stop_on_input_it_does_not_have(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(sys, "stdin", None)
    started: list[Settings] = []

    exit_code = main(
        ["serve", "--stop-on-stdin-close"], serve=lambda settings, _, __: started.append(settings)
    )

    assert (exit_code != 0, started) == (True, [])
    assert "no standard input" in capsys.readouterr().err


@pytest.mark.usefixtures("data_dir")
def test_the_share_pilot_keeps_uvicorn_on_loopback(tmp_path: Path) -> None:
    started: list[tuple[Settings, str]] = []
    bundle = tmp_path / "Medleyplay Share.app"

    exit_code = main(
        ["serve", "--share-app", str(bundle)],
        platform="darwin",
        serve=lambda settings, host, _: started.append((settings, host)),
    )

    assert exit_code == 0
    [(settings, host)] = started
    assert (settings.share_app, host) == (bundle, "127.0.0.1")


@pytest.mark.posix_only
@pytest.mark.parametrize("capture", [False, True], ids=["terminal", "captured"])
def test_an_unavailable_share_helper_keeps_the_managed_host_on_loopback(
    data_dir: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    *,
    capture: bool,
) -> None:
    started: list[tuple[str, bool]] = []

    def observe(
        server: uvicorn.Server,
        app: ASGIApp,
        control: ShareControl,
        port: int,
        *,
        console: socket.socket,
    ) -> None:
        assert console.family == socket.AF_UNIX
        with TestClient(app, base_url="http://127.0.0.1", client=HOST_PEER) as client:
            assert client.get("/api/setup").json()["set_up"] is False
            set_up_as_alice(client)
            sharing = client.get("/api/lan-sharing")
            assert sharing.status_code == 200
            assert sharing.json()["issue"] == "helper_unavailable"
            started.append((server.config.host, control.available))

    monkeypatch.setattr("medleyplay.lan_sharing.run_managed", observe)
    monkeypatch.setattr("medleyplay.application.network.read_share_connection", lambda *_: None)

    bundle = data_dir / "missing.app"
    args = ["server", "run", "--share-helper", str(bundle)]
    if capture:
        args.append("--capture-log")

    exit_code = main(args, platform="darwin")

    assert exit_code == 0
    assert started == [("127.0.0.1", False)]
    log = server_log(data_dir).read_text(encoding="utf-8") if capture else capsys.readouterr().err
    assert str(bundle) in log
    assert "Fix the helper and restart" in log


@pytest.mark.parametrize("flag", [[], ["--shareable"]], ids=["no-opt-in", "opt-in"])
@pytest.mark.usefixtures("data_dir")
def test_the_recommended_helper_is_only_selected_when_requested(
    flag: list[str], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("medleyplay.host_os.locations.user_home", lambda: tmp_path)
    helper = tmp_path / "Applications" / "Medleyplay Share.app"
    helper.mkdir(parents=True)
    started: list[tuple[Path | None, str]] = []

    result = main(
        ["server", "run", *flag],
        platform="darwin",
        serve=lambda settings, host, _: started.append((settings.share_app, host)),
    )

    assert result == 0
    expected_host = "127.0.0.1" if flag else "0.0.0.0"  # noqa: S104 -- the default under test
    assert started == [(helper if flag else None, expected_host)]


@pytest.mark.posix_only
@pytest.mark.usefixtures("data_dir")
def test_preview_rejects_a_helper_path_with_an_unknown_home_folder(
    capsys: pytest.CaptureFixture[str],
) -> None:
    path = "~medleyplay-no-such-account/Medleyplay Share.app"

    result = main(["server", "run", "--share-helper", path, "--dry-run"], platform="darwin")

    assert result == 1
    error = capsys.readouterr().err
    assert "medleyplay-no-such-account" in error
    assert "Medleyplay Share.app" in error
    assert "absolute path" in error


@pytest.mark.usefixtures("data_dir")
def test_launch_refuses_conflicting_legacy_and_new_helper_paths(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    args = [
        "server",
        "run",
        "--share-helper",
        str(tmp_path / "Current.app"),
        "--share-app",
        str(tmp_path / "Earlier.app"),
        "--dry-run",
    ]

    assert main(args, platform="darwin") == 1

    assert "Choose one path" in capsys.readouterr().err


@pytest.mark.usefixtures("data_dir")
def test_the_share_pilot_refuses_a_lan_facing_uvicorn_bind(
    capsys: pytest.CaptureFixture[str],
) -> None:
    def do_not_serve(settings: Settings, host: str, port: int) -> None:
        pytest.fail("The pilot accepted a LAN-facing Uvicorn address")

    code = main(
        ["serve", "--share-app", "Share.app", "--host", "192.168.4.30"],
        platform="darwin",
        serve=do_not_serve,
    )

    assert code == 1
    assert "private host listener" in capsys.readouterr().err


@pytest.mark.parametrize(("arguments", "safe_mode"), [([], False), (["--safe-mode"], True)])
@pytest.mark.usefixtures("data_dir")
def test_serve_starts_in_safe_mode_only_when_asked(
    arguments: list[str], *, safe_mode: bool
) -> None:
    started: list[Settings] = []

    main(["serve", *arguments], serve=lambda settings, _, __: started.append(settings))

    assert [settings.safe_mode for settings in started] == [safe_mode]


def _build_only(settings: Settings, host: str, port: int) -> None:
    """Build the app as `serve` does, without listening."""
    build_app(settings)


async def _endless_stream(scope: Scope, _: Receive, send: Send) -> None:
    """Answer every request with an event stream that never ends, as a page's `/api/events`."""
    if scope["type"] != "http":
        return
    headers = [(b"content-type", b"text/event-stream")]
    await send({"type": "http.response.start", "status": 200, "headers": headers})
    while True:
        await send({"type": "http.response.body", "body": b": still here\n\n", "more_body": True})
        await asyncio.sleep(0.1)


def test_a_stopping_server_closes_an_open_event_stream_rather_than_wait_for_it() -> None:
    listener = socket.create_server(("127.0.0.1", 0))
    server = uvicorn.Server(server_config(_endless_stream, "127.0.0.1", 0))
    running = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    running.start()
    while not server.started:
        time.sleep(0.01)
    page = socket.create_connection(listener.getsockname())
    page.sendall(b"GET /api/events HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
    assert page.recv(1024).startswith(b"HTTP/1.1 200")

    stopped_at = time.monotonic()
    server.should_exit = True
    running.join(timeout=SHUTDOWN_GRACE_SECONDS + 5)

    page.close()
    assert not running.is_alive()
    assert time.monotonic() - stopped_at < SHUTDOWN_GRACE_SECONDS + 2


def test_serve_with_an_invalid_config_file_fails_with_the_reason(
    data_dir: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (data_dir / "medleyplay.toml").write_text("multiple_accounts = = 1", encoding="utf-8")

    exit_code = main(["serve"], serve=_build_only)

    assert exit_code == 1
    assert "isn't valid TOML" in capsys.readouterr().err


def test_reset_password_sets_the_new_password(
    data_dir: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _household_with_alice(data_dir)
    answers = _answers("a brand new password", "a brand new password")

    exit_code = main(["reset-password", "alice"], read_password=lambda _: next(answers))

    assert exit_code == 0
    assert "signed it out everywhere" in capsys.readouterr().out
    engine = open_database(data_dir)
    signed_in = build_services(engine, data_dir).accounts.sign_in("alice", "a brand new password")
    engine.dispose()
    assert signed_in.account.username == "alice"


def test_reset_password_changes_nothing_when_the_repeat_differs(
    data_dir: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _household_with_alice(data_dir)
    answers = _answers("a brand new password", "a different password")

    exit_code = main(["reset-password", "alice"], read_password=lambda _: next(answers))

    assert exit_code == 1
    assert "don't match" in capsys.readouterr().err
    engine = open_database(data_dir)
    assert (
        build_services(engine, data_dir).accounts.sign_in("alice", PASSWORD).account.username
        == "alice"
    )
    engine.dispose()


@pytest.mark.usefixtures("data_dir")
def test_reset_password_for_an_unknown_username_fails_with_the_reason(
    capsys: pytest.CaptureFixture[str],
) -> None:
    answers = _answers("a brand new password", "a brand new password")

    exit_code = main(["reset-password", "nobody"], read_password=lambda _: next(answers))

    assert exit_code == 1
    assert "'nobody'" in capsys.readouterr().err


SAFARI_ON_IPHONE = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15"
    " (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
)


def _household_with_a_named_phone(data_dir: Path) -> None:
    """Alice's household, asking first, with one phone allowed and named "Mia's phone"."""
    engine = open_database(data_dir)
    services = build_services(engine, data_dir)
    alice = services.accounts.create_first_admin(NewAccountFactory.admin()).account
    devices = services.devices
    devices.ask(Visit(None, "192.168.1.23", host=False), SAFARI_ON_IPHONE, session_token=None)
    phone = devices.allow(alice, devices.devices(alice).waiting[0].id)
    devices.rename(alice, phone.id, "Mia's phone")
    engine.dispose()


def _admission_in(data_dir: Path) -> Admission:
    engine = open_database(data_dir)
    try:
        return build_services(engine, data_dir).devices.terminal_view().admission
    finally:
        engine.dispose()


def test_devices_lists_the_choice_and_each_allowed_device(
    data_dir: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _household_with_a_named_phone(data_dir)

    exit_code = main(["devices"])

    lines = capsys.readouterr().out.splitlines()
    assert exit_code == 0
    assert lines[:2] == [f"Data folder: {data_dir}", "New devices: Ask first"]
    assert "Mia's phone (Safari on iPhone), 192.168.1.23" in lines[3]


def test_devices_choose_allow_all_lets_new_devices_in_and_says_who_can_reach_sign_in(
    data_dir: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _household_with_a_named_phone(data_dir)

    exit_code = main(["devices", "choose", "allow-all"])

    assert exit_code == 0
    assert _admission_in(data_dir) is Admission.EVERYONE
    assert "Anyone on this network can reach the sign-in form" in capsys.readouterr().out


def test_devices_refuses_while_a_server_uses_the_data_folder(
    data_dir: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _household_with_a_named_phone(data_dir)

    with hold_instance_lock(data_dir):
        exit_code = main(["devices", "choose", "allow-all"])

    assert exit_code == 1
    assert "ssh -L" in capsys.readouterr().err
    assert _admission_in(data_dir) is Admission.ASK


def test_devices_refuses_a_data_folder_with_no_database(
    data_dir: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    exit_code = main(["devices"])

    assert exit_code == 1
    assert str(data_dir) in capsys.readouterr().err
    assert list(data_dir.iterdir()) == []


# Where the data folder is, and moving it.


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A home folder with no data folder chosen, as on a Mac that never set one."""
    folder = tmp_path / "home"
    folder.mkdir()
    monkeypatch.setenv("HOME", str(folder))
    monkeypatch.delenv("MEDLEYPLAY_DATA_DIR", raising=False)
    return folder


def _former_folder_with_alice(home: Path) -> Path:
    """The data folder where medleyplay kept it on a Mac before, its household Alice's."""
    former = home / "Library" / "Application Support" / "medleyplay"
    _household_with_alice(former)
    return former


def _serve_on_a_mac(*, interactive: bool = True, arguments: tuple[str, ...] = ()) -> list[Path]:
    """Run `serve` as on a Mac and return the selected data folder."""
    served: list[Path] = []
    main(
        ["serve", *arguments],
        serve=lambda settings, _, __: served.append(settings.data_dir),
        interactive=lambda: interactive,
        platform="darwin",
    )
    return served


@pytest.mark.posix_only
def test_on_a_mac_serve_keeps_its_data_in_the_music_folder(home: Path) -> None:
    assert _serve_on_a_mac() == [home / "Music" / "medleyplay"]


@pytest.mark.posix_only
def test_serve_does_not_prompt_or_move_data_from_the_former_default(home: Path) -> None:
    former = _former_folder_with_alice(home)

    served = _serve_on_a_mac()

    music = home / "Music" / "medleyplay"
    assert served == [former]
    assert (former / "medleyplay.sqlite3").exists()
    assert not music.exists()


@pytest.mark.posix_only
def test_serve_that_cannot_ask_keeps_the_data_where_it_was_and_says_how_to_move_it(
    home: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    former = _former_folder_with_alice(home)

    served = _serve_on_a_mac(interactive=False)

    assert served == [former]
    assert "medleyplay migrate plan" in capsys.readouterr().err


def test_serve_never_asks_about_a_folder_chosen_with_data_dir(home: Path, tmp_path: Path) -> None:
    _former_folder_with_alice(home)
    chosen = tmp_path / "chosen"

    served = _serve_on_a_mac(arguments=("--data-dir", str(chosen)))

    assert served == [chosen]


def test_data_dir_chooses_the_folder_of_any_command(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    chosen = tmp_path / "chosen"
    _household_with_alice(chosen)

    exit_code = main(["devices", "--data-dir", str(chosen)])

    assert exit_code == 0
    assert capsys.readouterr().out.startswith(f"Data folder: {chosen}\n")


def test_data_migration_copies_the_folder_and_prints_the_new_invocation(
    data_dir: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    source = data_dir / "medleyplay"
    _household_with_alice(source)
    target = tmp_path / "elsewhere"

    exit_code = main(
        [
            "migrate",
            "data",
            "--data-dir",
            str(source),
            "--to",
            str(target),
            "--apply",
            "--yes",
        ]
    )

    out = capsys.readouterr().out
    assert exit_code == 0
    assert (source / "medleyplay.sqlite3").exists()
    assert (target / "medleyplay.sqlite3").exists()
    assert f"Copy from {source} to {target}" in out
    assert f"--data-dir {target}" in out


def test_migration_preview_leaves_the_former_folder_in_place(
    home: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    former = _former_folder_with_alice(home)

    target = home / "Music" / "medleyplay"
    exit_code = main(["migrate", "data", "--to", str(target)], platform="darwin")

    assert exit_code == 0
    assert (former / "medleyplay.sqlite3").exists()
    assert not target.exists()
    assert "Preview only" in capsys.readouterr().out


def test_explicit_move_data_keeps_the_existing_positional_command(tmp_path: Path) -> None:
    source, target = tmp_path / "old", tmp_path / "new"
    _household_with_alice(source)

    code = main(["move-data", "--data-dir", str(source), str(target)])

    assert code == 0
    assert not source.exists()
    assert (target / "medleyplay.sqlite3").is_file()


def test_reset_password_does_not_open_a_database_during_migration(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def no_prompt(_: str) -> str:
        pytest.fail("A migrating data folder must be refused before prompting")

    destination = tmp_path / "undeclared"
    with data_migration(tmp_path / "original", destination):
        code = main(
            ["reset-password", "alice", "--data-dir", str(destination)], read_password=no_prompt
        )

    assert code == FOLDER_IN_USE
    assert "Another operation" in capsys.readouterr().err
    assert not destination.exists()


def test_move_data_refuses_while_a_server_uses_the_data_folder(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    source = tmp_path / "data"
    _household_with_alice(source)

    with hold_instance_lock(source):
        exit_code = main(
            [
                "migrate",
                "data",
                "--data-dir",
                str(source),
                "--to",
                str(tmp_path / "new"),
                "--apply",
                "--yes",
            ]
        )

    assert exit_code == 1
    assert "Stop it first" in capsys.readouterr().err
    assert (source / "medleyplay.sqlite3").exists()
    assert not (tmp_path / "new").exists()


def test_move_data_says_why_it_refuses_a_folder_that_holds_files(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    source = tmp_path / "data"
    _household_with_alice(source)
    taken = tmp_path / "taken"
    taken.mkdir()
    (taken / "mine.txt").write_text("not medleyplay's")

    exit_code = main(
        [
            "migrate",
            "data",
            "--data-dir",
            str(source),
            "--to",
            str(taken),
            "--apply",
            "--yes",
        ]
    )

    assert exit_code == 1
    assert "already holds files" in capsys.readouterr().err
    assert (source / "medleyplay.sqlite3").exists()


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def _serves_the_player(port: int, within: float) -> bool:
    deadline = time.monotonic() + within
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=2) as reply:  # nosec B310 -- the test's own server
                return bool(reply.status == 200)
        except OSError:
            time.sleep(0.5)
    return False


# Runs `python -m medleyplay ARGS` with its runtime folders in argv[1] and its server id
# counter in argv[2], so a real server started by a test leaves the account's alone.
_SCRATCH_SERVER = """
import runpy, sys
from pathlib import Path
from medleyplay import local_runtime
runtime, state = Path(sys.argv.pop(1)), Path(sys.argv.pop(1))
local_runtime._ROOT = runtime
local_runtime._id_state_folder = lambda: state
runpy.run_module("medleyplay", run_name="__main__", alter_sys=True)
"""
# A Unix socket's path is limited to about 100 bytes, which pytest's folders can exceed.
_SHORT_TEMP: Final = None if sys.platform == "win32" else "/tmp"  # noqa: S108  # nosec B108 -- a private folder from mkdtemp


def test_the_server_runs_and_stops_once_its_input_closes(tmp_path: Path) -> None:
    data = tmp_path / "data"
    data.mkdir()
    (data / "medleyplay.toml").write_text(
        """
        [[mode.checks]]
        url = "http://127.0.0.1:1/medleyplay-test"
        status = 204
        """,
        encoding="utf-8",
    )
    port = _free_port()
    runtime = Path(tempfile.mkdtemp(prefix="medleyplay-test-", dir=_SHORT_TEMP))
    log = tmp_path / "server.log"
    with log.open("wb") as errors:
        server = subprocess.Popen(  # noqa: S603  # nosec B603 -- this interpreter, the server's own module
            [
                sys.executable,
                "-c",
                _SCRATCH_SERVER,
                str(runtime),
                str(tmp_path / "state"),
                "server",
                "run",
                "--data-dir",
                str(data),
                "--safe-mode",
                "--capture-log",
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
                "--stop-on-stdin-close",
            ],
            stdin=subprocess.PIPE,
            stdout=errors,
            stderr=errors,
            creationflags=CREATION_FLAGS,
        )
    try:
        answered = _serves_the_player(port, within=90)
        assert server.stdin is not None
        server.stdin.close()

        stopped = server.wait(60)

        assert (answered, stopped) == (True, 0), log.read_text(errors="replace")
    finally:
        if server.poll() is None:
            server.kill()
            server.wait()
        shutil.rmtree(runtime, ignore_errors=True)


# On Windows a virtual environment's python.exe is a launcher that runs the real
# interpreter as its child, so the server's own process ID differs from the one started.
_BEHIND_A_LAUNCHER: Final = sys.platform == "win32" and sys.prefix != sys.base_prefix


class _ScratchRuntime:
    """Runtime folders for real servers a test starts, apart from the account's own."""

    def __init__(self, tmp_path: Path) -> None:
        self.folder = Path(tempfile.mkdtemp(prefix="medleyplay-test-", dir=_SHORT_TEMP))
        self.state = tmp_path / "state"

    def command(self, data: Path, port: int, *options: str) -> list[str]:
        """`python -c … server run` on `data` and loopback `port`, in safe mode."""
        return [
            sys.executable,
            "-c",
            _SCRATCH_SERVER,
            str(self.folder),
            str(self.state),
            "server",
            "run",
            "--data-dir",
            str(data),
            "--safe-mode",
            "--capture-log",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            *options,
        ]


@pytest.fixture
def scratch_runtime(tmp_path: Path) -> Iterator[_ScratchRuntime]:
    runtime = _ScratchRuntime(tmp_path)
    yield runtime
    shutil.rmtree(runtime.folder, ignore_errors=True)


def _offline_data_folder(folder: Path) -> Path:
    """A data folder whose Mode check asks a closed local port, so the server stays offline."""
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


def _first_line(server: "subprocess.Popen[bytes]", within: float) -> bytes:
    """Read the server's first line of output, or nothing if none comes in time."""
    out = server.stdout
    assert out is not None
    lines: list[bytes] = []
    reader = threading.Thread(target=lambda: lines.append(out.readline()), daemon=True)
    reader.start()
    reader.join(within)
    return lines[0] if lines else b""


@contextlib.contextmanager
def _announcing_server(
    runtime: _ScratchRuntime, data: Path, port: int
) -> Iterator["subprocess.Popen[bytes]"]:
    """A real server started as the desktop app starts it, stopped when the block ends."""
    server = subprocess.Popen(  # noqa: S603  # nosec B603 -- this interpreter, the server's own module
        runtime.command(data, port, "--stop-on-stdin-close", "--announce-ready"),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        creationflags=CREATION_FLAGS,
    )
    try:
        yield server
    finally:
        if server.stdin is not None:
            server.stdin.close()
        try:
            server.wait(60)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait()
        if server.stdout is not None:
            server.stdout.close()


def test_a_server_started_by_an_app_says_once_it_is_ready(
    tmp_path: Path, scratch_runtime: _ScratchRuntime
) -> None:
    data = _offline_data_folder(tmp_path / "data")
    port = _free_port()

    with _announcing_server(scratch_runtime, data, port) as server:
        ready = json.loads(_first_line(server, within=90))
        answers = _serves_the_player(port, within=5)
        log = Path(ready["log"])
        logged = log.is_file()

    assert (log.name, logged) == ("server.log", True)
    assert ready == {
        "ready": True,
        "port": port,
        "pid": ready["pid"] if _BEHIND_A_LAUNCHER else server.pid,
        "data_dir": str(data),
        "version": version("medleyplay"),
        "log": str(log),
    }
    assert answers


def test_the_ready_line_names_no_log_for_a_server_that_captures_none(tmp_path: Path) -> None:
    out = io.StringIO()

    announce_ready(out, tmp_path, 8123, None)

    assert json.loads(out.getvalue())["log"] is None


def test_a_second_server_on_a_data_folder_in_use_exits_saying_so(
    tmp_path: Path, scratch_runtime: _ScratchRuntime
) -> None:
    data = _offline_data_folder(tmp_path / "data")

    with _announcing_server(scratch_runtime, data, _free_port()) as first:
        assert json.loads(_first_line(first, within=90))["ready"]
        second = subprocess.run(  # noqa: S603  # nosec B603 -- this interpreter, the server's own module
            scratch_runtime.command(data, _free_port()),
            capture_output=True,
            timeout=90,
            check=False,
            creationflags=CREATION_FLAGS,
        )

    assert second.returncode == FOLDER_IN_USE, second.stderr.decode(errors="replace")
    assert str(data) in second.stderr.decode(errors="replace")


def test_a_server_whose_port_another_program_holds_exits_saying_so(
    tmp_path: Path, scratch_runtime: _ScratchRuntime
) -> None:
    data = _offline_data_folder(tmp_path / "data")

    with socket.create_server(("127.0.0.1", 0)) as other_program:
        port = int(other_program.getsockname()[1])
        # Started as the app starts it: its input stays open while it runs.
        server = subprocess.Popen(  # noqa: S603  # nosec B603 -- this interpreter, the server's own module
            scratch_runtime.command(data, port, "--stop-on-stdin-close"),
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            creationflags=CREATION_FLAGS,
        )
        try:
            code = server.wait(90)
        finally:
            assert server.stdin is not None
            server.stdin.close()
            if server.poll() is None:
                server.kill()
                server.wait()
        assert server.stderr is not None
        errors = server.stderr.read().decode(errors="replace")
        server.stderr.close()

    assert code == PORT_BUSY, errors
    assert f"Port {port} can't be used" in errors


def test_a_server_on_a_data_folder_not_made_yet_starts_and_makes_it(
    tmp_path: Path, scratch_runtime: _ScratchRuntime
) -> None:
    data = tmp_path / "first run" / "data"
    port = _free_port()

    with _announcing_server(scratch_runtime, data, port) as server:
        ready = json.loads(_first_line(server, within=90) or b"{}")

    assert ready.get("data_dir") == str(data)
    assert data.is_dir()
