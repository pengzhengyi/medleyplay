"""Auto-Match jobs find and stage lyrics picks for unchanged saved songs."""

from collections.abc import Collection, Sequence
from dataclasses import dataclass, replace
from functools import partial
from itertools import batched
from typing import Final, Literal

from pydantic import Field
from sqlalchemy import func, select, tuple_
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application import Clock
from medleyplay.application.details import songs_of
from medleyplay.application.enrichment import ENRICH_KIND, enrich_target
from medleyplay.application.jobs import JobCompletion, JobService, queue_job_in, to_job
from medleyplay.application.lyrics_match_picks import (
    PICK_CHANGED,
    ArtistPicks,
    PickScope,
    ready_picks,
)
from medleyplay.application.lyrics_match_state import (
    LYRICS_CHANGED,
    MATCH_CHOOSE,
    MATCH_FIND,
    MATCH_KINDS,
    active_match,
    discard_pending_pick,
    match_target,
)
from medleyplay.application.lyrics_page_scope import LyricsPage, NamedLyricsAlbum, NamedLyricsArtist
from medleyplay.application.lyrics_recordings import recording_of
from medleyplay.application.lyrics_search import (
    CHOOSE_LYRICS_KIND,
    FIND_LYRICS_KIND,
    ChooseLyricsKind,
    FindLyricsKind,
    LyricsSearchKinds,
    choice_request,
    choose_lyrics_target,
    find_lyrics_target,
    require_empty,
    require_match_providers,
    require_matching,
    require_same_search,
    store_choice,
    store_search,
    validate_match_in,
)
from medleyplay.application.plugins import PluginService
from medleyplay.application.preferences import read_preferences
from medleyplay.application.settings import read_settings
from medleyplay.domain.accounts import Account
from medleyplay.domain.catalog import TrackId
from medleyplay.domain.enrichers import LYRICS
from medleyplay.domain.errors import ConflictError, InvalidInputError, NotFoundError
from medleyplay.domain.jobs import ACTIVE_STATES, Job, JobId, JobState, failure_shown_to
from medleyplay.domain.lyrics import LyricsOrigin
from medleyplay.domain.video_text import MAX_SONGS
from medleyplay.persistence.schema import (
    JobRow,
    LyricsSearchRow,
    SegmentRow,
    TrackLyricsRow,
    TrackRow,
)
from medleyplay.plugin_api import MAX_NAME, LyricsInterfaceLanguage, LyricsOption, LyricsProvider
from medleyplay.programs.find_lyrics import (
    ChooseLyricsJob,
    ChosenLyricsResult,
    FindLyricsJob,
    FoundLyricsResult,
    MatchSong,
)

SKIPPED: Final = "match_skipped"
CHANGED: Final = "The saved song changed. Nothing was saved."
TRY_AGAIN: Final = "Start Auto-Match again from Songs."

type MatchState = Literal[
    "searching", "choosing", "waiting", "ready", "saved", "selected", "skipped", "failed"
]


class MatchSongInput(MatchSong):
    """The saved song and its row as they appear in Songs when Auto-Match is requested."""

    track_id: int = Field(ge=1)


@dataclass(frozen=True)
class MatchStatus:
    """A song's Auto-Match outcome, or why no Job was queued for it."""

    track_id: TrackId
    job_id: JobId | None
    state: MatchState
    note: str = ""
    previous_job_id: JobId | None = None
    """For a submission skip, the newest run that already existed when it was returned."""
    choice_job_id: JobId | None = None
    """The exact ready pick the listener may confirm."""


@dataclass(frozen=True)
class ArtistLyricsSong:
    """A saved song in the artist roster shown for confirmation."""

    id: TrackId
    title: str


@dataclass(frozen=True)
class ArtistLyricsStatus:
    """The artist's roster and any Auto-Match outcomes."""

    songs: tuple[ArtistLyricsSong, ...]
    matches: tuple[MatchStatus, ...]


@dataclass(frozen=True)
class _Start:
    sites: tuple[LyricsProvider, ...]
    language: LyricsInterfaceLanguage | None
    artist_id: str | None = None


def lyrics_match_kinds(
    clock: Clock, search: LyricsSearchKinds, plugins: PluginService
) -> LyricsSearchKinds:
    """Use the existing programs and lanes, with completions that advance Auto-Match."""
    choose = replace(
        search.choose,
        name=MATCH_CHOOSE,
        complete=partial(_choose, clock=clock, plugins=plugins),
        on_submit=None,
        retry_refused=TRY_AGAIN,
    )
    find = replace(
        search.find,
        name=MATCH_FIND,
        complete=partial(_find, choose=choose, clock=clock, plugins=plugins),
        on_submit=None,
        retry_refused=TRY_AGAIN,
    )
    return LyricsSearchKinds(find, choose)


class LyricsMatchService:
    """Queue and read Auto-Match for saved songs."""

    def __init__(
        self,
        units: sessionmaker[Session],
        plugins: PluginService,
        jobs: JobService,
        kind: FindLyricsKind,
        clock: Clock,
    ) -> None:
        """Create the service over the database and the server's Job Runner."""
        self._units, self._plugins, self._jobs, self._kind = units, plugins, jobs, kind
        self._clock = clock

    def start(
        self,
        caller: Account,
        album: TrackId,
        songs: Sequence[MatchSongInput],
        *,
        interface_language: LyricsInterfaceLanguage | None = None,
    ) -> tuple[MatchStatus, ...]:
        """Accept each distinct song once; do not attach to an incompatible active Job."""
        asked: dict[int, MatchSongInput] = {}
        for song in songs:
            previous = asked.setdefault(song.track_id, song)
            if previous != song:
                message = "Each song can have only one saved row for Auto-Match."
                raise InvalidInputError(message)
        queued: list[JobId] = []
        with self._units.begin() as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            require_matching(db, self._jobs, self._plugins)
            if db.get(TrackRow, album) is None:
                message = "There is no such album."
                raise NotFoundError(message)
            saved = {row.track_id: row for row in songs_of(db, album)}
            sites = _sites(db)
            results = tuple(
                self._start_song(
                    db, caller, song, saved.get(song.track_id), sites, queued, interface_language
                )
                for song in asked.values()
            )
        self._jobs.announce_queued(*queued)
        return results

    def start_album(
        self,
        caller: Account,
        album: NamedLyricsAlbum,
        displayed: Collection[TrackId],
        *,
        confirmed: bool = True,
        interface_language: LyricsInterfaceLanguage | None = None,
    ) -> tuple[MatchStatus, ...]:
        """Check consent and the complete roster before starting a named album's missing lyrics."""
        return self.start_page(
            caller, album, displayed, confirmed=confirmed, interface_language=interface_language
        )

    def start_page(
        self,
        caller: Account,
        page: LyricsPage,
        displayed: Collection[TrackId],
        *,
        confirmed: bool,
        interface_language: LyricsInterfaceLanguage | None = None,
    ) -> tuple[MatchStatus, ...]:
        """Check consent and the exact roster before queuing any match for the page."""
        queued: list[JobId] = []
        with self._units.begin() as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            artist = page if isinstance(page, NamedLyricsArtist) else None
            if not confirmed and (
                artist is not None
                or read_preferences(db, caller.id).lyrics_match_confirmation != "direct"
            ):
                message = "Confirm before starting Auto-Match."
                raise ConflictError(message)
            members = page.songs(db)
            _require_roster(displayed, members.keys(), artist=artist is not None)
            scope = (
                members.__contains__
                if artist is None
                else ArtistPicks(artist.id, members.__contains__)
            )
            shown = _page_results(db, caller, members, scope, online=self._jobs.online())
            start = _Start(
                _sites(db), interface_language, artist.id if artist is not None else None
            )
            results = tuple(
                self._start_page_song(
                    db, caller, track, segment, shown.get(track_id), start, queued
                )
                for track_id, (track, segment) in members.items()
            )
        self._jobs.announce_queued(*queued)
        return results

    def album_status(self, viewer: Account, album: NamedLyricsAlbum) -> tuple[MatchStatus, ...]:
        """Read a named album's existing lyrics and Auto-Match outcomes without starting work."""
        with self._units() as db:
            members = album.songs(db)
            return tuple(
                _page_results(
                    db, viewer, members, members.__contains__, online=self._jobs.online()
                ).values()
            )

    def artist_status(self, viewer: Account, artist: NamedLyricsArtist) -> ArtistLyricsStatus:
        """Read the artist's current roster and outcomes without starting work."""
        with self._units() as db:
            db.connection().exec_driver_sql("BEGIN")
            members = artist.songs(db)
            matches = _page_results(
                db,
                viewer,
                members,
                ArtistPicks(artist.id, members.__contains__),
                online=self._jobs.online(),
            )
            return ArtistLyricsStatus(
                tuple(
                    ArtistLyricsSong(track_id, track.title)
                    for track_id, (track, _) in members.items()
                ),
                tuple(matches.values()),
            )

    def save_album(self, album: NamedLyricsAlbum, picks: Collection[JobId]) -> tuple[TrackId, ...]:
        """Save exactly these valid picks together for the album."""
        return self.save_page(album, picks)

    def save_page(self, page: LyricsPage, picks: Collection[JobId]) -> tuple[TrackId, ...]:
        """Save only valid picks, after checking their current scope in the write transaction."""
        with self._units.begin() as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            ready = ready_picks(db, _page_pick_scope(db, page), picks)
            return tuple(pick.confirm(db, self._clock()) for pick in ready)

    def album_pick(self, album: NamedLyricsAlbum, pick: JobId) -> LyricsOption:
        """Read the exact pending choice for review in the album."""
        return self.page_pick(album, pick)

    def page_pick(self, page: LyricsPage, pick: JobId) -> LyricsOption:
        """Read the exact pending choice for review, without starting a search."""
        with self._units() as db:
            db.connection().exec_driver_sql("BEGIN")
            (ready,) = ready_picks(db, _page_pick_scope(db, page), (pick,))
            return ready.option

    def _start_page_song(
        self,
        db: Session,
        caller: Account,
        track: TrackRow,
        segment: SegmentRow | None,
        shown: MatchStatus | None,
        start: _Start,
        queued: list[JobId],
    ) -> MatchStatus:
        track_id = TrackId(track.id)
        if shown is not None and shown.state not in {"searching", "choosing", "waiting"}:
            return shown
        if _other_lyrics_job(db, track_id):
            return _submission_skip(db, track_id, "The song's lyrics are already being looked up.")
        try:
            match = _match_song(segment)
            request = _recording_request(db, track, segment, match, start)
        except ConflictError as error:
            return _submission_skip(db, track_id, str(error))
        if (active := active_match(db, track_id)) is not None:
            return _active_status(db, caller, request, active, online=self._jobs.online())
        if shown is not None:
            return shown
        if not queued:
            require_matching(db, self._jobs, self._plugins)
        return self._submit_request(db, caller, request, queued)

    def _start_song(
        self,
        db: Session,
        caller: Account,
        song: MatchSongInput,
        segment: SegmentRow | None,
        sites: tuple[LyricsProvider, ...],
        queued: list[JobId],
        interface_language: LyricsInterfaceLanguage | None,
    ) -> MatchStatus:
        track_id = TrackId(song.track_id)
        try:
            request = _request(db, song, segment, sites, interface_language)
        except ConflictError as error:
            return _submission_skip(db, track_id, str(error))
        if (active := active_match(db, track_id)) is not None:
            return _active_status(db, caller, request, active, online=True)
        if _other_lyrics_job(db, track_id):
            note = "The song's lyrics are already being looked up."
            return _submission_skip(db, track_id, note)
        return self._submit_request(db, caller, request, queued)

    def _submit_request(
        self, db: Session, caller: Account, request: FindLyricsJob, queued: list[JobId]
    ) -> MatchStatus:
        track_id = TrackId(request.track_id)
        job, inserted = self._jobs.submit_in(
            db,
            self._kind,
            match_target(track_id),
            request,
            caller.id,
        )
        if inserted:
            discard_pending_pick(db, track_id)
            queued.append(job.id)
        return MatchStatus(track_id, job.id, "searching")

    def status(self, viewer: Account, album: TrackId) -> tuple[MatchStatus, ...]:
        """Read manual lyrics selections and the remaining songs' Auto-Match outcomes."""
        with self._units() as db:
            if db.get(TrackRow, album) is None:
                message = "There is no such album."
                raise NotFoundError(message)
            songs = songs_of(db, album)
            selected = set(
                db.scalars(
                    select(TrackLyricsRow.track_id).where(
                        TrackLyricsRow.track_id.in_(song.track_id for song in songs),
                        TrackLyricsRow.origin == LyricsOrigin.HOUSEHOLD,
                        ~TrackLyricsRow.dismissed,
                    )
                )
            )
            latest = _latest_matches(db, [TrackId(song.track_id) for song in songs])
            shown: list[MatchStatus] = []
            online = self._jobs.online()
            for song in songs:
                track_id = TrackId(song.track_id)
                if track_id in selected:
                    shown.append(MatchStatus(track_id, None, "selected"))
                    continue
                row = latest.get(match_target(track_id))
                if row is not None and _is_for_segment(db, row, song.id):
                    status = _status(viewer, track_id, row, online=online)
                    shown.append(
                        _pick_status(db, album, row, status) if status.state == "ready" else status
                    )
            return tuple(shown)


def _request(
    db: Session,
    song: MatchSongInput,
    segment: SegmentRow | None,
    sites: tuple[LyricsProvider, ...],
    interface_language: LyricsInterfaceLanguage | None,
) -> FindLyricsJob:
    track = db.get(TrackRow, song.track_id)
    if track is None or segment is None or segment.id != song.segment_id:
        raise ConflictError(CHANGED)
    saved = MatchSong.model_validate(song.model_dump(exclude={"track_id"}))
    return _recording_request(db, track, segment, saved, _Start(sites, interface_language))


def _recording_request(
    db: Session,
    track: TrackRow,
    segment: SegmentRow | None,
    match: MatchSong | None,
    start: _Start,
) -> FindLyricsJob:
    title, artist = track.title.strip(), track.artist.strip()
    if not title or len(title) > MAX_NAME or len(artist) > MAX_NAME:
        message = "The song needs a title and a supported title and artist length."
        raise ConflictError(message)
    recording = recording_of(db, track, segment)
    if recording is None:
        message = "The song has no saved audio source."
        raise ConflictError(message)
    request = FindLyricsJob(
        track_id=track.id,
        title=title,
        artist=artist,
        duration_ms=track.duration_ms,
        sites=start.sites,
        match=match,
        match_album=track.album,
        match_artist_id=start.artist_id,
        interface_language=start.language,
        recording=recording,
    )
    require_same_search(db, track, request)
    require_empty(db, TrackId(track.id))
    return request


def _match_song(segment: SegmentRow | None) -> MatchSong | None:
    if segment is None:
        return None
    if not segment.title or len(segment.title) > MAX_NAME or len(segment.artist) > MAX_NAME:
        message = "The song needs a title and a supported title and artist length."
        raise ConflictError(message)
    return MatchSong(
        segment_id=segment.id, start_ms=segment.start_ms, title=segment.title, artist=segment.artist
    )


def _same_request(running: FindLyricsJob, request: FindLyricsJob) -> bool:
    if request.match_artist_id is None and running.match_artist_id is not None:
        running = running.model_copy(update={"match_artist_id": None})
    if running.recording is None and running.match is not None:
        return running == request.model_copy(update={"recording": None})
    return running == request


def _active_status(
    db: Session,
    caller: Account,
    request: FindLyricsJob,
    active: JobRow,
    *,
    online: bool,
) -> MatchStatus:
    track_id = TrackId(request.track_id)
    if (root := _search_row(db, active)) is not None:
        running = FindLyricsJob.model_validate(root.request)
        if _same_request(running, request):
            return _status(caller, track_id, active, online=online)
        if _same_request(
            running.model_copy(update={"interface_language": request.interface_language}), request
        ):
            return _submission_skip(
                db, track_id, "Auto-Match is already using a different interface language."
            )
    return _submission_skip(
        db, track_id, "Auto-Match is working on an earlier version of this song."
    )


def _sites(db: Session) -> tuple[LyricsProvider, ...]:
    return tuple(LyricsProvider(site.value) for site in read_settings(db).lyrics_sites)


def _require_roster(
    displayed: Collection[TrackId], members: Collection[TrackId], *, artist: bool
) -> None:
    if len(members) > MAX_SONGS:
        message = (
            f"An artist can have at most {MAX_SONGS} songs to Auto-Match. Match by album instead."
            if artist
            else f"An album can have at most {MAX_SONGS} songs to Auto-Match."
        )
        raise ConflictError(message)
    if set(displayed) != set(members) or (artist and len(displayed) != len(members)):
        message = (
            "The artist's songs changed. Reopen Match lyrics to see the current songs."
            if artist
            else "The album's songs changed. Reopen Match lyrics to see the current songs."
        )
        raise ConflictError(message)
    if not members:
        message = (
            "There are no saved songs by this artist." if artist else "Split into songs first."
        )
        raise ConflictError(message)


def _page_pick_scope(db: Session, page: LyricsPage) -> PickScope:
    includes = page.membership(db)
    return ArtistPicks(page.id, includes) if isinstance(page, NamedLyricsArtist) else includes


def _latest_matches(db: Session, members: Collection[TrackId]) -> dict[str, JobRow]:
    return {
        row.target: row
        for batch in batched(members, 500, strict=False)
        for row in _latest_batch(db, batch)
    }


def _latest_batch(db: Session, members: Collection[TrackId]) -> Sequence[JobRow]:
    ids = (
        select(func.max(JobRow.id))
        .where(
            JobRow.kind.in_(MATCH_KINDS),
            JobRow.target.in_(match_target(track_id) for track_id in members),
        )
        .group_by(JobRow.target)
    )
    return db.scalars(select(JobRow).where(JobRow.id.in_(ids))).all()


def _page_results(
    db: Session,
    viewer: Account,
    members: dict[TrackId, tuple[TrackRow, SegmentRow | None]],
    scope: PickScope,
    *,
    online: bool,
) -> dict[TrackId, MatchStatus]:
    latest = _latest_matches(db, members.keys())
    lyrics = [
        row
        for batch in batched(members, 500, strict=False)
        for row in db.execute(
            select(TrackLyricsRow.track_id, TrackLyricsRow.dismissed).where(
                TrackLyricsRow.track_id.in_(batch)
            )
        )
    ]
    with_lyrics = {track_id for track_id, _ in lyrics}
    shown_lyrics = {track_id for track_id, dismissed in lyrics if not dismissed}
    results: dict[TrackId, MatchStatus] = {}
    for track_id, (track, _) in members.items():
        row = latest.get(match_target(track_id))
        shown = (
            None if row is None else _page_job_status(db, viewer, track, row, scope, online=online)
        )
        if track_id in with_lyrics and (shown is None or shown.state != "saved"):
            shown = (
                MatchStatus(track_id, None, "selected")
                if track_id in shown_lyrics
                else MatchStatus(
                    track_id,
                    None,
                    "skipped",
                    "Skipped: this song already has lyrics or a dismissed suggestion.",
                )
            )
        if shown is not None:
            results[track_id] = shown
    return results


def _page_job_status(
    db: Session,
    viewer: Account,
    track: TrackRow,
    row: JobRow,
    scope: PickScope,
    *,
    online: bool,
) -> MatchStatus:
    status = _status(viewer, TrackId(track.id), row, online=online)
    root = _search_row(db, row)
    if root is None:
        return replace(status, state="skipped", note=CHANGED)
    request = FindLyricsJob.model_validate(root.request)
    try:
        require_same_search(db, track, request)
    except ConflictError:
        return replace(status, state="skipped", note=CHANGED)
    if (
        isinstance(scope, ArtistPicks)
        and scope.artist_id != request.match_artist_id
        and status.state in {"ready", "searching", "choosing", "waiting"}
    ):
        note = (
            "Review this lyric pick where Auto-Match started."
            if status.state == "ready"
            else "Auto-Match is already running for this song in another view."
        )
        return replace(status, state="skipped", note=note)
    if status.state != "ready":
        return status
    search = db.get(LyricsSearchRow, track.id)
    if request.recording is None and search is not None and not search.match_confirmed:
        return replace(status, state="skipped", note="Review this older Auto-Match pick in Songs.")
    return _pick_status(db, scope, row, status)


def _other_lyrics_job(db: Session, track_id: TrackId) -> bool:
    return (
        db.scalar(
            select(JobRow.id)
            .where(
                JobRow.state.in_(ACTIVE_STATES),
                tuple_(JobRow.kind, JobRow.target).in_(
                    (
                        (FIND_LYRICS_KIND, find_lyrics_target(track_id)),
                        (CHOOSE_LYRICS_KIND, choose_lyrics_target(track_id)),
                        (ENRICH_KIND, enrich_target(track_id, LYRICS.name)),
                    )
                ),
            )
            .limit(1)
        )
        is not None
    )


def _search_row(db: Session, row: JobRow) -> JobRow | None:
    if row.kind == MATCH_FIND:
        return row
    previous = ChooseLyricsJob.model_validate(row.request).search_job
    return None if previous is None else db.get(JobRow, previous)


def _submission_skip(db: Session, track_id: TrackId, note: str) -> MatchStatus:
    previous = db.scalar(
        select(func.max(JobRow.id)).where(
            JobRow.kind == MATCH_FIND, JobRow.target == match_target(track_id)
        )
    )
    return MatchStatus(
        track_id,
        None,
        "skipped",
        note,
        previous_job_id=None if previous is None else JobId(previous),
    )


def _is_for_segment(db: Session, row: JobRow, segment_id: int) -> bool:
    root = _search_row(db, row)
    if root is None:
        return False
    saved = FindLyricsJob.model_validate(root.request).match
    return saved is not None and saved.segment_id == segment_id


def _status(viewer: Account, track_id: TrackId, row: JobRow, *, online: bool) -> MatchStatus:
    job = to_job(row)
    if job.kind == MATCH_CHOOSE:
        search_job = ChooseLyricsJob.model_validate(row.request).search_job
        job_id = job.id if search_job is None else JobId(search_job)
    else:
        job_id = job.id
    if job.state.is_active:
        if not online or job.state is JobState.WAITING:
            return MatchStatus(track_id, job_id, "waiting")
        return MatchStatus(track_id, job_id, "searching" if job.kind == MATCH_FIND else "choosing")
    if job.kind == MATCH_CHOOSE and job.state is JobState.SUCCEEDED:
        return MatchStatus(track_id, job_id, "ready")
    if job.failure_kind == SKIPPED:
        return MatchStatus(track_id, job_id, "skipped", job.failure_message)
    if job.state is JobState.CANCELLED:
        note = (
            "The lyrics or their search changed. Nothing was saved."
            if job.failure_kind == LYRICS_CHANGED
            else "Auto-Match was cancelled."
        )
        return MatchStatus(track_id, job_id, "skipped", note)
    return MatchStatus(track_id, job_id, "failed", failure_shown_to(job, viewer))


def _pick_status(db: Session, scope: PickScope, choice: JobRow, status: MatchStatus) -> MatchStatus:
    search = db.get(LyricsSearchRow, status.track_id)
    if search is None or search.match_choice_job_id != choice.id:
        return replace(status, state="skipped", note="No pending lyric pick.")
    if search.match_confirmed:
        return replace(status, state="saved")
    try:
        ready_picks(db, scope, (JobId(choice.id),))
    except ConflictError:
        return replace(status, state="skipped", note=PICK_CHANGED)
    return replace(status, choice_job_id=JobId(choice.id))


def _eligible(db: Session, request: FindLyricsJob) -> TrackRow:
    track_id = TrackId(request.track_id)
    track = db.get(TrackRow, track_id)
    if track is None:
        raise ConflictError(CHANGED)
    if request.match_artist_id is not None:
        artist = NamedLyricsArtist(request.match_artist_id)
        if not artist.membership(db)(track_id):
            raise ConflictError(CHANGED)
    require_same_search(db, track, request)
    require_empty(db, track_id)
    return track


def _skipped(message: str) -> JobCompletion:
    return JobCompletion(failure=(SKIPPED, message))


def _find(
    db: Session,
    job: Job,
    found: FoundLyricsResult,
    *,
    choose: ChooseLyricsKind,
    clock: Clock,
    plugins: PluginService,
) -> JobCompletion:
    request = FindLyricsJob.model_validate(db.get_one(JobRow, job.id).request)
    try:
        track = _eligible(db, request)
        require_match_providers(db, plugins)
    except ConflictError as error:
        return _skipped(str(error))
    if (found.track_id, found.title, found.artist) != (track.id, request.title, request.artist):
        return _skipped(CHANGED)
    row = store_search(db, found, clock)
    if row is None or not found.options:
        return _skipped("No candidates found.")
    next_job = queue_job_in(
        db,
        choose,
        job.target,
        choice_request(
            track, row, found.options, job.id, interface_language=request.interface_language
        ),
        job.requested_by,
        clock,
    )
    return JobCompletion(queued=(next_job.id,))


def _choose(
    db: Session, job: Job, chosen: ChosenLyricsResult, *, clock: Clock, plugins: PluginService
) -> JobCompletion | None:
    current = db.get_one(JobRow, job.id)
    asked = ChooseLyricsJob.model_validate(current.request)
    root = _search_row(db, current)
    row = db.get(LyricsSearchRow, asked.track_id)
    if (
        root is None
        or root.kind != MATCH_FIND
        or root.target != job.target
        or root.state != JobState.SUCCEEDED
        or row is None
        or row.track_id != chosen.track_id
    ):
        return _skipped(CHANGED)
    request = FindLyricsJob.model_validate(root.request)
    try:
        _eligible(db, request)
        require_match_providers(db, plugins)
        at = store_choice(db, row, chosen, clock)
        if at is None:
            return _skipped(CHANGED)
        if chosen.option is None:
            return _skipped("No clear match.")
        validate_match_in(db, request, asked, row)
        row.match_choice_job_id = job.id
        row.match_confirmed = False
    except (ConflictError, InvalidInputError) as error:
        return _skipped(str(error))
    return None
