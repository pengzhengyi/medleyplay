"""Select a data folder or pin a command to a verified live run."""

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated

import typer

from medleyplay.console_client import folder_for_server_id, server_for_name
from medleyplay.local_runtime import LocalControlError, canonical_folder, normalize_name

InstanceName = Annotated[str | None, typer.Option(help="Select a live server by name.")]
ServerId = Annotated[int | None, typer.Option("--id", min=1, help="Select a live server by ID.")]


@dataclass(frozen=True)
class SelectedServer:
    """Keep the original live identity when addressing a command by ID or name."""

    folder: Path
    server_id: int | None = None


def has_explicit_folder(context: typer.Context, data_dir: Path | None) -> bool:
    """Check for a folder option at either the root or the selected command."""
    return data_dir is not None or context.find_root().params.get("data_dir") is not None


def select_server(
    context: typer.Context,
    locate: Callable[[Path | None], Path],
    data_dir: Path | None,
    name: str | None,
    server_id: int | None = None,
) -> SelectedServer:
    """Select a folder or look up a verified run without falling back to Library aliases."""
    explicit_folder = has_explicit_folder(context, data_dir)
    if server_id is not None:
        if name is not None or explicit_folder:
            message = "Choose only one of --id, --name, or --data-dir."
            raise LocalControlError(message)
        return SelectedServer(folder_for_server_id(server_id), server_id)
    if name is not None:
        if explicit_folder:
            message = "Choose either --name or --data-dir, not both."
            raise LocalControlError(message)
        return SelectedServer(*server_for_name(normalize_name(name)))
    return SelectedServer(canonical_folder(locate(data_dir)))
