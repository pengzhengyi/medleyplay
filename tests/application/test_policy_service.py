"""The download policy at work: real download Jobs through `tube`, kept and removed by the rules."""

import os
import shutil
import time
import uuid
from collections.abc import Callable, Iterator
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import event, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application import policy as policy_module
from medleyplay.application import policy_snapshot
from medleyplay.application.accounts import AccountService
from medleyplay.application.download_holds import record_hold
from medleyplay.application.playback import Ready
from medleyplay.application.policy import PolicyService
from medleyplay.application.segments import SongsService
from medleyplay.application.settings import SettingsService
from medleyplay.domain.accounts import Account
from medleyplay.domain.catalog import PlaylistId, SourceId, SourceKey, SourceState, TrackId
from medleyplay.domain.download_holds import DownloadHoldKey, HoldReason
from medleyplay.domain.downloads import DOWNLOAD_KIND, download_target
from medleyplay.domain.errors import ForbiddenError
from medleyplay.domain.jobs import JobState
from medleyplay.domain.links import BILIBILI_SOURCE, joined_locator
from medleyplay.domain.playback import CACHE_FOLDER
from medleyplay.domain.policy import (
    REST,
    RETRY_AFTER,
    Plan,
    PolicyState,
    Remove,
    Shortfall,
    plan,
    reservation,
)
from medleyplay.domain.rules import Favorite, Match, Rules
from medleyplay.domain.segments import SongRow
from medleyplay.domain.settings import Settings
from medleyplay.domain.video_text import Song as ListedSong
from medleyplay.download_limits import disk_floor
from medleyplay.host_os.files import read_at
from medleyplay.persistence.schema import DownloadRow, PlaylistRow, SourceRow
from medleyplay.plugin_host.job_wire import SelectedDownloader
from tests.support.audio import Song, wav_bytes
from tests.support.factories import NewAccountFactory, SourceKeyFactory, TrackDetailsFactory
from tests.support.fakes import FakeClock, MemorySecrets
from tests.support.sites import WAIT, Site, running_site

MIXTAPE = "BV17x411w7KC"
CAR = PlaylistId(uuid.UUID("00000000-0000-4000-8000-0000000000c1"))
NEWER = PlaylistId(uuid.UUID("00000000-0000-4000-8000-0000000000c2"))
COOKIES = "# Netscape HTTP Cookie File\n.bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tsecret\n"
SONG_ESTIMATE = reservation(TrackDetailsFactory.song().duration_ms, 192)
"""What a download of a song from `TrackDetailsFactory` reserves at the best quality."""


@pytest.fixture
def alice(accounts: AccountService) -> Account:
    return accounts.create_first_admin(NewAccountFactory.admin()).account


@pytest.fixture
def bob(accounts: AccountService, alice: Account) -> Account:
    return accounts.create_account(alice, NewAccountFactory.member())


@pytest.fixture
def site(
    units: sessionmaker[Session], clock: FakeClock, tmp_path: Path, secrets: MemorySecrets
) -> Iterator[Site]:
    with running_site(units, clock, tmp_path / "data", secrets) as running:
        yield running


@pytest.fixture
def policy(units: sessionmaker[Session], clock: FakeClock, site: Site) -> PolicyService:
    return PolicyService(units, clock, site.downloads, site.plugins, site.data_dir)


def _tracks(site: Site, count: int, video: str = MIXTAPE) -> list[TrackId]:
    """Add parts 1 to `count` of a Bilibili video as Tracks, with nothing downloaded."""
    return [
        site.catalog.add_track(SourceKeyFactory.bilibili(video, part), TrackDetailsFactory.song())
        for part in range(1, count + 1)
    ]


def _keep(site: Site, owner: Account, tracks: list[TrackId], *, keep: bool = True) -> None:
    """Put the owner's *Car* Playlist of `tracks`, kept downloaded unless `keep` is off."""
    site.catalog.put_playlist(owner.id, CAR, "Car", tracks, keep_downloaded=keep)


def _source(units: sessionmaker[Session], track_id: TrackId) -> SourceId:
    with units() as db:
        return SourceId(
            db.scalars(select(SourceRow.id).where(SourceRow.track_id == track_id)).one()
        )


def _stored(units: sessionmaker[Session]) -> set[SourceId]:
    with units() as db:
        return {SourceId(each) for each in db.scalars(select(DownloadRow.source_id))}


def _settled(site: Site, source_id: SourceId, *states: JobState) -> None:
    """Wait for the Source's latest download Job, if it has one, to end in one of `states`."""
    job = site.jobs.latest(DOWNLOAD_KIND, download_target(source_id))
    if job is not None:
        site.wait_for(job.id, *states)


def _failed(site: Site, source_id: SourceId) -> None:
    job = site.jobs.latest(DOWNLOAD_KIND, download_target(source_id))
    assert job is not None, f"Source {source_id} was never downloaded."
    site.wait_for(job.id, JobState.FAILED)


def _downloaded(
    site: Site, policy: PolicyService, units: sessionmaker[Session], tracks: list[TrackId]
) -> None:
    """Evaluate until every one of `tracks` is downloaded, as the policy's own thread would."""
    wanted = {_source(units, each) for each in tracks}
    ends = time.monotonic() + WAIT
    while not wanted <= _stored(units):
        assert time.monotonic() < ends, f"{wanted - _stored(units)} never downloaded."
        policy.evaluate()
        for source_id in wanted - _stored(units):
            _settled(site, source_id, JobState.SUCCEEDED)


def _add_file_by_hand(site: Site, track_id: TrackId) -> None:
    """Replace the Track's Download with a two-second WAV file the household added."""
    with site.manual.upload(track_id, "by-hand.wav") as upload:
        upload.write(wav_bytes(Song(seconds=2)))
        upload.finish()


def _size(site: Site, units: sessionmaker[Session], track_id: TrackId) -> int:
    with units() as db:
        return db.get_one(DownloadRow, _source(units, track_id)).size


def _limit(settings: SettingsService, admin: Account, limit: int | None) -> None:
    settings.put(admin, Settings(storage_limit=limit, revision=settings.get().revision))


def test_policy_admission_cannot_queue_over_a_just_committed_manual_download(
    site: Site,
    units: sessionmaker[Session],
    alice: Account,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    [track] = _tracks(site, 1)
    source_id = _source(units, track)
    downloader_for = site.plugins.downloader_for

    def finish_upload(kind: str) -> SelectedDownloader | None:
        _add_file_by_hand(site, track)
        return downloader_for(kind)

    monkeypatch.setattr(site.plugins, "downloader_for", finish_upload)

    assert site.downloads.start_for(alice.id, source_id) is None
    assert site.jobs.latest(DOWNLOAD_KIND, download_target(source_id)) is None
    assert site.saved_file(source_id).read_bytes() == wav_bytes(Song(seconds=2))


def test_a_kept_playlist_downloads_its_tracks_two_at_a_time(
    site: Site, policy: PolicyService, units: sessionmaker[Session], alice: Account
) -> None:
    tracks = _tracks(site, 3)
    _keep(site, alice, tracks)

    first = policy.evaluate()

    assert (first.started, list(first.shortfalls.values())) == (2, [Shortfall.WAITING_TURN])
    _downloaded(site, policy, units, tracks)
    assert policy.evaluate().started == 0


def test_a_lowered_limit_removes_what_no_one_keeps_least_favorite_first(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
) -> None:
    loved, other = _tracks(site, 2)
    _keep(site, alice, [loved, other])
    _downloaded(site, policy, units, [loved, other])
    _keep(site, alice, [loved, other], keep=False)
    site.catalog.set_favorite(alice.id, loved, favorite=True)
    clock.advance(REST + timedelta(hours=1))
    kept = site.saved_file(_source(units, loved))
    one_file = kept.stat().st_size

    _limit(settings, alice, one_file)
    evaluation = policy.evaluate()

    assert (evaluation.removed, _stored(units)) == (1, {_source(units, loved)})
    assert sorted(path.name for path in (site.data_dir / "downloads").iterdir()) == [kept.name]


def test_a_failed_eviction_commit_keeps_every_current_download_and_its_bytes(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
) -> None:
    tracks = _tracks(site, 2)
    _keep(site, alice, tracks)
    _downloaded(site, policy, units, tracks)
    _keep(site, alice, tracks, keep=False)
    clock.advance(REST + timedelta(hours=1))
    _limit(settings, alice, 0)
    sources = _stored(units)
    files = [site.saved_file(source) for source in sources]
    current = {file: file.read_bytes() for file in files}

    def reject_retirement(db: Session) -> None:
        if db.scalar(select(DownloadRow.source_id).limit(1)) is None:
            message = "Synthetic eviction commit failure."
            raise SQLAlchemyError(message)

    event.listen(units, "before_commit", reject_retirement)
    try:
        evaluation = policy.evaluate()
    finally:
        event.remove(units, "before_commit", reject_retirement)

    assert evaluation.error is not None
    assert "eviction commit failure" in evaluation.error
    assert _stored(units) == sources
    assert {file: file.read_bytes() for file in current} == current


def test_failed_eviction_cleanup_leaves_retired_bytes_for_startup_not_a_broken_download(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    [track] = _tracks(site, 1)
    _keep(site, alice, [track])
    _downloaded(site, policy, units, [track])
    _keep(site, alice, [track], keep=False)
    clock.advance(REST + timedelta(hours=1))
    _limit(settings, alice, 0)
    source = _source(units, track)
    retired = site.saved_file(source)
    before = retired.read_bytes()
    unlink = os.unlink

    def fail_cleanup(path: str, *, dir_fd: int | None = None) -> None:
        if path == retired.name:
            raise PermissionError
        unlink(path, dir_fd=dir_fd)

    with monkeypatch.context() as patch:
        patch.setattr(os, "unlink", fail_cleanup)
        evaluation = policy.evaluate()

    assert _stored(units) == set()
    assert evaluation.removed == 1
    assert evaluation.failed_actions == ("Reclaiming a retired Download: PermissionError.",)
    assert retired.read_bytes() == before

    _add_file_by_hand(site, track)
    site.downloads.sweep()

    assert not retired.exists()
    assert site.saved_file(source).read_bytes() == wav_bytes(Song(seconds=2))


def test_a_same_size_replacement_invalidates_a_planned_eviction(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    [track] = _tracks(site, 1)
    _keep(site, alice, [track])
    _downloaded(site, policy, units, [track])
    _keep(site, alice, [track], keep=False)
    clock.advance(REST + timedelta(hours=1))
    _limit(settings, alice, 0)
    source = _source(units, track)
    original = site.saved_file(source)
    new = original.with_name(f"{source}-{uuid.uuid4().hex}.m4a")

    def replace_after_snapshot(state: PolicyState) -> Plan:
        planned = plan(state)
        new.write_bytes(original.read_bytes())
        with units.begin() as db:
            db.get_one(DownloadRow, source).file_name = new.name
        return planned

    monkeypatch.setattr(policy_module, "plan", replace_after_snapshot)
    evaluation = policy.evaluate()

    assert evaluation.plan_dropped
    assert evaluation.removed == 0
    assert site.saved_file(source) == new
    assert new.read_bytes() == original.read_bytes()


def test_eviction_does_not_spend_blocks_still_held_by_a_reader(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    old, wanted = _tracks(site, 2)
    _keep(site, alice, [old])
    _downloaded(site, policy, units, [old])
    old_source = _source(units, old)
    file = site.saved_file(old_source)
    before = file.read_bytes()
    opened = site.playback.open_audio(old_source)
    _keep(site, alice, [wanted])
    clock.advance(REST + timedelta(hours=1))
    _limit(settings, alice, 2 * SONG_ESTIMATE)
    disk = shutil.disk_usage(site.data_dir)
    still_in_use = disk._replace(free=disk_floor(disk.total) + SONG_ESTIMATE - 1)
    monkeypatch.setattr(shutil, "disk_usage", lambda _: still_in_use)

    try:
        evaluation = policy.evaluate()

        assert (evaluation.removed, evaluation.started) == (1, 0)
        assert evaluation.shortfalls[wanted] == Shortfall.DISK_FULL
        assert not file.exists()
        assert read_at(opened.descriptor, opened.length, 0) == before
    finally:
        opened.close()


def test_a_failed_cache_removal_does_not_make_room_for_downloads(
    site: Site,
    policy: PolicyService,
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    [wanted] = _tracks(site, 1)
    _keep(site, alice, [wanted])
    copy = _old_cache_copy(site, clock)
    _limit(settings, alice, 2 * SONG_ESTIMATE)
    disk = shutil.disk_usage(site.data_dir)
    still_in_use = disk._replace(free=disk_floor(disk.total) + SONG_ESTIMATE - 1)
    monkeypatch.setattr(shutil, "disk_usage", lambda _: still_in_use)
    unlink = Path.unlink

    def keep_copy(path: Path, *, missing_ok: bool = False) -> None:
        if path == copy:
            raise PermissionError
        unlink(path, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", keep_copy)
    evaluation = policy.evaluate()

    assert (evaluation.removed, evaluation.started) == (0, 0)
    assert evaluation.shortfalls[wanted] == Shortfall.DISK_FULL
    assert evaluation.failed_actions == ("Removing a cache copy: PermissionError.",)
    assert copy.exists()


def test_rechecking_eviction_space_does_not_replace_the_planned_downloads(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    old, wanted, other, favorite = _tracks(site, 4)
    _keep(site, alice, [old])
    _downloaded(site, policy, units, [old])
    retired = site.saved_file(_source(units, old))
    clock.advance(REST + timedelta(hours=1))
    _keep(site, alice, [wanted, other, favorite])
    for track in (other, favorite):
        site.catalog.set_favorite(alice.id, track, favorite=True)
    _limit(settings, alice, 2 * SONG_ESTIMATE)
    snapshot = policy._snapshot  # noqa: SLF001 -- new candidates appear after the removal

    def when_space_changes(
        db: Session, now: datetime, limit: int | None
    ) -> policy_snapshot.Snapshot:
        fresh = snapshot(db, now, limit)
        if not retired.exists():
            return fresh
        state = replace(
            fresh.state,
            wanted=tuple(each for each in fresh.state.wanted if each.track_id == wanted),
            free=fresh.state.min_free() + SONG_ESTIMATE - 1,
        )
        return replace(fresh, state=state)

    monkeypatch.setattr(policy, "_snapshot", when_space_changes)
    evaluation = policy.evaluate()

    assert (evaluation.removed, evaluation.started) == (1, 1)
    assert site.jobs.latest(DOWNLOAD_KIND, download_target(_source(units, wanted))) is not None
    for track in (other, favorite):
        assert site.jobs.latest(DOWNLOAD_KIND, download_target(_source(units, track))) is None


def test_nothing_is_removed_within_a_day_of_being_downloaded_or_wanted(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
) -> None:
    [track] = _tracks(site, 1)
    _keep(site, alice, [track])
    _downloaded(site, policy, units, [track])
    _keep(site, alice, [track], keep=False)
    clock.advance(REST - timedelta(minutes=1))

    _limit(settings, alice, 0)
    evaluation = policy.evaluate()

    assert (evaluation.removed, _stored(units)) == (0, {_source(units, track)})


def test_a_download_served_within_the_day_stays_though_it_is_the_least_favorite(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
) -> None:
    played, loved = _tracks(site, 2)
    _keep(site, alice, [played, loved])
    _downloaded(site, policy, units, [played, loved])
    _keep(site, alice, [played, loved], keep=False)
    site.catalog.set_favorite(alice.id, loved, favorite=True)
    clock.advance(REST + timedelta(hours=1))
    site.playback.open_audio(_source(units, played)).close()

    _limit(settings, alice, site.saved_file(_source(units, played)).stat().st_size)
    policy.evaluate()

    assert _stored(units) == {_source(units, played)}


@pytest.mark.parametrize("provider_state", ["gone", "held"])
def test_a_download_the_provider_cannot_replace_is_kept_and_plays(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
    provider_state: str,
) -> None:
    [track] = _tracks(site, 1)
    _keep(site, alice, [track])
    _downloaded(site, policy, units, [track])
    _keep(site, alice, [track], keep=False)
    with units.begin() as db:
        if provider_state == "gone":
            db.execute(update(SourceRow).values(state=SourceState.UNAVAILABLE))
        else:
            record_hold(
                db, DownloadHoldKey(BILIBILI_SOURCE, video=MIXTAPE, part=1), HoldReason.UNKNOWN
            )
    clock.advance(REST + timedelta(hours=1))

    _limit(settings, alice, 0)
    evaluation = policy.evaluate()

    source_id = _source(units, track)
    assert (evaluation.removed, _stored(units)) == (0, {source_id})
    assert site.playback.play(alice, track) == Ready(source_id, "audio/mp4")


def test_a_manual_download_is_never_removed_but_counts_toward_the_limit(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
) -> None:
    by_hand, downloaded = _tracks(site, 2)
    _keep(site, alice, [by_hand, downloaded])
    _downloaded(site, policy, units, [by_hand, downloaded])
    _add_file_by_hand(site, by_hand)
    _keep(site, alice, [by_hand, downloaded], keep=False)
    clock.advance(REST + timedelta(hours=1))
    held = policy.storage(alice).downloads
    assert held == _size(site, units, by_hand) + _size(site, units, downloaded)

    _limit(settings, alice, _size(site, units, by_hand))
    evaluation = policy.evaluate()

    assert (evaluation.removed, _stored(units)) == (1, {_source(units, by_hand)})


def test_a_limit_only_a_manual_download_exceeds_removes_nothing(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
) -> None:
    by_hand, downloaded = _tracks(site, 2)
    _keep(site, alice, [by_hand, downloaded])
    _downloaded(site, policy, units, [by_hand, downloaded])
    _add_file_by_hand(site, by_hand)
    _keep(site, alice, [by_hand, downloaded], keep=False)
    clock.advance(REST + timedelta(hours=1))

    _limit(settings, alice, 0)
    evaluation = policy.evaluate()

    assert (evaluation.removed, len(_stored(units))) == (0, 2)


def test_a_joined_download_is_not_evicted_if_the_server_cannot_recreate_it(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    album = site.catalog.add_track(
        SourceKey(BILIBILI_SOURCE, joined_locator(MIXTAPE, (1, 3))), TrackDetailsFactory.song()
    )
    source = _source(units, album)
    file = site.downloads.folder / f"{source}.m4a"
    file.parent.mkdir()
    file.write_bytes(b"joined audio")
    with units.begin() as db:
        db.add(
            DownloadRow(
                source_id=source,
                file_name=file.name,
                quality="aac-256k",
                backend="ffmpeg",
                size=file.stat().st_size,
                downloaded_at=clock.now,
            )
        )
    clock.advance(REST + timedelta(hours=1))
    _limit(settings, alice, 0)
    monkeypatch.setattr(policy_snapshot, "join_tools", lambda: None)

    evaluation = policy.evaluate()

    assert evaluation.removed == 0
    assert _stored(units) == {source}
    assert file.read_bytes() == b"joined audio"


def test_rules_this_server_cant_read_on_a_kept_playlist_stop_every_removal(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
) -> None:
    [track] = _tracks(site, 1)
    _keep(site, alice, [track])
    _downloaded(site, policy, units, [track])
    _keep(site, alice, [track], keep=False)
    favorites = Rules(Match.ALL, (Favorite(value=True),))
    site.catalog.put_playlist(alice.id, NEWER, "Newer", rules=favorites, keep_downloaded=True)
    with units.begin() as db:
        newer = {"version": 2, "match": "all", "conditions": []}
        db.execute(update(PlaylistRow).where(PlaylistRow.id == NEWER).values(rules=newer))
    clock.advance(REST + timedelta(hours=1))

    _limit(settings, alice, 0)
    evaluation = policy.evaluate()

    assert (evaluation.removed, _stored(units)) == (0, {_source(units, track)})
    assert evaluation.error is not None
    assert "'Newer'" in evaluation.error
    assert policy.storage(alice).error == evaluation.error


def _hearing_a_change_while_planning(
    site: Site, policy: PolicyService, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Make every snapshot hear a change as it is read, as a concurrent edit would."""
    downloadable_sites = site.plugins.downloadable_sites

    def heard_a_change() -> frozenset[str]:
        policy.request("catalog")
        return downloadable_sites()

    monkeypatch.setattr(site.plugins, "downloadable_sites", heard_a_change)


def test_a_change_heard_while_planning_drops_the_plan_and_asks_again(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    old, new = _tracks(site, 2)
    _keep(site, alice, [old])
    _downloaded(site, policy, units, [old])
    clock.advance(REST + timedelta(hours=1))
    _keep(site, alice, [new])
    _limit(settings, alice, SONG_ESTIMATE)
    _hearing_a_change_while_planning(site, policy, monkeypatch)

    dropped = policy.evaluate()
    monkeypatch.undo()
    again = policy.evaluate()

    assert (dropped.plan_dropped, dropped.removed, dropped.started) == (True, 0, 0)
    assert (again.removed, again.started) == (1, 1)


def test_a_change_heard_while_planning_keeps_cache_copies_too(
    site: Site,
    policy: PolicyService,
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    copy = _old_cache_copy(site, clock)
    _limit(settings, alice, 0)
    _hearing_a_change_while_planning(site, policy, monkeypatch)

    evaluation = policy.evaluate()

    assert (evaluation.plan_dropped, copy.exists()) == (True, True)


def test_a_download_served_after_the_snapshot_is_judged_again_and_stays(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    [track] = _tracks(site, 1)
    _keep(site, alice, [track])
    _downloaded(site, policy, units, [track])
    _keep(site, alice, [track], keep=False)
    clock.advance(REST + timedelta(hours=1))
    _limit(settings, alice, 0)

    def served_while_planning(state: PolicyState) -> Plan:
        planned = plan(state)
        site.downloads.served(_source(units, track))
        return planned

    monkeypatch.setattr(policy_module, "plan", served_while_planning)
    evaluation = policy.evaluate()

    assert (evaluation.removed, _stored(units)) == (0, {_source(units, track)})


def test_a_download_that_failed_is_tried_again_a_day_later_not_sooner(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    alice: Account,
) -> None:
    [track] = _tracks(site, 1, video="BVrefused")
    _keep(site, alice, [track])
    policy.evaluate()
    _failed(site, _source(units, track))

    soon = policy.evaluate()
    clock.advance(RETRY_AFTER)
    later = policy.evaluate()

    assert (soon.shortfalls, soon.started) == ({track: Shortfall.FAILING}, 0)
    assert later.started == 1


def test_a_login_saved_after_it_failed_on_one_tries_again_at_once(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    alice: Account,
) -> None:
    [track] = _tracks(site, 1, video="BVSignedIn")
    _keep(site, alice, [track])
    policy.evaluate()
    _failed(site, _source(units, track))
    clock.advance(timedelta(minutes=1))

    site.linked.save(alice, "bilibili", COOKIES)

    _downloaded(site, policy, units, [track])


def _old_cache_copy(site: Site, clock: FakeClock) -> Path:
    """Write a 5-byte cache copy last served more than a day ago."""
    copy = site.data_dir / CACHE_FOLDER / "7-v1.flac"
    copy.parent.mkdir(parents=True, exist_ok=True)
    copy.write_bytes(b"audio")
    old = (clock.now - REST - timedelta(hours=1)).timestamp()
    os.utime(copy, (old, old))
    return copy


def test_a_cache_copy_untouched_for_a_day_goes_before_any_download(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
) -> None:
    [track] = _tracks(site, 1)
    _keep(site, alice, [track])
    _downloaded(site, policy, units, [track])
    _keep(site, alice, [track], keep=False)
    clock.advance(REST + timedelta(hours=1))
    copy = _old_cache_copy(site, clock)
    one_file = site.saved_file(_source(units, track)).stat().st_size

    _limit(settings, alice, one_file)
    evaluation = policy.evaluate()

    assert (evaluation.removed, copy.exists(), _stored(units)) == (
        1,
        False,
        {_source(units, track)},
    )


def test_a_download_kept_until_yesterday_stays_a_day_after_it_was_last_wanted(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    settings: SettingsService,
    alice: Account,
) -> None:
    [track] = _tracks(site, 1)
    _keep(site, alice, [track])
    _downloaded(site, policy, units, [track])
    clock.advance(timedelta(hours=30))
    policy.evaluate()
    _keep(site, alice, [track], keep=False)
    clock.advance(timedelta(hours=23))

    _limit(settings, alice, 0)
    evaluation = policy.evaluate()

    assert (evaluation.removed, _stored(units)) == (0, {_source(units, track)})


def test_a_kept_smart_playlist_downloads_what_its_rules_match_for_its_owner(
    site: Site, policy: PolicyService, units: sessionmaker[Session], alice: Account, bob: Account
) -> None:
    alices, bobs = _tracks(site, 2)
    site.catalog.set_favorite(alice.id, alices, favorite=True)
    site.catalog.set_favorite(bob.id, bobs, favorite=True)
    favorites = Rules(Match.ALL, (Favorite(value=True),))

    site.catalog.put_playlist(alice.id, NEWER, "Favorites", rules=favorites, keep_downloaded=True)
    evaluation = policy.evaluate()

    assert evaluation.started == 1
    _downloaded(site, policy, units, [alices])
    assert _stored(units) == {_source(units, alices)}


def test_the_storage_report_counts_what_each_account_keeps(
    site: Site, policy: PolicyService, units: sessionmaker[Session], alice: Account, bob: Account
) -> None:
    shared, bobs = _tracks(site, 2)
    _keep(site, alice, [shared])
    _downloaded(site, policy, units, [shared])
    site.catalog.put_playlist(bob.id, NEWER, "Bob's", [shared, bobs], keep_downloaded=True)
    size = site.saved_file(_source(units, shared)).stat().st_size

    storage = policy.storage(bob)

    assert (storage.limit, storage.downloads, storage.wanted) == (None, size, size + SONG_ESTIMATE)
    assert storage.wanted_by_account == {alice.id: size, bob.id: size + SONG_ESTIMATE}


def test_an_admin_previews_another_limit_without_anything_removed(
    site: Site,
    policy: PolicyService,
    units: sessionmaker[Session],
    clock: FakeClock,
    alice: Account,
    bob: Account,
) -> None:
    [track] = _tracks(site, 1)
    _keep(site, alice, [track])
    _downloaded(site, policy, units, [track])
    _keep(site, alice, [track], keep=False)
    clock.advance(REST + timedelta(hours=1))
    size = site.saved_file(_source(units, track)).stat().st_size

    preview = policy.storage(alice, preview_limit=0).preview

    assert preview is not None
    assert preview.removals == (Remove(_source(units, track), size),)
    assert _stored(units) == {_source(units, track)}
    with pytest.raises(ForbiddenError):
        policy.storage(bob, preview_limit=0)


def test_a_request_is_evaluated_on_a_thread_of_the_policy_service(
    site: Site, units: sessionmaker[Session], clock: FakeClock, alice: Account
) -> None:
    policy = PolicyService(
        units, clock, site.downloads, site.plugins, site.data_dir, delay=timedelta(0)
    )
    [track] = _tracks(site, 1)
    policy.start()
    try:
        _until(lambda: policy.storage(alice).last is not None, "never evaluated at start")
        _keep(site, alice, [track])

        policy.request("catalog")

        source_id = _source(units, track)
        _until(
            lambda: site.jobs.latest(DOWNLOAD_KIND, download_target(source_id)) is not None,
            "never evaluated the request",
        )
    finally:
        policy.stop()


def _until(holds: Callable[[], bool], what: str) -> None:
    ends = time.monotonic() + WAIT
    while not holds():
        assert time.monotonic() < ends, f"The policy {what}."
        time.sleep(0.05)


def test_a_kept_song_downloads_the_file_it_is_inside(
    site: Site,
    policy: PolicyService,
    songs: SongsService,
    units: sessionmaker[Session],
    alice: Account,
) -> None:
    [album] = _tracks(site, 1)
    split = songs.save(
        album, [SongRow(None, ListedSong(0, "Intro")), SongRow(None, ListedSong(60_000, "Outro"))]
    )

    _keep(site, alice, [split.songs[1].track_id])

    _downloaded(site, policy, units, [album])
