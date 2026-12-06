"""One artist under many names: looking the Library's names up, and the links the household chose.

Every artist and album artist name Tracks show is listed once, by its folded form,
with how many Tracks show it. A name may be looked up on MusicBrainz, a Job per
name in MusicBrainz's lane, and what it knows is kept: the artists, best first, and
every name each goes by. The household then links the name to one of them, or to
none; the one going by the name exactly is suggested. Names linked to one artist
count as one artist wherever the Library groups by artist, while every Track keeps
the name as written.

Once a name is linked, Wikidata is asked every name the artist goes by, a Job per
artist in its own lane, for the names MusicBrainz lacks, such as *甲壳虫* for The
Beatles, and for the artist's page there and a photo, kept with the covers. A name
that an artist already linked goes by is offered that artist, with nothing asked of
any site.

An AI model may be asked which of the artists offered each name not linked names,
given a few of its songs, in batches in the AI's lane. What it answers is kept as a
recommendation, with the model that gave it; it links nothing. One may also be asked,
for one artist, which of the names it goes by to show it by, and who it is; what it
answers is kept as a suggestion, which the household may use or not.
"""

from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Final

from sqlalchemy import Nullable, delete, select
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application import Clock
from medleyplay.application.ai import is_set_up, provider_named
from medleyplay.application.artist_credit_renames import (
    CreditRename,
    CreditRenamePreview,
    apply_credit_rename,
    preview_credit_rename,
    written_credits,
)
from medleyplay.application.artist_profiles import (
    ArtistProfile,
    edit_profile,
    profiles_of,
    require_photo_binding,
)
from medleyplay.application.covers import checked_cover, keep_cover
from medleyplay.application.jobs import JobKind, JobService, Lane
from medleyplay.application.plugins import PluginService
from medleyplay.application.scan_covers import NotACoverError, keep_copy
from medleyplay.application.track_artists import every_name_artists, rebind_name
from medleyplay.domain.accounts import Account
from medleyplay.domain.artists import (
    MAX_ABOUT,
    MAX_SHOWN_AS,
    Alias,
    Artist,
    Candidate,
    LookUp,
    artist_key,
    going_by_exactly,
    may_look_up,
    queries_for,
    suggested,
)
from medleyplay.domain.covers import cover_type, is_cover_id
from medleyplay.domain.enrichers import AI_DETAILS, MUSICBRAINZ
from medleyplay.domain.errors import ConflictError, InvalidInputError, NotFoundError
from medleyplay.domain.jobs import Job, JobState, failure_shown_to
from medleyplay.persistence.schema import (
    ArtistAliasRow,
    ArtistHouseholdRow,
    ArtistLinkRow,
    ArtistRecommendationRow,
    ArtistRow,
    ArtistSearchRow,
    ArtistSuggestionRow,
    LibraryArtistProfileRow,
    LibraryArtistRow,
    TrackArtistRow,
    TrackRow,
)
from medleyplay.plugin_api import (
    ARTIST_CHOOSER,
    ARTIST_DESCRIBER,
    ARTIST_FINDER,
    ARTIST_NAME_FINDER,
    MAX_ARTISTS,
    MAX_CHOICES,
    MAX_NAME,
    MAX_NAMES_OFFERED,
    MAX_SONGS_SHOWN,
    ArtistOption,
    NameToChoose,
)
from medleyplay.programs.choose_artists import ChooseArtistsJob, ChosenArtistsResult
from medleyplay.programs.describe_artist import DescribeArtistJob, DescribedArtistResult
from medleyplay.programs.find_artist import (
    FindArtistJob,
    FindArtistNamesJob,
    FoundArtistNamesResult,
    FoundArtistsResult,
)

FIND_ARTIST_KIND: Final = "find_artist"
FINDER: Final = MUSICBRAINZ.name
"""The finder asked: the MusicBrainz plugin, in the lane its enricher keeps to."""
MAX_LOOK_UP: Final = 500
"""The most names looked up at once."""
FIND_ARTIST_NAMES_KIND: Final = "find_artist_names"
NAME_FINDER: Final = "wikipedia"
"""The name finder asked: the plugin that reads Wikidata."""
NAME_FINDER_SPACING: Final = timedelta(seconds=1)
"""The least time between two artists' Jobs; the plugin spaces its own two requests."""
KNOWN_SCORE: Final = 100
"""The score of an artist offered because an artist already linked goes by the name."""
CHOOSE_ARTISTS_KIND: Final = "choose_artists"
CHOOSER: Final = AI_DETAILS.name
"""The chooser asked: the AI plugin, in the lane its enricher keeps to."""
DESCRIBE_ARTIST_KIND: Final = "describe_artist"
DESCRIBER: Final = AI_DETAILS.name
"""The describer asked: the AI plugin, in the lane its enricher keeps to."""

type FindArtistKind = JobKind[FindArtistJob, FoundArtistsResult]
type FindArtistNamesKind = JobKind[FindArtistNamesJob, FoundArtistNamesResult]
type ChooseArtistsKind = JobKind[ChooseArtistsJob, ChosenArtistsResult]
type DescribeArtistKind = JobKind[DescribeArtistJob, DescribedArtistResult]


def find_artist_kind(clock: Clock) -> FindArtistKind:
    """Return the kind of Job that looks a name up, sharing MusicBrainz's pace."""
    return JobKind(
        name=FIND_ARTIST_KIND,
        program="medleyplay.programs.find_artist:FIND_ARTIST_PROGRAM",
        request=FindArtistJob,
        result=FoundArtistsResult,
        complete=partial(_complete, clock=clock),
        points=(ARTIST_FINDER.name,),
        needs_network=True,
        lane_field="finder",
        lanes={FINDER: Lane(spacing=MUSICBRAINZ.spacing, shared=MUSICBRAINZ.name)},
    )


def find_artist_names_kind(clock: Clock, covers_folder: Path) -> FindArtistNamesKind:
    """Return the kind of Job that asks Wikidata every name an artist goes by.

    The photo it finds is kept in `covers_folder`, as an enricher's cover is.
    """
    return JobKind(
        name=FIND_ARTIST_NAMES_KIND,
        program="medleyplay.programs.find_artist:FIND_ARTIST_NAMES_PROGRAM",
        request=FindArtistNamesJob,
        result=FoundArtistNamesResult,
        complete=partial(_complete_names, clock=clock, covers_folder=covers_folder),
        points=(ARTIST_NAME_FINDER.name,),
        needs_network=True,
        lane_field="finder",
        lanes={NAME_FINDER: Lane(spacing=NAME_FINDER_SPACING, shared=NAME_FINDER)},
    )


def choose_artists_kind(clock: Clock) -> ChooseArtistsKind:
    """Return the kind of Job that asks an AI model which artist each name names."""
    return JobKind(
        name=CHOOSE_ARTISTS_KIND,
        program="medleyplay.programs.choose_artists:CHOOSE_ARTISTS_PROGRAM",
        request=ChooseArtistsJob,
        result=ChosenArtistsResult,
        complete=partial(_complete_choices, clock=clock),
        points=(ARTIST_CHOOSER.name,),
        needs_network=True,
        lane_field="chooser",
        lanes={CHOOSER: Lane(spacing=AI_DETAILS.spacing, lends_ai=True, shared=AI_DETAILS.name)},
    )


def describe_artist_kind(clock: Clock) -> DescribeArtistKind:
    """Return the kind of Job that asks an AI model how to name an artist, and who it is."""
    return JobKind(
        name=DESCRIBE_ARTIST_KIND,
        program="medleyplay.programs.describe_artist:DESCRIBE_ARTIST_PROGRAM",
        request=DescribeArtistJob,
        result=DescribedArtistResult,
        complete=partial(_complete_suggestion, clock=clock),
        points=(ARTIST_DESCRIBER.name,),
        needs_network=True,
        lane_field="describer",
        lanes={DESCRIBER: Lane(spacing=AI_DETAILS.spacing, lends_ai=True, shared=AI_DETAILS.name)},
    )


@dataclass(frozen=True)
class ArtistKinds:
    """The kinds of Job the artist service submits.

    They look names up, find an artist's other names, ask an AI model which artist
    each name names, and ask one how to name an artist.
    """

    find: FindArtistKind
    names: FindArtistNamesKind
    choose: ChooseArtistsKind
    describe: DescribeArtistKind


def artist_kinds(clock: Clock, covers_folder: Path) -> ArtistKinds:
    """Return every kind of Job the artist service submits, keeping photos in `covers_folder`."""
    return ArtistKinds(
        find_artist_kind(clock),
        find_artist_names_kind(clock, covers_folder),
        choose_artists_kind(clock),
        describe_artist_kind(clock),
    )


def suggestion_target(artist_id: str) -> str:
    """Return the target of the Job that asks an AI model about the artist `artist_id`."""
    return f"artist-suggestion:{artist_id}"


def find_artist_target(name: str) -> str:
    """Return the target of the Job that looks `name` up."""
    return f"artist:{artist_key(name)}"


@dataclass(frozen=True)
class KnownArtist:
    """An artist MusicBrainz knows, with every name it goes by.

    `page` is its page on Wikidata. `photo` is the cover holding its photo: the
    household's own when `own_photo`, else Wikidata's, with `photo_page`, where it
    comes from. `shown_as` is the name the household shows it by, and `about` the
    household's note about it. Each is `None` until given or chosen.
    """

    artist: Artist
    aliases: tuple[Alias, ...]
    page: str | None = None
    photo: str | None = None
    photo_page: str | None = None
    shown_as: str | None = None
    about: str | None = None
    own_photo: bool = False


@dataclass(frozen=True)
class Recommendation:
    """The artist an AI model recommends linking a name to, or `None` for none, and why."""

    artist_id: str | None
    why: str
    model: str
    host: str
    at: datetime


@dataclass(frozen=True)
class ArtistSuggestion:
    """What an AI model suggests for an artist, and the model that said so.

    `shown_as` is a name to show it by, `None` for none, and `why` says why; `about`
    is a note about it, empty for none.
    """

    shown_as: str | None
    why: str
    about: str
    model: str
    host: str
    at: datetime


@dataclass(frozen=True)
class SuggestionState:
    """Whether an AI model is asked about an artist now, what it last suggested, and why not.

    `waiting` says the asking waits for medleyplay to be Online, or to try again.
    `failure` says why the last asking failed, to the Account that asked and to admins.
    """

    asking: bool
    waiting: bool
    suggestion: ArtistSuggestion | None
    failure: str | None


@dataclass(frozen=True)
class ArtistName:
    """A name the Library's Tracks show as an artist or album artist, and what is known of it.

    `linked` says whether the household chose for it; then `artist_id` is the artist it
    chose, or `None` for none. `candidates` are what MusicBrainz last answered, at
    `looked_at`, and, for a name not linked, the artists already linked that go by
    it, scored 100; best first, as ids and scores. `suggested` is the one to offer.
    `finding` says whether MusicBrainz is asked about the name now, or Wikidata about
    the artist it is linked to.
    """

    name: str
    key: str
    tracks: int
    look_up: LookUp
    linked: bool
    artist_id: str | None
    looked_at: datetime | None
    candidates: tuple[tuple[str, int], ...]
    suggested: str | None
    finding: bool
    recommendation: Recommendation | None = None
    """What an AI model last recommended for the name, while it isn't linked."""
    artist_ids: tuple[str, ...] = ()
    """The Library's artists the name names, its first first; several when artists share it."""
    shown_as: str | None = None
    """The display name when one Library artist uses the credit."""


@dataclass(frozen=True)
class ArtistNames:
    """Every artist name the Library shows, most Tracks first, and the artists they name."""

    names: tuple[ArtistName, ...]
    artists: dict[str, KnownArtist]
    profiles: dict[str, ArtistProfile]


class ArtistService:
    """List the Library's artist names, look them up, and keep the links the household chose."""

    def __init__(
        self,
        units: sessionmaker[Session],
        clock: Clock,
        plugins: PluginService,
        jobs: JobService,
        kinds: ArtistKinds,
        on_change: Callable[[str], None] | None = None,
        *,
        covers_folder: Path,
    ) -> None:
        """Create a service over the database `units` open, telling `on_change` of each change.

        The household's photos of artists are kept in `covers_folder`, with the covers.
        """
        self._covers_folder = covers_folder
        self._units = units
        self._clock = clock
        self._plugins = plugins
        self._jobs = jobs
        self._kind = kinds.find
        self._names_kind = kinds.names
        self._choose_kind = kinds.choose
        self._describe_kind = kinds.describe
        self._on_change = on_change

    def names(self) -> ArtistNames:
        """Return every artist and album artist name Tracks show, and what is known of each."""
        with self._units() as db:
            credit_rows = db.execute(
                select(TrackArtistRow.track_id, TrackArtistRow.written, TrackArtistRow.artist_id)
                .distinct()
                .order_by(TrackArtistRow.track_id)
            ).all()
            links = {row.key: row for row in db.scalars(select(ArtistLinkRow))}
            searches = {row.key: row for row in db.scalars(select(ArtistSearchRow))}
            recommended = {row.key: row for row in db.scalars(select(ArtistRecommendationRow))}
            artists = _known(db)
            library = every_name_artists(db)
            profiles = profiles_of(db)
        finding = _Finding(
            names=self._jobs.active_targets(FIND_ARTIST_KIND),
            artists=self._jobs.active_targets(FIND_ARTIST_NAMES_KIND),
        )
        known_by = _known_by(artists, {row.artist_id for row in links.values()})
        written: dict[str, Counter[str]] = {}
        tracks: dict[str, set[int]] = {}
        active: dict[str, set[str]] = {}
        counted: set[tuple[int, str]] = set()
        for track_id, name, artist_id in credit_rows:
            key = artist_key(name)
            credit = (track_id, name)
            if credit not in counted:
                written.setdefault(key, Counter())[name] += 1
                counted.add(credit)
            tracks.setdefault(key, set()).add(track_id)
            active.setdefault(key, set()).add(artist_id)
        read = _Read(links, searches, artists, known_by, recommended, finding)
        found = [
            replace(
                self._name_of(key, forms.most_common(1)[0][0], len(tracks[key]), read),
                artist_ids=library.get(key, ()),
                shown_as=_active_display_name(active[key], profiles),
            )
            for key, forms in written.items()
        ]
        found.sort(key=lambda each: (-each.tracks, each.key))
        return ArtistNames(tuple(found), artists, profiles)

    def look_up(self, caller: Account, names: Iterable[str]) -> int:
        """Ask MusicBrainz about each name not yet linked; return how many are being asked.

        A name naming no one artist, or with more than the name in it, isn't asked.
        Every artist linked whose names Wikidata hasn't answered yet is asked about too,
        such as one linked while the `wikipedia` plugin was off.
        """
        if FINDER not in self._plugins.available_keys().get(ARTIST_FINDER.name, []):
            message = "Turn on the MusicBrainz plugin to find artists."
            raise ConflictError(message)
        wanted = list(dict.fromkeys(name.strip() for name in names))
        if len(wanted) > MAX_LOOK_UP:
            message = f"Look up at most {MAX_LOOK_UP} names at once."
            raise InvalidInputError(message)
        with self._units() as db:
            linked = set(db.scalars(select(ArtistLinkRow.key)))
        asked = 0
        for name in wanted:
            if may_look_up(name) is not LookUp.YES or artist_key(name) in linked:
                continue
            request = FindArtistJob(name=name[:512], queries=queries_for(name), finder=FINDER)
            self._jobs.submit(self._kind, find_artist_target(name), request, caller.id)
            asked += 1
        with self._units() as db:
            unnamed = db.scalars(
                select(ArtistLinkRow.artist_id)
                .join(ArtistRow, ArtistRow.id == ArtistLinkRow.artist_id)
                .where(ArtistRow.names_at.is_(None))
            ).all()
        self._find_names(caller, unnamed)
        return asked

    def link(self, caller: Account, name: str, artist_id: str | None) -> None:
        """Link `name` to the artist `artist_id`, or to none, in place of any link it had.

        Wikidata is then asked every name the artist goes by, unless it answered before
        or the `wikipedia` plugin is off.
        """
        key = artist_key(name)
        if not key:
            message = "Name the artist to link."
            raise InvalidInputError(message)
        with self._units.begin() as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            if artist_id is not None and db.get(ArtistRow, artist_id) is None:
                message = "MusicBrainz hasn't named that artist for any name here."
                raise NotFoundError(message)
            row = db.get(ArtistLinkRow, key)
            if row is None:
                db.add(
                    ArtistLinkRow(
                        key=key, name=name.strip(), artist_id=artist_id, linked_at=self._clock()
                    )
                )
            else:
                row.name, row.artist_id, row.linked_at = name.strip(), artist_id, self._clock()
            rebind_name(db, name, artist_id)
        self._changed()
        if artist_id is not None:
            with self._units() as db:
                unnamed = db.scalars(
                    select(ArtistRow.id).where(
                        ArtistRow.id == artist_id, ArtistRow.names_at.is_(None)
                    )
                ).all()
            self._find_names(caller, unnamed)

    def recommend(self, caller: Account) -> int:
        """Ask an AI model which artist each name looked up and not linked names.

        Up to `MAX_LOOK_UP` names go in batches of at most `MAX_CHOICES`, each a Job in
        the AI's lane; return how many names are asked about. Asking while a model is
        asked already is refused, so no name is left out unsaid.
        """
        if CHOOSER not in self._plugins.available_keys().get(ARTIST_CHOOSER.name, []):
            message = "Turn on the ai-details plugin to ask an AI model."
            raise ConflictError(message)
        if self.recommending():
            message = "An AI model is being asked already; ask again once it has answered."
            raise ConflictError(message)
        with self._units() as db:
            if not is_set_up(db):
                message = "Set up an AI provider in Settings to ask it."
                raise ConflictError(message)
            songs = _songs_by_artist(db)
        listed = self.names()
        asking = [
            NameToChoose(
                name=each.name[:MAX_NAME],
                songs=songs.get(each.key, ())[:MAX_SONGS_SHOWN],
                options=tuple(
                    _option_of(listed.artists[id_]) for id_, _ in each.candidates[:MAX_ARTISTS]
                ),
            )
            for each in listed.names
            if not each.linked and each.candidates and each.look_up is LookUp.YES
        ][:MAX_LOOK_UP]
        for start in range(0, len(asking), MAX_CHOICES):
            batch = tuple(asking[start : start + MAX_CHOICES])
            target = f"artist-choice:{start // MAX_CHOICES}"
            request = ChooseArtistsJob(names=batch, chooser=CHOOSER)
            self._jobs.submit(self._choose_kind, target, request, caller.id)
        return len(asking)

    def recommending(self) -> bool:
        """Return whether an AI model is being asked which artists the names name."""
        asked = self._jobs.active_targets(CHOOSE_ARTISTS_KIND)
        return any(f"artist-choice:{batch}" in asked for batch in range(MAX_LOOK_UP // MAX_CHOICES))

    def suggest(self, caller: Account, artist_id: str) -> None:
        """Ask an AI model which of the names the artist goes by to show it by, and who it is.

        The names its songs write come first, most songs first, then MusicBrainz's, then
        the rest; the model is shown a few of its songs. Asking while it is asked
        already is refused.
        """
        if DESCRIBER not in self._plugins.available_keys().get(ARTIST_DESCRIBER.name, []):
            message = "Turn on the ai-details plugin to ask an AI model."
            raise ConflictError(message)
        target = suggestion_target(artist_id)
        if self._jobs.active(DESCRIBE_ARTIST_KIND, target) is not None:
            message = "An AI model is being asked already; ask again once it has answered."
            raise ConflictError(message)
        with self._units() as db:
            known = _known(db, only=artist_id).get(artist_id)
            if known is None:
                message = "No site has named that artist."
                raise NotFoundError(message)
            if not is_set_up(db):
                message = "Set up an AI provider in Settings to ask it."
                raise ConflictError(message)
            written, songs = _written_and_songs(db, artist_id)
        names = _offered_names([*written, known.artist.name, *_aliases_by_rank(known)])
        request = DescribeArtistJob(
            artist=_option_of(known), names=names, songs=songs, describer=DESCRIBER
        )
        self._jobs.submit(self._describe_kind, target, request, caller.id)

    def suggestion(self, viewer: Account, artist_id: str) -> SuggestionState:
        """Return whether an AI model is asked about the artist, and what it last suggested.

        A name suggested stands while the artist goes by it.
        """
        target = suggestion_target(artist_id)
        with self._units() as db:
            known = _known(db, only=artist_id).get(artist_id)
            if known is None:
                message = "No site has named that artist."
                raise NotFoundError(message)
            row = db.get(ArtistSuggestionRow, artist_id)
            linked = db.scalars(
                select(ArtistLinkRow.name).where(ArtistLinkRow.artist_id == artist_id)
            ).all()
        suggestion = None
        if row is not None:
            goes_by = {
                artist_key(name)
                for name in [*linked, known.artist.name, *(each.name for each in known.aliases)]
            }
            stands = row.shown_as is not None and artist_key(row.shown_as) in goes_by
            suggestion = ArtistSuggestion(
                shown_as=row.shown_as if stands else None,
                why=row.why if stands else "",
                about=row.about,
                model=row.model,
                host=row.host,
                at=row.answered_at,
            )
        latest = self._jobs.latest(DESCRIBE_ARTIST_KIND, target)
        failed = latest is not None and latest.state is JobState.FAILED
        return SuggestionState(
            asking=latest is not None and latest.state.is_active,
            # Asking needs the network, so it waits while medleyplay is Offline.
            waiting=latest is not None
            and latest.state.is_active
            and (latest.state is JobState.WAITING or not self._jobs.online()),
            suggestion=suggestion,
            failure=(failure_shown_to(latest, viewer) or None) if failed and latest else None,
        )

    def written_credits(self, artist_id: str) -> list[str]:
        """Return the written credits that name this Library artist."""
        with self._units() as db:
            return written_credits(db, artist_id)

    def preview_credit_rename(self, rename: CreditRename) -> CreditRenamePreview:
        """Read the songs a credit rename would change."""
        with self._units() as db:
            db.connection().exec_driver_sql("BEGIN")
            return preview_credit_rename(db, rename)

    def rename_credit(self, rename: CreditRename, revision: str) -> None:
        """Rewrite a credit only if its confirmed preview still matches the Library."""
        with self._units.begin() as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            apply_credit_rename(db, rename, revision, self._clock())
        self._changed()

    def set_details(self, artist_id: str, *, shown_as: str | None, about: str | None) -> None:
        """Keep the name the household shows the artist by, and its note; empty forgets one.

        The songs keep their names as written.
        """
        shown = _chosen(shown_as, MAX_SHOWN_AS, "The name it is shown by")
        note = _chosen(about, MAX_ABOUT, "The note")
        with self._units.begin() as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            now = self._clock()
            row = edit_profile(db, artist_id, now)
            row.shown_as, row.about, row.changed_at = shown, note, now
        self._changed()

    def set_photo(self, artist_id: str, data: bytes) -> None:
        """Make the image `data` the household's photo of the artist, in place of Wikidata's.

        A JPEG, PNG, or WebP image of at most 10 MiB is kept; anything else is refused.
        """
        name = checked_cover(data)
        with self._units.begin() as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            now = self._clock()
            row = edit_profile(db, artist_id, now)
            row.photo, row.changed_at = name, now
            keep_cover(self._covers_folder, name, data)
        self._changed()

    def use_photo(
        self, artist_id: str, cover: str, *, provider_artist_id: str | None = None
    ) -> None:
        """Make the cover `cover`, already kept, the household's photo of the artist.

        Such is an image fetched from a link a model suggested; any name that is no
        cover kept is refused.
        """
        if not is_cover_id(cover):
            message = "There is no such cover."
            raise NotFoundError(message)
        try:
            with (self._covers_folder / cover).open("rb") as file:
                kind = cover_type(file.read(12))
        except OSError:
            kind = None
        if kind is None:
            message = "There is no such cover."
            raise NotFoundError(message)
        with self._units.begin() as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            if provider_artist_id is not None:
                require_photo_binding(db, artist_id, provider_artist_id)
            now = self._clock()
            row = edit_profile(db, artist_id, now)
            row.photo, row.changed_at = cover, now
        self._changed()

    def remove_photo(self, artist_id: str) -> None:
        """Drop the household's photo of the artist, so Wikidata's shows again."""
        with self._units.begin() as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            now = self._clock()
            row = edit_profile(db, artist_id, now)
            row.photo, row.changed_at = None, now
        self._changed()

    def unlink(self, name: str) -> None:
        """Forget the link of `name`, so it is offered again."""
        with self._units.begin() as db:
            db.execute(delete(ArtistLinkRow).where(ArtistLinkRow.key == artist_key(name)))
            rebind_name(db, name, None)
        self._changed()

    def _find_names(self, caller: Account, artist_ids: Iterable[str | None]) -> None:
        """Ask Wikidata every name each artist goes by, while the `wikipedia` plugin is on."""
        if NAME_FINDER not in self._plugins.available_keys().get(ARTIST_NAME_FINDER.name, []):
            return
        for artist_id in dict.fromkeys(artist_ids):
            if artist_id is not None:
                request = FindArtistNamesJob(artist_id=artist_id, finder=NAME_FINDER)
                self._jobs.submit(self._names_kind, f"artist-names:{artist_id}", request, caller.id)

    def _name_of(self, key: str, name: str, tracks: int, read: "_Read") -> ArtistName:
        link = read.links.get(key)
        search = read.searches.get(key)
        artists, recommended = read.artists, read.recommended.get(key)
        found = () if search is None else _found_of(search)
        if link is None and may_look_up(name) is LookUp.YES:
            found = _with_known(found, read.known_by.get(key, set()))
        offered = {id_ for id_, _ in found[:MAX_ARTISTS]}
        if recommended is not None and set(recommended.offered) != offered:
            recommended = None
        candidates = [
            Candidate(artists[id_].artist, score, artists[id_].aliases)
            for id_, score in found
            if id_ in artists
        ]
        return ArtistName(
            name=name,
            key=key,
            tracks=tracks,
            look_up=may_look_up(name),
            linked=link is not None,
            artist_id=None if link is None else link.artist_id,
            looked_at=None if search is None else search.looked_at,
            candidates=found,
            suggested=suggested(name, candidates),
            finding=read.finding.of(key, None if link is None else link.artist_id),
            recommendation=None
            if link is not None or recommended is None
            else Recommendation(
                artist_id=recommended.artist_id,
                why=recommended.why,
                model=recommended.model,
                host=recommended.host,
                at=recommended.answered_at,
            ),
        )

    def _changed(self) -> None:
        if self._on_change is not None:
            self._on_change("catalog")


def _active_display_name(active: set[str], profiles: dict[str, ArtistProfile]) -> str | None:
    if len(active) != 1:
        return None
    profile = profiles.get(next(iter(active)))
    return None if profile is None else profile.shown_as


def _complete(db: Session, job: Job, result: FoundArtistsResult, *, clock: Clock) -> None:
    """Keep the artists MusicBrainz knows by the name, and that it was asked; a rerun agrees."""
    del job
    now = clock()
    for found in result.artists:
        row = db.get(ArtistRow, found.id)
        if row is None:
            row = ArtistRow(id=found.id, found_at=now)
            db.add(row)
        row.name, row.sort_name = found.name, found.sort_name
        row.disambiguation, row.country, row.found_at = found.disambiguation, found.country, now
        db.execute(
            delete(ArtistAliasRow).where(
                ArtistAliasRow.artist_id == found.id, ArtistAliasRow.origin == result.finder
            )
        )
        db.flush()
        db.add_all(
            ArtistAliasRow(
                artist_id=found.id,
                origin=result.finder,
                name=alias.name,
                key=artist_key(alias.name),
                locale=alias.locale,
                primary=alias.primary,
            )
            for alias in {each.name: each for each in found.aliases}.values()
        )
    key = artist_key(result.name)
    search = db.get(ArtistSearchRow, key)
    found_ids = [{"id": each.id, "score": each.score} for each in result.artists]
    if search is None:
        db.add(ArtistSearchRow(key=key, name=result.name, found=found_ids, looked_at=now))
    else:
        search.name, search.found, search.looked_at = result.name, found_ids, now


@dataclass(frozen=True)
class _Read:
    """What the names are listed from: links, searches, artists, and recommendations by key."""

    links: dict[str, ArtistLinkRow]
    searches: dict[str, ArtistSearchRow]
    artists: dict[str, KnownArtist]
    known_by: dict[str, set[str]]
    recommended: dict[str, ArtistRecommendationRow]
    finding: "_Finding"


@dataclass(frozen=True)
class _Finding:
    """The names MusicBrainz is asked about, and the artists Wikidata is, by Job target."""

    names: set[str]
    artists: set[str]

    def of(self, key: str, artist_id: str | None) -> bool:
        """Return whether MusicBrainz is asked about the name, or Wikidata about its artist."""
        return f"artist:{key}" in self.names or (
            artist_id is not None and f"artist-names:{artist_id}" in self.artists
        )


def _complete_choices(db: Session, job: Job, result: ChosenArtistsResult, *, clock: Clock) -> None:
    """Keep what the model recommended for each name, with the model that answered.

    A recommendation of an artist no longer known is left out.
    """
    del job
    offered = {artist_key(each.name): list(each.artist_ids) for each in result.offered}
    named = provider_named(db, result.ai_answered or None)
    model, host = named if named is not None else ("an AI model", "")
    now = clock()
    for chosen in result.chosen:
        if chosen.artist_id is not None and db.get(ArtistRow, chosen.artist_id) is None:
            continue
        key = artist_key(chosen.name)
        row = db.get(ArtistRecommendationRow, key) or ArtistRecommendationRow(key=key)
        row.name, row.artist_id, row.why = chosen.name, chosen.artist_id, chosen.why[:300]
        row.offered = offered.get(key, [])
        row.model, row.host, row.answered_at = model, host, now
        db.add(row)


def _complete_suggestion(
    db: Session, job: Job, result: DescribedArtistResult, *, clock: Clock
) -> None:
    """Keep what the model suggested for the artist, with the model that answered.

    A suggestion for an artist no longer known is dropped.
    """
    artist_id = job.target.removeprefix(suggestion_target(""))
    if db.get(ArtistRow, artist_id) is None:
        return
    named = provider_named(db, result.ai_answered or None)
    model, host = named if named is not None else ("an AI model", "")
    row = db.get(ArtistSuggestionRow, artist_id) or ArtistSuggestionRow(artist_id=artist_id)
    row.offered, row.shown_as, row.why = list(result.offered), result.shown_as, result.why
    row.about, row.model, row.host, row.answered_at = result.about, model, host, clock()
    db.add(row)


def _written_and_songs(db: Session, artist_id: str) -> tuple[list[str], tuple[str, ...]]:
    """Return the names the artist's songs write, most songs first, and a few of its songs.

    Its songs are those whose artist or album artist is a name linked to it.
    """
    keys = set(db.scalars(select(ArtistLinkRow.key).where(ArtistLinkRow.artist_id == artist_id)))
    written: Counter[str] = Counter()
    songs: dict[int, str] = {}
    for track_id, name, title, album in _names_shown(db):
        if artist_key(name) in keys:
            written[name] += 1
            if title and len(songs) < MAX_SONGS_SHOWN:
                songs.setdefault(track_id, (f"{title} — {album}" if album else title)[:MAX_NAME])
    return [name for name, _ in written.most_common()], tuple(songs.values())


def _aliases_by_rank(known: KnownArtist) -> list[str]:
    """Return the other names the artist goes by, each locale's primary name first."""
    return [each.name for each in sorted(known.aliases, key=lambda each: not each.primary)]


def _offered_names(names: list[str]) -> tuple[str, ...]:
    """Return `names` once each, as names compare, up to as many as a describer is offered."""
    seen: dict[str, str] = {}
    for name in names:
        trimmed = name.strip()[:MAX_NAME]
        if trimmed:
            seen.setdefault(artist_key(trimmed), trimmed)
    return tuple(seen.values())[:MAX_NAMES_OFFERED]


def _songs_by_artist(db: Session) -> dict[str, tuple[str, ...]]:
    """Return a few songs of each artist or album artist name, by the name's key.

    Each is `title — album`, or its title alone, cut to a name's length.
    """
    found: dict[str, dict[int, str]] = {}
    for track_id, name, title, album in _names_shown(db):
        if title:
            shown = found.setdefault(artist_key(name), {})
            if len(shown) < MAX_SONGS_SHOWN:
                shown.setdefault(track_id, (f"{title} — {album}" if album else title)[:MAX_NAME])
    return {key: tuple(shown.values()) for key, shown in found.items()}


def _names_shown(db: Session) -> list[tuple[int, str, str, str]]:
    """Return each artist name each Track shows, once, with the Track's title and album.

    A name split into several artists is each of them.
    """
    rows = db.execute(
        select(TrackArtistRow.track_id, TrackArtistRow.written, TrackRow.title, TrackRow.album)
        .join(TrackRow, TrackRow.id == TrackArtistRow.track_id)
        .distinct()
        .order_by(TrackArtistRow.track_id)
    )
    return [(track_id, written, title, album) for track_id, written, title, album in rows]


def _option_of(known: KnownArtist) -> ArtistOption:
    artist = known.artist
    return ArtistOption(
        id=artist.id,
        name=artist.name[:512],
        disambiguation=artist.disambiguation[:512],
        country=artist.country[:8],
    )


def _complete_names(
    db: Session, job: Job, result: FoundArtistNamesResult, *, clock: Clock, covers_folder: Path
) -> None:
    """Keep every name the finder knows the artist by, its page, and its photo.

    Each replaces what the finder gave before.
    """
    del job
    row = db.get(ArtistRow, result.artist_id)
    if row is None:
        return
    db.execute(
        delete(ArtistAliasRow).where(
            ArtistAliasRow.artist_id == result.artist_id, ArtistAliasRow.origin == result.finder
        )
    )
    db.flush()
    db.add_all(
        ArtistAliasRow(
            artist_id=result.artist_id,
            origin=result.finder,
            name=alias.name,
            key=artist_key(alias.name),
            locale=alias.locale,
            primary=alias.primary,
        )
        for alias in {each.name: each for each in result.aliases}.values()
    )
    row.page = result.page
    try:
        row.photo = None if result.photo is None else keep_copy(result.photo, covers_folder)
        row.photo_page = None if row.photo is None else result.photo_page
    except NotACoverError:
        row.photo = row.photo_page = None
    except OSError:
        # Such as a full disk: the photo there was stays, rather than none.
        pass
    row.names_at = clock()


def names_going_by(db: Session) -> dict[str, tuple[str, ...]]:
    """Return the MusicBrainz artists scored high going by each name looked up exactly, by key."""
    artists = _known(db)
    found: dict[str, tuple[str, ...]] = {}
    for search in db.scalars(select(ArtistSearchRow)):
        candidates = [
            Candidate(artists[id_].artist, score, artists[id_].aliases)
            for id_, score in _found_of(search)
            if id_ in artists
        ]
        going_by = going_by_exactly(search.name, candidates)
        if going_by:
            found[search.key] = going_by
    return found


def _with_known(found: tuple[tuple[str, int], ...], known: set[str]) -> tuple[tuple[str, int], ...]:
    """Return `found` with the artists already linked that go by the name, each once."""
    scores = dict.fromkeys(sorted(known), KNOWN_SCORE)
    for artist_id, score in found:
        scores[artist_id] = max(score, scores.get(artist_id, 0))
    return tuple(sorted(scores.items(), key=lambda each: -each[1]))


def _known_by(artists: dict[str, KnownArtist], linked: set[str | None]) -> dict[str, set[str]]:
    """Return the artists linked to some name, by the folded form of every name they go by."""
    by: dict[str, set[str]] = {}
    for artist_id in linked:
        known = None if artist_id is None else artists.get(artist_id)
        if artist_id is None or known is None:
            continue
        names = (known.artist.name, known.artist.sort_name, *(a.name for a in known.aliases))
        for name in names:
            if name.strip():
                by.setdefault(artist_key(name), set()).add(artist_id)
    return by


def _found_of(search: ArtistSearchRow) -> tuple[tuple[str, int], ...]:
    found: list[tuple[str, int]] = []
    for each in search.found:
        artist_id, score = each.get("id"), each.get("score")
        if isinstance(artist_id, str) and isinstance(score, int):
            found.append((artist_id, score))
    return tuple(found)


def _known(db: Session, *, only: str | None = None) -> dict[str, KnownArtist]:
    """Return every artist known, or `only` that one, each with its names once, MusicBrainz's first.

    The household's photo shows in place of Wikidata's.
    """
    alias_rows = select(ArtistAliasRow).order_by(ArtistAliasRow.name)
    artists = (
        select(
            ArtistRow,
            Nullable(LibraryArtistRow.id),
            Nullable(LibraryArtistProfileRow),
            Nullable(ArtistHouseholdRow),
        )
        .outerjoin(LibraryArtistRow, LibraryArtistRow.musicbrainz_id == ArtistRow.id)
        .outerjoin(
            LibraryArtistProfileRow, LibraryArtistProfileRow.artist_id == LibraryArtistRow.id
        )
        .outerjoin(ArtistHouseholdRow, ArtistHouseholdRow.artist_id == ArtistRow.id)
    )
    if only is not None:
        alias_rows = alias_rows.where(ArtistAliasRow.artist_id == only)
        artists = artists.where(ArtistRow.id == only)
    aliases: dict[str, dict[str, Alias]] = {}
    rows = db.scalars(alias_rows).all()
    for row in sorted(rows, key=lambda row: row.origin != FINDER):
        names = aliases.setdefault(row.artist_id, {})
        names.setdefault(row.key, Alias(row.name, row.locale, row.primary))
    known: dict[str, KnownArtist] = {}
    for found, library_id, profile, legacy in db.execute(artists):
        own = profile if library_id is not None else legacy
        own_photo = own is not None and own.photo is not None
        known[found.id] = KnownArtist(
            Artist(found.id, found.name, found.sort_name, found.disambiguation, found.country),
            tuple(aliases.get(found.id, {}).values()),
            page=found.page,
            photo=own.photo if own is not None and own_photo else found.photo,
            photo_page=None if own_photo else found.photo_page,
            shown_as=None if own is None else own.shown_as,
            about=None if own is None else own.about,
            own_photo=own_photo,
        )
    return known


def _chosen(value: str | None, longest: int, what: str) -> str | None:
    """Return `value` trimmed, `None` when empty, refusing one longer than `longest`."""
    trimmed = (value or "").strip()
    if len(trimmed) > longest:
        message = f"{what} is at most {longest} characters."
        raise InvalidInputError(message)
    return trimmed or None
