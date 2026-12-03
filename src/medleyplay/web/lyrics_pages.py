"""Start, review, and save Auto-Match for album and artist pages."""

from typing import Annotated

from fastapi import APIRouter, Depends, Header, Path, Query, Response, status
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from medleyplay.application.lyrics_match import ArtistLyricsStatus, LyricsMatchService, MatchStatus
from medleyplay.application.lyrics_page_scope import LyricsPage, NamedLyricsAlbum, NamedLyricsArtist
from medleyplay.domain.accounts import Account
from medleyplay.domain.catalog import TrackId
from medleyplay.domain.errors import ConflictError
from medleyplay.domain.jobs import JobId
from medleyplay.domain.video_text import MAX_SONGS
from medleyplay.plugin_api import LyricsInterfaceLanguage, LyricsOption
from medleyplay.web.deps import EventsDep, LyricsMatchDep, SignedInAccount
from medleyplay.web.ids import RowId

album_router = APIRouter(prefix="/api/albums/lyrics-match", tags=["lyrics"])
artist_router = APIRouter(prefix="/api/artists/{artist_id}/lyrics-match", tags=["lyrics"])


def _album(
    album: Annotated[str, Query(min_length=1, max_length=512)],
    artist: Annotated[str, Query(max_length=512)],
) -> NamedLyricsAlbum:
    return NamedLyricsAlbum(album, artist)


type _Album = Annotated[NamedLyricsAlbum, Depends(_album)]
type _ArtistId = Annotated[str, Path(min_length=1, max_length=64)]


class PageMatchIn(BaseModel):
    """The account and songs shown, and whether the listener pressed Start matching."""

    model_config = ConfigDict(extra="forbid")

    account_id: RowId
    songs: Annotated[list[RowId], Field(max_length=MAX_SONGS)]
    confirmed: StrictBool


class PagePicksIn(BaseModel):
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


@album_router.get("")
def album_status(
    album: _Album, me: SignedInAccount, service: LyricsMatchDep, response: Response
) -> tuple[MatchStatus, ...]:
    """Read the saved album's Auto-Match outcomes."""
    response.headers["Cache-Control"] = "private, no-store"
    return service.album_status(me, album)


@album_router.post("", status_code=status.HTTP_202_ACCEPTED)
def start_album_match(
    album: _Album,
    body: PageMatchIn,
    me: SignedInAccount,
    service: LyricsMatchDep,
    accept_language: Annotated[str | None, Header()] = None,
) -> tuple[MatchStatus, ...]:
    """Start missing lyrics for the entire displayed roster, with the listener's consent."""
    return _start_match(album, body, me, service, accept_language)


@album_router.put("")
def save_album_picks(
    album: _Album,
    body: PagePicksIn,
    _: SignedInAccount,
    service: LyricsMatchDep,
    events: EventsDep,
) -> tuple[TrackId, ...]:
    """Save these ready choices together and announce changes after commit."""
    saved = service.save_album(album, [JobId(pick) for pick in body.picks])
    events.publish_lyrics_saved(saved)
    return saved


@album_router.get("/picks/{pick}")
def review_album_pick(
    album: _Album, pick: RowId, _: SignedInAccount, service: LyricsMatchDep, response: Response
) -> LyricsOption:
    """Read the exact pending lyrics to review without starting another search."""
    response.headers["Cache-Control"] = "private, no-store"
    return service.album_pick(album, JobId(pick))


@artist_router.get("")
def artist_status(
    artist_id: _ArtistId, me: SignedInAccount, service: LyricsMatchDep, response: Response
) -> ArtistLyricsStatus:
    """Read the artist's roster and outcomes without starting a lyrics search."""
    response.headers["Cache-Control"] = "private, no-store"
    return service.artist_status(me, NamedLyricsArtist(artist_id))


@artist_router.post("", status_code=status.HTTP_202_ACCEPTED)
def start_artist_match(
    artist_id: _ArtistId,
    body: PageMatchIn,
    me: SignedInAccount,
    service: LyricsMatchDep,
    accept_language: Annotated[str | None, Header()] = None,
) -> tuple[MatchStatus, ...]:
    """Start Auto-Match only for the artist roster the listener explicitly confirmed."""
    return _start_match(NamedLyricsArtist(artist_id), body, me, service, accept_language)


@artist_router.put("")
def save_artist_picks(
    artist_id: _ArtistId,
    body: PagePicksIn,
    _: SignedInAccount,
    service: LyricsMatchDep,
    events: EventsDep,
) -> tuple[TrackId, ...]:
    """Save these ready picks from this artist and announce changes after commit."""
    saved = service.save_page(NamedLyricsArtist(artist_id), [JobId(pick) for pick in body.picks])
    events.publish_lyrics_saved(saved)
    return saved


@artist_router.get("/picks/{pick}")
def review_artist_pick(
    artist_id: _ArtistId,
    pick: RowId,
    _: SignedInAccount,
    service: LyricsMatchDep,
    response: Response,
) -> LyricsOption:
    """Read a pending pick started for this artist's current songs."""
    response.headers["Cache-Control"] = "private, no-store"
    return service.page_pick(NamedLyricsArtist(artist_id), JobId(pick))


def _start_match(
    page: LyricsPage,
    body: PageMatchIn,
    me: Account,
    service: LyricsMatchService,
    accept_language: str | None,
) -> tuple[MatchStatus, ...]:
    if body.account_id != me.id:
        message = "The account changed. Reopen Match lyrics to continue."
        raise ConflictError(message)
    return service.start_page(
        me,
        page,
        [TrackId(track_id) for track_id in body.songs],
        confirmed=body.confirmed,
        interface_language=matching_language(accept_language),
    )
