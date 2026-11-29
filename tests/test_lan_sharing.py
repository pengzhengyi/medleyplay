import asyncio
from ipaddress import IPv4Network
from pathlib import Path

import pytest
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.lan_profiles import LanProfiles, SharingMode, network_id
from medleyplay.application.lan_sharing import LanSharing
from medleyplay.application.network import LanConnection
from medleyplay.domain.mode import NetworkKey
from medleyplay.lan_sharing import ShareControl, ShareRequest, share_command

HOME = LanConnection(
    NetworkKey("02:00:00:00:00:01", IPv4Network("192.168.4.0/24")), "en0", "192.168.4.30"
)

# LAN sharing is a macOS pilot.
pytestmark = pytest.mark.posix_only


def test_share_control_does_not_start_before_local_account_setup(
    tmp_path: Path, units: sessionmaker[Session]
) -> None:
    async def exercise() -> str:
        control = ShareControl(tmp_path, tmp_path / "unused", (HOME.address,))
        policy = LanSharing(LanProfiles(units), control, lambda _: HOME, lambda: False)
        async with control.serve(policy):
            reply = await asyncio.to_thread(
                share_command, tmp_path, ShareRequest(action="start", address="192.168.4.30")
            )
            assert not reply.ok
            return reply.message

    assert asyncio.run(exercise()) == "Finish setup on the Mac before enabling LAN sharing."


def test_share_control_starts_off_and_does_not_accept_an_unlisted_network_address(
    tmp_path: Path, units: sessionmaker[Session]
) -> None:
    async def exercise() -> tuple[str, str, str]:
        control = ShareControl(tmp_path, tmp_path / "unused", (HOME.address,))
        policy = LanSharing(LanProfiles(units), control, lambda _: HOME, lambda: True)
        async with control.serve(policy):
            status = await asyncio.to_thread(share_command, tmp_path, ShareRequest(action="status"))
            start = await asyncio.to_thread(
                share_command, tmp_path, ShareRequest(action="start", address="192.168.9.9")
            )
            again = await asyncio.to_thread(share_command, tmp_path, ShareRequest(action="status"))
            assert status.ok
            assert not start.ok
            assert again.ok
            return status.message, start.message, again.message

    assert asyncio.run(exercise()) == (
        "LAN sharing is off.",
        "Medleyplay cannot identify the network for this address.",
        "LAN sharing is off.",
    )


def test_a_failed_helper_start_does_not_publish_a_url(
    tmp_path: Path, units: sessionmaker[Session]
) -> None:
    async def exercise() -> str | None:
        control = ShareControl(tmp_path, tmp_path / "missing", (HOME.address,))
        policy = LanSharing(LanProfiles(units), control, lambda _: HOME, lambda: True)
        with control.bind(0):
            async with control.serve(policy):
                started = await asyncio.to_thread(
                    share_command, tmp_path, ShareRequest(action="start", address="192.168.4.30")
                )
                assert not started.ok
                assert "Could not start" in started.message
                return policy.address()

    assert asyncio.run(exercise()) is None


def test_explicit_cli_start_respects_sharing_off(
    tmp_path: Path, units: sessionmaker[Session]
) -> None:
    profiles = LanProfiles(units)
    profiles.save(network_id(HOME.key), "Home", SharingMode.OFF, revision=0)

    async def exercise() -> None:
        control = ShareControl(tmp_path, tmp_path / "unused", (HOME.address,))
        policy = LanSharing(profiles, control, lambda _: HOME, lambda: True)
        async with control.serve(policy):
            reply = await asyncio.to_thread(
                share_command, tmp_path, ShareRequest(action="start", address=HOME.address)
            )
            assert not reply.ok
            assert "Choose Manual or Auto" in reply.message
            assert policy.address() is None

    asyncio.run(exercise())
