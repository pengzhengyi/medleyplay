"""Check the Library membership before and after correcting an album name."""

import unicodedata
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from typing import Final

from sqlalchemy import select
from sqlalchemy.orm import Session

from medleyplay.domain.catalog import TrackId
from medleyplay.domain.details import Field, Value
from medleyplay.domain.errors import ConflictError, InvalidInputError
from medleyplay.persistence.schema import SegmentRow, SourceRow, TrackRow

_KATAKANA: Final = str.maketrans({code: code - 0x60 for code in range(0x30A1, 0x30F7)})

type AlbumKey = tuple[str, str]
type Albums = dict[TrackId, AlbumKey]


def _fold(text: str) -> str:
    return unicodedata.normalize("NFKC", text).lower().translate(_KATAKANA)


def _album_key(artist: str, name: str) -> AlbumKey:
    return _fold(artist), _fold(name)


def _albums(db: Session, split: set[TrackId]) -> Albums:
    rows = db.execute(select(TrackRow.id, TrackRow.album_artist, TrackRow.artist, TrackRow.album))
    return {
        TrackId(track): _album_key(album_artist or artist, album)
        for track, album_artist, artist, album in rows
        if track not in split
    }


def _members(albums: Albums, key: AlbumKey) -> set[TrackId]:
    return {track for track, group in albums.items() if group == key}


@dataclass(frozen=True)
class AlbumCorrection:
    """Identify the album to correct, such as a compilation named 春風 by Various Artists."""

    artist: str
    name: str
    members: frozenset[TrackId]
    field: Field
    file: bool

    def check_source(
        self, db: Session, ids: Collection[TrackId], values: Mapping[Field, Value | None]
    ) -> "CheckedAlbumCorrection":
        """Confirm the source name, its visible tracks, and which tracks should be edited."""
        destination = values.get(self.field)
        if not isinstance(destination, str) or not destination or destination == self.name:
            message = "A name correction needs a different, nonempty name."
            raise InvalidInputError(message)
        if self.field is Field.TITLE and (not self.file or Field.ALBUM in values):
            message = "A title can replace an album name only when the file has no album tag."
            raise InvalidInputError(message)
        rows = db.execute(
            select(SegmentRow.track_id, SourceRow.track_id).join(
                SourceRow, SourceRow.id == SegmentRow.album_source_id
            )
        )
        locations = {TrackId(song): TrackId(parent) for song, parent in rows}
        split = set(locations.values())
        albums = _albums(db, split)
        original = _album_key(self.artist, self.name)
        delegates = self.members & locations.keys()
        outside: set[TrackId] = set()
        unnamed_file = False
        if self.file:
            file = db.get(TrackRow, next(iter(ids))) if len(ids) == 1 else None
            if file is None or file.id in locations or not self._names_file(file, original):
                raise _stale()
            children = {song for song, parent in locations.items() if parent == file.id}
            if not self.members <= (children or {TrackId(file.id)}):
                raise _stale()
            unnamed_file = not children and self.field is Field.TITLE
            outside = children - self.members
        elif self.members != set(ids) or delegates:
            raise _stale()
        if self.members != _members(albums, (original[0], "") if unnamed_file else original):
            raise _stale()
        return CheckedAlbumCorrection(
            self.members, _fold(destination), split, albums, outside, unnamed_file
        )

    def _names_file(self, file: TrackRow, original: AlbumKey) -> bool:
        field = Field.ALBUM if file.album else Field.TITLE
        return self.field is field and original == _album_key(
            file.album_artist or file.artist, file.album or file.title
        )


@dataclass(frozen=True)
class CheckedAlbumCorrection:
    """The source membership and the destination name a correction must keep."""

    members: frozenset[TrackId]
    destination: str
    split: set[TrackId]
    before: Albums
    outside: set[TrackId]
    unnamed_file: bool

    def check_destination(self, db: Session) -> None:
        """Require one renamed group without merging it or changing another group."""
        albums = _albums(db, self.split)
        wanted = "" if self.unnamed_file else self.destination
        if any(albums.get(track) != self.before[track] for track in self.outside):
            message = "This name correction would change another album from the same file."
            raise ConflictError(message)
        groups = {albums[track] for track in self.members}
        if len(groups) != 1 or next(iter(groups))[1] != wanted:
            message = "The songs could not move together to the corrected album name."
            raise ConflictError(message)
        if _members(albums, next(iter(groups))) != self.members:
            message = "Another album by that artist already uses the corrected name."
            raise ConflictError(message)


def _stale() -> ConflictError:
    return ConflictError("The album changed while it was open. Reopen it and try again.")
