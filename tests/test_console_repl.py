"""REPL input dispatches normal commands and completes from the same Typer tree."""

import sys
from collections.abc import Callable, Sequence
from io import StringIO
from pathlib import Path

import pytest
import typer
from prompt_toolkit import PromptSession
from prompt_toolkit.completion import CompleteEvent
from prompt_toolkit.document import Document
from prompt_toolkit.input import create_pipe_input
from prompt_toolkit.output import DummyOutput
from rich.text import Text
from typer.core import TyperGroup
from typer.main import get_command

from medleyplay import console_repl
from medleyplay.__main__ import main
from medleyplay.console_client import ConsoleClient, Readiness
from medleyplay.console_repl import CommandCompleter, run_repl
from medleyplay.console_service import MacService


def _commands() -> TyperGroup:
    app = typer.Typer()
    downloads = typer.Typer()
    app.add_typer(downloads, name="download")

    @app.command()
    def status() -> None:
        pass

    @downloads.command()
    def confirm(*, dry_run: bool = False) -> None:
        pass

    root = get_command(app)
    assert isinstance(root, TyperGroup)
    return root


def test_repl_shares_command_help_and_keeps_paths_as_one_argument() -> None:
    invocations: list[list[str]] = []

    def invoke(args: Sequence[str]) -> int:
        invocations.append(list(args))
        return 2 if args[0] == "bad-command" else 0

    with create_pipe_input() as pipe:
        pipe.send_text(
            'help download\nbad-command\nstatus\nmigrate data --to "/Music/My Library"\nexit\n'
        )
        prompt = PromptSession[str](input=pipe, output=DummyOutput())
        run_repl(_commands(), invoke, lambda: None, session=prompt)

    assert invocations == [
        ["download", "--help"],
        ["bad-command"],
        ["status"],
        ["migrate", "data", "--to", "/Music/My Library"],
    ]


def test_completion_follows_the_group_and_includes_its_options() -> None:
    completer = CommandCompleter(_commands())

    def complete(text: str) -> list[str]:
        return [
            item.text
            for item in completer.get_completions(
                Document(text), CompleteEvent(completion_requested=True)
            )
        ]

    assert complete("st") == ["status"]
    assert complete("download co") == ["confirm"]
    assert complete("help download co") == ["confirm"]
    assert complete("download confirm --dr") == ["--dry-run"]


def test_read_only_repl_runs_real_commands_with_the_same_root_settings(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def forbid_service(_: MacService, action: str) -> None:
        pytest.fail(f"Read-only shell tried to {action} a service")

    monkeypatch.setattr(MacService, "act", forbid_service)
    _enter_repl_with(
        monkeypatch,
        "help service restart\nnonsense\n--no-dry-run service restart --yes\n"
        "service restart --yes\nconfig reset live.storage_limit --yes\nexit\n",
    )

    assert main(["--dry-run", "--data-dir", str(tmp_path)], interactive=lambda: True) == 0

    output = capsys.readouterr()
    stdout = Text.from_ansi(output.out).plain
    stderr = Text.from_ansi(output.err).plain
    assert "Usage: medleyplay service restart" in stdout
    assert "nonsense" in stderr
    assert "no-dry-run" in stderr
    assert f"Dry run for {tmp_path}:" in stdout
    assert "running server's default" in stdout


def test_missing_local_file_does_not_close_the_repl(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    class TerminalInput(StringIO):
        def isatty(self) -> bool:
            return True

    monkeypatch.setattr(sys, "stdin", TerminalInput())
    monkeypatch.setattr("getpass.getpass", lambda _: "fixture")
    monkeypatch.setattr(ConsoleClient, "ready", lambda _: Readiness(1, "0.0.0"))
    monkeypatch.setattr(ConsoleClient, "sign_in", lambda *_: None)
    _enter_repl_with(
        monkeypatch, "download --username alice import 1 missing.m4a --yes\nstatus --json\nexit\n"
    )
    monkeypatch.chdir(tmp_path)

    assert main(["--data-dir", str(tmp_path)], interactive=lambda: True) == 0

    output = capsys.readouterr()
    assert "Local operation failed: No such file" in output.err
    assert '"state": "ready"' in output.out


def _enter_repl_with(monkeypatch: pytest.MonkeyPatch, commands: str) -> None:
    def feed(
        root: TyperGroup, invoke: Callable[[Sequence[str]], int], logout: Callable[[], None]
    ) -> None:
        with create_pipe_input() as pipe:
            pipe.send_text(commands)
            run_repl(
                root,
                invoke,
                logout,
                session=PromptSession[str](input=pipe, output=DummyOutput()),
            )

    monkeypatch.setattr(console_repl, "run_repl", feed)
    monkeypatch.setenv("TERM", "xterm")
