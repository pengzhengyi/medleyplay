"""Resolve and preserve the household's profile of a Library artist."""

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import Nullable, select
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.orm import Session

from medleyplay.domain.artists import LookUp, may_look_up
from medleyplay.domain.errors import ConflictError, NotFoundError
from medleyplay.persistence.schema import (
    ArtistHouseholdRow,
    ArtistRow,
    LibraryArtistProfileRow,
    LibraryArtistRow,
    TrackArtistRow,
)

type Household = ArtistHouseholdRow | LibraryArtistProfileRow


@dataclass(frozen=True)
class ArtistProfile:
    """The household's choices for a Library artist."""

    shown_as: str | None
    about: str | None
    photo: str | None
    musicbrainz_id: str | None


def profiles_of(db: Session) -> dict[str, ArtistProfile]:
    """Read Library artists with household values or a MusicBrainz link."""
    rows = db.execute(
        select(
            LibraryArtistRow.id, LibraryArtistRow.musicbrainz_id, Nullable(LibraryArtistProfileRow)
        )
        .outerjoin(
            LibraryArtistProfileRow, LibraryArtistProfileRow.artist_id == LibraryArtistRow.id
        )
        .where(
            LibraryArtistRow.musicbrainz_id.is_not(None)
            | LibraryArtistProfileRow.artist_id.is_not(None)
        )
    )
    profiles = {}
    for artist_id, linked, row in rows:
        profiles[artist_id] = (
            ArtistProfile(None, None, None, linked)
            if row is None
            else ArtistProfile(row.shown_as, row.about, row.photo, linked)
        )
    return profiles


def linked_library_artist(db: Session, musicbrainz_id: str | None) -> LibraryArtistRow | None:
    """Read the Library artist bound to a MusicBrainz identity, if any."""
    if musicbrainz_id is None:
        return None
    return db.scalar(
        select(LibraryArtistRow).where(LibraryArtistRow.musicbrainz_id == musicbrainz_id)
    )


def linked_household(db: Session, musicbrainz_id: str) -> Household | None:
    """Read one MusicBrainz artist's household values from the authoritative store."""
    artist = linked_library_artist(db, musicbrainz_id)
    if artist is None:
        return db.get(ArtistHouseholdRow, musicbrainz_id)
    return db.get(LibraryArtistProfileRow, artist.id)


def edit_profile(db: Session, artist_id: str, now: datetime) -> Household:
    """Return the editable profile addressed by a Library or MusicBrainz artist ID."""
    artist = db.get(LibraryArtistRow, artist_id)
    if artist is not None:
        _require_editable_artist(db, artist)
        return _library_profile(db, artist_id, now)
    if db.get(ArtistRow, artist_id) is None:
        message = "There is no such artist."
        raise NotFoundError(message)
    bound = linked_library_artist(db, artist_id)
    if bound is not None:
        return _library_profile(db, bound.id, now)
    db.execute(
        insert(ArtistHouseholdRow)
        .values(artist_id=artist_id, changed_at=now)
        .on_conflict_do_nothing()
    )
    return db.get_one(ArtistHouseholdRow, artist_id)


def require_photo_binding(db: Session, artist_id: str, provider_artist_id: str) -> None:
    """Require the Library artist still to be linked to the artist that supplied a picture."""
    artist = db.get(LibraryArtistRow, artist_id)
    if artist is None or artist.musicbrainz_id != provider_artist_id:
        message = "The artist link changed. Open the photo editor again."
        raise ConflictError(message)


def _require_editable_artist(db: Session, artist: LibraryArtistRow) -> None:
    if (
        may_look_up(artist.name) is not LookUp.NEVER
        and db.scalar(
            select(TrackArtistRow.track_id).where(TrackArtistRow.artist_id == artist.id).limit(1)
        )
        is not None
    ):
        return
    message = "There is no such active Library artist."
    raise NotFoundError(message)


def _library_profile(db: Session, artist_id: str, now: datetime) -> LibraryArtistProfileRow:
    db.execute(
        insert(LibraryArtistProfileRow)
        .values(artist_id=artist_id, changed_at=now)
        .on_conflict_do_nothing()
    )
    return db.get_one(LibraryArtistProfileRow, artist_id)


def has_profile(db: Session, artist_id: str) -> bool:
    """Return whether pruning would lose any household choice for this artist."""
    profile = db.get(LibraryArtistProfileRow, artist_id)
    return profile is not None and any((profile.shown_as, profile.about, profile.photo))


def import_linked_profile(db: Session, artist: LibraryArtistRow) -> None:
    """Move any unbound MusicBrainz household values when its Library artist is linked."""
    if artist.musicbrainz_id is not None:
        legacy = db.get(ArtistHouseholdRow, artist.musicbrainz_id)
        if legacy is not None:
            _move_profile(db, legacy, artist.id)


def join_profiles(db: Session, from_id: str, to_id: str) -> None:
    """Move the household choices for an artist joining another whole artist."""
    source = db.get(LibraryArtistProfileRow, from_id)
    if source is not None:
        _move_profile(db, source, to_id)


def _move_profile(db: Session, source: Household, artist_id: str) -> None:
    target = _library_profile(db, artist_id, source.changed_at)
    fields = (
        ("display name", source.shown_as, target.shown_as),
        ("note", source.about, target.about),
        ("photo", source.photo, target.photo),
    )
    conflicts = [
        name for name, old, new in fields if old is not None and new is not None and old != new
    ]
    if conflicts:
        message = (
            f"The artists have different household choices for: {', '.join(conflicts)}. "
            "Resolve them in Edit details before linking."
        )
        raise ConflictError(message)
    target.shown_as = target.shown_as or source.shown_as
    target.about = target.about or source.about
    target.photo = target.photo or source.photo
    target.changed_at = max(target.changed_at, source.changed_at)
    db.delete(source)
