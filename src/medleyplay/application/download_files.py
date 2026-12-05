"""Publish verified audio without overwriting bytes a Download already names."""

# cspell:ignore samefile samestat

import logging
import os
import re
import stat
from collections.abc import Collection
from pathlib import Path
from typing import Final
from uuid import uuid4

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from medleyplay.domain.catalog import TrackId
from medleyplay.domain.downloads import MANUAL_EXTENSIONS
from medleyplay.domain.errors import InvalidInputError
from medleyplay.domain.jobs import ACTIVE_STATES
from medleyplay.domain.silences import FIND_SILENCES_KIND
from medleyplay.host_os.file_errors import FileBusyError
from medleyplay.host_os.files import Folder, open_folder, sync_file
from medleyplay.persistence.schema import DownloadRow, JobRow, SilenceRow

_log = logging.getLogger(__name__)
_PUBLISHED_STEM: Final = re.compile(r"[1-9][0-9]*(?:-[0-9a-f]{32})?")


def publish_staged(
    folder: Path, staged: Path, base_name: str, expected_bytes: int, max_bytes: int
) -> str:
    """Link stopped, staged audio to a fresh name while holding the database writer lock.

    The caller commits the returned name only after the file and directories are durable.
    A failed commit leaves an unreferenced file for startup cleanup.
    """
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    name = Path(base_name)
    candidate = f"{name.stem}-{uuid4().hex}{name.suffix}"
    with (
        open_folder(staged.parent) as source,
        open_folder(folder) as destination,
        open_folder(folder.parent.resolve()) as parent,
    ):
        opened = source.open_read(staged.name)
        try:
            info = os.fstat(opened)
            if (
                not stat.S_ISREG(info.st_mode)
                or not 0 < info.st_size == expected_bytes <= max_bytes
            ):
                message = "The staged download is not a regular file of the expected size."
                raise InvalidInputError(message)
            sync_file(opened)
            source.link(staged.name, destination, candidate)
            published = destination.stat(candidate)
            if not os.path.samestat(info, published):
                message = "The staged download changed while it was being published."
                raise InvalidInputError(message)
            destination.sync()
            parent.sync()
        finally:
            os.close(opened)
    return candidate


def forget_download_silences(db: Session, track_id: TrackId) -> None:
    """Forget analysis of a file whose replacement is committing."""
    db.execute(delete(SilenceRow).where(SilenceRow.track_id == track_id))


def download_basename(folder: Path, path: str) -> str | None:
    """Return a path's name only if it is directly in the download folder."""
    candidate = Path(path)
    try:
        inside = candidate.parent.samefile(folder)
    except OSError:
        inside = candidate.parent.absolute() == folder.absolute()
    return candidate.name if inside else None


def sweep_download_files(db: Session, folder: Path) -> None:
    """Reclaim unreferenced files before the server admits new uploads or Jobs."""
    with open_folder(folder) as directory:
        _reclaim_files(db, folder, directory, directory.names(), strict=True)


def reclaim_retired_downloads(
    db: Session, folder: Path, names: Collection[str] | None = None
) -> tuple[str, ...]:
    """Reclaim unreferenced published audio, or only the supplied retired names."""
    try:
        with open_folder(folder) as directory:
            candidates = (
                tuple(name for name in directory.names() if _published(name))
                if names is None
                else names
            )
            return _reclaim_files(db, folder, directory, candidates, strict=False)
    except FileNotFoundError:
        return ()
    except OSError as error:
        return (f"Opening the download directory for cleanup: {type(error).__name__}.",)


def _reclaim_files(
    db: Session, folder: Path, directory: Folder, candidates: Collection[str], *, strict: bool
) -> tuple[str, ...]:
    if not candidates:
        return ()
    db.connection().exec_driver_sql("BEGIN IMMEDIATE")
    protected = _referenced_names(db, folder)
    failed: list[str] = []
    for name in sorted(set(candidates) - protected):
        try:
            _unlink_file(directory, name)
        except FileBusyError:
            # Another process holds it, such as antivirus scanning a new download.
            # It is unreferenced, so the next sweep reclaims it.
            _log.info("Left %s, which another process holds, for the next sweep.", name)
        except OSError as error:
            if strict:
                raise
            failed.append(f"Reclaiming a retired Download: {type(error).__name__}.")
    return tuple(failed)


def _referenced_names(db: Session, folder: Path) -> set[str]:
    named = set(db.scalars(select(DownloadRow.file_name)))
    paths = db.scalars(
        select(JobRow.__table__.c.request["local_path"].as_string()).where(
            JobRow.kind == FIND_SILENCES_KIND, JobRow.state.in_(ACTIVE_STATES)
        )
    )
    for path in paths:
        if isinstance(path, str) and (name := download_basename(folder, path)) is not None:
            named.add(name)
    return named


def _published(name: str) -> bool:
    file = Path(name)
    return (
        file.suffix.removeprefix(".") in MANUAL_EXTENSIONS
        and _PUBLISHED_STEM.fullmatch(file.stem) is not None
    )


def _unlink_file(directory: Folder, name: str) -> None:
    if name in {"", ".", ".."} or Path(name).name != name:
        return
    try:
        if not stat.S_ISDIR(directory.stat(name).st_mode):
            directory.remove(name)
    except FileNotFoundError:
        pass
