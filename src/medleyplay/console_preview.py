"""Describe a proposed command without making any changes."""

import json
from pathlib import Path
from typing import Annotated

import typer
from pydantic import JsonValue

from medleyplay.console_client import safe_text

DryRun = Annotated[
    bool, typer.Option("--dry-run", help="Preview without changing data, Jobs, or services.")
]


def dry_run_requested(context: typer.Context, *, dry_run: bool = False) -> bool:
    """Take a dry-run flag from the leaf or any enclosing command group."""
    if dry_run or context.params.get("dry_run") is True or context.params.get("_dry_run") is True:
        return True
    cursor = context.parent
    while cursor is not None:
        if cursor.params.get("dry_run") is True or cursor.params.get("_dry_run") is True:
            return True
        cursor = cursor.parent
    return False


def preview(
    context: typer.Context,
    folder: Path,
    action: str,
    detail: str,
    *,
    dry_run: bool = False,
    machine: bool = False,
    options: dict[str, JsonValue] | None = None,
) -> bool:
    """Print a local plan and let the caller return before performing the action."""
    if not dry_run_requested(context, dry_run=dry_run):
        return False
    if machine:
        typer.echo(
            json.dumps(
                {
                    "schema": 1,
                    "dry_run": True,
                    "action": action,
                    "data_dir": str(folder),
                    "detail": detail,
                    **(options or {}),
                },
                ensure_ascii=False,
            )
        )
    else:
        typer.echo(safe_text(f"Dry run for {folder}: {detail}"))
        for key, value in (options or {}).items():
            typer.echo(safe_text(f"  {key}: {value}"))
    return True
