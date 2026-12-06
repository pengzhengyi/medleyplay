"""The artist names API: the Library's artist names, and the links the household chose."""

from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.artists import KnownArtist
from medleyplay.application.catalog import CatalogService
from medleyplay.domain.artists import Alias, Artist
from medleyplay.domain.catalog import SourceKey, TrackDetails, TrackId
from medleyplay.domain.covers import MAX_COVER_BYTES, cover_id
from medleyplay.persistence.schema import ArtistRow, ArtistSuggestionRow
from medleyplay.web.artists import ArtistOut
from tests.support.api import set_up_as_alice
from tests.support.images import gif_image, png_image


def _song_by(catalog: CatalogService, artist: str, title: str = "Song") -> TrackId:
    """Add a Library file whose tags name `artist`."""
    return catalog.add_track(
        SourceKey("library", f"1/Music/{title}.m4a"), TrackDetails(title, artist)
    )


def test_the_artist_names_in_the_library_are_listed(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    song = _song_by(catalog, "披头士")
    [artist_id] = client.get(f"/api/tracks/{song}").json()["artist_ids"]

    body = client.get("/api/artist-names").json()

    assert body == {
        "names": [
            {
                "name": "披头士",
                "key": "披头士",
                "tracks": 1,
                "look_up": "yes",
                "linked": False,
                "artist_id": None,
                "looked_at": None,
                "candidates": [],
                "suggested": None,
                "finding": False,
                "recommendation": None,
                "artist_ids": [artist_id],
                "shown_as": None,
            }
        ],
        "artists": [],
        "profiles": {},
        "recommending": False,
    }


def test_a_profile_rename_refreshes_the_display_name_without_renaming_the_credit(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    song = _song_by(catalog, "Starlight Ensembles")
    [artist_id] = client.get(f"/api/tracks/{song}").json()["artist_ids"]
    before = client.get("/api/artist-names")

    saved = client.put(f"/api/artists/{artist_id}/details", json={"shown_as": "Starlight Ensemble"})
    renamed = client.get("/api/artist-names", headers={"If-None-Match": before.headers["etag"]})

    assert saved.status_code == 204
    assert renamed.status_code == 200
    [named] = renamed.json()["names"]
    assert (named["name"], named["key"], named["shown_as"]) == (
        "Starlight Ensembles",
        "starlight ensembles",
        "Starlight Ensemble",
    )
    assert client.get(f"/api/tracks/{song}").json()["artist"] == "Starlight Ensembles"
    assert (
        client.put(f"/api/artists/{artist_id}/details", json={"shown_as": None}).status_code == 204
    )
    reset = client.get("/api/artist-names", headers={"If-None-Match": renamed.headers["etag"]})
    assert reset.status_code == 200
    assert reset.json()["names"][0]["shown_as"] is None


def test_confirming_a_credit_rename_rewrites_both_roles_without_changing_the_artist(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    song = _song_by(catalog, "Starlight Ensembles")
    album_song = catalog.add_track(
        SourceKey("library", "1/Music/Stranger.m4a"),
        TrackDetails(
            "Stranger", "The Lanterns", album="Harbor", album_artist="Starlight Ensembles"
        ),
    )
    [artist_id] = client.get(f"/api/tracks/{song}").json()["artist_ids"]
    path = f"/api/artists/{artist_id}"
    client.post(
        "/api/tracks/details",
        json={
            "track_ids": [song],
            "values": {
                "album_artist": "Starlight Ensembles",
            },
        },
    )
    client.put(f"{path}/details", json={"about": "A band from the coast."})
    names_before = client.get("/api/artist-names")
    change = {"previous": "Starlight Ensembles", "replacement": "Starlight Ensemble"}

    names = client.get(f"{path}/credits")
    preview = client.post(f"{path}/credits/preview", json=change)

    assert names.json() == ["Starlight Ensembles"]
    assert preview.status_code == 200
    plan = preview.json()
    assert (plan["songs"], plan["as_artist"], plan["as_album_artist"]) == (2, 1, 2)
    assert client.get(f"/api/tracks/{song}").json()["artist"] == change["previous"]

    applied = client.post(f"{path}/credits/rename", json={**change, "revision": plan["revision"]})

    assert applied.status_code == 204
    rebound = client.post(
        "/api/tracks/details",
        json={"track_ids": [song], "values": {"album_artist": "The Lanterns"}},
    )
    assert rebound.status_code == 200
    assert client.get(f"/api/tracks/{song}").json()["artist_ids"] == [artist_id]
    restored = client.post(
        "/api/tracks/details",
        json={"track_ids": [song], "values": {"album_artist": change["replacement"]}},
    )
    assert restored.status_code == 200
    changed = client.get(f"/api/tracks/{song}").json()
    assert (changed["artist"], changed["album_artist"], changed["artist_ids"]) == (
        change["replacement"],
        change["replacement"],
        [artist_id],
    )
    album_only = client.get(f"/api/tracks/{album_song}").json()
    assert (album_only["artist"], album_only["album_artist"]) == (
        "The Lanterns",
        change["replacement"],
    )
    after = client.get("/api/artist-names", headers={"If-None-Match": names_before.headers["etag"]})
    assert after.status_code == 200
    assert {row["name"] for row in after.json()["names"]} == {
        change["replacement"],
        "The Lanterns",
    }
    assert after.json()["profiles"][artist_id]["about"] == "A band from the coast."


def test_a_credit_rename_requires_a_current_preview_and_does_not_merge_artists(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    song = _song_by(catalog, "Starlight Ensembles")
    [artist_id] = client.get(f"/api/tracks/{song}").json()["artist_ids"]
    path = f"/api/artists/{artist_id}/credits"
    change = {"previous": "Starlight Ensembles", "replacement": "Starlight Ensemble"}
    preview = client.post(f"{path}/preview", json=change)
    assert preview.status_code == 200

    another = _song_by(catalog, "Starlight Ensembles", title="High Tide")
    refused = client.post(f"{path}/rename", json={**change, "revision": preview.json()["revision"]})
    correct = _song_by(catalog, "Starlight Ensemble", title="Harbor Lights")
    collision = client.post(f"{path}/preview", json=change)

    assert refused.status_code == 409
    assert collision.status_code == 409
    assert [
        client.get(f"/api/tracks/{each}").json()["artist"] for each in (song, another, correct)
    ] == [change["previous"], change["previous"], change["replacement"]]


def test_a_credit_rename_refuses_to_change_only_some_songs_with_the_same_credit(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    solo = _song_by(catalog, "The Band", title="Intro")
    duet = _song_by(catalog, "The Band", title="Outro")
    chosen = client.post(
        "/api/tracks/details",
        json={
            "track_ids": [duet],
            "values": {},
            "artists": [
                {"written": "The Band", "role": "main"},
                {"written": "The Lanterns", "role": "featured"},
            ],
        },
    )
    assert chosen.status_code == 200
    [artist] = client.get(f"/api/tracks/{solo}").json()["artist_ids"]

    refused = client.post(
        f"/api/artists/{artist}/credits/preview",
        json={"previous": "The Band", "replacement": "The Blue Band"},
    )

    assert refused.status_code == 409
    assert refused.json()["detail"] == (
        "This credit is combined with other artists. Edit the song details instead."
    )
    assert client.get(f"/api/tracks/{solo}").json()["artist"] == "The Band"
    assert client.get(f"/api/tracks/{duet}").json()["artist"] == "The Band feat. The Lanterns"


def test_a_credit_rename_does_not_edit_a_split_file_or_its_inherited_credits(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    file = catalog.add_track(
        SourceKey("library", "1/Music/Harbor.m4a"),
        TrackDetails("Harbor", "The Band", album="Harbor", duration_ms=3_600_000),
    )
    split = client.put(
        f"/api/tracks/{file}/songs",
        json={
            "rows": [
                {"id": None, "start_ms": 0, "title": "Intro", "artist": ""},
                {"id": None, "start_ms": 252_000, "title": "Outro", "artist": ""},
            ]
        },
    )
    assert split.status_code == 200
    [artist] = client.get(f"/api/tracks/{file}").json()["artist_ids"]

    refused = client.post(
        f"/api/artists/{artist}/credits/preview",
        json={"previous": "The Band", "replacement": "The Blue Band"},
    )

    assert refused.status_code == 409
    assert refused.json()["detail"] == (
        "This credit is on a split file or one of its songs. Edit its details instead."
    )
    assert client.get(f"/api/tracks/{file}/songs").json() == split.json()


@pytest.mark.parametrize(
    ("previous", "replacement"),
    [
        ("The Band feat. The Lanterns", "The Blue Band"),
        ("The Band", "Various Artists"),
        ("The Band", "The Band feat. The Lanterns"),
    ],
)
def test_a_credit_rename_requires_both_spellings_to_name_one_artist(
    client: TestClient, catalog: CatalogService, previous: str, replacement: str
) -> None:
    set_up_as_alice(client)
    song = _song_by(catalog, previous)
    [artist] = client.get(f"/api/tracks/{song}").json()["artist_ids"]

    refused = client.post(
        f"/api/artists/{artist}/credits/preview",
        json={"previous": previous, "replacement": replacement},
    )

    assert refused.status_code == 409
    assert client.get(f"/api/tracks/{song}").json()["artist"] == previous


def test_unlinked_artist_photo_is_served_without_changing_the_track_cover(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    song = _song_by(catalog, "The Lanterns", "Harbor lights")
    [artist_id] = client.get(f"/api/tracks/{song}").json()["artist_ids"]
    before = client.get("/api/artist-names")
    photo = png_image("The Lanterns")

    written = client.put(f"/api/artists/{artist_id}/photo", content=photo)
    updated = client.get("/api/artist-names", headers={"If-None-Match": before.headers["etag"]})

    assert written.status_code == 204
    assert updated.status_code == 200
    assert updated.json()["profiles"][artist_id]["photo"] == cover_id(photo)
    assert client.get(f"/api/covers/{cover_id(photo)}").content == photo
    assert client.get(f"/api/tracks/{song}").json()["cover"] is None


def test_a_name_is_linked_to_no_artist_and_then_unlinked(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    _song_by(catalog, "Blue Room")

    linked = client.put("/api/artist-names/link", json={"name": "Blue Room", "artist_id": None})
    after_link = client.get("/api/artist-names").json()["names"][0]
    unlinked = client.post("/api/artist-names/unlink", json={"name": "Blue Room"})

    assert (linked.status_code, unlinked.status_code) == (204, 204)
    assert (after_link["linked"], after_link["artist_id"]) == (True, None)
    assert client.get("/api/artist-names").json()["names"][0]["linked"] is False


def test_asking_for_the_artist_names_again_with_their_etag_answers_304(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    _song_by(catalog, "Blue Room")
    etag = client.get("/api/artist-names").headers["etag"]

    again = client.get("/api/artist-names", headers={"If-None-Match": etag})

    assert again.status_code == 304


def test_a_name_linked_since_the_etag_answers_the_artist_names_anew(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    _song_by(catalog, "Blue Room")
    etag = client.get("/api/artist-names").headers["etag"]
    client.put("/api/artist-names/link", json={"name": "Blue Room", "artist_id": None})

    again = client.get("/api/artist-names", headers={"If-None-Match": etag})

    assert again.status_code == 200
    assert again.json()["names"][0]["linked"] is True


def test_a_name_is_not_linked_to_an_artist_never_named(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    _song_by(catalog, "披头士")

    linked = client.put("/api/artist-names/link", json={"name": "披头士", "artist_id": "b10bbbfc"})

    assert linked.status_code == 404


def test_names_are_not_looked_up_while_musicbrainz_is_off(client: TestClient) -> None:
    set_up_as_alice(client)

    asked = client.post("/api/artist-names/look-up", json={"names": ["披头士"]})

    assert asked.status_code == 409


def test_no_ai_model_is_asked_while_the_ai_plugin_is_off(client: TestClient) -> None:
    set_up_as_alice(client)

    asked = client.post("/api/artist-names/recommend")

    assert asked.status_code == 409


def test_the_names_say_no_ai_model_is_being_asked(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    _song_by(catalog, "Blue Room")

    listed = client.get("/api/artist-names").json()

    assert listed["recommending"] is False
    assert listed["names"][0]["recommendation"] is None


def test_the_artist_names_are_for_signed_in_accounts(client: TestClient) -> None:
    assert client.get("/api/artist-names").status_code == 401


def test_an_artist_shows_its_names_and_its_page_and_photo_from_wikidata() -> None:
    known = KnownArtist(
        Artist("b10bbbfc", "The Beatles", "Beatles, The", "Liverpool rock band", "GB"),
        (Alias("披头士", "zh"),),
        page="https://www.wikidata.org/wiki/Q1299",
        photo="9f2c" * 16,
        photo_page="https://commons.wikimedia.org/wiki/File:The_Beatles.jpg",
    )

    shown = ArtistOut.of(known).model_dump()

    assert shown == {
        "id": "b10bbbfc",
        "name": "The Beatles",
        "sort_name": "Beatles, The",
        "disambiguation": "Liverpool rock band",
        "country": "GB",
        "aliases": [{"name": "披头士", "locale": "zh", "primary": False}],
        "page": "https://www.wikidata.org/wiki/Q1299",
        "photo": "9f2c" * 16,
        "photo_page": "https://commons.wikimedia.org/wiki/File:The_Beatles.jpg",
        "shown_as": None,
        "about": None,
        "own_photo": False,
    }


def _beatles_known(units: sessionmaker[Session]) -> None:
    """Keep The Beatles as an artist MusicBrainz named, as looking a name up would."""
    with units.begin() as db:
        db.add(
            ArtistRow(
                id="b10bbbfc",
                name="The Beatles",
                sort_name="Beatles, The",
                disambiguation="",
                country="GB",
                found_at=datetime(2026, 11, 1, tzinfo=UTC),
            )
        )


def test_the_household_shows_an_artist_by_a_name_of_its_choosing_with_a_note(
    client: TestClient, units: sessionmaker[Session]
) -> None:
    set_up_as_alice(client)
    _beatles_known(units)

    saved = client.put(
        "/api/artists/b10bbbfc/details", json={"shown_as": "披头士", "about": "Four lads."}
    )

    assert saved.status_code == 204
    [beatles] = client.get("/api/artist-names").json()["artists"]
    assert (beatles["shown_as"], beatles["about"]) == ("披头士", "Four lads.")


def test_the_household_s_photo_of_an_artist_is_set_and_removed(
    client: TestClient, units: sessionmaker[Session]
) -> None:
    set_up_as_alice(client)
    _beatles_known(units)

    set_photo = client.put("/api/artists/b10bbbfc/photo", content=png_image("Beatles"))
    with_photo = client.get("/api/artist-names").json()["artists"][0]
    removed = client.delete("/api/artists/b10bbbfc/photo")
    without = client.get("/api/artist-names").json()["artists"][0]

    assert (set_photo.status_code, removed.status_code) == (204, 204)
    assert with_photo["own_photo"] is True
    assert client.get(f"/api/covers/{with_photo['photo']}").status_code == 200
    assert (without["own_photo"], without["photo"]) == (False, None)


def test_a_photo_that_is_no_image_is_refused(
    client: TestClient, units: sessionmaker[Session]
) -> None:
    set_up_as_alice(client)
    _beatles_known(units)

    response = client.put("/api/artists/b10bbbfc/photo", content=gif_image())

    assert response.status_code == 422


@pytest.mark.parametrize(
    ("shown_as", "about", "status"),
    [("x" * 512, "x" * 1000, 204), ("x" * 513, None, 422), (None, "x" * 1001, 422)],
    ids=["at-the-limits", "name-too-long", "note-too-long"],
)
def test_an_artist_s_details_are_kept_up_to_their_limits(
    client: TestClient,
    units: sessionmaker[Session],
    shown_as: str | None,
    about: str | None,
    status: int,
) -> None:
    set_up_as_alice(client)
    _beatles_known(units)

    response = client.put(
        "/api/artists/b10bbbfc/details", json={"shown_as": shown_as, "about": about}
    )

    assert response.status_code == status


def test_a_photo_past_10_mib_is_refused(client: TestClient, units: sessionmaker[Session]) -> None:
    set_up_as_alice(client)
    _beatles_known(units)

    response = client.put("/api/artists/b10bbbfc/photo", content=b"\0" * (MAX_COVER_BYTES + 1))

    assert response.status_code == 413
    assert response.json() == {"detail": "A photo is at most 10 MiB."}


def test_an_artist_id_past_64_characters_is_refused(client: TestClient) -> None:
    set_up_as_alice(client)

    response = client.put(f"/api/artists/{'x' * 65}/details", json={"shown_as": "Anyone"})

    assert response.status_code == 422


def test_an_artist_no_site_named_is_not_found(client: TestClient) -> None:
    set_up_as_alice(client)

    response = client.put("/api/artists/nobody/details", json={"shown_as": "Anyone"})

    assert response.status_code == 404


def test_choosing_for_an_artist_is_for_signed_in_accounts(client: TestClient) -> None:
    response = client.put("/api/artists/b10bbbfc/details", json={"shown_as": "Anyone"})

    assert response.status_code == 401


def test_nothing_is_suggested_for_an_artist_no_ai_model_was_asked_about(
    client: TestClient, units: sessionmaker[Session]
) -> None:
    set_up_as_alice(client)
    _beatles_known(units)

    response = client.get("/api/artists/b10bbbfc/suggestion")

    assert response.json() == {
        "asking": False,
        "waiting": False,
        "suggestion": None,
        "failure": None,
    }


def test_what_an_ai_model_last_suggested_for_an_artist_is_shown(
    client: TestClient, units: sessionmaker[Session]
) -> None:
    set_up_as_alice(client)
    _beatles_known(units)
    with units.begin() as db:
        db.add(
            ArtistSuggestionRow(
                artist_id="b10bbbfc",
                offered=["The Beatles"],
                shown_as="The Beatles",
                why="The songs are English",
                about="An English rock band.",
                model="deepseek-flash",
                host="api.deepseek.com",
                answered_at=datetime(2026, 11, 2, tzinfo=UTC),
            )
        )

    suggestion = client.get("/api/artists/b10bbbfc/suggestion").json()["suggestion"]

    assert suggestion == {
        "shown_as": "The Beatles",
        "why": "The songs are English",
        "about": "An English rock band.",
        "model": "deepseek-flash",
        "host": "api.deepseek.com",
        "at": "2026-11-02T00:00:00Z",
    }


def test_no_ai_model_is_asked_about_an_artist_while_the_ai_plugin_is_off(
    client: TestClient, units: sessionmaker[Session]
) -> None:
    set_up_as_alice(client)
    _beatles_known(units)

    response = client.post("/api/artists/b10bbbfc/suggestion")

    assert response.status_code == 409


def test_an_artist_no_site_named_has_no_suggestion(client: TestClient) -> None:
    set_up_as_alice(client)

    response = client.get("/api/artists/nobody/suggestion")

    assert response.status_code == 404


def test_suggestions_are_for_signed_in_accounts(client: TestClient) -> None:
    assert client.get("/api/artists/b10bbbfc/suggestion").status_code == 401
    assert client.post("/api/artists/b10bbbfc/suggestion").status_code == 401
