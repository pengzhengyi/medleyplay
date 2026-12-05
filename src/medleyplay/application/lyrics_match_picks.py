"""Validate and confirm the exact Auto-Match picks named at save."""

from collections.abc import Callable, Collection
from dataclasses import dataclass
from datetime import datetime
from typing import Final

from sqlalchemy.orm import Session

from medleyplay.application.lyrics import record_lyrics
from medleyplay.application.lyrics_match_state import MATCH_CHOOSE, MATCH_FIND, match_target
from medleyplay.application.lyrics_search import validate_match_in
from medleyplay.domain.catalog import TrackId
from medleyplay.domain.errors import ConflictError
from medleyplay.domain.jobs import JobId, JobState
from medleyplay.domain.lyrics import LyricsOrigin
from medleyplay.persistence.schema import JobRow, LyricsSearchRow, SegmentRow, SourceRow
from medleyplay.plugin_api import LyricsOption
from medleyplay.programs.find_lyrics import ChooseLyricsJob, FindLyricsJob

PICK_CHANGED: Final = "A lyric pick or its song changed. Review the current picks and save again."


@dataclass(frozen=True)
class ArtistPicks:
    """The artist who started Auto-Match and a check for current song membership."""

    artist_id: str
    includes: Callable[[TrackId], bool]


type PickScope = TrackId | Callable[[TrackId], bool] | ArtistPicks


@dataclass(frozen=True)
class ReadyPick:
    """A checked lyrics pick in the caller's write transaction."""

    search: LyricsSearchRow
    option: LyricsOption

    def confirm(self, db: Session, now: datetime) -> TrackId:
        """Keep this site's lyrics and mark the pick confirmed."""
        track_id = TrackId(self.search.track_id)
        record_lyrics(
            db,
            track_id,
            LyricsOrigin(self.option.provider.value),
            self.option.text,
            now,
            instrumental=self.option.instrumental,
        )
        self.search.match_confirmed = True
        return track_id


def ready_picks(
    db: Session, scope: PickScope, choice_ids: Collection[JobId]
) -> tuple[ReadyPick, ...]:
    """Require each choice to be the pending pick of an unchanged song in scope."""
    return tuple(_ready_pick(db, scope, job_id) for job_id in dict.fromkeys(choice_ids))


def _ready_pick(db: Session, scope: PickScope, job_id: JobId) -> ReadyPick:
    choice = db.get(JobRow, job_id)
    if choice is None or choice.kind != MATCH_CHOOSE or choice.state != JobState.SUCCEEDED:
        raise ConflictError(PICK_CHANGED)
    asked = ChooseLyricsJob.model_validate(choice.request)
    search = db.get(LyricsSearchRow, asked.track_id)
    root = None if asked.search_job is None else db.get(JobRow, asked.search_job)
    if (
        search is None
        or search.match_choice_job_id != job_id
        or search.match_confirmed
        or root is None
        or root.kind != MATCH_FIND
        or root.state != JobState.SUCCEEDED
        or root.target != choice.target
        or choice.target != match_target(TrackId(asked.track_id))
    ):
        raise ConflictError(PICK_CHANGED)
    request = FindLyricsJob.model_validate(root.request)
    if request.track_id != asked.track_id or not _in_scope(db, request, scope):
        raise ConflictError(PICK_CHANGED)
    try:
        option = validate_match_in(db, request, asked, search)
    except ConflictError as error:
        raise ConflictError(PICK_CHANGED) from error
    return ReadyPick(search, option)


def _in_scope(db: Session, search: FindLyricsJob, scope: PickScope) -> bool:
    if isinstance(scope, ArtistPicks):
        return (
            search.recording is not None
            and search.match_artist_id == scope.artist_id
            and scope.includes(TrackId(search.track_id))
        )
    if not isinstance(scope, int):
        return search.recording is not None and scope(TrackId(search.track_id))
    segment = None if search.match is None else db.get(SegmentRow, search.match.segment_id)
    source = None if segment is None else db.get(SourceRow, segment.album_source_id)
    return source is not None and source.track_id == scope
