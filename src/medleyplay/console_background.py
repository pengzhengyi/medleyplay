"""Start an independent server and manage it through its live local console."""

import os
import subprocess  # nosec B404
import sys
import threading
import time
from contextlib import suppress
from pathlib import Path
from typing import Final

from medleyplay.console_client import ConsoleClient, ConsoleUnavailableError, Readiness
from medleyplay.console_service import MacService
from medleyplay.exit_codes import SERVER_NAME_BUSY
from medleyplay.local_runtime import (
    LiveNameInUseError,
    LocalControlError,
    console_running,
    runtime_dir,
    runtime_lock,
)
from medleyplay.web.console_ingress import (
    BACKGROUND_ENV,
    CONSOLE_UNAVAILABLE,
    console_available,
    socket_path,
)

_WAIT: Final = 30
_INTERVAL: Final = 0.2


def background_args(
    folder: Path,
    port: int,
    *,
    safe_mode: bool,
    live_name: str | None = None,
    share_app: Path | None = None,
) -> tuple[str, ...]:
    """Return the exact argument vector without launching the server."""
    args: tuple[str, ...] = (
        sys.executable,
        "-m",
        "medleyplay",
        "serve",
        "--console",
        "--capture-log",
        "--host",
        "127.0.0.1",
        "--port",
        str(port),
        "--data-dir",
        str(folder),
    )
    if safe_mode:
        args += ("--safe-mode",)
    if live_name is not None:
        args += ("--as", live_name)
    if share_app is not None:
        args += ("--share-helper", str(share_app))
    return args


def start_background(
    folder: Path,
    port: int,
    *,
    safe_mode: bool,
    live_name: str | None = None,
    share_app: Path | None = None,
) -> Readiness:
    """Start one server in a new session and wait for that process to announce readiness."""
    if not console_available():
        raise LocalControlError(CONSOLE_UNAVAILABLE)
    client = ConsoleClient(folder)
    with runtime_lock(client.data_dir, "service.lock"):
        _check_start(client.data_dir)
        process = subprocess.Popen(  # noqa: S603  # nosec B603
            background_args(
                client.data_dir, port, safe_mode=safe_mode, live_name=live_name, share_app=share_app
            ),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env={**os.environ, BACKGROUND_ENV: "1"},
            start_new_session=True,
        )
        try:
            return _wait_for_child(client, process, live_name=live_name)
        finally:
            if process.poll() is None:
                threading.Thread(target=process.wait, daemon=True).start()


def _check_start(folder: Path) -> None:
    if console_running(folder):
        message = "A server already holds this console. Run medleyplay server list first."
        raise LocalControlError(message)
    if sys.platform == "darwin" and _has_service(folder):
        message = "This folder has a macOS service. Use medleyplay service start instead."
        raise LocalControlError(message)


def _has_service(folder: Path) -> bool:
    service = MacService(folder)
    return service.installed() or service.state().registered


def _wait_for_child(
    client: ConsoleClient, child: subprocess.Popen[bytes], *, live_name: str | None
) -> Readiness:
    deadline = time.monotonic() + _WAIT
    while time.monotonic() < deadline and child.poll() is None:
        with suppress(ConsoleUnavailableError):
            ready = client.ready(timeout=0.25)
            if ready.pid == child.pid and ready.generation is not None and ready.background:
                return ready
        time.sleep(_INTERVAL)
    status = child.poll()
    if status == SERVER_NAME_BUSY and live_name is not None:
        raise LiveNameInUseError(live_name)
    if status is None:
        message = (
            f"Readiness was not confirmed for detached PID {child.pid}. "
            "No stop was sent. Check medleyplay server list."
        )
    else:
        message = f"The detached server exited with status {status} before it became ready."
    log = runtime_dir(client.data_dir) / "server.log"
    message = f"{message} Look for its log at {log}."
    raise LocalControlError(message)


def stop_instance(client: ConsoleClient, ready: Readiness) -> None:
    """Request shutdown and wait for this run to release its private console."""
    generation = ready.generation
    if generation is None:
        message = "This server does not support local shutdown. Stop it through its launcher."
        raise LocalControlError(message)
    path = socket_path(client.data_dir)
    original = path.lstat()
    client.request_stop(generation)
    deadline = time.monotonic() + _WAIT
    while time.monotonic() < deadline:
        if not _same_socket(path, original) or not console_running(client.data_dir):
            return
        time.sleep(_INTERVAL)
    message = "This server did not finish shutting down in time. No forced stop was sent."
    raise LocalControlError(message)


def _same_socket(path: Path, original: os.stat_result) -> bool:
    try:
        current = path.lstat()
    except FileNotFoundError:
        return False
    return os.path.samestat(original, current) and original.st_ctime_ns == current.st_ctime_ns
