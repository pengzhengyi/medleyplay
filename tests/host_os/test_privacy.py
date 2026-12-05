"""A file or folder is private when this account alone may open it."""

import os
import subprocess  # nosec B404 -- the system's own icacls, to read an access list
from pathlib import Path

import pytest

from medleyplay.host_os.privacy import PRIVATE_SOCKETS, make_private_folder, owned_privately


def test_a_file_only_its_owner_may_open_is_private(tmp_path: Path) -> None:
    secret = tmp_path / "lock"
    secret.touch()
    secret.chmod(0o600)

    assert owned_privately(secret.stat())


@pytest.mark.posix_only
def test_a_file_others_may_read_is_not_private_on_posix(tmp_path: Path) -> None:
    shared = tmp_path / "lock"
    shared.touch()
    shared.chmod(0o644)

    assert not owned_privately(shared.stat())


@pytest.mark.posix_only
def test_unix_sockets_are_kept_private_on_posix() -> None:
    assert PRIVATE_SOCKETS


@pytest.mark.windows_only
def test_no_unix_socket_is_trusted_to_be_private_on_windows() -> None:
    assert not PRIVATE_SOCKETS


def test_a_private_folder_is_made_with_its_parents(tmp_path: Path) -> None:
    folder = tmp_path / "Music" / "medleyplay"

    make_private_folder(folder)

    assert folder.is_dir()
    assert owned_privately(folder.stat())


@pytest.mark.posix_only
def test_a_private_folder_on_posix_is_for_its_owner_alone(tmp_path: Path) -> None:
    folder = tmp_path / "medleyplay"

    make_private_folder(folder)

    assert folder.stat().st_mode & 0o777 == 0o700


def test_an_existing_folder_is_left_as_it_is(tmp_path: Path) -> None:
    folder = tmp_path / "medleyplay"
    folder.mkdir()
    (folder / "data.db").write_bytes(b"SQLite")

    make_private_folder(folder)

    assert (folder / "data.db").read_bytes() == b"SQLite"


@pytest.mark.windows_only
def test_a_private_folder_on_windows_inherits_no_access(tmp_path: Path) -> None:
    folder = tmp_path / "medleyplay"

    make_private_folder(folder)

    icacls = Path(os.environ.get("SYSTEMROOT", r"C:\Windows")) / "System32" / "icacls.exe"
    listed = subprocess.run(  # noqa: S603  # nosec B603 -- the system's icacls, a test folder
        [str(icacls), str(folder)], capture_output=True, check=True, text=True
    ).stdout
    entries = [line for line in listed.splitlines()[:-2] if line.strip()]
    assert entries, listed
    assert not any("(I)" in entry for entry in entries), listed
