"""The songs API: splitting an album file into songs, editing them by id, and unsplitting."""

import pytest
from fastapi.testclient import TestClient

from medleyplay.application.catalog import CatalogService
from medleyplay.domain.catalog import TrackId
from tests.support.api import set_up_as_alice
from tests.support.factories import SourceKeyFactory, TrackDetailsFactory

TWO_SONGS = [
    {"id": None, "start_ms": 0, "title": "アイネクライネ", "artist": ""},
    {"id": None, "start_ms": 252_000, "title": "ゴーゴー幽霊船", "artist": "米津玄師"},
]
"""A first split of *Bremen* into two new songs."""


def _album(catalog: CatalogService) -> TrackId:
    """Add *Bremen*, a whole album uploaded as one hour-long video."""
    return catalog.add_track(
        SourceKeyFactory.bilibili("BV1dm4y1s7ak"), TrackDetailsFactory.album_file()
    )


def test_splitting_a_file_answers_its_songs(client: TestClient, catalog: CatalogService) -> None:
    set_up_as_alice(client)
    album = _album(catalog)

    response = client.put(f"/api/tracks/{album}/songs", json={"rows": TWO_SONGS})

    assert response.status_code == 200
    body = response.json()
    assert [(song["start_ms"], song["end_ms"], song["title"]) for song in body["songs"]] == [
        (0, 252_000, "アイネクライネ"),
        (252_000, 3_600_000, "ゴーゴー幽霊船"),
    ]
    assert (body["length_ms"], body["needs_check"], body["found"], body["suggested"]) == (
        3_600_000,
        False,
        [],
        [],
    )


def test_track_lists_say_which_file_is_split_and_which_file_a_song_is_of(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)
    first = client.put(f"/api/tracks/{album}/songs", json={"rows": TWO_SONGS}).json()["songs"][0]

    tracks = {track["id"]: track for track in client.get("/api/tracks").json()}

    assert (tracks[album]["split"], tracks[album]["segment_of"], tracks[album]["kind"]) == (
        True,
        None,
        "album",
    )
    song = tracks[first["track_id"]]
    assert (song["split"], song["segment_of"], song["title"], song["kind"]) == (
        False,
        album,
        "アイネクライネ",
        "song",
    )
    second = next(
        track for track in tracks.values() if track["segment_of"] == album and track != song
    )
    assert (song["segment_start_ms"], second["segment_start_ms"]) == (0, 252_000)
    assert client.get(f"/api/tracks/{second['id']}").json()["segment_start_ms"] == 252_000


def test_songs_save_rejects_an_unknown_pick_without_changing_the_list(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)
    route = f"/api/tracks/{album}/songs"

    refused = client.put(route, json={"rows": TWO_SONGS, "lyric_picks": [42]})

    assert refused.status_code == 409
    assert "lyric pick" in refused.json()["detail"]
    assert client.get(route).json()["songs"] == []


def test_a_song_named_by_its_id_keeps_its_track(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)
    first, second = client.put(f"/api/tracks/{album}/songs", json={"rows": TWO_SONGS}).json()[
        "songs"
    ]
    rows = [
        {"id": first["id"], "start_ms": 0, "title": "Little Night", "artist": ""},
        {"id": second["id"], "start_ms": 252_000, "title": "ゴーゴー幽霊船", "artist": ""},
    ]

    songs = client.put(f"/api/tracks/{album}/songs", json={"rows": rows}).json()["songs"]

    assert [song["track_id"] for song in songs] == [first["track_id"], second["track_id"]]
    assert client.get(f"/api/tracks/{first['track_id']}").json()["title"] == "Little Night"


def test_unsplitting_a_file_says_how_many_songs_it_removed(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)
    client.put(f"/api/tracks/{album}/songs", json={"rows": TWO_SONGS})

    response = client.delete(f"/api/tracks/{album}/songs")

    assert response.json() == {"removed": 2}
    assert client.get(f"/api/tracks/{album}/songs").json()["songs"] == []


def test_rows_that_are_not_a_song_list_are_refused(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)
    rows = [{**TWO_SONGS[0], "start_ms": 5_000}, {**TWO_SONGS[1], "start_ms": 1_000}]

    response = client.put(f"/api/tracks/{album}/songs", json={"rows": rows})

    assert response.status_code == 422


def test_unsplitting_refuses_to_remove_a_song_not_in_the_confirmation(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)
    path = f"/api/tracks/{album}/songs"
    seen = client.put(path, json={"rows": TWO_SONGS}).json()["songs"]
    known = [song["id"] for song in seen]
    rows = [
        {"id": song["id"], "start_ms": song["start_ms"], "title": song["title"]} for song in seen
    ]
    client.put(path, json={"rows": [*rows, {"start_ms": 600_000, "title": "Encore"}]})

    response = client.request("DELETE", path, json={"known": known})

    assert response.status_code == 409
    assert [song["title"] for song in client.get(path).json()["songs"]] == [
        *(song["title"] for song in seen),
        "Encore",
    ]


def test_a_start_before_the_file_begins_is_refused(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)
    rows = [{**TWO_SONGS[0], "start_ms": -1}, TWO_SONGS[1]]

    assert client.put(f"/api/tracks/{album}/songs", json={"rows": rows}).status_code == 422


def test_the_songs_of_a_missing_track_are_not_found(client: TestClient) -> None:
    set_up_as_alice(client)

    assert client.get("/api/tracks/999/songs").status_code == 404


def test_songs_need_a_signed_in_account(client: TestClient, catalog: CatalogService) -> None:
    album = _album(catalog)

    assert client.get(f"/api/tracks/{album}/songs").status_code == 401


@pytest.mark.parametrize(
    "row",
    [
        {"id": "1", "start_ms": 0, "title": "A"},
        {"id": True, "start_ms": 0, "title": "A"},
        {"id": None, "start_ms": 0, "title": "A", "end_ms": 5_000},
    ],
    ids=["id as text", "id as true", "an unknown field"],
)
def test_a_row_of_the_wrong_shape_is_refused(
    client: TestClient, catalog: CatalogService, row: dict[str, object]
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)

    response = client.put(f"/api/tracks/{album}/songs", json={"rows": [row, TWO_SONGS[1]]})

    assert response.status_code == 422


def test_the_songs_of_a_song_conflict(client: TestClient, catalog: CatalogService) -> None:
    set_up_as_alice(client)
    album = _album(catalog)
    song = client.put(f"/api/tracks/{album}/songs", json={"rows": TWO_SONGS}).json()["songs"][0]

    assert client.get(f"/api/tracks/{song['track_id']}/songs").status_code == 409


def test_a_pasted_list_answers_its_songs(client: TestClient, catalog: CatalogService) -> None:
    set_up_as_alice(client)
    album = _album(catalog)

    response = client.post(
        f"/api/tracks/{album}/songs/read",
        json={"text": "00:00 Intro\n03:12 Night Drive - Blue Room"},
    )

    assert response.json() == {
        "songs": [
            {"start_ms": 0, "title": "Intro", "artist": ""},
            {"start_ms": 192_000, "title": "Night Drive", "artist": "Blue Room"},
        ]
    }


def test_a_pasted_text_of_no_song_list_answers_why(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)

    response = client.post(f"/api/tracks/{album}/songs/read", json={"text": "Intro\n03:12 B"})

    assert response.status_code == 422
    assert "Line 1" in response.text


def test_checking_a_list_as_typed_answers_its_songs_and_each_line_s_problems(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)

    response = client.post(
        f"/api/tracks/{album}/songs/check",
        json={"text": "00:00 Intro\nNight Drive\n2:00:00 Encore"},
    )

    assert response.status_code == 200
    checked = response.json()
    assert checked["songs"] == [
        {"start_ms": 0, "title": "Intro", "artist": ""},
        {"start_ms": 7_200_000, "title": "Encore", "artist": ""},
    ]
    assert checked["problems"] == [
        {
            "line": 2,
            "message": "This line has no time, such as 3:12.",
            "range": {"start": 0, "end": 11},
        },
        {
            "line": 3,
            "message": "This starts after the file ends, at 1:00:00.",
            "range": {"start": 0, "end": 7},
        },
    ]
    assert len(checked["fields"]) == 4


def test_song_list_check_maps_roles_and_errors_to_editor_lines_and_utf16_columns(
    client: TestClient,
    catalog: CatalogService,
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)
    text = "0:00 Intro\r\n\r\nartist: Blue 🎵 | 3:12 | Night\u2028Encore\n6:41 Finale"

    response = client.post(f"/api/tracks/{album}/songs/check", json={"text": text})

    assert response.status_code == 200
    checked = response.json()
    assert [field for field in checked["fields"] if field["line"] == 3] == [
        {"line": 3, "role": "artist", "explicit": True, "range": {"start": 8, "end": 15}},
        {"line": 3, "role": "time", "explicit": False, "range": {"start": 18, "end": 22}},
        {"line": 3, "role": "title", "explicit": False, "range": {"start": 25, "end": 30}},
    ]
    assert checked["problems"] == [
        {
            "line": 3,
            "message": "This line has no time, such as 3:12.",
            "range": {"start": 31, "end": 37},
        }
    ]


def test_checking_a_list_for_a_song_of_another_file_is_refused(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)
    song = client.put(f"/api/tracks/{album}/songs", json={"rows": TWO_SONGS}).json()["songs"][0]

    response = client.post(
        f"/api/tracks/{song['track_id']}/songs/check", json={"text": "00:00 A\n03:12 B"}
    )

    assert response.status_code == 409


def test_a_save_naming_the_songs_it_saw_is_refused_once_they_changed(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)
    seen = client.put(f"/api/tracks/{album}/songs", json={"rows": TWO_SONGS}).json()["songs"]
    rows = [
        {"id": song["id"], "start_ms": song["start_ms"], "title": song["title"]} for song in seen
    ]
    client.put(
        f"/api/tracks/{album}/songs",
        json={"rows": [*rows, {"start_ms": 600_000, "title": "Encore"}]},
    )

    response = client.put(
        f"/api/tracks/{album}/songs",
        json={
            "rows": [*rows[:1], {"start_ms": 300_000, "title": "B"}],
            "known": [s["id"] for s in seen],
        },
    )

    assert response.status_code == 409


def test_a_pasted_list_with_an_unknown_field_is_refused(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)

    response = client.post(
        f"/api/tracks/{_album(catalog)}/songs/read", json={"text": "00:00 A\n03:12 B", "z": 1}
    )

    assert response.status_code == 422


def test_a_files_gaps_are_not_known_until_looked_for(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)

    known = client.get(f"/api/tracks/{album}/silences").json()

    assert known == {"state": "not_found", "silences": []}


def test_finding_a_files_gaps_needs_the_ffmpeg_plugin(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    album = _album(catalog)

    found = client.post(f"/api/tracks/{album}/silences/find")

    assert found.status_code == 409
    assert "ffmpeg plugin" in found.json()["detail"]
