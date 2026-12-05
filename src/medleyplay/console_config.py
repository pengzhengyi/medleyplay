"""Inspect non-secret startup settings and manage selected live settings."""

from enum import StrEnum
from pathlib import Path
from typing import Annotated, Final

import typer
from pydantic import JsonValue, TypeAdapter, ValidationError

from medleyplay.config import CONFIG_FILE, Config, ConfigError, load_config
from medleyplay.console_client import ConsoleClient, ConsoleUnavailableError
from medleyplay.console_commands import (
    DataDir,
    JsonFlag,
    Locate,
    ReadPassword,
    UserName,
    _print,
    _Target,
    require_confirmation,
)
from medleyplay.console_names import InstanceName, ServerId, select_server
from medleyplay.console_presentation import print_rows
from medleyplay.console_preview import DryRun, dry_run_requested
from medleyplay.console_settings import CONFIG_PATH, LiveKey, LiveSetting, LiveValue
from medleyplay.domain.errors import InvalidInputError
from medleyplay.local_runtime import LocalControlError

_CATALOG: Final = TypeAdapter(dict[LiveKey, LiveSetting])
_STARTUP: Final = ("startup.multiple_accounts", "startup.plugins.bilibili.enabled")
_KEY = Annotated[str, typer.Argument(help="A qualified key shown by config list.")]


class _Scope(StrEnum):
    LIVE = "live"
    STARTUP = "startup"


def _check_startup_selector(scope: _Scope | None, *, live: bool) -> _Scope | None:
    if not live:
        return scope
    if scope is _Scope.STARTUP:
        message = "Use --data-dir to inspect startup settings, not a live server selector."
        raise LocalControlError(message)
    return _Scope.LIVE


def add_config_commands(app: typer.Typer, locate: Locate) -> None:
    """Register config commands on the shared command tree."""
    group = typer.Typer(
        help="Inspect or change settings. Example: medleyplay config info live.mode.",
        no_args_is_help=True,
    )
    app.add_typer(group, name="config")

    def target(
        context: typer.Context,
        data_dir: Path | None,
        name: str | None,
        server_id: int | None,
        username: str | None,
        *,
        password_stdin: bool,
        machine: bool = False,
    ) -> _Target:
        selected = select_server(context, locate, data_dir, name, server_id)
        return _Target(selected.folder, username, password_stdin, machine, selected.server_id)

    @group.command("list")
    def list_config(  # noqa: PLR0913 -- options form the public command
        context: typer.Context,
        *,
        scope: _Scope | None = None,
        data_dir: DataDir = None,
        name: InstanceName = None,
        server_id: ServerId = None,
        machine: JsonFlag = False,
        username: UserName = None,
        password_stdin: ReadPassword = False,
        dry_run: DryRun = False,
    ) -> None:
        """List supported values. Filter with --scope startup or --scope live."""
        scope = _check_startup_selector(scope, live=name is not None or server_id is not None)
        selected = target(
            context,
            data_dir,
            name,
            server_id,
            username,
            password_stdin=password_stdin,
            machine=machine,
        )
        entries: list[dict[str, JsonValue]] = []
        if scope is not _Scope.LIVE:
            config = _startup(selected.directory)
            entries.extend(_startup_view(key, config) for key in _STARTUP)
        if scope is not _Scope.STARTUP:
            entries.extend(
                _live_views(
                    selected,
                    tuple(LiveKey),
                    preview_only=dry_run_requested(
                        context,
                        dry_run=dry_run,
                    ),
                )
            )
        _print_list(entries, machine=machine)

    @group.command("info")
    def info(  # noqa: PLR0913 -- options form the public command
        context: typer.Context,
        key: _KEY,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        server_id: ServerId = None,
        machine: JsonFlag = False,
        username: UserName = None,
        password_stdin: ReadPassword = False,
        dry_run: DryRun = False,
    ) -> None:
        """Show the current value, default, source, allowed values, and effect."""
        _check_startup_selector(
            _Scope.STARTUP if key in _STARTUP else _Scope.LIVE,
            live=name is not None or server_id is not None,
        )
        selected = target(
            context,
            data_dir,
            name,
            server_id,
            username,
            password_stdin=password_stdin,
            machine=machine,
        )
        if key in _STARTUP:
            entry = _startup_view(key, _startup(selected.directory))
        else:
            [entry] = _live_views(
                selected,
                (_live_key(key),),
                preview_only=dry_run_requested(
                    context,
                    dry_run=dry_run,
                ),
            )
        _print(entry, machine=machine)

    @group.command("update")
    def update(  # noqa: PLR0913 -- options form the public command
        context: typer.Context,
        key: _KEY,
        value: str,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        server_id: ServerId = None,
        username: UserName = None,
        password_stdin: ReadPassword = False,
        yes: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        """Update one live setting as an Account admin."""
        setting = _writable_key(key)
        try:
            parsed = setting.parse(value)
        except InvalidInputError as error:
            raise LocalControlError(str(error)) from None
        _edit(
            target(context, data_dir, name, server_id, username, password_stdin=password_stdin),
            context,
            setting,
            parsed,
            dry_run=dry_run,
            yes=yes,
        )

    @group.command("reset")
    def reset(  # noqa: PLR0913 -- options form the public command
        context: typer.Context,
        key: _KEY,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        server_id: ServerId = None,
        username: UserName = None,
        password_stdin: ReadPassword = False,
        yes: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        """Restore one live setting to the running server's built-in default."""
        _edit(
            target(context, data_dir, name, server_id, username, password_stdin=password_stdin),
            context,
            _writable_key(key),
            None,
            reset=True,
            dry_run=dry_run,
            yes=yes,
        )


def _print_list(entries: list[dict[str, JsonValue]], *, machine: bool) -> None:
    if machine:
        rows: list[JsonValue] = list(entries)
        _print({"schema": 1, "settings": rows}, machine=True)
    else:
        print_rows(
            entries,
            (
                ("key", "Setting"),
                ("value", "Value"),
                ("default", "Default"),
                ("effect", "Takes effect"),
                ("detail", "Note"),
            ),
        )


def _startup(folder: Path) -> Config:
    try:
        return load_config(folder / CONFIG_FILE)
    except (ConfigError, UnicodeError):
        message = f"Invalid {CONFIG_FILE}. Open the file to fix the settings."
        raise LocalControlError(message) from None


def _startup_view(key: str, config: Config) -> dict[str, JsonValue]:
    defaults = Config()
    if key == "startup.multiple_accounts":
        value, default = config.multiple_accounts, defaults.multiple_accounts
    else:
        value = bool(config.enabled_plugins(("bilibili",)))
        default = bool(defaults.enabled_plugins(("bilibili",)))
    return {
        "key": key,
        "value": value,
        "default": default,
        "source": CONFIG_FILE,
        "allowed": "true | false",
        "effect": "restart",
        "writable": False,
    }


def _live_key(key: str) -> LiveKey:
    try:
        return LiveKey(key)
    except ValueError:
        message = "Unknown config key. Run medleyplay config list to see supported keys."
        raise LocalControlError(message) from None


def _writable_key(key: str) -> LiveKey:
    if key in _STARTUP:
        message = f"Edit {CONFIG_FILE} and restart the server to change this startup setting."
        raise LocalControlError(message)
    return _live_key(key)


def _live_views(
    target: _Target,
    keys: tuple[LiveKey, ...],
    *,
    preview_only: bool,
) -> list[dict[str, JsonValue]]:
    reason = _unavailable(target.client(), preview_only=preview_only)
    if reason is not None:
        return [{**_live_info(key), "state": "unavailable", "detail": reason} for key in keys]
    with target.connect() as client:
        values = _read_live(client)
    return [
        {**_live_info(key), "value": values[key].value, "default": values[key].default}
        for key in keys
    ]


def _unavailable(client: ConsoleClient, *, preview_only: bool) -> str | None:
    if preview_only:
        return "Dry run does not read live settings."
    try:
        ready = client.ready(timeout=0.25)
    except ConsoleUnavailableError:
        return "No running server answered for this folder. Run medleyplay server list."
    return None if ready.account_api else "Restart the server with --console to read live settings."


def _live_info(key: LiveKey) -> dict[str, JsonValue]:
    return {
        "key": key.value,
        "source": "running server",
        "allowed": key.allowed,
        "effect": "immediate",
        "writable": True,
        "write_access": "Account admin",
    }


def _read_live(client: ConsoleClient) -> dict[LiveKey, LiveSetting]:
    reply = client.call("GET", CONFIG_PATH)
    try:
        entries = _CATALOG.validate_python(reply)
        for key in LiveKey:
            key.validate_value(entries[key].value)
            key.validate_value(entries[key].default)
    except (KeyError, ValidationError, InvalidInputError):
        message = "The running server did not return valid console settings."
        raise LocalControlError(message) from None
    return entries


def _edit(
    target: _Target,
    context: typer.Context,
    key: LiveKey,
    value: LiveValue,
    *,
    reset: bool = False,
    dry_run: bool,
    yes: bool,
) -> None:
    action = "reset" if reset else "update"
    detail = (
        f"Reset {key} to the running server's default."
        if reset
        else f"Set {key} to {_show(value)}."
    )
    if target.preview(context, f"config.{action}", f"{detail}{_warning(key)}", dry_run=dry_run):
        return
    if reason := _unavailable(target.client(), preview_only=False):
        raise LocalControlError(reason)
    with target.connect() as client:
        current = _read_live(client)[key]
        selected = current.default if reset else value
        summary = f"{key} for {target.directory}: {_show(current.value)} -> {_show(selected)}."
        question = f"{summary}{_warning(key)}"
        if yes:
            typer.echo(question, err=True)
        require_confirmation(question, yes=yes)
        client.call(
            "PUT", f"{CONFIG_PATH}/{key}", {"value": selected, "revision": current.revision}
        )
    typer.echo(f"Saved {key}: {_show(selected)}.")


def _warning(key: LiveKey) -> str:
    if key is LiveKey.STORAGE_LIMIT:
        return " Lowering the storage limit may remove cached or downloaded copies."
    if key is LiveKey.MODE:
        return " Leaving Offline mode may let queued Jobs resume."
    return ""


def _show(value: LiveValue) -> str:
    return "none" if value is None else str(value)
