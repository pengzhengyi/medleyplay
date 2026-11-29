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
from medleyplay.console_names import (
    InstanceName,
    ServerId,
    names_by_folder,
    normalize_name,
    save_name,
    select_folder,
)
from medleyplay.console_preview import DryRun, preview
from medleyplay.console_service import MacService, installed_services
from medleyplay.host_os.processes import command_line
from medleyplay.local_runtime import LocalControlError, console_running

_PORT = Annotated[int, typer.Option(min=1, max=65535)]


def add_service_commands(app: typer.Typer, locate: Locate) -> None:
    """Register macOS service commands independently from live server commands."""
    group = typer.Typer(
        help="Manage macOS user services. Example: medleyplay service start --name studio.",
        no_args_is_help=True,
    )
    app.add_typer(group, name="service")

    @group.command("list")
    def list_services(*, machine: JsonFlag = False) -> None:
        """List owned service definitions, including stopped ones."""
        names = names_by_folder()
        rows = [
            _service_info(service, names.get(service.data_dir)) for service in installed_services()
        ]
        _inventory("services", rows, machine=machine)

    @group.command("info")
    def info(
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        machine: JsonFlag = False,
    ) -> None:
        """Show the selected service's definition and state."""
        folder = select_folder(context, locate, data_dir, name)
        _print(
            {"schema": 1, **_service_info(MacService(folder), names_by_folder().get(folder))},
            machine=machine,
        )

    @group.command("install")
    def install(
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        dry_run: DryRun = False,
        yes: bool = False,
        port: _PORT = 8000,
        share_app: Path | None = None,
    ) -> None:
        """Register a demand-start service with a loopback listener."""
        service = MacService(select_folder(context, locate, data_dir, name))
        plan = replace(service.plan, port=port, share_app=share_app)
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
        name: InstanceName = None,
        dry_run: DryRun = False,
        yes: bool = False,
    ) -> None:
        """Remove a stopped service registration, keeping its Library and logs."""
        folder = select_folder(context, locate, data_dir, name)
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
        name: InstanceName = None,
        yes: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        folder = select_folder(context, locate, data_dir, name)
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


def _service_info(service: MacService, name: str | None) -> dict[str, JsonValue]:
    installed = service.installed()
    result: dict[str, JsonValue] = {
        "name": name,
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


def add_server_commands(group: typer.Typer, locate: Locate) -> None:
    """Register commands for servers that identify themselves over a private socket."""

    @group.command("list")
    def list_servers(*, machine: JsonFlag = False) -> None:
        """Find running MedleyPlay servers owned by this OS user."""
        names = names_by_folder()
        rows: list[dict[str, JsonValue]] = []
        for folder, ready in discover():
            if ready.generation is not None:
                rows.append(
                    {
                        "data_dir": str(folder),
                        "name": names.get(folder),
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
        folder = select_folder(context, locate, data_dir, name, server_id)
        ready = _live(ConsoleClient(folder, server_id=server_id))
        _print(
            {
                "schema": 1,
                "data_dir": str(folder),
                "name": names_by_folder().get(folder),
                **ready.summary(),
                "launch": _launch_type(folder, ready),
            },
            machine=machine,
        )

    @group.command("start")
    def start(
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        port: _PORT = 8000,
        safe_mode: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        """Start a loopback server that survives exiting the shell."""
        folder = select_folder(context, locate, data_dir, name)
        if preview(
            context,
            folder,
            "server.start",
            f"Start a detached server at 127.0.0.1:{port}.",
            dry_run=dry_run,
            options={"command": command_line(background_args(folder, port, safe_mode=safe_mode))},
        ):
            return
        ready = start_background(folder, port, safe_mode=safe_mode)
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
        folder = select_folder(context, locate, data_dir, name, server_id)
        if preview(
            context, folder, "server.stop", "Stop the selected live server.", dry_run=dry_run
        ):
            return
        client = ConsoleClient(folder, server_id=server_id)
        ready = _live(client, for_stop=True)
        require_confirmation(f"Stop {folder}? Playback and Jobs may be interrupted.", yes=yes)
        stop_instance(client, ready)
        typer.echo("Server stopped.")

    _add_server_name_and_log(group, locate)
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
        folder = select_folder(context, locate, data_dir, name, server_id)
        detail = "Sign in to this server for the current shell."
        if preview(context, folder, "server.login", detail, dry_run=dry_run):
            return
        _Target(folder, username, password_stdin=False, machine=False, server_id=server_id).login()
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
        folder = select_folder(context, locate, data_dir, name, server_id)
        detail = "End this server's sign-in for the current shell."
        if preview(context, folder, "server.logout", detail, dry_run=dry_run):
            return
        target = _Target(folder, None, password_stdin=False, machine=False, server_id=server_id)
        if target.logout():
            typer.echo("Signed out of this server.")
        else:
            typer.echo("There is no sign-in for this server in the current shell.")


def _add_server_name_and_log(group: typer.Typer, locate: Locate) -> None:
    @group.command("rename")
    def rename(
        context: typer.Context,
        new_name: Annotated[str, typer.Argument(metavar="NAME")],
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        server_id: ServerId = None,
        yes: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        """Assign a local name without changing the Library or how it runs."""
        folder = select_folder(context, locate, data_dir, name, server_id)
        label = normalize_name(new_name)
        if preview(
            context, folder, "server.rename", f"Assign the name {label!r}.", dry_run=dry_run
        ):
            return
        if folder not in names_by_folder() and not _has_service(folder):
            _live(ConsoleClient(folder))
        require_confirmation(f"Name the instance at {folder} {label!r}?", yes=yes)
        if server_id is not None:
            _live(ConsoleClient(folder, server_id=server_id))
        typer.echo(f"Instance named {save_name(folder, label)}.")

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
        folder = select_folder(context, locate, data_dir, name, server_id)
        detail = f"Read up to {lines} captured log lines." + (
            " Then watch for new lines." if watch else ""
        )
        if preview(context, folder, "server.log", detail, dry_run=dry_run):
            return
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        read_server_log(
            folder,
            lines,
            watch=watch,
            server_id=server_id,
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


def _has_service(folder: Path) -> bool:
    return sys.platform == "darwin" and MacService(folder).installed()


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
