"""The catalog: adding Tracks idempotently, favorites and ratings, and Playlists."""

import uuid
from dataclasses import replace
from datetime import timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.accounts import AccountService
from medleyplay.application.catalog import CatalogService
from medleyplay.application.lyrics import record_lyrics
from medleyplay.domain.accounts import Account
from medleyplay.domain.catalog import Availability, PlaylistId, TrackId
from medleyplay.domain.errors import ConflictError, InvalidInputError, NotFoundError
from medleyplay.domain.lyrics import LyricsOrigin
from medleyplay.domain.playback import PlayId
from medleyplay.persistence.schema import DownloadRow, LyricsSearchRow, SourceRow, TrackLyricsRow
from medleyplay.plugin_api.enrichers import FoundLyrics, LyricsProvider
from tests.support.factories import NewAccountFactory, SourceKeyFactory, TrackDetailsFactory
from tests.support.fakes import FakeClock, OnlineSwitch

MORNING = PlaylistId(uuid.UUID("00000000-0000-4000-8000-000000000001"))


def _alice_and_bob(accounts: AccountService) -> tuple[Account, Account]:
    """Return Alice, the admin, and Bob, a member."""
    alice = accounts.create_first_admin(NewAccountFactory.admin()).account
    return alice, accounts.create_account(alice, NewAccountFactory.member())


def _three_tracks(catalog: CatalogService) -> list[TrackId]:
    """Add three parts of one Bilibili video and return their Tracks."""
    return [
        catalog.add_track(
            SourceKeyFactory.bilibili(part=part), TrackDetailsFactory.song(f"P{part}")
        )
        for part in (1, 2, 3)
    ]


def test_adding_a_source_creates_a_track_with_its_details(
    catalog: CatalogService, accounts: AccountService, clock: FakeClock
) -> None:
    alice, _ = _alice_and_bob(accounts)

    track_id = catalog.add_track(SourceKeyFactory.bilibili(), TrackDetailsFactory.song())

    track = catalog.get_track(alice.id, track_id)
    assert track.details == TrackDetailsFactory.song()
    assert track.added_at == clock.now
    assert (track.favorite, track.rating, track.play_count) == (False, None, 0)
    assert not track.has_lyrics


def test_a_new_track_keeps_every_detail_its_source_gives(
    catalog: CatalogService, accounts: AccountService
) -> None:
    alice, _ = _alice_and_bob(accounts)
    details = replace(
        TrackDetailsFactory.song(), track_number=3, disc_number=1, year=2014, genre="Vocaloid"
    )

    track_id = catalog.add_track(SourceKeyFactory.bilibili(), details)

    assert catalog.get_track(alice.id, track_id).details == details


@pytest.mark.parametrize(
    "given",
    [
        (LyricsOrigin.HOUSEHOLD, "Sing with me", False, False, True),
        (LyricsOrigin.SIDECAR, "[00:01.00]Sing with me", False, False, True),
        (LyricsOrigin.TAG, "[00:01.00] \n[00:02.00]Sing", False, False, True),
        (LyricsOrigin.LRCLIB, "[00:01.00]\n[00:01.00]Translation", False, False, True),
        (LyricsOrigin.NETEASE, "Sing with me", False, False, True),
        (LyricsOrigin.SUGGESTED, "Sing with me", False, False, False),
        (LyricsOrigin.HOUSEHOLD, "Sing with me", False, True, False),
        (LyricsOrigin.HOUSEHOLD, "", True, False, False),
        (LyricsOrigin.LRCLIB, "", False, False, False),
        (LyricsOrigin.TAG, " \n\t ", False, False, False),
        (LyricsOrigin.SIDECAR, "[00:01.00]\n[00:02.00] ", False, False, False),
        (LyricsOrigin.SIDECAR, "[00:01.00]<00:01.00>", False, False, False),
    ],
)
def test_lyrics_availability_requires_a_confirmed_readable_winner(
    catalog: CatalogService,
    accounts: AccountService,
    units: sessionmaker[Session],
    clock: FakeClock,
    given: tuple[LyricsOrigin, str, bool, bool, bool],
) -> None:
    origin, text, instrumental, dismissed, available = given
    alice, _ = _alice_and_bob(accounts)
    track_id = catalog.add_track(SourceKeyFactory.bilibili(), TrackDetailsFactory.song())
    with units.begin() as db:
        db.add(
            TrackLyricsRow(
                track_id=track_id,
                origin=origin,
                text=text,
                instrumental=instrumental,
                dismissed=dismissed,
                found_at=clock.now,
            )
        )

    listed = catalog.list_tracks(alice.id)[0]
    fetched = catalog.get_track(alice.id, track_id)

    assert listed.has_lyrics is available
    assert fetched.has_lyrics is available


@pytest.mark.parametrize(
    ("higher", "lower"),
    list(zip(tuple(LyricsOrigin), tuple(LyricsOrigin)[1:], strict=False)),
)
def test_an_unreadable_winner_hides_lower_priority_readable_lyrics(
    catalog: CatalogService,
    accounts: AccountService,
    units: sessionmaker[Session],
    clock: FakeClock,
    higher: LyricsOrigin,
    lower: LyricsOrigin,
) -> None:
    alice, _ = _alice_and_bob(accounts)
    track_id = catalog.add_track(SourceKeyFactory.bilibili(), TrackDetailsFactory.song())
    with units.begin() as db:
        record_lyrics(db, track_id, lower, "Sing with me", clock.now)
        record_lyrics(db, track_id, higher, "", clock.now, instrumental=True)

    assert not catalog.get_track(alice.id, track_id).has_lyrics
    assert not catalog.list_tracks(alice.id)[0].has_lyrics


def test_a_dismissed_source_does_not_hide_readable_lower_priority_lyrics(
    catalog: CatalogService,
    accounts: AccountService,
    units: sessionmaker[Session],
    clock: FakeClock,
) -> None:
    alice, _ = _alice_and_bob(accounts)
    track_id = catalog.add_track(SourceKeyFactory.bilibili(), TrackDetailsFactory.song())
    with units.begin() as db:
        record_lyrics(db, track_id, LyricsOrigin.LRCLIB, "Sing with me", clock.now)
        record_lyrics(db, track_id, LyricsOrigin.HOUSEHOLD, "", clock.now, instrumental=True)
        row = db.get(TrackLyricsRow, (track_id, LyricsOrigin.HOUSEHOLD))
        assert row is not None
        row.dismissed = True

    assert catalog.get_track(alice.id, track_id).has_lyrics
    assert catalog.list_tracks(alice.id)[0].has_lyrics


def test_invalid_provider_lyrics_are_unavailable_without_fallback_or_breaking_other_tracks(
    catalog: CatalogService,
    accounts: AccountService,
    units: sessionmaker[Session],
    clock: FakeClock,
) -> None:
    alice, _ = _alice_and_bob(accounts)
    invalid, readable, *_ = _three_tracks(catalog)
    provider_answer = FoundLyrics(provider=LyricsProvider.LRCLIB, text="[00:01]la\n" * 2_001)
    with units.begin() as db:
        record_lyrics(db, invalid, LyricsOrigin.LRCLIB, provider_answer.text, clock.now)
        record_lyrics(db, invalid, LyricsOrigin.NETEASE, "Readable lower priority", clock.now)
        record_lyrics(db, readable, LyricsOrigin.LRCLIB, "Sing with me", clock.now)

    listed = {track.id: track for track in catalog.list_tracks(alice.id)}

    assert not listed[invalid].has_lyrics
    assert listed[readable].has_lyrics
    assert not catalog.get_track(alice.id, invalid).has_lyrics
    assert catalog.get_track(alice.id, readable).has_lyrics


@pytest.mark.parametrize("picked", [False, True])
def test_unsaved_search_candidates_and_picks_are_not_available_lyrics(
    catalog: CatalogService,
    accounts: AccountService,
    units: sessionmaker[Session],
    clock: FakeClock,
    *,
    picked: bool,
) -> None:
    alice, _ = _alice_and_bob(accounts)
    track_id = catalog.add_track(SourceKeyFactory.bilibili(), TrackDetailsFactory.song())
    with units.begin() as db:
        db.add(
            LyricsSearchRow(
                track_id=track_id,
                title="Intro",
                artist="The Band",
                options=[{"text": "Sing with me"}],
                pick=0 if picked else None,
                found_at=clock.now,
            )
        )

    assert not catalog.get_track(alice.id, track_id).has_lyrics
    assert not catalog.list_tracks(alice.id)[0].has_lyrics


def test_a_track_links_to_the_video_its_file_came_from(
    catalog: CatalogService, accounts: AccountService
) -> None:
    alice, _ = _alice_and_bob(accounts)
    from_video = catalog.add_track(SourceKeyFactory.library_file(), TrackDetailsFactory.song())
    ripped = catalog.add_track(
        SourceKeyFactory.library_file("3/Music/Night Drive.m4a"), TrackDetailsFactory.song()
    )

    tracks = {track.id: track for track in catalog.list_tracks(alice.id)}

    assert tracks[from_video].video == "https://www.bilibili.com/video/BV1dm4y1s7ak"
    assert tracks[ripped].video is None
    assert catalog.get_track(alice.id, from_video).video == tracks[from_video].video


def test_adding_a_known_source_again_returns_its_track_unchanged(
    catalog: CatalogService, accounts: AccountService
) -> None:
    alice, _ = _alice_and_bob(accounts)
    first = catalog.add_track(SourceKeyFactory.bilibili(), TrackDetailsFactory.song("Intro"))

    again = catalog.add_track(SourceKeyFactory.bilibili(), TrackDetailsFactory.song("Renamed"))

    assert again == first
    assert [track.details.title for track in catalog.list_tracks(alice.id)] == ["Intro"]


def test_each_account_has_its_own_favorites_and_ratings(
    catalog: CatalogService, accounts: AccountService
) -> None:
    alice, bob = _alice_and_bob(accounts)
    track_id, *_ = _three_tracks(catalog)

    catalog.set_favorite(alice.id, track_id, favorite=True)
    catalog.set_rating(bob.id, track_id, 4)

    alices, bobs = catalog.get_track(alice.id, track_id), catalog.get_track(bob.id, track_id)
    assert (alices.favorite, alices.rating) == (True, None)
    assert (bobs.favorite, bobs.rating) == (False, 4)


def test_setting_a_favorite_or_rating_twice_leaves_the_same_state(
    catalog: CatalogService, accounts: AccountService
) -> None:
    alice, _ = _alice_and_bob(accounts)
    track_id, *_ = _three_tracks(catalog)

    once = catalog.set_rating(alice.id, track_id, 5)
    catalog.set_favorite(alice.id, track_id, favorite=True)
    twice = catalog.set_favorite(alice.id, track_id, favorite=True)

    assert twice == replace(once, favorite=True)


def test_a_rating_can_be_cleared(catalog: CatalogService, accounts: AccountService) -> None:
    alice, _ = _alice_and_bob(accounts)
    track_id, *_ = _three_tracks(catalog)
    catalog.set_rating(alice.id, track_id, 3)

    assert catalog.set_rating(alice.id, track_id, None).rating is None


def test_a_rating_outside_1_to_5_is_refused(
    catalog: CatalogService, accounts: AccountService
) -> None:
    alice, _ = _alice_and_bob(accounts)
    track_id, *_ = _three_tracks(catalog)

    with pytest.raises(InvalidInputError):
        catalog.set_rating(alice.id, track_id, 6)


def test_favoriting_or_reading_a_missing_track_is_not_found(
    catalog: CatalogService, accounts: AccountService
) -> None:
    alice, _ = _alice_and_bob(accounts)

    with pytest.raises(NotFoundError, match="404"):
        catalog.set_favorite(alice.id, TrackId(404), favorite=True)
    with pytest.raises(NotFoundError, match="404"):
        catalog.get_track(alice.id, TrackId(404))


def test_putting_a_new_playlist_creates_it_in_order_with_repeats(
    catalog: CatalogService, accounts: AccountService, clock: FakeClock
) -> None:
    alice, _ = _alice_and_bob(accounts)
    first, second, _ = _three_tracks(catalog)

    playlist, created = catalog.put_playlist(
        alice.id, MORNING, " Morning ", [second, first, second]
    )

    assert created
    assert (playlist.name, playlist.track_ids) == ("Morning", (second, first, second))
    assert catalog.get_playlist(alice.id, MORNING) == playlist
    assert playlist.updated_at == clock.now


def test_putting_the_same_playlist_again_changes_nothing(
    catalog: CatalogService, accounts: AccountService, clock: FakeClock
) -> None:
    alice, _ = _alice_and_bob(accounts)
    tracks = _three_tracks(catalog)
    original, _ = catalog.put_playlist(alice.id, MORNING, "Morning", tracks)
    clock.advance(timedelta(hours=1))

    repeated, created = catalog.put_playlist(alice.id, MORNING, "Morning", tracks)

    assert not created
    assert repeated == original


def test_putting_a_changed_playlist_replaces_it(
    catalog: CatalogService, accounts: AccountService, clock: FakeClock
) -> None:
    alice, _ = _alice_and_bob(accounts)
    first, second, third = _three_tracks(catalog)
    catalog.put_playlist(alice.id, MORNING, "Morning", [first, second])
    clock.advance(timedelta(hours=1))

    replaced, created = catalog.put_playlist(alice.id, MORNING, "Evening", [third])

    assert not created
    assert (replaced.name, replaced.track_ids, replaced.updated_at) == (
        "Evening",
        (third,),
        clock.now,
    )
    assert catalog.get_playlist(alice.id, MORNING) == replaced


def test_another_accounts_playlist_id_is_refused_and_hidden(
    catalog: CatalogService, accounts: AccountService
) -> None:
    alice, bob = _alice_and_bob(accounts)
    catalog.put_playlist(alice.id, MORNING, "Morning", [])

    with pytest.raises(ConflictError, match="already in use"):
        catalog.put_playlist(bob.id, MORNING, "Mine now", [])
    with pytest.raises(NotFoundError):
        catalog.get_playlist(bob.id, MORNING)
    assert [playlist.name for playlist in catalog.list_playlists(bob.id)] == ["Favorites"]
    catalog.delete_playlist(bob.id, MORNING)
    assert catalog.get_playlist(alice.id, MORNING).name == "Morning"


def test_a_playlist_with_unknown_tracks_is_refused(
    catalog: CatalogService, accounts: AccountService
) -> None:
    alice, _ = _alice_and_bob(accounts)

    with pytest.raises(InvalidInputError, match=r"\[404, 405\]"):
        catalog.put_playlist(alice.id, MORNING, "Morning", [TrackId(405), TrackId(404)])


def test_playlists_are_listed_by_name_after_favorites(
    catalog: CatalogService, accounts: AccountService
) -> None:
    alice, _ = _alice_and_bob(accounts)
    for name in ("Zen", "Afternoon"):
        catalog.put_playlist(alice.id, PlaylistId(uuid.uuid4()), name, [])

    assert [p.name for p in catalog.list_playlists(alice.id)] == ["Favorites", "Afternoon", "Zen"]


def test_deleting_a_playlist_is_safe_to_repeat(
    catalog: CatalogService, accounts: AccountService
) -> None:
    alice, _ = _alice_and_bob(accounts)
    catalog.put_playlist(alice.id, MORNING, "Morning", _three_tracks(catalog))

    catalog.delete_playlist(alice.id, MORNING)
    catalog.delete_playlist(alice.id, MORNING)

    assert [p.name for p in catalog.list_playlists(alice.id)] == ["Favorites"]


def test_deleting_an_account_deletes_its_playlists_and_track_state(
    catalog: CatalogService, accounts: AccountService
) -> None:
    alice, bob = _alice_and_bob(accounts)
    track_id, *_ = _three_tracks(catalog)
    catalog.set_favorite(bob.id, track_id, favorite=True)
    catalog.put_playlist(bob.id, MORNING, "Morning", [track_id])

    accounts.delete_account(alice, bob.id)

    assert catalog.list_playlists(bob.id) == []
    assert not catalog.get_track(bob.id, track_id).favorite
    catalog.put_playlist(alice.id, MORNING, "Reused id", [])


FIRST_PLAY = PlayId(uuid.UUID("00000000-0000-4000-8000-0000000000a1"))


def test_a_play_raises_the_play_count_and_sets_the_last_played_time(
    catalog: CatalogService, accounts: AccountService, clock: FakeClock
) -> None:
    alice, _ = _alice_and_bob(accounts)
    [track_id, *_] = _three_tracks(catalog)

    track = catalog.record_play(alice.id, FIRST_PLAY, track_id, clock.now)

    assert (track.play_count, track.last_played_at) == (1, clock.now)


def test_sending_a_play_again_counts_it_once(
    catalog: CatalogService, accounts: AccountService, clock: FakeClock
) -> None:
    alice, _ = _alice_and_bob(accounts)
    [track_id, *_] = _three_tracks(catalog)
    catalog.record_play(alice.id, FIRST_PLAY, track_id, clock.now)

    again = catalog.record_play(alice.id, FIRST_PLAY, track_id, clock.now)

    assert again.play_count == 1


def test_a_play_id_sent_with_another_track_is_refused(
    catalog: CatalogService, accounts: AccountService, clock: FakeClock
) -> None:
    alice, _ = _alice_and_bob(accounts)
    first, second, _ = _three_tracks(catalog)
    catalog.record_play(alice.id, FIRST_PLAY, first, clock.now)

    with pytest.raises(ConflictError, match="was of another Track"):
        catalog.record_play(alice.id, FIRST_PLAY, second, clock.now)


def test_each_account_has_its_own_play_ids_and_counts(
    catalog: CatalogService, accounts: AccountService, clock: FakeClock
) -> None:
    alice, bob = _alice_and_bob(accounts)
    first, second, _ = _three_tracks(catalog)
    catalog.record_play(alice.id, FIRST_PLAY, first, clock.now)

    bobs = catalog.record_play(bob.id, FIRST_PLAY, second, clock.now)

    assert bobs.play_count == 1
    assert catalog.get_track(bob.id, first).play_count == 0


def test_a_play_from_the_future_is_recorded_as_now(
    catalog: CatalogService, accounts: AccountService, clock: FakeClock
) -> None:
    alice, _ = _alice_and_bob(accounts)
    [track_id, *_] = _three_tracks(catalog)

    track = catalog.record_play(alice.id, FIRST_PLAY, track_id, clock.now + timedelta(days=1))

    assert track.last_played_at == clock.now


def test_a_play_recorded_late_keeps_the_later_play_the_latest(
    catalog: CatalogService, accounts: AccountService, clock: FakeClock
) -> None:
    alice, _ = _alice_and_bob(accounts)
    [track_id, *_] = _three_tracks(catalog)
    catalog.record_play(alice.id, FIRST_PLAY, track_id, clock.now)
    earlier = PlayId(uuid.UUID("00000000-0000-4000-8000-0000000000a2"))

    track = catalog.record_play(alice.id, earlier, track_id, clock.now - timedelta(hours=2))

    assert (track.play_count, track.last_played_at) == (2, clock.now)


def test_a_play_of_a_track_that_does_not_exist_is_not_found(
    catalog: CatalogService, accounts: AccountService, clock: FakeClock
) -> None:
    alice, _ = _alice_and_bob(accounts)

    with pytest.raises(NotFoundError):
        catalog.record_play(alice.id, FIRST_PLAY, TrackId(404), clock.now)


def test_a_track_from_a_site_is_available(
    catalog: CatalogService, accounts: AccountService
) -> None:
    alice, _ = _alice_and_bob(accounts)
    [track_id, *_] = _three_tracks(catalog)

    assert catalog.get_track(alice.id, track_id).availability is Availability.OK


def test_a_tracks_saved_audio_time_comes_from_its_newest_download(
    catalog: CatalogService,
    accounts: AccountService,
    units: sessionmaker[Session],
    clock: FakeClock,
) -> None:
    alice, _ = _alice_and_bob(accounts)
    track_id = catalog.add_track(SourceKeyFactory.bilibili(), TrackDetailsFactory.song())
    alternative = SourceKeyFactory.bilibili(part=2)
    clock.advance(timedelta(days=1))
    earlier = clock.now
    clock.advance(timedelta(days=1))
    with units.begin() as db:
        db.add(SourceRow(track_id=track_id, kind=alternative.kind, locator=alternative.locator))
        newer_source, older_source = db.scalars(
            select(SourceRow.id).where(SourceRow.track_id == track_id).order_by(SourceRow.id)
        ).all()
        db.add_all(
            DownloadRow(
                source_id=source,
                file_name=f"{source}.m4a",
                quality="best",
                backend="yt-dlp",
                size=1_000,
                downloaded_at=published,
            )
            for source, published in ((newer_source, clock.now), (older_source, earlier))
        )

    (listed,) = catalog.list_tracks(alice.id)
    individual = catalog.get_track(alice.id, track_id)

    assert (listed.downloaded, listed.downloaded_at) == (True, clock.now)
    assert (individual.downloaded, individual.downloaded_at) == (True, clock.now)


def test_each_change_tells_the_catalog_changed_and_repeating_it_tells_nothing(
    catalog: CatalogService, accounts: AccountService, clock: FakeClock, changes: list[str]
) -> None:
    alice, _ = _alice_and_bob(accounts)
    key, song = SourceKeyFactory.bilibili(), TrackDetailsFactory.song()

    track_id = catalog.add_track(key, song)
    catalog.add_track(key, song)
    catalog.record_play(alice.id, FIRST_PLAY, track_id, clock.now)
    catalog.record_play(alice.id, FIRST_PLAY, track_id, clock.now)
    catalog.put_playlist(alice.id, MORNING, "Morning", [track_id])
    catalog.put_playlist(alice.id, MORNING, "Morning", [track_id])
    catalog.delete_playlist(alice.id, MORNING)
    catalog.delete_playlist(alice.id, MORNING)

    assert changes == ["catalog"] * 4


@pytest.mark.parametrize(
    ("online", "availability"), [(True, Availability.OK), (False, Availability.WAITING_ONLINE)]
)
def test_a_track_to_download_is_available_when_online(
    catalog: CatalogService,
    accounts: AccountService,
    online_switch: OnlineSwitch,
    online: bool,  # noqa: FBT001 -- a parameter of the test
    availability: Availability,
) -> None:
    alice, _ = _alice_and_bob(accounts)
    track_id = catalog.add_track(SourceKeyFactory.bilibili(), TrackDetailsFactory.song())
    online_switch.online = online

    track = catalog.get_track(alice.id, track_id)

    assert track.availability is availability
