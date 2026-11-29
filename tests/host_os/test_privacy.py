"""A file is private when this account alone may open it."""

from pathlib import Path

import pytest

from medleyplay.host_os.privacy import PRIVATE_SOCKETS, owned_privately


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
