"""Start and stop the macOS user service registered for this data directory."""

import os
import plistlib
import re
import sqlite3
import stat
import subprocess  # nosec B404 -- the service adapter invokes launchctl without a shell
import sys
import time
from contextlib import closing, suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Literal

from medleyplay.console_client import ConsoleClient, ConsoleUnavailableError
from medleyplay.host_os.files import OPEN_NOFOLLOW, OPEN_NONBLOCK
from medleyplay.local_runtime import (
    LocalControlError,
    canonical_folder,
    data_access,
    instance_key,
    runtime_lock,
)
from medleyplay.persistence.database import database_path
from medleyplay.server import AlreadyRunningError, hold_instance_lock

_LAUNCHCTL: Final = "/bin/launchctl"
_WAIT: Final = 20
_MISSING: Final = ("could not find service", "could not find specified service")
_PID: Final = re.compile(r"(?m)^\tpid = ([1-9][0-9]*)$")
_PLIST: Final = re.compile(r"(?m)^\tpath = (.+)$")
_PROGRAM: Final = re.compile(r"(?m)^\tprogram = (.+)$")
_ARGUMENTS: Final = re.compile(r"(?m)^\targuments = \{\n((?:\t\t[^\n]*\n)*)\t\}$")
_MAX_MANIFEST: Final = 64 * 1024
_MAX_PORT: Final = 65535


@dataclass(frozen=True)
class ServicePlan:
    """The executable, listener, and exact launch options for the selected instance."""

    data_dir: Path
    python: Path
    port: int = 8000
    host: str = "127.0.0.1"
    share_app: Path | None = None

    @property
    def label(self) -> str:
        """Return the registered service name for this canonical data directory."""
        return f"org.medleyplay.server.{instance_key(self.data_dir)}"

    @property
    def args(self) -> list[str]:
        """Return the explicit command without shell expansion."""
        args = [
            str(self.python),
            "-m",
            "medleyplay",
            "serve",
            "--console",
            "--data-dir",
            str(self.data_dir.resolve()),
            "--host",
            self.host,
            "--port",
            str(self.port),
            "--capture-log",
        ]
        if self.share_app is not None:
            args.extend(("--share-app", str(self.share_app.resolve())))
        return args

    def plist(self) -> bytes:
        """Describe a demand-start job with no automatic restart."""
        return plistlib.dumps(
            {
                "Label": self.label,
                "ProgramArguments": self.args,
                "RunAtLoad": False,
                "KeepAlive": False,
            }
        )


@dataclass(frozen=True)
class ServiceState:
    """The state launchd reports for the owned service definition."""

    registered: bool
    pid: int | None = None


class MacService:
    """Manage one verified per-user LaunchAgent without affecting unrelated servers."""

    def __init__(self, data_dir: Path, *, python: Path | None = None) -> None:
        """Select a service without registering or starting it."""
        self.data_dir = canonical_folder(data_dir)
        self.plan = ServicePlan(self.data_dir, python or Path(sys.executable).absolute())
        self.path = Path.home() / "Library" / "LaunchAgents" / f"{self.plan.label}.plist"
        self._domain = f"gui/{os.getuid()}"  # noqa: TID251 -- launchd runs on macOS alone
        self._target = f"{self._domain}/{self.plan.label}"

    def state(self) -> ServiceState:
        """Inspect the owned definition; never treat an unknown definition as ours."""
        _require_mac()
        reply = _launch("print", self._target)
        if reply.returncode != 0:
            if any(value in reply.stderr.lower() for value in _MISSING):
                return ServiceState(registered=False)
            _check(reply)
        expected = _check_manifest(self.path, self.plan)
        path = _PLIST.search(reply.stdout)
        if path is None or Path(path[1]).resolve() != self.path.resolve():
            message = "A different launchd service already uses this label."
            raise LocalControlError(message)
        if not _matches_loaded_command(reply.stdout, expected):
            message = "The loaded command does not match the owned service definition."
            raise LocalControlError(message)
        pid = _PID.search(reply.stdout)
        return ServiceState(registered=True, pid=int(pid[1]) if pid else None)

    def install(self, plan: ServicePlan) -> None:
        """Register a new service after exclusive creation of its manifest."""
        _require_mac()
        if not plan.python.is_file() or not _matching_arguments(plan.args, self.data_dir):
            message = (
                "The service needs an existing Python executable and the selected data folder."
            )
            raise LocalControlError(message)
        with runtime_lock(self.data_dir, "service.lock"):
            if self.state().registered:
                message = "A managed service is already registered for this data folder."
                raise LocalControlError(message)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            _check_directory(self.path.parent)
            try:
                _write_new(self.path, plan.plist())
            except FileExistsError as error:
                message = f"A service definition already exists at {self.path}; it was not changed."
                raise LocalControlError(message) from error
            try:
                _check(_launch("bootstrap", self._domain, str(self.path)))
            except LocalControlError:
                try:
                    state = self.state()
                except LocalControlError:
                    state = ServiceState(registered=True)
                if not state.registered:
                    self.path.unlink()
                raise

    def installed(self) -> bool:
        """Check the selected on-disk definition without registering it."""
        _require_mac()
        try:
            self.path.lstat()
        except FileNotFoundError:
            return False
        _check_manifest(self.path, self.plan)
        return True

    def uninstall(self) -> None:
        """Remove only the verified stopped registration, leaving data and logs."""
        _require_mac()
        with runtime_lock(self.data_dir, "service.lock"):
            current = self.state()
            if not self.installed():
                message = "No owned service definition exists for this folder."
                raise LocalControlError(message)
            if current.pid is not None:
                message = "The service is running. Stop it before uninstalling."
                raise LocalControlError(message)
            if current.registered:
                _check(_launch("bootout", self._target))
            self.path.unlink()

    def act(self, action: Literal["start", "stop", "restart"]) -> ServiceState:
        """Run one lifecycle operation, waiting for the selected instance."""
        _require_mac()
        with runtime_lock(self.data_dir, "service.lock"):
            current = self.state()
            if not current.registered:
                if not self.installed():
                    message = "No service is installed. See medleyplay service install --help."
                    raise LocalControlError(message)
                if action == "stop":
                    return current
                _check(_launch("bootstrap", self._domain, str(self.path)))
                current = self.state()
            if action != "start":
                self._stop(current)
            if action != "stop":
                return self._start()
            return self.state()

    def stop_owned(self, pid: int) -> None:
        """Stop the managed process already verified for a legacy console."""
        with runtime_lock(self.data_dir, "service.lock"):
            current = self.state()
            if not current.registered or current.pid != pid:
                message = "The managed service changed before shutdown. No stop was sent."
                raise LocalControlError(message)
            self._stop(current)

    def handoff_plan(self, python: Path) -> tuple[list[str], list[str]]:
        """Preview a runtime change without touching the service or either environment."""
        if not self.state().registered:
            message = "No recognized service is registered. Start an unmanaged server manually."
            raise LocalControlError(message)
        if not python.is_absolute() or not python.is_file() or not os.access(python, os.X_OK):
            message = "Choose an absolute path to the Python executable of the staged installation."
            raise LocalControlError(message)
        record = plistlib.loads(self.path.read_bytes())
        old: list[str] = record["ProgramArguments"]
        previous = Path(old[0])
        if not previous.is_file() or previous.parent.resolve() == python.parent.resolve():
            message = "Keep the old environment intact and stage the new wheel in a separate one."
            raise LocalControlError(message)
        return old, [str(python), *old[1:]]

    def handoff(self, python: Path) -> None:
        """Switch the managed service to a staged runtime, rolling back when safe."""
        with runtime_lock(self.data_dir, "service.lock"):
            old, new = self.handoff_plan(python)
            _check_python(python)
            current = self.state()
            original = self.path.read_bytes()
            backup = self.path.with_suffix(".previous")
            try:
                _write_new(backup, original)
            except FileExistsError as error:
                message = f"An earlier service backup still exists: {backup}."
                raise LocalControlError(message) from error
            try:
                self._stop(current)
                schema = _schema(self.data_dir)
                _check(_launch("bootout", self._target))
            except (LocalControlError, OSError, sqlite3.Error):
                message = (
                    f"The handoff stopped before installing a new definition. Backup: {backup}."
                )
                raise LocalControlError(message) from None
            record = plistlib.loads(original)
            record["ProgramArguments"] = new
            try:
                self._register(plistlib.dumps(record))
                if current.pid is not None:
                    self._start()
            except (LocalControlError, OSError):
                self._restore(original, Path(old[0]), schema, was_running=current.pid is not None)
            else:
                backup.unlink()

    def _register(self, content: bytes) -> None:
        with runtime_lock(self.data_dir, "manifest.lock"):
            temporary = self.path.with_suffix(".pending")
            _write_new(temporary, content)
            temporary.replace(self.path)
        _check(_launch("bootstrap", self._domain, str(self.path)))

    def _restore(
        self,
        original: bytes,
        previous: Path,
        schema: str | None,
        *,
        was_running: bool,
    ) -> None:
        try:
            current = self.state()
            self._stop(current)
            if current.registered:
                _check(_launch("bootout", self._target))
            _require_previous(previous, self.data_dir, schema)
            self._register(original)
            if was_running:
                self._start()
        except (LocalControlError, OSError, sqlite3.Error):
            backup = self.path.with_suffix(".previous")
            message = f"Service handoff failed; recover manually from {backup}."
            raise LocalControlError(message) from None
        message = "Service handoff failed; restored the previous runtime and service definition."
        raise LocalControlError(message)

    def _stop(self, current: ServiceState) -> None:
        if current.pid is None:
            return
        _check(_launch("kill", "SIGTERM", self._target))
        deadline = time.monotonic() + _WAIT
        while time.monotonic() < deadline:
            if self.state().pid is None:
                return
            time.sleep(0.2)
        message = "The managed server did not stop in time. No forced stop or restart was sent."
        raise LocalControlError(message)

    def _start(self) -> ServiceState:
        if self.state().pid is None:
            _require_unused(self.data_dir)
            _check(_launch("kickstart", self._target))
        deadline = time.monotonic() + _WAIT
        client = ConsoleClient(self.data_dir)
        while time.monotonic() < deadline:
            state = self.state()
            if state.pid is not None:
                with suppress(ConsoleUnavailableError):
                    if client.ready().pid == state.pid:
                        return state
            time.sleep(0.2)
        message = "The managed server did not become ready. See medleyplay doctor."
        raise LocalControlError(message)


def _require_mac() -> None:
    if sys.platform != "darwin":
        message = "Managed service control is available only on macOS; use medleyplay server here."
        raise LocalControlError(message)


def installed_services() -> list[MacService]:
    """Find checked per-user definitions, including registrations that are not loaded."""
    _require_mac()
    directory = Path.home() / "Library" / "LaunchAgents"
    if not directory.exists():
        return []
    _check_directory(directory)
    services: list[MacService] = []
    for path in sorted(directory.glob("org.medleyplay.server.*.plist")):
        try:
            service = _service_of(path)
        except (OSError, LocalControlError, ValueError, TypeError, plistlib.InvalidFileException):
            continue
        if service is not None:
            services.append(service)
    return services


def _service_of(path: Path) -> MacService | None:
    record = _manifest(path)
    args = record.get("ProgramArguments") if isinstance(record, dict) else None
    match args[6:7] if isinstance(args, list) else None:
        case [str(path_name)] if "\0" not in path_name:
            folder = Path(path_name)
        case _:
            return None
    if not folder.is_absolute():
        return None
    service = MacService(folder)
    return service if service.path == path and service.installed() else None


def _launch(*args: str) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(  # noqa: S603  # nosec B603 -- fixed executable and explicit arguments
            (_LAUNCHCTL, *args), capture_output=True, check=False, text=True, timeout=5
        )
    except (OSError, subprocess.SubprocessError) as error:
        message = "macOS did not answer the service request in time."
        raise LocalControlError(message) from error


def _check(reply: subprocess.CompletedProcess[str]) -> None:
    if reply.returncode != 0:
        message = f"macOS refused {reply.args[1]} for the user service (exit {reply.returncode})."
        raise LocalControlError(message)


def _check_python(python: Path) -> None:
    try:
        result = subprocess.run(  # noqa: S603  # nosec B603 -- operator selects the Python executable
            (str(python), "-I", "-m", "medleyplay", "--version"),
            capture_output=True,
            check=True,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError) as error:
        message = "The staged installation did not run medleyplay."
        raise LocalControlError(message) from error
    if not result.stdout.startswith(b"medleyplay "):
        message = "The staged executable did not identify itself as MedleyPlay."
        raise LocalControlError(message)


def _schema(data_dir: Path) -> str | None:
    database = database_path(data_dir)
    if not database.is_file():
        return None
    with (
        data_access(data_dir),
        closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as connection,
    ):
        row = connection.execute("SELECT version_num FROM alembic_version").fetchone()
    return None if row is None else str(row[0])


def _require_previous(previous: Path, data_dir: Path, schema: str | None) -> None:
    if not previous.is_file() or _schema(data_dir) != schema:
        message = "The previous runtime cannot safely use the current data."
        raise LocalControlError(message)


def _require_unused(data_dir: Path) -> None:
    if not data_dir.is_dir():
        return
    try:
        with hold_instance_lock(data_dir):
            pass
    except AlreadyRunningError as error:
        message = "Another server is using this data folder. Stop it through its own launcher."
        raise LocalControlError(message) from error


def _check_directory(path: Path) -> None:
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:  # noqa: TID251 -- launchd runs on macOS alone
        message = f"Will not use an unexpected LaunchAgents directory: {path}."
        raise LocalControlError(message)


def _check_manifest(path: Path, expected: ServicePlan) -> tuple[str, ...]:
    message = f"Will not control an unknown service definition: {path}."
    try:
        arguments = _manifest_arguments(path, expected)
    except (OSError, ValueError, TypeError, plistlib.InvalidFileException):
        raise LocalControlError(message) from None
    if arguments is None:
        raise LocalControlError(message)
    return arguments


def _manifest_arguments(path: Path, expected: ServicePlan) -> tuple[str, ...] | None:
    record = _manifest(path)
    if not isinstance(record, dict):
        return None
    args = record.get("ProgramArguments")
    if (
        set(record) == {"Label", "ProgramArguments", "RunAtLoad", "KeepAlive"}
        and record.get("Label") == expected.label
        and record.get("RunAtLoad") is False
        and record.get("KeepAlive") is False
        and isinstance(args, list)
        and _matching_arguments(args, expected.data_dir)
    ):
        return tuple(args)
    return None


def _matches_loaded_command(output: str, expected: tuple[str, ...]) -> bool:
    programs = _PROGRAM.findall(output)
    arguments = _ARGUMENTS.findall(output)
    return (
        programs == [expected[0]]
        and len(arguments) == 1
        and tuple(line.removeprefix("\t\t") for line in arguments[0].splitlines()) == expected
    )


def _matching_arguments(value: object, folder: Path) -> bool:
    match value:
        case [
            str(python),
            "-m",
            "medleyplay",
            "serve",
            "--console",
            "--data-dir",
            str(data_dir),
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            *suffix,
        ] if data_dir == str(folder) and _absolute_path(data_dir) and _absolute_path(python):
            if re.fullmatch(r"[0-9]{1,5}", port) is None or not 1 <= int(port) <= _MAX_PORT:
                return False
        case _:
            return False
    if suffix[:1] == ["--capture-log"]:
        suffix = suffix[1:]
    match suffix:
        case []:
            return True
        case ["--share-app", str(bundle)]:
            return _absolute_path(bundle)
        case _:
            return False


def _absolute_path(path: str) -> bool:
    return not any(char in path for char in "\0\t\r\n") and Path(path).is_absolute()


def _manifest(path: Path) -> object:
    _check_directory(path.parent)
    descriptor = os.open(path, os.O_RDONLY | OPEN_NONBLOCK | OPEN_NOFOLLOW)
    with os.fdopen(descriptor, "rb") as stream:
        info = os.fstat(descriptor)
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_uid != os.getuid()  # noqa: TID251 -- launchd runs on macOS alone
            or info.st_mode & 0o022
            or info.st_nlink != 1
        ):
            return None
        content = stream.read(_MAX_MANIFEST + 1)
    return plistlib.loads(content) if len(content) <= _MAX_MANIFEST else None


def _write_new(path: Path, content: bytes) -> None:
    descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | OPEN_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "wb") as stream:
        stream.write(content)
