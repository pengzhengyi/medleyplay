"""Fixtures every suite shares: a migrated database, the services, and an API client."""

import socket
import sys
from collections.abc import Iterator
from pathlib import Path

import hypothesis
import pytest
from fastapi.testclient import TestClient
from pwdlib import PasswordHash
from pwdlib.hashers.argon2 import Argon2Hasher
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.accounts import AccountService
from medleyplay.application.ai import AiService
from medleyplay.application.album_covers import AlbumCoverService, album_cover_kinds
from medleyplay.application.artist_pictures import ArtistPictureService, artist_picture_kinds
from medleyplay.application.artist_splits import ArtistSplitService
from medleyplay.application.artists import (
    ArtistKinds,
    ArtistService,
    FindArtistKind,
    FindArtistNamesKind,
    choose_artists_kind,
    describe_artist_kind,
    find_artist_kind,
    find_artist_names_kind,
)
from medleyplay.application.catalog import CatalogService
from medleyplay.application.covers import CoverService
from medleyplay.application.details import DetailsService
from medleyplay.application.devices import DeviceService
from medleyplay.application.downloads import DownloadService, download_source_kind
from medleyplay.application.enrichment import EnrichKind, EnrichmentService, enrich_track_kind
from medleyplay.application.events import Events
from medleyplay.application.image_links import ImageLinkService, image_link_kinds
from medleyplay.application.image_search import IMAGE_SEARCH, ImageSearchService, TavilyKeys
from medleyplay.application.job_runner import JobRunner
from medleyplay.application.jobs import AnyJobKind, JobService
from medleyplay.application.libraries import LibraryService, scan_library_kind
from medleyplay.application.linked_accounts import LinkedAccountService
from medleyplay.application.links import LinkService
from medleyplay.application.lyrics import LyricsService
from medleyplay.application.lyrics_match import LyricsMatchService, lyrics_match_kinds
from medleyplay.application.lyrics_search import LyricsSearchService, lyrics_search_kinds
from medleyplay.application.manual_downloads import ManualDownloadService
from medleyplay.application.missing_details import MissingDetailsService
from medleyplay.application.mode import ModeService
from medleyplay.application.playback import PlaybackService, cache_source_kind
from medleyplay.application.plugins import Lineup, PluginService
from medleyplay.application.policy import PolicyService
from medleyplay.application.preferences import PreferencesService
from medleyplay.application.proxies import ProxyService
from medleyplay.application.ratings import RatingsService
from medleyplay.application.remote import RemoteService
from medleyplay.application.segments import SongsService
from medleyplay.application.settings import SettingsService
from medleyplay.application.shared_names import SharedNameService
from medleyplay.application.silences import (
    FindSilencesKind,
    SilenceService,
    find_silences_kind,
)
from medleyplay.application.split_offers import SplitOfferService
from medleyplay.application.storage_folder import StorageFolder
from medleyplay.application.storage_inspection import StorageInspection
from medleyplay.application.sweeper import EnrichmentSweeper
from medleyplay.application.throttle import SignInThrottle
from medleyplay.application.thumbnails import ThumbnailService, make_thumbnails_kind
from medleyplay.application.video_lookups import LOOKUP_KIND, VideoLookups
from medleyplay.config import CONFIG_FILE
from medleyplay.persistence.database import database_url, make_engine, make_sessionmaker, migrate
from medleyplay.persistence.revision import DatabaseRevision
from medleyplay.web.app import create_app
from medleyplay.web.cached import CachedAnswers
from medleyplay.web.deps import Services
from tests.support.fakes import (
    FakeClock,
    FakeFinder,
    FakeInternet,
    FakeNetwork,
    MemorySecrets,
    OnlineSwitch,
)

TEST_HOST = "testserver"

# The suites run in parallel processes, so a busy machine slows each example and
# its generation; the properties check what the code does, not how fast.
hypothesis.settings.register_profile(
    "medleyplay", deadline=None, suppress_health_check=[hypothesis.HealthCheck.too_slow]
)
hypothesis.settings.load_profile("medleyplay")


@pytest.fixture
def no_outside_network(monkeypatch: pytest.MonkeyPatch) -> None:
    """Refuse every name lookup and connection that would leave this machine.

    A test that must show a request went through a local proxy takes this, so a
    request that wrongly went direct fails here instead of reaching a site.
    """
    local = {"127.0.0.1", "::1", "localhost"}
    connect, resolve = socket.socket.connect, socket.getaddrinfo

    def connect_locally(self: socket.socket, address: object) -> None:
        if not isinstance(address, tuple) or address[0] not in local:
            message = f"A test tried to connect to {address!r}."
            raise OSError(message)
        connect(self, address)

    def resolve_locally(host: str | bytes | None, *args: object, **kwargs: object) -> object:
        if host not in local:
            message = f"A test tried to look up {host!r}."
            raise socket.gaierror(message)
        return resolve(host, *args, **kwargs)  # type: ignore[arg-type] # passed through as given

    monkeypatch.setattr(socket.socket, "connect", connect_locally)
    monkeypatch.setattr(socket, "getaddrinfo", resolve_locally)


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def units(tmp_path: Path) -> Iterator[sessionmaker[Session]]:
    engine = make_engine(database_url(tmp_path))
    migrate(engine)
    yield make_sessionmaker(engine)
    engine.dispose()


@pytest.fixture
def hasher() -> PasswordHash:
    # The cheapest Argon2id parameters: the tests check behavior, not hash strength.
    return PasswordHash((Argon2Hasher(time_cost=1, memory_cost=8, parallelism=1),))


@pytest.fixture
def accounts(
    units: sessionmaker[Session], hasher: PasswordHash, clock: FakeClock
) -> AccountService:
    # Several Accounts on, so the suites can exercise roles and members; the
    # one-Account default has its own tests.
    return AccountService(units, hasher, clock, SignInThrottle(clock), multiple_accounts=True)


@pytest.fixture
def changes() -> list[str]:
    """What the services said changed, in order."""
    return []


@pytest.fixture
def catalog(
    units: sessionmaker[Session], clock: FakeClock, changes: list[str], online_switch: OnlineSwitch
) -> CatalogService:
    return CatalogService(units, clock, changes.append, online_switch)


@pytest.fixture
def settings(units: sessionmaker[Session], clock: FakeClock, changes: list[str]) -> SettingsService:
    return SettingsService(units, clock, changes.append)


@pytest.fixture
def ratings(units: sessionmaker[Session], clock: FakeClock, changes: list[str]) -> RatingsService:
    return RatingsService(units, clock, changes.append)


@pytest.fixture
def preferences(units: sessionmaker[Session], clock: FakeClock) -> PreferencesService:
    return PreferencesService(units, clock)


@pytest.fixture
def shared_names(
    units: sessionmaker[Session], clock: FakeClock, changes: list[str]
) -> SharedNameService:
    return SharedNameService(units, clock, changes.append)


@pytest.fixture
def artist_splits(
    units: sessionmaker[Session], clock: FakeClock, changes: list[str]
) -> ArtistSplitService:
    return ArtistSplitService(units, clock, changes.append)


@pytest.fixture
def split_offers(
    units: sessionmaker[Session],
    clock: FakeClock,
    songs: SongsService,
    enrichment: EnrichmentService,
) -> SplitOfferService:
    return SplitOfferService(units, clock, songs, enrichment)


@pytest.fixture
def details(units: sessionmaker[Session], clock: FakeClock) -> DetailsService:
    return DetailsService(units, clock)


@pytest.fixture
def songs(units: sessionmaker[Session], clock: FakeClock, changes: list[str]) -> SongsService:
    return SongsService(units, clock, changes.append)


@pytest.fixture
def covers(units: sessionmaker[Session], clock: FakeClock, tmp_path: Path) -> CoverService:
    return CoverService(units, clock, tmp_path / "data" / "covers")


@pytest.fixture
def thumbnails(
    clock: FakeClock, plugins: PluginService, jobs: JobService, tmp_path: Path
) -> ThumbnailService:
    data = tmp_path / "data"
    kind = make_thumbnails_kind(data / "thumbnails", data / "jobs")
    return ThumbnailService(clock, plugins, jobs, kind, data / "covers", data / "thumbnails")


@pytest.fixture
def devices(
    units: sessionmaker[Session], clock: FakeClock, accounts: AccountService
) -> DeviceService:
    return DeviceService(units, clock, accounts)


@pytest.fixture
def online_switch() -> OnlineSwitch:
    """The Mode as the services see it; a test turns it Offline."""
    return OnlineSwitch()


@pytest.fixture
def network() -> FakeNetwork:
    return FakeNetwork()


@pytest.fixture
def internet() -> FakeInternet:
    return FakeInternet()


@pytest.fixture
def told() -> list[str]:
    """What the Mode service has told of: `mode` each time the Mode changed."""
    return []


@pytest.fixture
def mode(
    units: sessionmaker[Session],
    clock: FakeClock,
    network: FakeNetwork,
    internet: FakeInternet,
    told: list[str],
) -> ModeService:
    mode = ModeService(units, clock, probe=network, check=internet)
    mode.listen(lambda: told.append("mode"))
    return mode


@pytest.fixture
def plugins(units: sessionmaker[Session], clock: FakeClock) -> PluginService:
    # No plugins and no host; suites that need plugins start a host of test plugins.
    return PluginService(units, clock, Lineup(), host=None)


@pytest.fixture
def enrich_kind(clock: FakeClock, tmp_path: Path) -> EnrichKind:
    return enrich_track_kind(tmp_path / "data" / "covers", clock)


@pytest.fixture
def jobs(  # noqa: PLR0913, PLR0917 -- one argument per Job kind
    units: sessionmaker[Session],
    clock: FakeClock,
    plugins: PluginService,
    enrich_kind: EnrichKind,
    find_kind: FindArtistKind,
    find_names_kind: FindArtistNamesKind,
    silences_kind: FindSilencesKind,
    tmp_path: Path,
) -> JobService:
    # A runner that isn't started; suites that run Jobs start their own.
    scan = scan_library_kind(clock, tmp_path / "data" / "covers")
    cache = cache_source_kind(tmp_path / "data")
    download = download_source_kind(tmp_path / "data", tmp_path / "jobs", clock)
    kinds: dict[str, AnyJobKind] = {
        scan.name: scan,
        cache.name: cache,
        download.name: download,
        LOOKUP_KIND.name: LOOKUP_KIND,
        enrich_kind.name: enrich_kind,
        find_kind.name: find_kind,
        find_names_kind.name: find_names_kind,
        silences_kind.name: silences_kind,
        IMAGE_SEARCH.name: IMAGE_SEARCH,
    }
    runner = JobRunner(units, clock, kinds, plugins, tmp_path / "jobs")
    return JobService(units, clock, kinds, runner)


@pytest.fixture
def find_kind(clock: FakeClock) -> FindArtistKind:
    return find_artist_kind(clock)


@pytest.fixture
def silences_kind(clock: FakeClock, tmp_path: Path) -> FindSilencesKind:
    return find_silences_kind(clock, tmp_path / "data")


@pytest.fixture
def silences(
    units: sessionmaker[Session],
    clock: FakeClock,
    plugins: PluginService,
    jobs: JobService,
    silences_kind: FindSilencesKind,
    playback: PlaybackService,
) -> SilenceService:
    return SilenceService(units, clock, plugins, jobs, silences_kind, playback)


@pytest.fixture
def find_names_kind(clock: FakeClock, tmp_path: Path) -> FindArtistNamesKind:
    return find_artist_names_kind(clock, tmp_path / "data" / "covers")


@pytest.fixture
def album_covers(
    units: sessionmaker[Session],
    clock: FakeClock,
    plugins: PluginService,
    jobs: JobService,
    tmp_path: Path,
) -> AlbumCoverService:
    return AlbumCoverService(
        units, plugins, jobs, album_cover_kinds(clock, tmp_path / "data" / "covers"), clock
    )


@pytest.fixture
def artist_pictures(
    units: sessionmaker[Session],
    clock: FakeClock,
    plugins: PluginService,
    jobs: JobService,
    tmp_path: Path,
) -> ArtistPictureService:
    return ArtistPictureService(
        units, plugins, jobs, artist_picture_kinds(clock, tmp_path / "data" / "covers")
    )


@pytest.fixture
def image_links(
    units: sessionmaker[Session],
    clock: FakeClock,
    plugins: PluginService,
    jobs: JobService,
    tmp_path: Path,
) -> ImageLinkService:
    covers = tmp_path / "data" / "covers"
    return ImageLinkService(units, plugins, jobs, image_link_kinds(clock, covers), covers)


@pytest.fixture
def lyrics(units: sessionmaker[Session], clock: FakeClock, jobs: JobService) -> LyricsService:
    return LyricsService(units, clock, jobs=jobs)


@pytest.fixture
def lyrics_search(
    units: sessionmaker[Session], clock: FakeClock, plugins: PluginService, jobs: JobService
) -> LyricsSearchService:
    return LyricsSearchService(units, plugins, jobs, lyrics_search_kinds(clock))


@pytest.fixture
def lyrics_match(
    units: sessionmaker[Session], clock: FakeClock, plugins: PluginService, jobs: JobService
) -> LyricsMatchService:
    kinds = lyrics_match_kinds(clock, lyrics_search_kinds(clock), plugins)
    return LyricsMatchService(units, plugins, jobs, kinds.find, clock)


@pytest.fixture
def artists(
    units: sessionmaker[Session],
    clock: FakeClock,
    plugins: PluginService,
    jobs: JobService,
    find_kind: FindArtistKind,
    find_names_kind: FindArtistNamesKind,
    tmp_path: Path,
) -> ArtistService:
    kinds = ArtistKinds(
        find_kind, find_names_kind, choose_artists_kind(clock), describe_artist_kind(clock)
    )
    return ArtistService(
        units, clock, plugins, jobs, kinds, covers_folder=tmp_path / "data" / "covers"
    )


@pytest.fixture
def enrichment(
    units: sessionmaker[Session],
    clock: FakeClock,
    plugins: PluginService,
    jobs: JobService,
    enrich_kind: EnrichKind,
) -> EnrichmentService:
    return EnrichmentService(units, clock, plugins, jobs, enrich_kind)


@pytest.fixture
def libraries(
    units: sessionmaker[Session],
    clock: FakeClock,
    plugins: PluginService,
    jobs: JobService,
    tmp_path: Path,
) -> LibraryService:
    scan = scan_library_kind(clock, tmp_path / "data" / "covers")
    return LibraryService(units, clock, plugins, jobs, scan, tmp_path / "data")


@pytest.fixture
def downloads(
    units: sessionmaker[Session],
    clock: FakeClock,
    plugins: PluginService,
    jobs: JobService,
    linked: LinkedAccountService,
    tmp_path: Path,
) -> DownloadService:
    data_dir = tmp_path / "data"
    kind = download_source_kind(data_dir, tmp_path / "jobs", clock)
    return DownloadService(units, plugins, jobs, kind, linked, data_dir, clock)


@pytest.fixture
def playback(
    units: sessionmaker[Session],
    plugins: PluginService,
    jobs: JobService,
    downloads: DownloadService,
    tmp_path: Path,
    online_switch: OnlineSwitch,
) -> PlaybackService:
    data_dir = tmp_path / "data"
    return PlaybackService(
        units, plugins, jobs, cache_source_kind(data_dir), data_dir, downloads, online_switch
    )


@pytest.fixture
def links(
    units: sessionmaker[Session],
    clock: FakeClock,
    plugins: PluginService,
    catalog: CatalogService,
    downloads: DownloadService,
    online_switch: OnlineSwitch,
    proxies: ProxyService,
) -> LinkService:
    links = LinkService(units, clock, plugins, catalog, downloads, online_switch, proxies)
    proxies.listen(links.forget_lookups)
    return links


@pytest.fixture
def manual_downloads(
    units: sessionmaker[Session],
    clock: FakeClock,
    jobs: JobService,
    downloads: DownloadService,
    changes: list[str],
) -> ManualDownloadService:
    return ManualDownloadService(units, clock, jobs, downloads.folder, changes.append)


@pytest.fixture
def policy(
    units: sessionmaker[Session],
    clock: FakeClock,
    downloads: DownloadService,
    plugins: PluginService,
    tmp_path: Path,
) -> PolicyService:
    # Not started: the suites evaluate when they mean to. The server always has its
    # data folder, whose disk the policy measures.
    data_dir = tmp_path / "data"
    data_dir.mkdir(exist_ok=True)
    return PolicyService(units, clock, downloads, plugins, data_dir)


@pytest.fixture
def secrets() -> MemorySecrets:
    return MemorySecrets()


@pytest.fixture
def linked(
    units: sessionmaker[Session], clock: FakeClock, plugins: PluginService, secrets: MemorySecrets
) -> LinkedAccountService:
    return LinkedAccountService(units, clock, plugins, secrets)


@pytest.fixture
def proxies(units: sessionmaker[Session], clock: FakeClock, secrets: MemorySecrets) -> ProxyService:
    return ProxyService(units, clock, secrets)


@pytest.fixture
def ai(units: sessionmaker[Session], clock: FakeClock, secrets: MemorySecrets) -> AiService:
    return AiService(units, clock, secrets)


@pytest.fixture
def image_search(
    units: sessionmaker[Session], plugins: PluginService, jobs: JobService, secrets: MemorySecrets
) -> ImageSearchService:
    return ImageSearchService(units, plugins, jobs, TavilyKeys(secrets))


@pytest.fixture
def finder() -> FakeFinder:
    """Finder, remembering each folder it was asked to show."""
    return FakeFinder()


@pytest.fixture
def storage_folder(downloads: DownloadService, finder: FakeFinder) -> StorageFolder:
    """The Downloads folder, shown by `finder`, as on a Mac."""
    return StorageFolder(downloads.folder.parent, finder, home=downloads.folder.parent)


@pytest.fixture
def services(  # noqa: PLR0913, PLR0917 -- one argument per service
    accounts: AccountService,
    catalog: CatalogService,
    plugins: PluginService,
    jobs: JobService,
    libraries: LibraryService,
    playback: PlaybackService,
    linked: LinkedAccountService,
    proxies: ProxyService,
    links: LinkService,
    manual_downloads: ManualDownloadService,
    settings: SettingsService,
    policy: PolicyService,
    preferences: PreferencesService,
    mode: ModeService,
    details: DetailsService,
    songs: SongsService,
    split_offers: SplitOfferService,
    silences: SilenceService,
    covers: CoverService,
    thumbnails: ThumbnailService,
    enrichment: EnrichmentService,
    ai: AiService,
    devices: DeviceService,
    ratings: RatingsService,
    artists: ArtistService,
    artist_splits: ArtistSplitService,
    shared_names: SharedNameService,
    album_covers: AlbumCoverService,
    artist_pictures: ArtistPictureService,
    image_links: ImageLinkService,
    image_search: ImageSearchService,
    lyrics: LyricsService,
    lyrics_search: LyricsSearchService,
    lyrics_match: LyricsMatchService,
    storage_folder: StorageFolder,
    tmp_path: Path,
    clock: FakeClock,
    units: sessionmaker[Session],
) -> Services:
    """The services of a server with no plugins on; a suite replaces what it runs for real."""
    events = Events()
    remote = RemoteService(clock)
    remote.listen(events.publish_remote)
    revision = DatabaseRevision()
    revision.watch(units.kw["bind"])
    return Services(
        accounts=accounts,
        catalog=catalog,
        plugins=plugins,
        jobs=jobs,
        libraries=libraries,
        playback=playback,
        linked=linked,
        proxies=proxies,
        links=links,
        video_lookups=VideoLookups(units, links, jobs, plugins),
        manual_downloads=manual_downloads,
        events=events,
        settings=settings,
        policy=policy,
        preferences=preferences,
        mode=mode,
        details=details,
        songs=songs,
        split_offers=split_offers,
        silences=silences,
        covers=covers,
        thumbnails=thumbnails,
        thumbnail_sweeper=EnrichmentSweeper(thumbnails, what="thumbnails"),
        enrichment=enrichment,
        sweeper=EnrichmentSweeper(enrichment),
        ai=ai,
        devices=devices,
        remote=remote,
        ratings=ratings,
        artists=artists,
        artist_splits=artist_splits,
        shared_names=shared_names,
        album_covers=album_covers,
        cover_sweeper=EnrichmentSweeper(album_covers, what="album covers"),
        artist_pictures=artist_pictures,
        image_links=image_links,
        image_search=image_search,
        lyrics=lyrics,
        lyrics_search=lyrics_search,
        lyrics_match=lyrics_match,
        missing_details=MissingDetailsService(units, clock, jobs, plugins),
        storage_folder=storage_folder,
        storage_inspection=StorageInspection(
            tmp_path / "data",
            CONFIG_FILE,
            multiple_accounts=True,
            safe_mode=False,
            wal_enabled=False,
        ),
        revision=revision,
        answers=CachedAnswers(revision),
    )


@pytest.fixture
def client(services: Services, tmp_path: Path) -> Iterator[TestClient]:
    # No client is built there, so the suites never depend on a local build.
    app = create_app(services, allowed_hosts=[TEST_HOST], client_dir=tmp_path / "client")
    with TestClient(app, base_url=f"http://{TEST_HOST}") as test_client:
        yield test_client


def pytest_runtest_setup(item: pytest.Item) -> None:
    """Skip a test of one system's feature on the others."""
    if sys.platform == "win32" and item.get_closest_marker("posix_only"):
        pytest.skip("Tests a feature of macOS and Linux.")
    if sys.platform != "win32" and item.get_closest_marker("windows_only"):
        pytest.skip("Tests the Windows implementation.")
