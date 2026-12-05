"""Canonical entry point for the interactive and scriptable MedleyPlay console."""

import dataclasses
import errno
import getpass
import json
import logging
import os
import socket
import sys
from collections.abc import Callable, Sequence
from contextlib import ExitStack
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Final, Literal, TextIO, override

import typer
from typer.core import TyperGroup
from typer.main import get_command

from medleyplay import __version__
from medleyplay.application.devices import DevicesView
from medleyplay.config import CONFIG_FILE, ConfigError, load_config
from medleyplay.console_client import safe_text
from medleyplay.console_commands import DataDir, add_console_commands, repl_sessions
from medleyplay.console_config import add_config_commands
from medleyplay.console_lifecycle import add_server_commands, add_service_commands
from medleyplay.console_logs import capture_logs, server_log
from medleyplay.console_preview import DryRun, preview
from medleyplay.console_profiles import AsName, LaunchPort, ProfileName, resolve_profile
from medleyplay.console_sharing import (
    LegacyShareApp,
    Shareable,
    ShareHelper,
    ShareOptions,
    require_mac_sharing,
)
from medleyplay.domain.devices import Admission
from medleyplay.domain.errors import MedleyplayError
from medleyplay.exit_codes import FOLDER_IN_USE, PORT_BUSY, SERVER_NAME_BUSY
from medleyplay.local_runtime import (
    DataFolderInUseError,
    LiveNameInUseError,
    LocalControlError,
    allocate_server_id,
    data_access,
    hold_live_name,
    private_runtime,
)
from medleyplay.persistence.database import database_path
from medleyplay.server import (
    NO_STANDARD_INPUT,
    AlreadyRunningError,
    Settings,
    build_app,
    build_services,
    default_data_dir,
    environment,
    former_data_dir,
    hold_instance_lock,
    open_database,
    stop_when_input_closes,
)
from medleyplay.web.console_ingress import (
    BACKGROUND_ENV,
    CONSOLE_UNAVAILABLE,
    ConsoleIngress,
    ServerListener,
    bind_console,
    console_available,
)

if TYPE_CHECKING:
    import uvicorn
    from fastapi import FastAPI
    from starlette.types import ASGIApp

    from medleyplay.lan_sharing import ShareControl

type ReadPassword = Callable[[str], str]
type SelectSettings = Callable[[Path | None], Settings]
type Serve = Callable[[Settings, str, int], None]

SHUTDOWN_GRACE_SECONDS: Final = 5
_CHOICES: Final = {
    "ask-first": Admission.ASK,
    "allow-all": Admission.EVERYONE,
    "block-new-devices": Admission.KNOWN,
}
_SHOWN: Final = {
    Admission.ASK: "Ask first",
    Admission.EVERYONE: "Allow all",
    Admission.KNOWN: "Block new devices",
}
_TUNNEL: Final = (
    "open the page on this computer through an SSH tunnel: "
    "ssh -L 8000:localhost:8000 <this computer>, then http://localhost:8000"
)


def main(
    argv: Sequence[str] | None = None,
    *,
    serve: Serve | None = None,
    read_password: ReadPassword = getpass.getpass,
    interactive: Callable[[], bool] = lambda: sys.stdin.isatty() and sys.stdout.isatty(),
    platform: str = sys.platform,
) -> int:
    """Run the canonical command and return its process exit code."""
    app = typer.Typer(
        name="medleyplay",
        no_args_is_help=False,
        add_completion=False,
        invoke_without_command=True,
        help="Manage and play your music locally. Example: medleyplay status --json",
        pretty_exceptions_enable=False,
    )
    root_folder: Path | None = None
    inside_shell = False

    def settings(data_dir: Path | None) -> Settings:
        selected = Settings.from_environment(environment(), platform)
        data_dir = data_dir if data_dir is not None else root_folder
        if data_dir is not None:
            return dataclasses.replace(selected, data_dir=data_dir, data_dir_chosen=True)
        return _resolved_settings(selected, platform)

    def locate(folder: Path | None) -> Path:
        return settings(folder).data_dir

    _add_server_commands(app, settings, serve or _run_server, read_password, platform)
    add_service_commands(app, locate, platform)
    add_config_commands(app, locate)
    add_console_commands(
        app,
        locate,
        lambda: default_data_dir(environment(), platform),
    )

    @app.callback()
    def root(
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        dry_run: DryRun = False,
        version: Annotated[bool, typer.Option("--version", is_eager=True)] = False,
    ) -> None:
        """Enter the command shell or run one command."""
        nonlocal root_folder, inside_shell
        root_folder = data_dir
        if version:
            typer.echo(f"medleyplay {__version__}")
            raise typer.Exit
        if context.invoked_subcommand is None:
            if not inside_shell and interactive() and os.environ.get("TERM") not in {"dumb", ""}:
                inside_shell = True
                _enter_repl(app, data_dir, dry_run=dry_run)
            else:
                typer.echo(context.get_help())

    return _invoke(app, argv)


def _enter_repl(app: typer.Typer, folder: Path | None, *, dry_run: bool) -> None:
    from medleyplay.console_repl import run_repl  # noqa: PLC0415 -- scripts do not need a prompt

    root = get_command(app)
    if not isinstance(root, TyperGroup):
        message = "The command shell needs a group of commands."
        raise LocalControlError(message)
    args = ["--data-dir", str(folder)] if folder is not None else []
    if dry_run:
        args.append("--dry-run")
    with repl_sessions() as logout:
        run_repl(root, lambda tokens: _invoke(app, [*args, *tokens]), logout)


def _invoke(app: typer.Typer, argv: Sequence[str] | None) -> int:
    try:
        app(args=None if argv is None else list(argv), prog_name="medleyplay")
    except SystemExit as error:
        return error.code if isinstance(error.code, int) else 1
    except (AlreadyRunningError, DataFolderInUseError, PortBusyError, LiveNameInUseError) as error:
        typer.echo(safe_text(str(error)), err=True)
        if isinstance(error, PortBusyError):
            return PORT_BUSY
        return SERVER_NAME_BUSY if isinstance(error, LiveNameInUseError) else FOLDER_IN_USE
    except (ConfigError, LocalControlError) as error:
        typer.echo("\n".join(safe_text(line) for line in str(error).split("\n")), err=True)
        return 1
    except OSError as error:
        detail = safe_text(error.strerror or str(error))
        typer.echo(f"Local operation failed: {detail}", err=True)
        return 1
    return 0


def _add_server_commands(
    app: typer.Typer,
    settings: SelectSettings,
    serve: Serve,
    read_password: ReadPassword,
    platform: str,
) -> None:
    group = typer.Typer(
        help="Manage live servers. Example: medleyplay server log --name studio --watch.",
        no_args_is_help=True,
    )
    app.add_typer(group, name="server")
    add_server_commands(group, lambda folder: settings(folder).data_dir, platform)

    @app.command("serve", hidden=True)
    @group.command("run")
    def serve_command(  # noqa: PLR0913 -- options form the public command
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        profile: ProfileName = None,
        as_name: AsName = None,
        host: str | None = None,
        port: LaunchPort = None,
        shareable: Shareable = False,
        share_helper: ShareHelper = None,
        share_app: LegacyShareApp = None,
        safe_mode: bool = False,
        console: Annotated[bool, typer.Option(help="Enable the private local console.")] = False,
        capture_log: Annotated[bool, typer.Option("--capture-log", hidden=True)] = False,
        stop_on_stdin_close: Annotated[
            bool,
            typer.Option(
                help=(
                    "Stop gracefully once standard input ends, as when the app that "
                    "started the server quits. Input that is already at its end stops "
                    "the server at once; on a terminal, only end of input does (Ctrl+D, or "
                    "Ctrl+Z then Enter on Windows)."
                )
            ),
        ] = False,
        announce_ready: Annotated[
            bool,
            typer.Option(
                help=(
                    "Print one JSON line once the server listens, with its port, process "
                    "ID, data folder, and version, for the app that started it."
                )
            ),
        ] = False,
        dry_run: DryRun = False,
    ) -> None:
        """Run the foreground server."""
        data_dir, port, live_name, share_app = resolve_profile(
            context,
            profile,
            data_dir,
            port,
            as_name,
            ShareOptions(shareable, share_helper, share_app),
            platform,
        )
        selected = settings(data_dir)
        if not selected.data_dir_chosen and selected.data_dir == former_data_dir(platform):
            typer.echo(f"Using {selected.data_dir}. See medleyplay migrate plan.", err=True)
        if console and not console_available():
            raise ConfigError(CONSOLE_UNAVAILABLE)
        if stop_on_stdin_close and sys.stdin is None:
            raise ConfigError(NO_STANDARD_INPUT)
        selected = dataclasses.replace(
            selected,
            safe_mode=safe_mode,
            console=console,
            capture_log=capture_log,
            stop_on_stdin_close=stop_on_stdin_close,
            announce_ready=announce_ready,
            live_name=live_name,
        )
        selected, listen = _listen_settings(selected, host, share_app, platform)
        if preview(
            context,
            selected.data_dir,
            "server.run",
            f"Listen at {listen}:{port}.",
            dry_run=dry_run,
            options={
                "console": console,
                "safe_mode": safe_mode,
                "name": live_name,
                **({"share_app": str(selected.share_app)} if selected.share_app else {}),
            },
        ):
            return
        serve(selected, listen, port)

    @app.command("reset-password")
    def reset_command(
        context: typer.Context,
        username: str,
        data_dir: DataDir = None,
        *,
        dry_run: DryRun = False,
    ) -> None:
        """Reset an Account password and end its sessions."""
        selected = settings(data_dir)
        if preview(
            context,
            selected.data_dir,
            "reset-password",
            f"Reset Account {username} and end its sessions.",
            dry_run=dry_run,
        ):
            return
        with data_access(selected.data_dir):
            raise typer.Exit(_reset_password(selected, username, read_password))

    _add_devices(app, settings)
    _add_sharing(app, settings, platform)


def _add_devices(app: typer.Typer, settings: SelectSettings) -> None:
    devices = typer.Typer(
        help="Manage devices while the server is stopped.", invoke_without_command=True
    )
    app.add_typer(devices, name="devices")

    @devices.callback()
    def list_devices(
        context: typer.Context,
        data_dir: DataDir = None,
        *,
        dry_run: DryRun = False,
    ) -> None:
        context.obj = settings(data_dir)
        if context.invoked_subcommand is None:
            if preview(
                context,
                context.obj.data_dir,
                "devices",
                "Read device approval settings.",
                dry_run=dry_run,
            ):
                return
            with data_access(context.obj.data_dir):
                raise typer.Exit(_devices(context.obj, None))

    @devices.command("choose")
    def choose_device_admission(
        context: typer.Context,
        choice: Literal["ask-first", "allow-all", "block-new-devices"],
        data_dir: DataDir = None,
        *,
        dry_run: DryRun = False,
    ) -> None:
        """Choose what happens to new devices."""
        selected = context.obj if data_dir is None else settings(data_dir)
        if preview(
            context,
            selected.data_dir,
            "devices.choose",
            f"Set new-device admission to {choice}.",
            dry_run=dry_run,
        ):
            return
        with data_access(selected.data_dir):
            raise typer.Exit(_devices(selected, choice))


def _add_sharing(app: typer.Typer, settings: SelectSettings, platform: str) -> None:
    group = typer.Typer(help="Start, check, or stop LAN sharing on a Mac server prepared for it.")
    app.add_typer(group, name="share")

    @group.callback()
    def choose_data(
        context: typer.Context,
        data_dir: DataDir = None,
        *,
        _dry_run: DryRun = False,
    ) -> None:
        context.obj = settings(data_dir)

    @group.command("start")
    def start_sharing(
        context: typer.Context,
        address: Annotated[
            str | None, typer.Argument(help="Private IPv4 address. Omit it to detect the address.")
        ] = None,
        port: LaunchPort = None,
        *,
        dry_run: DryRun = False,
    ) -> None:
        """Share on one private LAN address. The server must have started with a Share helper."""
        endpoint = address if address is not None else "the detected private LAN address"
        detail = f"Start the LAN listener on {endpoint}"
        detail += f" at port {port}." if port is not None else " at the server's port."
        if preview(
            context,
            context.obj.data_dir,
            "share.start",
            detail,
            dry_run=dry_run,
        ):
            return
        raise typer.Exit(_share(context.obj, "start", platform, address=address, port=port))

    @group.command("status")
    def status_sharing(context: typer.Context) -> None:
        """Show the LAN URL or whether sharing is off."""
        raise typer.Exit(_share(context.obj, "status", platform))

    @group.command("stop")
    def stop_sharing(context: typer.Context, *, dry_run: DryRun = False) -> None:
        """Stop the LAN listener without stopping the server."""
        if preview(
            context,
            context.obj.data_dir,
            "share.stop",
            "Stop the LAN listener.",
            dry_run=dry_run,
        ):
            return
        raise typer.Exit(_share(context.obj, "stop", platform))


def server_config(
    app: "ASGIApp", host: str, port: int, *, captured: bool = False
) -> "uvicorn.Config":
    """Configure the listener without trusting forwarding headers."""
    import uvicorn  # noqa: PLC0415 -- only the server needs Uvicorn

    return uvicorn.Config(
        app,
        host=host,
        port=port,
        http="h11",
        proxy_headers=False,
        timeout_graceful_shutdown=SHUTDOWN_GRACE_SECONDS,
        access_log=not captured,
        log_config=None if captured else uvicorn.config.LOGGING_CONFIG,
    )


class PortBusyError(OSError):
    """Another program holds the port the server was asked to listen on."""


def bind_listener(host: str, port: int) -> socket.socket:
    """Bind the server's TCP socket, saying plainly when another program holds the port.

    Uvicorn binds the same way, but exits with its startup-failure code for every reason.
    Windows lets `SO_REUSEADDR` take a port another socket listens on, so there the port
    is held exclusively instead; elsewhere `SO_REUSEADDR` lets a restarted server reuse a
    port still in `TIME_WAIT`.
    """
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    listener = socket.socket(family, socket.SOCK_STREAM)
    try:
        if sys.platform == "win32":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((host, port))
    except OSError as error:
        listener.close()
        if _is_unusable_port(error):
            message = (
                f"Port {port} can't be used: another program holds it, or the system "
                "keeps it. Choose another with --port."
            )
            raise PortBusyError(error.errno, message) from error
        raise
    return listener


# Windows reports socket errors by its own numbers: in use, and kept by the system (a
# range Hyper-V or WSL reserved, say).
_WINDOWS_UNUSABLE_PORT: Final = frozenset({10048, 10013})


def _is_unusable_port(error: OSError) -> bool:
    if getattr(error, "winerror", None) in _WINDOWS_UNUSABLE_PORT:
        return True
    return error.errno in {errno.EADDRINUSE, errno.EACCES}


def announce_ready(out: TextIO, data_dir: Path, port: int, log: Path | None) -> None:
    """Write the one line an app that started the server waits for.

    It names the file the server's messages go to, `null` when it captures none, so
    the app can open it.
    """
    line = {
        "ready": True,
        "port": port,
        "pid": os.getpid(),
        "data_dir": str(data_dir),
        "version": __version__,
        "log": None if log is None else str(log),
    }
    out.write(json.dumps(line) + "\n")
    out.flush()


def _run_server(settings: Settings, host: str, port: int) -> None:  # pragma: no cover
    with ExitStack() as stack:
        if not console_available():
            _run_without_console(settings, host, port, stack)
            return
        listener, path = stack.enter_context(bind_console(settings.data_dir))
        if settings.live_name is not None:
            stack.enter_context(hold_live_name(settings.live_name))
        # Bound before anything starts, so a port another program holds is refused cleanly.
        live = (
            stack.enter_context(bind_listener(host, port)) if settings.share_app is None else None
        )
        server_id = allocate_server_id()
        if settings.capture_log:
            stack.enter_context(capture_logs(settings.data_dir))
        bundle = settings.share_app
        control = _share_control(settings, bundle, port) if bundle is not None else None
        app = _build_reported_app(settings, control)
        config = server_config(app, host, port, captured=settings.capture_log)
        background = os.environ.get(BACKGROUND_ENV) == "1"
        server, stop = _stoppable_server(settings, config)
        local = ConsoleIngress(
            app,
            path,
            settings.data_dir,
            ServerListener(
                host,
                port,
                background=background,
                account_api=settings.console,
                shutdown=stop,
                captured=settings.capture_log,
                server_id=server_id,
                name=settings.live_name,
            ),
        )
        config.app = local
        if control is not None:
            from medleyplay.lan_sharing import run_managed  # noqa: PLC0415 -- macOS sharing only

            run_managed(server, local, control, port, console=listener)
        elif live is not None:
            server.run(sockets=[live, listener])


def _run_without_console(
    settings: Settings, host: str, port: int, stack: ExitStack
) -> None:  # pragma: no cover -- runs where the console is off, which CI starts as a process
    if settings.capture_log:
        # Without the console nothing else makes the runtime folder the log goes in.
        private_runtime(settings.data_dir, create=True)
        stack.enter_context(capture_logs(settings.data_dir))
    # The console's lock tells a second server apart elsewhere; here the instance lock
    # does, before the app is built, so its refusal is the one an app can recognize. A
    # folder not made yet holds no server. Two servers starting at once can both pass;
    # the later one then fails as the app starts, with Uvicorn's startup-failure code.
    if settings.data_dir.is_dir():
        with hold_instance_lock(settings.data_dir):
            pass
    live = stack.enter_context(bind_listener(host, port))
    app = _build_reported_app(settings, None)
    server, _ = _stoppable_server(
        settings, server_config(app, host, port, captured=settings.capture_log)
    )
    server.run(sockets=[live])


def _build_reported_app(
    settings: Settings, sharing: "ShareControl | None"
) -> "FastAPI":  # pragma: no cover -- part of starting the real server
    try:
        return build_app(settings, sharing=sharing)
    except ConfigError:
        if settings.capture_log:
            logging.getLogger(__name__).error(  # noqa: TRY400 -- the traceback can echo config
                "Invalid %s. Open it to fix the settings.", CONFIG_FILE
            )
        raise


def _stoppable_server(
    settings: Settings, config: "uvicorn.Config"
) -> tuple[
    "uvicorn.Server", Callable[[], None]
]:  # pragma: no cover -- part of starting the real server
    """Make the server, and stop it once its standard input ends if asked to."""
    import uvicorn  # noqa: PLC0415 -- only the server needs Uvicorn

    class AnnouncingServer(uvicorn.Server):
        """Uvicorn's server, which says it is ready once it listens if asked to."""

        @override
        async def startup(self, sockets: list[socket.socket] | None = None) -> None:
            await super().startup(sockets=sockets)
            if self.started and settings.announce_ready:
                port = int(sockets[0].getsockname()[1]) if sockets else config.port
                log = server_log(settings.data_dir) if settings.capture_log else None
                announce_ready(sys.stdout, settings.data_dir, port, log)

    server = AnnouncingServer(config)

    def stop() -> None:
        server.should_exit = True

    if settings.stop_on_stdin_close and sys.stdin is not None:
        # Read unbuffered: a thread blocked in a buffered read holds its lock, and an
        # interpreter exiting under it aborts instead of returning its exit code.
        raw = os.fdopen(sys.stdin.fileno(), "rb", buffering=0, closefd=False)
        stop_when_input_closes(raw, stop)
    return server, stop


def _listen_settings(
    settings: Settings, host: str | None, share_app: Path | None, platform: str
) -> tuple[Settings, str]:
    if share_app is None:
        return settings, host if host is not None else "0.0.0.0"  # noqa: S104  # nosec B104
    require_mac_sharing(platform)
    if host not in {None, "127.0.0.1"}:
        message = "A Share helper requires a private host listener at 127.0.0.1."
        raise ConfigError(message)
    return dataclasses.replace(settings, share_app=share_app), "127.0.0.1"


def _share_control(settings: Settings, bundle: Path, port: int) -> "ShareControl":
    from medleyplay.lan_sharing import ShareControl, signed_executable  # noqa: PLC0415

    try:
        executable = signed_executable(bundle)
    except ConfigError as error:
        message = f"LAN sharing is unavailable: {error}. Fix the helper and restart the server."
        if settings.capture_log:
            logging.getLogger(__name__).warning("%s", message)
        else:
            sys.stderr.write(f"{message}\n")
        executable = None
    return ShareControl(
        settings.data_dir, executable, settings.allowed_hosts, port=port, bundle=bundle
    )


def _share(
    settings: Settings,
    action: Literal["start", "status", "stop"],
    platform: str,
    *,
    address: str | None = None,
    port: int | None = None,
) -> int:
    from medleyplay.lan_sharing import ShareRequest, share_command  # noqa: PLC0415

    require_mac_sharing(platform)
    reply = share_command(
        settings.data_dir, ShareRequest(action=action, address=address, port=port)
    )
    typer.echo(reply.message, err=not reply.ok)
    return 0 if reply.ok else 1


def _resolved_settings(settings: Settings, platform: str) -> Settings:
    former = former_data_dir(platform)
    if (
        settings.data_dir_chosen
        or former is None
        or database_path(settings.data_dir).exists()
        or not database_path(former).exists()
    ):
        return settings
    return dataclasses.replace(settings, data_dir=former)


def _reset_password(settings: Settings, username: str, read_password: ReadPassword) -> int:
    password = read_password("New password: ")
    if read_password("Repeat it: ") != password:
        typer.echo("The passwords don't match; nothing changed.", err=True)
        return 1
    config = load_config(settings.data_dir / CONFIG_FILE)
    engine = open_database(settings.data_dir)
    try:
        build_services(engine, settings.data_dir, config=config).accounts.reset_password(
            username, password
        )
    except MedleyplayError as error:
        typer.echo(str(error), err=True)
        return 1
    finally:
        engine.dispose()
    typer.echo(f"Changed the password of {username!r} and signed it out everywhere.")
    return 0


def _devices(settings: Settings, choice: str | None) -> int:
    data_dir = settings.data_dir
    if not database_path(data_dir).exists():
        typer.echo(
            f"No medleyplay database in {data_dir}; set MEDLEYPLAY_DATA_DIR to the server's.",
            err=True,
        )
        return 1
    try:
        with hold_instance_lock(data_dir):
            engine = open_database(data_dir)
            try:
                devices = build_services(engine, data_dir).devices
                view = (
                    devices.terminal_view()
                    if choice is None
                    else devices.terminal_choose(_CHOICES[choice])
                )
            finally:
                engine.dispose()
    except AlreadyRunningError:
        typer.echo(f"medleyplay is running on {data_dir}. Stop it first, or {_TUNNEL}.", err=True)
        return 1
    typer.echo(_listed(data_dir, view))
    if choice is not None and view.admission is Admission.EVERYONE:
        typer.echo(
            "Anyone on this network can reach the sign-in form until an admin chooses "
            "Ask first in Settings."
        )
    return 0


def _listed(data_dir: Path, view: DevicesView) -> str:
    lines = [f"Data folder: {data_dir}", f"New devices: {_SHOWN[view.admission]}"]
    if not view.allowed:
        lines.append("No devices allowed.")
    else:
        lines.append("Allowed devices:")
        lines.extend(
            f"  {device.id} "
            + (device.label if device.name is None else f"{device.name} ({device.label})")
            + f", {device.address}, last seen {device.last_seen_at:%Y-%m-%d %H:%M} UTC"
            for device in view.allowed
        )
    return "\n".join(lines)


if __name__ == "__main__":
    raise SystemExit(main())
