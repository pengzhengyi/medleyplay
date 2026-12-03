"""What the household chooses for an artist: the name it is shown by, a note, and a photo.

Each is kept apart from what the sites said, so the songs keep their names as
written, and removing the household's photo shows Wikidata's again.
"""

from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.accounts import AccountService
from medleyplay.application.artists import KnownArtist
from medleyplay.domain.accounts import Account
from medleyplay.domain.covers import cover_id
from medleyplay.domain.errors import ConflictError, InvalidInputError, NotFoundError
from tests.support.enrichment import Enriching, running_enrichment
from tests.support.factories import NewAccountFactory
from tests.support.fakes import FakeClock
from tests.support.images import gif_image, png_image
from tests.support.plugins.reader import BEATLES_PHOTO

BEATLES = "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d"
OWN_PHOTO = png_image("The Beatles, as we like them")


@pytest.fixture
def alice(accounts: AccountService) -> Account:
    return accounts.create_first_admin(NewAccountFactory.admin()).account


@pytest.fixture
def enriching(
    units: sessionmaker[Session], clock: FakeClock, tmp_path: Path, alice: Account
) -> Iterator[Enriching]:
    """The Library with 披头士 linked to The Beatles, whose names and photo Wikidata gave."""
    with running_enrichment(units, clock, tmp_path / "data") as running:
        running.add_song("Yesterday", artist="披头士")
        running.artists.look_up(alice, ["披头士"])
        running.finish_every_job()
        running.artists.link(alice, "披头士", BEATLES)
        running.finish_every_job()
        yield running


def _beatles(enriching: Enriching) -> KnownArtist:
    return enriching.artists.names().artists[BEATLES]


def test_an_unlinked_artist_keeps_its_own_details_and_photo(enriching: Enriching) -> None:
    enriching.add_song("Harbor lights", artist="The Lanterns")
    (artist_id,) = next(
        name.artist_ids for name in enriching.artists.names().names if name.name == "The Lanterns"
    )

    enriching.artists.set_details(artist_id, shown_as="Lanterns", about="An instrumental trio.")
    enriching.artists.set_photo(artist_id, OWN_PHOTO)
    enriching.covers.sweep()

    profile = enriching.artists.names().profiles[artist_id]
    assert (profile.shown_as, profile.about, profile.photo) == (
        "Lanterns",
        "An instrumental trio.",
        cover_id(OWN_PHOTO),
    )
    assert enriching.covers.open(cover_id(OWN_PHOTO)) is not None
    enriching.artists.remove_photo(artist_id)
    assert enriching.artists.names().profiles[artist_id].photo is None


def test_linked_edit_paths_read_and_clear_the_same_household_values(enriching: Enriching) -> None:
    (artist_id,) = enriching.artists.names().names[0].artist_ids
    enriching.artists.set_details(BEATLES, shown_as="My Beatles", about="Our notes.")
    enriching.artists.set_photo(BEATLES, OWN_PHOTO)

    enriching.artists.set_details(artist_id, shown_as=None, about=None)
    enriching.artists.remove_photo(artist_id)

    beatles = _beatles(enriching)
    assert (beatles.shown_as, beatles.about, beatles.photo, beatles.own_photo) == (
        None,
        None,
        cover_id(BEATLES_PHOTO),
        False,
    )


def test_using_a_provider_photo_refuses_a_changed_artist_binding(
    enriching: Enriching,
) -> None:
    (artist_id,) = enriching.artists.names().names[0].artist_ids
    kept = cover_id(BEATLES_PHOTO)
    enriching.artists.unlink("披头士")

    with pytest.raises(ConflictError, match="The artist link changed"):
        enriching.artists.use_photo(artist_id, kept, provider_artist_id=BEATLES)

    assert not _beatles(enriching).own_photo
    assert artist_id not in enriching.artists.names().profiles


def test_linking_two_artists_refuses_conflicting_household_notes(
    enriching: Enriching, alice: Account
) -> None:
    enriching.add_song("Harbor lights", artist="The Lanterns")
    (local_id,) = next(
        name.artist_ids for name in enriching.artists.names().names if name.name == "The Lanterns"
    )
    enriching.artists.set_details(local_id, shown_as=None, about="Local note.")
    enriching.artists.set_details(BEATLES, shown_as=None, about="Linked note.")

    with pytest.raises(ConflictError, match="different household choices for: note"):
        enriching.artists.link(alice, "The Lanterns", BEATLES)

    found = enriching.artists.names()
    unlinked = next(name for name in found.names if name.name == "The Lanterns")
    assert unlinked.artist_ids == (local_id,)
    assert not unlinked.linked
    assert found.profiles[local_id].about == "Local note."
    assert found.artists[BEATLES].about == "Linked note."


def test_joining_whole_artists_keeps_their_nonconflicting_edits(
    enriching: Enriching, alice: Account
) -> None:
    enriching.add_song("Harbor lights", artist="The Lanterns")
    (local_id,) = next(
        name.artist_ids for name in enriching.artists.names().names if name.name == "The Lanterns"
    )
    enriching.artists.set_photo(local_id, OWN_PHOTO)
    enriching.artists.set_details(BEATLES, shown_as=None, about="Linked note.")

    enriching.artists.link(alice, "The Lanterns", BEATLES)

    found = enriching.artists.names()
    assert local_id not in found.profiles
    assert found.artists[BEATLES].photo == cover_id(OWN_PHOTO)
    assert found.artists[BEATLES].about == "Linked note."
    with pytest.raises(NotFoundError):
        enriching.artists.remove_photo(local_id)


def test_the_name_an_artist_is_shown_by_and_a_note_are_kept(enriching: Enriching) -> None:
    enriching.artists.set_details(BEATLES, shown_as=" 披头士 ", about="Four lads from Liverpool.")

    beatles = _beatles(enriching)
    assert (beatles.shown_as, beatles.about) == ("披头士", "Four lads from Liverpool.")


def test_an_artist_s_details_start_unchosen(enriching: Enriching) -> None:
    beatles = _beatles(enriching)

    assert (beatles.shown_as, beatles.about, beatles.own_photo) == (None, None, False)


def test_emptying_a_detail_forgets_it(enriching: Enriching) -> None:
    enriching.artists.set_details(BEATLES, shown_as="披头士", about="Four lads.")

    enriching.artists.set_details(BEATLES, shown_as="  ", about="")

    beatles = _beatles(enriching)
    assert (beatles.shown_as, beatles.about) == (None, None)


@pytest.mark.parametrize(
    ("shown_as", "about"), [("x" * 513, None), (None, "x" * 1001)], ids=["name", "note"]
)
def test_a_detail_too_long_is_refused(
    enriching: Enriching, shown_as: str | None, about: str | None
) -> None:
    with pytest.raises(InvalidInputError):
        enriching.artists.set_details(BEATLES, shown_as=shown_as, about=about)


def test_an_artist_no_site_named_has_no_details_to_set(enriching: Enriching) -> None:
    with pytest.raises(NotFoundError):
        enriching.artists.set_details("not-an-artist", shown_as="Anyone", about=None)
    with pytest.raises(NotFoundError):
        enriching.artists.set_photo("not-an-artist", OWN_PHOTO)
    with pytest.raises(NotFoundError):
        enriching.artists.remove_photo("not-an-artist")


def test_the_household_s_photo_shows_in_place_of_wikidata_s(enriching: Enriching) -> None:
    enriching.artists.set_photo(BEATLES, OWN_PHOTO)

    beatles = _beatles(enriching)
    assert (beatles.photo, beatles.own_photo) == (cover_id(OWN_PHOTO), True)
    assert beatles.photo_page is None
    assert enriching.covers.open(cover_id(OWN_PHOTO)) is not None


def test_removing_the_household_s_photo_shows_wikidata_s_again(enriching: Enriching) -> None:
    enriching.artists.set_photo(BEATLES, OWN_PHOTO)

    enriching.artists.remove_photo(BEATLES)

    beatles = _beatles(enriching)
    assert (beatles.photo, beatles.own_photo) == (cover_id(BEATLES_PHOTO), False)
    assert beatles.photo_page == "https://commons.wikimedia.org/wiki/File:The_Beatles.jpg"


def test_a_photo_that_is_no_cover_image_is_refused(enriching: Enriching) -> None:
    with pytest.raises(InvalidInputError):
        enriching.artists.set_photo(BEATLES, gif_image())

    assert not _beatles(enriching).own_photo


def test_the_sweep_keeps_the_household_s_photo_of_an_artist(enriching: Enriching) -> None:
    enriching.artists.set_photo(BEATLES, OWN_PHOTO)

    enriching.covers.sweep()

    assert enriching.covers.open(cover_id(OWN_PHOTO)) is not None


def test_the_sweep_drops_a_photo_the_household_removed(enriching: Enriching) -> None:
    enriching.artists.set_photo(BEATLES, OWN_PHOTO)
    enriching.artists.remove_photo(BEATLES)

    enriching.covers.sweep()

    assert enriching.covers.open(cover_id(OWN_PHOTO)) is None


def test_asking_wikidata_again_keeps_what_the_household_chose(
    enriching: Enriching, alice: Account
) -> None:
    enriching.artists.set_details(BEATLES, shown_as="The Beatles", about="Four lads.")
    enriching.artists.set_photo(BEATLES, OWN_PHOTO)

    enriching.artists.link(alice, "披头士", BEATLES)
    enriching.finish_every_job()

    beatles = _beatles(enriching)
    assert (beatles.shown_as, beatles.about, beatles.own_photo) == (
        "The Beatles",
        "Four lads.",
        True,
    )


def test_choosing_details_changes_no_song(enriching: Enriching, alice: Account) -> None:
    enriching.artists.set_details(BEATLES, shown_as="The Beatles", about=None)

    assert [each.name for each in enriching.artists.names().names] == ["披头士"]
    assert [track.details.artist for track in enriching.catalog.list_tracks(alice.id)] == ["披头士"]
