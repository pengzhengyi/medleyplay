"""The catalog: adding Tracks by their Source, each Account's favorites and ratings, Playlists.

Every command here is idempotent: repeating it leaves the same state as doing it once.
"""

from collections import defaultdict
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from functools import cache

from sqlalchemy import ColumnElement, Select, case, delete, func, select, update
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application import Clock
from medleyplay.application.album_ratings import album_ratings_of, library_album_of
from medleyplay.application.builtin_playlists import ensure_builtin_playlists
from medleyplay.application.changes import OnChange
from medleyplay.application.details import record as record_details
from medleyplay.application.lyrics_availability import with_lyrics_availability
from medleyplay.application.rule_schema import read_rules, rules_document
from medleyplay.application.segments import album_song_locations
from medleyplay.application.settings import read_settings
from medleyplay.application.track_artists import artist_names_of
from medleyplay.application.track_facts import track_facts
from medleyplay.domain.accounts import AccountId
from medleyplay.domain.catalog import (
    FAVORITES_RULES,
    Availability,
    Builtin,
    FavoriteAlbum,
    Favorites,
    Playlist,
    PlaylistId,
    SourceId,
    SourceKey,
    SourceState,
    Track,
    TrackDetails,
    TrackId,
    check_playlist_length,
    check_rating,
    favorite_name,
    parse_playlist_name,
    source_availability,
    track_availability,
)
from medleyplay.domain.community import CommunityRating, RatedAs, shown_rating
from medleyplay.domain.details import LONGEST_SONG_MS, Field, Kind, Origin, Value, kind_of
from medleyplay.domain.downloads import DOWNLOAD_KIND, download_target
from medleyplay.domain.enrichers import video_page_of
from medleyplay.domain.errors import ConflictError, InvalidInputError, NotFoundError
from medleyplay.domain.history import (
    KEPT_FOR,
    KEPT_PLAYS,
    PLAY_COUNT_PERIODS,
    PlayCount,
    Played,
    check_listened,
)
from medleyplay.domain.jobs import JobId, JobState
from medleyplay.domain.libraries import LIBRARY_SOURCE, LibraryState, library_of_locator
from medleyplay.domain.links import BILIBILI_SOURCE, PART_LINKS, video_selection
from medleyplay.domain.playback import PlayId
from medleyplay.domain.rules import Rules, TrackFacts, matches
from medleyplay.domain.segments import SEGMENT_SOURCE, parse_segment_locator
from medleyplay.persistence.schema import (
    CommunityRatingRow,
    DownloadRow,
    FavoriteAlbumRow,
    FavoriteArtistRow,
    JobRow,
    LibraryArtistRow,
    LibraryRow,
    PlaylistEntryRow,
    PlaylistRow,
    PlayRow,
    SegmentRow,
    SourceRow,
    TrackRow,
    TrackStateRow,
)


class CatalogService:
    """Read and change the catalog as one Account sees it."""

    def __init__(
        self,
        units: sessionmaker[Session],
        clock: Clock,
        on_change: OnChange | None = None,
        online: Callable[[], bool] = lambda: True,
    ) -> None:
        """Create a service over the database `units` open, telling `on_change` what it changed.

        `online` says whether the Mode is Online, which a Track to download waits for.
        """
        self._units = units
        self._clock = clock
        self._on_change = on_change
        self._online = online

    def add_track(
        self,
        key: SourceKey,
        details: TrackDetails,
        source_details: Mapping[str, object] | None = None,
        origin: Origin = Origin.VIDEO,
    ) -> TrackId:
        """Return the Track for a Source, creating both when the Source is new.

        A Source that already exists returns its Track unchanged, `source_details`
        included, so adding the same link or file twice never makes a second Track.
        The new Track's details are recorded as `origin`'s: a site Track's are its
        video's.
        """
        existing = self._track_of(key)
        if existing is not None:
            return existing
        try:
            with self._units.begin() as db:
                added = TrackId(self.insert_in(db, key, details, source_details, origin).track_id)
        except IntegrityError:
            # Another request added the same Source between the lookup and the insert.
            raced = self._track_of(key)
            if raced is None:
                raise
            return raced
        self._changed("catalog")
        return added

    def insert_in(
        self,
        db: Session,
        key: SourceKey,
        details: TrackDetails,
        source_details: Mapping[str, object] | None = None,
        origin: Origin = Origin.VIDEO,
    ) -> SourceRow:
        """Insert a new Track and Source in the caller's transaction."""
        now = self._clock()
        track = TrackRow(title=details.title, duration_ms=details.duration_ms, added_at=now)
        db.add(track)
        db.flush()
        given: dict[Field, Value | None] = {
            Field.TITLE: details.title,
            Field.ARTIST: details.artist,
            Field.ALBUM: details.album,
            Field.ALBUM_ARTIST: details.album_artist,
            Field.TRACK_NUMBER: details.track_number,
            Field.DISC_NUMBER: details.disc_number,
            Field.YEAR: details.year,
            Field.GENRE: details.genre,
        }
        record_details(
            db, TrackId(track.id), origin, {k: v for k, v in given.items() if v is not None}, now
        )
        source = SourceRow(
            track_id=track.id,
            kind=key.kind,
            locator=key.locator,
            details=dict(source_details or {}),
        )
        db.add(source)
        db.flush()
        return source

    def announce_added(self) -> None:
        """Notify readers after a batch of new Tracks commits."""
        self._changed("catalog")

    def online(self) -> bool:
        """Return whether the Mode is Online, which decides what can play."""
        return self._online()

    def list_tracks(self, account_id: AccountId, *, online: bool | None = None) -> list[Track]:
        """Return every Track, oldest first, with `account_id`'s own state.

        What can play follows `online`, or the Mode now when it is `None`.
        """
        online = self._online() if online is None else online
        with self._units() as db:
            rows = db.execute(_tracks_for(account_id).order_by(TrackRow.id)).all()
            sources = _source_reads(db)
            available = _availability(db, sources, online=online)
            download_times = _download_times(sources)
            downloaded = set(download_times)
            local = {source.track_id for source in sources if source.kind == LIBRARY_SOURCE}
            sites = _site_sources(db)
            locations = album_song_locations(db)
            segment_of = {song: album for song, (album, _) in locations.items()}
            failed = _album_download_failures(_download_failures(db, sites, downloaded), segment_of)
            dismissed = _dismissed_downloads(failed, local | downloaded, segment_of)
            split = set(segment_of.values())
            videos = _videos_of(
                (source.track_id, source.kind, source.locator) for source in sources
            )
            album_from_ms = read_settings(db).album_from_ms
            community = _community_ratings(db, select(CommunityRatingRow), segment_of)
            rated = album_ratings_of(db, account_id)
            artists = artist_names_of(db)
            tracks = [
                _to_track(
                    track,
                    state,
                    available[track.id],
                    downloaded_at=_download_time(
                        download_times, track.id, segment_of.get(TrackId(track.id), track.id)
                    ),
                    download_failed=track.id in failed,
                    download_failure_job_id=failed.get(track.id),
                    download_dismissed=track.id in dismissed,
                    site=sites[track.id].kind if track.id in sites else None,
                    joined=_is_joined(sites.get(track.id)),
                    # A song came from the video its album file did.
                    video=videos.get(segment_of.get(TrackId(track.id), track.id)),
                    segment_location=locations.get(TrackId(track.id)),
                    split=track.id in split,
                    album_from_ms=album_from_ms,
                    community=community.get(TrackId(track.id)),
                    album_rating=rated.stars_of(*library_album_of(track)),
                    artists=tuple(written for written, _ in artists.get(track.id, ())),
                    artist_ids=tuple(artist_id for _, artist_id in artists.get(track.id, ())),
                )
                for track, state in rows
            ]
            return with_lyrics_availability(db, tracks, segment_of)

    def get_track(self, account_id: AccountId, track_id: TrackId) -> Track:
        """Return one Track with `account_id`'s own state."""
        with self._units() as db:
            found = db.execute(_tracks_for(account_id).where(TrackRow.id == track_id)).one_or_none()
            if found is None:
                raise _no_track(track_id)
            locations = album_song_locations(db)
            segment_of = {song: album for song, (album, _) in locations.items()}
            looked_at = segment_of.get(track_id, track_id)
            related = SourceRow.track_id.in_({looked_at, track_id})
            sources = _source_reads(db, related)
            available = _availability(db, sources, online=self._online())
            download_times = _download_times(sources)
            downloaded = set(download_times)
            sites = _site_sources(db, related)
            split_song = {track_id: looked_at} if track_id != looked_at else {}
            failed = _album_download_failures(_download_failures(db, sites, downloaded), split_song)
            dismissed = _dismissed_downloads(
                failed, downloaded | _library_tracks(db, related), split_song
            )
            videos = _video_pages(db, SourceRow.track_id == looked_at)
            album_from_ms = read_settings(db).album_from_ms
            rated = select(CommunityRatingRow).where(
                CommunityRatingRow.track_id.in_({track_id, looked_at})
            )
            community = _community_ratings(db, rated, segment_of)
            album_rating = album_ratings_of(db, account_id).stars_of(*library_album_of(found[0]))
            artists = artist_names_of(db, track_id).get(track_id, ())
            track = _to_track(
                *found,
                available[track_id],
                downloaded_at=_download_time(download_times, track_id, looked_at),
                download_failed=track_id in failed,
                download_failure_job_id=failed.get(track_id),
                download_dismissed=track_id in dismissed,
                site=sites[track_id].kind if track_id in sites else None,
                joined=_is_joined(sites.get(track_id)),
                video=videos.get(looked_at),
                segment_location=locations.get(track_id),
                split=track_id in segment_of.values(),
                album_from_ms=album_from_ms,
                community=community.get(track_id),
                album_rating=album_rating,
                artists=tuple(written for written, _ in artists),
                artist_ids=tuple(artist_id for _, artist_id in artists),
            )
            return with_lyrics_availability(db, [track], segment_of)[0]

    def set_favorite(self, account_id: AccountId, track_id: TrackId, *, favorite: bool) -> Track:
        """Mark or unmark a Track as one of `account_id`'s favorites."""
        self._upsert_state(account_id, track_id, favorite=favorite)
        return self.get_track(account_id, track_id)

    def favorites(self, account_id: AccountId) -> Favorites:
        """Return the artists `account_id` favorited, by id, and its albums, by name."""
        with self._units() as db:
            artists = db.scalars(
                select(FavoriteArtistRow.artist_id)
                .join(LibraryArtistRow, LibraryArtistRow.id == FavoriteArtistRow.artist_id)
                .where(FavoriteArtistRow.account_id == account_id)
                .order_by(LibraryArtistRow.name, LibraryArtistRow.id)
            ).all()
            albums = db.execute(
                select(FavoriteAlbumRow.artist, FavoriteAlbumRow.album)
                .where(FavoriteAlbumRow.account_id == account_id)
                .order_by(FavoriteAlbumRow.artist_key, FavoriteAlbumRow.album_key)
            ).all()
        return Favorites(
            artists=tuple(artists),
            albums=tuple(FavoriteAlbum(artist=artist, name=album) for artist, album in albums),
        )

    def set_artist_favorite(self, account_id: AccountId, artist_id: str, *, favorite: bool) -> None:
        """Mark or unmark the Library's artist `artist_id` as one of `account_id`'s favorites."""
        with self._units.begin() as db:
            if db.get(LibraryArtistRow, artist_id) is None:
                message = "There is no such artist."
                raise NotFoundError(message)
            if not favorite:
                db.execute(
                    delete(FavoriteArtistRow).where(
                        FavoriteArtistRow.account_id == account_id,
                        FavoriteArtistRow.artist_id == artist_id,
                    )
                )
                return
            db.execute(
                insert(FavoriteArtistRow)
                .values(account_id=account_id, artist_id=artist_id)
                .on_conflict_do_nothing()
            )

    def set_album_favorite(
        self, account_id: AccountId, artist: str, name: str, *, favorite: bool
    ) -> None:
        """Mark or unmark the album `name` by `artist`, which may be blank, as a favorite."""
        shown_artist, artist_key = favorite_name(artist, what="An album's artist", blank=True)
        shown, album_key = favorite_name(name, what="An album's name")
        with self._units.begin() as db:
            if not favorite:
                db.execute(
                    delete(FavoriteAlbumRow).where(
                        FavoriteAlbumRow.account_id == account_id,
                        FavoriteAlbumRow.artist_key == artist_key,
                        FavoriteAlbumRow.album_key == album_key,
                    )
                )
                return
            db.execute(
                insert(FavoriteAlbumRow)
                .values(
                    account_id=account_id,
                    artist_key=artist_key,
                    album_key=album_key,
                    artist=shown_artist,
                    album=shown,
                )
                .on_conflict_do_update(
                    index_elements=["account_id", "artist_key", "album_key"],
                    set_={"artist": shown_artist, "album": shown},
                )
            )

    def set_rating(self, account_id: AccountId, track_id: TrackId, rating: int | None) -> Track:
        """Give a Track 1-5 stars from `account_id`, or clear the rating with `None`."""
        check_rating(rating)
        self._upsert_state(account_id, track_id, rating=rating)
        return self.get_track(account_id, track_id)

    def record_play(
        self,
        account_id: AccountId,
        play_id: PlayId,
        track_id: TrackId,
        played_at: datetime,
        listened_ms: int | None = None,
    ) -> Track:
        """Record that `account_id` played a Track at `played_at`, no later than now.

        The id is the client's own choice, so sending a play again counts it once;
        sending its id with another Track is refused. `listened_ms`, how long it has
        been listened to so far, is noted as `note_listened` notes it.
        """
        check_listened(listened_ms)
        when = min(played_at, self._clock())
        recorded_now = False
        try:
            with self._units.begin() as db:
                if db.get(TrackRow, track_id) is None:
                    raise _no_track(track_id)
                recorded = db.get(PlayRow, (account_id, play_id))
                if recorded is None:
                    now = self._clock()
                    db.add(
                        PlayRow(
                            account_id=account_id,
                            id=play_id,
                            track_id=track_id,
                            played_at=when,
                            recorded_at=now,
                        )
                    )
                    db.flush()
                    _count_play(db, account_id, track_id, when)
                    _forget_old_plays(db, account_id, now)
                    recorded_now = True
                elif recorded.track_id != track_id:
                    raise _another_track(play_id)
        except IntegrityError:
            # The same play arrived twice at once, and the other request recorded it.
            with self._units() as db:
                raced = db.get(PlayRow, (account_id, play_id))
            if raced is None:
                raise
            if raced.track_id != track_id:
                raise _another_track(play_id) from None
        if listened_ms is not None:
            self.note_listened(account_id, play_id, listened_ms)
        if recorded_now:
            self._changed("catalog")
        return self.get_track(account_id, track_id)

    def note_listened(self, account_id: AccountId, play_id: PlayId, listened_ms: int) -> None:
        """Note that the Account's play `play_id` has been listened to for `listened_ms`.

        The longest time noted stays, so a time sent again or late changes nothing,
        and a time past the Track's length counts as its length. A play the server
        doesn't have, or has forgotten, is not found: noting a time never counts a play.
        """
        check_listened(listened_ms)
        with self._units.begin() as db:
            play = db.get(PlayRow, (account_id, play_id))
            if play is None:
                message = f"No play has the id {play_id}."
                raise NotFoundError(message)
            track = db.get(TrackRow, play.track_id)
            length = None if track is None else track.duration_ms
            heard = listened_ms if length is None else min(listened_ms, length)
            _note_listened(db, account_id, play_id, TrackId(play.track_id), heard)

    def history(self, account_id: AccountId, *, limit: int) -> tuple[Played, ...]:
        """Return up to `limit` of the Account's plays it hasn't cleared, newest first."""
        if not 1 <= limit <= KEPT_PLAYS:
            message = f"History shows 1 to {KEPT_PLAYS} songs, not {limit}."
            raise InvalidInputError(message)
        with self._units() as db:
            rows = db.scalars(
                select(PlayRow)
                .where(PlayRow.account_id == account_id, PlayRow.cleared.is_(False))
                .order_by(PlayRow.played_at.desc(), PlayRow.id)
                .limit(limit)
            ).all()
            return tuple(
                Played(PlayId(row.id), TrackId(row.track_id), row.played_at) for row in rows
            )

    def play_counts(self, account_id: AccountId, *, days: int | None) -> dict[TrackId, PlayCount]:
        """Return how often and how long the Account played each Track it played.

        Over the last `days`, from its plays, cleared ones too; with no `days`, over
        all time, from each Track's own counts, which outlast the plays.
        """
        if days is None:
            with self._units() as db:
                states = db.scalars(
                    select(TrackStateRow).where(
                        TrackStateRow.account_id == account_id, TrackStateRow.play_count > 0
                    )
                ).all()
                return {
                    TrackId(state.track_id): PlayCount(
                        state.play_count, state.listened_ms, state.timed_plays
                    )
                    for state in states
                }
        if days not in PLAY_COUNT_PERIODS:
            message = f"Plays are counted over 7 or 30 days, not {days}."
            raise InvalidInputError(message)
        since = self._clock() - timedelta(days=days)
        with self._units() as db:
            rows = db.execute(
                select(
                    PlayRow.track_id,
                    func.count(),
                    func.sum(PlayRow.listened_ms),
                    func.count(PlayRow.listened_ms),
                )
                .where(PlayRow.account_id == account_id, PlayRow.played_at >= since)
                .group_by(PlayRow.track_id)
            ).all()
            return {
                # A sum over no timed plays is NULL.
                TrackId(track_id): PlayCount(plays, listened or 0, timed)
                for track_id, plays, listened, timed in rows
            }

    def clear_history(self, account_id: AccountId) -> None:
        """Hide every play the Account made from its History; each still counts once."""
        with self._units.begin() as db:
            db.execute(
                update(PlayRow)
                .where(PlayRow.account_id == account_id, PlayRow.cleared.is_(False))
                .values(cleared=True)
            )

    def put_playlist(
        self,
        account_id: AccountId,
        playlist_id: PlaylistId,
        name: str,
        track_ids: Sequence[TrackId] | None = None,
        *,
        rules: Rules | None = None,
        keep_downloaded: bool = False,
    ) -> tuple[Playlist, bool]:
        """Create or replace a Playlist under a client-chosen id; return it and whether it is new.

        A plain Playlist has `track_ids`, a smart one `rules`, never both. Sending
        the same Playlist again changes nothing, not even its update time. An id
        that belongs to another Account is refused.
        """
        if track_ids is not None and rules is not None:
            message = "A Playlist has Tracks or rules, not both."
            raise InvalidInputError(message)
        clean_name, entries = parse_playlist_name(name), tuple(track_ids or ())
        check_playlist_length(entries)
        document = None if rules is None else rules_document(rules)
        with self._units.begin() as db:
            _check_tracks_exist(db, entries)
            row = db.get(PlaylistRow, playlist_id)
            created = row is None
            if row is None:
                now = self._clock()
                row = PlaylistRow(
                    id=playlist_id, account_id=account_id, name=clean_name, created_at=now
                )
                db.add(row)
            elif row.account_id != account_id:
                message = f"The Playlist id {playlist_id} is already in use."
                raise ConflictError(message)
            elif row.builtin is not None:
                message = (
                    f"{row.name} is kept by the server; only its Keep downloaded switch changes."
                )
                raise ConflictError(message)
            wanted = (clean_name, entries, document, keep_downloaded)
            changed = created or _stored(db, row) != wanted
            if changed:
                row.name, row.rules, row.keep_downloaded = clean_name, document, keep_downloaded
                row.updated_at = self._clock()
                db.flush()
                db.execute(delete(PlaylistEntryRow).where(PlaylistEntryRow.playlist_id == row.id))
                db.add_all(
                    PlaylistEntryRow(playlist_id=row.id, position=position, track_id=track_id)
                    for position, track_id in enumerate(entries)
                )
            db.flush()
            saved = _to_playlist(db, row, self._clock()), created
        if changed:
            self._changed("catalog")
        return saved

    def ensure_builtin_playlists(self) -> None:
        """Give every Account the built-in Playlists it doesn't have, such as Favorites."""
        with self._units.begin() as db:
            ensure_builtin_playlists(db, self._clock())

    def set_keep_downloaded(
        self, account_id: AccountId, playlist_id: PlaylistId, *, keep: bool
    ) -> Playlist:
        """Switch whether one of `account_id`'s Playlists keeps its Tracks downloaded.

        Any Playlist's switch changes this way, Favorites' included; switching it to
        what it is changes nothing.
        """
        with self._units.begin() as db:
            row = _owned_playlist(db, account_id, playlist_id)
            changed = row.keep_downloaded != keep
            if changed:
                row.keep_downloaded = keep
                row.updated_at = self._clock()
                db.flush()
            saved = _to_playlist(db, row, self._clock())
        if changed:
            self._changed("catalog")
        return saved

    def list_playlists(self, account_id: AccountId) -> list[Playlist]:
        """Return `account_id`'s Playlists: the built-in ones first, then the rest by name."""
        with self._units() as db:
            rows = db.scalars(
                select(PlaylistRow)
                .where(PlaylistRow.account_id == account_id)
                .order_by(PlaylistRow.builtin.is_(None), PlaylistRow.name, PlaylistRow.id)
            ).all()
            sole_ruleset = sum(row.rules is not None for row in rows) == 1
            facts = cache(lambda: track_facts(db, account_id))
            return [
                _to_playlist(db, row, self._clock(), facts=facts, project_favorites=sole_ruleset)
                for row in rows
            ]

    def get_playlist(self, account_id: AccountId, playlist_id: PlaylistId) -> Playlist:
        """Return one of `account_id`'s Playlists; another Account's is not found."""
        with self._units() as db:
            return _to_playlist(db, _owned_playlist(db, account_id, playlist_id), self._clock())

    def delete_playlist(self, account_id: AccountId, playlist_id: PlaylistId) -> None:
        """Delete one of `account_id`'s Playlists; deleting a missing one does nothing.

        A built-in Playlist, such as Favorites, can't be deleted.
        """
        with self._units.begin() as db:
            deleted = (
                db.connection()
                .execute(
                    delete(PlaylistRow).where(
                        PlaylistRow.id == playlist_id,
                        PlaylistRow.account_id == account_id,
                        PlaylistRow.builtin.is_(None),
                    )
                )
                .rowcount
            )
            kept = None if deleted else db.get(PlaylistRow, playlist_id)
            if kept is not None and kept.account_id == account_id:
                message = f"{kept.name} is kept by the server and can't be deleted."
                raise ConflictError(message)
        if deleted:
            self._changed("catalog")

    def _track_of(self, key: SourceKey) -> TrackId | None:
        with self._units() as db:
            found = db.scalar(
                select(SourceRow.track_id).where(
                    SourceRow.kind == key.kind, SourceRow.locator == key.locator
                )
            )
        return None if found is None else TrackId(found)

    def _upsert_state(self, account_id: AccountId, track_id: TrackId, **values: object) -> None:
        with self._units.begin() as db:
            if db.get(TrackRow, track_id) is None:
                raise _no_track(track_id)
            db.execute(
                insert(TrackStateRow)
                .values(account_id=account_id, track_id=track_id, **values)
                .on_conflict_do_update(index_elements=["account_id", "track_id"], set_=values)
            )
        self._changed("catalog")

    def _changed(self, what: str) -> None:
        if self._on_change is not None:
            self._on_change(what)


def _tracks_for(account_id: AccountId) -> Select[TrackRow, TrackStateRow]:
    # An outer join: the state is None for a Track this Account has never touched.
    return select(TrackRow, TrackStateRow).outerjoin(
        TrackStateRow,
        (TrackStateRow.track_id == TrackRow.id) & (TrackStateRow.account_id == account_id),
    )


def _forget_old_plays(db: Session, account_id: AccountId, now: datetime) -> None:
    # A play is forgotten once it is old enough that it won't be sent again and
    # History, at its longest, no longer shows it.
    newest = (
        select(PlayRow.id)
        .where(PlayRow.account_id == account_id)
        .order_by(PlayRow.played_at.desc(), PlayRow.id)
        .limit(KEPT_PLAYS)
    )
    db.execute(
        delete(PlayRow).where(
            PlayRow.account_id == account_id,
            PlayRow.recorded_at < now - KEPT_FOR,
            PlayRow.id.not_in(newest),
        )
    )


def _note_listened(
    db: Session, account_id: AccountId, play_id: PlayId, track_id: TrackId, listened_ms: int
) -> None:
    # The Track's totals change first, by how much longer this play now is, so the
    # write lock is taken before the play's time is read; a shorter time sent late
    # changes neither.
    before = (
        select(PlayRow.listened_ms)
        .where(PlayRow.account_id == account_id, PlayRow.id == play_id)
        .scalar_subquery()
    )
    db.execute(
        update(TrackStateRow)
        .where(
            TrackStateRow.account_id == account_id,
            TrackStateRow.track_id == track_id,
            before.is_(None) | (before < listened_ms),
        )
        .values(
            listened_ms=TrackStateRow.listened_ms + listened_ms - func.coalesce(before, 0),
            timed_plays=TrackStateRow.timed_plays + case((before.is_(None), 1), else_=0),
        )
        .execution_options(synchronize_session=False)
    )
    db.execute(
        update(PlayRow)
        .where(
            PlayRow.account_id == account_id,
            PlayRow.id == play_id,
            PlayRow.listened_ms.is_(None) | (PlayRow.listened_ms < listened_ms),
        )
        .values(listened_ms=listened_ms)
        .execution_options(synchronize_session=False)
    )


def _count_play(db: Session, account_id: AccountId, track_id: TrackId, when: datetime) -> None:
    played = insert(TrackStateRow).values(
        account_id=account_id, track_id=track_id, play_count=1, last_played_at=when
    )
    # A play recorded late, such as from a device that was away, keeps a later play the latest.
    latest = case(
        (
            TrackStateRow.last_played_at.is_(None)
            | (TrackStateRow.last_played_at < played.excluded.last_played_at),
            played.excluded.last_played_at,
        ),
        else_=TrackStateRow.last_played_at,
    )
    db.execute(
        played.on_conflict_do_update(
            index_elements=["account_id", "track_id"],
            set_={"play_count": TrackStateRow.play_count + 1, "last_played_at": latest},
        )
    )


@dataclass(frozen=True, slots=True)
class _SourceRead:
    id: int
    track_id: int
    kind: str
    locator: str
    state: str
    downloaded_at: datetime | None


def _source_reads(db: Session, *where: ColumnElement[bool]) -> list[_SourceRead]:
    query = select(
        SourceRow.id,
        SourceRow.track_id,
        SourceRow.kind,
        SourceRow.locator,
        SourceRow.state,
        DownloadRow.downloaded_at,
    ).outerjoin(DownloadRow, DownloadRow.source_id == SourceRow.id)
    return [_SourceRead(*row) for row in db.execute(query.where(*where).order_by(SourceRow.id))]


def _availability(
    db: Session, sources: Sequence[_SourceRead], *, online: bool
) -> defaultdict[int, Availability]:
    # A Library's Source can play only while its Library is online; another kind must
    # be downloaded, which waits while the Mode is Offline. A Source with a Download
    # plays it, whatever its state. A song plays as its album file's Source does.
    mounted = {row.id: row.state == LibraryState.ONLINE for row in db.scalars(select(LibraryRow))}

    def of(source: _SourceRead) -> Availability:
        if source.downloaded_at is not None:
            return Availability.OK
        if source.kind != LIBRARY_SOURCE:
            state = source_availability(SourceState(source.state), online=True)
            return Availability.WAITING_ONLINE if state is Availability.OK and not online else state
        reachable = mounted.get(library_of_locator(source.locator), False)
        return source_availability(SourceState(source.state), online=reachable)

    album_of = {
        row.id: parse_segment_locator(row.locator)[0]
        for row in sources
        if row.kind == SEGMENT_SOURCE
    }
    album_ids = set(album_of.values())
    albums = {row.id: row for row in sources if row.id in album_ids}
    missing = album_ids.difference(albums)
    if missing:
        albums.update((row.id, row) for row in _source_reads(db, SourceRow.id.in_(missing)))
    per_track: defaultdict[int, list[Availability]] = defaultdict(list)
    for source in sources:
        if source.kind == SEGMENT_SOURCE:
            album = albums.get(album_of[source.id])
            per_track[source.track_id].append(Availability.MISSING if album is None else of(album))
        else:
            per_track[source.track_id].append(of(source))
    found: defaultdict[int, Availability] = defaultdict(lambda: Availability.MISSING)
    found.update({track: track_availability(each) for track, each in per_track.items()})
    return found


def _download_times(sources: Iterable[_SourceRead]) -> dict[int, datetime]:
    latest: dict[int, datetime] = {}
    for source in sources:
        when = source.downloaded_at
        if when is not None and when >= latest.get(source.track_id, when):
            latest[source.track_id] = when
    return latest


def _download_time(times: Mapping[int, datetime], track_id: int, album_id: int) -> datetime | None:
    return max((times[owner] for owner in (track_id, album_id) if owner in times), default=None)


def _downloaded(db: Session, track_ids: Select[int]) -> set[int]:
    # A Track is downloaded while a Download row holds one of its Sources; a cache copy
    # of a zip member doesn't count.
    held = track_ids.join(DownloadRow, DownloadRow.source_id == SourceRow.id)
    return set(db.scalars(held))


def _site_sources(db: Session, *where: ColumnElement[bool]) -> dict[int, SourceRow]:
    """Return the first site Source of each Track that has one, among the Sources `where` keeps."""
    sources = db.scalars(
        select(SourceRow).where(SourceRow.kind.in_(PART_LINKS), *where).order_by(SourceRow.id)
    )
    first: dict[int, SourceRow] = {}
    for source in sources:
        first.setdefault(source.track_id, source)
    return first


def _video_pages(db: Session, *where: ColumnElement[bool]) -> dict[int, str]:
    """Return the page of the video each Track came from, among the Sources `where` keeps."""
    named = select(SourceRow.track_id, SourceRow.kind, SourceRow.locator).where(
        SourceRow.kind.in_({*PART_LINKS, LIBRARY_SOURCE}), *where
    )
    return _videos_of(db.execute(named.order_by(SourceRow.id)))


def _videos_of(rows: Iterable[tuple[int, str, str]]) -> dict[int, str]:
    sources: defaultdict[int, list[tuple[str, str]]] = defaultdict(list)
    for track_id, kind, locator in rows:
        if kind in PART_LINKS or kind == LIBRARY_SOURCE:
            sources[track_id].append((kind, locator))
    return {
        track_id: page
        for track_id, each in sources.items()
        if (page := video_page_of(each)) is not None
    }


def _download_failures(
    db: Session,
    sites: Mapping[int, SourceRow],
    downloaded: set[int],
    *,
    restrict_targets: bool = False,
) -> dict[int, JobId | None]:
    """Map Tracks whose latest Download failed to the failed Job, or None if dismissed."""
    if not sites:
        return {}
    latest = select(func.max(JobRow.id)).where(JobRow.kind == DOWNLOAD_KIND).group_by(JobRow.target)
    if restrict_targets:
        latest = latest.where(
            JobRow.target.in_(download_target(SourceId(source.id)) for source in sites.values())
        )
    rows = db.execute(
        select(JobRow.target, JobRow.id, JobRow.failure_dismissed).where(
            JobRow.id.in_(latest), JobRow.state == JobState.FAILED
        )
    )
    failed = {target: None if dismissed else JobId(job_id) for target, job_id, dismissed in rows}
    return {
        track_id: failed[target]
        for track_id, source in sites.items()
        if track_id not in downloaded and (target := download_target(SourceId(source.id))) in failed
    }


def _is_joined(source: SourceRow | None) -> bool:
    return (
        source is not None
        and source.kind == BILIBILI_SOURCE
        and video_selection(source.locator).joined
    )


def dismissed_download_tracks(db: Session) -> set[int]:
    """Return Tracks hidden by a dismissed download, including songs without saved audio."""
    downloaded = _downloaded(db, select(SourceRow.track_id))
    failures = _download_failures(db, _site_sources(db), downloaded)
    if None not in failures.values():
        return set()
    segment_of = {song: album for song, (album, _) in album_song_locations(db).items()}
    return _dismissed_downloads(
        _album_download_failures(failures, segment_of), _library_tracks(db) | downloaded, segment_of
    )


def is_hidden_by_dismissed_download(db: Session, track_id: TrackId) -> bool:
    """Check dismissal and saved audio on the track and its split parent only."""
    segment_of = {song: album for song, (album, _) in album_song_locations(db, track_id).items()}
    related = SourceRow.track_id.in_({track_id, *segment_of.values()})
    sites = _site_sources(db, related)
    if not sites:
        return False
    downloaded = _downloaded(db, select(SourceRow.track_id).where(related))
    failures = _download_failures(db, sites, downloaded, restrict_targets=True)
    return track_id in _dismissed_downloads(
        _album_download_failures(failures, segment_of),
        _library_tracks(db, related) | downloaded,
        segment_of,
    )


def _library_tracks(db: Session, *where: ColumnElement[bool]) -> set[int]:
    return set(
        db.scalars(select(SourceRow.track_id).where(SourceRow.kind == LIBRARY_SOURCE, *where))
    )


def _album_download_failures(
    failures: dict[int, JobId | None], segment_of: Mapping[TrackId, TrackId]
) -> dict[int, JobId | None]:
    return failures | {
        song: failures[album] for song, album in segment_of.items() if album in failures
    }


def _dismissed_downloads(
    failures: Mapping[int, JobId | None],
    kept_tracks: set[int],
    segment_of: Mapping[TrackId, TrackId],
) -> set[int]:
    return {
        track
        for track, job in failures.items()
        if job is None
        and track not in kept_tracks
        and segment_of.get(TrackId(track)) not in kept_tracks
    }


def _community_ratings(
    db: Session, rated: Select[CommunityRatingRow], segment_of: Mapping[TrackId, TrackId]
) -> dict[TrackId, CommunityRating]:
    """Return the community rating each Track shows, of the ratings `rated` selects.

    A song inside a longer file has no ratings of its own until it is found on its
    own; it shows its album file's rating of the album.
    """
    found: dict[TrackId, list[CommunityRating]] = defaultdict(list)
    for row in db.scalars(rated):
        found[TrackId(row.track_id)].append(
            CommunityRating(row.source, RatedAs(row.rated_as), row.value, row.votes, row.link)
        )
    for song, album in segment_of.items():
        found[song] += [rating for rating in found.get(album, []) if rating.of is RatedAs.ALBUM]
    return {
        track_id: shown
        for track_id, ratings in found.items()
        if (shown := shown_rating(ratings)) is not None
    }


def _to_track(  # noqa: PLR0913 -- a Track's own fields, then what the catalog works out for it
    track: TrackRow,
    state: TrackStateRow | None,
    availability: Availability,
    *,
    downloaded_at: datetime | None,
    download_failed: bool = False,
    download_failure_job_id: JobId | None = None,
    download_dismissed: bool = False,
    site: str | None = None,
    joined: bool = False,
    video: str | None = None,
    segment_location: tuple[TrackId, int] | None = None,
    split: bool = False,
    album_from_ms: int | None = LONGEST_SONG_MS,
    community: CommunityRating | None = None,
    album_rating: int | None = None,
    artists: tuple[str, ...] = (),
    artist_ids: tuple[str, ...] = (),
) -> Track:
    segment_of, segment_start_ms = segment_location or (None, None)
    kind = kind_of(
        None if track.kind is None else Kind(track.kind),
        duration_ms=track.duration_ms,
        split=split,
        segment=segment_of is not None,
        album_from_ms=album_from_ms,
    )
    return Track(
        id=TrackId(track.id),
        details=TrackDetails(
            title=track.title,
            artist=track.artist,
            album=track.album,
            album_artist=track.album_artist,
            duration_ms=track.duration_ms,
            track_number=track.track_number,
            disc_number=track.disc_number,
            year=track.year,
            genre=track.genre,
            cover=track.cover,
        ),
        added_at=track.added_at,
        favorite=state is not None and state.favorite,
        rating=None if state is None else state.rating,
        play_count=0 if state is None else state.play_count,
        last_played_at=None if state is None else state.last_played_at,
        availability=availability,
        downloaded=downloaded_at is not None,
        downloaded_at=downloaded_at,
        download_failed=download_failed,
        download_failure_job_id=download_failure_job_id,
        download_dismissed=download_dismissed,
        site=site,
        joined=joined,
        video=video,
        segment_of=segment_of,
        segment_start_ms=segment_start_ms,
        split=split,
        kind=kind.kind,
        kind_reason=kind.reason,
        community=community,
        album_rating=album_rating,
        artists=artists or ((track.artist.strip(),) if track.artist.strip() else ()),
        artist_ids=artist_ids,
    )


def _another_track(play_id: PlayId) -> ConflictError:
    return ConflictError(f"The play {play_id} was of another Track.")


def _no_track(track_id: TrackId) -> NotFoundError:
    return NotFoundError(f"No Track has the id {track_id}.")


def _check_tracks_exist(db: Session, track_ids: tuple[TrackId, ...]) -> None:
    wanted = set(track_ids)
    found = set(db.scalars(select(TrackRow.id).where(TrackRow.id.in_(wanted))))
    if missing := sorted(wanted - found):
        message = f"No Tracks have the ids {missing}."
        raise InvalidInputError(message)


def _entries_of(db: Session, playlist_id: PlaylistId) -> tuple[TrackId, ...]:
    return tuple(
        TrackId(track_id)
        for track_id in db.scalars(
            select(PlaylistEntryRow.track_id)
            .where(PlaylistEntryRow.playlist_id == playlist_id)
            .order_by(PlaylistEntryRow.position)
        )
    )


def _stored(db: Session, row: PlaylistRow) -> tuple[object, ...]:
    return (row.name, _entries_of(db, PlaylistId(row.id)), row.rules, row.keep_downloaded)


def _owned_playlist(db: Session, account_id: AccountId, playlist_id: PlaylistId) -> PlaylistRow:
    """Return one of `account_id`'s Playlists; another Account's is not found."""
    row = db.get(PlaylistRow, playlist_id)
    if row is None or row.account_id != account_id:
        message = f"No Playlist has the id {playlist_id}."
        raise NotFoundError(message)
    return row


def _to_playlist(
    db: Session,
    row: PlaylistRow,
    now: datetime,
    *,
    facts: Callable[[], Mapping[TrackId, TrackFacts]] | None = None,
    project_favorites: bool = False,
) -> Playlist:
    playlist_id = PlaylistId(row.id)
    playlist = Playlist(
        playlist_id,
        row.name,
        _entries_of(db, playlist_id),
        row.updated_at,
        keep_downloaded=row.keep_downloaded,
        builtin=None if row.builtin is None else Builtin(row.builtin),
    )
    if row.rules is None:
        return playlist
    try:
        rules = read_rules(row.rules)
    except InvalidInputError as error:
        return replace(playlist, unreadable=str(error))
    account_id = AccountId(row.account_id)
    if project_favorites and playlist.builtin is Builtin.FAVORITES and rules == FAVORITES_RULES:
        matched = _favorite_track_ids(db, account_id)
    else:
        read = track_facts(db, account_id) if facts is None else facts()
        matched = _matching(read, rules, now)
    return replace(playlist, rules=rules, track_ids=matched)


def _favorite_track_ids(db: Session, account_id: AccountId) -> tuple[TrackId, ...]:
    split_file = (
        select(SourceRow.id)
        .join(SegmentRow, SegmentRow.album_source_id == SourceRow.id)
        .where(SourceRow.track_id == TrackRow.id)
        .exists()
    )
    favorites = (
        select(TrackRow.id)
        .join(TrackStateRow, TrackStateRow.track_id == TrackRow.id)
        .where(
            TrackStateRow.account_id == account_id, TrackStateRow.favorite.is_(True), ~split_file
        )
        .order_by(TrackRow.added_at.desc(), TrackRow.id.desc())
    )
    return tuple(TrackId(identifier) for identifier in db.scalars(favorites))


def _matching(
    facts: Mapping[TrackId, TrackFacts], rules: Rules, now: datetime
) -> tuple[TrackId, ...]:
    """Return the Tracks whose facts match `rules`, newest added first."""
    matched = [track_id for track_id, each in facts.items() if matches(rules, each, now)]
    return tuple(
        sorted(matched, key=lambda track_id: (facts[track_id].added_at, track_id), reverse=True)
    )
