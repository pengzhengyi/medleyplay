"""Secrets in the Keychain: kept, replaced, forgotten, and bounded when the Keychain stalls."""

import os
import sys
import threading
import uuid
from datetime import timedelta

import pytest
from keyring.backend import KeyringBackend
from keyring.errors import KeyringLocked, PasswordDeleteError

from medleyplay.application.secrets import KeychainSecrets
from medleyplay.domain.errors import KeychainUnavailableError
from medleyplay.domain.linked_accounts import KEYCHAIN_SERVICE


class MemoryKeyring(KeyringBackend):
    """A keyring backend in memory, standing in for the Keychain."""

    priority = 1

    def __init__(self) -> None:
        super().__init__()  # type: ignore[no-untyped-call] # keyring's own __init__ is untyped
        self.items: dict[tuple[str, str], str] = {}

    def get_password(self, service: str, username: str) -> str | None:
        return self.items.get((service, username))

    def set_password(self, service: str, username: str, password: str) -> None:
        self.items[service, username] = password

    def delete_password(self, service: str, username: str) -> None:
        if self.items.pop((service, username), None) is None:
            raise PasswordDeleteError(username)


class StalledKeyring(MemoryKeyring):
    """A Keychain waiting on an access prompt nobody answers."""

    def __init__(self) -> None:
        super().__init__()
        self.release = threading.Event()

    def get_password(self, service: str, username: str) -> str | None:
        self.release.wait()
        return None


class LockedKeyring(MemoryKeyring):
    def set_password(self, service: str, username: str, password: str) -> None:
        raise KeyringLocked


class SmallKeyring(MemoryKeyring):
    """A store that keeps at most forty characters per secret, as a credential has a size."""

    def set_password(self, service: str, username: str, password: str) -> None:
        if len(password) > 40:
            raise ValueError(password)
        super().set_password(service, username, password)


class FailingKeyring(SmallKeyring):
    """A small store whose writes fail from the `fail_at`-th on, as if it were killed."""

    def __init__(self) -> None:
        super().__init__()
        self.writes = 0
        self.fail_at: int | None = None

    def set_password(self, service: str, username: str, password: str) -> None:
        self.writes += 1
        if self.fail_at is not None and self.writes >= self.fail_at:
            raise KeyringLocked
        super().set_password(service, username, password)


def _split(backend: KeyringBackend) -> KeychainSecrets:
    """Secrets kept in parts of 20 UTF-16 bytes: ten plain characters each."""
    return KeychainSecrets(backend=backend, part_bytes=20)


def test_a_secret_is_kept_replaced_and_forgotten() -> None:
    backend = MemoryKeyring()
    secrets = KeychainSecrets(backend=backend)

    secrets.set("3:bilibili", "first")
    secrets.set("3:bilibili", "second")

    assert secrets.get("3:bilibili") == "second"
    assert backend.items == {("medleyplay", "3:bilibili"): "second"}
    secrets.delete("3:bilibili")
    assert secrets.get("3:bilibili") is None


def test_forgetting_a_secret_that_is_not_there_is_fine() -> None:
    KeychainSecrets(backend=MemoryKeyring()).delete("3:bilibili")


def test_a_keychain_that_does_not_answer_fails_within_the_limit() -> None:
    backend = StalledKeyring()
    secrets = KeychainSecrets(backend=backend, timeout=timedelta(seconds=0.05))

    try:
        with pytest.raises(KeychainUnavailableError, match="didn't answer"):
            secrets.get("3:bilibili")
    finally:
        backend.release.set()


def test_a_locked_keychain_fails_saying_so() -> None:
    with pytest.raises(KeychainUnavailableError, match="KeyringLocked"):
        KeychainSecrets(backend=LockedKeyring()).set("3:bilibili", "x")


@pytest.mark.skipif(
    sys.platform != "darwin" or not os.environ.get("MEDLEYPLAY_KEYCHAIN_TEST"),
    reason="touches the real Keychain; set MEDLEYPLAY_KEYCHAIN_TEST=1 on macOS",
)
def test_the_real_keychain_keeps_and_forgets_a_secret() -> None:
    secrets = KeychainSecrets(service="medleyplay-test")
    name = f"test:{uuid.uuid4()}"

    secrets.set(name, "secret")
    try:
        assert secrets.get(name) == "secret"
    finally:
        secrets.delete(name)
    assert secrets.get(name) is None


def test_a_secret_longer_than_one_credential_is_kept_in_parts() -> None:
    backend = SmallKeyring()
    secrets = _split(backend)

    secrets.set("3:bilibili", "SESSDATA=" + "x" * 25)

    assert secrets.get("3:bilibili") == "SESSDATA=" + "x" * 25
    assert len(backend.items) == 1 + 4


def test_parts_are_measured_as_the_store_keeps_them_in_utf_16() -> None:
    backend = SmallKeyring()
    secrets = _split(backend)
    # Each of these takes two UTF-16 units, so five fill a part of 20 bytes.
    notes = "\U0001d11e" * 12

    secrets.set("3:bilibili", notes)

    assert secrets.get("3:bilibili") == notes
    assert len(backend.items) == 1 + 3


def test_a_shorter_secret_replacing_a_split_one_leaves_no_parts_behind() -> None:
    backend = SmallKeyring()
    secrets = _split(backend)
    secrets.set("3:bilibili", "y" * 35)

    secrets.set("3:bilibili", "short")

    assert (secrets.get("3:bilibili"), list(backend.items)) == (
        "short",
        [(KEYCHAIN_SERVICE, "3:bilibili")],
    )


def test_a_split_secret_replacing_another_leaves_only_its_own_parts() -> None:
    backend = SmallKeyring()
    secrets = _split(backend)
    secrets.set("3:bilibili", "y" * 35)

    secrets.set("3:bilibili", "z" * 25)

    assert (secrets.get("3:bilibili"), len(backend.items)) == ("z" * 25, 1 + 3)


@pytest.mark.parametrize("fail_at", [1, 2, 3, 4])
def test_a_replacement_cut_short_leaves_the_old_secret_whole(fail_at: int) -> None:
    backend = FailingKeyring()
    secrets = _split(backend)
    secrets.set("3:bilibili", "y" * 35)
    backend.writes, backend.fail_at = 0, fail_at

    with pytest.raises(KeychainUnavailableError):
        secrets.set("3:bilibili", "z" * 35)

    assert secrets.get("3:bilibili") == "y" * 35


def test_forgetting_a_split_secret_forgets_every_part() -> None:
    backend = SmallKeyring()
    secrets = _split(backend)
    secrets.set("3:bilibili", "z" * 35)

    secrets.delete("3:bilibili")

    assert (secrets.get("3:bilibili"), backend.items) == (None, {})


def test_a_split_secret_missing_a_part_is_not_returned_cut_short() -> None:
    backend = SmallKeyring()
    secrets = _split(backend)
    secrets.set("3:bilibili", "w" * 35)
    [second] = [key for key in backend.items if key[1].endswith("#2")]
    del backend.items[second]

    assert secrets.get("3:bilibili") is None


def test_a_secret_that_reads_like_a_split_head_is_kept_as_written() -> None:
    secrets = _split(SmallKeyring())

    secrets.set("3:bilibili", "medleyplay-split:ab12:2:9")

    assert secrets.get("3:bilibili") == "medleyplay-split:ab12:2:9"


def test_without_parts_a_secret_is_written_without_reading_the_store_first() -> None:
    backend = StalledKeyring()
    secrets = KeychainSecrets(backend=backend, timeout=timedelta(seconds=1), part_bytes=None)

    secrets.set("3:bilibili", "SESSDATA=1")
    backend.release.set()

    assert backend.items == {(KEYCHAIN_SERVICE, "3:bilibili"): "SESSDATA=1"}
