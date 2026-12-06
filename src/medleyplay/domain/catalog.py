"""The catalog: Tracks, the Sources their audio comes from, and each Account's view of them."""

import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Final, NewType

from medleyplay.domain.community import CommunityRating
from medleyplay.domain.details import Kind, KindReason
from medleyplay.domain.errors import InvalidInputError
from medleyplay.domain.jobs import JobId
from medleyplay.domain.rules import Favorite, Match, Rules, fold

TrackId = NewType("TrackId", int)
SourceId = NewType("SourceId", int)
PlaylistId = NewType("PlaylistId", uuid.UUID)

MIN_RATING: Final = 1
MAX_RATING: Final = 5
MAX_PLAYLIST_NAME_LENGTH: Final = 128
MAX_PLAYLIST_LENGTH: Final = 10_000
MAX_FAVORITE_NAME_LENGTH: Final = 512


class Builtin(StrEnum):
    """A Playlist the server keeps for every Account, which can't be edited or deleted."""

    FAVORITES = "favorites"


FAVORITES_NAME: Final = "Favorites"
FAVORITES_RULES: Final = Rules(Match.ALL, (Favorite(value=True),))
"""The rules of Favorites: the Tracks the Account marked as a favorite."""


class SourceState(StrEnum):
    """Whether a Source's audio can be played now."""

    OK = "ok"
    MISSING = "missing"
    UNAVAILABLE = "unavailable"
    CANT_PLAY = "cant_play"


class Availability(StrEnum):
    """Whether a Track can play now, best first."""

    OK = "ok"
    OFFLINE = "offline"
    """Its file is in a Library whose drive is unplugged."""
    WAITING_ONLINE = "waiting_online"
    """Its audio must be downloaded, and the Mode is Offline."""
    UNAVAILABLE = "unavailable"
    MISSING = "missing"
    CANT_PLAY = "cant_play"


_RANK: Final = {availability: rank for rank, availability in enumerate(Availability)}
_OF_STATE: Final = {
    SourceState.OK: Availability.OK,
    SourceState.UNAVAILABLE: Availability.UNAVAILABLE,
    SourceState.MISSING: Availability.MISSING,
    SourceState.CANT_PLAY: Availability.CANT_PLAY,
}


def source_availability(state: SourceState, *, online: bool) -> Availability:
    """Return whether a Source can play, given whether the place holding it is online."""
    found = _OF_STATE[state]
    return Availability.OFFLINE if found is Availability.OK and not online else found


def track_availability(sources: Iterable[Availability]) -> Availability:
    """Return the best availability of a Track's Sources; a Track without any is missing."""
    return min(sources, key=_RANK.__getitem__, default=Availability.MISSING)


@dataclass(frozen=True)
class SourceKey:
    """The natural key of a Source: its kind and its canonical locator for that kind.

    Two links to the same audio canonicalize to one key, so adding either one finds
    the same Source:

    ```text
    kind="bilibili"  locator="BV1Xx41117Tz/p1"
    kind="library"   locator="3/Albums/Blue/01 Intro.flac"
    ```
    """

    kind: str
    locator: str

    def __post_init__(self) -> None:
        """Refuse an empty kind or locator."""
        if not self.kind or not self.locator:
            message = f"A Source key needs a kind and a locator, got {self!r}."
            raise InvalidInputError(message)


@dataclass(frozen=True)
class TrackDetails:
    """What a Source says about the music in it."""

    title: str
    artist: str = ""
    album: str = ""
    album_artist: str = ""
    duration_ms: int | None = None
    track_number: int | None = None
    disc_number: int | None = None
    year: int | None = None
    genre: str = ""
    cover: str | None = None
    """The cover shown, by name, if any."""


@dataclass(frozen=True)
class Track:
    """A piece of music, with the signed-in Account's own favorite, rating, and plays."""

    id: TrackId
    details: TrackDetails
    added_at: datetime
    favorite: bool
    rating: int | None
    play_count: int
    last_played_at: datetime | None
    availability: Availability
    downloaded: bool = False
    """Whether the server keeps a Download for the Track's audio."""
    download_failed: bool = False
    """Whether the Track has no Download, and the last Job downloading it failed."""
    download_failure_job_id: JobId | None = None
    """The failed download Job, if its failure has not been dismissed from Downloaded."""
    download_dismissed: bool = False
    site: str | None = None
    """The kind of the site Source the Track is downloaded from, such as `bilibili`."""
    joined: bool = False
    video: str | None = None
    """The page of the video the Track's audio came from, such as a Bilibili video's, if known."""
    segment_of: TrackId | None = None
    segment_start_ms: int | None = None
    """The album file this Track is a song of, if it is one."""
    split: bool = False
    """Whether this Track's file is split into songs, which then stand for it."""
    kind: Kind = Kind.SONG
    """Whether the Track is a song or a whole album, named or worked out from its file."""
    kind_reason: KindReason = KindReason.LENGTH
    """Why the Track is its kind, such as a guess from its length."""
    community: CommunityRating | None = None
    """What listeners on another site rated the song or its album; it only shows."""
    album_rating: int | None = None
    """The Account's rating of the Track's album, which stands for `rating` when that is unset."""
    artists: tuple[str, ...] = ()
    """The artists its artist names, as written: each one, if the name was split, or the name."""
    artist_ids: tuple[str, ...] = ()
    """The id of the Library's artist each of `artists` is bound to, in the same order."""
    has_lyrics: bool = False
    """Whether this song, or every song of this split album, has readable selected lyrics."""
    downloaded_at: datetime | None = None
    """When the server saved its newest Download, including audio shared with its album."""


@dataclass(frozen=True)
class Playlist:
    """An Account's named, ordered list of Tracks; a Track may appear more than once.

    A smart playlist has `rules`, and its Tracks are the ones they match now,
    newest added first. Stored rules the server can't read leave it with no
    rules and no Tracks, and `unreadable` saying why. A `builtin` Playlist is one
    the server keeps, such as Favorites.
    """

    id: PlaylistId
    name: str
    track_ids: tuple[TrackId, ...]
    updated_at: datetime
    rules: Rules | None = None
    keep_downloaded: bool = False
    unreadable: str = ""
    builtin: Builtin | None = None


def check_rating(rating: int | None) -> None:
    """Refuse a rating outside 1-5 stars; `None` clears the rating."""
    if rating is not None and not MIN_RATING <= rating <= MAX_RATING:
        message = f"A rating is {MIN_RATING}-{MAX_RATING} stars, got {rating}."
        raise InvalidInputError(message)


def parse_playlist_name(raw: str) -> str:
    """Return a Playlist name without surrounding spaces."""
    candidate = raw.strip()
    if not 1 <= len(candidate) <= MAX_PLAYLIST_NAME_LENGTH:
        message = f"A Playlist name must be 1-{MAX_PLAYLIST_NAME_LENGTH} characters."
        raise InvalidInputError(message)
    return candidate


def check_playlist_length(track_ids: tuple[TrackId, ...]) -> None:
    """Refuse a Playlist longer than the household could plausibly build."""
    if len(track_ids) > MAX_PLAYLIST_LENGTH:
        message = f"A Playlist holds at most {MAX_PLAYLIST_LENGTH} entries."
        raise InvalidInputError(message)


@dataclass(frozen=True)
class FavoriteAlbum:
    """An album an Account favorited, under its album artist, or its artist when blank."""

    artist: str
    name: str


@dataclass(frozen=True)
class Favorites:
    """The artists an Account favorited, by the ids of the Library's artists, and its albums.

    Albums are kept by the names they were favorited under; the client matches them to
    its albums, so a name that no longer matches stays until it is unfavorited.
    """

    artists: tuple[str, ...]
    albums: tuple[FavoriteAlbum, ...]


def favorite_name(raw: str, *, what: str, blank: bool = False) -> tuple[str, str]:
    """Return a favorite's name without surrounding spaces, and the key it is kept under.

    The key is the name folded as rules compare text, so a name differing only in
    case or width is the same favorite. A blank name is refused unless `blank`.
    """
    name = raw.strip()
    if (name == "" and not blank) or len(name) > MAX_FAVORITE_NAME_LENGTH:
        message = f"{what} must be 1-{MAX_FAVORITE_NAME_LENGTH} characters."
        raise InvalidInputError(message)
    return name, fold(name)
