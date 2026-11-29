"""Files open, read and sync the same way on every system."""

import errno
import os
from pathlib import Path

import pytest

from medleyplay.host_os.files import OPEN_BINARY, OPEN_NOFOLLOW, OPEN_NONBLOCK, read_at, sync_folder


def _opened(path: Path) -> int:
    return os.open(path, os.O_RDONLY | OPEN_BINARY | OPEN_NOFOLLOW | OPEN_NONBLOCK)


def test_a_regular_file_opens_with_the_portable_flags(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"ID3")

    descriptor = _opened(song)

    try:
        assert os.read(descriptor, 3) == b"ID3"
    finally:
        os.close(descriptor)


def test_reading_at_an_offset_gives_the_bytes_there(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"0123456789")
    descriptor = _opened(song)

    try:
        read = (read_at(descriptor, 3, 4), read_at(descriptor, 3, 0), read_at(descriptor, 4, 8))
    finally:
        os.close(descriptor)

    assert read == (b"456", b"012", b"89")


def test_bytes_read_are_the_bytes_written_even_where_text_would_differ(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"ID3\r\n\x1a\x00\xff")
    descriptor = _opened(song)

    try:
        assert read_at(descriptor, 16, 0) == b"ID3\r\n\x1a\x00\xff"
    finally:
        os.close(descriptor)


def test_bytes_written_are_kept_as_written_even_where_text_would_differ(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    descriptor = os.open(song, os.O_WRONLY | os.O_CREAT | OPEN_BINARY | OPEN_NOFOLLOW, 0o600)

    try:
        os.write(descriptor, b"ID3\r\n\n\x1a")
    finally:
        os.close(descriptor)

    assert song.read_bytes() == b"ID3\r\n\n\x1a"


def test_reading_past_the_end_gives_nothing(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"0123")
    descriptor = _opened(song)

    try:
        assert read_at(descriptor, 8, 4) == b""
    finally:
        os.close(descriptor)


@pytest.mark.posix_only
def test_reading_at_an_offset_leaves_the_position_alone_on_posix(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"0123456789")
    descriptor = _opened(song)

    try:
        read_at(descriptor, 3, 6)
        assert os.read(descriptor, 2) == b"01"
    finally:
        os.close(descriptor)


@pytest.mark.posix_only
def test_a_link_is_refused_on_posix(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"ID3")
    link = tmp_path / "link.mp3"
    link.symlink_to(song)

    with pytest.raises(OSError, match="symbolic links") as refused:
        _opened(link)

    assert refused.value.errno == errno.ELOOP


def test_syncing_a_folder_succeeds_and_keeps_its_entries(tmp_path: Path) -> None:
    (tmp_path / "next-server-id").write_text("2\n")

    sync_folder(tmp_path)

    assert (tmp_path / "next-server-id").read_text() == "2\n"


@pytest.mark.posix_only
def test_syncing_a_missing_folder_says_it_is_missing_on_posix(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        sync_folder(tmp_path / "missing")
