"""Lyrics availability reuses unchanged immutable Tracks and replaces changed ones."""

from dataclasses import replace

import pytest
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.accounts import AccountService
from medleyplay.application.catalog import CatalogService
from medleyplay.application.lyrics import LyricsService
from medleyplay.application.lyrics_availability import with_lyrics_availability
from tests.support.factories import NewAccountFactory, SourceKeyFactory, TrackDetailsFactory


@pytest.mark.parametrize("original", [False, True], ids=["unmarked", "marked"])
@pytest.mark.parametrize("readable", [False, True], ids=["no lyrics", "readable lyrics"])
def test_availability_reuses_tracks_only_when_the_flag_is_unchanged(
    catalog: CatalogService,
    accounts: AccountService,
    lyrics: LyricsService,
    units: sessionmaker[Session],
    *,
    original: bool,
    readable: bool,
) -> None:
    alice = accounts.create_first_admin(NewAccountFactory.admin()).account
    identifier = catalog.add_track(SourceKeyFactory.bilibili(), TrackDetailsFactory.song())
    if readable:
        lyrics.set_own(identifier, "A quiet morning.")
    track = replace(catalog.get_track(alice.id, identifier), has_lyrics=original)

    with units() as db:
        [result] = with_lyrics_availability(db, [track], {})

    assert result == replace(track, has_lyrics=readable)
    assert track.has_lyrics is original
    assert (result is track) is (original == readable)
