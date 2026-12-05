import asyncio
from dataclasses import replace
from ipaddress import IPv4Network
from threading import Event

import pytest
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.lan_profiles import LanProfile, LanProfiles, SharingMode, network_id
from medleyplay.application.lan_sharing import (
    LanSharing,
    ProfileEdit,
    ShareIssue,
    ShareView,
    connection_stamp,
)
from medleyplay.application.network import LanConnection
from medleyplay.domain.errors import ConflictError
from medleyplay.domain.mode import NetworkKey

HOME = LanConnection(
    NetworkKey("02:00:00:00:00:01", IPv4Network("192.168.10.0/24")), "en0", "192.168.10.41"
)
OFFICE = replace(HOME, key=replace(HOME.key, router="02:00:00:00:00:02"))


class Helper:
    """A Share listener that records its address without opening any socket."""

    available = True
    port = 8000

    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self.address: tuple[str, int] | None = None
        self.opens: list[tuple[str, int]] = []

    def permits(self, address: str) -> bool:
        return address in {"192.168.10.41", "192.168.10.84"}

    def listening(self) -> bool:
        return self.address is not None

    async def prepare(self) -> bool:
        return self.available

    async def open(self, address: str, port: int) -> bool:
        self.opens.append((address, port))
        self.address = (address, port)
        self.started.set()
        await self.release.wait()
        return True

    async def close(self) -> None:
        self.address = None


async def settled(sharing: LanSharing) -> ShareView:
    for _ in range(100):
        state = await sharing.view()
        if not state.starting:
            return state
    pytest.fail("The startup attempt did not settle.")


def test_auto_uses_the_current_lease_and_shutdown_reaps_the_helper(
    units: sessionmaker[Session],
) -> None:
    profiles = LanProfiles(units)
    home = replace(HOME, address="192.168.10.84")
    profiles.save(network_id(HOME.key), "Home", SharingMode.AUTO, revision=0)

    async def exercise() -> None:
        helper = Helper()
        helper.release.set()
        sharing = LanSharing(profiles, helper, lambda _: home, lambda: True)
        async with sharing.serving():
            assert (await settled(sharing)).url == "http://192.168.10.84:8000"
            assert helper.opens == [("192.168.10.84", 8000)]
        assert not helper.listening()
        assert sharing.address() is None

    asyncio.run(exercise())


@pytest.mark.parametrize("mode", [SharingMode.OFF, SharingMode.MANUAL, None])
def test_off_manual_and_unremembered_networks_do_not_share_on_startup(
    units: sessionmaker[Session], mode: SharingMode | None
) -> None:
    profiles = LanProfiles(units)
    if mode is not None:
        profiles.save(network_id(HOME.key), "Home", mode, revision=0)

    async def exercise() -> None:
        helper = Helper()
        helper.release.set()
        sharing = LanSharing(profiles, helper, lambda _: HOME, lambda: True)
        async with sharing.serving():
            assert (await settled(sharing)).url is None
            assert helper.opens == []

    asyncio.run(exercise())


def test_a_same_address_network_change_stops_without_starting_on_the_new_network(
    units: sessionmaker[Session],
) -> None:
    profiles = LanProfiles(units)
    home = profiles.save(network_id(HOME.key), "Home", SharingMode.MANUAL, revision=0)
    profiles.save(network_id(OFFICE.key), "Office", SharingMode.AUTO, revision=0)
    connection = HOME

    async def exercise() -> None:
        nonlocal connection
        helper = Helper()
        helper.release.set()
        sharing = LanSharing(profiles, helper, lambda _: connection, lambda: True)
        async with sharing.serving():
            await settled(sharing)
            assert await sharing.start(connection_stamp(HOME)) == "http://192.168.10.41:8000"
            connection = OFFICE
            await sharing.check_connection()

            view = await sharing.view()
            assert (view.url, view.issue) == (None, ShareIssue.NETWORK_CHANGED)
            assert not helper.listening()
            assert helper.opens == [("192.168.10.41", 8000)]
            assert profiles.get(home.id) == home

    asyncio.run(exercise())


def test_stop_during_startup_probe_prevents_a_late_share(units: sessionmaker[Session]) -> None:
    profiles = LanProfiles(units)
    profiles.save(network_id(HOME.key), "Home", SharingMode.AUTO, revision=0)
    probing, release = Event(), Event()

    def probe(_: str | None) -> LanConnection:
        probing.set()
        assert release.wait(5)
        return HOME

    async def exercise() -> None:
        helper = Helper()
        helper.release.set()
        sharing = LanSharing(profiles, helper, probe, lambda: True)
        async with sharing.serving():
            assert await asyncio.to_thread(probing.wait, 3)
            await sharing.stop()
            release.set()
        assert helper.opens == []

    asyncio.run(exercise())


def test_stop_during_manual_address_detection_prevents_a_late_share(
    units: sessionmaker[Session],
) -> None:
    probing, release = Event(), Event()

    def detect() -> LanConnection:
        probing.set()
        assert release.wait(5)
        return HOME

    async def exercise() -> None:
        helper = Helper()
        helper.release.set()
        sharing = LanSharing(
            LanProfiles(units), helper, lambda _: HOME, lambda: True, manual_probe=detect
        )
        async with sharing.serving():
            starting = asyncio.create_task(sharing.start_manual(None, None))
            try:
                assert await asyncio.to_thread(probing.wait, 3)
                stopping = asyncio.create_task(sharing.stop())
                await asyncio.sleep(0)
            finally:
                release.set()
            await stopping
            with pytest.raises(ConflictError):
                await starting
            assert helper.opens == []

    asyncio.run(exercise())


def test_manual_detection_does_not_bind_if_a_second_address_appears_before_open(
    units: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    ambiguous = False

    def detect() -> LanConnection:
        if ambiguous:
            message = "Multiple private LAN addresses found."
            raise ConflictError(message)
        return HOME

    async def exercise() -> None:
        helper = Helper()
        helper.release.set()

        async def verify() -> bool:
            nonlocal ambiguous
            ambiguous = True
            return True

        monkeypatch.setattr(helper, "prepare", verify)
        sharing = LanSharing(
            LanProfiles(units), helper, lambda _: HOME, lambda: True, manual_probe=detect
        )
        async with sharing.serving():
            with pytest.raises(ConflictError):
                await sharing.start_manual(None, None)

            assert helper.opens == []
            assert (await sharing.view()).issue is ShareIssue.NETWORK_CHANGED

    asyncio.run(exercise())


def test_shutdown_while_the_helper_is_starting_reaps_it(units: sessionmaker[Session]) -> None:
    profiles = LanProfiles(units)
    profiles.save(network_id(HOME.key), "Home", SharingMode.AUTO, revision=0)

    async def exercise() -> None:
        helper = Helper()
        sharing = LanSharing(profiles, helper, lambda _: HOME, lambda: True)
        async with sharing.serving():
            await asyncio.wait_for(helper.started.wait(), timeout=3)
            assert sharing.address() is None
            asyncio.get_running_loop().call_soon(helper.release.set)

        assert sharing.address() is None
        assert not helper.listening()

    asyncio.run(exercise())


def test_off_during_helper_readiness_prevents_publication(
    units: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    profiles = LanProfiles(units)
    home = profiles.save(network_id(HOME.key), "Home", SharingMode.MANUAL, revision=0)

    async def exercise() -> None:
        helper = Helper()
        stored = asyncio.Event()
        loop = asyncio.get_running_loop()
        save = profiles.save

        def signal_save(
            profile_id: str, nickname: str, mode: SharingMode, revision: int
        ) -> LanProfile:
            profile = save(profile_id, nickname, mode, revision)
            loop.call_soon_threadsafe(stored.set)
            return profile

        monkeypatch.setattr(profiles, "save", signal_save)
        sharing = LanSharing(profiles, helper, lambda _: HOME, lambda: True)
        async with sharing.serving():
            starting = asyncio.create_task(sharing.start(connection_stamp(HOME)))
            await asyncio.wait_for(helper.started.wait(), timeout=3)
            assert sharing.address() is None
            edit = ProfileEdit(
                home.id, "Home", SharingMode.OFF, home.revision, connection_stamp(HOME)
            )
            off = asyncio.create_task(sharing.save(edit))
            await asyncio.wait_for(stored.wait(), timeout=3)
            helper.release.set()
            await off
            with pytest.raises(ConflictError):
                await starting
            assert sharing.address() is None
            assert not helper.listening()

    asyncio.run(asyncio.wait_for(exercise(), timeout=5))


def test_edit_of_an_inactive_network_refuses_a_stale_connection(
    units: sessionmaker[Session],
) -> None:
    profiles = LanProfiles(units)
    office = profiles.save(network_id(OFFICE.key), "Office", SharingMode.MANUAL, revision=0)

    async def exercise() -> None:
        helper = Helper()
        sharing = LanSharing(profiles, helper, lambda _: OFFICE, lambda: True)
        async with sharing.serving():
            with pytest.raises(ConflictError):
                await sharing.save(
                    ProfileEdit(
                        office.id,
                        "Office",
                        SharingMode.AUTO,
                        office.revision,
                        connection_stamp(HOME),
                    )
                )
            assert profiles.get(office.id) == office
            assert helper.opens == []

    asyncio.run(exercise())


def test_saving_auto_for_an_inactive_network_cannot_add_it_to_pending_startup(
    units: sessionmaker[Session],
) -> None:
    profiles = LanProfiles(units)
    profiles.save(network_id(HOME.key), "Home", SharingMode.AUTO, revision=0)
    office = profiles.save(network_id(OFFICE.key), "Office", SharingMode.MANUAL, revision=0)
    probing, release = Event(), Event()
    current = HOME

    def probe(_: str | None) -> LanConnection:
        if not probing.is_set():
            probing.set()
            assert release.wait(5)
        return current

    async def exercise() -> None:
        nonlocal current
        helper = Helper()
        helper.release.set()
        sharing = LanSharing(profiles, helper, probe, lambda: True)
        async with sharing.serving():
            try:
                assert await asyncio.to_thread(probing.wait, 3)
                await sharing.save(
                    ProfileEdit(
                        office.id,
                        "Office",
                        SharingMode.AUTO,
                        office.revision,
                        connection_stamp(HOME),
                    )
                )
                current = OFFICE
            finally:
                release.set()

            assert (await settled(sharing)).url is None
            assert helper.opens == []

    asyncio.run(exercise())


def test_a_current_network_share_stops_when_a_different_interface_becomes_primary(
    units: sessionmaker[Session],
) -> None:
    profiles = LanProfiles(units)
    profiles.save(network_id(HOME.key), "Home", SharingMode.MANUAL, revision=0)
    primary = HOME

    async def exercise() -> None:
        nonlocal primary
        helper = Helper()
        helper.release.set()
        sharing = LanSharing(
            profiles,
            helper,
            lambda explicit: HOME if explicit == HOME.address else primary,
            lambda: True,
        )
        async with sharing.serving():
            await settled(sharing)
            await sharing.start(connection_stamp(HOME))
            primary = replace(OFFICE, address="192.168.10.84", interface="en7")

            await sharing.check_connection()

            assert sharing.address() is None
            assert not helper.listening()

    asyncio.run(exercise())


def test_refresh_clears_the_restart_warning_when_the_allowed_lease_returns(
    units: sessionmaker[Session],
) -> None:
    profiles = LanProfiles(units)
    current = replace(HOME, address="192.168.10.8")

    async def exercise() -> None:
        nonlocal current
        helper = Helper()
        sharing = LanSharing(profiles, helper, lambda _: current, lambda: True)
        async with sharing.serving():
            await settled(sharing)
            edited = await sharing.save(
                ProfileEdit(
                    network_id(HOME.key), "Home", SharingMode.AUTO, 0, connection_stamp(current)
                )
            )
            assert edited.issue is ShareIssue.RESTART_REQUIRED
            current = HOME

            assert (await sharing.view()).issue is None

    asyncio.run(exercise())


@pytest.mark.parametrize("revision", [1, 0], ids=["current Off", "stale Off"])
def test_off_validation_finishes_before_a_pending_start_can_publish(
    units: sessionmaker[Session], revision: int
) -> None:
    profiles = LanProfiles(units)
    home = profiles.save(network_id(HOME.key), "Home", SharingMode.MANUAL, revision=0)
    edit = ProfileEdit(home.id, "Home", SharingMode.OFF, revision, connection_stamp(HOME))

    started, saved, listening = asyncio.run(edit_while_publishing(profiles, edit))
    if revision == home.revision:
        assert isinstance(started, ConflictError)
        assert isinstance(saved, ShareView)
        assert saved.url is None
        assert not listening
    else:
        assert started == "http://192.168.10.41:8000"
        assert isinstance(saved, ConflictError)


def test_a_rejected_off_on_another_network_does_not_publish_the_old_connection(
    units: sessionmaker[Session],
) -> None:
    profiles = LanProfiles(units)
    home = profiles.save(network_id(HOME.key), "Home", SharingMode.MANUAL, revision=0)
    profiles.save(network_id(OFFICE.key), "Office", SharingMode.OFF, revision=0)
    edit = ProfileEdit(home.id, "Home", SharingMode.OFF, home.revision, connection_stamp(HOME))

    started, saved, listening = asyncio.run(edit_while_publishing(profiles, edit, after=OFFICE))

    assert isinstance(started, ConflictError)
    assert isinstance(saved, ConflictError)
    assert not listening


async def edit_while_publishing(
    profiles: LanProfiles, edit: ProfileEdit, *, after: LanConnection = HOME
) -> tuple[object, object, bool]:
    """Apply Sharing Off while Manual sharing is verifying its final connection."""
    helper = Helper()
    helper.release.set()
    final_probe, off_probe = Event(), Event()
    release_final, release_off = Event(), Event()
    current = HOME

    def probe(_: str | None) -> LanConnection:
        if helper.listening():
            if not final_probe.is_set():
                final_probe.set()
                assert release_final.wait(5)
                return HOME
            if not off_probe.is_set():
                off_probe.set()
                assert release_off.wait(5)
        return current

    sharing = LanSharing(profiles, helper, probe, lambda: True)
    async with sharing.serving():
        await settled(sharing)
        starting = asyncio.create_task(sharing.start(connection_stamp(HOME)))
        off = None
        try:
            assert await asyncio.to_thread(final_probe.wait, 3)
            off = asyncio.create_task(sharing.save(edit))
            await asyncio.sleep(0)
            current = after
            release_final.set()
            assert await asyncio.to_thread(off_probe.wait, 3)
            assert sharing.address() is None
        finally:
            release_final.set()
            release_off.set()
            if off is not None:
                await asyncio.gather(off, return_exceptions=True)
            await asyncio.gather(starting, return_exceptions=True)
        assert off is not None
        started, saved = await asyncio.gather(starting, off, return_exceptions=True)
        return started, saved, helper.listening()


def test_stop_during_helper_verification_prevents_launch(
    units: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    profiles = LanProfiles(units)
    profiles.save(network_id(HOME.key), "Home", SharingMode.MANUAL, revision=0)

    async def exercise() -> None:
        helper = Helper()
        helper.release.set()
        verifying, release = asyncio.Event(), asyncio.Event()

        async def verify() -> bool:
            verifying.set()
            await release.wait()
            return True

        monkeypatch.setattr(helper, "prepare", verify)
        sharing = LanSharing(profiles, helper, lambda _: HOME, lambda: True)
        async with sharing.serving():
            started = asyncio.create_task(sharing.start(connection_stamp(HOME)))
            try:
                await asyncio.wait_for(verifying.wait(), 3)
                stopping = asyncio.create_task(sharing.stop())
                await asyncio.sleep(0)
            finally:
                release.set()
            await stopping
            with pytest.raises(ConflictError):
                await started
            assert helper.opens == []

    asyncio.run(exercise())


def test_renaming_an_auto_network_does_not_cancel_its_pending_startup(
    units: sessionmaker[Session],
) -> None:
    profiles = LanProfiles(units)
    home = profiles.save(network_id(HOME.key), "Home", SharingMode.AUTO, revision=0)
    probing, release = Event(), Event()

    def probe(_: str | None) -> LanConnection:
        if not probing.is_set():
            probing.set()
            assert release.wait(5)
        return HOME

    async def exercise() -> None:
        helper = Helper()
        helper.release.set()
        sharing = LanSharing(profiles, helper, probe, lambda: True)
        async with sharing.serving():
            try:
                assert await asyncio.to_thread(probing.wait, 3)
                await sharing.save(
                    ProfileEdit(
                        home.id, "New name", SharingMode.AUTO, home.revision, connection_stamp(HOME)
                    )
                )
            finally:
                release.set()

            view = await settled(sharing)
            assert view.url == "http://192.168.10.41:8000"
            assert view.profiles[0].nickname == "New name"

    asyncio.run(exercise())
