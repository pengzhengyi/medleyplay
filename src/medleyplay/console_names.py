"""Store optional instance names separately from the Libraries they select."""

import json
import os
import re
import stat
from collections.abc import Callable
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Annotated, Final, Literal

import typer
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from medleyplay.console_client import folder_for_server_id
from medleyplay.host_os.files import OPEN_NOFOLLOW, OPEN_NONBLOCK, remove, replace
from medleyplay.host_os.privacy import owned_privately
from medleyplay.local_runtime import LocalControlError, canonical_folder, runtime_lock

InstanceName = Annotated[str | None, typer.Option(help="Select a named instance.")]
ServerId = Annotated[int | None, typer.Option("--id", min=1, help="Select a live server by ID.")]
_NAME: Final = re.compile(r"[a-z][a-z0-9-]{0,31}")
_MAX_BYTES: Final = 64 * 1024
_MAX_NAMES: Final = 256


class _Names(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    schema_version: Literal[1]
    names: dict[str, str] = Field(max_length=_MAX_NAMES)


def _file() -> Path:
    state = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state")
    if not state.is_absolute():
        message = "XDG_STATE_HOME must be an absolute path."
        raise LocalControlError(message)
    return state / "medleyplay" / "instances.json"


def normalize_name(name: str) -> str:
    """Return a canonical name or explain the supported spelling."""
    normalized = name.lower()
    if not name.isascii() or not _NAME.fullmatch(normalized):
        message = "Use 1 to 32 ASCII letters, digits, or hyphens, starting with a letter."
        raise LocalControlError(message)
    return normalized


def names_by_folder() -> dict[Path, str]:
    """Return known names without creating the registry."""
    return {Path(path): name for name, path in _read(_file()).names.items()}


def select_folder(
    context: typer.Context,
    locate: Callable[[Path | None], Path],
    data_dir: Path | None,
    name: str | None,
    server_id: int | None = None,
) -> Path:
    """Accept an explicit name or folder without guessing another running instance."""
    explicit_folder = data_dir is not None or context.find_root().params.get("data_dir") is not None
    if server_id is not None:
        if name is not None or explicit_folder:
            message = "Choose only one of --id, --name, or --data-dir."
            raise LocalControlError(message)
        return folder_for_server_id(server_id)
    if name is None:
        return canonical_folder(locate(data_dir))
    if explicit_folder:
        message = "Choose either --name or --data-dir, not both."
        raise LocalControlError(message)
    key = normalize_name(name)
    path = _read(_file()).names.get(key)
    if path is None:
        message = f"No instance is named {key!r}. Run medleyplay server list."
        raise LocalControlError(message)
    folder = Path(path)
    if canonical_folder(folder) != folder:
        message = "The named folder now points to a different path. Select a folder explicitly."
        raise LocalControlError(message)
    return folder


def save_name(folder: Path, name: str) -> str:
    """Assign one local name atomically, without overwriting another instance's name."""
    key, canonical = normalize_name(name), str(canonical_folder(folder))
    file = _file()
    with runtime_lock(file.parent, "names.lock"):
        record = _read(file)
        if key in record.names and record.names[key] != canonical:
            message = f"The instance name {key!r} is already in use."
            raise LocalControlError(message)
        record.names = {label: path for label, path in record.names.items() if path != canonical}
        record.names[key] = canonical
        _write(file, record)
    return key


def _private_directory(folder: Path, *, create: bool = False) -> None:
    if create:
        folder.mkdir(parents=True, mode=0o700, exist_ok=True)
    info = folder.lstat()
    if not stat.S_ISDIR(info.st_mode) or not owned_privately(info):
        message = "The instance name registry must be inside a private directory you own."
        raise LocalControlError(message)


def _read(file: Path) -> _Names:
    try:
        _private_directory(file.parent)
        descriptor = os.open(file, os.O_RDONLY | OPEN_NONBLOCK | OPEN_NOFOLLOW)
    except FileNotFoundError:
        return _Names(schema_version=1, names={})
    with os.fdopen(descriptor, "rb") as stream:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or not owned_privately(info) or info.st_nlink != 1:
            message = "Will not read an unexpected instance name registry."
            raise LocalControlError(message)
        contents = stream.read(_MAX_BYTES + 1)
    try:
        record = _Names.model_validate_json(contents) if len(contents) <= _MAX_BYTES else None
    except ValidationError:
        record = None
    if record is None or any(
        not _NAME.fullmatch(name) or "\0" in path or not Path(path).is_absolute()
        for name, path in record.names.items()
    ):
        message = "The instance name registry is invalid."
        raise LocalControlError(message)
    return record


def _write(file: Path, record: _Names) -> None:
    contents = (json.dumps(record.model_dump(), sort_keys=True) + "\n").encode()
    if len(record.names) > _MAX_NAMES or len(contents) > _MAX_BYTES:
        message = "The instance name registry is full."
        raise LocalControlError(message)
    _private_directory(file.parent, create=True)
    temporary: Path | None = None
    try:
        # Closed before it takes the name: Windows can't rename a file still open.
        with NamedTemporaryFile(dir=file.parent, prefix=".instances-", delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(contents)
            stream.flush()
            os.fsync(stream.fileno())
        replace(temporary, file)
    finally:
        if temporary is not None:
            remove(temporary, missing_ok=True)
