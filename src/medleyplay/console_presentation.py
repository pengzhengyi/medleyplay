"""Format console replies for people without changing their JSON representation."""

from collections.abc import Mapping, Sequence

from pydantic import JsonValue
from rich.bar import Bar
from rich.console import Console, Group
from rich.filesize import decimal
from rich.panel import Panel
from rich.pretty import Pretty
from rich.table import Table
from rich.text import Text

from medleyplay.console_client import safe_text


def print_rows(
    rows: Sequence[Mapping[str, JsonValue]], columns: tuple[tuple[str, str], ...]
) -> None:
    """Display structured values in stable, labeled columns."""
    table = Table(*(label for _, label in columns))
    for row in rows:
        table.add_row(*(_cell(row[key]) if key in row else Text("-") for key, _ in columns))
    Console().print(table)


def print_details(reply: JsonValue, *, error: bool = False) -> None:
    """Show structured replies as tables and individual values as plain text."""
    console = Console(stderr=error)
    if isinstance(reply, dict):
        table = Table("Field", "Value")
        for key, value in reply.items():
            table.add_row(Text(safe_text(key.replace("_", " ").capitalize())), _cell(value))
        console.print(table)
    elif isinstance(reply, list):
        if not reply:
            console.print("No items.")
            return
        table = Table("Item")
        for value in reply:
            table.add_row(_cell(value))
        console.print(table)
    else:
        console.print(_cell(reply))


def print_storage(reply: JsonValue) -> None:
    """Compare managed bytes and disk capacity without scanning the filesystem."""
    if not isinstance(reply, dict) or reply.get("error"):
        print_details(reply)
        return
    table = Table("Category", "Size", "Share of disk", box=None)
    disk = _bytes(reply.get("disk_size"))
    for key, label in (
        ("downloads", "Downloads"),
        ("cache", "Cache"),
        ("reserved", "Reserved (pending)"),
        ("free", "Free on disk"),
    ):
        size = _bytes(reply.get(key))
        bar = Bar(disk, 0, min(size, disk), width=20) if disk and size is not None else Text("-")
        table.add_row(label, decimal(size) if size is not None else "Unknown", bar)
    limit = _bytes(reply.get("limit"))
    free = _bytes(reply.get("min_free"))
    policy = Text.assemble(
        ("Download and cache limit: ", "bold"),
        decimal(limit) if limit is not None else "None",
        "\n",
        ("Minimum free space: ", "bold"),
        decimal(free) if free is not None else "Unknown",
    )
    Console().print(Panel(Group(table, policy), title="Storage", title_align="left"))
    details: dict[str, JsonValue] = {
        key: reply[key]
        for key in ("wanted", "wanted_by_account", "last_evaluation", "preview")
        if key in reply and reply[key] is not None
    }
    if details:
        print_details(details)


def _bytes(value: JsonValue) -> int | None:
    return value if type(value) is int and value >= 0 else None


def _cell(value: JsonValue) -> Text | Pretty:
    if isinstance(value, (list, dict)):
        return Pretty(value)
    if isinstance(value, bool):
        return Text("Yes" if value else "No")
    return Text("None" if value is None else safe_text(str(value)))
