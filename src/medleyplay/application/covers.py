"""Covers: images kept once in the data folder, named by their content, shown on Tracks.

A cover's file is named by the SHA-256 of its bytes, so the songs of an album share
one file, and a name never changes while its content stands. An artist's photo is
kept as a cover too, as are the pictures found of an artist. A cover no value, artist,
or album names any more is removed by the sweep.
"""

import contextlib
import os
import tempfile
from collections.abc import Callable
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application import Clock
from medleyplay.application.details import set_household
from medleyplay.domain.catalog import TrackId
from medleyplay.domain.covers import MAX_COVER_BYTES, CoverType, cover_id, cover_type, is_cover_id
from medleyplay.domain.details import Field
from medleyplay.domain.errors import InvalidInputError
from medleyplay.host_os.files import open_read, remove, replace
from medleyplay.persistence.schema import (
    AlbumCoverSearchRow,
    ArtistHouseholdRow,
    ArtistPictureSearchRow,
    ArtistRow,
    ImageLinksRow,
    LibraryArtistProfileRow,
    TrackValueRow,
)

COVERS_FOLDER = "covers"
"""Where covers are kept in the data folder."""


def keep_cover(folder: Path, name: str, data: bytes) -> None:
    """Keep the image `data` in `folder` as the cover `name`, unless it is already there.

    `name` is `cover_id(data)`. The bytes are written aside under a name of their
    own, flushed to the disk, and moved into place, so neither a reader nor a crash
    leaves half a cover under its name.
    """
    path = folder / name
    if path.is_file():
        return
    folder.mkdir(parents=True, exist_ok=True)
    handle, aside = tempfile.mkstemp(dir=folder, suffix=".tmp")
    try:
        with os.fdopen(handle, "wb") as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        replace(Path(aside), path)
    except BaseException:
        remove(Path(aside), missing_ok=True)
        raise


def checked_cover(data: bytes) -> str:
    """Return the name of the cover `data` would be kept as, refusing what is no cover.

    A JPEG, PNG, or WebP image of at most 10 MiB, known by its first bytes, is a
    cover; anything else is refused.
    """
    if len(data) > MAX_COVER_BYTES:
        message = f"A cover is at most {MAX_COVER_BYTES // (1024 * 1024)} MiB."
        raise InvalidInputError(message)
    if cover_type(data) is None:
        message = "A cover is a JPEG, PNG, or WebP image."
        raise InvalidInputError(message)
    return cover_id(data)


class CoverService:
    """Keep covers, set and remove the household's, and sweep those no value names."""

    def __init__(
        self,
        units: sessionmaker[Session],
        clock: Clock,
        folder: Path,
        on_change: Callable[[str], None] | None = None,
    ) -> None:
        """Create a service keeping covers in `folder`, telling `on_change` of each change."""
        self._units = units
        self._clock = clock
        self._folder = folder
        self._on_change = on_change

    def set_cover(self, track_id: TrackId, data: bytes) -> str:
        """Make the image `data` the household's cover for the Track; return its name.

        A JPEG, PNG, or WebP image of at most 10 MiB, known by its first bytes, is
        kept; anything else is refused.
        """
        name = checked_cover(data)
        with self._units.begin() as db:
            set_household(db, track_id, {Field.COVER: name}, self._clock())
            keep_cover(self._folder, name, data)
        self._changed()
        return name

    def remove_cover(self, track_id: TrackId) -> None:
        """Drop the household's cover for the Track, so the next origin's shows."""
        with self._units.begin() as db:
            set_household(db, track_id, {Field.COVER: None}, self._clock())
        self._changed()

    def open(self, name: str) -> tuple[Path, CoverType] | None:
        """Return the cover `name`'s file and its type, or `None` when there is none."""
        if not is_cover_id(name):
            return None
        path = self._folder / name
        try:
            with os.fdopen(open_read(path), "rb") as file:
                kind = cover_type(file.read(12))
        except OSError:
            return None
        return None if kind is None or path.is_symlink() else (path, kind)

    def sweep(self) -> None:
        """Remove every file in the covers folder that no value, artist, or album names.

        An artist's photo is the one Wikidata gave, or the household's own; an artist's
        pictures and an album's covers are those found for it, to choose from, and a
        picture fetched from a link a model suggested is kept while that link stands.
        Pictures found of an artist whose files are gone are forgotten, so it is looked
        up again.
        """
        if not self._folder.is_dir():
            return
        with self._units.begin() as db:
            for search in db.scalars(select(ArtistPictureSearchRow)):
                if not all(
                    (self._folder / str(each["cover"])).is_file() for each in search.pictures
                ):
                    db.delete(search)
        with self._units() as db:
            named = set(
                db.scalars(
                    select(TrackValueRow.value).where(TrackValueRow.field == Field.COVER).distinct()
                )
            )
            named.update(db.scalars(select(ArtistRow.photo).where(ArtistRow.photo.is_not(None))))
            named.update(
                db.scalars(
                    select(ArtistHouseholdRow.photo).where(ArtistHouseholdRow.photo.is_not(None))
                )
            )
            named.update(
                db.scalars(
                    select(LibraryArtistProfileRow.photo).where(
                        LibraryArtistProfileRow.photo.is_not(None)
                    )
                )
            )
            named.update(
                str(each["cover"])
                for covers in db.scalars(select(AlbumCoverSearchRow.covers))
                for each in covers
            )
            named.update(
                str(each["cover"])
                for pictures in db.scalars(select(ArtistPictureSearchRow.pictures))
                for each in pictures
            )
            named.update(
                str(each["cover"])
                for links in db.scalars(select(ImageLinksRow.links))
                for each in links
                if each.get("cover")
            )
        for file in self._folder.iterdir():
            if file.name not in named:
                with contextlib.suppress(OSError):
                    remove(file)

    def _changed(self) -> None:
        if self._on_change is not None:
            self._on_change("catalog")
