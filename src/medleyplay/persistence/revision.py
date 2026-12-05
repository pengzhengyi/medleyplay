"""The database revision: numbers that change whenever a write changes a table's rows."""

import sqlite3
import threading
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from sqlite3 import Connection as SQLiteConnection
from typing import Final

from sqlalchemy import Connection, Engine, event
from sqlalchemy.pool import ConnectionPoolEntry, PoolProxiedConnection

# cspell:ignore checkin
_CHANGES: Final = "table_changes"

EVERY_TABLE: Final = "*"
"""Stands for every table: a write to it, or a read of it, could have touched any."""

_WRITES: Final = frozenset({sqlite3.SQLITE_INSERT, sqlite3.SQLITE_UPDATE, sqlite3.SQLITE_DELETE})
# Python's sqlite3 begins a transaction itself before a write, even one taken from its
# statement cache; SQLite asks about that, which says nothing of the write.
_AROUND: Final = frozenset({sqlite3.SQLITE_TRANSACTION, sqlite3.SQLITE_SAVEPOINT})

type _Authorizer = Callable[[int, str | None, str | None, str | None, str | None], int]

_ignoring = threading.local()
_reading = threading.local()


@dataclass(frozen=True)
class Basis:
    """The tables a read used, at the revisions they had before it began.

    `tables` is `None` when the read used a statement the revision could not see, so it
    stands only while no table changes. `value` is the whole database's revision then.
    """

    value: int
    tables: frozenset[tuple[str, int]] | None


@dataclass
class _Changes:
    """What one connection's statements changed, from when it was lent until it returns."""

    lent_at: int = 0
    counted: int = 0
    changed: set[str] = field(default_factory=set)
    # The statement running now: whether SQLite asked about it, and what it may write.
    seen: bool = False
    writes: set[str] = field(default_factory=set)
    before: int = 0


class DatabaseRevision:
    """Counts, for each table, the units of work that changed its rows.

    SQLite asks the connection about every table a statement reads or writes, foreign
    key actions included, when it prepares the statement. A table written by a
    statement that changed rows moves once the connection returns, after its
    transaction ended. A write that matches no rows moves nothing, and every way of
    writing counts. `value` moves whenever any table does.

    It relies on SQLite preparing every statement afresh, as `make_engine` sets up: a
    statement reused from Python's statement cache is never asked about, so it counts
    as reading, or writing, every table.
    """

    def __init__(self) -> None:
        """Start every table at revision zero."""
        self._value = 0
        self._tables: dict[str, int] = {}
        self._lock = threading.Lock()

    @property
    def value(self) -> int:
        """Return the whole database's revision: how many units of work changed rows."""
        return self._value

    def bump(self, tables: Iterable[str] = (EVERY_TABLE,)) -> None:
        """Move `tables` to their next revision; every table, unless told which."""
        with self._lock:
            self._value += 1
            for table in set(tables):
                self._tables[table] = self._tables.get(table, 0) + 1

    def read[T](self, build: Callable[[], T]) -> tuple[T, Basis]:
        """Run `build`, and return what it returned and the tables it read on this thread.

        Their revisions are those from before it began, so the read is never said to be
        newer than the rows it holds.
        """
        with self._lock:
            value, before = self._value, dict(self._tables)
        stack: list[set[str]] = _reading.__dict__.setdefault("stack", [])
        tables: set[str] = set()
        stack.append(tables)
        try:
            built = build()
        finally:
            stack.pop()
            if stack:
                stack[-1].update(tables)
        if EVERY_TABLE in tables:
            return built, Basis(value, None)
        tables.add(EVERY_TABLE)
        return built, Basis(value, frozenset((table, before.get(table, 0)) for table in tables))

    def stands(self, basis: Basis) -> bool:
        """Return whether no table `basis` read has changed since."""
        with self._lock:
            if basis.tables is None:
                return self._value == basis.value
            return all(self._tables.get(table, 0) == at for table, at in basis.tables)

    @staticmethod
    @contextmanager
    def ignoring() -> Iterator[None]:
        """Leave the revision alone for connections this thread gives back inside the block.

        Only for bookkeeping, such as when a session was last seen: a write here must
        change nothing a cached answer is built from, or that answer goes stale.
        """
        outer = getattr(_ignoring, "on", False)
        _ignoring.on = True
        try:
            yield
        finally:
            _ignoring.on = outer

    def watch(self, engine: Engine) -> None:
        """Move the tables a connection of `engine` changed whenever it returns.

        A connection that is invalidated returns with nothing to compare, so every table
        moves.
        """
        event.listen(engine, "checkout", self._lent)
        event.listen(engine, "before_cursor_execute", self._starting)
        event.listen(engine, "after_cursor_execute", self._ran)
        event.listen(engine, "checkin", self._returned)

    @staticmethod
    def _lent(
        dbapi_connection: SQLiteConnection,
        record: ConnectionPoolEntry,
        _proxy: PoolProxiedConnection,
    ) -> None:
        changes = record.info.get(_CHANGES)
        if changes is None:
            changes = record.info[_CHANGES] = _Changes()
            dbapi_connection.set_authorizer(_asked(changes))
        changes.lent_at = dbapi_connection.total_changes
        changes.counted = 0
        changes.changed.clear()

    @staticmethod
    def _starting(connection: Connection, cursor: sqlite3.Cursor, *_: object) -> None:
        changes = connection.info.get(_CHANGES)
        if changes is not None:
            changes.seen = False
            changes.writes.clear()
            changes.before = cursor.connection.total_changes

    @staticmethod
    def _ran(connection: Connection, cursor: sqlite3.Cursor, *_: object) -> None:
        changes = connection.info.get(_CHANGES)
        if changes is None:
            return
        if not changes.seen:
            _note_read(EVERY_TABLE)
        changed = cursor.connection.total_changes - changes.before
        if changed > 0:
            changes.counted += changed
            known = changes.seen and changes.writes
            changes.changed.update(changes.writes if known else {EVERY_TABLE})

    def _returned(
        self, dbapi_connection: SQLiteConnection | None, record: ConnectionPoolEntry
    ) -> None:
        changes = record.info.get(_CHANGES)
        if dbapi_connection is None or changes is None:
            self.bump()
            return
        if getattr(_ignoring, "on", False):
            return
        tables = set(changes.changed)
        if dbapi_connection.total_changes - changes.lent_at > changes.counted:
            # Rows changed outside a statement it watched, such as one that raised.
            tables.add(EVERY_TABLE)
        if tables:
            self.bump(tables)


def _asked(changes: _Changes) -> _Authorizer:
    """Return the authorizer that notes, for `changes`, each table a statement uses."""

    def asked(
        action: int, table: str | None, _column: str | None, _db: str | None, _trigger: str | None
    ) -> int:
        if action in _AROUND:
            return sqlite3.SQLITE_OK
        changes.seen = True
        if table is not None and not table.startswith("sqlite_"):
            if action in _WRITES:
                changes.writes.add(table)
            elif action == sqlite3.SQLITE_READ:
                _note_read(table)
        return sqlite3.SQLITE_OK

    return asked


def _note_read(table: str) -> None:
    stack: list[set[str]] | None = getattr(_reading, "stack", None)
    if stack:
        stack[-1].add(table)
