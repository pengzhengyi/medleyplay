"""Grouped lifecycle commands select the right instance and keep previews read-only."""

import json
from pathlib import Path

import pytest
from rich.text import Text

from medleyplay.__main__ import main
from medleyplay.console_client import ConsoleClient, Readiness
from medleyplay.console_names import save_name
from medleyplay.local_runtime import LocalControlError, canonical_folder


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


def test_rename_persists_a_case_insensitive_name_without_changing_the_library(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    directory = tmp_path / "library"
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    monkeypatch.setattr(ConsoleClient, "ready", lambda _: Readiness(42, "0.0.0", generation="a"))

    assert main(["server", "rename", "Studio", "--data-dir", str(directory), "--yes"]) == 0
    capsys.readouterr()
    assert main(["server", "info", "--name", "STUDIO", "--json"]) == 0

    info = json.loads(capsys.readouterr().out)
    assert info["data_dir"] == str(canonical_folder(directory))
    assert info["name"] == "studio"
    assert not directory.exists()


def test_explicit_folder_and_name_cannot_be_combined(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    save_name(tmp_path / "first", "studio")

    result = main(["--data-dir", str(tmp_path / "second"), "status", "--name", "studio"])

    assert result == 1
    assert "either --name or --data-dir" in capsys.readouterr().err


def test_duplicate_name_preserves_its_original_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    first = tmp_path / "one"
    save_name(first, "Studio")

    with pytest.raises(LocalControlError, match="already in use"):
        save_name(tmp_path / "two", "studio")
    assert (tmp_path / "state" / "medleyplay" / "instances.json").is_file()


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
