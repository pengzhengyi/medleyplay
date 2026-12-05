"""An inline command prompt with completion from the shared CLI."""

import shlex
from collections.abc import Callable, Iterable, Sequence

import typer
from prompt_toolkit import PromptSession
from prompt_toolkit.completion import CompleteEvent, Completer, Completion
from prompt_toolkit.document import Document
from typer.core import TyperCommand, TyperGroup

_SHORTCUTS = ("help", "exit", "quit", "logout")


class CommandCompleter(Completer):
    """Offer the same visible commands and options as the Typer CLI."""

    def __init__(self, root: TyperGroup) -> None:
        """Use command metadata only; completion does not run commands."""
        self._root = root

    def get_completions(
        self, document: Document, _complete_event: CompleteEvent
    ) -> Iterable[Completion]:
        """Complete the current command, subcommand, or option."""
        before = document.text_before_cursor
        try:
            words = shlex.split(before)
        except ValueError:
            return
        prefix = words.pop() if words and not before[-1].isspace() else ""
        asking_help = bool(words and words[0] in {"help", "?"})
        command = _selected(self._root, words[1:] if asking_help else words)
        candidates: set[str] = set()
        if isinstance(command, TyperGroup) and not prefix.startswith("-"):
            candidates.update(name for name, child in command.commands.items() if not child.hidden)
            if command is self._root and not words:
                candidates.update(_SHORTCUTS)
        if prefix.startswith("-"):
            candidates.add("--help")
            for param in command.params:
                if not getattr(param, "hidden", False):
                    candidates.update(param.opts)
        for value in sorted(candidates):
            if value.startswith(prefix) and value != prefix:
                yield Completion(value, start_position=-len(prefix))


def _selected(root: TyperGroup, words: Sequence[str]) -> TyperGroup | TyperCommand:
    command: TyperGroup | TyperCommand = root
    index = 0
    while isinstance(command, TyperGroup) and index < len(words):
        word = words[index]
        index += 1
        if word.startswith("-"):
            name, equals, _ = word.partition("=")
            option = next((param for param in command.params if name in param.opts), None)
            if not equals and option is not None and not getattr(option, "is_flag", False):
                index += 1
        elif isinstance(child := command.commands.get(word), (TyperGroup, TyperCommand)):
            command = child
        else:
            break
    return command


def run_repl(
    root: TyperGroup,
    invoke: Callable[[Sequence[str]], int],
    logout: Callable[[], None],
    *,
    session: PromptSession[str] | None = None,
) -> None:
    """Run each command inline until EOF or exit; retain no history on disk."""
    prompt = session or PromptSession(completer=CommandCompleter(root), complete_while_typing=False)
    typer.echo("MedleyPlay shell. Type help for commands, Tab to complete, or exit to leave.")
    while True:
        try:
            line = prompt.prompt("medleyplay> ")
        except EOFError:
            return
        except KeyboardInterrupt:
            continue
        try:
            args = shlex.split(line)
        except ValueError:
            typer.echo("Unfinished quote or escape. Re-enter the command.", err=True)
            continue
        if not args:
            continue
        command, *rest = args
        if command in {"exit", "quit"} and not rest:
            return
        if command == "logout" and not rest:
            logout()
        else:
            invoke([*rest, "--help"] if command in {"help", "?"} else args)
