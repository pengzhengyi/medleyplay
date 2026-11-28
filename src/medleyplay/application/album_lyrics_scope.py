"""Determine the saved song membership of an album page."""

import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from itertools import batched
from typing import Final

from sqlalchemy import Select, select
from sqlalchemy.orm import Session

from medleyplay.application.catalog import dismissed_download_tracks
from medleyplay.application.settings import read_settings
from medleyplay.domain.catalog import TrackId
from medleyplay.domain.details import Kind, kind_of
from medleyplay.persistence.schema import SegmentRow, SourceRow, TrackRow

_KATAKANA: Final = str.maketrans({code: code - 0x60 for code in range(ord("ァ"), ord("ヶ") + 1)})


@dataclass(frozen=True)
class NamedLyricsAlbum:
    """An album page identified by its displayed album name and artist."""

    name: str
    artist: str

    def songs(self, db: Session) -> dict[TrackId, tuple[TrackRow, SegmentRow | None]]:
        """Return the album's songs, without whole album files or split parents."""
        if not self.name:
            return {}
        key = self._key()
        dismissed = dismissed_download_tracks(db)
        limit = read_settings(db).album_from_ms
        candidates = db.execute(
            select(TrackRow.id, TrackRow.album, TrackRow.album_artist, TrackRow.artist)
            .where(TrackRow.album != "")
            .order_by(TrackRow.id)
        )
        ids = (
            track_id
            for track_id, album, album_artist, artist in candidates
            if track_id not in dismissed and (_fold(album), _fold(album_artist or artist)) == key
        )
        members: dict[TrackId, tuple[TrackRow, SegmentRow | None]] = {}
        for batch in batched(ids, 500, strict=False):
            rows = db.execute(_songs().where(TrackRow.id.in_(batch)).order_by(TrackRow.id))
            members.update(
                (TrackId(track.id), (track, segment))
                for track, segment in rows
                if _is_song(track, segment, limit)
            )
        return members

    def membership(self, db: Session) -> Callable[[TrackId], bool]:
        """Check selected songs against the current album in the caller's transaction."""
        key = self._key()
        dismissed = dismissed_download_tracks(db)
        limit = read_settings(db).album_from_ms

        def includes(track_id: TrackId) -> bool:
            if not self.name or track_id in dismissed:
                return False
            row = db.execute(_songs().where(TrackRow.id == track_id)).one_or_none()
            if row is None:
                return False
            track, segment = row
            return (_fold(track.album), _fold(track.album_artist or track.artist)) == key and (
                _is_song(track, segment, limit)
            )

        return includes

    def _key(self) -> tuple[str, str]:
        return _fold(self.name), _fold(self.artist)


def _songs() -> Select[TrackRow, SegmentRow]:
    split_parents = select(SourceRow.track_id).join(
        SegmentRow, SegmentRow.album_source_id == SourceRow.id
    )
    return (
        select(TrackRow, SegmentRow)
        .outerjoin(SegmentRow, SegmentRow.track_id == TrackRow.id)
        .where(TrackRow.id.not_in(split_parents))
    )


def _is_song(track: TrackRow, segment: SegmentRow | None, limit: int | None) -> bool:
    return (
        kind_of(
            None if track.kind is None else Kind(track.kind),
            duration_ms=track.duration_ms,
            segment=segment is not None,
            album_from_ms=limit,
        ).kind
        is Kind.SONG
    )


def _fold(text: str) -> str:
    return unicodedata.normalize("NFKC", text).lower().translate(_KATAKANA)
