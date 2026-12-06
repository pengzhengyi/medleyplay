"""Each Track's artists by id: every artist and album artist it shows, bound to one artist.

An artist is the Library's own, under an id it keeps when it is linked to a MusicBrainz
artist or unlinked. Each written name, folded, names one artist, or several when
artists share it; names linked to one MusicBrainz artist name the same one. A song
writing a name naming several is bound to the one the household chose for it, else
the one it chose for most of the album's other songs, else the name's first. Songs
may be chosen for album by album too, each album by one of the name's artists or by
a MusicBrainz artist. A name
the household split is bound as each artist it lists, with how the song credits it; a
song whose artists the household chose one by one is bound as those, while its artist
is them written as one. A Track's artists are bound again whenever its shown artist or
album artist changes, and a name's Tracks whenever its link changes or it is split or
kept.
"""

import uuid
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.orm import Session

from medleyplay.application.artist_profiles import (
    has_profile,
    import_linked_profile,
    join_profiles,
    linked_library_artist,
)
from medleyplay.domain.artist_split import Credit, Role, credited_as, split_suggestion
from medleyplay.domain.artists import artist_key
from medleyplay.domain.catalog import TrackId
from medleyplay.domain.errors import InvalidInputError, NotFoundError
from medleyplay.domain.rules import fold
from medleyplay.persistence.schema import (
    ArtistLinkRow,
    ArtistNameRow,
    ArtistRow,
    FavoriteArtistRow,
    LibraryArtistProfileRow,
    LibraryArtistRow,
    NameSplitRow,
    TrackArtistChoiceRow,
    TrackArtistRow,
    TrackCreditsRow,
    TrackRow,
)


@dataclass(frozen=True)
class BoundArtist:
    """One artist a Track shows, how the Track writes its name, and how it credits it."""

    artist_id: str
    written: str
    role: Role = Role.MAIN


@dataclass(frozen=True)
class TrackArtists:
    """The artists a Track shows as its artists and as its album artists, in order."""

    artists: tuple[BoundArtist, ...]
    album_artists: tuple[BoundArtist, ...]


def artists_of(db: Session, track_id: TrackId) -> TrackArtists:
    """Return the artists the Track shows."""
    rows = db.scalars(
        select(TrackArtistRow)
        .where(TrackArtistRow.track_id == track_id)
        .order_by(TrackArtistRow.position)
    ).all()
    bound = [
        (row.album_artist, BoundArtist(row.artist_id, row.written, Role(row.role))) for row in rows
    ]
    return TrackArtists(
        artists=tuple(artist for album, artist in bound if not album),
        album_artists=tuple(artist for album, artist in bound if album),
    )


@dataclass(frozen=True)
class LinkedArtist:
    """The MusicBrainz artist one of the Library's artists is, by its name and photo."""

    musicbrainz_id: str
    name: str
    photo: str | None


def linked_artists(db: Session, artist_ids: Iterable[str]) -> dict[str, LinkedArtist]:
    """Return the MusicBrainz artist each of the Library's artists `artist_ids` is, if linked.

    The household's photo of the artist shows in place of Wikidata's.
    """
    rows = db.execute(
        select(LibraryArtistRow.id, ArtistRow, LibraryArtistProfileRow.photo)
        .join(ArtistRow, ArtistRow.id == LibraryArtistRow.musicbrainz_id)
        .outerjoin(
            LibraryArtistProfileRow, LibraryArtistProfileRow.artist_id == LibraryArtistRow.id
        )
        .where(LibraryArtistRow.id.in_(list(artist_ids)))
    )
    return {
        library_id: LinkedArtist(artist.id, artist.name, own_photo or artist.photo)
        for library_id, artist, own_photo in rows
    }


def artist_names_of(
    db: Session, track_id: TrackId | None = None
) -> dict[int, tuple[tuple[str, str], ...]]:
    """Return the artists each Track's artist names, in order, or one Track's.

    Each is the name as the Track writes it, and the id of the artist it is bound to.
    """
    query = (
        select(TrackArtistRow.track_id, TrackArtistRow.written, TrackArtistRow.artist_id)
        .where(TrackArtistRow.album_artist.is_(False))
        .order_by(TrackArtistRow.track_id, TrackArtistRow.position)
    )
    if track_id is not None:
        query = query.where(TrackArtistRow.track_id == track_id)
    found: dict[int, list[tuple[str, str]]] = {}
    for each, written, artist_id in db.execute(query):
        found.setdefault(each, []).append((written, artist_id))
    return {each: tuple(names) for each, names in found.items()}


def bind(db: Session, track: TrackRow) -> None:
    """Bind the artist and album artist the Track shows, each to the artist its name names.

    A choice among the artists of a name the Track no longer writes is forgotten, and
    another artist of a name left with no song bound to it leaves the name.
    """
    bind_all(db, [track])


def bind_all(db: Session, tracks: Iterable[TrackRow]) -> None:
    """Bind each of `tracks`, as `bind` does, before any artist left with no song leaves a name.

    So songs may trade artists at once.
    """
    before: set[str] = set()
    for track in tracks:
        before |= _bind(db, track)
    _drop_unbound(db, before)


def _bind(db: Session, track: TrackRow) -> set[str]:
    """Bind the Track's artists, returning the ids of the artists it was bound to before."""
    before = set(
        db.scalars(select(TrackArtistRow.artist_id).where(TrackArtistRow.track_id == track.id))
    )
    db.execute(delete(TrackArtistRow).where(TrackArtistRow.track_id == track.id))
    chosen = chosen_credits(db, TrackId(track.id))
    written: set[str] = set()
    for album_artist, shown in ((False, track.artist), (True, track.album_artist)):
        credited = (
            chosen
            if not album_artist and chosen is not None and credited_as(chosen) == shown.strip()
            else _credits(db, shown)
        )
        for position, credit in enumerate(credited):
            written.add(artist_key(credit.written))
            db.add(
                TrackArtistRow(
                    track_id=track.id,
                    album_artist=album_artist,
                    position=position,
                    artist_id=_artist_for(db, track, credit.written, before),
                    written=credit.written,
                    role=credit.role,
                )
            )
    db.execute(
        delete(TrackArtistChoiceRow).where(
            (TrackArtistChoiceRow.track_id == track.id) & TrackArtistChoiceRow.key.not_in(written)
        )
    )
    db.flush()
    return before


@dataclass(frozen=True)
class Namesake:
    """Another artist going by a name a song writes: its id, how many songs, and its albums."""

    artist_id: str
    songs: int
    albums: tuple[str, ...]
    """The albums most of its songs are on, up to two, most songs first."""


MAX_NAMESAKE_ALBUMS = 2


def namesakes_of(db: Session, track_id: TrackId) -> dict[str, tuple[Namesake, ...]]:
    """Return, for each name the Track's artists write that names several, the others it names.

    Each is keyed by the name folded, and the artists are in the name's order.
    """
    found: dict[str, tuple[Namesake, ...]] = {}
    for bound in artists_of(db, track_id).artists:
        key = artist_key(bound.written)
        others = [each for each in artists_named(db, key) if each != bound.artist_id]
        if others:
            found[key] = tuple(_namesake(db, artist_id) for artist_id in others)
    return found


def _namesake(db: Session, artist_id: str) -> Namesake:
    tracks = db.scalars(
        select(TrackRow)
        .where(
            TrackRow.id.in_(
                select(TrackArtistRow.track_id).where(TrackArtistRow.artist_id == artist_id)
            )
        )
        .order_by(TrackRow.id)
    ).all()
    albums = Counter(track.album.strip() for track in tracks if track.album.strip())
    return Namesake(
        artist_id,
        songs=len(tracks),
        albums=tuple(album for album, _ in albums.most_common(MAX_NAMESAKE_ALBUMS)),
    )


def artists_named(db: Session, key: str) -> tuple[str, ...]:
    """Return the ids of the artists the name `key` names, its first first."""
    return tuple(
        db.scalars(
            select(ArtistNameRow.artist_id)
            .where(ArtistNameRow.key == key)
            .order_by(ArtistNameRow.position)
        )
    )


def every_name_artists(db: Session) -> dict[str, tuple[str, ...]]:
    """Return the ids of the artists each name, folded, names, its first first."""
    found: dict[str, list[str]] = {}
    for key, artist_id in db.execute(
        select(ArtistNameRow.key, ArtistNameRow.artist_id).order_by(
            ArtistNameRow.key, ArtistNameRow.position
        )
    ):
        found.setdefault(key, []).append(artist_id)
    return {key: tuple(ids) for key, ids in found.items()}


def choose_artist(
    db: Session, track: TrackRow, written: str, artist_id: str | None, now: datetime
) -> None:
    """Bind the song's artist written `written` to `artist_id`, one of the artists it names.

    `None` binds it to another artist called so, new to the Library, which the name
    then names too. The choice binds this song alone, while it writes the name.
    """
    key = artist_key(written)
    shown = [
        row.written
        for row in db.scalars(select(TrackArtistRow).where(TrackArtistRow.track_id == track.id))
        if artist_key(row.written) == key
    ]
    if not shown:
        message = f"The song doesn't write {written.strip()} as one of its artists."
        raise InvalidInputError(message)
    named = artists_named(db, key)
    if artist_id is None:
        artist_id = _new_artist(db, shown[0], None).id
        last = db.scalar(select(func.max(ArtistNameRow.position)).where(ArtistNameRow.key == key))
        db.add(ArtistNameRow(key=key, artist_id=artist_id, position=(last or 0) + 1))
    elif artist_id not in named:
        message = f"No artist called {written.strip()} has that id."
        raise NotFoundError(message)
    db.execute(
        insert(TrackArtistChoiceRow)
        .values(track_id=track.id, key=key, artist_id=artist_id, chosen_at=now)
        .on_conflict_do_update(
            index_elements=["track_id", "key"], set_={"artist_id": artist_id, "chosen_at": now}
        )
    )
    bind(db, track)


@dataclass(frozen=True)
class SongsBy:
    """Songs chosen to be by one of the Library's artists, or by one MusicBrainz knows.

    Exactly one of `artist_id` and `musicbrainz_id` is given.
    """

    track_ids: tuple[TrackId, ...]
    artist_id: str | None = None
    musicbrainz_id: str | None = None


def assign_songs(db: Session, written: str, chosen: Iterable[SongsBy], now: datetime) -> None:
    """Bind the songs writing the name `written` to the artist chosen for each, among its artists.

    A MusicBrainz artist is the Library's artist linked to it, which the name then names
    too. With none linked yet, the artist the songs are bound to now is linked to it,
    unless that one is linked or chosen already; else a new artist is. The most songs
    go first, so they keep the artist they had. A first artist left with no song of
    the name gives it up to the next, and the name stays linked to its first artist.
    """
    key = artist_key(written)
    bound = {
        row.track_id: row.artist_id
        for row in db.scalars(select(TrackArtistRow))
        if artist_key(row.written) == key
    }
    groups = sorted(chosen, key=lambda each: -len(each.track_ids))
    for each in groups:
        if (each.artist_id is None) == (each.musicbrainz_id is None):
            message = "Choose one artist for each album."
            raise InvalidInputError(message)
        if not each.track_ids or not set(each.track_ids) <= bound.keys():
            message = f"Each song chosen must write {written.strip()} as one of its artists."
            raise InvalidInputError(message)
    named = list(artists_named(db, key))
    taken = {each.artist_id for each in groups if each.artist_id is not None}
    targets: dict[TrackId, str] = {}
    for each in groups:
        artist_id = each.artist_id
        if artist_id is None:
            artist_id = _artist_linked(db, written, each, bound, taken)
            taken.add(artist_id)
        elif artist_id not in named:
            message = f"No artist called {written.strip()} has that id."
            raise NotFoundError(message)
        if artist_id not in named:
            db.add(ArtistNameRow(key=key, artist_id=artist_id, position=len(named)))
            named.append(artist_id)
        targets |= dict.fromkeys(each.track_ids, artist_id)
    for track_id, artist_id in targets.items():
        db.execute(
            insert(TrackArtistChoiceRow)
            .values(track_id=track_id, key=key, artist_id=artist_id, chosen_at=now)
            .on_conflict_do_update(
                index_elements=["track_id", "key"],
                set_={"artist_id": artist_id, "chosen_at": now},
            )
        )
    db.flush()
    bind_all(db, db.scalars(select(TrackRow).where(TrackRow.id.in_(targets))).all())
    _give_up_unbound_first(db, key)
    _link_to_first(db, key, written.strip(), now)


def _artist_linked(
    db: Session, written: str, songs: SongsBy, bound: dict[int, str], taken: set[str]
) -> str:
    """Return the id of the Library's artist linked to the MusicBrainz artist the songs are by."""
    if songs.musicbrainz_id is None or db.get(ArtistRow, songs.musicbrainz_id) is None:
        message = "MusicBrainz hasn't named that artist for any name here."
        raise NotFoundError(message)
    linked = linked_library_artist(db, songs.musicbrainz_id)
    if linked is not None:
        return linked.id
    current = Counter(bound[track_id] for track_id in songs.track_ids).most_common(1)[0][0]
    artist = db.get_one(LibraryArtistRow, current)
    if (
        artist.musicbrainz_id is None
        and current not in taken
        and _keeps_profile_identity(db, current, artist_key(written), songs.track_ids)
    ):
        artist.musicbrainz_id = songs.musicbrainz_id
        import_linked_profile(db, artist)
        db.flush()
        return artist.id
    return _new_artist(db, written.strip(), songs.musicbrainz_id).id


def _keeps_profile_identity(
    db: Session, artist_id: str, key: str, tracks: tuple[TrackId, ...]
) -> bool:
    if not has_profile(db, artist_id):
        return True
    bound = db.execute(
        select(TrackArtistRow.track_id, TrackArtistRow.written).where(
            TrackArtistRow.artist_id == artist_id
        )
    ).all()
    return (
        _names_of(db, artist_id) == [key]
        and all(artist_key(written) == key for _, written in bound)
        and {track_id for track_id, _ in bound} == set(tracks)
    )


def _name_bindings(db: Session, key: str) -> set[str]:
    rows = db.execute(
        select(TrackArtistRow.artist_id, TrackArtistRow.written)
        .join(ArtistNameRow, ArtistNameRow.artist_id == TrackArtistRow.artist_id)
        .where(ArtistNameRow.key == key)
    )
    return {artist_id for artist_id, written in rows if artist_key(written) == key}


def _give_up_unbound_first(db: Session, key: str) -> None:
    """Promote a bound namesake when no song writing the name is bound to its first artist."""
    rows = db.scalars(
        select(ArtistNameRow).where(ArtistNameRow.key == key).order_by(ArtistNameRow.position)
    ).all()
    if len(rows) < 2:  # noqa: PLR2004 -- a first and a next
        return
    first = rows[0].artist_id
    active = _name_bindings(db, key)
    if first in active or not active:
        return
    customized = has_profile(db, first)
    if not customized:
        db.delete(rows[0])
        db.flush()
    next_artists = sorted(rows[1:], key=lambda row: row.artist_id not in active)
    for position, row in enumerate(next_artists):
        row.position = position
    if customized:
        rows[0].position = len(rows) - 1
        db.flush()
        return
    artist = db.get(LibraryArtistRow, first)
    if artist is not None and artist.musicbrainz_id is None and not _names_of(db, first):
        db.delete(artist)
    db.flush()


def _link_to_first(db: Session, key: str, written: str, now: datetime) -> None:
    """Keep the name's MusicBrainz link in step with its first artist."""
    first = _first_of(db, key)
    if first is None:
        return
    musicbrainz_id = db.get_one(LibraryArtistRow, first.artist_id).musicbrainz_id
    link = db.get(ArtistLinkRow, key)
    if musicbrainz_id is None:
        if link is not None and link.artist_id is not None:
            db.delete(link)
        return
    if link is None:
        db.add(ArtistLinkRow(key=key, name=written, artist_id=musicbrainz_id, linked_at=now))
    elif link.artist_id != musicbrainz_id:
        link.name, link.artist_id, link.linked_at = written, musicbrainz_id, now
    db.flush()


def retire_credit_binding(db: Session, written: str, artist_id: str, now: datetime) -> None:
    """Remove an artist's unused spelling without taking it from another artist."""
    key = artist_key(written)
    active = _name_bindings(db, key)
    if artist_id in active:
        return
    row = db.get(ArtistNameRow, (key, artist_id))
    if row is None:
        return
    was_first = row == _first_of(db, key)
    db.delete(row)
    db.flush()
    remaining = list(
        db.scalars(
            select(ArtistNameRow).where(ArtistNameRow.key == key).order_by(ArtistNameRow.position)
        )
    )
    if was_first:
        remaining.sort(key=lambda each: each.artist_id not in active)
    for position, each in enumerate(remaining):
        each.position = position
    if was_first:
        link = db.get(ArtistLinkRow, key)
        if link is not None:
            db.delete(link)
        db.flush()
        if active:
            _link_to_first(db, key, written, now)


def chosen_credits(db: Session, track_id: TrackId) -> tuple[Credit, ...] | None:
    """Return the artists the household chose for the song one by one, if it did."""
    row = db.get(TrackCreditsRow, track_id)
    if row is None:
        return None
    return tuple(Credit(each["written"], Role(each["role"])) for each in row.credits)


def chosen_tracks(db: Session) -> set[int]:
    """Return the ids of the songs whose artists the household chose one by one."""
    return set(db.scalars(select(TrackCreditsRow.track_id)))


def rebind_written(db: Session, keys: set[str]) -> None:
    """Bind again every Track whose artist or album artist is written as one of the names `keys`."""
    tracks = db.scalars(
        select(TrackRow).where((TrackRow.artist != "") | (TrackRow.album_artist != ""))
    )
    for track in tracks:
        if keys & {artist_key(track.artist), artist_key(track.album_artist)}:
            bind(db, track)


def _credits(db: Session, shown: str) -> tuple[Credit, ...]:
    """Return the artists `shown` lists: each one if the household split it, else itself."""
    written = shown.strip()
    if not written:
        return ()
    decided = db.get(NameSplitRow, artist_key(written))
    if decided is not None and decided.split:
        return split_suggestion(written) or tuple(
            Credit(part["written"], Role(part["role"])) for part in decided.parts
        )
    return (Credit(written),)


def rebind_name(db: Session, name: str, musicbrainz_id: str | None) -> None:
    """Make the artist `name` names the one linked to `musicbrainz_id`, or one linked to none.

    The name joins the artist already linked to `musicbrainz_id`, if one is. Otherwise
    its artist is linked in place when the name is its only one, so the artist keeps
    its id; or else the name parts from it as an artist of its own.
    """
    key = artist_key(name)
    named = _first_of(db, key)
    if named is None:
        # No Track shows the name yet; the first to show it takes the link then.
        return
    artist = db.get_one(LibraryArtistRow, named.artist_id)
    if artist.musicbrainz_id == musicbrainz_id:
        return
    joined = linked_library_artist(db, musicbrainz_id)
    only_name = _names_of(db, artist.id) == [key]
    if joined is not None:
        _move(db, key, artist.id, joined.id)
        if only_name:
            join_profiles(db, artist.id, joined.id)
            _move_favorites(db, artist.id, joined.id)
            db.delete(artist)
    elif only_name:
        artist.musicbrainz_id = musicbrainz_id
        import_linked_profile(db, artist)
    else:
        parted = _new_artist(db, name.strip(), musicbrainz_id)
        _move(db, key, artist.id, parted.id)
    db.flush()


def _artist_for(db: Session, track: TrackRow, written: str, previous: set[str]) -> str:
    """Return the id of the artist the Track's name `written` is, of those the name names.

    The one the household chose for the Track; else the one it chose for most of the
    album's other songs writing the name; else the name's first.
    """
    key = artist_key(written)
    named = artists_named(db, key)
    if len(named) > 1:
        choice = db.get(TrackArtistChoiceRow, (track.id, key))
        if choice is not None and choice.artist_id in named:
            return choice.artist_id
        album_choice = _albums_choice(db, track, key, named)
        if album_choice is not None:
            return album_choice
    return _artist_named(db, written, named, previous)


def _albums_choice(db: Session, track: TrackRow, key: str, named: tuple[str, ...]) -> str | None:
    """Return the artist chosen for most of the album's other songs writing `key`, if any was."""
    album = album_of(track)
    if album is None:
        return None
    chosen = db.execute(
        select(TrackArtistChoiceRow.artist_id, TrackRow)
        .join(TrackRow, TrackRow.id == TrackArtistChoiceRow.track_id)
        .where((TrackArtistChoiceRow.key == key) & (TrackArtistChoiceRow.track_id != track.id))
    )
    votes = Counter(artist_id for artist_id, other in chosen if album_of(other) == album)
    if not votes:
        return None
    return max(named, key=lambda artist_id: votes[artist_id])


def album_of(track: TrackRow) -> tuple[str, str] | None:
    """Return the album the Track is on, folded, by its album artist or else its artist."""
    album = fold(track.album.strip())
    if not album:
        return None
    return album, artist_key(track.album_artist or track.artist)


def _drop_unbound(db: Session, artist_ids: Iterable[str]) -> None:
    """Drop each of `artist_ids` that no song is bound to from the names it isn't first of.

    An artist left with no name and linked to no MusicBrainz artist leaves the Library.
    """
    for artist_id in artist_ids:
        bound = db.scalar(
            select(TrackArtistRow.track_id).where(TrackArtistRow.artist_id == artist_id).limit(1)
        )
        if bound is not None or has_profile(db, artist_id):
            continue
        db.execute(
            delete(ArtistNameRow).where(
                (ArtistNameRow.artist_id == artist_id) & (ArtistNameRow.position > 0)
            )
        )
        artist = db.get(LibraryArtistRow, artist_id)
        if artist is not None and artist.musicbrainz_id is None and not _names_of(db, artist_id):
            db.delete(artist)
    db.flush()


def _first_of(db: Session, key: str) -> ArtistNameRow | None:
    """Return the name's first artist, the one it named first."""
    return db.scalar(
        select(ArtistNameRow)
        .where(ArtistNameRow.key == key)
        .order_by(ArtistNameRow.position)
        .limit(1)
    )


def _artist_named(db: Session, written: str, named: tuple[str, ...], previous: set[str]) -> str:
    """Return the default artist without choosing a dormant household profile."""
    key = artist_key(written)
    active: set[str] | None = None
    for artist_id in named:
        if artist_id in previous or not has_profile(db, artist_id):
            return artist_id
        if active is None:
            active = _name_bindings(db, key)
        if artist_id in active:
            return artist_id
    link = db.get(ArtistLinkRow, key)
    musicbrainz_id = None if link is None or named else link.artist_id
    if named:
        db.execute(
            update(ArtistNameRow)
            .where(ArtistNameRow.key == key)
            .values(position=ArtistNameRow.position + 1)
        )
        if link is not None and link.artist_id is not None:
            db.delete(link)
    artist = linked_library_artist(db, musicbrainz_id) or _new_artist(db, written, musicbrainz_id)
    db.add(ArtistNameRow(key=key, artist_id=artist.id))
    db.flush()
    return artist.id


def _new_artist(db: Session, name: str, musicbrainz_id: str | None) -> LibraryArtistRow:
    artist = LibraryArtistRow(id=uuid.uuid4().hex, name=name, musicbrainz_id=musicbrainz_id)
    db.add(artist)
    db.flush()
    import_linked_profile(db, artist)
    return artist


def _names_of(db: Session, artist_id: str) -> list[str]:
    return list(db.scalars(select(ArtistNameRow.key).where(ArtistNameRow.artist_id == artist_id)))


def _move_favorites(db: Session, from_id: str, to_id: str) -> None:
    """Make every favorite of one artist a favorite of another, which it is joining."""
    accounts = db.scalars(
        select(FavoriteArtistRow.account_id).where(FavoriteArtistRow.artist_id == from_id)
    ).all()
    for account_id in accounts:
        db.execute(
            insert(FavoriteArtistRow)
            .values(account_id=account_id, artist_id=to_id)
            .on_conflict_do_nothing()
        )
    db.execute(delete(FavoriteArtistRow).where(FavoriteArtistRow.artist_id == from_id))


def _move(db: Session, key: str, from_id: str, to_id: str) -> None:
    """Point the name `key`, and every Track row writing it, from one artist to another."""
    target = db.get(ArtistNameRow, (key, to_id))
    if target is None:
        from_row = (ArtistNameRow.key == key) & (ArtistNameRow.artist_id == from_id)
        db.execute(update(ArtistNameRow).where(from_row).values(artist_id=to_id))
    else:
        source = db.get_one(ArtistNameRow, (key, from_id))
        target.position = min(source.position, target.position)
        db.delete(source)
        db.flush()
        ordered = db.scalars(
            select(ArtistNameRow).where(ArtistNameRow.key == key).order_by(ArtistNameRow.position)
        )
        for position, row in enumerate(ordered):
            row.position = position
    db.execute(
        update(TrackArtistChoiceRow)
        .where((TrackArtistChoiceRow.key == key) & (TrackArtistChoiceRow.artist_id == from_id))
        .values(artist_id=to_id)
    )
    rows = db.scalars(select(TrackArtistRow).where(TrackArtistRow.artist_id == from_id))
    for credit in rows:
        if artist_key(credit.written) == key:
            credit.artist_id = to_id
    db.flush()
