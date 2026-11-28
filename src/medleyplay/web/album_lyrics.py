"""Start, review, and save Auto-Match for the saved songs of an album page."""

from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query, Response, status
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from medleyplay.application.album_lyrics_scope import NamedLyricsAlbum
from medleyplay.application.lyrics_match import MatchStatus
from medleyplay.domain.catalog import TrackId
from medleyplay.domain.errors import ConflictError
from medleyplay.domain.jobs import JobId
from medleyplay.domain.video_text import MAX_SONGS
from medleyplay.plugin_api import LyricsInterfaceLanguage, LyricsOption
from medleyplay.web.deps import EventsDep, LyricsMatchDep, SignedInAccount
from medleyplay.web.ids import RowId

router = APIRouter(prefix="/api/albums/lyrics-match", tags=["lyrics"])


def _album(
    album: Annotated[str, Query(min_length=1, max_length=512)],
    artist: Annotated[str, Query(max_length=512)],
) -> NamedLyricsAlbum:
    return NamedLyricsAlbum(album, artist)


type _Album = Annotated[NamedLyricsAlbum, Depends(_album)]


class AlbumMatchIn(BaseModel):
    """The account and songs shown, and whether the listener pressed Start matching."""

    model_config = ConfigDict(extra="forbid")

    account_id: RowId
    songs: Annotated[list[RowId], Field(max_length=MAX_SONGS)]
    confirmed: StrictBool


class AlbumPicksIn(BaseModel):
    """The exact ready choices the listener confirmed."""

    model_config = ConfigDict(extra="forbid")

    picks: Annotated[list[RowId], Field(min_length=1)]


def matching_language(accept_language: str | None) -> LyricsInterfaceLanguage | None:
    """Accept only the interface languages the lyrics chooser recognizes."""
    match accept_language:
        case "en":
            return "en"
        case "zh-Hans":
            return "zh-Hans"
        case _:
            return None


@router.get("")
def album_status(
    album: _Album, me: SignedInAccount, service: LyricsMatchDep, response: Response
) -> tuple[MatchStatus, ...]:
    """Read the saved album's Auto-Match outcomes."""
    response.headers["Cache-Control"] = "private, no-store"
    return service.album_status(me, album)


@router.post("", status_code=status.HTTP_202_ACCEPTED)
def start_album_match(
    album: _Album,
    body: AlbumMatchIn,
    me: SignedInAccount,
    service: LyricsMatchDep,
    accept_language: Annotated[str | None, Header()] = None,
) -> tuple[MatchStatus, ...]:
    """Start missing lyrics for the entire displayed roster, with the listener's consent."""
    if body.account_id != me.id:
        message = "The account changed. Reopen Match lyrics to continue."
        raise ConflictError(message)
    return service.start_album(
        me,
        album,
        [TrackId(track_id) for track_id in body.songs],
        confirmed=body.confirmed,
        interface_language=matching_language(accept_language),
    )


@router.put("")
def save_album_picks(
    album: _Album,
    body: AlbumPicksIn,
    _: SignedInAccount,
    service: LyricsMatchDep,
    events: EventsDep,
) -> tuple[TrackId, ...]:
    """Save these ready choices together and announce changes after commit."""
    saved = service.save_album(album, [JobId(pick) for pick in body.picks])
    events.publish_lyrics_saved(saved)
    return saved


@router.get("/picks/{pick}")
def review_album_pick(
    album: _Album, pick: RowId, _: SignedInAccount, service: LyricsMatchDep, response: Response
) -> LyricsOption:
    """Read the exact pending lyrics to review without starting another search."""
    response.headers["Cache-Control"] = "private, no-store"
    return service.album_pick(album, JobId(pick))
