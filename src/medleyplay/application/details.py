"""Writing a Track's details: each origin's values, and the shown values on the Track's row.

Everything that changes a Track's details writes through `record`,
`record_video_text`, or `set_household`, in the caller's transaction, and each
rewrites the Track's row from its values, so the row always holds what `shown`
chooses. A change to a split file's details reaches its songs, whose album fields
come from it as the `album_file` origin.
"""

from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Final, Literal

from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application import Clock
from medleyplay.application.ai import answered_by_of
from medleyplay.application.album_correction import AlbumCorrection
from medleyplay.application.settings import read_settings
from medleyplay.application.track_artists import (
    BoundArtist,
    LinkedArtist,
    Namesake,
    artists_of,
    bind,
    choose_artist,
    chosen_credits,
    chosen_tracks,
    linked_artists,
    namesakes_of,
)
from medleyplay.domain.ai import AnsweredBy
from medleyplay.domain.artist_split import Credit, checked_credits, credited_as
from medleyplay.domain.catalog import TrackId
from medleyplay.domain.details import (
    ALBUM_FIELDS,
    TEXT_FIELDS,
    Field,
    Kind,
    KindReason,
    KindShown,
    Origin,
    Shown,
    Value,
    check_values,
    field_named,
    found_value,
    kind_of,
    shown,
)
from medleyplay.domain.errors import InvalidInputError, NotFoundError
from medleyplay.domain.segments import ends_of
from medleyplay.domain.tidy import NameKind, Tidied, tidy
from medleyplay.domain.video_text import (
    Chapter,
    Reading,
    Song,
    VideoText,
    check_songs,
    read_video,
)
from medleyplay.persistence.schema import (
    AiSuggestionRow,
    SegmentRow,
    SourceRow,
    TidyKeptRow,
    TrackCreditsRow,
    TrackRow,
    TrackValueRow,
    VideoTextRow,
)

type OriginValues = dict[Origin, dict[Field, Value]]

TIDIED_FIELDS: Final = {
    NameKind.ARTIST: (Field.ARTIST, Field.ALBUM_ARTIST),
    NameKind.ALBUM: (Field.ALBUM,),
}
"""The fields whose names are tidied, by what they name."""


@dataclass(frozen=True)
class NameToTidy:
    """An artist's or album's name shown on Tracks with more than the name in it, tidied."""

    kind: NameKind
    written: str
    """The name exactly as the Tracks show it."""
    tidied: Tidied
    fields: tuple[Field, ...]
    """Where the Tracks show it: as the artist, the album artist, or both; or as the album."""
    track_ids: tuple[TrackId, ...]
    """The Tracks showing it, oldest first."""
    years_differ: int
    """How many of them show a year other than the name's, which tidying keeps."""


@dataclass(frozen=True)
class DetailsView:
    """A Track's shown values, what would show without the household's, and every origin's."""

    track_id: TrackId
    shown: dict[Field, Shown]
    found: dict[Field, Shown]
    values: OriginValues
    video_text: VideoText | None
    """The video's text the `video` values were read from, if any was."""
    kind: KindShown
    """Whether the Track is a song or an album, and why."""
    ai_answered_by: AnsweredBy | None
    """The AI model that last suggested the `ai` values, if one has."""
    artists: tuple[BoundArtist, ...]
    """The artists the Track shows as its artists, in order, each with its role."""
    artists_chosen: bool
    """Whether the household chose the Track's artists one by one."""
    linked: dict[str, LinkedArtist]
    """The MusicBrainz artist each of `artists` and `namesakes` is, by its id, for those linked."""
    namesakes: dict[str, tuple[Namesake, ...]]
    """The other artists each name of `artists` names, by the name folded, if it names several."""


@dataclass(frozen=True)
class VideoRead:
    """A Track's details once its video's text is read, and the songs that text lists."""

    details: DetailsView
    songs: tuple[Song, ...]


def record(
    db: Session, track_id: TrackId, origin: Origin, values: Mapping[Field, Value], now: datetime
) -> None:
    """Replace `origin`'s values for the Track with `values`, and rewrite its shown values.

    Each is kept as `found_value` keeps a value read from a file or a site, so
    blank text and numbers out of range are dropped.
    """
    if origin is Origin.HOUSEHOLD:
        message = "The household's values are set with set_household."
        raise ValueError(message)
    _require(db, track_id)
    found = {field: found_value(field, value) for field, value in values.items()}
    kept = {field: value for field, value in found.items() if value is not None}
    db.execute(
        delete(TrackValueRow).where(
            TrackValueRow.track_id == track_id, TrackValueRow.origin == origin
        )
    )
    db.add_all(_rows(track_id, origin, kept, now))
    db.flush()
    refresh(db, track_id, now)


def record_video_text(
    db: Session,
    track_id: TrackId,
    text: VideoText,
    came_from: Literal["household", "file", "site"],
    now: datetime,
    *,
    cover: str | None = None,
) -> Reading:
    """Keep `text` as the Track's video's text, and make what it says the `video` values.

    The video's `cover`, when it has one, is a `video` value too. Text read again
    replaces the earlier text and everything read from it, the cover included.
    """
    _require(db, track_id)
    row = db.get(VideoTextRow, track_id) or VideoTextRow(track_id=track_id)
    row.title = text.title
    row.description = text.description
    row.chapters = [
        {"start_ms": chapter.start_ms, "title": chapter.title} for chapter in text.chapters
    ]
    row.came_from = came_from
    row.recorded_at = now
    db.add(row)
    reading = read_video(text)
    values = dict(reading.values)
    if cover is not None:
        values[Field.COVER] = cover
    record(db, track_id, Origin.VIDEO, values, now)
    return reading


def record_suggested_songs(
    db: Session, track_id: TrackId, songs: Sequence[Song], now: datetime
) -> None:
    """Keep `songs` as the song list an AI model suggested for the Track, replacing the last.

    A list that is no song list, such as one song or starts that fall, leaves none.
    """
    _require(db, track_id)
    try:
        check_songs(songs)
    except InvalidInputError:
        songs = ()
    row = db.get(AiSuggestionRow, track_id)
    if not songs:
        if row is not None:
            db.delete(row)
        return
    row = row or AiSuggestionRow(track_id=track_id)
    row.songs = [
        {"start_ms": song.start_ms, "title": song.title, "artist": song.artist} for song in songs
    ]
    row.suggested_at = now
    db.add(row)


def suggested_songs_of(db: Session, track_id: TrackId) -> tuple[Song, ...]:
    """Return the song list an AI model suggested for the Track, or `()` when it suggested none."""
    row = db.get(AiSuggestionRow, track_id)
    if row is None:
        return ()
    return tuple(
        Song(int(song["start_ms"]), str(song["title"]), str(song["artist"])) for song in row.songs
    )


def forget_video_text_read_from_a_file(db: Session, track_id: TrackId, now: datetime) -> None:
    """Drop the Track's video's text and its `video` values, if the text was read from a file.

    Text the household pasted stays.
    """
    row = db.get(VideoTextRow, track_id)
    if row is not None and row.came_from == "file":
        db.delete(row)
        record(db, track_id, Origin.VIDEO, {}, now)


def video_text_of(db: Session, track_id: TrackId) -> VideoText | None:
    """Return the Track's video's text, or `None` when none was read."""
    row = db.get(VideoTextRow, track_id)
    return None if row is None else text_of_row(row)


def text_of_row(row: VideoTextRow) -> VideoText:
    """Return the video text a `video_text` row holds."""
    chapters = tuple(
        Chapter(int(chapter["start_ms"]), str(chapter["title"])) for chapter in row.chapters
    )
    return VideoText(row.title, row.description, chapters)


def video_text_was_pasted(db: Session, track_id: TrackId) -> bool:
    """Return whether the Track's video's text is one the household pasted."""
    row = db.get(VideoTextRow, track_id)
    return row is not None and row.came_from == "household"


def set_household(
    db: Session,
    track_id: TrackId,
    values: Mapping[Field, Value | None],
    now: datetime,
    *,
    replace: bool = False,
    artists: Sequence[Credit] | None = None,
) -> None:
    """Set the household's values for the Track; `None` drops one, so the next origin shows.

    With `replace`, every household value not in `values` is dropped too. A kind
    is refused for a song of a split file, and *song* for a split file.

    `artists` are the song's artists chosen one by one, in place of an `artist` value:
    the song shows them written as one name and is bound to each. The artists it
    shows already change nothing, and one main artist is just the artist. Any other
    change to the household's artist forgets the artists chosen.
    """
    track = _require(db, track_id)
    kind = values.get(Field.KIND)
    if kind is not None:
        _check_kind(db, track, Kind(str(kind)))
    values = dict(values)
    chosen = None
    if artists is not None:
        chosen = _chosen(db, track, artists)
        if chosen is not None:
            values[Field.ARTIST] = credited_as(chosen)
    before = chosen_credits(db, track_id)
    mine = (TrackValueRow.track_id == track_id) & (TrackValueRow.origin == Origin.HOUSEHOLD)
    dropped = mine if replace else mine & TrackValueRow.field.in_([str(field) for field in values])
    db.execute(delete(TrackValueRow).where(dropped))
    given = {field: value for field, value in values.items() if value is not None}
    db.add_all(_rows(track_id, Origin.HOUSEHOLD, given, now))
    if replace or Field.ARTIST in values:
        db.execute(delete(TrackCreditsRow).where(TrackCreditsRow.track_id == track_id))
    if chosen is not None and len(chosen) > 1:
        parts = [{"written": each.written, "role": str(each.role)} for each in chosen]
        db.add(TrackCreditsRow(track_id=track_id, credits=parts, chosen_at=now))
    db.flush()
    refresh(db, track_id, now)
    if chosen_credits(db, track_id) != before:
        bind(db, track)


def _chosen(db: Session, track: TrackRow, artists: Sequence[Credit]) -> tuple[Credit, ...] | None:
    """Return the artists chosen for the song, or `None` when they are the ones it shows."""
    if songs_of(db, TrackId(track.id)):
        message = "A file split into songs takes its artists from its songs; edit those."
        raise InvalidInputError(message)
    chosen = checked_credits(artists)
    shown = tuple(
        Credit(each.written, each.role) for each in artists_of(db, TrackId(track.id)).artists
    )
    return None if chosen == shown else chosen


def _check_kind(db: Session, track: TrackRow, kind: Kind) -> None:
    worked_out = kind_shown_of(db, track)
    if worked_out.reason is KindReason.SEGMENT:
        message = "A song of a split file is always a song."
        raise InvalidInputError(message)
    if worked_out.reason is KindReason.SPLIT and kind is Kind.SONG:
        message = "A file split into songs is an album. Unsplit it to call it a song."
        raise InvalidInputError(message)


def kind_shown_of(db: Session, track: TrackRow) -> KindShown:
    """Return the Track's kind, from the kind its origins name and its file, and why."""
    segment = db.scalar(select(SegmentRow.id).where(SegmentRow.track_id == track.id))
    return kind_of(
        None if track.kind is None else Kind(track.kind),
        duration_ms=track.duration_ms,
        split=bool(songs_of(db, TrackId(track.id))),
        segment=segment is not None,
        album_from_ms=read_settings(db).album_from_ms,
    )


def forget_song_kind(db: Session, track_id: TrackId) -> None:
    """Drop the household's word that the Track is a song, as a file split into songs isn't."""
    row = db.get(TrackValueRow, (track_id, Field.KIND, Origin.HOUSEHOLD))
    if row is not None and row.value == Kind.SONG:
        db.delete(row)
        db.flush()


def values_of(db: Session, track_id: TrackId) -> OriginValues:
    """Return every origin's values for the Track."""
    found: OriginValues = {}
    for row in db.scalars(select(TrackValueRow).where(TrackValueRow.track_id == track_id)):
        found.setdefault(Origin(row.origin), {})[Field(row.field)] = row.value
    return found


def refresh(db: Session, track_id: TrackId, now: datetime) -> dict[Field, Shown]:
    """Rewrite the Track's row with its shown values, and its songs' if it is split; return them."""
    track = db.get(TrackRow, track_id)
    if track is None:
        raise _no_track(track_id)
    found = shown(values_of(db, track_id))
    written = (track.artist, track.album_artist)
    for field in Field:
        value = found[field].value if field in found else None
        if field in TEXT_FIELDS:
            value = "" if value is None else value
        elif value == "":
            # The household's "no cover" over a found one: the Track shows none.
            value = None
        setattr(track, field.value, value)
    if (track.artist, track.album_artist) != written:
        bind(db, track)
    _refresh_songs(db, track, found, now)
    return found


def _refresh_songs(
    db: Session, album: TrackRow, album_shown: Mapping[Field, Shown], now: datetime
) -> None:
    # Each song's length from the file's, and its values from the file's, when they changed.
    songs = songs_of(db, TrackId(album.id))
    ends = ends_of([song.start_ms for song in songs], album.duration_ms)
    for song, end in zip(songs, ends, strict=True):
        track = db.get(TrackRow, song.track_id)
        if track is not None:
            track.duration_ms = None if end is None else end - song.start_ms
        values = album_file_values(song, album_shown)
        song_id = TrackId(song.track_id)
        if values_of(db, song_id).get(Origin.ALBUM_FILE, {}) != values:
            record(db, song_id, Origin.ALBUM_FILE, values, now)


def songs_of(db: Session, track_id: TrackId) -> list[SegmentRow]:
    """Return the songs a Track's file is split into, in order; none when it isn't split."""
    return list(
        db.scalars(
            select(SegmentRow)
            .join(SourceRow, SourceRow.id == SegmentRow.album_source_id)
            .where(SourceRow.track_id == track_id)
            .order_by(SegmentRow.position)
        )
    )


def split_song_end(db: Session, song: SegmentRow, parent: SourceRow) -> int | None:
    """Return the next song's start, or the parent file's current length."""
    next_start = db.scalar(
        select(SegmentRow.start_ms)
        .where(
            SegmentRow.album_source_id == song.album_source_id,
            SegmentRow.start_ms > song.start_ms,
        )
        .order_by(SegmentRow.start_ms)
        .limit(1)
    )
    if next_start is not None:
        return next_start
    file = db.get(TrackRow, parent.track_id)
    return None if file is None else file.duration_ms


def album_file_values(song: SegmentRow, album_file: Mapping[Field, Shown]) -> dict[Field, Value]:
    """Return what a song takes from its row, its place, and its album file's shown values.

    The album is the file's album, or its title when it names none; the album
    artist is the file's album artist, or its artist; a song with no artist of its
    own is the album artist's.
    """

    def of(field: Field) -> Value | None:
        return album_file[field].value if field in album_file else None

    album = of(Field.ALBUM) or of(Field.TITLE)
    album_artist = of(Field.ALBUM_ARTIST) or of(Field.ARTIST)
    given: dict[Field, Value | None] = {
        Field.TITLE: song.title,
        Field.ARTIST: song.artist or album_artist,
        Field.ALBUM: album,
        Field.ALBUM_ARTIST: album_artist,
        Field.TRACK_NUMBER: song.position + 1,
        Field.DISC_NUMBER: of(Field.DISC_NUMBER),
        Field.YEAR: of(Field.YEAR),
        Field.GENRE: of(Field.GENRE),
        Field.COVER: of(Field.COVER),
    }
    return {field: value for field, value in given.items() if value is not None}


class DetailsService:
    """Read a Track's details, set the household's own, and read a video's pasted text."""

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

    def details(self, track_id: TrackId) -> DetailsView:
        """Return the Track's shown values and every origin's values."""
        with self._units() as db:
            values = values_of(db, track_id)
            kind = kind_shown_of(db, _require(db, track_id))
            video_text = video_text_of(db, track_id)
            answered_by = answered_by_of(db, track_id)
            artists = artists_of(db, track_id).artists
            chosen = db.get(TrackCreditsRow, track_id) is not None
            namesakes = namesakes_of(db, track_id)
            linked = linked_artists(
                db,
                {each.artist_id for each in artists}
                | {each.artist_id for others in namesakes.values() for each in others},
            )
        found = shown(
            {origin: kept for origin, kept in values.items() if origin is not Origin.HOUSEHOLD}
        )
        return DetailsView(
            track_id,
            shown(values),
            found,
            values,
            video_text,
            kind,
            answered_by,
            artists,
            chosen,
            linked,
            namesakes,
        )

    def choose_artist(self, track_id: TrackId, written: str, artist_id: str | None) -> DetailsView:
        """Bind the song's artist written `written` to `artist_id`, one of those the name names.

        `None` binds it to another artist called so, new to the Library. Only this song
        moves, while it writes the name.
        """
        with self._units.begin() as db:
            choose_artist(db, _require(db, track_id), written, artist_id, self._clock())
        self._changed()
        return self.details(track_id)

    def read_video_text(self, track_id: TrackId, text: VideoText) -> VideoRead:
        """Read the video's text the household pasted as the Track's `video` values.

        They replace what the video said before; text with no words is refused.
        """
        if not (text.title.strip() or text.description.strip()):
            message = "Paste the video's title or its description."
            raise InvalidInputError(message)
        with self._units.begin() as db:
            reading = record_video_text(db, track_id, text, "household", self._clock())
        self._changed()
        return VideoRead(self.details(track_id), reading.songs)

    def put_household(self, track_id: TrackId, values: Mapping[str, object]) -> DetailsView:
        """Make `values` the household's values for the Track, replacing its earlier ones."""
        checked = check_values(values)
        with self._units.begin() as db:
            set_household(db, track_id, checked, self._clock(), replace=True)
        self._changed()
        return self.details(track_id)

    def set_on_many(
        self,
        track_ids: Iterable[TrackId],
        values: Mapping[str, object | None],
        *,
        artists: Sequence[Credit] | None = None,
        album_correction: AlbumCorrection | None = None,
    ) -> int:
        """Set the given household values on every Track; `None` drops one. Return the count.

        `artists` chooses one song's artists one by one, in place of its `artist`.
        Either every Track changes or none does.
        """
        given = {name: value for name, value in values.items() if value is not None}
        checked: dict[Field, Value | None] = dict(check_values(given))
        for name in set(values) - set(given):
            checked[field_named(name)] = None
        ids = list(dict.fromkeys(track_ids))
        if not ids or not (checked or artists is not None):
            message = "Choose at least one Track and one detail."
            raise InvalidInputError(message)
        if artists is not None and len(ids) != 1:
            message = "Choose the artists of one song at a time."
            raise InvalidInputError(message)
        if artists is not None and Field.ARTIST in checked:
            message = "Give the song's artists either one by one or as written, not both."
            raise InvalidInputError(message)
        now = self._clock()
        with self._units.begin() as db:
            correction = None
            if album_correction is not None:
                # SQLite's driver does not start a transaction for the initial reads.
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
                correction = album_correction.check_source(db, ids, checked)
            for track_id in ids:
                kept = checked if correction is None else _keep_release(db, track_id, checked)
                set_household(db, track_id, kept, now, artists=artists)
            if correction is not None:
                correction.check_destination(db)
        self._changed()
        return len(ids)

    def names_to_tidy(self) -> list[NameToTidy]:
        """Return each artist, album artist, or album name with more than the name in it.

        A name is offered once for each kind, with every Track that shows it, unless
        the household kept it as written; the names on the most Tracks come first.
        """
        with self._units() as db:
            kept = {(NameKind(row.kind), row.written) for row in db.scalars(select(TidyKeptRow))}
            rows = db.execute(
                select(
                    TrackRow.id,
                    TrackRow.artist,
                    TrackRow.album_artist,
                    TrackRow.album,
                    TrackRow.year,
                ).order_by(TrackRow.id)
            ).all()
            chosen = chosen_tracks(db)
        fields: dict[tuple[NameKind, str], set[Field]] = {}
        tracks: dict[tuple[NameKind, str], dict[TrackId, int | None]] = {}
        for track_id, artist, album_artist, album, year in rows:
            shown_values = {
                Field.ARTIST: artist,
                Field.ALBUM_ARTIST: album_artist,
                Field.ALBUM: album,
            }
            for kind, kind_fields in TIDIED_FIELDS.items():
                for field in kind_fields:
                    written = shown_values[field]
                    if field is Field.ARTIST and track_id in chosen:
                        # The artists chosen one by one, written as one name of ours.
                        continue
                    if written and (kind, written) not in kept:
                        fields.setdefault((kind, written), set()).add(field)
                        tracks.setdefault((kind, written), {})[TrackId(track_id)] = year
        found: list[NameToTidy] = []
        for (kind, written), years in tracks.items():
            tidied = tidy(kind, written)
            if tidied is None:
                continue
            differ = sum(
                1
                for year in years.values()
                if None not in (year, tidied.year) and year != tidied.year
            )
            shown_in = tuple(
                field for field in TIDIED_FIELDS[kind] if field in fields[kind, written]
            )
            found.append(NameToTidy(kind, written, tidied, shown_in, tuple(years), differ))
        return sorted(found, key=lambda name: (-len(name.track_ids), name.kind, name.written))

    def tidy_name(self, kind: NameKind, written: str) -> int:
        """Show the tidy form of `written` on every Track showing it; return how many show it.

        Each Track takes the name as the household's value for each field of `kind`
        showing it, and the name's year too where it shows none. A song of a split file
        showing its file's value follows the file instead. Either every Track changes
        or none does.
        """
        tidied = tidy(kind, written)
        if tidied is None:
            message = f"“{written}” has nothing to tidy."
            raise InvalidInputError(message)
        with self._units.begin() as db:
            changed = _tidy_in(db, kind, written, tidied, self._clock())
            if changed == 0:
                message = f"No Track shows “{written}” any more."
                raise NotFoundError(message)
        self._changed()
        return changed

    def tidy_names(self, names: Iterable[tuple[NameKind, str]]) -> int:
        """Tidy each of `names` as `tidy_name` does, all at once; return how many Tracks show them.

        A name with nothing to tidy, or that no Track shows any more, is passed over, as
        it may have been tidied since it was offered. Either every Track changes or none.
        """
        now = self._clock()
        changed = 0
        with self._units.begin() as db:
            for kind, written in dict.fromkeys(names):
                tidied = tidy(kind, written)
                if tidied is not None:
                    changed += _tidy_in(db, kind, written, tidied, now)
        self._changed()
        return changed

    def keep_name(self, kind: NameKind, written: str) -> None:
        """Keep `written` as it is, so it is no longer offered for tidying as a name of `kind`."""
        with self._units.begin() as db:
            if db.get(TidyKeptRow, (str(kind), written)) is None:
                db.add(TidyKeptRow(kind=str(kind), written=written, kept_at=self._clock()))
        self._changed()

    def _changed(self) -> None:
        if self._on_change is not None:
            self._on_change("catalog")


def _keep_release(
    db: Session, track: TrackId, values: Mapping[Field, Value | None]
) -> dict[Field, Value | None]:
    origins = values_of(db, track)
    before = shown(origins)
    household = origins.setdefault(Origin.HOUSEHOLD, {})
    for field, value in values.items():
        if value is None:
            household.pop(field, None)
        else:
            household[field] = value
    after = shown(origins)
    return {
        **{
            field: before[field].value
            for field in ALBUM_FIELDS - {Field.ALBUM}
            if field not in values
            and field in before
            and (field not in after or before[field].value != after[field].value)
        },
        **values,
    }


def _tidy_in(db: Session, kind: NameKind, written: str, tidied: Tidied, now: datetime) -> int:
    """Show `tidied` on every Track showing `written` as a name of `kind`; return how many change.

    A song of a split file showing its file's value follows the file instead: the file
    takes the name as its album, or as its album artist, which its songs show. A song's
    own artist in its file's song list is the song's to tidy.
    """
    showing = [getattr(TrackRow, str(field)) == written for field in TIDIED_FIELDS[kind]]
    tracks = db.scalars(select(TrackRow).where(or_(*showing)).order_by(TrackRow.id)).all()
    chosen = chosen_tracks(db)
    by_file: dict[TrackId, dict[Field, Value | None]] = {}
    changed = 0
    for track in tracks:
        origins = shown(values_of(db, TrackId(track.id)))
        values: dict[Field, Value | None] = {}
        follows = False
        for field in TIDIED_FIELDS[kind]:
            if getattr(track, str(field)) != written or (
                field is Field.ARTIST and track.id in chosen
            ):
                continue
            segment = (
                db.scalar(select(SegmentRow).where(SegmentRow.track_id == track.id))
                if origins[field].origin is Origin.ALBUM_FILE
                else None
            )
            if segment is None or (field is Field.ARTIST and segment.artist == written):
                values[field] = tidied.name
                continue
            file_id = TrackId(
                db.scalars(
                    select(SourceRow.track_id).where(SourceRow.id == segment.album_source_id)
                ).one()
            )
            held = Field.ALBUM if field is Field.ALBUM else Field.ALBUM_ARTIST
            by_file.setdefault(file_id, {})[held] = tidied.name
            follows = True
        if values:
            if track.year is None and tidied.year is not None:
                values[Field.YEAR] = tidied.year
            set_household(db, TrackId(track.id), values, now)
        if values or follows:
            changed += 1
    for file_id, values in by_file.items():
        file = _require(db, file_id)
        if file.year is None and tidied.year is not None:
            values[Field.YEAR] = tidied.year
        set_household(db, file_id, values, now)
    return changed


def _rows(
    track_id: TrackId, origin: Origin, values: Mapping[Field, Value], now: datetime
) -> list[TrackValueRow]:
    return [
        TrackValueRow(track_id=track_id, field=field, origin=origin, value=value, recorded_at=now)
        for field, value in values.items()
    ]


def _require(db: Session, track_id: TrackId) -> TrackRow:
    track = db.get(TrackRow, track_id)
    if track is None:
        raise _no_track(track_id)
    return track


def _no_track(track_id: TrackId) -> NotFoundError:
    return NotFoundError(f"No Track has the id {track_id}.")
