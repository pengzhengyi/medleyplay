"""The built-in Library plugins, a Job runner, and the Library and playback services."""

import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path

import pytest
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.catalog import CatalogService
from medleyplay.application.downloads import DownloadService, download_source_kind
from medleyplay.application.job_runner import JobRunner
from medleyplay.application.jobs import AnyJobKind, JobService
from medleyplay.application.libraries import LibraryService, scan_library_kind
from medleyplay.application.linked_accounts import LinkedAccountService
from medleyplay.application.playback import CACHE_KIND, PlaybackService, cache_source_kind
from medleyplay.application.plugins import Lineup, PluginService
from medleyplay.application.silences import SilenceService, find_silences_kind
from medleyplay.domain.accounts import AccountId
from medleyplay.domain.jobs import JobId, JobState, JobView
from medleyplay.domain.libraries import LibraryId
from medleyplay.persistence.schema import LibraryRow
from medleyplay.plugin_host.client import PluginHost
from medleyplay.plugin_host.loader import plugin_names
from tests.support.fakes import FakeClock, MemorySecrets

LIBRARY_PLUGINS = ("fsspec-library", "tinytag-tags", "ffmpeg")


@contextmanager
def hold_cache_jobs(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Keep compressed members in Preparing until the caller has checked that state."""
    release = threading.Event()
    launch = JobRunner._launch  # noqa: SLF001 -- delay starting the cache worker process

    def wait_to_launch(
        runner: JobRunner,
        job_id: JobId,
        kind: AnyJobKind,
        request: object,
        login_account: AccountId | None,
    ) -> None:
        if kind.name == CACHE_KIND and not release.wait(30):
            message = "The test did not release the cache worker."
            raise AssertionError(message)
        launch(runner, job_id, kind, request, login_account)

    with monkeypatch.context() as patch:
        patch.setattr(JobRunner, "_launch", wait_to_launch)
        try:
            yield
        finally:
            release.set()


def library_row(units: sessionmaker[Session], clock: FakeClock) -> LibraryId:
    """Add an online, empty Library `Music` at `/music`, and return its id."""
    with units.begin() as db:
        row = LibraryRow(
            name="Music",
            kind="folder",
            path="/music",
            state="online",
            message="",
            file_count=0,
            added_at=clock(),
        )
        db.add(row)
        db.flush()
        return LibraryId(row.id)


@dataclass(frozen=True)
class Libraries:
    """A running Library service, with the plugins, Jobs, catalog, and playback around it."""

    service: LibraryService
    plugins: PluginService
    jobs: JobService
    catalog: CatalogService
    playback: PlaybackService
    silences: SilenceService

    def wait_for(self, job_id: JobId, *states: JobState) -> JobView:
        """Wait until the Job is in one of `states`, and return it."""
        ends = time.monotonic() + 30
        while time.monotonic() < ends:
            view = self.jobs.get_job(job_id)
            if view.job.state in states:
                return view
            time.sleep(0.05)
        message = f"Job {job_id} is {self.jobs.get_job(job_id).job.state}, not in {states}."
        raise AssertionError(message)


@contextmanager
def running_libraries(
    units: sessionmaker[Session], clock: FakeClock, data_dir: Path
) -> Iterator[Libraries]:
    """Run the Library plugins and `ffmpeg`, their Job kinds, and the services over `data_dir`."""
    lineup = Lineup(plugin_names(), LIBRARY_PLUGINS)
    plugins = PluginService(units, clock, lineup, PluginHost(LIBRARY_PLUGINS))
    scan = scan_library_kind(clock, data_dir / "covers")
    cache = cache_source_kind(data_dir)
    download = download_source_kind(data_dir, data_dir / "jobs", clock)
    find_silences = find_silences_kind(clock, data_dir)
    kinds: dict[str, AnyJobKind] = {
        scan.name: scan,
        cache.name: cache,
        download.name: download,
        find_silences.name: find_silences,
    }
    linked = LinkedAccountService(units, clock, plugins, MemorySecrets())
    runner = JobRunner(units, clock, kinds, plugins, data_dir / "jobs", poll=timedelta(seconds=0.1))
    jobs = JobService(units, clock, kinds, runner)
    playback = PlaybackService(
        units,
        plugins,
        jobs,
        cache,
        data_dir,
        DownloadService(units, plugins, jobs, download, linked, data_dir, clock),
    )
    plugins.start()
    jobs.start()
    try:
        yield Libraries(
            LibraryService(units, clock, plugins, jobs, scan, data_dir),
            plugins,
            jobs,
            CatalogService(units, clock),
            playback,
            SilenceService(units, clock, plugins, jobs, find_silences, playback),
        )
    finally:
        jobs.stop()
        plugins.close()
