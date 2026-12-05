"""The test plugin `tube` answering for `bilibili`, with real download Jobs and the services."""

import time
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import timedelta
from pathlib import Path

from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.catalog import CatalogService
from medleyplay.application.downloads import DownloadKind, DownloadService, download_source_kind
from medleyplay.application.job_runner import JobProcesses, JobRunner
from medleyplay.application.jobs import AnyJobKind, JobService
from medleyplay.application.linked_accounts import LinkedAccountService
from medleyplay.application.links import Added, LinkService, PartChoice
from medleyplay.application.manual_downloads import ManualDownloadService
from medleyplay.application.playback import PlaybackService, cache_source_kind
from medleyplay.application.plugins import PluginService
from medleyplay.application.proxies import ProxyService
from medleyplay.application.video_lookups import LOOKUP_KIND, VideoLookups
from medleyplay.domain.accounts import Account
from medleyplay.domain.catalog import SourceId
from medleyplay.domain.jobs import JobId, JobState, JobView
from medleyplay.persistence.schema import DownloadRow
from tests.support.fakes import FakeClock, MemorySecrets, OnlineSwitch
from tests.support.hosts import TEST_COMMAND, TEST_PLUGINS, started_plugins

WAIT: float = 20


@dataclass(frozen=True)
class Site:
    """The services around a running `tube` plugin, and the folders they keep files in."""

    links: LinkService
    video_lookups: VideoLookups
    downloads: DownloadService
    manual: ManualDownloadService
    download_kind: DownloadKind
    playback: PlaybackService
    linked: LinkedAccountService
    proxies: ProxyService
    catalog: CatalogService
    jobs: JobService
    plugins: PluginService
    secrets: MemorySecrets
    data_dir: Path
    online: OnlineSwitch
    units: sessionmaker[Session]
    changes: list[str] = field(default_factory=list)
    """What the services said changed, in order."""

    def saved_file(self, source_id: SourceId) -> Path:
        """Return the file the Source's Download names without counting a listen."""
        with self.units() as db:
            return self.downloads.folder / db.get_one(DownloadRow, source_id).file_name

    def wait_for(
        self, job_id: JobId, *states: JobState, until: Callable[[JobView], bool] | None = None
    ) -> JobView:
        """Wait until the Job is in one of `states`, and `until` holds, then return it."""
        ends = time.monotonic() + WAIT
        while time.monotonic() < ends:
            view = self.jobs.get_job(job_id)
            if view.job.state in states and (until is None or until(view)):
                return view
            time.sleep(0.05)
        job = self.jobs.get_job(job_id).job
        message = f"Job {job_id} is {job.state}, not in {states}."
        if job.failure_kind is not None:
            message += f" It failed as {job.failure_kind}: {job.failure_message}"
        raise AssertionError(message)


@contextmanager
def running_site(
    units: sessionmaker[Session],
    clock: FakeClock,
    data_dir: Path,
    secrets: MemorySecrets,
    *,
    extra_plugins: tuple[str, ...] = (),
    download_backends: Mapping[str, str] | None = None,
) -> Iterator[Site]:
    """Run `tube`, download Jobs, and the link, download, and playback services over `data_dir`.

    The services follow `Site.online`, which a test turns Offline.
    """
    online = OnlineSwitch()
    jobs_dir = data_dir / "jobs"
    download = download_source_kind(data_dir, jobs_dir, clock)
    cache = cache_source_kind(data_dir)
    kinds: dict[str, AnyJobKind] = {
        download.name: download,
        cache.name: cache,
        LOOKUP_KIND.name: LOOKUP_KIND,
    }
    with started_plugins(
        units, clock, "tube", *extra_plugins, download_backends=download_backends
    ) as plugins:
        linked = LinkedAccountService(units, clock, plugins, secrets)
        proxies = ProxyService(units, clock, secrets)
        runner = JobRunner(
            units,
            clock,
            kinds,
            plugins,
            jobs_dir,
            processes=JobProcesses(TEST_COMMAND, TEST_PLUGINS),
            poll=timedelta(seconds=0.1),
            logins=linked,
            proxies=proxies,
            online=online,
        )
        jobs = JobService(units, clock, kinds, runner, online=online)
        catalog = CatalogService(units, clock, online=online)
        downloads = DownloadService(units, plugins, jobs, download, linked, data_dir, clock)
        changes: list[str] = []
        manual = ManualDownloadService(units, clock, jobs, downloads.folder, changes.append)
        links = LinkService(units, clock, plugins, catalog, downloads, online, proxies)
        proxies.listen(links.forget_lookups)
        jobs.start()
        try:
            yield Site(
                links=links,
                video_lookups=VideoLookups(units, links, jobs, plugins),
                downloads=downloads,
                manual=manual,
                download_kind=download,
                playback=PlaybackService(units, plugins, jobs, cache, data_dir, downloads, online),
                linked=linked,
                proxies=proxies,
                catalog=catalog,
                jobs=jobs,
                plugins=plugins,
                secrets=secrets,
                data_dir=data_dir,
                online=online,
                units=units,
                changes=changes,
            )
        finally:
            jobs.stop()


def add_first_part(site: Site, adder: Account, video: str) -> Added:
    """Add part 1 of `video` as *Night Drive* by *Blue Room*, as the add dialog would."""
    link = f"https://www.bilibili.com/video/{video}"
    return site.links.add(adder, link, "best", [PartChoice(1, "Night Drive", "Blue Room")])[0]
