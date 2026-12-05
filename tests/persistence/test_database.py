"""The database: migrations match the schema, and every connection is configured."""

# cspell:ignore addfinalizer

import hashlib
import json
import uuid
from datetime import datetime
from pathlib import Path

import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, Engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.persistence.database import (
    MIGRATIONS,
    MigrationError,
    database_url,
    make_engine,
    migrate,
)
from medleyplay.persistence.schema import Base, UtcDateTime


def test_the_migrations_build_exactly_the_schema_the_code_declares(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)

    with engine.connect() as connection:
        differences = compare_metadata(MigrationContext.configure(connection), Base.metadata)
    engine.dispose()

    assert differences == []


def test_adding_video_lookups_preserves_saved_picture_searches(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0061")
    images = [{"title": "Front cover", "url": "https://example.test/cover.jpg"}]
    with engine.begin() as connection:
        connection.execute(
            text("INSERT INTO picture_search (key, images) VALUES ('album:1', :images)"),
            {"images": json.dumps(images)},
        )

    _migrate_to(engine, "0062")

    with engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0062"
        saved = connection.execute(text("SELECT images FROM picture_search")).scalar_one()
        assert json.loads(saved) == images
        assert connection.scalar(text("SELECT count(*) FROM video_lookup")) == 0
        assert not connection.exec_driver_sql("PRAGMA foreign_key_check").all()
    engine.dispose()


def test_migrating_a_current_database_again_changes_nothing(
    units: sessionmaker[Session],
) -> None:
    engine = units.kw["bind"]

    migrate(engine)

    with engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == _head()


def test_downgrading_does_not_discard_a_download_hold(units: sessionmaker[Session]) -> None:
    engine = units.kw["bind"]
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "INSERT INTO download_hold (site, subject, part, reason)"
            " VALUES ('bilibili', 'video:BVHeld', 0, 'response_unknown')"
        )

    with pytest.raises(RuntimeError, match="while download Holds"):
        _migrate_to(engine, "0065", down=True)

    with engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == _head()
        assert connection.scalar(text("SELECT reason FROM download_hold")) == "response_unknown"
        assert connection.scalar(text("SELECT count(*) FROM download_receipt")) == 0
        assert connection.scalar(text("SELECT count(provider_http_status) FROM job")) == 0


@pytest.mark.parametrize(
    ("job_kind", "status", "state", "kind"),
    [
        ("download_source", 403, "queued", "plugin"),
        ("download_source", 412, "queued", "plugin"),
        ("download_source", 429, "waiting", "network"),
        ("lookup_video", 429, "waiting", "network"),
    ],
)
def test_rollback_before_recovery_cannot_reawaken_an_old_provider_attempt(
    tmp_path: Path,
    request: pytest.FixtureRequest,
    job_kind: str,
    status: int,
    state: str,
    kind: str,
) -> None:
    engine = make_engine(database_url(tmp_path))
    request.addfinalizer(engine.dispose)
    _migrate_to(engine, "0065")
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO job (kind, target, request, state, attempts, interruptions,"
                " failure_kind, failure_message, created_at, started_at)"
                " VALUES (:job_kind, 'legacy:1', :request, :state, 1, 0,"
                " :kind, :failure, '2026-10-01', '2026-10-01')"
            ),
            {
                "job_kind": job_kind,
                "request": json.dumps(
                    {"site": "bilibili", "video": "BV1Xx41117Tz", "part": 1}
                    if job_kind == "download_source"
                    else {"site": "bilibili", "link": "https://b23.tv/night"}
                ),
                "state": state,
                "kind": kind,
                "failure": f"HTTP {status}",
            },
        )
    migrate(engine)

    with pytest.raises(RuntimeError, match="unresolved provider"):
        _migrate_to(engine, "0065", down=True)

    with engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == _head()


def _head() -> str | None:
    config = Config()
    config.set_main_option("script_location", MIGRATIONS)
    return ScriptDirectory.from_config(config).get_current_head()


@pytest.mark.parametrize(
    ("pragma", "expected"), [("foreign_keys", 1), ("busy_timeout", 5000), ("journal_mode", "wal")]
)
def test_every_connection_to_a_file_database_is_configured(
    units: sessionmaker[Session], pragma: str, expected: object
) -> None:
    with units() as db:
        assert db.scalar(text(f"PRAGMA {pragma}")) == expected


def test_an_in_memory_database_keeps_its_default_journal() -> None:
    engine = make_engine("sqlite://")

    with engine.connect() as connection:
        assert connection.scalar(text("PRAGMA journal_mode")) == "memory"
    engine.dispose()


def test_a_naive_datetime_is_refused_rather_than_guessed() -> None:
    with pytest.raises(ValueError, match="naive"):
        UtcDateTime().process_bind_param(datetime(2026, 1, 1), make_engine("sqlite://").dialect)  # noqa: DTZ001 -- the naive value is the input under test


def test_migrating_keeps_an_accounts_oldest_smart_playlist_of_favorites_as_its_favorites(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0008")
    favorites = {"version": 1, "match": "all", "conditions": [_FAVORITE]}
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO account (id, username, display_name, password_hash, role, created_at)"
                " VALUES (1, 'alice', 'Alice', 'x', 'admin', '2026-10-01 00:00:00.000000')"
            )
        )
        for name, rules, created in [
            ("Hearts", favorites, "2026-10-02"),
            ("Favorites", favorites, "2026-10-03"),
            (
                "Not favorites",
                {**favorites, "conditions": [{**_FAVORITE, "negate": True}]},
                "2026-10-01",
            ),
            ("Road trip", None, "2026-10-01"),
        ]:
            connection.execute(
                text(
                    "INSERT INTO playlist (id, account_id, name, rules, keep_downloaded,"
                    " created_at, updated_at) VALUES (:id, 1, :name, :rules, 0, :at, :at)"
                ),
                {
                    "id": uuid.uuid4().hex,
                    "name": name,
                    "rules": None if rules is None else json.dumps(rules),
                    "at": f"{created} 00:00:00.000000",
                },
            )

    migrate(engine)

    with engine.connect() as connection:
        marked = connection.execute(
            text("SELECT name, builtin FROM playlist WHERE builtin IS NOT NULL")
        ).all()
    engine.dispose()
    assert marked == [("Hearts", "favorites")]


def test_migrating_records_each_tracks_values_with_the_origin_they_most_likely_had(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0011")
    with engine.begin() as connection:
        for track_id, title, artist, kind, locator in [
            (1, "Night Drive", "Blue Room", "library", "1/Albums/01 Intro.flac"),
            (2, "BV1dm4y1s7ak", "", "library", "2/BV1dm4y1s7ak.m4a"),
            (3, "Mixtape", "Blue Room", "bilibili", "BV17x411w7KC/p1"),
        ]:
            connection.execute(
                text(
                    "INSERT INTO track (id, title, artist, album, album_artist, added_at)"
                    " VALUES (:id, :title, :artist, '', '', '2026-10-01 00:00:00.000000')"
                ),
                {"id": track_id, "title": title, "artist": artist},
            )
            connection.execute(
                text(
                    "INSERT INTO source (track_id, kind, locator, state, details)"
                    " VALUES (:id, :kind, :locator, 'ok', '{}')"
                ),
                {"id": track_id, "kind": kind, "locator": locator},
            )

    migrate(engine)

    with engine.connect() as connection:
        values = connection.execute(
            text("SELECT track_id, field, origin, value FROM track_value ORDER BY 1, 2, 3")
        ).all()
    engine.dispose()
    assert [
        (track, field, origin, json.loads(value)) for track, field, origin, value in values
    ] == [
        (1, "artist", "files", "Blue Room"),
        (1, "title", "file_name", "01 Intro"),
        (1, "title", "files", "Night Drive"),
        (2, "title", "file_name", "BV1dm4y1s7ak"),
        (3, "artist", "video", "Blue Room"),
        (3, "title", "video", "Mixtape"),
    ]


def test_a_migration_refused_for_broken_references_leaves_the_database_as_it_was(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0011")
    with engine.connect() as connection:
        # A Source of a Track that is gone: only a database edited by hand could hold one.
        connection.exec_driver_sql("PRAGMA foreign_keys = OFF")
        connection.execute(
            text(
                "INSERT INTO source (track_id, kind, locator, state, details)"
                " VALUES (99, 'library', '1/Gone.flac', 'ok', '{}')"
            )
        )
        connection.commit()

    with pytest.raises(MigrationError, match="1 broken reference"):
        migrate(engine)

    with engine.connect() as connection:
        version = connection.scalar(text("SELECT version_num FROM alembic_version"))
        columns = {row.name for row in connection.execute(text("PRAGMA table_info(track)"))}
    engine.dispose()
    assert (version, "track_number" in columns) == ("0011", False)


def test_undoing_the_covers_forgets_every_cover_value(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO track (id, title, artist, album, album_artist, genre, added_at)"
                " VALUES (1, 'Bremen', '', '', '', '', '2026-10-01 00:00:00.000000')"
            )
        )
        for field, value in [("title", '"Bremen"'), ("cover", f'"{"0" * 64}"')]:
            connection.execute(
                text(
                    "INSERT INTO track_value (track_id, origin, field, value, recorded_at)"
                    " VALUES (1, 'household', :field, :value, '2026-10-01 00:00:00.000000')"
                ),
                {"field": field, "value": value},
            )

    _migrate_to(engine, "0014", down=True)

    with engine.connect() as connection:
        fields = connection.scalars(text("SELECT field FROM track_value")).all()
    engine.dispose()
    assert fields == ["title"]


def test_the_proxy_table_keeps_only_a_scheme_and_port_the_core_takes(
    units: sessionmaker[Session],
) -> None:
    insert = text(
        "INSERT INTO proxy (site, scheme, host, port, has_login, saved_at)"
        " VALUES ('bilibili', :scheme, '127.0.0.1', :port, 0, '2026-11-04 00:00:00.000000')"
    )

    for scheme, port in [("socks5", 7890), ("http", 0), ("http", 65536)]:
        with pytest.raises(IntegrityError), units.begin() as db:
            db.execute(insert, {"scheme": scheme, "port": port})

    with units.begin() as db:
        db.execute(insert, {"scheme": "socks5h", "port": 7890})


def test_undoing_the_proxy_migration_drops_the_table(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)

    _migrate_to(engine, "0016", down=True)

    with engine.connect() as connection:
        tables = connection.scalars(text("SELECT name FROM sqlite_master WHERE type = 'table'"))
        assert "proxy" not in tables.all()
    engine.dispose()


_ADD_VIDEO_TEXT = text(
    "INSERT INTO video_text (track_id, title, description, chapters, came_from, recorded_at)"
    " VALUES (1, 'Melt', '', '[]', :came_from, '2026-11-05 00:00:00.000000')"
)


def test_a_videos_text_may_have_come_from_the_household_a_file_or_the_site_and_nowhere_else(
    units: sessionmaker[Session],
) -> None:
    with units.begin() as db:
        _add_track(db.connection(), "Melt", track_id=1)

    for came_from in ("household", "file", "site"):
        with units.begin() as db:
            db.execute(text("DELETE FROM video_text"))
            db.execute(_ADD_VIDEO_TEXT, {"came_from": came_from})
    with pytest.raises(IntegrityError), units.begin() as db:
        db.execute(_ADD_VIDEO_TEXT, {"came_from": "friend"})


def test_undoing_the_enrichers_migration_makes_text_read_from_the_site_the_households(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)
    with engine.begin() as connection:
        _add_track(connection, "Melt", track_id=1)
        connection.execute(_ADD_VIDEO_TEXT, {"came_from": "site"})
        connection.execute(
            text(
                "INSERT INTO enricher_ask (enricher, subject, asked_at)"
                " VALUES ('bilibili-details', 'BV1', '2026-11-05 00:00:00.000000')"
            )
        )

    _migrate_to(engine, "0017", down=True)

    with engine.connect() as connection:
        came_from = connection.scalars(text("SELECT came_from FROM video_text")).all()
        tables = connection.scalars(text("SELECT name FROM sqlite_master WHERE type = 'table'"))
        assert (came_from, {"video_ask", "enricher_ask", "enricher_stop"} & set(tables.all())) == (
            ["household"],
            set(),
        )
    engine.dispose()


_ASK = {"enricher": "bilibili-details", "key": "BV1dm4y1s7ak", "at": "2026-11-05 00:00:00.000000"}


def test_migrating_keeps_every_video_asked_as_a_subject_asked(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0018")
    with engine.begin() as connection:
        connection.execute(
            text("INSERT INTO video_ask (enricher, video, asked_at) VALUES (:enricher, :key, :at)"),
            _ASK,
        )

    migrate(engine)

    with engine.connect() as connection:
        asked = connection.execute(text("SELECT enricher, subject FROM enricher_ask")).all()
        tables = connection.scalars(text("SELECT name FROM sqlite_master WHERE type = 'table'"))
        assert ([tuple(row) for row in asked], "video_ask" in tables.all()) == (
            [("bilibili-details", "BV1dm4y1s7ak")],
            False,
        )
    engine.dispose()


def test_undoing_the_asks_migration_keeps_every_subject_asked_as_a_video_asked(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO enricher_ask (enricher, subject, asked_at)"
                " VALUES (:enricher, :key, :at)"
            ),
            _ASK,
        )

    _migrate_to(engine, "0018", down=True)

    with engine.connect() as connection:
        asked = connection.execute(text("SELECT enricher, video FROM video_ask")).all()
        assert [tuple(row) for row in asked] == [("bilibili-details", "BV1dm4y1s7ak")]
    engine.dispose()


def test_the_ai_migration_adds_the_provider_and_the_suggested_song_lists(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0019")

    _migrate_to(engine, "0020")

    with engine.connect() as connection:
        tables = set(
            connection.scalars(text("SELECT name FROM sqlite_master WHERE type = 'table'"))
        )
    engine.dispose()
    assert {"ai_setting", "ai_suggestion"} <= tables


def test_the_provider_has_one_row_only(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0022")
    insert = text(
        "INSERT INTO ai_setting (id, base_url, model, has_key, saved_at)"
        " VALUES (:id, 'https://api.deepseek.com', 'deepseek-flash', 1,"
        " '2026-11-06 00:00:00.000000')"
    )

    with engine.begin() as connection, pytest.raises(IntegrityError):
        connection.execute(insert, {"id": 2})
    engine.dispose()


def _set_up_deepseek_before_several(connection: Connection, *, has_key: bool) -> None:
    """Keep the one provider of revision 0022: DeepSeek's `deepseek-flash`, its key as asked."""
    connection.execute(
        text(
            "INSERT INTO ai_setting (id, base_url, model, has_key, saved_at)"
            " VALUES (1, 'https://api.deepseek.com', 'deepseek-flash', :has_key,"
            " '2026-11-06 00:00:00.000000')"
        ),
        {"has_key": has_key},
    )


@pytest.mark.parametrize(("has_key", "secret"), [(True, "ai:key"), (False, None)])
def test_the_provider_set_up_before_several_becomes_the_first_with_its_key_where_it_was(
    tmp_path: Path, *, has_key: bool, secret: str | None
) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0022")
    with engine.begin() as connection:
        _set_up_deepseek_before_several(connection, has_key=has_key)

    migrate(engine)

    with engine.connect() as connection:
        rows = connection.execute(
            text("SELECT position, base_url, model, key_secret, failure FROM ai_provider")
        ).all()
        tables = set(
            connection.scalars(text("SELECT name FROM sqlite_master WHERE type = 'table'"))
        )
    engine.dispose()
    assert [tuple(row) for row in rows] == [
        (0, "https://api.deepseek.com", "deepseek-flash", secret, None)
    ]
    assert "ai_setting" not in tables


def test_one_address_and_model_is_one_provider(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)
    insert = text(
        "INSERT INTO ai_provider (id, position, base_url, model, saved_at)"
        " VALUES (:id, :id, 'https://api.deepseek.com', 'deepseek-flash',"
        " '2026-11-06 00:00:00.000000')"
    )

    with engine.begin() as connection:
        connection.execute(insert, {"id": "1"})
        with pytest.raises(IntegrityError):
            connection.execute(insert, {"id": "2"})
    engine.dispose()


def test_undoing_the_providers_migration_keeps_the_first_with_a_key_only_under_the_old_name(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)
    insert = text(
        "INSERT INTO ai_provider (id, position, base_url, model, key_secret, saved_at)"
        " VALUES (:id, :position, 'https://api.deepseek.com', :model, :secret,"
        " '2026-11-06 00:00:00.000000')"
    )
    with engine.begin() as connection:
        connection.execute(
            insert, {"id": "b", "position": 1, "model": "second", "secret": "ai:key"}
        )
        connection.execute(
            insert, {"id": "a", "position": 0, "model": "first", "secret": "ai:key:a"}
        )

    _migrate_to(engine, "0022", down=True)

    with engine.connect() as connection:
        rows = connection.execute(text("SELECT id, model, has_key FROM ai_setting")).all()
    engine.dispose()
    assert [tuple(row) for row in rows] == [(1, "first", 0)]


def test_removing_a_track_removes_the_song_list_suggested_for_it(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)
    with engine.begin() as connection:
        track = _add_track(connection, "Re:Start")
        connection.execute(
            text(
                "INSERT INTO ai_suggestion (track_id, songs, suggested_at)"
                " VALUES (:track, '[]', '2026-11-06 00:00:00.000000')"
            ),
            {"track": track},
        )

    with engine.begin() as connection:
        connection.execute(text("DELETE FROM track WHERE id = :id"), {"id": track})
        left = connection.scalar(text("SELECT count(*) FROM ai_suggestion"))
    engine.dispose()

    assert left == 0


def test_undoing_the_ai_migration_drops_what_an_ai_model_suggested(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)
    with engine.begin() as connection:
        track = _add_track(connection, "Re:Start")
        for origin in ("household", "ai"):
            connection.execute(
                text(
                    "INSERT INTO track_value (track_id, origin, field, value, recorded_at)"
                    " VALUES (:track, :origin, 'title', '\"T\"', '2026-11-06 00:00:00.000000')"
                ),
                {"track": track, "origin": origin},
            )

    _migrate_to(engine, "0019", down=True)

    with engine.connect() as connection:
        origins = connection.scalars(text("SELECT origin FROM track_value")).all()
        tables = set(
            connection.scalars(text("SELECT name FROM sqlite_master WHERE type = 'table'"))
        )
    engine.dispose()
    assert (origins, {"ai_setting", "ai_suggestion"} & tables) == (["household"], set())


def test_a_removed_tracks_id_is_never_given_to_another(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)
    with engine.begin() as connection:
        _add_track(connection, "Intro")
        removed = _add_track(connection, "Outro")
        connection.execute(text("DELETE FROM track WHERE id = :id"), {"id": removed})

    with engine.begin() as connection:
        added = _add_track(connection, "Night Drive")
    engine.dispose()

    assert added > removed


def test_keeping_track_ids_unique_keeps_every_track_and_the_rows_naming_it(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0015")
    with engine.begin() as connection:
        _add_track(connection, "Intro", track_id=1)
        _add_track(connection, "Outro", track_id=2)
        connection.execute(
            text(
                "INSERT INTO track_value (track_id, origin, field, value, recorded_at)"
                " VALUES (1, 'household', 'title', '\"Intro\"', '2026-10-01 00:00:00.000000')"
            )
        )

    migrate(engine)
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM track WHERE id = 2"))
        added = _add_track(connection, "Night Drive")
        tracks = connection.execute(text("SELECT id, title FROM track ORDER BY id")).all()
        values = connection.execute(text("SELECT track_id, field FROM track_value")).all()
    engine.dispose()

    assert added == 3
    assert [tuple(row) for row in tracks] == [(1, "Intro"), (3, "Night Drive")]
    assert [tuple(row) for row in values] == [(1, "title")]


def _add_track(connection: Connection, title: str, *, track_id: int | None = None) -> int:
    """Add a Track called `title` as SQL would, with `track_id` or the next id; return its id."""
    added = connection.execute(
        text(
            "INSERT INTO track (id, title, artist, album, album_artist, genre, added_at)"
            " VALUES (:id, :title, '', '', '', '', '2026-10-01 00:00:00.000000') RETURNING id"
        ),
        {"id": track_id, "title": title},
    ).scalar_one()
    return int(added)


def test_undoing_the_kind_migration_forgets_every_kind_the_household_named(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO track (id, title, artist, album, album_artist, genre, kind, added_at)"
                " VALUES (1, 'Bremen', '', '', '', '', 'album', '2026-11-07 00:00:00.000000')"
            )
        )
        for field, value in [("title", '"Bremen"'), ("kind", '"album"')]:
            connection.execute(
                text(
                    "INSERT INTO track_value (track_id, origin, field, value, recorded_at)"
                    " VALUES (1, 'household', :field, :value, '2026-11-07 00:00:00.000000')"
                ),
                {"field": field, "value": value},
            )

    _migrate_to(engine, "0023", down=True)

    with engine.connect() as connection:
        fields = connection.scalars(text("SELECT field FROM track_value")).all()
        titles = connection.scalars(text("SELECT title FROM track")).all()
    engine.dispose()
    assert (fields, titles) == (["title"], ["Bremen"])


def test_upgrading_marks_every_session_as_started_before_devices(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0024")
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO account (id, username, display_name, password_hash, role, created_at)"
                " VALUES (1, 'alice', 'Alice', 'x', 'admin', '2026-11-07 00:00:00.000000')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO session (account_id, token_hash, created_at, last_seen_at)"
                " VALUES (1, :hash, '2026-11-07 00:00:00.000000', '2026-11-07 00:00:00.000000')"
            ),
            {"hash": "0" * 64},
        )

    migrate(engine)

    with engine.connect() as connection:
        sessions = connection.execute(
            text("SELECT device_id, from_before_devices FROM session")
        ).all()
    engine.dispose()
    assert [tuple(s) for s in sessions] == [(None, 1)]


def test_undoing_the_devices_migration_keeps_every_session(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO account (id, username, display_name, password_hash, role, created_at)"
                " VALUES (1, 'alice', 'Alice', 'x', 'admin', '2026-11-07 00:00:00.000000')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO session (account_id, token_hash, created_at, last_seen_at)"
                " VALUES (1, :hash, '2026-11-07 00:00:00.000000', '2026-11-07 00:00:00.000000')"
            ),
            {"hash": "0" * 64},
        )

    _migrate_to(engine, "0024", down=True)

    with engine.connect() as connection:
        sessions = connection.scalars(text("SELECT account_id FROM session")).all()
    engine.dispose()
    assert sessions == [1]


_FAVORITE = {"field": "favorite", "op": "is", "value": True}


def _migrate_to(engine: Engine, revision: str, *, down: bool = False) -> None:
    config = Config()
    config.set_main_option("script_location", MIGRATIONS)
    with engine.connect() as connection:
        # As `migrate` does: rebuilding a table must not cascade into the rows that name it.
        connection.exec_driver_sql("PRAGMA foreign_keys = OFF")
        connection.commit()
        with connection.begin():
            config.attributes["connection"] = connection
            (command.downgrade if down else command.upgrade)(config, revision)


def test_artist_profile_migration_moves_bound_household_values_only(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0068")
    with engine.begin() as connection:
        for artist in ("bound", "unbound"):
            connection.execute(
                text(
                    "INSERT INTO artist (id, name, sort_name, disambiguation, country, found_at)"
                    " VALUES (:artist, :artist, :artist, '', '', '2026-11-07 00:00:00')"
                ),
                {"artist": artist},
            )
            connection.execute(
                text(
                    "INSERT INTO artist_household (artist_id, shown_as, about, photo, changed_at)"
                    " VALUES (:artist, 'My artist', 'My note', :photo, '2026-11-07 00:00:00')"
                ),
                {"artist": artist, "photo": "a" * 64},
            )
        connection.execute(
            text(
                "INSERT INTO library_artist (id, name, musicbrainz_id)"
                " VALUES ('local', 'Local credit', 'bound')"
            )
        )

    migrate(engine)

    with engine.connect() as connection:
        profile = connection.execute(
            text("SELECT artist_id, shown_as, about, photo FROM library_artist_profile")
        ).one()
        remaining = connection.scalars(text("SELECT artist_id FROM artist_household")).all()
    _migrate_to(engine, "0068", down=True)
    with engine.connect() as connection:
        restored = connection.execute(
            text(
                "SELECT artist_id, shown_as, about, photo FROM artist_household ORDER BY artist_id"
            )
        ).all()
    engine.dispose()
    assert profile == ("local", "My artist", "My note", "a" * 64)
    assert remaining == ["unbound"]
    assert restored == [
        ("bound", "My artist", "My note", "a" * 64),
        ("unbound", "My artist", "My note", "a" * 64),
    ]


def test_missing_details_upgrade_keeps_tracks_and_cascades_suggestions_on_delete(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0062")
    with engine.begin() as connection:
        track = _add_track(connection, "Intro")

    migrate(engine)

    with engine.begin() as connection:
        assert (
            connection.scalar(text("SELECT title FROM track WHERE id = :id"), {"id": track})
            == "Intro"
        )
        connection.exec_driver_sql(
            'INSERT INTO missing_details (track_id, key, "values") VALUES (?, ?, ?)',
            (track, "a" * 64, '{"album":"Live"}'),
        )
        connection.execute(text("DELETE FROM track WHERE id = :id"), {"id": track})
        assert connection.scalar(text("SELECT count(*) FROM missing_details")) == 0
    engine.dispose()


def test_migrating_forgets_when_musicbrainz_was_asked_so_it_is_asked_again_for_ratings(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0026")
    with engine.begin() as connection:
        for enricher in ("musicbrainz", "bilibili-details"):
            connection.execute(
                text(
                    "INSERT INTO enricher_ask (enricher, subject, asked_at)"
                    " VALUES (:enricher, 'a subject', '2026-11-01 00:00:00.000000')"
                ),
                {"enricher": enricher},
            )

    migrate(engine)

    with engine.connect() as connection:
        asked = connection.scalars(text("SELECT enricher FROM enricher_ask")).all()
    engine.dispose()
    assert asked == ["bilibili-details"]


def test_migrating_forgets_when_wikidata_answered_so_each_artist_is_asked_again_for_a_photo(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0039")
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO artist"
                " (id, name, sort_name, disambiguation, country, found_at, names_at)"
                " VALUES ('b10bbbfc', 'The Beatles', 'Beatles, The', '', 'GB',"
                " '2026-11-01 00:00:00.000000', '2026-11-02 00:00:00.000000')"
            )
        )

    migrate(engine)

    with engine.connect() as connection:
        asked = connection.execute(text("SELECT names_at, page, photo FROM artist")).one()
    engine.dispose()
    assert tuple(asked) == (None, None, None)


def test_upgrading_records_every_play_when_it_was_played_and_clears_none(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0027")
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO account (id, username, display_name, password_hash, role, created_at)"
                " VALUES (1, 'alice', 'Alice', 'x', 'admin', '2026-11-07 00:00:00.000000')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO track (id, title, artist, album, album_artist, genre, added_at)"
                " VALUES (1, 'Bremen', '', '', '', '', '2026-11-07 00:00:00.000000')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO play (account_id, id, track_id, played_at)"
                " VALUES (1, :id, 1, '2026-11-07 09:14:00.000000')"
            ),
            {"id": uuid.UUID(int=1).hex},
        )

    migrate(engine)

    with engine.connect() as connection:
        plays = connection.execute(text("SELECT recorded_at, cleared FROM play")).all()
    engine.dispose()
    assert [tuple(play) for play in plays] == [("2026-11-07 09:14:00.000000", 0)]


def test_undoing_the_album_rating_migration_drops_the_table(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)

    _migrate_to(engine, "0028", down=True)

    with engine.connect() as connection:
        tables = connection.scalars(text("SELECT name FROM sqlite_master WHERE type = 'table'"))
        assert "album_rating" not in tables.all()
    engine.dispose()


def test_upgrading_leaves_earlier_plays_without_a_time_and_every_total_at_none(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0029")
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO account (id, username, display_name, password_hash, role, created_at)"
                " VALUES (1, 'alice', 'Alice', 'x', 'admin', '2026-11-07 00:00:00.000000')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO track (id, title, artist, album, album_artist, genre, added_at)"
                " VALUES (1, 'Bremen', '', '', '', '', '2026-11-07 00:00:00.000000')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO play (account_id, id, track_id, played_at, recorded_at, cleared)"
                " VALUES (1, :id, 1, '2026-11-07 09:14:00.000000', '2026-11-07 09:14:00.000000', 0)"
            ),
            {"id": uuid.UUID(int=1).hex},
        )
        connection.execute(
            text(
                "INSERT INTO track_state (account_id, track_id, favorite, play_count)"
                " VALUES (1, 1, 0, 1)"
            )
        )

    migrate(engine)

    with engine.connect() as connection:
        plays = connection.scalars(text("SELECT listened_ms FROM play")).all()
        states = connection.execute(text("SELECT listened_ms, timed_plays FROM track_state")).all()
    engine.dispose()
    assert (plays, [tuple(state) for state in states]) == ([None], [(0, 0)])


def test_migrating_binds_every_tracks_artists_and_one_artist_per_musicbrainz_artist(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0045")
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO artist"
                " (id, name, sort_name, disambiguation, country, found_at)"
                " VALUES ('b10bbbfc', 'The Beatles', 'Beatles, The', '', 'GB',"
                " '2026-11-01 00:00:00.000000')"
            )
        )
        for key in ("披头士", "甲壳虫"):
            connection.execute(
                text(
                    "INSERT INTO artist_link (key, name, artist_id, linked_at)"
                    " VALUES (:key, :key, 'b10bbbfc', '2026-11-01 00:00:00.000000')"
                ),
                {"key": key},
            )
        for title, artist, album_artist in (
            ("Yesterday", "披头士", ""),
            ("Help!", "甲壳虫", ""),
            ("Creep", "Radiohead", "RADIOHEAD"),
            ("Untitled", "", ""),
        ):
            connection.execute(
                text(
                    "INSERT INTO track (title, artist, album, album_artist, genre, added_at)"
                    " VALUES (:title, :artist, '', :album_artist, '', '2026-10-01 00:00:00.000000')"
                ),
                {"title": title, "artist": artist, "album_artist": album_artist},
            )

    migrate(engine)

    with engine.connect() as connection:
        bound = connection.execute(
            text(
                "SELECT track.title, track_artist.album_artist, track_artist.artist_id,"
                " track_artist.written FROM track_artist JOIN track ON track.id = track_id"
                " ORDER BY track.id, track_artist.album_artist"
            )
        ).all()
        linked = connection.scalars(
            text("SELECT musicbrainz_id FROM library_artist WHERE musicbrainz_id IS NOT NULL")
        ).all()
    engine.dispose()
    ids = {(title, album_artist): artist_id for title, album_artist, artist_id, _ in bound}
    assert [(title, written) for title, _, _, written in bound] == [
        ("Yesterday", "披头士"),
        ("Help!", "甲壳虫"),
        ("Creep", "Radiohead"),
        ("Creep", "RADIOHEAD"),
    ]
    assert ids[("Yesterday", False)] == ids[("Help!", False)]
    assert ids[("Creep", False)] == ids[("Creep", True)] != ids[("Yesterday", False)]
    assert linked == ["b10bbbfc"]


def _favorites_of_alice_before_ids(connection: Connection) -> None:
    """Alice's favorites by name: *Jay*, naming an artist, and *Nobody*, which no song shows."""
    connection.execute(
        text(
            "INSERT INTO account (id, username, display_name, password_hash, role, created_at)"
            " VALUES (1, 'alice', 'Alice', 'x', 'admin', '2026-11-18 00:00:00.000000')"
        )
    )
    connection.execute(text("INSERT INTO library_artist (id, name) VALUES ('a1', 'Jay')"))
    connection.execute(text("INSERT INTO artist_name (key, artist_id) VALUES ('jay', 'a1')"))
    for key, name in (("jay", "Jay"), ("nobody", "Nobody")):
        connection.execute(
            text("INSERT INTO favorite_artist (account_id, key, name) VALUES (1, :key, :name)"),
            {"key": key, "name": name},
        )


def test_migrating_keeps_each_favorite_artist_by_the_id_its_name_names(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0050")
    with engine.begin() as connection:
        _favorites_of_alice_before_ids(connection)

    migrate(engine)

    with engine.connect() as connection:
        favorites = connection.execute(text("SELECT account_id, artist_id FROM favorite_artist"))
        assert [tuple(each) for each in favorites] == [(1, "a1")]
    engine.dispose()


def test_undoing_favorites_by_id_keeps_each_by_every_name_of_its_artist(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0050")
    with engine.begin() as connection:
        _favorites_of_alice_before_ids(connection)
        connection.execute(text("INSERT INTO artist_name (key, artist_id) VALUES ('周杰伦', 'a1')"))
    migrate(engine)

    _migrate_to(engine, "0050", down=True)

    with engine.connect() as connection:
        favorites = connection.execute(
            text("SELECT account_id, key, name FROM favorite_artist ORDER BY key")
        )
        assert [tuple(each) for each in favorites] == [(1, "jay", "Jay"), (1, "周杰伦", "Jay")]
    engine.dispose()


def _sha(text_: str) -> str:
    return hashlib.sha256(text_.encode()).hexdigest()


def _album_searches_keyed_case_folded(connection: Connection) -> None:
    """One album, ヨアソビ's アルバム, searched twice under two spellings, and a link asked."""
    for album, artist, found_at in (
        ("アルバム", "ヨアソビ", "2026-11-01 00:00:00.000000"),
        ("あるばむ", "よあそび", "2026-11-02 00:00:00.000000"),
    ):
        connection.execute(
            text(
                "INSERT INTO album_cover_search (key, album, artist, covers, found_at)"
                " VALUES (:key, :album, :artist, :covers, :found_at)"
            ),
            {
                "key": _sha(f"{artist}\n{album}"),
                "album": album,
                "artist": artist,
                "covers": json.dumps([{"found": found_at}]),
                "found_at": found_at,
            },
        )
    connection.execute(
        text(
            "INSERT INTO image_links (subject, key, name, artist, links, model, host, asked_at)"
            " VALUES ('album', :key, 'アルバム', 'ヨアソビ', '[]', 'm', 'h',"
            " '2026-11-01 00:00:00.000000')"
        ),
        {"key": _sha("ヨアソビ\nアルバム")},
    )


def test_migrating_keys_each_album_as_the_page_groups_it_keeping_its_latest_search(
    tmp_path: Path,
) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0058")
    with engine.begin() as connection:
        _album_searches_keyed_case_folded(connection)

    migrate(engine)

    with engine.connect() as connection:
        searches = connection.execute(
            text("SELECT key, finder, covers FROM album_cover_search")
        ).all()
        links = connection.scalars(text("SELECT key FROM image_links")).all()
    engine.dispose()
    expected = _sha("よあそび\nあるばむ")
    assert [tuple(each) for each in searches] == [
        (expected, "musicbrainz", json.dumps([{"found": "2026-11-02 00:00:00.000000"}]))
    ]
    assert links == [expected]


def test_undoing_album_keys_keys_each_search_case_folded_again(tmp_path: Path) -> None:
    engine = make_engine(database_url(tmp_path))
    _migrate_to(engine, "0058")
    with engine.begin() as connection:
        _album_searches_keyed_case_folded(connection)
    migrate(engine)

    _migrate_to(engine, "0058", down=True)

    with engine.connect() as connection:
        searches = connection.scalars(text("SELECT key FROM album_cover_search")).all()
        links = connection.scalars(text("SELECT key FROM image_links")).all()
    engine.dispose()
    assert searches == [_sha("よあそび\nあるばむ")]
    assert links == [_sha("ヨアソビ\nアルバム")]
