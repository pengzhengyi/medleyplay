"""Files open, read, sync, move and go away the same way on every system."""

import errno
import os
import threading
from pathlib import Path

import pytest

from medleyplay.host_os.files import (
    OPEN_BINARY,
    OPEN_NOFOLLOW,
    OPEN_NONBLOCK,
    open_folder,
    open_read,
    read_at,
    remove,
    replace,
    sync_file,
    sync_folder,
)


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


def _read_all(descriptor: int) -> bytes:
    try:
        return read_at(descriptor, 1024, 0)
    finally:
        os.close(descriptor)


def test_a_file_opened_to_read_gives_its_bytes_as_written(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"ID3\r\n\x1a\x00")

    assert _read_all(open_read(song)) == b"ID3\r\n\x1a\x00"


def test_opening_a_missing_file_to_read_says_it_is_missing(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        open_read(tmp_path / "missing.mp3")


def test_a_file_being_read_can_be_replaced_and_its_reader_keeps_the_old_bytes(
    tmp_path: Path,
) -> None:
    song, newer = tmp_path / "song.mp3", tmp_path / "newer.mp3"
    song.write_bytes(b"old")
    newer.write_bytes(b"new")
    reader = open_read(song)

    try:
        replace(newer, song)
    finally:
        kept = _read_all(reader)

    assert (kept, song.read_bytes(), newer.exists()) == (b"old", b"new", False)


def test_a_file_being_read_can_be_removed(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"old")
    reader = open_read(song)

    try:
        remove(song)
    finally:
        kept = _read_all(reader)

    assert (kept, song.exists()) == (b"old", False)


def test_removing_a_missing_file_says_so_unless_that_is_fine(tmp_path: Path) -> None:
    remove(tmp_path / "missing.mp3", missing_ok=True)

    with pytest.raises(FileNotFoundError):
        remove(tmp_path / "missing.mp3")


def test_syncing_a_file_open_to_read_keeps_its_bytes(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"ID3")
    descriptor = open_read(song)

    try:
        sync_file(descriptor)
    finally:
        os.close(descriptor)

    assert song.read_bytes() == b"ID3"


def test_a_folder_lists_describes_and_opens_its_files(tmp_path: Path) -> None:
    (tmp_path / "song.mp3").write_bytes(b"ID3")
    (tmp_path / "covers").mkdir()

    with open_folder(tmp_path) as folder:
        names = sorted(folder.names())
        size = folder.stat("song.mp3").st_size
        data = _read_all(folder.open_read("song.mp3"))

    assert (names, size, data) == (["covers", "song.mp3"], 3, b"ID3")


def test_a_file_linked_into_another_folder_is_the_same_file_there(tmp_path: Path) -> None:
    staged, published = tmp_path / "staged", tmp_path / "downloads"
    staged.mkdir()
    published.mkdir()
    (staged / "part").write_bytes(b"ID3")

    with open_folder(staged) as source, open_folder(published) as target:
        source.link("part", target, "1.mp3")
        same = os.path.samestat(source.stat("part"), target.stat("1.mp3"))
        target.sync()

    assert (same, (published / "1.mp3").read_bytes()) == (True, b"ID3")


def test_a_folder_removes_a_file_it_holds(tmp_path: Path) -> None:
    (tmp_path / "song.mp3").write_bytes(b"ID3")

    with open_folder(tmp_path) as folder:
        folder.remove("song.mp3")
        names = folder.names()

    assert names == ()


def test_a_folder_opens_the_folders_inside_it(tmp_path: Path) -> None:
    (tmp_path / "thumbnails" / "7").mkdir(parents=True)
    (tmp_path / "thumbnails" / "7" / "small").write_bytes(b"jpg")

    with (
        open_folder(tmp_path) as root,
        root.folder("thumbnails") as thumbnails,
        thumbnails.folder("7") as recipe,
    ):
        names = recipe.names()

    assert names == ("small",)


def test_a_file_is_not_opened_as_a_folder(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"ID3")

    with pytest.raises(NotADirectoryError), open_folder(song):
        pass


def test_a_missing_folder_says_it_is_missing(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError), open_folder(tmp_path / "missing"):
        pass


@pytest.mark.posix_only
def test_a_link_is_refused_when_opened_to_read_on_posix(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"ID3")
    (tmp_path / "link.mp3").symlink_to(song)

    with pytest.raises(OSError, match="symbolic links"):
        open_read(tmp_path / "link.mp3")
    with open_folder(tmp_path) as folder, pytest.raises(OSError, match="symbolic links"):
        folder.open_read("link.mp3")


def _held_without_delete_sharing(path: Path, for_seconds: float) -> threading.Thread:
    """Hold `path` open as Python's own `open` does, which shares no delete access."""
    held = path.open("rb")
    releaser = threading.Timer(for_seconds, held.close)
    releaser.start()
    return releaser


@pytest.mark.windows_only
def test_removing_a_file_held_briefly_on_windows_waits_for_it(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"ID3")
    releaser = _held_without_delete_sharing(song, for_seconds=0.3)

    remove(song)
    releaser.join()

    assert not song.exists()


@pytest.mark.windows_only
def test_replacing_a_file_held_briefly_on_windows_waits_for_it(tmp_path: Path) -> None:
    song, newer = tmp_path / "song.mp3", tmp_path / "newer.mp3"
    song.write_bytes(b"old")
    newer.write_bytes(b"new")
    releaser = _held_without_delete_sharing(song, for_seconds=0.3)

    replace(newer, song)
    releaser.join()

    assert song.read_bytes() == b"new"


@pytest.mark.windows_only
def test_a_file_held_for_long_on_windows_is_not_removed(tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"ID3")
    releaser = _held_without_delete_sharing(song, for_seconds=3)

    try:
        with pytest.raises(PermissionError):
            remove(song)
    finally:
        releaser.join()

    assert song.exists()
