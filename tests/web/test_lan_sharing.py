from collections.abc import Iterator
from ipaddress import IPv4Network
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session, sessionmaker
from starlette.types import Receive, Scope, Send

from medleyplay.application.lan_profiles import LanProfiles, network_id
from medleyplay.application.lan_sharing import LanSharing
from medleyplay.application.network import LanConnection
from medleyplay.domain.mode import NetworkKey
from medleyplay.lan_sharing import ShareControl
from medleyplay.web.app import create_app
from medleyplay.web.deps import DEVICE_COOKIE, Services
from medleyplay.web.share_ingress import ShareIngress
from tests.support.api import HOST_PEER, add_bob, set_up_as_alice, sign_in

NETWORK = LanConnection(
    NetworkKey("02:00:00:00:00:04", IPv4Network("192.168.10.0/24")), "en0", "192.168.10.10"
)
PROFILE = f"/api/lan-sharing/profiles/{network_id(NETWORK.key)}"


@pytest.fixture
def host(services: Services, units: sessionmaker[Session], tmp_path: Path) -> Iterator[TestClient]:
    helper = ShareControl(tmp_path, None, ("127.0.0.1", NETWORK.address))
    app = create_app(services, allowed_hosts=["127.0.0.1"])
    app.state.lan_sharing = LanSharing(LanProfiles(units), helper, lambda _: NETWORK, lambda: True)
    with TestClient(app, base_url="http://127.0.0.1", client=HOST_PEER) as browser:
        set_up_as_alice(browser)
        yield browser


def test_host_admin_can_remember_and_rename_a_network_even_if_helper_is_unavailable(
    host: TestClient,
) -> None:
    observed = host.get("/api/lan-sharing").json()["current"]["stamp"]
    body = {"nickname": "Home", "mode": "auto", "revision": 0, "observed": observed}

    saved = host.put(PROFILE, json=body)
    renamed = host.put(PROFILE, json={**body, "nickname": "Home Wi-Fi", "revision": 1})

    assert saved.status_code == renamed.status_code == 200
    assert renamed.json()["profiles"] == [
        {"id": network_id(NETWORK.key), "nickname": "Home Wi-Fi", "mode": "auto", "revision": 2}
    ]
    assert renamed.json()["url"] is None
    assert renamed.json()["issue"] == "helper_unavailable"
    assert host.get("/api/lan-sharing/status").json() == {"url": None, "starting": False}
    assert NETWORK.key.router not in renamed.text


def test_a_host_member_cannot_manage_sharing(host: TestClient) -> None:
    add_bob(host)
    sign_in(host, "bob")

    assert host.get("/api/lan-sharing").status_code == 403
    assert host.post("/api/lan-sharing/stop").status_code == 403


def test_an_individually_approved_admin_through_share_cannot_manage_the_listener(
    host: TestClient,
) -> None:
    socket_path = "/test-share.sock"
    ingress = ShareIngress(host.app, socket_path)

    async def shared(scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            scope = {
                **scope,
                "server": (socket_path, None),
                "headers": [*scope["headers"], (b"x-medleyplay-share-peer", b"192.168.10.43")],
            }
        await ingress(scope, receive, send)

    with TestClient(shared, base_url="http://127.0.0.1", client=HOST_PEER) as browser:
        assert browser.get("/api/device").json()["presence"] == "waiting"
        waiting = host.get("/api/devices").json()["waiting"][0]["id"]
        assert host.post(f"/api/devices/{waiting}/allow").status_code == 200
        sign_in(browser, "alice")

        assert browser.get("/api/me").json()["role"] == "admin"
        assert browser.get("/api/lan-sharing").status_code == 403
        assert browser.get("/api/lan-sharing/status").status_code == 403
        assert browser.post("/api/lan-sharing/stop").status_code == 403


@pytest.mark.parametrize(
    ("peer", "headers"),
    [(("192.168.10.43", 50001), {}), (HOST_PEER, {"X-Forwarded-For": "192.168.10.43"})],
    ids=["LAN admin without a device ID", "forwarded loopback admin"],
)
def test_an_admin_not_on_direct_loopback_cannot_manage_sharing(
    host: TestClient, peer: tuple[str, int], headers: dict[str, str]
) -> None:
    revision = host.get("/api/devices").json()["revision"]
    assert (
        host.put(
            "/api/devices/setting", json={"admission": "everyone", "revision": revision}
        ).status_code
        == 200
    )
    with TestClient(host.app, base_url="http://127.0.0.1", client=peer, headers=headers) as browser:
        sign_in(browser, "alice")
        assert DEVICE_COOKIE not in browser.cookies

        assert browser.get("/api/lan-sharing").status_code == 403
        assert (
            browser.put(
                PROFILE, json={"nickname": "Home", "mode": "auto", "revision": 0, "observed": None}
            ).status_code
            == 403
        )
        assert browser.post("/api/lan-sharing/stop").status_code == 403
