"""The Job runner keeps running Jobs when the database refuses it for a moment."""

import logging
import sqlite3
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import event
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.job_runner import NETWORK_RETRY
from medleyplay.domain.jobs import JobState
from tests.support.echo import Say
from tests.support.fakes import FakeClock
from tests.support.jobs import running_jobs
from tests.support.programs import EchoJob

PROMOTION = "UPDATE job SET state="
LOCKED = "database is locked"


@contextmanager
def before_promoting(units: sessionmaker[Session], act: Callable[[], None]) -> Iterator[None]:
    """Call `act` once, just before the runner's next statement that promotes waiting Jobs."""
    engine = units.kw["bind"]
    done = False

    def hook(*args: Any) -> None:
        nonlocal done
        statement: str = args[2]
        if not done and statement.startswith(PROMOTION):
            done = True
            act()

    event.listen(engine, "before_cursor_execute", hook)
    try:
        yield
    finally:
        event.remove(engine, "before_cursor_execute", hook)


def refuse_once() -> None:
    """Refuse as a database another connection holds too long refuses."""
    raise sqlite3.OperationalError(LOCKED)


def test_the_runner_keeps_running_jobs_after_the_database_refuses_once(
    units: sessionmaker[Session], clock: FakeClock, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.WARNING, logger="medleyplay.application.job_runner")
    request = EchoJob(text="x", say=Say(text="offline", raises="network"))
    with running_jobs(units, clock, tmp_path / "jobs") as jobs:
        job = jobs.submit(request)
        first = jobs.wait_for(job.id, JobState.WAITING)

        with before_promoting(units, refuse_once):
            jobs.retry_time_comes(NETWORK_RETRY)
            again = jobs.wait_for(
                job.id, JobState.WAITING, until=lambda view: view.job.started_at == clock()
            )

    assert again.job.started_at != first.job.started_at
    [warning] = [record.getMessage() for record in caplog.records]
    assert warning.endswith(f"tries again: {LOCKED}")
