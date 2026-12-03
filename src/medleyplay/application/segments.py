"""Splitting a long file into its songs, each a Track playing a stretch of the file.

Saving the editor's rows keeps each song's Track by its id, so a song moved,
renamed, or retimed keeps its ratings, plays, and place in Playlists; a row left
out removes its song's Track. A song's Source has the kind `segment` and names its
album file's Source, so a song plays, and is available, as its file is.
"""

from collections.abc import Callable, Collection, Sequence
from dataclasses import dataclass, replace
from datetime import datetime

from sqlalchemy import Select, delete, select
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application import Clock
from medleyplay.application.ai import answered_by_of
from medleyplay.application.details import (
    forget_song_kind,
    refresh,
    songs_of,
    suggested_songs_of,
    video_text_of,
)
from medleyplay.application.lyrics_match_picks import ready_picks
from medleyplay.domain.ai import AnsweredBy
from medleyplay.domain.catalog import SourceId, TrackId
from medleyplay.domain.errors import ConflictError, InvalidInputError, NotFoundError
from medleyplay.domain.jobs import JobId
from medleyplay.domain.segments import (
    SEGMENT_SOURCE,
    SegmentId,
    SongRow,
    ends_of,
    needs_check,
    plan_split,
    segment_locator,
)
from medleyplay.domain.video_text import (
    ListCheck,
    Song,
    check_song_list,
    read_song_list,
    read_video,
)
from medleyplay.persistence.schema import SegmentRow, SourceRow, SplitOfferStateRow, TrackRow


@dataclass(frozen=True)
class SongView:
    """A song of a split file: its id, its Track, its stretch of the file, and its row."""

    id: SegmentId
    track_id: TrackId
    start_ms: int
    end_ms: int | None
    """Where it ends, or `None` for the last song of a file of unknown length."""
    title: str
    artist: str


@dataclass(frozen=True)
class SongsView:
    """A file's songs, whether its length changed since it was split, and the lists found."""

    track_id: TrackId
    length_ms: int | None
    needs_check: bool
    songs: tuple[SongView, ...]
    found: tuple[tuple[Song, ...], ...]
    """Song lists read from the file's video text, to start from."""
    suggested: tuple[Song, ...]
    """The song list an AI model suggested for the file, or `()`."""
    suggested_by: AnsweredBy | None
    """The AI model that last answered for the file, if one has."""
    lyrics_saved: tuple[TrackId, ...] = ()


class SongsService:
    """Read, save, and remove the songs a Track's file is split into."""

    def __init__(
        self,
        units: sessionmaker[Session],
        clock: Clock,
        on_change: Callable[[str], None] | None = None,
    ) -> None:
        """Create a service over the database `units` open, telling `on_change` of each change."""
        self._units = units
        self._clock = clock
        self._on_change = on_change

    def songs(self, track_id: TrackId) -> SongsView:
        """Return the file's songs, none when it isn't split, and the lists found for it."""
        with self._units() as db:
            album = _album_file(db, track_id)
            current = songs_of(db, track_id)
            text = video_text_of(db, track_id)
            ends = ends_of([song.start_ms for song in current], album.duration_ms)
            songs = tuple(
                SongView(
                    SegmentId(song.id),
                    TrackId(song.track_id),
                    song.start_ms,
                    end,
                    song.title,
                    song.artist,
                )
                for song, end in zip(current, ends, strict=True)
            )
            split_at = current[0].split_length_ms if current else None
            length = album.duration_ms
            suggested = suggested_songs_of(db, track_id)
            suggested_by = answered_by_of(db, track_id)
        listed = read_video(text).songs if text is not None else ()
        return SongsView(
            track_id,
            length,
            needs_check(split_at, length),
            songs,
            (listed,) if listed else (),
            suggested,
            suggested_by,
        )

    def save(
        self,
        track_id: TrackId,
        rows: Sequence[SongRow],
        known: Collection[SegmentId] | None = None,
        *,
        announce: bool = True,
        lyric_picks: Collection[JobId] = (),
    ) -> SongsView:
        """Make `rows` the file's songs: keep each by its id, add new ones, remove the rest.

        `known` is the songs the editor saw; when the file's songs are others now, the
        save is refused, so it can't remove a song nobody saw. Unless `announce`, the
        change is left for the caller to `announce` with others.
        """
        with self._units.begin() as db:
            if lyric_picks:
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
                ready_picks(db, track_id, lyric_picks)
            album = _album_file(db, track_id)
            existing = {SegmentId(song.id): song for song in songs_of(db, track_id)}
            if known is not None and set(known) != set(existing):
                message = "The songs changed since they were opened; open them again."
                raise ConflictError(message)
            plan = plan_split(existing, rows, album.duration_ms)
            if plan.removed:
                removed = [existing[gone].track_id for gone in plan.removed]
                for gone in plan.removed:
                    # Gone from the session too, so a new song can't meet its stale row.
                    db.expunge(existing[gone])
                db.execute(delete(TrackRow).where(TrackRow.id.in_(removed)))
            for song_id, place, song in plan.kept:
                _set_row(existing[song_id], place, song)
            source_id = (
                next(iter(existing.values())).album_source_id
                if existing
                else _first_source(db, track_id)
            )
            for place, song in plan.added:
                _add_song(db, album, SourceId(source_id), place, song)
            db.flush()
            self._settle(db, album)
            confirmed = tuple(
                pick.confirm(db, self._clock()) for pick in ready_picks(db, track_id, lyric_picks)
            )
        if announce:
            self._changed()
        return replace(self.songs(track_id), lyrics_saved=confirmed)

    def read_list(self, track_id: TrackId, text: str) -> tuple[Song, ...]:
        """Return the songs a list pasted for the file names, one a line, or raise.

        The `InvalidInputError` names the first line that isn't a song, or the check
        the list fails.
        """
        with self._units() as db:
            _album_file(db, track_id)
        return read_song_list(text)

    def check_list(self, track_id: TrackId, text: str) -> ListCheck:
        """Return the songs a list typed for the file names, with each line's problems.

        A song starting at or after the file's end, when its length is known, is one.
        """
        with self._units() as db:
            length_ms = _album_file(db, track_id).duration_ms
        return check_song_list(text, length_ms=length_ms)

    def unsplit(self, track_id: TrackId, known: Collection[SegmentId] | None = None) -> int:
        """Remove every song of the file, with its Track; return how many there were.

        The file is kept as one from then on: no song list is offered for it again.
        When `known` is given, remove only if it identifies all current songs.
        """
        with self._units.begin() as db:
            if known is not None:
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            _album_file(db, track_id)
            songs = songs_of(db, track_id)
            if known is not None and set(known) != {SegmentId(song.id) for song in songs}:
                message = "The songs changed since they were opened; open them again."
                raise ConflictError(message)
            removed = [song.track_id for song in songs]
            db.execute(delete(TrackRow).where(TrackRow.id.in_(removed)))
            if removed:
                keep_as_one(db, track_id, self._clock())
        if removed:
            self._changed()
        return len(removed)

    def _settle(self, db: Session, album: TrackRow) -> None:
        # The file's length now, and each song's length and details from its row and place.
        songs = songs_of(db, TrackId(album.id))
        for song in songs:
            song.split_length_ms = album.duration_ms
        if songs:
            forget_song_kind(db, TrackId(album.id))
        refresh(db, TrackId(album.id), self._clock())

    def announce(self) -> None:
        """Tell of songs saved without being announced."""
        self._changed()

    def _changed(self) -> None:
        if self._on_change is not None:
            self._on_change("catalog")


def keep_as_one(db: Session, track_id: TrackId, now: datetime) -> None:
    """Note that the household keeps the file as one, so no song list is offered for it."""
    state = db.get(SplitOfferStateRow, track_id) or SplitOfferStateRow(track_id=track_id)
    state.kept_at = now
    db.add(state)


def album_file_of(db: Session) -> dict[TrackId, TrackId]:
    """Return the album file of every song, each song's Track to its file's."""
    return {song: album for song, (album, _) in album_song_locations(db).items()}


def album_song_locations(
    db: Session, song: TrackId | None = None
) -> dict[TrackId, tuple[TrackId, int]]:
    """Return each song's album Track and start in milliseconds."""
    locations = select(SegmentRow.track_id, SourceRow.track_id, SegmentRow.start_ms).join(
        SourceRow, SourceRow.id == SegmentRow.album_source_id
    )
    rows = db.execute(locations if song is None else locations.where(SegmentRow.track_id == song))
    return {TrackId(song): (TrackId(album), start) for song, album, start in rows.all()}


def drop_songs(db: Session, source_ids: Select[tuple[int]]) -> None:
    """Remove the songs split from the Sources `source_ids` selects, with their Tracks."""
    songs = select(SegmentRow.track_id).where(SegmentRow.album_source_id.in_(source_ids))
    db.execute(delete(TrackRow).where(TrackRow.id.in_(songs)))


def _album_file(db: Session, track_id: TrackId) -> TrackRow:
    track = db.get(TrackRow, track_id)
    if track is None:
        message = f"No Track has the id {track_id}."
        raise NotFoundError(message)
    if db.scalar(select(SegmentRow.id).where(SegmentRow.track_id == track_id)) is not None:
        message = f"Track {track_id} is a song of another file; split that file instead."
        raise ConflictError(message)
    return track


def _first_source(db: Session, track_id: TrackId) -> int:
    found = db.scalar(
        select(SourceRow.id).where(SourceRow.track_id == track_id).order_by(SourceRow.id)
    )
    if found is None:
        message = f"Track {track_id} has no file to split."
        raise InvalidInputError(message)
    return found


def _set_row(row: SegmentRow, place: int, song: Song) -> None:
    row.position = place
    row.start_ms = song.start_ms
    row.title = song.title
    row.artist = song.artist


def _add_song(db: Session, album: TrackRow, source_id: SourceId, place: int, song: Song) -> None:
    # A song was added when its album file was.
    track = TrackRow(title=song.title, added_at=album.added_at)
    db.add(track)
    db.flush()
    row = SegmentRow(album_source_id=source_id, track_id=track.id)
    _set_row(row, place, song)
    db.add(row)
    db.flush()
    locator = segment_locator(source_id, SegmentId(row.id))
    db.add(SourceRow(track_id=track.id, kind=SEGMENT_SOURCE, locator=locator))
