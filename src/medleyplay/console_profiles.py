"""Persist launch settings independently from a Library and from live servers."""

import json
import os
import stat
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Annotated, Final, Literal

import typer
from pydantic import BaseModel, ConfigDict, Field, JsonValue, ValidationError, field_validator

from medleyplay.console_commands import JsonFlag, Locate, _print, require_confirmation
from medleyplay.console_names import has_explicit_folder
from medleyplay.console_preview import DryRun, preview
from medleyplay.console_sharing import LegacyShareApp, SaveShareable, ShareHelper, ShareOptions
from medleyplay.host_os.files import OPEN_NOFOLLOW, OPEN_NONBLOCK, remove, replace, sync_folder
from medleyplay.host_os.privacy import owned_privately
from medleyplay.local_runtime import (
    LocalControlError,
    canonical_folder,
    normalize_name,
    private_file_lock,
)
from medleyplay.server import DEFAULT_PORT
from medleyplay.web.console_ingress import CONSOLE_UNAVAILABLE, console_available

AsName = Annotated[str | None, typer.Option("--as", help="Name this server for this run.")]
ProfileName = Annotated[
    str | None,
    typer.Option(
        help="Start with a saved Library folder, port, and optional Share helper. "
        "See server profile --help."
    ),
]
LaunchPort = Annotated[int | None, typer.Option(min=1, max=65535)]
_PORT = Annotated[int, typer.Option(min=1, max=65535)]
_ForgetShareHelper = Annotated[
    bool,
    typer.Option(
        "--forget-share-helper",
        help="Clear the helper for future launches. Does not stop sharing or make a "
        "foreground launch local-only; use --host 127.0.0.1 for that.",
    ),
]
_LegacyNoShareApp = Annotated[bool, typer.Option("--no-share-app", hidden=True)]
_MAX_BYTES: Final = 64 * 1024
_MAX_PROFILES: Final = 256


class LaunchProfile(BaseModel):
    """Store only settings chosen for startup, with neither credentials nor live identity."""

    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)

    data_dir: str
    port: int = Field(ge=1, le=65535)
    share_app: str | None = None

    @field_validator("data_dir", "share_app")
    @classmethod
    def absolute_path(cls, value: str | None) -> str | None:
        """Accept only paths independent of the next launcher's working directory."""
        if value is not None and ("\0" in value or not Path(value).is_absolute()):
            message = "Expected an absolute path."
            raise ValueError(message)
        return value


class _Profiles(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    schema_version: Literal[1]
    profiles: dict[str, LaunchProfile] = Field(max_length=_MAX_PROFILES)


def resolve_profile(
    context: typer.Context,
    profile: str | None,
    data_dir: Path | None,
    port: int | None,
    as_name: str | None,
    sharing: ShareOptions,
    platform: str,
) -> tuple[Path | None, int, str | None, Path | None]:
    """Apply one-run overrides without modifying the saved recipe."""
    if profile is not None and has_explicit_folder(context, data_dir):
        message = "Choose either --profile or --data-dir, not both."
        raise LocalControlError(message)
    saved = _get(normalize_name(profile)) if profile is not None else None
    live_name = normalize_name(as_name) if as_name is not None else None
    if live_name is not None and not console_available():
        raise LocalControlError(CONSOLE_UNAVAILABLE)
    if saved is not None:
        data_dir = Path(saved.data_dir)
        if canonical_folder(data_dir) != data_dir:
            message = "The profile folder now points to a different path. Update the profile first."
            raise LocalControlError(message)
        if port is None:
            port = saved.port
        if live_name is None and profile is not None and console_available():
            live_name = normalize_name(profile)
    return (
        data_dir.expanduser() if data_dir is not None else None,
        port if port is not None else DEFAULT_PORT,
        live_name,
        sharing.select(platform, saved.share_app if saved is not None else None),
    )


def add_profile_commands(server: typer.Typer, locate: Locate, platform: str) -> None:
    """Register offline launch profile commands under `server profile`."""
    group = typer.Typer(
        help="Save a Library folder, port, and optional macOS Share helper for future launches. "
        "Profiles do not start or change running servers.",
        no_args_is_help=True,
    )
    server.add_typer(group, name="profile")

    @group.command("list")
    def list_profiles(*, machine: JsonFlag = False) -> None:
        """List saved profiles, even when no server is running."""
        entries = _read(_file()).profiles
        _print(
            {"profiles": [_display(name, profile) for name, profile in sorted(entries.items())]},
            machine=machine,
        )

    @group.command("show")
    def show(name: str, *, machine: JsonFlag = False) -> None:
        """Show one saved launch profile."""
        key = normalize_name(name)
        _print(_display(key, _get(key)), machine=machine)

    @group.command("create")
    def create(  # noqa: PLR0913 -- options form the public command
        context: typer.Context,
        name: str,
        *,
        data_dir: Annotated[Path, typer.Option(help="Library folder to use at launch.")],
        port: _PORT = DEFAULT_PORT,
        shareable: SaveShareable = False,
        share_helper: ShareHelper = None,
        share_app: LegacyShareApp = None,
        yes: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        """Save where to start the server without starting it or creating the Library."""
        key = normalize_name(name)
        helper = ShareOptions(shareable, share_helper, share_app).select(platform)
        settings = _profile(locate(data_dir.expanduser()), port, helper)
        _change(context, key, settings, before=None, action="create", yes=yes, dry_run=dry_run)

    _add_update(group, locate, platform)

    @group.command("remove")
    def remove_profile(
        context: typer.Context, name: str, *, yes: bool = False, dry_run: DryRun = False
    ) -> None:
        """Forget a launch profile without removing its data or stopping a server."""
        key = normalize_name(name)
        before = _get(key)
        _change(context, key, None, before=before, action="remove", yes=yes, dry_run=dry_run)


def _add_update(group: typer.Typer, locate: Locate, platform: str) -> None:
    @group.command("update")
    def update(  # noqa: PLR0913 -- options form the public command
        context: typer.Context,
        name: str,
        *,
        data_dir: Path | None = None,
        port: LaunchPort = None,
        shareable: SaveShareable = False,
        share_helper: ShareHelper = None,
        share_app: LegacyShareApp = None,
        forget_share_helper: _ForgetShareHelper = False,
        no_share_app: _LegacyNoShareApp = False,
        yes: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        """Change the saved Library folder, port, or Share helper for future launches."""
        key = normalize_name(name)
        before = _get(key)
        helper = ShareOptions(shareable, share_helper, share_app).select(
            platform, before.share_app, forget=forget_share_helper or no_share_app
        )
        settings = LaunchProfile(
            data_dir=(
                before.data_dir
                if data_dir is None
                else str(canonical_folder(locate(data_dir.expanduser())))
            ),
            port=before.port if port is None else port,
            share_app=str(helper) if helper is not None else None,
        )
        _change(context, key, settings, before=before, action="update", yes=yes, dry_run=dry_run)


def _profile(folder: Path, port: int, helper: Path | None) -> LaunchProfile:
    return LaunchProfile(
        data_dir=str(canonical_folder(folder)),
        port=port,
        share_app=str(helper) if helper is not None else None,
    )


def _display(name: str, profile: LaunchProfile) -> dict[str, JsonValue]:
    return {
        "profile": name,
        "data_dir": profile.data_dir,
        "port": profile.port,
        "share_app": profile.share_app,
    }


def _change(
    context: typer.Context,
    key: str,
    after: LaunchProfile | None,
    *,
    before: LaunchProfile | None,
    action: Literal["create", "update", "remove"],
    yes: bool,
    dry_run: bool,
) -> None:
    selected = after if after is not None else before
    if selected is None:
        message = "A profile change must name its launch settings."
        raise ValueError(message)
    detail = f"{action.capitalize()} launch profile {key!r}."
    if preview(
        context,
        Path(selected.data_dir),
        f"server.profile.{action}",
        detail,
        dry_run=dry_run,
        options={"port": selected.port, "share_app": selected.share_app},
    ):
        return
    require_confirmation(detail, yes=yes)
    file = _file()
    _private_directory(file.parent, create=True)
    with private_file_lock(file.with_name("profiles.lock"), wait=False, busy_target=file):
        record = _read(file)
        if record.profiles.get(key) != before:
            message = (
                f"Profile {key!r} already exists or changed. Run medleyplay server profile show."
            )
            raise LocalControlError(message)
        if after is None:
            del record.profiles[key]
        else:
            record.profiles[key] = after
        _write(file, record)
    typer.echo(detail)


def _get(name: str) -> LaunchProfile:
    profile = _read(_file()).profiles.get(name)
    if profile is None:
        message = f"No launch profile is named {name!r}. Run medleyplay server profile list."
        raise LocalControlError(message)
    return profile


def _file() -> Path:
    if sys.platform == "win32":
        home = Path.home().resolve()
        file = home / "AppData" / "Local" / "medleyplay" / "profiles.json"
        if not file.resolve().is_relative_to(home):
            message = "Launch profiles must stay inside your Windows account profile."
            raise LocalControlError(message)
        return file
    state = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state")
    if not state.is_absolute():
        message = "XDG_STATE_HOME must be an absolute path."
        raise LocalControlError(message)
    return state / "medleyplay" / "profiles.json"


def _private_directory(folder: Path, *, create: bool = False) -> None:
    if create:
        folder.mkdir(parents=True, mode=0o700, exist_ok=True)
    info = folder.lstat()
    if not stat.S_ISDIR(info.st_mode) or not owned_privately(info):
        message = "Launch profiles must be inside a private directory you own."
        raise LocalControlError(message)


def _read(file: Path) -> _Profiles:
    try:
        _private_directory(file.parent)
        descriptor = os.open(file, os.O_RDONLY | OPEN_NONBLOCK | OPEN_NOFOLLOW)
    except FileNotFoundError:
        return _Profiles(schema_version=1, profiles={})
    with os.fdopen(descriptor, "rb") as stream:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or not owned_privately(info) or info.st_nlink != 1:
            message = "Will not read an unexpected launch profile registry."
            raise LocalControlError(message)
        contents = stream.read(_MAX_BYTES + 1)
    try:
        if len(contents) <= _MAX_BYTES:
            record = _Profiles.model_validate_json(contents)
            if all(normalize_name(name) == name for name in record.profiles):
                return record
    except (ValidationError, LocalControlError):
        pass
    message = "The launch profile registry is invalid."
    raise LocalControlError(message)


def _write(file: Path, record: _Profiles) -> None:
    contents = (json.dumps(record.model_dump(), sort_keys=True) + "\n").encode()
    if len(record.profiles) > _MAX_PROFILES or len(contents) > _MAX_BYTES:
        message = "The launch profile registry is full."
        raise LocalControlError(message)
    temporary: Path | None = None
    try:
        with NamedTemporaryFile(dir=file.parent, prefix=".profiles-", delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(contents)
            stream.flush()
            os.fsync(stream.fileno())
        replace(temporary, file)
        sync_folder(file.parent)
    finally:
        if temporary is not None:
            remove(temporary, missing_ok=True)
