"""Grouped lifecycle commands select the right instance and keep previews read-only."""

import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from rich.text import Text

from medleyplay import local_runtime
from medleyplay.__main__ import main
from medleyplay.console_client import ConsoleClient, Readiness
from medleyplay.host_os.locks import lock, unlock
from medleyplay.local_runtime import canonical_folder


@pytest.fixture
def profile_state(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    home = tmp_path / "home"
    state = home / "AppData" / "Local" if sys.platform == "win32" else tmp_path / "state"
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("XDG_STATE_HOME", str(state))
    monkeypatch.setattr(local_runtime, "_ROOT", tmp_path / "run")
    return state


def test_grouped_commands_show_the_shared_cli_tree(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["--help"]) == 0
    help_text = Text.from_ansi(capsys.readouterr().out).plain
    assert "server " in help_text
    assert "service " in help_text
    assert "config " in help_text
    assert "bg " not in help_text

    assert main(["server", "log", "--help"]) == 0
    text = Text.from_ansi(capsys.readouterr().out).plain
    assert "--watch" in text
    assert "--follow" not in text


def test_help_explains_what_profiles_save_and_when_sharing_starts(
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert main(["server", "profile", "--help"]) == 0
    profile_help = Text.from_ansi(capsys.readouterr().out).plain
    assert all(term in profile_help for term in ("Library folder", "port", "Share helper"))

    assert main(["server", "start", "--help"]) == 0
    start_help = Text.from_ansi(capsys.readouterr().out).plain
    assert "--shareable" in start_help
    assert "--share-helper" in start_help
    assert "Auto" in start_help
    assert "--share-app" not in start_help
    assert "--no-shareable" not in start_help


def test_server_info_refuses_an_id_that_no_longer_exists(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr("medleyplay.console_client.discover", list)

    assert main(["server", "info", "--id", "7"]) == 1

    assert "No live server has ID 7" in capsys.readouterr().err


def test_root_folder_and_server_id_cannot_be_combined(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["--data-dir", str(tmp_path), "server", "stop", "--id", "7", "--dry-run"]) == 1

    assert "Choose only one of --id, --name, or --data-dir" in capsys.readouterr().err


def test_server_login_outside_the_repl_does_not_prompt(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["server", "login", "--data-dir", str(tmp_path), "--username", "alice"]) == 1

    assert "Start medleyplay without arguments" in capsys.readouterr().err


def test_grouped_config_can_inspect_startup_without_starting_a_server(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (tmp_path / "medleyplay.toml").write_text("multiple_accounts = true\n", encoding="utf-8")

    assert (
        main(
            [
                "config",
                "info",
                "startup.multiple_accounts",
                "--data-dir",
                str(tmp_path),
                "--json",
            ]
        )
        == 0
    )

    entry = json.loads(capsys.readouterr().out)
    assert entry["value"] is True
    assert entry["default"] is False
    assert entry["effect"] == "restart"
    assert not (tmp_path / "medleyplay.sqlite3").exists()


def test_a_malformed_old_alias_file_does_not_affect_live_or_service_discovery(
    tmp_path: Path,
    profile_state: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    directory = tmp_path / "library"
    legacy = profile_state / "medleyplay" / "instances.json"
    legacy.parent.mkdir(parents=True, mode=0o700)
    legacy.write_bytes(b"not a registry")
    legacy.chmod(0o600)
    ready = Readiness(42, "0.0.0", generation="a", server_id=7, name="studio")
    monkeypatch.setattr("medleyplay.console_client.discover", lambda: [(directory, ready)])
    monkeypatch.setattr(ConsoleClient, "ready", lambda _: ready)
    monkeypatch.setattr("medleyplay.console_lifecycle.installed_services", list)
    monkeypatch.setattr(
        "medleyplay.console_lifecycle.MacService",
        lambda folder: SimpleNamespace(
            data_dir=folder, path=tmp_path / "absent.plist", installed=lambda: False
        ),
    )

    assert main(["server", "info", "--name", "STUDIO", "--json"]) == 0
    info = json.loads(capsys.readouterr().out)
    assert info["data_dir"] == str(canonical_folder(directory))
    assert (info["name"], info["id"]) == ("studio", 7)
    assert main(["service", "list", "--json"]) == 0
    assert main(["service", "info", "--data-dir", str(directory), "--json"]) == 0
    assert main(["server", "profile", "list", "--json"]) == 0
    assert legacy.read_bytes() == b"not a registry"
    assert not directory.exists()


def test_explicit_folder_and_name_cannot_be_combined(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    result = main(["--data-dir", str(tmp_path / "second"), "status", "--name", "studio"])

    assert result == 1
    assert "either --name or --data-dir" in capsys.readouterr().err


def test_config_preview_validates_live_keys_without_opening_a_console(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def unexpected(_: ConsoleClient) -> Readiness:
        pytest.fail("A preview must not contact the selected server")

    monkeypatch.setattr(ConsoleClient, "ready", unexpected)
    options = ["--data-dir", str(tmp_path / "absent"), "--yes", "--dry-run"]

    assert main(["config", "reset", "live.storage_limit", *options]) == 0
    assert "running server's default" in capsys.readouterr().out
    assert main(["config", "update", "live.album_minutes", "601", *options]) == 1
    assert "1 to 600" in capsys.readouterr().err
    assert not (tmp_path / "absent").exists()


def test_config_does_not_repeat_invalid_startup_input(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (tmp_path / "medleyplay.toml").write_text(
        'multiple_accounts = "not-for-output"\n', encoding="utf-8"
    )

    result = main(
        [
            "config",
            "info",
            "startup.multiple_accounts",
            "--data-dir",
            str(tmp_path),
            "--json",
        ]
    )

    output = capsys.readouterr()
    assert result == 1
    assert "Invalid medleyplay.toml" in output.err
    assert "not-for-output" not in output.err


def test_a_profile_supplies_launch_defaults_without_becoming_a_live_selector(
    tmp_path: Path,
    profile_state: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    directory = tmp_path / "library"
    monkeypatch.setattr("medleyplay.console_client.discover", list)

    assert (
        main(
            [
                "server",
                "profile",
                "create",
                "Studio",
                "--data-dir",
                str(directory),
                "--port",
                "7801",
                "--yes",
            ]
        )
        == 0
    )
    capsys.readouterr()
    assert main(["server", "profile", "show", "studio", "--json"]) == 0
    profile = json.loads(capsys.readouterr().out)
    assert (profile["data_dir"], profile["port"]) == (str(canonical_folder(directory)), 7801)
    assert main(["server", "start", "--profile", "studio", "--dry-run"]) == 0
    assert "127.0.0.1:7801" in capsys.readouterr().out
    assert main(["server", "start", "--profile", "studio", "--port", "8000", "--dry-run"]) == 0
    assert "127.0.0.1:8000" in capsys.readouterr().out
    assert main(["status", "--name", "studio"]) == 1
    assert "No live server" in capsys.readouterr().err
    assert not directory.exists()


@pytest.mark.parametrize("clear_flag", ["--forget-share-helper", "--no-share-app"])
def test_profile_helper_can_be_overridden_for_one_launch_and_removed_from_the_recipe(
    clear_flag: str, tmp_path: Path, profile_state: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    directory = tmp_path / "library"
    saved = tmp_path / "Saved.app"
    override = tmp_path / "Override.app"
    create = ["server", "profile", "create", "studio", "--data-dir", str(directory)]
    assert main([*create, "--share-app", str(saved), "--yes"]) == 0
    capsys.readouterr()

    preview = ["server", "run", "--profile", "studio", "--shareable", "--dry-run"]
    assert main(preview, platform="darwin") == 0
    assert str(saved) in capsys.readouterr().out

    for mode, flags in (("start", []), ("run", ["--shareable"])):
        launch = [
            "server",
            mode,
            "--profile",
            "studio",
            "--share-helper",
            str(override),
            *flags,
            "--dry-run",
        ]
        assert main(launch, platform="darwin") == 0
        assert str(override) in capsys.readouterr().out

    show = ["server", "profile", "show", "studio", "--json"]
    assert main(show) == 0
    assert json.loads(capsys.readouterr().out)["share_app"] == str(canonical_folder(saved))
    assert main(["server", "profile", "update", "studio", clear_flag, "--yes"]) == 0
    capsys.readouterr()
    assert main(show) == 0
    assert json.loads(capsys.readouterr().out)["share_app"] is None


def test_shareable_profile_saves_the_recommended_helper_before_it_is_built(
    tmp_path: Path,
    profile_state: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    home = tmp_path / "home"
    monkeypatch.setattr("medleyplay.host_os.locations.user_home", lambda: home)
    helper = home / "Applications" / "Medleyplay Share.app"
    library = tmp_path / "library"
    create = ["server", "profile", "create", "studio", "--data-dir", str(library)]

    assert main([*create, "--shareable", "--yes"], platform="darwin") == 0
    capsys.readouterr()
    assert main(["server", "profile", "show", "studio", "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["share_app"] == str(canonical_folder(helper))
    assert main(["server", "start", "--profile", "studio", "--dry-run"], platform="darwin") == 0

    assert str(helper) in capsys.readouterr().out
    assert not library.exists()
    assert not helper.exists()


@pytest.mark.parametrize(
    "command",
    [
        ("server", "start"),
        ("server", "run"),
        ("server", "profile", "create", "studio"),
        ("service", "install"),
    ],
)
def test_shareable_refuses_unsupported_platforms_even_in_dry_run(
    command: tuple[str, ...], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    library = tmp_path / "library"

    result = main(
        [*command, "--data-dir", str(library), "--shareable", "--dry-run"], platform="win32"
    )

    assert result == 1
    assert "LAN sharing is available only on macOS" in capsys.readouterr().err
    assert not library.exists()


@pytest.mark.parametrize("clear_flag", ["--forget-share-helper", "--no-share-app"])
def test_profile_cannot_set_and_forget_the_helper_at_once(
    clear_flag: str, tmp_path: Path, profile_state: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    create = ["server", "profile", "create", "studio", "--data-dir", str(tmp_path / "library")]
    assert main([*create, "--yes"]) == 0
    capsys.readouterr()

    update = ["server", "profile", "update", "studio", "--shareable", clear_flag, "--yes"]
    assert main(update, platform="darwin") == 1

    assert "--forget-share-helper" in capsys.readouterr().err


def test_root_folder_conflicts_with_a_profile_before_launch(tmp_path: Path) -> None:
    assert (
        main(["--data-dir", str(tmp_path), "server", "start", "--profile", "test", "--dry-run"])
        == 1
    )


def test_creating_a_profile_in_dry_run_does_not_create_the_registry_or_library(
    tmp_path: Path, profile_state: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    directory = tmp_path / "library"
    args = ["server", "profile", "create", "studio", "--data-dir", str(directory)]

    assert main([*args, "--dry-run"]) == 0

    assert "Create launch profile 'studio'" in capsys.readouterr().out
    assert not profile_state.exists()
    assert not directory.exists()


def test_windows_profiles_do_not_use_a_state_override_outside_the_account_profile(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = tmp_path / "home"
    shared = tmp_path / "shared"
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("XDG_STATE_HOME", str(shared))
    monkeypatch.setenv("LOCALAPPDATA", str(shared))
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(local_runtime, "_ROOT", tmp_path / "run")
    args = ["server", "profile", "create", "studio", "--data-dir", str(tmp_path / "library")]

    assert main([*args, "--yes"], platform="win32") == 0

    assert (home / "AppData" / "Local" / "medleyplay" / "profiles.json").is_file()
    assert not shared.exists()


def test_a_profile_write_respects_the_registry_lock_even_with_a_different_runtime_root(
    tmp_path: Path, profile_state: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    directory = profile_state / "medleyplay"
    directory.mkdir(parents=True, mode=0o700)
    registry_lock = directory / "profiles.lock"
    registry_lock.touch(mode=0o600)
    args = ["server", "profile", "create", "studio", "--data-dir", str(tmp_path / "library")]
    with registry_lock.open("rb+") as held:
        lock(held.fileno())
        try:
            result = main([*args, "--yes"])
        finally:
            unlock(held.fileno())

    assert result == 10
    assert "Another operation is using" in capsys.readouterr().err
    assert not (directory / "profiles.json").exists()
