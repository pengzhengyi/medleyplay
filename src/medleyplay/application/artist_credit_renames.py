"""Preview and rewrite the songs that credit one Library artist by a written name."""

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from hashlib import sha256
from typing import Self

from sqlalchemy import select
from sqlalchemy.orm import Session

from medleyplay.application.details import set_household, songs_of
from medleyplay.application.track_artists import (
    BoundArtist,
    TrackArtists,
    artists_named,
    artists_of,
    retire_credit_binding,
)
from medleyplay.domain.artist_split import split_suggestion
from medleyplay.domain.artists import NO_ONE, artist_key
from medleyplay.domain.catalog import TrackId
from medleyplay.domain.details import MAX_TEXT, Field
from medleyplay.domain.errors import ConflictError, InvalidInputError, NotFoundError
from medleyplay.persistence.schema import (
    ArtistLinkRow,
    ArtistNameRow,
    LibraryArtistRow,
    NameSplitRow,
    SegmentRow,
    TrackArtistRow,
    TrackRow,
)


@dataclass(frozen=True)
class CreditRename:
    """Replace `previous` with `replacement` where it credits `artist_id`."""

    artist_id: str
    previous: str
    replacement: str

    @classmethod
    def checked(cls, artist_id: str, previous: str, replacement: str) -> Self:
        """Trim and check the two spellings before looking up their bindings."""
        previous, replacement = previous.strip(), replacement.strip()
        if not previous or not replacement or previous == replacement:
            message = "Choose a different, nonempty spelling."
            raise InvalidInputError(message)
        if max(len(previous), len(replacement)) > MAX_TEXT:
            message = f"An artist credit is at most {MAX_TEXT} characters."
            raise InvalidInputError(message)
        return cls(artist_id, previous, replacement)

    @property
    def old_key(self) -> str:
        """Return the folded name whose credits are rewritten."""
        return artist_key(self.previous)

    @property
    def new_key(self) -> str:
        """Return the folded name the new credits bind to."""
        return artist_key(self.replacement)


@dataclass(frozen=True)
class CreditRenamePreview:
    """The roles and distinct songs that change, with the revision to confirm."""

    songs: int
    as_artist: int
    as_album_artist: int
    revision: str


@dataclass(frozen=True)
class _NameBinding:
    artist_ids: tuple[str, ...]
    linked: bool
    musicbrainz_id: str | None


@dataclass(frozen=True)
class _SongChange:
    track_id: TrackId
    album: str
    before: TrackArtists
    as_artist: bool
    as_album_artist: bool

    def apply(self, db: Session, spelling: str, now: datetime) -> None:
        fields: dict[Field, str | None] = {}
        if self.as_artist:
            fields[Field.ARTIST] = spelling
        if self.as_album_artist:
            fields[Field.ALBUM_ARTIST] = spelling
        set_household(db, self.track_id, fields, now)
        after = artists_of(db, self.track_id)
        expected = TrackArtists(
            artists=_renamed(self.before.artists, spelling)
            if self.as_artist
            else self.before.artists,
            album_artists=(
                _renamed(self.before.album_artists, spelling)
                if self.as_album_artist
                else self.before.album_artists
            ),
        )
        if after != expected:
            message = (
                "This rename would change which artist a song credits. Edit its details instead."
            )
            raise ConflictError(message)


def written_credits(db: Session, artist_id: str) -> list[str]:
    """List each written credit actually used by this artist, one spelling per folded name."""
    _library_artist(db, artist_id)
    forms: dict[str, Counter[str]] = {}
    for _, credit in _credits(db, artist_id):
        forms.setdefault(artist_key(credit), Counter())[credit] += 1
    return sorted((spellings.most_common(1)[0][0] for spellings in forms.values()), key=artist_key)


def preview_credit_rename(db: Session, rename: CreditRename) -> CreditRenamePreview:
    """Read the exact Library change without writing."""
    return _plan(db, rename)[0]


def apply_credit_rename(db: Session, rename: CreditRename, revision: str, now: datetime) -> None:
    """Apply the confirmed rename in the caller's write transaction, or reject the whole change."""
    preview, songs = _plan(db, rename)
    if preview.revision != revision:
        message = "The credits changed. Review the rename again."
        raise ConflictError(message)
    artist = _library_artist(db, rename.artist_id)
    _bind_replacement(db, artist, rename, now)
    if artist_key(artist.name) == rename.old_key:
        artist.name = rename.replacement
    for song in songs:
        song.apply(db, rename.replacement, now)
    if rename.old_key != rename.new_key:
        retire_credit_binding(db, rename.previous, artist.id, now)


def _plan(db: Session, rename: CreditRename) -> tuple[CreditRenamePreview, list[_SongChange]]:
    artist = _library_artist(db, rename.artist_id)
    if rename.old_key in NO_ONE or rename.new_key in NO_ONE:
        message = "A placeholder such as Various Artists cannot name one artist."
        raise ConflictError(message)
    old, new = _binding(db, rename.old_key), _binding(db, rename.new_key)
    _check_destination(db, rename, artist, new)
    ids = {
        track for track, written in _credits(db, artist.id) if artist_key(written) == rename.old_key
    }
    songs = [
        song for track_id in sorted(ids) if (song := _song_change(db, rename, track_id)) is not None
    ]
    if not songs:
        message = "No song still uses that credit for this artist."
        raise ConflictError(message)
    revision = sha256(repr((rename, artist.name, artist.musicbrainz_id, old, new, songs)).encode())
    return (
        CreditRenamePreview(
            songs=len(songs),
            as_artist=sum(song.as_artist for song in songs),
            as_album_artist=sum(song.as_album_artist for song in songs),
            revision=revision.hexdigest(),
        ),
        songs,
    )


def _library_artist(db: Session, artist_id: str) -> LibraryArtistRow:
    artist = db.get(LibraryArtistRow, artist_id)
    if artist is None:
        message = "There is no such Library artist."
        raise NotFoundError(message)
    return artist


def _credits(db: Session, artist_id: str) -> list[tuple[TrackId, str]]:
    rows = db.execute(
        select(TrackArtistRow.track_id, TrackArtistRow.written)
        .where(TrackArtistRow.artist_id == artist_id)
        .distinct()
        .order_by(TrackArtistRow.track_id, TrackArtistRow.written)
    )
    return [(TrackId(track), written) for track, written in rows]


def _binding(db: Session, key: str) -> _NameBinding:
    link = db.get(ArtistLinkRow, key)
    return _NameBinding(
        artists_named(db, key), link is not None, None if link is None else link.artist_id
    )


def _check_destination(
    db: Session, rename: CreditRename, artist: LibraryArtistRow, new: _NameBinding
) -> None:
    if rename.old_key != rename.new_key and (
        any(each != artist.id for each in new.artist_ids)
        or (new.linked and new.musicbrainz_id != artist.musicbrainz_id)
    ):
        message = "That spelling already belongs to another artist or has a conflicting link."
        raise ConflictError(message)
    split = db.get(NameSplitRow, rename.new_key)
    if (split is not None and split.split) or split_suggestion(rename.replacement) is not None:
        message = "The new spelling names several artists. Edit the song details instead."
        raise ConflictError(message)


def _song_change(db: Session, rename: CreditRename, track_id: TrackId) -> _SongChange | None:
    track = db.get_one(TrackRow, track_id)
    before = artists_of(db, track_id)
    as_artist = _whole_credit(rename, track.artist, before.artists)
    as_album_artist = _whole_credit(rename, track.album_artist, before.album_artists)
    if not (as_artist or as_album_artist):
        return None
    if db.scalar(
        select(SegmentRow.id).where(SegmentRow.track_id == track_id)
    ) is not None or songs_of(db, track_id):
        message = "This credit is on a split file or one of its songs. Edit its details instead."
        raise ConflictError(message)
    return _SongChange(track_id, track.album, before, as_artist, as_album_artist)


def _whole_credit(rename: CreditRename, written: str, bound: Sequence[BoundArtist]) -> bool:
    if not any(
        item.artist_id == rename.artist_id
        and artist_key(item.written) == rename.old_key
        and item.written != rename.replacement
        for item in bound
    ):
        return False
    if (
        len(bound) != 1
        or artist_key(written) != rename.old_key
        or split_suggestion(written) is not None
    ):
        message = "This credit is combined with other artists. Edit the song details instead."
        raise ConflictError(message)
    return True


def _renamed(bound: tuple[BoundArtist, ...], spelling: str) -> tuple[BoundArtist, ...]:
    return (replace(bound[0], written=spelling),)


def _bind_replacement(
    db: Session, artist: LibraryArtistRow, rename: CreditRename, now: datetime
) -> None:
    target = db.get(ArtistLinkRow, rename.new_key)
    if rename.old_key == rename.new_key:
        if target is not None and artists_named(db, rename.new_key)[:1] == (artist.id,):
            target.name = rename.replacement
        return
    if db.get(ArtistNameRow, (rename.new_key, artist.id)) is None:
        db.add(ArtistNameRow(key=rename.new_key, artist_id=artist.id))
    old = _binding(db, rename.old_key)
    if target is None and (
        artist.musicbrainz_id is not None or (old.linked and old.artist_ids[:1] == (artist.id,))
    ):
        db.add(
            ArtistLinkRow(
                key=rename.new_key,
                name=rename.replacement,
                artist_id=artist.musicbrainz_id,
                linked_at=now,
            )
        )
    db.flush()
