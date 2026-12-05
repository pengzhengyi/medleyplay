"""Secrets the core keeps outside the database: logins, in the Keychain or Credential Manager.

macOS can ask for access to the Keychain, or keep it locked, and `keyring` waits
meanwhile, so every call has a time limit and fails as `KeychainUnavailableError`.
"""

import sys
import threading
from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta
from typing import Final, Protocol
from uuid import uuid4

import keyring
import keyring.errors
from keyring.backend import KeyringBackend

from medleyplay.domain.errors import KeychainUnavailableError
from medleyplay.domain.linked_accounts import KEYCHAIN_SERVICE

KEYCHAIN_TIMEOUT: Final = timedelta(seconds=5)
SECRET_STORE: Final = "the Credential Manager" if sys.platform == "win32" else "the Keychain"
"""What the system's own store of secrets is called, as a message names it."""
# The Credential Manager keeps 2,560 bytes in one credential, which `keyring` fills with
# UTF-16. A linked-account login can be far longer.
WINDOWS_PART_BYTES: Final = 2400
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
        part_bytes: int | None = WINDOWS_PART_BYTES if sys.platform == "win32" else None,
    ) -> None:
        """Keep secrets under `service`, in `backend` or the system's own store.

        The system's store is the macOS Keychain or the Windows Credential Manager
        itself, never `keyring`'s chain of every backend it finds: a chain asks each
        backend in turn for a secret the store lacks, so any other backend installed,
        even a stalled one, would answer in its place.

        With `part_bytes`, a secret longer than that in UTF-16 is kept in parts. Each
        value written gets a generation of its own: its parts are `name#<gen>#1`,
        `name#<gen>#2` and so on, and only then does `name` itself name them, as
        `medleyplay-split:<gen>:<parts>:<length>`. A reader therefore sees the old
        value or the new one, never a mix, and a missing part reads as no secret.
        """
        self._service = service
        self._backend = backend
        self._timeout = timeout
        self._part_bytes = part_bytes

    def get(self, name: str) -> str | None:
        """Return the secret, or `None` when there is none or a part of it is missing."""

        def get(keys: KeyringBackend) -> str | None:
            head = keys.get_password(self._service, name)
            split = _Split.read(head) if self._part_bytes is not None else None
            if split is None:
                return head
            parts = [keys.get_password(self._service, part) for part in split.names(name)]
            joined = None if None in parts else "".join(part or "" for part in parts)
            return joined if joined is not None and len(joined) == split.length else None

        return self._bounded(get)

    def set(self, name: str, value: str) -> None:
        """Keep `value`, replacing any secret of that name."""

        def store(keys: KeyringBackend) -> None:
            if self._part_bytes is None:
                keys.set_password(self._service, name, value)
                return
            before = _Split.read(keys.get_password(self._service, name))
            parts = _parts(value, self._part_bytes)
            if parts:
                generation = uuid4().hex[:8]
                while before is not None and generation == before.generation:
                    generation = uuid4().hex[:8]
                split = _Split(generation, len(parts), len(value))
                for part_name, part in zip(split.names(name), parts, strict=True):
                    keys.set_password(self._service, part_name, part)
                keys.set_password(self._service, name, split.head())
            else:
                keys.set_password(self._service, name, value)
            if before is not None:
                for part_name in before.names(name):
                    _forget(keys, self._service, part_name)

        self._bounded(store)

    def delete(self, name: str) -> None:
        """Forget the secret; forgetting one that isn't there is fine."""

        def delete(keys: KeyringBackend) -> None:
            split = None
            if self._part_bytes is not None:
                split = _Split.read(keys.get_password(self._service, name))
            _forget(keys, self._service, name)
            for part_name in split.names(name) if split is not None else ():
                _forget(keys, self._service, part_name)

        self._bounded(delete)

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
            seconds = self._timeout.total_seconds()
            message = f"{SECRET_STORE.capitalize()} didn't answer within {seconds:g} s."
            raise KeychainUnavailableError(message)
        if failure:
            message = f"{SECRET_STORE.capitalize()} refused: {type(failure[0]).__name__}."
            raise KeychainUnavailableError(message) from failure[0]
        return outcome[0]


@dataclass(frozen=True)
class _Split:
    """The head of a secret kept in parts: their generation, count and joined length."""

    generation: str
    count: int
    length: int

    @staticmethod
    def read(head: str | None) -> "_Split | None":
        if head is None or not head.startswith(_SPLIT_MARK):
            return None
        fields = head.removeprefix(_SPLIT_MARK).split(":")
        if len(fields) != 3 or not all(field.isalnum() for field in fields):  # noqa: PLR2004
            return None
        generation, count, length = fields
        if not (count.isdecimal() and length.isdecimal()):
            return None
        return _Split(generation, int(count), int(length))

    def head(self) -> str:
        return f"{_SPLIT_MARK}{self.generation}:{self.count}:{self.length}"

    def names(self, name: str) -> list[str]:
        return [f"{name}#{self.generation}#{number}" for number in range(1, self.count + 1)]


def _parts(value: str, part_bytes: int) -> list[str]:
    """Split `value` into parts of at most `part_bytes` in UTF-16, or none if it fits whole.

    A value that would read as a head is split too, so it reads back as written.
    """
    if len(value.encode("utf-16-le")) <= part_bytes and not value.startswith(_SPLIT_MARK):
        return []
    parts: list[str] = []
    current: list[str] = []
    size = 0
    for character in value:
        width = len(character.encode("utf-16-le"))
        if size + width > part_bytes:
            parts.append("".join(current))
            current, size = [], 0
        current.append(character)
        size += width
    return [*parts, "".join(current)]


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
