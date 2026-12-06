"""Telling two artists of one name apart, song by song, through the API."""

from datetime import UTC, datetime

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.catalog import CatalogService
from medleyplay.domain.catalog import SourceKey, TrackDetails, TrackId
from medleyplay.persistence.schema import ArtistNameRow, ArtistRow, LibraryArtistRow
from tests.support.api import set_up_as_alice
from tests.support.factories import SourceKeyFactory, TrackDetailsFactory


def _two_songs(catalog: CatalogService) -> tuple[TrackId, TrackId]:
    """Add two songs by The Band on *Blue*."""
    return (
        catalog.add_track(SourceKeyFactory.bilibili(part=1), TrackDetailsFactory.song("Intro")),
        catalog.add_track(SourceKeyFactory.bilibili(part=2), TrackDetailsFactory.song("Outro")),
    )


def test_a_song_is_bound_to_another_artist_called_its_artists_name(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    chosen, _ = _two_songs(catalog)
    [first] = client.get(f"/api/tracks/{chosen}/details").json()["artists"]

    put = client.put(f"/api/tracks/{chosen}/namesake", json={"name": "The Band", "artist_id": None})

    assert put.status_code == 200
    [artist] = put.json()["artists"]
    assert artist["artist_id"] != first["artist_id"]
    assert artist["namesakes"] == [
        {"artist_id": first["artist_id"], "songs": 1, "albums": ["Blue"], "linked": None}
    ]


def test_the_artist_names_list_every_artist_a_name_names(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    chosen, kept = _two_songs(catalog)
    client.put(f"/api/tracks/{chosen}/namesake", json={"name": "The Band", "artist_id": None})

    [named] = client.get("/api/artist-names").json()["names"]

    ids = {client.get(f"/api/tracks/{each}").json()["artist_ids"][0] for each in (kept, chosen)}
    assert len(named["artist_ids"]) == 2
    assert set(named["artist_ids"]) == ids
    assert named["artist_ids"][0] == client.get(f"/api/tracks/{kept}").json()["artist_ids"][0]


def test_a_shared_credit_uses_a_display_name_only_when_one_artist_still_uses_it(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    chosen, kept = _two_songs(catalog)
    [first] = client.get(f"/api/tracks/{kept}").json()["artist_ids"]
    split = client.put(
        f"/api/tracks/{chosen}/namesake", json={"name": "The Band", "artist_id": None}
    )
    assert split.status_code == 200
    another = split.json()["artists"][0]["artist_id"]
    assert (
        client.put(f"/api/artists/{first}/details", json={"shown_as": "First Band"}).status_code
        == 204
    )
    assert (
        client.put(f"/api/artists/{another}/details", json={"shown_as": "Second Band"}).status_code
        == 204
    )

    [shared] = client.get("/api/artist-names").json()["names"]
    moved = client.put(
        f"/api/tracks/{chosen}/namesake", json={"name": "The Band", "artist_id": first}
    )
    [remaining] = client.get("/api/artist-names").json()["names"]

    assert shared["shown_as"] is None
    assert moved.status_code == 200
    assert remaining["artist_ids"] == [first, another]
    assert remaining["shown_as"] == "First Band"


def test_renaming_one_artist_preserves_the_active_namesake_ahead_of_a_dormant_one(
    client: TestClient, catalog: CatalogService, units: sessionmaker[Session]
) -> None:
    set_up_as_alice(client)
    corrected, kept = _two_songs(catalog)
    [artist] = client.get(f"/api/tracks/{corrected}").json()["artist_ids"]
    split = client.put(f"/api/tracks/{kept}/namesake", json={"name": "The Band", "artist_id": None})
    namesake = split.json()["artists"][0]["artist_id"]
    dormant = "d" * 32
    with units.begin() as db:
        db.add(
            ArtistRow(
                id="dormant-band",
                name="The Band",
                sort_name="Band, The",
                disambiguation="",
                country="US",
                found_at=datetime(2026, 1, 1, tzinfo=UTC),
            )
        )
        db.flush()
        db.add(LibraryArtistRow(id=dormant, name="The Band", musicbrainz_id="dormant-band"))
        db.flush()
        db.get_one(ArtistNameRow, ("the band", namesake)).position = 2
        db.add(ArtistNameRow(key="the band", artist_id=dormant, position=1))
    path = f"/api/artists/{artist}/credits"
    change = {"previous": "The Band", "replacement": "The Blue Band"}
    preview = client.post(f"{path}/preview", json=change)
    assert preview.status_code == 200
    assert preview.json()["songs"] == 1

    applied = client.post(f"{path}/rename", json={**change, "revision": preview.json()["revision"]})

    assert applied.status_code == 204
    written = client.get("/api/artist-names").json()["names"]
    assert {name["name"]: name["artist_ids"] for name in written} == {
        "The Band": [namesake, dormant],
        "The Blue Band": [artist],
    }
    assert next(name for name in written if name["name"] == "The Band")["linked"] is False
    assert client.get(f"/api/tracks/{kept}").json()["artist"] == "The Band"


def test_renaming_an_album_artist_cannot_reassign_an_untouched_performer(
    client: TestClient, catalog: CatalogService, units: sessionmaker[Session]
) -> None:
    set_up_as_alice(client)
    old = "Starlight Ensembles"
    new = "Starlight Ensemble"
    first = catalog.add_track(
        SourceKey("library", "1/Music/Intro.m4a"),
        TrackDetails("Intro", "The Band", album="Harbor", album_artist=old),
    )
    [performer] = client.get(f"/api/tracks/{first}").json()["artist_ids"]
    artist = next(
        row["artist_ids"][0]
        for row in client.get("/api/artist-names").json()["names"]
        if row["name"] == old
    )
    with units.begin() as db:
        db.add(ArtistNameRow(key=new.lower(), artist_id=artist))
    second = catalog.add_track(
        SourceKey("library", "1/Music/Outro.m4a"),
        TrackDetails("Outro", "The Band", album="Harbor", album_artist=new),
    )
    split = client.put(
        f"/api/tracks/{second}/namesake", json={"name": "The Band", "artist_id": None}
    )
    assert split.status_code == 200
    path = f"/api/artists/{artist}/credits"
    change = {"previous": old, "replacement": new}
    preview = client.post(f"{path}/preview", json=change)
    assert preview.status_code == 200

    refused = client.post(f"{path}/rename", json={**change, "revision": preview.json()["revision"]})

    assert refused.status_code == 409
    original = client.get(f"/api/tracks/{first}").json()
    assert (original["album_artist"], original["artist_ids"]) == (old, [performer])


def test_choosing_an_artist_not_called_the_name_is_not_found(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    chosen, _ = _two_songs(catalog)

    put = client.put(
        f"/api/tracks/{chosen}/namesake", json={"name": "The Band", "artist_id": "0" * 32}
    )

    assert put.status_code == 404


def test_choosing_for_a_name_the_song_does_not_write_is_refused(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    chosen, _ = _two_songs(catalog)

    put = client.put(f"/api/tracks/{chosen}/namesake", json={"name": "Jay", "artist_id": None})

    assert put.status_code == 422
