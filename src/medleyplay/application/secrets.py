"""Secrets the core keeps outside the database: logins, in the Keychain or Credential Manager.

macOS can ask for access to the Keychain, or keep it locked, and `keyring` waits
meanwhile, so every call has a time limit and fails as `KeychainUnavailableError`.
"""

import sys
import threading
from collections.abc import Callable
from datetime import timedelta
from typing import Final, Protocol

import keyring
import keyring.errors
from keyring.backend import KeyringBackend

from medleyplay.domain.errors import KeychainUnavailableError
from medleyplay.domain.linked_accounts import KEYCHAIN_SERVICE

KEYCHAIN_TIMEOUT: Final = timedelta(seconds=5)
# The Credential Manager keeps 2,560 bytes in one credential, which `keyring` fills with
# UTF-16: 1,280 characters. A linked-account login can be far longer.
WINDOWS_PART_LENGTH: Final = 1200
_SPLIT_MARK: Final = "medleyplay-split:"


class Secrets(Protocol):
    """Where secrets are kept, by name."""

    def get(self, name: str) -> str | None:
        """Return the secret, or `None` when there is none."""
        ...

    def set(self, name: str, value: str) -> None:
        """Keep `value`, replacing any secret of that name."""
        ...

    def delete(self, name: str) -> None:
        """Forget the secret; forgetting one that isn't there is fine."""
        ...


class KeychainSecrets:
    """Secrets in the macOS Keychain, under one service, each call bounded in time."""

    def __init__(
        self,
        service: str = KEYCHAIN_SERVICE,
        backend: KeyringBackend | None = None,
        timeout: timedelta = KEYCHAIN_TIMEOUT,
        part_length: int | None = WINDOWS_PART_LENGTH if sys.platform == "win32" else None,
    ) -> None:
        """Keep secrets under `service`, in `backend` or the system's own store.

        The system's store is the macOS Keychain or the Windows Credential Manager
        itself, never `keyring`'s chain of every backend it finds: a chain asks each
        backend in turn for a secret the store lacks, so any other backend installed,
        even a stalled one, would answer in its place.

        A secret longer than `part_length` is kept in parts: its own name holds a
        mark that counts them, and `name#1`, `name#2` and so on hold the text.
        """
        self._service = service
        self._backend = backend
        self._timeout = timeout
        self._part_length = part_length

    def get(self, name: str) -> str | None:
        """Return the secret, or `None` when there is none or a part of it is missing."""

        def get(keys: KeyringBackend) -> str | None:
            head = keys.get_password(self._service, name)
            count = _part_count(head)
            if count is None:
                return head
            parts = [keys.get_password(self._service, _part(name, n)) for n in range(1, count + 1)]
            return None if None in parts else "".join(part or "" for part in parts)

        return self._bounded(get)

    def set(self, name: str, value: str) -> None:
        """Keep `value`, replacing any secret of that name."""

        def store(keys: KeyringBackend) -> None:
            before = _part_count(keys.get_password(self._service, name)) or 0
            parts = self._parts(value)
            for n, part in enumerate(parts, start=1):
                keys.set_password(self._service, _part(name, n), part)
            head = value if not parts else f"{_SPLIT_MARK}{len(parts)}"
            keys.set_password(self._service, name, head)
            for n in range(len(parts) + 1, before + 1):
                _forget(keys, self._service, _part(name, n))

        self._bounded(store)

    def delete(self, name: str) -> None:
        """Forget the secret; forgetting one that isn't there is fine."""

        def delete(keys: KeyringBackend) -> None:
            count = _part_count(keys.get_password(self._service, name)) or 0
            _forget(keys, self._service, name)
            for n in range(1, count + 1):
                _forget(keys, self._service, _part(name, n))

        self._bounded(delete)

    def _parts(self, value: str) -> list[str]:
        """Split `value` when it is too long for one credential, or would read as a mark."""
        size = self._part_length
        if size is None or (len(value) <= size and not value.startswith(_SPLIT_MARK)):
            return []
        return [value[start : start + size] for start in range(0, len(value), size)] or [""]

    def _bounded[T](self, call: Callable[[KeyringBackend], T]) -> T:
        # A daemon thread per call, so one that never returns can't hold up the next.
        outcome: list[T] = []
        failure: list[BaseException] = []

        def run() -> None:
            try:
                outcome.append(call(self._backend or _system_keychain()))
            except Exception as error:  # noqa: BLE001 -- reported to the caller below
                failure.append(error)

        thread = threading.Thread(target=run, name="keychain", daemon=True)
        thread.start()
        thread.join(self._timeout.total_seconds())
        if thread.is_alive():
            message = f"The Keychain didn't answer within {self._timeout.total_seconds():g} s."
            raise KeychainUnavailableError(message)
        if failure:
            message = f"The Keychain refused: {type(failure[0]).__name__}."
            raise KeychainUnavailableError(message) from failure[0]
        return outcome[0]


def _part(name: str, number: int) -> str:
    return f"{name}#{number}"


def _part_count(head: str | None) -> int | None:
    if head is None or not head.startswith(_SPLIT_MARK):
        return None
    count = head.removeprefix(_SPLIT_MARK)
    return int(count) if count.isdecimal() else None


def _forget(keys: KeyringBackend, service: str, name: str) -> None:
    try:
        keys.delete_password(service, name)
    except keyring.errors.PasswordDeleteError:
        return


def _system_keychain(platform: str = sys.platform) -> KeyringBackend:
    if platform == "darwin":  # pragma: no cover -- CI runs on Linux
        from keyring.backends import macOS  # noqa: PLC0415 -- it exists only on macOS

        return macOS.Keyring()  # type: ignore[no-untyped-call] # keyring's own __init__ is untyped
    if platform == "win32":  # pragma: no cover -- the Windows job measures no coverage
        from keyring.backends import Windows  # noqa: PLC0415 -- it works only on Windows

        return Windows.WinVaultKeyring()  # type: ignore[no-untyped-call] # keyring's own __init__ is untyped
    return keyring.get_keyring()  # pragma: no cover -- the suites always pass a backend
