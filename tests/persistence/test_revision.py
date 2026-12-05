"""The database revision: a table's moves once its rows change and their connection returns."""

import threading
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
from sqlalchemy import (
    Engine,
    ForeignKey,
    String,
    create_engine,
    delete,
    insert,
    select,
    text,
    update,
)
from sqlalchemy.dialects.sqlite import insert as upsert
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker

from medleyplay.persistence.database import database_url, make_engine, make_sessionmaker
from medleyplay.persistence.revision import Basis, DatabaseRevision


class _Base(DeclarativeBase):
    pass


class _NoteRow(_Base):
    """A note: the table most of these tests write, so they need no schema of the app's."""

    __tablename__ = "note"

    id: Mapped[int] = mapped_column(primary_key=True)
    body: Mapped[str] = mapped_column(String(64))


class _TagRow(_Base):
    """A tag on a note, deleted with its note."""

    __tablename__ = "tag"

    id: Mapped[int] = mapped_column(primary_key=True)
    note_id: Mapped[int] = mapped_column(ForeignKey("note.id", ondelete="CASCADE"))


class _PinRow(_Base):
    """A pin, on a note or on none; it stays, on none, when its note is deleted."""

    __tablename__ = "pin"

    id: Mapped[int] = mapped_column(primary_key=True)
    note_id: Mapped[int | None] = mapped_column(ForeignKey("note.id", ondelete="SET NULL"))


@pytest.fixture
def engine(tmp_path: Path) -> Iterator[Engine]:
    engine = make_engine(database_url(tmp_path))
    _Base.metadata.create_all(engine)
    yield engine
    engine.dispose()


@pytest.fixture
def units(engine: Engine) -> sessionmaker[Session]:
    return make_sessionmaker(engine)


@pytest.fixture
def revision(engine: Engine, units: sessionmaker[Session]) -> DatabaseRevision:
    """Return a revision watching a database of one note, `1: "first"`, its tag, and its pin."""
    with units.begin() as db:
        db.add(_NoteRow(id=1, body="first"))
        db.flush()
        db.add_all([_TagRow(id=1, note_id=1), _PinRow(id=1, note_id=1)])
    watched = DatabaseRevision()
    watched.watch(engine)
    return watched


Write = Callable[[Session], object]


def _orm_insert(db: Session) -> None:
    db.add(_NoteRow(id=2, body="second"))


def _orm_update(db: Session) -> None:
    note = db.get(_NoteRow, 1)
    assert note is not None
    note.body = "changed"


def _orm_delete(db: Session) -> None:
    note = db.get(_NoteRow, 1)
    assert note is not None
    db.delete(note)


def _core_update(db: Session) -> object:
    return db.execute(update(_NoteRow).where(_NoteRow.id == 1).values(body="changed"))


def _core_delete(db: Session) -> object:
    return db.execute(delete(_NoteRow).where(_NoteRow.id == 1))


def _text_insert(db: Session) -> object:
    return db.execute(text("INSERT INTO note (id, body) VALUES (2, 'second')"))


def _insert_or_update(db: Session) -> object:
    statement = upsert(_NoteRow).values(id=1, body="changed")
    return db.execute(
        statement.on_conflict_do_update(index_elements=[_NoteRow.id], set_={"body": "changed"})
    )


def _batch_insert(db: Session) -> object:
    return db.execute(insert(_NoteRow), [{"id": 2, "body": "b"}, {"id": 3, "body": "c"}])


@pytest.mark.parametrize(
    "write",
    [
        _orm_insert,
        _orm_update,
        _orm_delete,
        _core_update,
        _core_delete,
        _text_insert,
        _insert_or_update,
        _batch_insert,
    ],
)
def test_a_write_that_changes_rows_changes_the_revision(
    units: sessionmaker[Session], revision: DatabaseRevision, write: Write
) -> None:
    before = revision.value

    with units.begin() as db:
        write(db)

    assert revision.value > before


def _select(db: Session) -> object:
    return db.scalars(select(_NoteRow)).all()


def _pragma(db: Session) -> object:
    return db.execute(text("PRAGMA busy_timeout")).all()


def _update_matching_nothing(db: Session) -> object:
    return db.execute(update(_NoteRow).where(_NoteRow.id == 99).values(body="changed"))


def _delete_matching_nothing(db: Session) -> object:
    return db.execute(delete(_NoteRow).where(_NoteRow.body == "absent"))


@pytest.mark.parametrize(
    "read",
    [_select, _pragma, _update_matching_nothing, _delete_matching_nothing],
)
def test_a_unit_that_changes_no_rows_leaves_the_revision_alone(
    units: sessionmaker[Session], revision: DatabaseRevision, read: Write
) -> None:
    before = revision.value

    with units.begin() as db:
        read(db)

    assert revision.value == before


def test_the_revision_changes_when_the_connection_returns_not_when_the_statement_runs(
    units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    before = revision.value

    with units.begin() as db:
        _orm_insert(db)
        db.flush()
        during = revision.value

    assert during == before
    assert revision.value > before


def test_a_unit_rolled_back_after_changing_rows_changes_the_revision(
    units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    before = revision.value

    with units() as db:
        _core_update(db)
        db.rollback()

    assert revision.value > before


def test_an_invalidated_connection_changes_the_revision(
    engine: Engine, revision: DatabaseRevision
) -> None:
    before = revision.value

    with engine.connect() as connection:
        connection.invalidate()

    assert revision.value > before


def test_a_write_inside_ignoring_leaves_the_revision_alone(
    units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    before = revision.value

    with DatabaseRevision.ignoring(), units.begin() as db:
        _orm_update(db)

    assert revision.value == before


def test_a_write_after_ignoring_ends_changes_the_revision(
    units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    with DatabaseRevision.ignoring(), units.begin() as db:
        _orm_update(db)
    before = revision.value

    with units.begin() as db:
        _orm_insert(db)

    assert revision.value > before


def test_a_write_on_another_thread_while_one_ignores_changes_the_revision(
    units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    before = revision.value

    def write() -> None:
        with units.begin() as db:
            _orm_insert(db)

    with DatabaseRevision.ignoring():
        other = threading.Thread(target=write)
        other.start()
        other.join(10)

    assert revision.value > before


def _notes_read(units: sessionmaker[Session], revision: DatabaseRevision) -> Basis:
    """Read every note, as an answer's build would, and return what that read stands on."""

    def read() -> list[str]:
        with units() as db:
            return list(db.scalars(select(_NoteRow.body)))

    _, basis = revision.read(read)
    return basis


def _pin_elsewhere(db: Session) -> None:
    db.add(_PinRow(id=2, note_id=None))


def test_a_read_stands_while_only_other_tables_change(
    units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    basis = _notes_read(units, revision)

    with units.begin() as db:
        _pin_elsewhere(db)

    assert revision.stands(basis)


@pytest.mark.parametrize(
    "write",
    [
        _orm_insert,
        _orm_update,
        _orm_delete,
        _core_update,
        _core_delete,
        _text_insert,
        _insert_or_update,
        _batch_insert,
    ],
)
def test_a_read_falls_once_a_table_it_read_changes(
    units: sessionmaker[Session], revision: DatabaseRevision, write: Write
) -> None:
    basis = _notes_read(units, revision)

    with units.begin() as db:
        write(db)

    assert not revision.stands(basis)


@pytest.mark.parametrize("child", [_TagRow, _PinRow], ids=["cascade", "set-null"])
def test_a_read_of_a_child_table_falls_when_deleting_a_parent_changes_its_rows(
    units: sessionmaker[Session], revision: DatabaseRevision, child: type[_TagRow | _PinRow]
) -> None:
    def read() -> list[int]:
        with units() as db:
            return list(db.scalars(select(child.id)))

    _, basis = revision.read(read)

    with units.begin() as db:
        _core_delete(db)

    assert not revision.stands(basis)


def test_a_read_through_plain_sql_notes_the_tables_it_read(
    units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    def read() -> object:
        with units() as db:
            joined = text("SELECT tag.id FROM tag JOIN note ON note.id = tag.note_id")
            return db.execute(joined).all()

    _, basis = revision.read(read)
    with units.begin() as db:
        _pin_elsewhere(db)
    still = revision.stands(basis)
    with units.begin() as db:
        _orm_update(db)

    assert still
    assert not revision.stands(basis)


def test_a_statement_that_changed_nothing_leaves_its_table_alone_though_its_unit_wrote(
    units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    basis = _notes_read(units, revision)

    with units.begin() as db:
        _update_matching_nothing(db)
        _pin_elsewhere(db)

    assert revision.stands(basis)


def test_a_read_returns_what_its_build_returned(
    units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    def read() -> list[str]:
        with units() as db:
            return list(db.scalars(select(_NoteRow.body)))

    bodies, _ = revision.read(read)

    assert bodies == ["first"]


def test_a_read_notes_only_what_its_own_thread_read(
    units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    def read_pins_elsewhere() -> None:
        with units() as db:
            db.scalars(select(_PinRow.id)).all()

    def read() -> list[str]:
        other = threading.Thread(target=read_pins_elsewhere)
        other.start()
        other.join(10)
        with units() as db:
            return list(db.scalars(select(_NoteRow.body)))

    _, basis = revision.read(read)
    with units.begin() as db:
        _pin_elsewhere(db)

    assert revision.stands(basis)


def test_a_read_falls_when_the_whole_database_is_marked_changed(
    units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    basis = _notes_read(units, revision)

    revision.bump()

    assert not revision.stands(basis)


def test_a_read_falls_when_a_connection_is_invalidated(
    engine: Engine, units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    basis = _notes_read(units, revision)

    with engine.connect() as connection:
        connection.invalidate()

    assert not revision.stands(basis)


def test_a_read_stands_across_a_write_inside_ignoring(
    units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    basis = _notes_read(units, revision)

    with DatabaseRevision.ignoring(), units.begin() as db:
        _orm_update(db)

    assert revision.stands(basis)


@pytest.fixture
def cached_engine(tmp_path: Path) -> Iterator[Engine]:
    """Return an engine that keeps Python's statement cache, which hides a repeated statement."""
    engine = create_engine(database_url(tmp_path))
    _Base.metadata.create_all(engine)
    with engine.begin() as connection:
        connection.execute(insert(_NoteRow), [{"id": 1, "body": "first"}])
    yield engine
    engine.dispose()


def test_a_read_it_could_not_see_falls_with_any_change(cached_engine: Engine) -> None:
    units = make_sessionmaker(cached_engine)
    revision = DatabaseRevision()
    revision.watch(cached_engine)
    _notes_read(units, revision)  # prepares the statement, so the next run reuses it

    basis = _notes_read(units, revision)
    with units.begin() as db:
        _pin_elsewhere(db)

    assert not revision.stands(basis)


def test_a_write_it_could_not_see_changes_every_table(cached_engine: Engine) -> None:
    units = make_sessionmaker(cached_engine)
    revision = DatabaseRevision()
    revision.watch(cached_engine)
    with units.begin() as db:
        db.execute(insert(_PinRow).values(id=2, note_id=None))
    basis = _notes_read(units, revision)

    with units.begin() as db:  # the same statement again, from the cache
        db.execute(insert(_PinRow).values(id=3, note_id=None))

    assert not revision.stands(basis)


def test_the_engine_prepares_each_statement_afresh_so_every_one_is_seen(
    engine: Engine, units: sessionmaker[Session], revision: DatabaseRevision
) -> None:
    _notes_read(units, revision)

    basis = _notes_read(units, revision)
    with units.begin() as db:
        _pin_elsewhere(db)

    assert revision.stands(basis)
