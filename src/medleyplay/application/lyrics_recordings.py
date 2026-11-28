"""Recording identities for Auto-Match on separate files and saved split songs."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from medleyplay.application.details import split_song_end
from medleyplay.domain.catalog import SourceState
from medleyplay.domain.libraries import LIBRARY_SOURCE
from medleyplay.persistence.schema import DownloadRow, SegmentRow, SourceRow, TrackRow
from medleyplay.programs.find_lyrics import MatchRecording, RecordingDownload, RecordingSource


def recording_of(db: Session, track: TrackRow, segment: SegmentRow | None) -> MatchRecording | None:
    """Read the identity of the Track's audio, including the end of a split song."""
    where = (
        SourceRow.track_id == track.id
        if segment is None
        else SourceRow.id == segment.album_source_id
    )
    rows = db.execute(
        select(SourceRow, DownloadRow)
        .outerjoin(DownloadRow, DownloadRow.source_id == SourceRow.id)
        .where(where)
        .order_by(SourceRow.id)
    ).all()
    sources = tuple(_source(row, download) for row, download in rows)
    if not any(not each.missing for each in sources):
        return None
    end = None if segment is None else split_song_end(db, segment, rows[0][0])
    return MatchRecording(sources=sources, album_artist=track.album_artist, end_ms=end)


def _source(row: SourceRow, download: DownloadRow | None) -> RecordingSource:
    return RecordingSource(
        id=row.id,
        track_id=row.track_id,
        kind=row.kind,
        locator=row.locator,
        fingerprint=row.fingerprint,
        audio_size=_library_detail(row, "size"),
        audio_modified_ns=_library_detail(row, "modified_ns"),
        missing=row.state == SourceState.MISSING and download is None,
        download=None
        if download is None
        else RecordingDownload(
            file_name=download.file_name, size=download.size, downloaded_at=download.downloaded_at
        ),
    )


def _library_detail(row: SourceRow, key: str) -> int | None:
    value = row.details.get(key) if row.kind == LIBRARY_SOURCE else None
    return value if isinstance(value, int) else None
