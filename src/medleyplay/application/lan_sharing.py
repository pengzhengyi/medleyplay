"""Apply the saved LAN sharing choice to one verified physical connection."""

import asyncio
import hashlib
from collections.abc import AsyncIterator, Callable, Coroutine
from contextlib import asynccontextmanager
from dataclasses import dataclass
from enum import StrEnum
from typing import Final, Literal, Protocol

from medleyplay.application.lan_profiles import LanProfile, LanProfiles, SharingMode, network_id
from medleyplay.application.network import LanConnection
from medleyplay.domain.errors import ConflictError

_POLL_SECONDS: Final = 5.0
_CONNECTION_CHANGED: Final = "The current network changed. Read the network settings and try again."


class ShareIssue(StrEnum):
    """Why sharing did not start or stopped."""

    HELPER_UNAVAILABLE = "helper_unavailable"
    RESTART_REQUIRED = "restart_required"
    START_FAILED = "start_failed"
    NETWORK_CHANGED = "network_changed"
    ALREADY_SHARING = "already_sharing"


class ShareListener(Protocol):
    """The managed server's signed LAN listener."""

    @property
    def available(self) -> bool:
        """Return whether a signed helper is available."""
        ...

    @property
    def port(self) -> int:
        """Return the port the server uses for sharing from Settings."""
        ...

    def permits(self, address: str) -> bool:
        """Return whether the startup Host list permits an exact private address."""
        ...

    def listening(self) -> bool:
        """Return whether the helper still runs."""
        ...

    async def prepare(self) -> bool:
        """Verify the helper before its final permission check."""
        ...

    async def open(self, address: str, port: int) -> bool:
        """Try to start the helper and wait for it to listen."""
        ...

    async def close(self) -> None:
        """Stop the helper and wait for it to exit."""
        ...


@dataclass(frozen=True)
class ProfileEdit:
    """An edit made against the network and profile revision shown in Settings."""

    id: str
    nickname: str
    mode: SharingMode
    revision: int
    observed: str | None


@dataclass(frozen=True)
class ShareView:
    """The network now, remembered choices, and the verified listener's URL, if running."""

    current: LanConnection | None
    profiles: tuple[LanProfile, ...]
    url: str | None
    issue: ShareIssue | None
    starting: bool


@dataclass(frozen=True)
class ShareStatus:
    """Listener state that can be read without probing the network."""

    url: str | None
    starting: bool


@dataclass(frozen=True)
class _Start:
    connection: LanConnection
    generation: int
    port: int
    address: str | None = None
    reason: Literal["manual", "auto", "startup"] = "manual"
    detected_address: bool = False


def connection_stamp(connection: LanConnection | None) -> str | None:
    """Identify what was current when the panel was read, including the lease and interface."""
    if connection is None:
        return None
    raw = f"{network_id(connection.key)}\n{connection.interface}\n{connection.address}"
    return hashlib.sha256(raw.encode()).hexdigest()


class LanSharing:
    """Coordinate browser and CLI requests with startup, monitoring, and shutdown."""

    def __init__(
        self,
        profiles: LanProfiles,
        listener: ShareListener,
        probe: Callable[[str | None], LanConnection | None],
        set_up: Callable[[], bool],
        *,
        manual_probe: Callable[[], LanConnection | None] | None = None,
    ) -> None:
        """Use `probe` to verify the connection before and after the helper starts."""
        self._profiles = profiles
        self._listener = listener
        self._probe = probe
        self._manual_probe = manual_probe
        self._set_up = set_up
        self._lock = asyncio.Lock()
        self._closed = asyncio.Event()
        self._closed.set()
        self._generation = 0
        self._startup_generation: int | None = None
        self._startup_eligible: set[str] = set()
        self._pending: tuple[_Start, asyncio.Task[str | None]] | None = None
        self._off_edits: dict[str, set[asyncio.Event]] = {}
        self._active: tuple[_Start, str] | None = None
        self._issue: ShareIssue | None = None

    @asynccontextmanager
    async def serving(self) -> AsyncIterator[None]:
        """Own background work and stop the helper before releasing the server."""
        generation = self._generation
        self._startup_eligible = {
            profile.id
            for profile in await asyncio.to_thread(self._profiles.list)
            if profile.mode is SharingMode.AUTO
        }
        self._closed.clear()
        self._startup_generation = generation
        async with asyncio.TaskGroup() as work:
            work.create_task(self._auto_start(generation))
            work.create_task(self._watch())
            try:
                yield
            finally:
                self._closed.set()
                await self.stop()

    def address(self) -> str | None:
        """Advertise only a published listener that is still running."""
        return self._active[1] if self._active is not None and self._listener.listening() else None

    def status(self) -> ShareStatus:
        """Return the listener's URL and whether a start is being considered."""
        starting = self._startup_generation == self._generation or self._pending is not None
        return ShareStatus(self.address(), starting)

    async def view(self) -> ShareView:
        """Read the current network and the profiles without changing sharing."""
        async with self._lock:
            current = await self._read()
            issue = self._issue
            if not self._listener.available:
                issue = ShareIssue.HELPER_UNAVAILABLE
            elif current is not None and not self._listener.permits(current.address):
                issue = ShareIssue.RESTART_REQUIRED
            profiles = await asyncio.to_thread(self._profiles.list)
            status = self.status()
            return ShareView(current, profiles, status.url, issue, status.starting)

    async def save(self, edit: ProfileEdit) -> ShareView:
        """Save a profile; apply a mode change only to its own listener or current connection."""
        gate = asyncio.Event() if edit.mode is SharingMode.OFF else None
        if gate is not None:
            self._off_edits.setdefault(edit.id, set()).add(gate)
        await _settle(self._save(edit, self._generation, gate))
        return await self.view()

    async def _save(self, edit: ProfileEdit, generation: int, gate: asyncio.Event | None) -> None:
        try:
            work = await self._validate_edit(edit, generation)
        finally:
            if gate is not None:
                pending = self._off_edits[edit.id]
                pending.remove(gate)
                if not pending:
                    del self._off_edits[edit.id]
                gate.set()
        if work is not None:
            await asyncio.shield(work)

    async def _validate_edit(
        self, edit: ProfileEdit, generation: int
    ) -> asyncio.Task[str | None] | None:
        async with self._lock:
            current = await self._read()
            if connection_stamp(current) != edit.observed:
                raise ConflictError(_CONNECTION_CHANGED)
            is_current = current is not None and network_id(current.key) == edit.id
            previous = await asyncio.to_thread(self._profiles.get, edit.id)
            if previous is None and not is_current:
                raise ConflictError(_CONNECTION_CHANGED)
            await asyncio.to_thread(
                self._profiles.save, edit.id, edit.nickname, edit.mode, edit.revision
            )
            if previous is None or previous.mode is not edit.mode:
                self._startup_eligible.discard(edit.id)
            return await self._apply_edit(
                edit, current if is_current else None, previous, generation
            )

    async def start(
        self, observed: str | None = None, *, address: str | None = None, port: int | None = None
    ) -> str:
        """Start explicitly on the observed current connection or a CLI address."""
        return await self._start(observed, address, port)

    async def start_manual(self, address: str | None, port: int | None) -> str:
        """Start a one-time share from the private CLI, discovering an omitted address."""
        return await self._start(None, address, port, detect_address=address is None)

    async def _start(
        self,
        observed: str | None,
        address: str | None,
        port: int | None,
        *,
        detect_address: bool = False,
    ) -> str:
        generation = self._generation
        async with self._lock:
            if not await asyncio.to_thread(self._set_up):
                message = "Finish setup on the Mac before enabling LAN sharing."
                raise ConflictError(message)
            current = await self._start_connection(observed, address, detect_address=detect_address)
            if detect_address:
                address = current.address
            self._require_permitted(await self._profile(current), allow_unsaved=address is not None)
            attempt = _Start(
                current,
                generation,
                port if port is not None else self._listener.port,
                address,
                detected_address=detect_address,
            )
            work = self._begin(attempt)
        url = await asyncio.shield(work) if work is not None else None
        if url is None:
            message = "Could not start LAN sharing. Check its status in Network settings."
            raise ConflictError(message)
        return url

    async def _start_connection(
        self, observed: str | None, address: str | None, *, detect_address: bool
    ) -> LanConnection:
        if detect_address:
            current = await self._detect()
            if current is None:
                message = "No eligible private LAN address found. Check the Mac's connection."
                raise ConflictError(message)
            return current
        current = await self._read(address)
        if address is None and connection_stamp(current) != observed:
            raise ConflictError(_CONNECTION_CHANGED)
        if current is None or (address is not None and address != current.address):
            message = "Medleyplay cannot identify the network for this address."
            raise ConflictError(message)
        return current

    async def _detect(self) -> LanConnection | None:
        return await asyncio.to_thread(self._manual_probe) if self._manual_probe else None

    async def stop(self) -> None:
        """Invalidate a pending start before waiting for its work or the live listener."""
        self._generation += 1
        await _settle(self._finish_stop())

    async def _finish_stop(self) -> None:
        async with self._lock:
            work = await self._stop_locked()
        if work is not None:
            await asyncio.shield(work)

    async def _read(self, address: str | None = None) -> LanConnection | None:
        return await asyncio.to_thread(self._probe, address)

    async def _profile(self, connection: LanConnection) -> LanProfile | None:
        return await asyncio.to_thread(self._profiles.get, network_id(connection.key))

    async def _auto_start(self, generation: int) -> None:
        try:
            await self._start_if_remembered(generation)
        finally:
            self._startup_generation = None
            self._startup_eligible.clear()

    async def _start_if_remembered(self, generation: int) -> None:
        if (
            not self._startup_eligible
            or not self._listener.available
            or not await asyncio.to_thread(self._set_up)
        ):
            return
        connection = await self._read()
        if connection is None:
            return
        async with self._lock:
            profile = await self._profile(connection)
            if profile is None or profile.mode is not SharingMode.AUTO:
                return
            work = self._begin(
                _Start(connection, generation, self._listener.port, reason="startup")
            )
        if work is not None:
            await asyncio.shield(work)

    async def _apply_edit(
        self,
        edit: ProfileEdit,
        current: LanConnection | None,
        previous: LanProfile | None,
        generation: int,
    ) -> asyncio.Task[str | None] | None:
        affected = any(
            connection is not None and network_id(connection.key) == edit.id
            for connection in (
                self._active[0].connection if self._active is not None else None,
                self._pending[0].connection if self._pending is not None else None,
            )
        )
        if edit.mode is SharingMode.OFF and affected:
            return await self._stop_locked()
        if (
            current is not None
            and edit.mode is SharingMode.AUTO
            and (previous is None or previous.mode is not SharingMode.AUTO)
            and self.address() is None
        ):
            return self._begin(_Start(current, generation, self._listener.port, reason="auto"))
        return None

    def _begin(self, attempt: _Start) -> asyncio.Task[str | None] | None:
        if not self._wanted(attempt):
            return None
        if not self._listener.available:
            self._issue = ShareIssue.HELPER_UNAVAILABLE
        elif not self._listener.permits(attempt.connection.address):
            self._issue = None
        elif self._pending is not None or self.address() is not None:
            self._issue = ShareIssue.ALREADY_SHARING
        else:
            self._issue = None
            self._active = None
            work = asyncio.create_task(self._activate(attempt))
            self._pending = (attempt, work)
            return work
        return None

    async def _activate(self, attempt: _Start) -> str | None:
        published = False
        try:
            if not await self._listener.prepare() or not await self._confirm(attempt):
                return None
            if not await self._listener.open(attempt.connection.address, attempt.port):
                if self._wanted(attempt):
                    self._issue = ShareIssue.START_FAILED
                return None
            url = f"http://{attempt.connection.address}:{attempt.port}"
            published = await self._confirm(attempt, url=url)
            return url if published else None
        finally:
            if not published:
                await self._listener.close()
            self._pending = None

    async def _confirm(self, attempt: _Start, *, url: str | None = None) -> bool:
        profile_id = network_id(attempt.connection.key)
        while self._wanted(attempt):
            async with self._lock:
                if not self._wanted(attempt):
                    return False
                current = await self._verify_connection(attempt)
                if current != attempt.connection:
                    if self._wanted(attempt):
                        self._issue = ShareIssue.NETWORK_CHANGED
                    return False
                profile = await self._profile(current)
                pending_off = tuple(self._off_edits.get(profile_id, ()))
                if not pending_off:
                    if not self._wanted(attempt) or not self._allows_start(attempt, profile):
                        return False
                    if url is not None:
                        self._active = (attempt, url)
                    return True
            await asyncio.gather(*(gate.wait() for gate in pending_off))
        return False

    async def _verify_connection(self, attempt: _Start) -> LanConnection | None:
        if not attempt.detected_address:
            return await self._read(attempt.address)
        try:
            return await self._detect()
        except ConflictError:
            return None

    @staticmethod
    def _allows_start(attempt: _Start, profile: LanProfile | None) -> bool:
        permitted = profile is None or profile.mode is not SharingMode.OFF
        if attempt.reason != "manual":
            permitted = profile is not None and profile.mode is SharingMode.AUTO
        return permitted

    def _wanted(self, attempt: _Start) -> bool:
        return (
            not self._closed.is_set()
            and attempt.generation == self._generation
            and (
                attempt.reason != "startup"
                or network_id(attempt.connection.key) in self._startup_eligible
            )
        )

    async def _stop_locked(self) -> asyncio.Task[str | None] | None:
        self._generation += 1
        self._issue = None
        self._active = None
        if self._pending is not None:
            return self._pending[1]
        await self._listener.close()
        return None

    async def _watch(self) -> None:
        while not self._closed.is_set():
            try:
                await asyncio.wait_for(self._closed.wait(), timeout=_POLL_SECONDS)
            except TimeoutError:
                await self.check_connection()

    async def check_connection(self) -> None:
        """Stop an active share if its bound connection cannot still be verified."""
        async with self._lock:
            if self._active is None:
                return
            attempt, _ = self._active
            if (
                not self._listener.listening()
                or await self._read(attempt.address) != attempt.connection
            ):
                self._active = None
                await self._listener.close()
                self._issue = ShareIssue.NETWORK_CHANGED

    @staticmethod
    def _require_permitted(profile: LanProfile | None, *, allow_unsaved: bool) -> None:
        if (profile is None and not allow_unsaved) or (
            profile is not None and profile.mode is SharingMode.OFF
        ):
            message = "Choose Manual or Auto for this network before starting LAN sharing."
            raise ConflictError(message)


async def _settle[T](change: Coroutine[object, object, T]) -> T:
    work = asyncio.create_task(change)
    try:
        return await asyncio.shield(work)
    except asyncio.CancelledError:
        await asyncio.gather(work, return_exceptions=True)
        raise
