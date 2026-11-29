"""The size limit of the files a process writes, on Windows."""

import sys
from collections.abc import Iterator
from contextlib import contextmanager

assert sys.platform == "win32"  # noqa: S101  # nosec B101 -- mypy checks this module as Windows only


@contextmanager
def file_size_limit(max_bytes: int) -> Iterator[None]:
    """Set no limit: Windows has none for a process, so the caller checks the size itself."""
    del max_bytes
    yield
