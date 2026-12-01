"""Scriptable management commands for one local MedleyPlay instance."""

import getpass
import json
import sys
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager, suppress
from contextvars import ContextVar
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated

import typer
from pydantic import JsonValue
from rich.console import Console
from rich.text import Text

from medleyplay.config import CONFIG_FILE, ConfigError, load_config
from medleyplay.console_client import ConsoleClient, ConsoleSessionExpiredError, observe, safe_text
from medleyplay.console_names import InstanceName, ServerId, select_server
from medleyplay.console_presentation import print_details, print_storage
from medleyplay.console_preview import DryRun, dry_run_requested, preview
from medleyplay.console_service import MacService
from medleyplay.host_os.files import remove
from medleyplay.host_os.processes import command_line
from medleyplay.local_runtime import (
    LocalControlError,
    canonical_folder,
    data_migration,
)
from medleyplay.persistence.data_folder import DataMoveError, Moved, move_data_folder
from medleyplay.persistence.database import database_path
from medleyplay.server import INSTANCE_LOCK, AlreadyRunningError, hold_instance_lock

DataDir = Annotated[
    Path | None, typer.Option(help="Select a data folder (or use MEDLEYPLAY_DATA_DIR).")
]
JsonFlag = Annotated[bool, typer.Option("--json", help="Print a machine-readable JSON reply.")]
UserName = Annotated[str | None, typer.Option(help="Sign in as this MedleyPlay Account.")]
ReadPassword = Annotated[bool, typer.Option(help="Read the Account password from standard input.")]
Id = Annotated[int, typer.Argument(min=1)]
type Locate = Callable[[Path | None], Path]
type Sessions = dict[Path, tuple[str, ConsoleClient]]
_SHELL_SESSIONS: ContextVar[Sessions | None] = ContextVar("console_sessions", default=None)


@contextmanager
def repl_sessions() -> Iterator[Callable[[], None]]:
    """Keep local Account sessions in memory until logout or shell exit."""
    sessions: Sessions = {}
    token = _SHELL_SESSIONS.set(sessions)

    def logout() -> None:
        for _, client in sessions.values():
            client.close()
        sessions.clear()

    try:
        yield logout
    finally:
        _SHELL_SESSIONS.reset(token)
        logout()


@dataclass(frozen=True)
class _Target:
    directory: Path
    username: str | None
    password_stdin: bool
    machine: bool
    server_id: int | None = None

    def client(self) -> ConsoleClient:
        return ConsoleClient(self.directory, server_id=self.server_id)

    def login(self) -> None:
        self._shell_sessions()
        with self.connect(fresh=True):
            pass

    def logout(self) -> bool:
        sessions = self._shell_sessions()
        if self.server_id is not None:
            self.client().ready()
        saved = sessions.pop(self.directory, None)
        if saved is not None:
            with saved[1].pinned(self.server_id):
                saved[1].close()
        return saved is not None

    @staticmethod
    def _shell_sessions() -> Sessions:
        sessions = _SHELL_SESSIONS.get()
        if sessions is None:
            message = "Start medleyplay without arguments to sign in or out of a shell session."
            raise LocalControlError(message)
        return sessions

    @contextmanager
    def connect(self, *, fresh: bool = False) -> Iterator[ConsoleClient]:
        client = self.client()
        sessions = _SHELL_SESSIONS.get()
        if sessions is not None:
            if self.password_stdin:
                message = "Use --password-stdin for one-shot commands, not inside the shell."
                raise LocalControlError(message)
            saved = sessions.get(client.data_dir)
            if not fresh and saved is not None and self.username in {None, saved[0]}:
                if self.server_id is not None:
                    client.ready()
                try:
                    with saved[1].pinned(self.server_id):
                        yield saved[1]
                except ConsoleSessionExpiredError as error:
                    sessions.pop(client.data_dir)[1].close()
                    message = "Sign-in expired or the server restarted. Run server login again."
                    raise LocalControlError(message) from error
                return
        username = self._sign_in(client)
        if sessions is not None:
            if previous := sessions.pop(client.data_dir, None):
                previous[1].close()
            sessions[client.data_dir] = username, client
            yield client
        else:
            try:
                yield client
            finally:
                client.close()

    def _sign_in(self, client: ConsoleClient) -> str:
        if self.username is None and not sys.stdin.isatty():
            message = "Set --username and --password-stdin for a non-interactive Account operation."
            raise LocalControlError(message)
        if self.password_stdin and self.username is None:
            message = "--password-stdin requires --username."
            raise LocalControlError(message)
        if not client.ready().account_api:
            message = "Start this server with --console to enable Account operations."
            raise LocalControlError(message)
        username = self.username or _prompt("Account: ")
        if self.password_stdin:
            password = sys.stdin.readline(4097).rstrip("\r\n")
        elif sys.stdin.isatty():
            password = getpass.getpass("Password: ")
        else:
            message = "Use --password-stdin when there is no terminal."
            raise LocalControlError(message)
        try:
            client.sign_in(username, password)
        finally:
            del password
        return username

    def preview(
        self,
        context: typer.Context,
        action: str,
        detail: str,
        *,
        dry_run: bool = False,
    ) -> bool:
        return preview(
            context,
            self.directory,
            action,
            detail,
            machine=self.machine,
            dry_run=dry_run,
        )

    def call(self, method: str, path: str, body: JsonValue = None) -> None:
        with self.connect() as client:
            _print(client.call(method, path, body), machine=self.machine)


def add_console_commands(
    app: typer.Typer, locate: Locate, default_data: Callable[[], Path]
) -> None:
    """Register local operations without starting the server or dashboard."""

    @app.command()
    def status(  # noqa: PLR0913 -- options form the public command
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        server_id: ServerId = None,
        machine: JsonFlag = False,
        require_ready: bool = False,
        username: UserName = None,
        password_stdin: ReadPassword = False,
        dry_run: DryRun = False,
    ) -> None:
        """Check readiness. Example: medleyplay status --json."""
        selected = select_server(context, locate, data_dir, name, server_id)
        target = _Target(selected.folder, username, password_stdin, machine, selected.server_id)
        reply = status_of(selected.folder, server_id=selected.server_id)
        if (
            (username is not None or password_stdin)
            and reply["state"] == "ready"
            and not dry_run_requested(context, dry_run=dry_run)
        ):
            with target.connect() as client:
                reply["mode"] = client.call("GET", "/api/mode")
                jobs = client.call("GET", "/api/jobs")
                if isinstance(jobs, list):
                    reply["active_jobs"] = sum(_active(job) for job in jobs)
        _print(reply, machine=machine)
        if require_ready and reply["state"] != "ready":
            raise typer.Exit(1)

    @app.command()
    def doctor(*, data_dir: DataDir = None, machine: JsonFlag = False) -> None:
        """Check local files and readiness without changing anything."""
        folder = locate(data_dir)
        reply = status_of(folder)
        reply["has_database"] = database_path(folder).is_file()
        try:
            load_config(folder / CONFIG_FILE)
        except ConfigError:
            reply["configuration"] = f"Invalid {CONFIG_FILE}. Open it to fix the settings."
        else:
            reply["configuration"] = "Valid"
        _print(reply, machine=machine)

    _add_storage(app, locate)
    _add_downloads(app, locate)
    _add_migration(app, locate)
    _add_move_data(app, locate, default_data)


def status_of(folder: Path, *, server_id: int | None = None) -> dict[str, JsonValue]:
    """Report transport readiness and separately identify a stopped managed service."""
    reply = observe(ConsoleClient(folder, server_id=server_id))
    if sys.platform == "darwin":
        with suppress(LocalControlError):
            manager = MacService(folder)
            service = manager.state()
            reply["managed"] = service.registered or manager.installed()
            reply["service"] = (
                "running" if service.pid is not None else "stopped" if reply["managed"] else "none"
            )
    return reply


def _add_storage(app: typer.Typer, locate: Locate) -> None:
    group = typer.Typer(help="Check storage and download policy.", invoke_without_command=True)
    app.add_typer(group, name="storage")

    @group.callback()
    def storage(
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        server_id: ServerId = None,
        machine: JsonFlag = False,
        username: UserName = None,
        password_stdin: ReadPassword = False,
        _dry_run: DryRun = False,
    ) -> None:
        selected = select_server(context, locate, data_dir, name, server_id)
        context.obj = _Target(
            selected.folder, username, password_stdin, machine, selected.server_id
        )
        if context.invoked_subcommand is None:
            target: _Target = context.obj
            if not target.preview(context, "storage", "Read the storage and policy summary."):
                with target.connect() as client:
                    reply = client.call("GET", "/api/storage")
                if machine:
                    _print(reply, machine=True)
                else:
                    print_storage(reply)

    @group.command("inspect")
    def inspect(context: typer.Context, *, dry_run: DryRun = False) -> None:
        """Measure managed files (Account admin only)."""
        target: _Target = context.obj
        if not target.preview(
            context,
            "storage.inspect",
            "Measure storage as an Account admin.",
            dry_run=dry_run,
        ):
            target.call("GET", "/api/storage/inspection")


def _add_downloads(app: typer.Typer, locate: Locate) -> None:
    group = typer.Typer(
        help="Manage the selected server's Downloads and Jobs.", no_args_is_help=True
    )
    app.add_typer(group, name="download")

    @group.callback()
    def select(
        context: typer.Context,
        *,
        data_dir: DataDir = None,
        name: InstanceName = None,
        server_id: ServerId = None,
        machine: JsonFlag = False,
        username: UserName = None,
        password_stdin: ReadPassword = False,
        _dry_run: DryRun = False,
    ) -> None:
        selected = select_server(context, locate, data_dir, name, server_id)
        context.obj = _Target(
            selected.folder, username, password_stdin, machine, selected.server_id
        )

    @group.command("list")
    def listing(context: typer.Context, *, dry_run: DryRun = False) -> None:
        """List pending and failed downloads."""
        target: _Target = context.obj
        if target.preview(context, "download.list", "List download Jobs.", dry_run=dry_run):
            return
        with target.connect() as client:
            _print(client.downloads(), machine=target.machine)

    _add_lookup_commands(group)
    _add_job_commands(group)
    _add_job_writes(group)


def _add_lookup_commands(group: typer.Typer) -> None:
    @group.command("lookup")
    def lookup(context: typer.Context, link: str, *, dry_run: DryRun = False) -> None:
        """Look up a video by link or code without adding it to the Library."""
        target: _Target = context.obj
        if target.preview(
            context,
            "download.lookup",
            "Queue a lookup for the supplied link or code.",
            dry_run=dry_run,
        ):
            return
        target.call("POST", "/api/links/lookups", {"link": link})

    @group.command("show")
    def show(context: typer.Context, lookup_id: Id, *, dry_run: DryRun = False) -> None:
        """Show the parts and qualities from a saved lookup."""
        target: _Target = context.obj
        if target.preview(
            context,
            "download.show",
            f"Read saved lookup {lookup_id}.",
            dry_run=dry_run,
        ):
            return
        target.call("GET", f"/api/links/lookups/{lookup_id}")

    @group.command("confirm")
    def confirm(
        context: typer.Context,
        lookup_id: Id,
        *,
        part: Annotated[list[int], typer.Option("--part", min=1)],
        quality: str = "best",
        yes: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        """Add the selected parts of a saved lookup and queue audio."""
        target: _Target = context.obj
        if target.preview(
            context,
            "download.confirm",
            f"Add parts {part} from lookup {lookup_id} at {quality}.",
            dry_run=dry_run,
        ):
            return
        with target.connect() as client:
            path = f"/api/links/lookups/{lookup_id}"
            preview = client.call("GET", path)
            if not yes:
                _print(preview, machine=False, error=True)
            require_confirmation(f"Add parts {part} at {quality}?", yes=yes)
            reply = client.call(
                "POST", path, {"mode": "download", "parts": list(part), "quality": quality}
            )
            _print(reply, machine=target.machine)

    @group.command("import")
    def import_file(
        context: typer.Context,
        track_id: Id,
        file: Path,
        *,
        yes: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        """Attach or replace a Track's audio with a local file."""
        target: _Target = context.obj
        if target.preview(
            context,
            "download.import",
            f"Attach {file.name} to Track {track_id}.",
            dry_run=dry_run,
        ):
            return
        require_confirmation(f"Attach {file.name} to Track {track_id}?", yes=yes)
        with target.connect() as client:
            _print(client.import_audio(track_id, file), machine=target.machine)


def _add_job_commands(group: typer.Typer) -> None:
    @group.command("details")
    def details(context: typer.Context, job_id: Id, *, dry_run: DryRun = False) -> None:
        """Show the private diagnostics the Account can read."""
        target: _Target = context.obj
        if target.preview(
            context,
            "download.details",
            f"Read private details for Job {job_id}.",
            dry_run=dry_run,
        ):
            return
        target.call("GET", f"/api/downloads/{job_id}/diagnostics")

    @group.command("watch")
    def watch(
        context: typer.Context,
        job_id: Id,
        timeout: Annotated[int, typer.Option(min=1, max=3600)] = 60,
        *,
        dry_run: DryRun = False,
    ) -> None:
        """Watch a Job without cancelling it when this command exits."""
        target: _Target = context.obj
        if target.preview(
            context,
            "download.watch",
            f"Watch Job {job_id} for up to {timeout} seconds.",
            dry_run=dry_run,
        ):
            return
        deadline = time.monotonic() + timeout
        with target.connect() as client:
            previous: JsonValue = None
            while time.monotonic() < deadline:
                reply = client.call("GET", f"/api/jobs/{job_id}")
                if reply != previous:
                    _print(reply, machine=target.machine)
                    previous = reply
                if not _active(reply):
                    raise typer.Exit(
                        0 if isinstance(reply, dict) and reply.get("state") == "succeeded" else 1
                    )
                time.sleep(1)
        message = "Stopped watching; the Job was not cancelled."
        raise LocalControlError(message)


def _add_job_writes(group: typer.Typer) -> None:
    @group.command("retry")
    def retry(
        context: typer.Context, job_id: Id, *, yes: bool = False, dry_run: DryRun = False
    ) -> None:
        """Retry an eligible Job without overriding a Hold."""
        target: _Target = context.obj
        if target.preview(
            context, "download.retry", f"Retry eligible Job {job_id}.", dry_run=dry_run
        ):
            return
        require_confirmation(f"Retry Job {job_id}?", yes=yes)
        target.call("POST", f"/api/jobs/{job_id}/retry")

    @group.command("cancel")
    def cancel(
        context: typer.Context, job_id: Id, *, yes: bool = False, dry_run: DryRun = False
    ) -> None:
        """Cancel an active Job."""
        target: _Target = context.obj
        if target.preview(
            context, "download.cancel", f"Cancel active Job {job_id}.", dry_run=dry_run
        ):
            return
        require_confirmation(f"Cancel Job {job_id}?", yes=yes)
        target.call("POST", f"/api/jobs/{job_id}/cancel")


def _add_migration(app: typer.Typer, locate: Locate) -> None:
    group = typer.Typer(help="Preview data moves and service handoffs.", no_args_is_help=True)
    app.add_typer(group, name="migrate")
    _add_handoff(group, locate)

    @group.command("plan")
    def plan(*, data_dir: DataDir = None, machine: JsonFlag = False) -> None:
        """Identify the data folder without moving it."""
        folder = locate(data_dir).resolve()
        reply = status_of(folder)
        reply["has_database"] = database_path(folder).exists()
        reply["serve"] = command_line(
            ("medleyplay", "server", "run", "--console", "--data-dir", str(folder))
        )
        _print(reply, machine=machine)

    @group.command("data")
    def migrate_data(
        context: typer.Context,
        *,
        to: Annotated[Path, typer.Option("--to")],
        data_dir: DataDir = None,
        apply: bool = False,
        yes: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        """Copy verified server data to a new folder, keeping the source for rollback."""
        source, target = canonical_folder(locate(data_dir)), canonical_folder(to)
        if preview(
            context,
            source,
            "migrate.data",
            f"Copy the Library to {target} and keep the original.",
            dry_run=dry_run,
            options={"destination": str(target)},
        ):
            return
        typer.echo(f"Copy from {source} to {target}. The original stays in place.")
        if not apply:
            typer.echo("Preview only. Stop the server before passing --apply.")
            return
        require_confirmation("Copy this Library and keep the original?", yes=yes)
        moved = _copy_data(source, target, retain_source=True)
        typer.echo(f"Copied {moved.files} files. Start only one copy.")
        typer.echo(command_line(("medleyplay", "server", "run", "--data-dir", str(target))))


def _add_move_data(app: typer.Typer, locate: Locate, default_data: Callable[[], Path]) -> None:
    @app.command("move-data", hidden=True)
    def move_data(
        context: typer.Context,
        to: Annotated[Path | None, typer.Argument()] = None,
        *,
        data_dir: DataDir = None,
        dry_run: DryRun = False,
    ) -> None:
        """Move the Library as explicitly requested by the existing command."""
        source = canonical_folder(locate(data_dir))
        target = canonical_folder(default_data() if to is None else to)
        if preview(
            context,
            source,
            "move-data",
            f"Move the Library to {target} and remove the source.",
            dry_run=dry_run,
        ):
            return
        if source == target:
            typer.echo(f"MedleyPlay's data is already in {target}.")
            return
        moved = _copy_data(source, target, retain_source=False)
        typer.echo(f"Moved {moved.files} files to {target} and removed the source folder.")
        typer.echo(command_line(("medleyplay", "serve", "--data-dir", str(target))))


def _copy_data(source: Path, target: Path, *, retain_source: bool) -> Moved:
    try:
        with data_migration(source, target):
            _require_database(source)
            with hold_instance_lock(source):
                moved = move_data_folder(
                    source, target, leave={INSTANCE_LOCK}, retain_source=retain_source
                )
            if not retain_source:
                # Still migrating, so no server takes the folder before it is gone.
                remove(source / INSTANCE_LOCK, missing_ok=True)
                source.rmdir()
            return moved
    except AlreadyRunningError as error:
        message = "A server is using the source data folder. Stop it first."
        raise LocalControlError(message) from error
    except (DataMoveError, OSError) as error:
        raise LocalControlError(str(error)) from error


def _require_database(folder: Path) -> None:
    if not database_path(folder).is_file():
        message = "No MedleyPlay database exists in the source folder."
        raise LocalControlError(message)


def _add_handoff(group: typer.Typer, locate: Locate) -> None:
    @group.command("service")
    def migrate_service(
        context: typer.Context,
        *,
        python: Annotated[Path, typer.Option(help="Python executable in a staged environment.")],
        data_dir: DataDir = None,
        apply: bool = False,
        yes: bool = False,
        dry_run: DryRun = False,
    ) -> None:
        """Preview a handoff while retaining the current managed runtime."""
        service = MacService(locate(data_dir))
        if preview(
            context,
            service.data_dir,
            "migrate.service",
            f"Switch the managed service to staged Python at {python} and retain the old runtime.",
            dry_run=dry_run,
        ):
            return
        old, new = service.handoff_plan(python)
        typer.echo(f"From: {command_line(old)}\nTo:   {command_line(new)}")
        if apply:
            require_confirmation("Switch the managed service to the staged runtime?", yes=yes)
            service.handoff(python)
            typer.echo("Updated the managed service. The previous environment was retained.")
        else:
            typer.echo("Preview only. Pass --apply to switch runtimes.")


def require_confirmation(question: str, *, yes: bool) -> None:
    """Require a cancel-first prompt or an explicit scripting flag."""
    if not yes:
        if not (sys.stdin.isatty() and sys.stderr.isatty()):
            message = "Nothing changed. Pass --yes to confirm in a script."
            raise LocalControlError(message)
        Console(stderr=True).print(Text(safe_text(question)))
        if _prompt("Continue [y/N]: ").casefold() not in {"y", "yes"}:
            raise typer.Exit(1)


def _prompt(message: str) -> str:
    typer.echo(message, err=True, nl=False)
    try:
        return input().strip()
    except EOFError:
        raise typer.Abort from None


def _active(job: JsonValue) -> bool:
    return isinstance(job, dict) and job.get("state") in ("queued", "running", "waiting")


def _print(reply: JsonValue, *, machine: bool, error: bool = False) -> None:
    if machine:
        typer.echo(json.dumps(reply, ensure_ascii=False), err=error)
    else:
        print_details(reply, error=error)
