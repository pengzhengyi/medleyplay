"""The details API: a Track's values and where each came from, and the household's own.

It also lists the artist and album names written with more than the name in them,
and tidies or keeps each one.
"""

from collections.abc import Mapping
from datetime import datetime
from typing import Annotated, Final, Literal

from fastapi import APIRouter, Request, Response, status
from pydantic import BaseModel, Field, StrictInt, StrictStr, TypeAdapter

from medleyplay.application.album_correction import AlbumCorrection
from medleyplay.application.details import DetailsView, NameToTidy, VideoRead
from medleyplay.domain.ai import AnsweredBy
from medleyplay.domain.artist_split import MAX_CREDITS, Credit, Role
from medleyplay.domain.artists import artist_key
from medleyplay.domain.catalog import TrackId
from medleyplay.domain.details import MAX_TEXT, Kind, KindReason, Origin, Shown
from medleyplay.domain.details import Field as Detail
from medleyplay.domain.tidy import NameKind
from medleyplay.domain.video_text import VideoText
from medleyplay.web.cached import NOT_MODIFIED
from medleyplay.web.deps import AnswersDep, DetailsDep, EventsDep, SignedInAccount
from medleyplay.web.ids import RowId

router = APIRouter(prefix="/api/tracks", tags=["details"])
names_router = APIRouter(prefix="/api/names-to-tidy", tags=["details"])

# Strict, so JSON `true` or `3.0` is refused rather than taken as a whole number.
type DetailValue = StrictStr | StrictInt


class ShownOut(BaseModel):
    """The value a field shows, and the origin it came from."""

    value: DetailValue
    origin: Origin


class KindOut(BaseModel):
    """Whether the Track is a song or an album, and why.

    An origin names it, its file is split, it is a song of a split file, or its
    file's length suggests it.
    """

    value: Kind
    reason: KindReason


class VideoTextIn(BaseModel):
    """A video's title and description, as the site shows them."""

    title: Annotated[StrictStr, Field(max_length=1_000)] = Field(examples=["ハチ 全专《Bremen》"])
    description: Annotated[StrictStr, Field(max_length=20_000)] = Field(
        default="", examples=["00:00 アイネクライネ\n04:12 ゴーゴー幽霊船 - ハチ"]
    )


class VideoTextOut(BaseModel):
    """The video's text the `video` values were read from."""

    title: str
    description: str


class AnsweredByOut(BaseModel):
    """The AI model that last answered for a Track, the host it was asked at, and when."""

    model: str
    host: str
    at: datetime

    @classmethod
    def of(cls, answered: AnsweredBy | None) -> "AnsweredByOut | None":
        """Return the API view of `answered`, or `None` when no model has answered."""
        if answered is None:
            return None
        return cls(model=answered.model, host=answered.host, at=answered.at)


class LinkedArtistOut(BaseModel):
    """The MusicBrainz artist one of a Track's artists is: its id, name, and photo's cover."""

    musicbrainz_id: str
    name: str
    photo: str | None


class NamesakeOut(BaseModel):
    """Another artist going by a name a Track writes: its songs and albums, and who it is."""

    artist_id: str = Field(description="The Library's own id for the artist.")
    songs: int
    albums: list[str] = Field(description="The albums most of its songs are on, up to two.")
    linked: LinkedArtistOut | None = Field(description="The MusicBrainz artist, once linked.")


class TrackArtistOut(BaseModel):
    """One artist a Track shows: as written, how the Track credits it, and who it is."""

    written: str
    role: Role
    artist_id: str = Field(description="The Library's own id for the artist.")
    linked: LinkedArtistOut | None = Field(description="The MusicBrainz artist, once linked.")
    namesakes: list[NamesakeOut] = Field(
        description="The other artists going by the name, in its order; none when it names one."
    )


class DetailsOut(BaseModel):
    """A Track's shown values, what each origin says, and what would show without the household.

    A field no origin gives is absent from `shown`; `found` is what would show if the
    household's values were dropped. `video_text` is the video's text the `video`
    values were read from, if any was.
    """

    track_id: int
    shown: dict[str, ShownOut]
    found: dict[str, ShownOut]
    origins: dict[Origin, dict[str, DetailValue]]
    video_text: VideoTextOut | None
    kind: KindOut
    ai_answered_by: AnsweredByOut | None = Field(
        description="The AI model that last gave the `ai` values, as it was then; none if none."
    )
    artists: list[TrackArtistOut] = Field(description="The artists the Track shows, in order.")
    artists_chosen: bool = Field(
        description="Whether the household chose the Track's artists one by one."
    )

    @classmethod
    def of(cls, view: DetailsView) -> "DetailsOut":
        """Return the API view of `view`."""
        return cls(
            track_id=view.track_id,
            shown=_shown_out(view.shown),
            found=_shown_out(view.found),
            origins={
                origin: {str(field): value for field, value in values.items()}
                for origin, values in view.values.items()
            },
            video_text=None
            if view.video_text is None
            else VideoTextOut(title=view.video_text.title, description=view.video_text.description),
            kind=KindOut(value=view.kind.kind, reason=view.kind.reason),
            ai_answered_by=AnsweredByOut.of(view.ai_answered_by),
            artists=[
                TrackArtistOut(
                    written=each.written,
                    role=each.role,
                    artist_id=each.artist_id,
                    linked=_linked_out(view, each.artist_id),
                    namesakes=[
                        NamesakeOut(
                            artist_id=other.artist_id,
                            songs=other.songs,
                            albums=list(other.albums),
                            linked=_linked_out(view, other.artist_id),
                        )
                        for other in view.namesakes.get(artist_key(each.written), ())
                    ],
                )
                for each in view.artists
            ],
            artists_chosen=view.artists_chosen,
        )


class SongOut(BaseModel):
    """A song of a song list: where it starts, its title, and its artist, or ""."""

    start_ms: int
    title: str
    artist: str


class VideoReadOut(BaseModel):
    """A Track's details once its video's text is read, and the songs that text lists."""

    details: DetailsOut
    songs: list[SongOut]

    @classmethod
    def of(cls, read: VideoRead) -> "VideoReadOut":
        """Return the API view of `read`."""
        return cls(
            details=DetailsOut.of(read.details),
            songs=[
                SongOut(start_ms=song.start_ms, title=song.title, artist=song.artist)
                for song in read.songs
            ],
        )


def _linked_out(view: DetailsView, artist_id: str) -> LinkedArtistOut | None:
    linked = view.linked.get(artist_id)
    if linked is None:
        return None
    return LinkedArtistOut(
        musicbrainz_id=linked.musicbrainz_id, name=linked.name, photo=linked.photo
    )


def _shown_out(values: Mapping[Detail, Shown]) -> dict[str, ShownOut]:
    return {
        field: ShownOut(value=found.value, origin=found.origin) for field, found in values.items()
    }


class HouseholdIn(BaseModel):
    """The household's values: text, empty to show nothing, or whole numbers."""

    values: dict[str, DetailValue] = Field(
        examples=[{"title": "Night Drive", "artist": "Blue Room", "year": 2016}]
    )


class CreditIn(BaseModel):
    """One artist chosen for a song, as written, and how the song credits it."""

    written: str = Field(max_length=MAX_TEXT)
    role: Role


class AlbumCorrectionIn(BaseModel):
    """The original album a name correction was made on."""

    artist: Annotated[StrictStr, Field(max_length=MAX_TEXT)]
    name: Annotated[StrictStr, Field(min_length=1, max_length=MAX_TEXT)]
    members: Annotated[list[RowId], Field(min_length=1, max_length=10_000)]
    field: Literal["album", "title"]
    file: bool = False

    def correction(self) -> AlbumCorrection:
        """Return the expected album and its visible tracks."""
        return AlbumCorrection(
            self.artist,
            self.name,
            frozenset(map(TrackId, self.members)),
            Detail(self.field),
            self.file,
        )


class ManyIn(BaseModel):
    """Household values to set on several Tracks; `null` drops one, so the next origin shows.

    `artists` chooses one song's artists one by one, in place of `values.artist`.
    """

    track_ids: Annotated[list[RowId], Field(min_length=1, max_length=10_000)]
    values: dict[str, DetailValue | None] = Field(
        examples=[{"album": "Re:Start", "album_artist": "wowaka"}]
    )
    artists: Annotated[list[CreditIn], Field(max_length=MAX_CREDITS)] | None = None
    album_correction: AlbumCorrectionIn | None = None


class ManyOut(BaseModel):
    """How many Tracks changed."""

    changed: int


@router.get("/{track_id}/details")
def details(track_id: RowId, _: SignedInAccount, service: DetailsDep) -> DetailsOut:
    """Return the Track's shown values, and what each origin says."""
    return DetailsOut.of(service.details(TrackId(track_id)))


@router.put("/{track_id}/details")
def put_details(
    track_id: RowId, body: HouseholdIn, _: SignedInAccount, service: DetailsDep, events: EventsDep
) -> DetailsOut:
    """Make `values` the household's values for the Track, replacing its earlier ones."""
    saved = service.put_household(TrackId(track_id), body.values)
    events.publish_tracks()
    return DetailsOut.of(saved)


class NamesakeIn(BaseModel):
    """Which artist going by a name a song writes the song is: one by its id, or another."""

    name: str = Field(max_length=MAX_TEXT, examples=["Jay"])
    artist_id: str | None = Field(
        pattern=r"^[0-9a-f]{32}$",
        description="One of the artists the name names; `null` for another artist called so.",
    )


@router.put("/{track_id}/namesake")
def choose_namesake(
    track_id: RowId, body: NamesakeIn, _: SignedInAccount, service: DetailsDep
) -> DetailsOut:
    """Bind the song's artist `name` to one artist going by it, or to another, new one.

    Only this song moves, while it writes the name; songs added to its album later follow.
    """
    return DetailsOut.of(service.choose_artist(TrackId(track_id), body.name, body.artist_id))


@router.post("/details")
def set_on_many(
    body: ManyIn, _: SignedInAccount, service: DetailsDep, events: EventsDep
) -> ManyOut:
    """Set the given household values on every Track named; either all change or none."""
    artists = (
        None if body.artists is None else [Credit(each.written, each.role) for each in body.artists]
    )
    correction = body.album_correction
    changed = service.set_on_many(
        map(TrackId, body.track_ids),
        body.values,
        artists=artists,
        album_correction=None if correction is None else correction.correction(),
    )
    album_fields = {Detail.ALBUM, Detail.ALBUM_ARTIST, Detail.ARTIST}
    if correction is not None or artists is not None or body.values.keys() & album_fields:
        events.publish_tracks()
    return ManyOut(changed=changed)


@router.post("/{track_id}/video-text")
def read_video_text(
    track_id: RowId, body: VideoTextIn, _: SignedInAccount, service: DetailsDep
) -> VideoReadOut:
    """Read a video's pasted title and description as the Track's `video` values."""
    read = service.read_video_text(TrackId(track_id), VideoText(body.title, body.description))
    return VideoReadOut.of(read)


MAX_TIDY_ALL: Final = 1000
"""The most names tidied at once."""
_FIELD_NAMES: Final[dict[Detail, Literal["artist", "album_artist", "album"]]] = {
    Detail.ARTIST: "artist",
    Detail.ALBUM_ARTIST: "album_artist",
    Detail.ALBUM: "album",
}


class NameToTidyOut(BaseModel):
    """An artist's or album's name shown on Tracks with more than the name in it, tidied."""

    kind: Literal["artist", "album"]
    written: str = Field(description="The name exactly as the Tracks show it.")
    name: str = Field(description="The name with the rest taken off.")
    year: int | None = Field(description="The release year the written name gave, if any.")
    fields: list[Literal["artist", "album_artist", "album"]] = Field(
        description="Where the Tracks show it: as the artist, the album artist, or the album."
    )
    track_ids: list[int] = Field(description="The Tracks showing it, oldest first.")
    years_differ: int = Field(
        description="How many of them show another year, which tidying keeps."
    )

    @classmethod
    def of(cls, found: NameToTidy) -> "NameToTidyOut":
        """Return the API view of `found`."""
        return cls(
            kind="artist" if found.kind is NameKind.ARTIST else "album",
            written=found.written,
            name=found.tidied.name,
            year=found.tidied.year,
            fields=[_FIELD_NAMES[field] for field in found.fields],
            track_ids=list(found.track_ids),
            years_differ=found.years_differ,
        )


class NamesToTidyOut(BaseModel):
    """The names to tidy, those on the most Tracks first."""

    names: list[NameToTidyOut]


class NameIn(BaseModel):
    """One artist's or album's name, as the Tracks show it."""

    kind: Literal["artist", "album"]
    written: str = Field(min_length=1, max_length=512)


class NamesIn(BaseModel):
    """Names to tidy at once, as the list offered them."""

    names: list[NameIn] = Field(min_length=1, max_length=MAX_TIDY_ALL)


NAMES_TO_TIDY: Final = TypeAdapter(NamesToTidyOut)


@names_router.get("", response_model=NamesToTidyOut, responses=NOT_MODIFIED)
def names_to_tidy(
    request: Request, _: SignedInAccount, service: DetailsDep, answers: AnswersDep
) -> Response:
    """Return the artist names with more than the name in them, with their tidy form.

    304 when the request holds the answer already.
    """
    return answers.answer(
        request,
        ("names-to-tidy",),
        lambda: NamesToTidyOut(names=[NameToTidyOut.of(each) for each in service.names_to_tidy()]),
        NAMES_TO_TIDY,
        heavy=False,
    )


@names_router.post("/tidy")
def tidy_name(body: NameIn, _: SignedInAccount, service: DetailsDep) -> ManyOut:
    """Show the name's tidy form on every Track showing it, and its year where none shows."""
    return ManyOut(changed=service.tidy_name(NameKind(body.kind), body.written))


@names_router.post("/tidy-all")
def tidy_names(body: NamesIn, _: SignedInAccount, service: DetailsDep) -> ManyOut:
    """Tidy each name as `/tidy` does, at once, passing over any with nothing left to tidy."""
    names = [(NameKind(each.kind), each.written) for each in body.names]
    return ManyOut(changed=service.tidy_names(names))


@names_router.post("/keep", status_code=status.HTTP_204_NO_CONTENT)
def keep_name(body: NameIn, _: SignedInAccount, service: DetailsDep) -> None:
    """Keep the name as written, so it is no longer offered for tidying."""
    service.keep_name(NameKind(body.kind), body.written)
