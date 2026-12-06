"""The catalog API: Tracks with your favorites, ratings, and plays, and your Playlists."""

import uuid
from datetime import datetime
from typing import Annotated, Final

from fastapi import APIRouter, Query, Request, Response, status
from pydantic import AwareDatetime, BaseModel, Field, TypeAdapter

from medleyplay.application.rule_schema import RulesIn, rules_document, to_rules
from medleyplay.domain.catalog import (
    MAX_FAVORITE_NAME_LENGTH,
    MAX_PLAYLIST_LENGTH,
    MAX_RATING,
    MIN_RATING,
    Availability,
    Builtin,
    Favorites,
    Playlist,
    PlaylistId,
    Track,
    TrackId,
)
from medleyplay.domain.community import CommunityRating, RatedAs
from medleyplay.domain.details import Kind, KindReason
from medleyplay.domain.history import DEFAULT_HISTORY_LENGTH, KEPT_PLAYS, Played
from medleyplay.domain.playback import PlayId
from medleyplay.web.cached import NOT_MODIFIED
from medleyplay.web.deps import AnswersDep, CatalogDep, SignedInAccount
from medleyplay.web.ids import ArtistIdPath, RowId

router = APIRouter(prefix="/api", tags=["catalog"])


class CommunityRatingOut(BaseModel):
    """What listeners on another site rated a song, or its album, out of 5, and where."""

    source: str = Field(description="The enricher that found it, such as `musicbrainz`.")
    of: RatedAs = Field(description="Whether the song itself or its album was rated.")
    rating: float = Field(description="The mean of their stars, out of 5.")
    votes: int
    link: str = Field(description="The site's page of what was rated.")

    @classmethod
    def of_rating(cls, rating: CommunityRating) -> "CommunityRatingOut":
        """Return the API view of `rating`."""
        return cls(
            source=rating.source,
            of=rating.of,
            rating=rating.value,
            votes=rating.votes,
            link=rating.link,
        )


class TrackOut(BaseModel):
    """A Track with the signed-in Account's own state."""

    id: int
    title: str
    artist: str
    album: str
    album_artist: str
    track_number: int | None
    disc_number: int | None
    year: int | None
    genre: str
    duration_ms: int | None
    added_at: datetime
    favorite: bool
    rating: int | None
    play_count: int
    last_played_at: datetime | None
    availability: Availability
    downloaded: bool = Field(
        description="Whether the server keeps a Download for the Track's audio."
    )
    downloaded_at: datetime | None = Field(
        default=None,
        description="When the server saved its newest Download, including shared album audio.",
    )
    download_failed: bool = Field(
        description="Whether the Track has no Download, and the last Job downloading it failed."
    )
    download_failure_job_id: int | None = Field(
        description="The failed download Job if it has not been dismissed from Downloaded."
    )
    download_dismissed: bool = Field(
        description="Whether to hide this Track because its download failed and was dismissed, "
        "and it has no saved audio or Library file."
    )
    site: str | None = Field(
        description="The kind of site its audio is downloaded from, such as `bilibili`, if any."
    )
    joined: bool = Field(default=False, description="Whether this is a joined video selection.")
    video: str | None = Field(
        default=None,
        description="The page of the video the Track's audio came from, if known.",
    )
    segment_of: int | None = Field(description="The album file this Track is a song of, if any.")
    segment_start_ms: int | None = Field(
        description="Where this song starts in its album file, in milliseconds."
    )
    split: bool = Field(description="Whether this Track's file is split into songs.")
    kind: Kind = Field(description="Whether the Track is a song or a whole album in one file.")
    kind_reason: KindReason = Field(
        description="Why it is its kind: named, split, a song of a split file, or a guess."
    )
    cover: str | None = Field(description="The cover shown, served at `/api/covers/{cover}`.")
    community: CommunityRatingOut | None = Field(
        description="What listeners elsewhere rated it, if enough did; it only shows."
    )
    album_rating: int | None = Field(
        description="Your rating of its album, from an import; it stands for `rating` when unset."
    )
    artists: list[str] = Field(
        description="The artists its artist names, as written: each one if the name was split."
    )
    artist_ids: list[str] = Field(
        description="The id of the Library's artist each of `artists` is, in the same order."
    )
    has_lyrics: bool = Field(
        description="Whether this song, or every song of this split album, has readable lyrics."
    )

    @classmethod
    def of(cls, track: Track) -> "TrackOut":
        """Return the API view of `track`."""
        details = track.details
        return cls(
            id=track.id,
            title=details.title,
            artist=details.artist,
            album=details.album,
            album_artist=details.album_artist,
            track_number=details.track_number,
            disc_number=details.disc_number,
            year=details.year,
            genre=details.genre,
            duration_ms=details.duration_ms,
            added_at=track.added_at,
            favorite=track.favorite,
            rating=track.rating,
            play_count=track.play_count,
            last_played_at=track.last_played_at,
            availability=track.availability,
            downloaded=track.downloaded,
            downloaded_at=track.downloaded_at,
            download_failed=track.download_failed,
            download_failure_job_id=track.download_failure_job_id,
            download_dismissed=track.download_dismissed,
            site=track.site,
            joined=track.joined,
            video=track.video,
            segment_of=track.segment_of,
            segment_start_ms=track.segment_start_ms,
            split=track.split,
            kind=track.kind,
            kind_reason=track.kind_reason,
            cover=details.cover,
            artists=list(track.artists),
            artist_ids=list(track.artist_ids),
            has_lyrics=track.has_lyrics,
            community=None
            if track.community is None
            else CommunityRatingOut.of_rating(track.community),
            album_rating=track.album_rating,
        )


class FavoriteIn(BaseModel):
    """Whether a Track is a favorite: an absolute value, so a retry is harmless."""

    favorite: bool


class ArtistFavoriteIn(BaseModel):
    """Whether an artist is a favorite."""

    favorite: bool


class AlbumFavoriteIn(BaseModel):
    """Whether an album is a favorite, by its album artist, else its artist, maybe blank."""

    artist: str = Field(max_length=MAX_FAVORITE_NAME_LENGTH)
    name: str = Field(max_length=MAX_FAVORITE_NAME_LENGTH)
    favorite: bool


class FavoriteArtistOut(BaseModel):
    """A favorite artist, by the id of the Library's artist, as a Track's `artist_ids` names it."""

    id: str


class FavoriteAlbumOut(BaseModel):
    """A favorite album, by the names it was favorited under."""

    artist: str
    name: str


class FavoritesOut(BaseModel):
    """The artists and albums you favorited."""

    artists: list[FavoriteArtistOut]
    albums: list[FavoriteAlbumOut]

    @classmethod
    def of(cls, favorites: Favorites) -> "FavoritesOut":
        """Return `favorites` as the API sends them."""
        return cls(
            artists=[FavoriteArtistOut(id=artist_id) for artist_id in favorites.artists],
            albums=[
                FavoriteAlbumOut(artist=album.artist, name=album.name) for album in favorites.albums
            ],
        )


class RatingIn(BaseModel):
    """A rating in stars, or `null` to clear it."""

    rating: int | None = Field(ge=MIN_RATING, le=MAX_RATING)


class PlayIn(BaseModel):
    """A play of a Track, when it started, and how long it has been listened to so far.

    A time in the future is taken as now.
    """

    track_id: RowId
    played_at: AwareDatetime
    listened_ms: int | None = None


class ListenedIn(BaseModel):
    """How long a play has been listened to so far, in milliseconds."""

    listened_ms: int


class PlaylistIn(BaseModel):
    """A whole Playlist: its name, and its Tracks in order or its rules, never both."""

    name: str = Field(examples=["Morning"])
    track_ids: list[RowId] | None = Field(default=None, max_length=MAX_PLAYLIST_LENGTH)
    rules: RulesIn | None = None
    keep_downloaded: bool = False
    """Keep every Track the Playlist holds downloaded on the server."""


class KeepDownloadedIn(BaseModel):
    """Whether a Playlist keeps every Track it holds downloaded on the server."""

    keep_downloaded: bool


class PlaylistOut(BaseModel):
    """A Playlist; a smart one's Tracks are the ones its rules match now, newest added first."""

    id: uuid.UUID
    name: str
    track_ids: list[int]
    rules: dict[str, object] | None
    keep_downloaded: bool
    unreadable: str
    """Why the server can't read the Playlist's stored rules, or empty."""
    builtin: Builtin | None
    """Which Playlist the server keeps this is, such as `favorites`; it can't be edited
    or deleted, though its Keep downloaded switch changes."""
    updated_at: datetime

    @classmethod
    def of(cls, playlist: Playlist) -> "PlaylistOut":
        """Return the API view of `playlist`."""
        return cls(
            id=playlist.id,
            name=playlist.name,
            track_ids=list(playlist.track_ids),
            rules=None if playlist.rules is None else rules_document(playlist.rules),
            keep_downloaded=playlist.keep_downloaded,
            unreadable=playlist.unreadable,
            builtin=playlist.builtin,
            updated_at=playlist.updated_at,
        )


TRACKS: Final = TypeAdapter(list[TrackOut])


@router.get("/tracks", response_model=list[TrackOut], responses=NOT_MODIFIED)
def list_tracks(
    request: Request, me: SignedInAccount, catalog: CatalogDep, answers: AnswersDep
) -> Response:
    """Return every Track in the catalog, or 304 when the request holds them already."""
    # Read once, so the answer kept and what it is kept under agree.
    online = catalog.online()
    return answers.answer(
        request,
        ("tracks", me.id, online),
        lambda: [TrackOut.of(track) for track in catalog.list_tracks(me.id, online=online)],
        TRACKS,
        heavy=True,
    )


@router.get("/tracks/{track_id}")
def get_track(track_id: RowId, me: SignedInAccount, catalog: CatalogDep) -> TrackOut:
    """Return one Track."""
    return TrackOut.of(catalog.get_track(me.id, TrackId(track_id)))


@router.put("/tracks/{track_id}/favorite")
def set_favorite(
    track_id: RowId, body: FavoriteIn, me: SignedInAccount, catalog: CatalogDep
) -> TrackOut:
    """Mark or unmark a Track as your favorite."""
    track = catalog.set_favorite(me.id, TrackId(track_id), favorite=body.favorite)
    return TrackOut.of(track)


@router.get("/favorites")
def get_favorites(me: SignedInAccount, catalog: CatalogDep) -> FavoritesOut:
    """Return the artists and albums you favorited."""
    return FavoritesOut.of(catalog.favorites(me.id))


@router.put("/favorites/artists/{artist_id}")
def set_artist_favorite(
    artist_id: ArtistIdPath,
    body: ArtistFavoriteIn,
    me: SignedInAccount,
    catalog: CatalogDep,
) -> FavoritesOut:
    """Mark or unmark one of the Library's artists as your favorite; 404 for no such artist."""
    catalog.set_artist_favorite(me.id, artist_id, favorite=body.favorite)
    return FavoritesOut.of(catalog.favorites(me.id))


@router.put("/albums/favorite")
def set_album_favorite(
    body: AlbumFavoriteIn, me: SignedInAccount, catalog: CatalogDep
) -> FavoritesOut:
    """Mark or unmark an album as your favorite, and return your favorites."""
    catalog.set_album_favorite(me.id, body.artist, body.name, favorite=body.favorite)
    return FavoritesOut.of(catalog.favorites(me.id))


@router.put("/tracks/{track_id}/rating")
def set_rating(
    track_id: RowId, body: RatingIn, me: SignedInAccount, catalog: CatalogDep
) -> TrackOut:
    """Rate a Track 1-5 stars, or clear your rating."""
    return TrackOut.of(catalog.set_rating(me.id, TrackId(track_id), body.rating))


@router.put("/plays/{play_id}")
def record_play(
    play_id: uuid.UUID, body: PlayIn, me: SignedInAccount, catalog: CatalogDep
) -> TrackOut:
    """Record a play under an id you choose; sending it again changes nothing."""
    track = catalog.record_play(
        me.id, PlayId(play_id), TrackId(body.track_id), body.played_at, body.listened_ms
    )
    return TrackOut.of(track)


@router.put("/plays/{play_id}/listened", status_code=status.HTTP_204_NO_CONTENT)
def note_listened(
    play_id: uuid.UUID, body: ListenedIn, me: SignedInAccount, catalog: CatalogDep
) -> None:
    """Note how long one of your plays has been listened to; the longest time sent stays."""
    catalog.note_listened(me.id, PlayId(play_id), body.listened_ms)


class PlayedOut(BaseModel):
    """A play in your History: its id, its Track, and when it was played."""

    id: uuid.UUID
    track_id: int
    played_at: datetime

    @classmethod
    def of(cls, played: Played) -> "PlayedOut":
        """Return the API view of `played`."""
        return cls(id=played.play_id, track_id=played.track_id, played_at=played.played_at)


@router.get("/plays")
def list_history(
    me: SignedInAccount,
    catalog: CatalogDep,
    limit: Annotated[int, Query(ge=1, le=KEPT_PLAYS)] = DEFAULT_HISTORY_LENGTH,
) -> list[PlayedOut]:
    """Return your History: up to `limit` of your plays since you last cleared it, newest first."""
    return [PlayedOut.of(played) for played in catalog.history(me.id, limit=limit)]


class PlayCountOut(BaseModel):
    """How often you played a Track over a period, and how long you listened.

    `listened_ms` adds up the `timed_plays` whose time was measured.
    """

    track_id: int
    plays: int
    listened_ms: int
    timed_plays: int


@router.get("/plays/counts")
def list_play_counts(
    me: SignedInAccount, catalog: CatalogDep, days: int | None = None
) -> list[PlayCountOut]:
    """Return how often and how long you played each Track, over 7 or 30 `days` or all time.

    The last days count your plays, cleared ones too; all time, your play counts.
    """
    counts = catalog.play_counts(me.id, days=days)
    return [
        PlayCountOut(
            track_id=track_id,
            plays=count.plays,
            listened_ms=count.listened_ms,
            timed_plays=count.timed_plays,
        )
        for track_id, count in counts.items()
    ]


@router.delete("/plays", status_code=status.HTTP_204_NO_CONTENT)
def clear_history(me: SignedInAccount, catalog: CatalogDep) -> None:
    """Clear your History; each play still counts once in the play counts."""
    catalog.clear_history(me.id)


@router.get("/playlists")
def list_playlists(me: SignedInAccount, catalog: CatalogDep) -> list[PlaylistOut]:
    """Return your Playlists."""
    return [PlaylistOut.of(playlist) for playlist in catalog.list_playlists(me.id)]


@router.get("/playlists/{playlist_id}")
def get_playlist(playlist_id: uuid.UUID, me: SignedInAccount, catalog: CatalogDep) -> PlaylistOut:
    """Return one of your Playlists."""
    return PlaylistOut.of(catalog.get_playlist(me.id, PlaylistId(playlist_id)))


@router.put("/playlists/{playlist_id}")
def put_playlist(
    playlist_id: uuid.UUID,
    body: PlaylistIn,
    response: Response,
    me: SignedInAccount,
    catalog: CatalogDep,
) -> PlaylistOut:
    """Create or replace a Playlist under an id you choose; 201 when new, 200 when replaced."""
    track_ids = None if body.track_ids is None else [TrackId(i) for i in body.track_ids]
    if track_ids is None and body.rules is None:
        track_ids = []
    playlist, created = catalog.put_playlist(
        me.id,
        PlaylistId(playlist_id),
        body.name,
        track_ids,
        rules=None if body.rules is None else to_rules(body.rules),
        keep_downloaded=body.keep_downloaded,
    )
    response.status_code = status.HTTP_201_CREATED if created else status.HTTP_200_OK
    return PlaylistOut.of(playlist)


@router.put("/playlists/{playlist_id}/keep_downloaded")
def put_keep_downloaded(
    playlist_id: uuid.UUID, body: KeepDownloadedIn, me: SignedInAccount, catalog: CatalogDep
) -> PlaylistOut:
    """Switch whether one of your Playlists keeps its Tracks downloaded; Favorites' too."""
    playlist = catalog.set_keep_downloaded(
        me.id, PlaylistId(playlist_id), keep=body.keep_downloaded
    )
    return PlaylistOut.of(playlist)


@router.delete("/playlists/{playlist_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_playlist(playlist_id: uuid.UUID, me: SignedInAccount, catalog: CatalogDep) -> None:
    """Delete one of your Playlists; deleting it twice is fine."""
    catalog.delete_playlist(me.id, PlaylistId(playlist_id))
