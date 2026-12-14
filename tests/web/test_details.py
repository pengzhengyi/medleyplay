"""The details API: what each origin says about a Track, and the household's own values."""

from dataclasses import replace
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.catalog import CatalogService
from medleyplay.application.details import DetailsService
from medleyplay.application.segments import SongsService
from medleyplay.domain.catalog import TrackId
from medleyplay.domain.details import Field
from medleyplay.domain.segments import SongRow
from medleyplay.domain.video_text import Song
from medleyplay.persistence.schema import AiAnswerRow
from tests.support.api import add_bob, set_up_as_alice, sign_in
from tests.support.factories import SourceKeyFactory, TrackDetailsFactory


def _one_track(catalog: CatalogService, part: int = 1) -> TrackId:
    """Add one Bilibili Track, "Intro" by The Band on "Blue", whose details are its video's."""
    return catalog.add_track(SourceKeyFactory.bilibili(part=part), TrackDetailsFactory.song())


def test_a_tracks_details_say_where_each_value_came_from(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    body = client.get(f"/api/tracks/{track_id}/details").json()

    assert body["shown"]["title"] == {"value": "Intro", "origin": "video"}
    assert body["origins"] == {"video": {"title": "Intro", "artist": "The Band", "album": "Blue"}}


def test_the_households_values_are_put_and_show_on_the_track(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    put = client.put(
        f"/api/tracks/{track_id}/details",
        json={"values": {"title": "Night Drive", "year": 2016, "genre": ""}},
    )

    assert put.status_code == 200
    assert put.json()["shown"]["title"] == {"value": "Night Drive", "origin": "household"}
    assert put.json()["found"]["title"] == {"value": "Intro", "origin": "video"}
    track = client.get(f"/api/tracks/{track_id}").json()
    assert (track["title"], track["year"], track["genre"]) == ("Night Drive", 2016, "")


def test_any_signed_in_account_may_edit_a_tracks_details(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    add_bob(client)
    track_id = _one_track(catalog)
    sign_in(client, "bob")

    put = client.put(f"/api/tracks/{track_id}/details", json={"values": {"artist": "Blue Room"}})

    assert put.status_code == 200


def test_values_are_set_on_many_tracks_at_once(client: TestClient, catalog: CatalogService) -> None:
    set_up_as_alice(client)
    tracks = [_one_track(catalog, part) for part in (1, 2)]

    response = client.post(
        "/api/tracks/details", json={"track_ids": tracks, "values": {"album": "Re:Start"}}
    )

    assert response.json() == {"changed": 2}
    assert {t["album"] for t in client.get("/api/tracks").json()} == {"Re:Start"}


def _compilation(catalog: CatalogService) -> list[TrackId]:
    return [
        catalog.add_track(
            SourceKeyFactory.bilibili(part=part),
            replace(
                TrackDetailsFactory.song(title),
                artist=artist,
                album="春風",
                album_artist="Various Artists",
                track_number=part,
                disc_number=1,
                year=2001,
            ),
        )
        for part, (title, artist) in enumerate((("Intro", "A"), ("Outro", "B")), start=1)
    ]


def test_an_album_name_correction_keeps_a_compilation_together(
    client: TestClient, catalog: CatalogService, details: DetailsService
) -> None:
    set_up_as_alice(client)
    members = _compilation(catalog)
    details.set_on_many([members[0]], {"disc_number": 2})

    response = client.post(
        "/api/tracks/details",
        json={
            "track_ids": members,
            "values": {"album": "春风", "year": 2020},
            "album_correction": {
                "name": "春風",
                "artist": "Various Artists",
                "members": members,
                "field": "album",
            },
        },
    )

    assert response.status_code == 200
    tracks = [client.get(f"/api/tracks/{track}").json() for track in members]
    assert [(track["album"], track["artist"], track["album_artist"]) for track in tracks] == [
        ("春风", "A", "Various Artists"),
        ("春风", "B", "Various Artists"),
    ]
    assert [(track["track_number"], track["disc_number"], track["year"]) for track in tracks] == [
        (1, 2, 2020),
        (2, 1, 2020),
    ]


@pytest.mark.parametrize(
    "other_album", ["春風", "春风"], ids=["stale membership", "name collision"]
)
def test_an_album_name_correction_refuses_a_stale_or_taken_name_without_writing(
    client: TestClient, catalog: CatalogService, other_album: str
) -> None:
    set_up_as_alice(client)
    members = _compilation(catalog)
    other = catalog.add_track(
        SourceKeyFactory.bilibili(part=3),
        replace(TrackDetailsFactory.song(), album=other_album, album_artist="Various Artists"),
    )

    response = client.post(
        "/api/tracks/details",
        json={
            "track_ids": members,
            "values": {"album": "春风"},
            "album_correction": {
                "name": "春風",
                "artist": "Various Artists",
                "members": members,
                "field": "album",
            },
        },
    )

    assert response.status_code == 409
    assert [client.get(f"/api/tracks/{track}").json()["album"] for track in [*members, other]] == [
        "春風",
        "春風",
        other_album,
    ]


@pytest.mark.parametrize("field", ["album", "title"])
def test_correcting_a_split_file_leaves_its_song_positions_inherited(
    client: TestClient, catalog: CatalogService, songs: SongsService, field: str
) -> None:
    set_up_as_alice(client)
    album = catalog.add_track(
        SourceKeyFactory.bilibili(),
        replace(
            TrackDetailsFactory.album_file(),
            title="春風",
            album="春風" if field == "album" else "",
            album_artist="Trio",
        ),
    )
    listing = songs.save(
        album, (SongRow(None, Song(0, "Intro")), SongRow(None, Song(1000, "Outro")))
    )
    members = [song.track_id for song in listing.songs]

    response = client.post(
        "/api/tracks/details",
        json={
            "track_ids": [album],
            "values": {field: "春风"},
            "album_correction": {
                "name": "春風",
                "artist": "Trio",
                "members": members,
                "field": field,
                "file": True,
            },
        },
    )

    assert response.status_code == 200
    for number, track in enumerate(members, start=1):
        detail = client.get(f"/api/tracks/{track}/details").json()
        assert detail["shown"]["album"] == {"value": "春风", "origin": "album_file"}
        assert detail["shown"]["track_number"] == {"value": number, "origin": "album_file"}
        assert detail["shown"]["year"] == {"value": 2015, "origin": "album_file"}


def test_correcting_a_file_does_not_rename_a_song_on_a_different_album(
    client: TestClient, catalog: CatalogService, details: DetailsService, songs: SongsService
) -> None:
    set_up_as_alice(client)
    file = catalog.add_track(
        SourceKeyFactory.bilibili(),
        replace(
            TrackDetailsFactory.album_file(),
            title="春風",
            album="春風",
            album_artist="Trio",
        ),
    )
    kept, other = songs.save(
        file, (SongRow(None, Song(0, "Intro")), SongRow(None, Song(1000, "Outro")))
    ).songs
    details.set_on_many([other.track_id], {"album": "Encore", "album_artist": "Trio"})

    response = client.post(
        "/api/tracks/details",
        json={
            "track_ids": [file],
            "values": {"album": "春风"},
            "album_correction": {
                "name": "春風",
                "artist": "Trio",
                "members": [kept.track_id],
                "field": "album",
                "file": True,
            },
        },
    )

    assert response.status_code == 200
    assert details.details(kept.track_id).shown[Field.ALBUM].value == "春风"
    assert details.details(other.track_id).shown[Field.ALBUM].value == "Encore"


def test_correcting_an_unnamed_album_files_title_keeps_the_album_tag_blank(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    file = catalog.add_track(
        SourceKeyFactory.bilibili(),
        replace(TrackDetailsFactory.album_file(), title="春風", album=""),
    )

    response = client.post(
        "/api/tracks/details",
        json={
            "track_ids": [file],
            "values": {"title": "春风"},
            "album_correction": {
                "name": "春風",
                "artist": "ハチ",
                "members": [file],
                "field": "title",
                "file": True,
            },
        },
    )

    assert response.status_code == 200
    track = client.get(f"/api/tracks/{file}").json()
    assert (track["title"], track["album"], track["year"]) == ("春风", "", 2015)


def test_an_album_name_correction_does_not_freeze_mixed_albums_split_songs(
    client: TestClient, catalog: CatalogService, details: DetailsService, songs: SongsService
) -> None:
    set_up_as_alice(client)
    file = catalog.add_track(
        SourceKeyFactory.bilibili(),
        replace(TrackDetailsFactory.album_file(), album="春風", album_artist="Trio"),
    )
    listing = songs.save(
        file, (SongRow(None, Song(0, "Intro")), SongRow(None, Song(1000, "Outro")))
    )
    standalone = catalog.add_track(
        SourceKeyFactory.bilibili(part=2),
        replace(TrackDetailsFactory.song(), album="春風", album_artist="Trio"),
    )
    members = [*(song.track_id for song in listing.songs), standalone]

    response = client.post(
        "/api/tracks/details",
        json={
            "track_ids": members,
            "values": {"album": "春风"},
            "album_correction": {
                "name": "春風",
                "artist": "Trio",
                "members": members,
                "field": "album",
            },
        },
    )

    assert response.status_code == 409
    assert {details.details(track).shown[Field.ALBUM].value for track in members} == {"春風"}


def test_a_detail_unknown_to_tracks_is_refused(client: TestClient, catalog: CatalogService) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    response = client.put(f"/api/tracks/{track_id}/details", json={"values": {"lyrics": "la"}})

    assert response.status_code == 422


@pytest.mark.parametrize("value", [True, 3.0])
def test_a_number_detail_given_as_anything_but_a_whole_number_is_refused(
    client: TestClient, catalog: CatalogService, value: object
) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    response = client.put(
        f"/api/tracks/{track_id}/details", json={"values": {"track_number": value}}
    )

    assert response.status_code == 422


def test_the_details_of_a_missing_track_are_not_found(client: TestClient) -> None:
    set_up_as_alice(client)

    assert client.get("/api/tracks/999/details").status_code == 404


def test_details_need_a_signed_in_account(client: TestClient, catalog: CatalogService) -> None:
    track_id = _one_track(catalog)

    assert client.get(f"/api/tracks/{track_id}/details").status_code == 401


def test_a_pasted_videos_text_answers_the_details_and_the_songs_found(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    response = client.post(
        f"/api/tracks/{track_id}/video-text",
        json={
            "title": "ハチ 全专《Bremen》",
            "description": "00:00 アイネクライネ\n04:12 ゴーゴー幽霊船 - ハチ\n",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["details"]["shown"]["album"] == {"value": "Bremen", "origin": "video"}
    assert body["details"]["video_text"] == {
        "title": "ハチ 全专《Bremen》",
        "description": "00:00 アイネクライネ\n04:12 ゴーゴー幽霊船 - ハチ\n",
    }
    assert body["songs"] == [
        {"start_ms": 0, "title": "アイネクライネ", "artist": ""},
        {"start_ms": 252_000, "title": "ゴーゴー幽霊船", "artist": "ハチ"},
    ]


def test_a_track_shows_no_video_text_until_one_is_read(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    assert client.get(f"/api/tracks/{track_id}/details").json()["video_text"] is None


def test_a_description_longer_than_a_site_allows_is_refused(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    response = client.post(
        f"/api/tracks/{track_id}/video-text", json={"title": "Melt", "description": "x" * 20_001}
    )

    assert response.status_code == 422


@pytest.mark.parametrize(
    "body",
    [{"title": "", "description": ""}, {"title": "  ", "description": "\n\t"}, {"title": 3}, {}],
    ids=["empty", "blank", "not text", "no title"],
)
def test_a_paste_with_no_text_is_refused(
    client: TestClient, catalog: CatalogService, body: dict[str, object]
) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    response = client.post(f"/api/tracks/{track_id}/video-text", json=body)

    assert response.status_code == 422
    assert client.get(f"/api/tracks/{track_id}").json()["title"] == "Intro"


def test_a_paste_for_a_missing_track_is_not_found(client: TestClient) -> None:
    set_up_as_alice(client)

    response = client.post("/api/tracks/999/video-text", json={"title": "Melt"})

    assert response.status_code == 404


def test_a_tracks_details_say_its_kind_and_why(client: TestClient, catalog: CatalogService) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    body = client.get(f"/api/tracks/{track_id}/details").json()

    assert body["kind"] == {"value": "song", "reason": "length"}


def test_a_track_says_its_kind_was_guessed_from_its_length(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    track_id = catalog.add_track(SourceKeyFactory.bilibili(), TrackDetailsFactory.album_file())

    body = client.get(f"/api/tracks/{track_id}").json()

    assert (body["kind"], body["kind_reason"]) == ("album", "length")


def test_a_long_file_is_a_song_once_the_household_guesses_no_albums(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    track_id = catalog.add_track(SourceKeyFactory.bilibili(), TrackDetailsFactory.album_file())
    client.put("/api/settings", json={"storage_limit": None, "album_minutes": None, "revision": 0})

    listed = client.get("/api/tracks").json()[0]
    details = client.get(f"/api/tracks/{track_id}/details").json()

    assert (listed["kind"], listed["kind_reason"]) == ("song", "default")
    assert details["kind"] == {"value": "song", "reason": "default"}


def test_a_file_is_guessed_an_album_from_the_length_the_household_set(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    track_id = catalog.add_track(
        SourceKeyFactory.bilibili(), TrackDetailsFactory.album_file(duration_ms=12 * 60_000)
    )
    client.put("/api/settings", json={"storage_limit": None, "album_minutes": 10, "revision": 0})

    body = client.get(f"/api/tracks/{track_id}").json()

    assert (body["kind"], body["kind_reason"]) == ("album", "length")


def test_the_household_calls_a_track_an_album(client: TestClient, catalog: CatalogService) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    put = client.put(f"/api/tracks/{track_id}/details", json={"values": {"kind": "album"}})

    assert put.json()["kind"] == {"value": "album", "reason": "named"}
    assert put.json()["shown"]["kind"] == {"value": "album", "origin": "household"}
    assert client.get(f"/api/tracks/{track_id}").json()["kind"] == "album"


def test_a_kind_that_is_neither_a_song_nor_an_album_is_refused(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    put = client.put(f"/api/tracks/{track_id}/details", json={"values": {"kind": "single"}})

    assert put.status_code == 422


def test_a_tracks_details_name_the_ai_model_that_last_answered(
    client: TestClient, catalog: CatalogService, units: sessionmaker[Session]
) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)
    with units.begin() as db:
        # As an answer of deepseek-chat, asked at DeepSeek's API, leaves the Track.
        db.add(
            AiAnswerRow(
                track_id=track_id,
                model="deepseek-chat",
                host="api.deepseek.com",
                answered_at=datetime(2026, 1, 1, tzinfo=UTC),
            )
        )

    details = client.get(f"/api/tracks/{track_id}/details").json()

    assert details["ai_answered_by"] == {
        "model": "deepseek-chat",
        "host": "api.deepseek.com",
        "at": "2026-01-01T00:00:00Z",
    }


def test_a_track_never_asked_of_the_ai_names_no_model(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    details = client.get(f"/api/tracks/{track_id}/details").json()

    assert details["ai_answered_by"] is None


def test_a_songs_artists_are_chosen_one_by_one_and_listed_with_their_roles(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    chosen = client.post(
        "/api/tracks/details",
        json={
            "track_ids": [track_id],
            "values": {"title": "ケビョウニンゲン"},
            "artists": [
                {"written": "スズム", "role": "main"},
                {"written": "GUMI", "role": "featured"},
            ],
        },
    )
    body = client.get(f"/api/tracks/{track_id}/details").json()

    assert chosen.json() == {"changed": 1}
    assert body["shown"]["artist"] == {"value": "スズム feat. GUMI", "origin": "household"}
    assert body["artists_chosen"] is True
    assert [(each["written"], each["role"], each["linked"]) for each in body["artists"]] == [
        ("スズム", "main", None),
        ("GUMI", "featured", None),
    ]


def test_a_tracks_artists_are_listed_as_it_shows_them(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    body = client.get(f"/api/tracks/{track_id}/details").json()

    assert body["artists_chosen"] is False
    assert [(each["written"], each["role"]) for each in body["artists"]] == [("The Band", "main")]


@pytest.mark.parametrize(
    "body",
    [
        {"values": {}, "artists": [{"written": "GUMI", "role": "lead"}]},
        {"values": {"artist": "GUMI"}, "artists": [{"written": "GUMI", "role": "main"}]},
    ],
    ids=["an unknown role", "with the artist as written"],
)
def test_artists_chosen_that_no_song_could_credit_are_refused(
    client: TestClient, catalog: CatalogService, body: dict[str, object]
) -> None:
    set_up_as_alice(client)
    track_id = _one_track(catalog)

    response = client.post("/api/tracks/details", json={"track_ids": [track_id], **body})

    assert response.status_code == 422
