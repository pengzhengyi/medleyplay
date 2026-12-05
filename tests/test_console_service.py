"""Service operations use the owned LaunchAgent and do not force a restart."""

import os
import plistlib
import shlex
import subprocess
import sys
from pathlib import Path

import pytest

from medleyplay import console_service
from medleyplay.__main__ import main
from medleyplay.console_client import ConsoleClient, Readiness
from medleyplay.console_service import MacService, installed_services
from medleyplay.local_runtime import LocalControlError

# The background service is launchd's.
pytestmark = pytest.mark.posix_only


def test_service_preview_saves_a_custom_helper_as_an_absolute_legacy_argument(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    library = tmp_path / "library"
    args = [
        "service",
        "install",
        "--data-dir",
        str(library),
        "--share-helper",
        "~/Applications/Custom Share.app",
        "--dry-run",
    ]

    assert main(args, platform="darwin") == 0

    command = next(
        line.strip().removeprefix("command: ")
        for line in capsys.readouterr().out.splitlines()
        if line.strip().startswith("command: ")
    )
    assert shlex.split(command)[-2:] == [
        "--share-app",
        str(tmp_path / "Applications" / "Custom Share.app"),
    ]
    assert not library.exists()


def _launchd_job(path: Path, arguments: list[str], pid: int | None) -> str:
    """Return a launchctl print record for a running or stopped job."""
    program = f"\tprogram = {arguments[0]}\n"
    joined = "".join(f"\t\t{argument}\n" for argument in arguments)
    process = f"\tpid = {pid}\n" if pid else ""
    return f"\tpath = {path}\n{program}\targuments = {{\n{joined}\t}}\n{process}"


@pytest.mark.parametrize("owned", [True, False], ids=["owned", "other-definition"])
def test_restart_only_signals_the_owned_service_and_waits_for_new_readiness(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    owned: bool,
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(sys, "platform", "darwin")
    service = MacService(tmp_path / "data")
    service.path.parent.mkdir(parents=True)
    service.path.write_bytes(service.plan.plist())
    registered = service.path if owned else tmp_path / "Unknown.plist"
    calls: list[tuple[str, ...]] = []
    pid: int | None = 12

    def launch(*args: str) -> subprocess.CompletedProcess[str]:
        nonlocal pid
        if args[0] == "print":
            return subprocess.CompletedProcess(
                args, 0, stdout=_launchd_job(registered, service.plan.args, pid)
            )
        calls.append(args)
        pid = None if args[0] == "kill" else 23
        return subprocess.CompletedProcess(args, 0)

    def ready(_: ConsoleClient) -> Readiness:
        return Readiness(23, "0.0.0")

    monkeypatch.setattr(console_service, "_launch", launch)
    monkeypatch.setattr(ConsoleClient, "ready", ready)

    if not owned:
        with pytest.raises(LocalControlError, match="different launchd service"):
            service.act("restart")
        assert not calls
        return
    result = service.act("restart")

    target = f"gui/{os.getuid()}/{service.plan.label}"  # noqa: TID251 -- launchd runs on macOS alone
    assert calls == [("kill", "SIGTERM", target), ("kickstart", target)]
    assert result.pid == 23


def test_failed_handoff_restarts_the_previous_runtime_with_the_previous_definition(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(sys, "platform", "darwin")
    previous, staged = tmp_path / "old" / "python", tmp_path / "new" / "python"
    for python in (previous, staged):
        python.parent.mkdir()
        python.touch(mode=0o700)
    service = MacService(tmp_path / "data", python=previous)
    service.path.parent.mkdir(parents=True)
    original = service.plan.plist()
    service.path.write_bytes(original)
    registered, pid = True, 12
    launches: list[str] = []

    def launch(*args: str) -> subprocess.CompletedProcess[str]:
        nonlocal registered, pid
        match args[0]:
            case "print":
                if not registered:
                    return subprocess.CompletedProcess(args, 1, stderr="Could not find service")
                arguments = plistlib.loads(service.path.read_bytes())["ProgramArguments"]
                details = _launchd_job(service.path, arguments, pid)
                return subprocess.CompletedProcess(args, 0, stdout=details)
            case "kill":
                pid = 0
            case "bootout":
                registered = False
            case "bootstrap":
                registered = True
            case "kickstart":
                runtime = plistlib.loads(service.path.read_bytes())["ProgramArguments"][0]
                launches.append(runtime)
                if runtime == str(staged):
                    return subprocess.CompletedProcess(args, 1)
                pid = 23
        return subprocess.CompletedProcess(args, 0)

    monkeypatch.setattr(console_service, "_launch", launch)
    monkeypatch.setattr(console_service, "_check_python", lambda _: None)
    monkeypatch.setattr(ConsoleClient, "ready", lambda _: Readiness(23, "0.0.0"))

    with pytest.raises(LocalControlError, match="restored the previous runtime"):
        service.handoff(staged)

    assert launches == [str(staged), str(previous)]
    assert service.path.read_bytes() == original
    assert service.state().pid == 23


def test_uninstall_refuses_a_running_service_and_only_removes_its_stopped_definition(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(sys, "platform", "darwin")
    owned = MacService(tmp_path / "music")
    owned.data_dir.mkdir()
    data = owned.data_dir / "keep.txt"
    data.write_text("Library data")
    owned.path.parent.mkdir(parents=True)
    owned.path.write_bytes(owned.plan.plist())
    other = MacService(tmp_path / "other")
    foreign = plistlib.loads(other.plan.plist())
    foreign["ProgramArguments"] += ["--data-dir", str(owned.data_dir)]
    other.path.write_bytes(plistlib.dumps(foreign))
    running = True
    calls: list[str] = []

    def launch(*args: str) -> subprocess.CompletedProcess[str]:
        if args[0] == "print":
            details = _launchd_job(owned.path, owned.plan.args, 42 if running else None)
            return subprocess.CompletedProcess(args, 0, stdout=details)
        calls.append(args[0])
        return subprocess.CompletedProcess(args, 0)

    monkeypatch.setattr(console_service, "_launch", launch)

    assert [service.data_dir for service in installed_services()] == [owned.data_dir]
    with pytest.raises(LocalControlError, match="Stop it before uninstalling"):
        owned.uninstall()
    assert calls == []
    running = False
    owned.uninstall()

    assert calls == ["bootout"]
    assert not owned.path.exists()
    assert other.path.is_file()
    assert data.read_text() == "Library data"


@pytest.mark.parametrize("difference", ["program", "folder", "missing"])
def test_service_refuses_to_act_when_the_loaded_command_is_not_the_verified_definition(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, difference: str
) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(sys, "platform", "darwin")
    owned = MacService(tmp_path / "music")
    owned.path.parent.mkdir(parents=True)
    owned.path.write_bytes(owned.plan.plist())
    arguments = owned.plan.args
    if difference == "program":
        arguments = ["/bin/sleep", "60"]
    elif difference == "folder":
        arguments[arguments.index("--data-dir") + 1] = str(tmp_path / "other")
    detail = _launchd_job(owned.path, arguments, 42)
    if difference == "missing":
        detail = f"\tpath = {owned.path}\n\tpid = 42\n"
    mutations: list[str] = []

    def launch(*args: str) -> subprocess.CompletedProcess[str]:
        if args[0] == "print":
            return subprocess.CompletedProcess(args, 0, stdout=detail)
        mutations.append(args[0])
        return subprocess.CompletedProcess(args, 1)

    monkeypatch.setattr(console_service, "_launch", launch)

    with pytest.raises(LocalControlError, match="loaded command"):
        owned.act("stop")

    assert mutations == []
