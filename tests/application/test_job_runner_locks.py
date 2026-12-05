"""The Job runner keeps running Jobs when the database refuses it for a moment."""

import logging
import math
import sqlite3
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import event, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.job_runner import NETWORK_RETRY
from medleyplay.domain.jobs import JobState
from medleyplay.persistence.schema import JobRow
from tests.support.echo import Say
from tests.support.fakes import FakeClock
from tests.support.jobs import running_jobs
from tests.support.programs import EchoJob

LOCKED = "database is locked"


def promotion(statement: str) -> bool:
    """Whether `statement` moves waiting Jobs whose time has come to the queue."""
    return statement.startswith("UPDATE job SET state=?") and "job.not_before" in statement


def claim(statement: str) -> bool:
    """Whether `statement` claims a queued Job to run it."""
    return statement.startswith("UPDATE job SET state=?") and "started_at=?" in statement


def pid_record(statement: str) -> bool:
    """Whether `statement` records a started Job's process."""
    return statement.startswith("UPDATE job SET pid=?")


def settling(statement: str) -> bool:
    """Whether `statement` moves a running Job on, letting its process go."""
    changes = statement.partition(" WHERE ")[0]
    return changes.startswith("UPDATE job SET state=?") and " pid=?" in changes


@contextmanager
def refused_once(units: sessionmaker[Session], which: Callable[[str], bool]) -> Iterator[None]:
    """Refuse the next statement `which` picks, as a database locked too long refuses it."""
    with refused(units, which, times=1):
        yield


@contextmanager
def refused(
    units: sessionmaker[Session], which: Callable[[str], bool], *, times: float = math.inf
) -> Iterator[None]:
    """Refuse the statements `which` picks, `times` times, as a locked database refuses them."""
    engine = units.kw["bind"]
    left = times

    def hook(*args: Any) -> None:
        nonlocal left
        statement: str = args[2]
        if left > 0 and which(statement):
            left -= 1
            raise sqlite3.OperationalError(LOCKED)

    event.listen(engine, "before_cursor_execute", hook)
    try:
        yield
    finally:
        event.remove(engine, "before_cursor_execute", hook)


def test_a_waiting_job_runs_again_after_the_database_refuses_its_promotion(
    units: sessionmaker[Session], clock: FakeClock, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO, logger="medleyplay.application.job_runner")
    request = EchoJob(text="x", say=Say(text="offline", raises="network"))
    with running_jobs(units, clock, tmp_path / "jobs") as jobs:
        job = jobs.submit(request)
        first = jobs.wait_for(job.id, JobState.WAITING)

        with refused_once(units, promotion):
            jobs.retry_time_comes(NETWORK_RETRY)
            again = jobs.wait_for(
                job.id, JobState.WAITING, until=lambda view: view.job.started_at == clock()
            )

    assert again.job.started_at != first.job.started_at
    assert [record.getMessage() for record in caplog.records] == [
        f"The Job runner tries again after: {LOCKED}",
        "The Job runner starts Jobs again.",
    ]


def test_a_job_whose_claim_is_refused_stays_queued_and_runs_later(
    units: sessionmaker[Session], clock: FakeClock, tmp_path: Path
) -> None:
    with running_jobs(units, clock, tmp_path / "jobs") as jobs, refused_once(units, claim):
        job = jobs.submit(EchoJob(text="claimed later"))
        done = jobs.wait_for(job.id, JobState.SUCCEEDED)

    assert (done.job.attempts, jobs.completed) == (0, ["claimed later"])


def test_a_job_whose_process_record_is_refused_runs_again_and_finishes_once(
    units: sessionmaker[Session], clock: FakeClock, tmp_path: Path
) -> None:
    with running_jobs(units, clock, tmp_path / "jobs") as jobs, refused_once(units, pid_record):
        job = jobs.submit(EchoJob(text="started twice"))
        done = jobs.wait_for(job.id, JobState.SUCCEEDED)
        jobs.runner.stop()

    assert (done.job.attempts, jobs.completed) == (0, ["started twice"])
    assert list((tmp_path / "jobs").iterdir()) == []


def test_a_job_whose_completion_is_refused_succeeds_once_the_database_lets_it(
    units: sessionmaker[Session], clock: FakeClock, tmp_path: Path
) -> None:
    with running_jobs(units, clock, tmp_path / "jobs") as jobs, refused_once(units, settling):
        job = jobs.submit(EchoJob(text="settled later"))
        done = jobs.wait_for(job.id, JobState.SUCCEEDED)

    assert (done.job.failure_kind, jobs.completed) == (None, ["settled later"])


def test_a_job_whose_failure_record_is_refused_fails_for_its_own_reason(
    units: sessionmaker[Session], clock: FakeClock, tmp_path: Path
) -> None:
    request = EchoJob(text="x", say=Say(text="Sign in again.", raises="auth"))
    with running_jobs(units, clock, tmp_path / "jobs") as jobs, refused_once(units, settling):
        job = jobs.submit(request)
        failed = jobs.wait_for(job.id, JobState.FAILED)

    assert (failed.job.failure_kind, failed.job.failure_message) == ("auth", "Sign in again.")


def test_a_start_whose_recovery_the_database_refuses_fails_rather_than_waits(
    units: sessionmaker[Session], clock: FakeClock, tmp_path: Path
) -> None:
    with running_jobs(units, clock, tmp_path / "jobs", start=False) as jobs:
        job = jobs.submit(EchoJob(text="interrupted"))
        with units.begin() as db:
            db.execute(update(JobRow).where(JobRow.id == job.id).values(state=JobState.RUNNING))

        with refused(units, settling), pytest.raises(OperationalError, match=LOCKED):
            jobs.runner.recover()


def test_a_stop_while_the_database_refuses_a_settling_job_leaves_it_for_the_next_start(
    units: sessionmaker[Session], clock: FakeClock, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.WARNING, logger="medleyplay.application.job_runner")
    with running_jobs(units, clock, tmp_path / "jobs") as jobs, refused(units, settling):
        job = jobs.submit(EchoJob(text="left running", say=Say(text="x", sleep_seconds=0.5)))
        jobs.wait_for(job.id, JobState.RUNNING)
        jobs.runner.stop()

    assert jobs.service.get_job(job.id).job.state == JobState.RUNNING
    assert f"Job {job.id} is left for the next start: {LOCKED}" in caplog.messages
