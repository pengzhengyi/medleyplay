"""Thumbnails of kept images: made ahead by a Job, found by size, tidied with their images.

Small (128-pixel), compact (256-pixel), and medium (512-pixel) thumbnails share
`thumbnails/<recipe>/` beside `covers/`. Completion of compact work is recorded
separately, so images with small and medium thumbnails can receive only compact:

```text
thumbnails/2/3f9a…-small     a JPEG, or a PNG for an image with transparency
thumbnails/2/3f9a…-compact
thumbnails/2/3f9a…-medium
thumbnails/2/3f9a….made      small and medium are done, even with no file of a size
thumbnails/2/3f9a….compact-made     compact is done, even with no compact file
thumbnails/2/7c01….unreadable    the thumbnailer couldn't read it
thumbnails/2/8a02….compact-unreadable    compact work couldn't produce a valid image
thumbnails/2/no-tool         the thumbnailer had no program to run, and when
```

Reconcile, called `sweep` as the enrichment sweeper calls it, asks one Job of the
kind `make_thumbnails` for up to 500 images. Fresh images precede compact-only
backfill. It runs at startup, after an upload, and after Jobs end.
"""

import contextlib
import os
import shutil
from datetime import datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Final

from sqlalchemy.orm import Session

from medleyplay.application import Clock
from medleyplay.application.jobs import JobKind, JobService
from medleyplay.application.plugins import PluginService
from medleyplay.domain.covers import THUMBNAIL_RECIPE, CoverType, ThumbnailSize, cover_type
from medleyplay.domain.covers import is_cover_id as _is_cover_id
from medleyplay.domain.errors import NotFoundError
from medleyplay.domain.jobs import Job
from medleyplay.host_os.files import remove, replace
from medleyplay.persistence.schema import JobRow
from medleyplay.plugin_api import THUMBNAILER, ThumbnailStatus
from medleyplay.plugin_api import ThumbnailSize as SizeAsked
from medleyplay.programs.make_thumbnails import (
    MAX_BATCH,
    MadeThumbnailsResult,
    MakeThumbnailsJob,
)

THUMBNAILS_FOLDER: Final = "thumbnails"
"""Where thumbnails are kept, in the data folder, one folder per recipe."""
MAKE_THUMBNAILS_KIND: Final = "make_thumbnails"
THUMBNAILER_KEY: Final = "ffmpeg-thumbnails"
"""The thumbnailer asked: the plugin that runs ffmpeg."""
QUALITY: Final = 4
"""A JPEG thumbnail's quality on ffmpeg's `-q:v` scale, where 2 is best."""
MAX_THUMBNAIL_BYTES: Final = 1024 * 1024
"""A thumbnail larger than this is dropped, and its image marked unreadable."""
NO_TOOL_PAUSE: Final = timedelta(hours=1)
"""How long reconcile waits after the thumbnailer had no program to run."""
RECONCILE_DELAY: Final = timedelta(seconds=30)
"""How long after a change or a Job ending reconcile runs, so a run of enrichments asks once."""
TARGET: Final = "thumbnails"
"""The one target of every `make_thumbnails` Job, so one runs at a time."""

_MADE: Final = ".made"
_UNREADABLE: Final = ".unreadable"
_COMPACT_MADE: Final = ".compact-made"
_COMPACT_UNREADABLE: Final = ".compact-unreadable"
_NO_TOOL: Final = "no-tool"
_LEGACY_SIZES: Final = frozenset({ThumbnailSize.SMALL.value, ThumbnailSize.MEDIUM.value})

type MakeThumbnailsKind = JobKind[MakeThumbnailsJob, MadeThumbnailsResult]


def recipe_folder(thumbnails_folder: Path) -> Path:
    """Return where this recipe's thumbnails are kept: `thumbnails/<recipe>`."""
    return thumbnails_folder / str(THUMBNAIL_RECIPE)


def make_thumbnails_kind(thumbnails_folder: Path, jobs_folder: Path) -> MakeThumbnailsKind:
    """Return the kind of Job that makes thumbnails, moved from `jobs_folder` once it ends."""
    return JobKind(
        name=MAKE_THUMBNAILS_KIND,
        program="medleyplay.programs.make_thumbnails:MAKE_THUMBNAILS_PROGRAM",
        request=MakeThumbnailsJob,
        result=MadeThumbnailsResult,
        complete=partial(
            _complete, folder=recipe_folder(thumbnails_folder), jobs_folder=jobs_folder
        ),
        points=(THUMBNAILER.name,),
    )


class ThumbnailService:
    """Find the thumbnails of kept images, reconcile what is missing, and tidy what is gone."""

    def __init__(
        self,
        clock: Clock,
        plugins: PluginService,
        jobs: JobService,
        kind: MakeThumbnailsKind,
        covers_folder: Path,
        thumbnails_folder: Path,
        *,
        thumbnailer: str = THUMBNAILER_KEY,
    ) -> None:
        """Create a service making thumbnails of the images in `covers_folder`."""
        self._clock = clock
        self._plugins = plugins
        self._jobs = jobs
        self._kind = kind
        self._covers = covers_folder
        self._thumbnails = thumbnails_folder
        self._folder = recipe_folder(thumbnails_folder)
        self._thumbnailer = thumbnailer

    def found(self, name: str, size: ThumbnailSize) -> tuple[Path, CoverType] | None:
        """Return the image `name`'s thumbnail of `size` and its type, or `None` when not made."""
        if not _is_cover_id(name):
            return None
        path = self._folder / f"{name}-{size.value}"
        try:
            with path.open("rb") as file:
                kind = cover_type(file.read(12))
        except OSError:
            return None
        return None if kind is None or path.is_symlink() else (path, kind)

    def done(self, name: str, size: ThumbnailSize = ThumbnailSize.MEDIUM) -> bool:
        """Return whether thumbnail work for `name` at `size` is complete.

        A completed size has its final file or fallback under this recipe.
        """
        marks = (
            (_COMPACT_MADE, _COMPACT_UNREADABLE, _UNREADABLE)
            if size is ThumbnailSize.COMPACT
            else (_MADE, _UNREADABLE)
        )
        return _is_cover_id(name) and any(
            (self._folder / f"{name}{mark}").exists() for mark in marks
        )

    def sweep(self) -> int:
        """Ask one Job for the images with no thumbnails yet; return how many it asks for.

        Nothing is asked while a Job is active, while the thumbnailer is off, or for an
        hour after it had no program to run.
        """
        if self._thumbnailer not in self._plugins.available_keys().get(THUMBNAILER.name, []):
            return 0
        if self._waiting_for_a_program() or self._jobs.active(MAKE_THUMBNAILS_KIND, TARGET):
            return 0
        missing, sizes = self._missing()
        names = missing[:MAX_BATCH]
        if not names:
            return 0
        request = MakeThumbnailsJob(
            covers_folder=str(self._covers),
            names=tuple(names),
            sizes=tuple(SizeAsked(label=size.value, pixels=size.pixels) for size in sizes),
            quality=QUALITY,
            thumbnailer=self._thumbnailer,
        )
        self._jobs.submit(self._kind, TARGET, request, None)
        return len(names)

    def tidy(self) -> None:
        """Remove older recipes, and the thumbnails and marks of images no longer kept."""
        if self._thumbnails.is_dir():
            for entry in self._thumbnails.iterdir():
                if entry != self._folder:
                    _remove(entry)
        if not self._folder.is_dir():
            return
        kept = set(_names_in(self._covers))
        for entry in self._folder.iterdir():
            image = entry.name[:64]
            if entry.name != _NO_TOOL and image not in kept:
                _remove(entry)

    def _missing(self) -> tuple[list[str], tuple[ThumbnailSize, ...]]:
        marks = {entry.name for entry in _entries(self._folder)}
        kept = sorted(_names_in(self._covers))
        fresh = [
            name
            for name in kept
            if f"{name}{_MADE}" not in marks and f"{name}{_UNREADABLE}" not in marks
        ]
        if fresh:
            return fresh, tuple(ThumbnailSize)
        return (
            [
                name
                for name in kept
                if f"{name}{_UNREADABLE}" not in marks
                and f"{name}{_COMPACT_MADE}" not in marks
                and f"{name}{_COMPACT_UNREADABLE}" not in marks
            ],
            (ThumbnailSize.COMPACT,),
        )

    def _waiting_for_a_program(self) -> bool:
        mark = self._folder / _NO_TOOL
        try:
            since = datetime.fromisoformat(mark.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return False
        if self._clock() - since < NO_TOOL_PAUSE:
            return True
        remove(mark, missing_ok=True)
        return False


def _complete(
    db: Session, job: Job, result: MadeThumbnailsResult, *, folder: Path, jobs_folder: Path
) -> None:
    """Publish requested sizes, preserving valid files already published.

    The persisted request determines which sizes are complete, including sizes
    whose original was too small to need a thumbnail.
    """
    row = db.get(JobRow, job.id)
    if row is None:
        message = f"There is no Job {job.id}."
        raise NotFoundError(message)
    requested = {size.label for size in MakeThumbnailsJob.model_validate(row.request).sizes}
    groups = _completion_groups(requested)
    work = jobs_folder / str(job.id)
    folder.mkdir(parents=True, exist_ok=True)
    for image in result.images:
        match image.status:
            case ThumbnailStatus.OK:
                completed_marks: list[str] = []
                for sizes, made_mark, unreadable_mark in groups:
                    made = [
                        work / f"{image.name}-{label}" for label in image.made if label in sizes
                    ]
                    valid = set(image.made) <= requested and _publish(made, folder)
                    completed_marks.append(made_mark if valid else unreadable_mark)
                # The global unreadable marker also ends compact retries.
                for mark in completed_marks:
                    _mark(folder / f"{image.name}{mark}")
            case ThumbnailStatus.UNREADABLE:
                for _, _, unreadable_mark in groups:
                    _mark(folder / f"{image.name}{unreadable_mark}")
            case ThumbnailStatus.NO_TOOL:
                (folder / _NO_TOOL).write_text(job_ended_at(job).isoformat(), encoding="utf-8")
            case ThumbnailStatus.TIMED_OUT:
                pass


def _completion_groups(requested: set[str]) -> list[tuple[frozenset[str], str, str]]:
    groups = [(_LEGACY_SIZES, _MADE, _UNREADABLE)] if requested >= _LEGACY_SIZES else []
    if ThumbnailSize.COMPACT.value in requested:
        groups.append(
            (frozenset({ThumbnailSize.COMPACT.value}), _COMPACT_MADE, _COMPACT_UNREADABLE)
        )
    return groups


def _publish(made: list[Path], folder: Path) -> bool:
    if not all(_is_thumbnail(folder / path.name) or _is_thumbnail(path) for path in made):
        return False
    for path in made:
        destination = folder / path.name
        if not _is_thumbnail(destination):
            replace(path, destination)
    return True


def job_ended_at(job: Job) -> datetime:
    """Return when the Job ended, or when it started or was made if that isn't recorded yet."""
    return job.finished_at or job.started_at or job.created_at


def _is_thumbnail(path: Path) -> bool:
    try:
        if path.is_symlink() or path.stat().st_size > MAX_THUMBNAIL_BYTES:
            return False
        with path.open("rb") as file:
            return cover_type(file.read(12)) in {CoverType.JPEG, CoverType.PNG}
    except OSError:
        return False


def _mark(path: Path) -> None:
    path.touch()


def _names_in(folder: Path) -> list[str]:
    return [entry.name for entry in _entries(folder) if _is_cover_id(entry.name)]


def _entries(folder: Path) -> list[os.DirEntry[str]]:
    try:
        with os.scandir(folder) as entries:
            return list(entries)
    except OSError:
        return []


def _remove(path: Path) -> None:
    with contextlib.suppress(OSError):
        if path.is_dir() and not path.is_symlink():
            shutil.rmtree(path)
        else:
            remove(path)
