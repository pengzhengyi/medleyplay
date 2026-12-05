import asyncio
from ipaddress import IPv4Network
from pathlib import Path

import pytest
from pydantic import BaseModel
from sqlalchemy.orm import Session, sessionmaker

from medleyplay import lan_sharing
from medleyplay.application.lan_profiles import LanProfiles, SharingMode, network_id
from medleyplay.application.lan_sharing import LanSharing
from medleyplay.application.network import LanConnection
from medleyplay.config import ConfigError
from medleyplay.domain.mode import NetworkKey
from medleyplay.lan_sharing import ShareControl, ShareRequest, share_command

HOME = LanConnection(
    NetworkKey("02:00:00:00:00:01", IPv4Network("192.168.4.0/24")), "en0", "192.168.4.30"
)

# LAN sharing is a macOS pilot.
pytestmark = pytest.mark.posix_only


def test_unreachable_share_controls_explain_how_to_select_and_prepare_the_server(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(lan_sharing, "_control_socket", lambda _: tmp_path / "missing.sock")

    with pytest.raises(ConfigError, match=r"data folder.*restart it with --shareable"):
        share_command(tmp_path, ShareRequest(action="status"))


class _OlderShareRequest(BaseModel):
    action: str
    address: str | None = None
    port: int = 8000


def test_updated_cli_can_stop_sharing_on_an_older_server(
    tmp_path: Path, units: sessionmaker[Session], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(lan_sharing, "ShareRequest", _OlderShareRequest)

    async def exercise() -> str:
        control = ShareControl(tmp_path, None, ())
        policy = LanSharing(LanProfiles(units), control, lambda _: HOME, lambda: True)
        async with control.serve(policy):
            reply = await asyncio.to_thread(share_command, tmp_path, ShareRequest(action="stop"))
            assert reply.ok, reply.message
            return reply.message

    assert asyncio.run(exercise()) == "LAN sharing is off."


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


@pytest.mark.parametrize(("port", "expected"), [(None, 7801), (8000, 8000)])
def test_address_free_cli_start_uses_the_running_port_unless_overridden(
    tmp_path: Path,
    units: sessionmaker[Session],
    monkeypatch: pytest.MonkeyPatch,
    port: int | None,
    expected: int,
) -> None:
    attempts: list[tuple[str, int]] = []

    async def open_listener(_: ShareControl, address: str, port: int) -> bool:
        attempts.append((address, port))
        return True

    monkeypatch.setattr(ShareControl, "open", open_listener)
    control = ShareControl(tmp_path, tmp_path / "unused", (HOME.address,), port=7801)
    policy = LanSharing(
        LanProfiles(units), control, lambda _: HOME, lambda: True, manual_probe=lambda: HOME
    )

    async def exercise() -> str:
        async with control.serve(policy):
            reply = await asyncio.to_thread(
                share_command, tmp_path, ShareRequest(action="start", port=port)
            )
            assert reply.ok, reply.message
            return reply.message

    assert asyncio.run(exercise()) == f"http://{HOME.address}:{expected}"
    assert attempts == [(HOME.address, expected)]


def test_address_free_cli_start_does_not_bypass_sharing_off(
    tmp_path: Path, units: sessionmaker[Session]
) -> None:
    profiles = LanProfiles(units)
    profiles.save(network_id(HOME.key), "Home", SharingMode.OFF, revision=0)
    control = ShareControl(tmp_path, tmp_path / "unused", (HOME.address,))
    policy = LanSharing(profiles, control, lambda _: HOME, lambda: True, manual_probe=lambda: HOME)

    async def exercise() -> None:
        async with control.serve(policy):
            reply = await asyncio.to_thread(share_command, tmp_path, ShareRequest(action="start"))
            assert not reply.ok
            assert "Choose Manual or Auto" in reply.message
            assert policy.address() is None

    asyncio.run(exercise())
