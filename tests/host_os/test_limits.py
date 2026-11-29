"""A file size limit stops a write where the system can, and says whether it can."""

import sys
from pathlib import Path

import pytest

from medleyplay.host_os.limits import ENFORCES_FILE_SIZE, FileTooLargeError, file_size_limit


def test_the_limit_is_enforced_by_the_system_except_on_windows() -> None:
    assert ENFORCES_FILE_SIZE is (sys.platform != "win32")


def _write(path: Path, size: int) -> None:
    with path.open("wb") as file:
        file.write(b"\0" * size)


@pytest.mark.posix_only
def test_a_write_past_the_limit_is_refused_on_posix(tmp_path: Path) -> None:
    with pytest.raises(FileTooLargeError), file_size_limit(1024):
        _write(tmp_path / "album.m4a", 4096)


@pytest.mark.posix_only
def test_the_previous_limit_comes_back_afterward_on_posix(tmp_path: Path) -> None:
    with file_size_limit(1024):
        pass

    _write(tmp_path / "album.m4a", 4096)

    assert (tmp_path / "album.m4a").stat().st_size == 4096
