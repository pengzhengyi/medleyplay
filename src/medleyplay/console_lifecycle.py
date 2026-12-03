"""List and control live servers and macOS service registrations."""

import codecs
import sys
import unicodedata
from contextlib import suppress
from dataclasses import replace
from pathlib import Path
from typing import Annotated, Literal

import typer
from pydantic import JsonValue
from rich.console import Console
from rich.table import Table
from rich.text import Text

from medleyplay.console_background import background_args, start_background, stop_instance
from medleyplay.console_client import (
    ConsoleClient,
    ConsoleUnavailableError,
    Readiness,
    discover,
    safe_text,
)
from medleyplay.console_commands import (
    DataDir,
    JsonFlag,
    Locate,
    UserName,
    _print,
    _Target,
    require_confirmation,
)
from medleyplay.console_logs import read_server_log
from medleyplay.console_names import InstanceName, ServerId, select_server
from medleyplay.console_preview import DryRun, preview
from medleyplay.console_profiles import (
    AsName,
    LaunchPort,
    ProfileName,
    add_profile_commands,
    resolve_profile,
)
from medleyplay.console_service import MacService, installed_services
from medleyplay.console_sharing import (
    LegacyShareApp,
    ServiceShareable,
    Shareable,
    ShareHelper,
    ShareOptions,
    require_mac_sharing,
)
from medleyplay.host_os.processes import command_line
from medleyplay.local_runtime import LocalControlError, console_running

_PORT = Annotated[int, typer.Option(min=1, max=65535)]


def add_service_commands(app: typer.Typer, locate: Locate, platform: str) -> None:
    """Register macOS service commands independently from live server commands."""
    group = typer.Typer(
        help="Manage macOS user services by data folder.",
        no_args_is_help=True,
    )
    app.add_typer(group, name="service")

    @group.command("list")
    def list_services(*, machine: JsonFlag = False) -> None:
        """List owned service definitions, including stopped ones."""
        rows = [_service_info(service) for service in installed_services()]
        _inventory("services", rows, machine=machine)

    @group.command("info")
    def info(
        *,
        data_dir: DataDir = None,
        machine: JsonFlag = False,
    ) -> None:
        """Show the selected service's definition and state."""
        _print({"schema": 1, **_service_info(MacService(locate(data_dir)))}, machine=machine)

    @group.command("install")
    def install(  # noqa: PLR0913 -- options form the public command
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        dry_run: DryRun = False,
        yes: bool = False,
        port: _PORT = 8000,
        shareable: ServiceShareable = False,
        share_helper: ShareHelper = None,
        share_app: LegacyShareApp = None,
    ) -> None:
        """Register a demand-start service with a loopback listener."""
        helper = ShareOptions(shareable, share_helper, share_app).select(platform)
        if helper is not None:
            require_mac_sharing(platform)
        service = MacService(locate(data_dir))
        plan = replace(service.plan, port=port, share_app=helper)
        if preview(
            context,
            service.data_dir,
            "service.install",
            "Register a demand-start macOS service.",
            dry_run=dry_run,
            options={"manifest": str(service.path), "command": command_line(plan.args)},
        ):
            return
        require_confirmation(f"Install the managed service at {service.path}?", yes=yes)
        service.install(plan)
        typer.echo("Service installed. Run medleyplay service start to start it.")

    @group.command("uninstall")
    def uninstall(
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        dry_run: DryRun = False,
        yes: bool = False,
    ) -> None:
        """Remove a stopped service registration, keeping its Library and logs."""
        folder = locate(data_dir)
        detail = "Remove the stopped service registration. Keep the Library and logs."
        if preview(context, folder, "service.uninstall", detail, dry_run=dry_run):
            return
        require_confirmation(f"Remove the service registration for {folder}?", yes=yes)
        MacService(folder).uninstall()
        typer.echo("Service uninstalled. Library and logs left in place.")

    for action in ("start", "stop", "restart"):
        _add_service_action(group, locate, action)


def _add_service_action(
    group: typer.Typer,
    locate: Locate,
    action: Literal["start", "stop", "restart"],
) -> None:
    detail = f"{action.capitalize()} the selected macOS service."

    @group.command(action, help=detail)
    def act(
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        yes: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        folder = locate(data_dir)
        if preview(context, folder, f"service.{action}", detail, dry_run=dry_run):
            return
        if action != "start":
            require_confirmation(
                f"{action.capitalize()} the service for {folder}? "
                "Playback and Jobs may be interrupted.",
                yes=yes,
            )
        result = MacService(folder).act(action)
        typer.echo(
            "Service ready." if result.pid is not None else "Service stopped; still installed."
        )


def _service_info(service: MacService) -> dict[str, JsonValue]:
    installed = service.installed()
    result: dict[str, JsonValue] = {
        "data_dir": str(service.data_dir),
        "manifest": str(service.path),
        "installed": installed,
    }
    if not installed:
        return {**result, "state": "not installed", "registered": False, "pid": None}
    try:
        state = service.state()
    except LocalControlError as error:
        return {**result, "state": "unavailable", "detail": str(error)}
    return {
        **result,
        "state": "running" if state.pid else "stopped",
        "registered": state.registered,
        "pid": state.pid,
    }


def add_server_commands(group: typer.Typer, locate: Locate, platform: str) -> None:
    """Register commands for servers that identify themselves over a private socket."""
    add_profile_commands(group, locate, platform)

    @group.command("list")
    def list_servers(*, machine: JsonFlag = False) -> None:
        """Find running MedleyPlay servers owned by this OS user."""
        rows: list[dict[str, JsonValue]] = []
        for folder, ready in discover():
            if ready.generation is not None:
                rows.append(
                    {
                        "data_dir": str(folder),
                        **ready.summary(),
                        "launch": _launch_type(folder, ready),
                    }
                )
        _inventory("servers", rows, machine=machine)

    @group.command("info")
    def info(
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        server_id: ServerId = None,
        machine: JsonFlag = False,
    ) -> None:
        """Identify the live server in the selected folder."""
        target = select_server(context, locate, data_dir, name, server_id)
        ready = _live(ConsoleClient(target.folder, server_id=target.server_id))
        _print(
            {
                "schema": 1,
                "data_dir": str(target.folder),
                **ready.summary(),
                "launch": _launch_type(target.folder, ready),
            },
            machine=machine,
        )

    @group.command("start")
    def start(  # noqa: PLR0913 -- options form the public command
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        profile: ProfileName = None,
        as_name: AsName = None,
        port: LaunchPort = None,
        shareable: Shareable = False,
        share_helper: ShareHelper = None,
        share_app: LegacyShareApp = None,
        safe_mode: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        """Start a loopback server that survives exiting the shell."""
        folder_arg, port, live_name, share_app = resolve_profile(
            context,
            profile,
            data_dir,
            port,
            as_name,
            ShareOptions(shareable, share_helper, share_app),
            platform,
        )
        folder = locate(folder_arg)
        if share_app is not None:
            require_mac_sharing(platform)
        if preview(
            context,
            folder,
            "server.start",
            f"Start a detached server at 127.0.0.1:{port}.",
            dry_run=dry_run,
            options={
                "command": command_line(
                    background_args(
                        folder, port, safe_mode=safe_mode, live_name=live_name, share_app=share_app
                    )
                )
            },
        ):
            return
        ready = start_background(
            folder, port, safe_mode=safe_mode, live_name=live_name, share_app=share_app
        )
        typer.echo(f"Server ready at http://127.0.0.1:{port} (PID {ready.pid}).")

    @group.command("stop")
    def stop(
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        server_id: ServerId = None,
        yes: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        """Gracefully shut down the verified server without removing its registration."""
        target = select_server(context, locate, data_dir, name, server_id)
        folder = target.folder
        if preview(
            context, folder, "server.stop", "Stop the selected live server.", dry_run=dry_run
        ):
            return
        client = ConsoleClient(folder, server_id=target.server_id)
        ready = _live(client, for_stop=True)
        require_confirmation(f"Stop {folder}? Playback and Jobs may be interrupted.", yes=yes)
        stop_instance(client, ready)
        typer.echo("Server stopped.")

    _add_server_log(group, locate)
    _add_server_auth(group, locate)


def _add_server_auth(group: typer.Typer, locate: Locate) -> None:
    @group.command("login")
    def login(
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        server_id: ServerId = None,
        username: UserName = None,
        dry_run: DryRun = False,
    ) -> None:
        """Sign in once for this server in the current MedleyPlay shell."""
        selected = select_server(context, locate, data_dir, name, server_id)
        detail = "Sign in to this server for the current shell."
        if preview(context, selected.folder, "server.login", detail, dry_run=dry_run):
            return
        _Target(
            selected.folder,
            username,
            password_stdin=False,
            machine=False,
            server_id=selected.server_id,
        ).login()
        typer.echo("Signed in for this shell.")

    @group.command("logout")
    def logout(
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        server_id: ServerId = None,
        dry_run: DryRun = False,
    ) -> None:
        """Sign out of this server without affecting other servers in the shell."""
        selected = select_server(context, locate, data_dir, name, server_id)
        detail = "End this server's sign-in for the current shell."
        if preview(context, selected.folder, "server.logout", detail, dry_run=dry_run):
            return
        target = _Target(
            selected.folder,
            None,
            password_stdin=False,
            machine=False,
            server_id=selected.server_id,
        )
        if target.logout():
            typer.echo("Signed out of this server.")
        else:
            typer.echo("There is no sign-in for this server in the current shell.")


def _add_server_log(group: typer.Typer, locate: Locate) -> None:
    @group.command("log")
    def log(
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        server_id: ServerId = None,
        lines: Annotated[int, typer.Option(min=0, max=10000)] = 50,
        watch: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        """Show captured logs. With --watch, Ctrl+C detaches without stopping the server."""
        selected = select_server(context, locate, data_dir, name, server_id)
        detail = f"Read up to {lines} captured log lines." + (
            " Then watch for new lines." if watch else ""
        )
        if preview(context, selected.folder, "server.log", detail, dry_run=dry_run):
            return
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        read_server_log(
            selected.folder,
            lines,
            watch=watch,
            server_id=selected.server_id,
            write=lambda chunk: _write_log(decoder.decode(chunk)),
        )
        _write_log(decoder.decode(b"", final=True))


def _live(client: ConsoleClient, *, for_stop: bool = False) -> Readiness:
    try:
        ready = client.ready()
        if ready.generation is not None:
            return ready
    except ConsoleUnavailableError:
        if console_running(client.data_dir):
            detail = " No stop was sent." if for_stop else ""
            message = f"The selected server is starting or is not responding.{detail}"
            raise LocalControlError(message) from None
    message = "No verifiable server answered for this folder. Run medleyplay server list."
    raise LocalControlError(message)


def _launch_type(folder: Path, ready: Readiness) -> str:
    if ready.background:
        return "detached"
    if sys.platform == "darwin":
        with suppress(LocalControlError):
            service = MacService(folder)
            if service.installed() and service.state().pid == ready.pid:
                return "service"
    return "foreground"


def _inventory(kind: str, rows: list[dict[str, JsonValue]], *, machine: bool) -> None:
    if machine:
        entries: list[JsonValue] = list(rows)
        _print({"schema": 1, kind: entries}, machine=True)
    elif not rows:
        typer.echo(f"No MedleyPlay {kind} found.")
    else:
        columns: tuple[tuple[str, str], ...] = (
            ("id", "ID"),
            ("name", "Name"),
            ("data_dir", "Data folder"),
            ("state", "State"),
            ("pid", "PID"),
            ("launch", "Launch"),
        )
        if kind == "services":
            columns = tuple(column for column in columns if column[0] not in {"id", "launch"})
        table = Table(*(label for _, label in columns))
        for row in rows:
            table.add_row(*(Text(safe_text(str(row.get(key) or "-"))) for key, _ in columns))
        Console().print(table)


def _write_log(text: str) -> None:
    typer.echo(
        "".join(
            char.encode("unicode_escape").decode("ascii")
            if char != "\n" and unicodedata.category(char).startswith("C")
            else char
            for char in text
        ),
        nl=False,
    )
