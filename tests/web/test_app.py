"""The app's guards: the Host check against DNS rebinding, the Origin check on writes, the
limit on a request's body, and the headers that keep other sites from framing the app or
sniffing a type into its answers."""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from medleyplay.application.catalog import CatalogService
from medleyplay.web.limits import MAX_REQUEST_BODY
from tests.support.api import ALICE_SETUP, set_up_as_alice
from tests.support.factories import SourceKeyFactory, TrackDetailsFactory


def test_a_request_for_another_host_is_refused(client: TestClient) -> None:
    response = client.get("/api/setup", headers={"host": "attacker.example"})

    assert response.status_code == 400


def test_a_write_from_another_sites_page_is_refused(client: TestClient) -> None:
    response = client.post(
        "/api/setup", json=ALICE_SETUP, headers={"origin": "http://attacker.example"}
    )

    assert response.status_code == 403
    assert not client.get("/api/setup").json()["set_up"]


def test_a_write_from_the_servers_own_page_is_allowed(client: TestClient) -> None:
    response = client.post("/api/setup", json=ALICE_SETUP, headers={"origin": "http://testserver"})

    assert response.status_code == 201


def test_a_read_from_another_origin_is_answered(client: TestClient) -> None:
    response = client.get("/api/setup", headers={"origin": "http://attacker.example"})

    assert response.status_code == 200


def test_the_interactive_api_docs_are_served(client: TestClient) -> None:
    schema = client.get("/openapi.json").json()

    assert schema["info"]["title"] == "medleyplay"
    assert "/api/playlists/{playlist_id}" in schema["paths"]


@pytest.mark.parametrize(
    ("path", "host"),
    [
        ("/api/setup", "testserver"),
        ("/", "testserver"),
        ("/api/setup", "attacker.example"),
    ],
    ids=["an API answer", "the page", "a refused request"],
)
def test_every_answer_forbids_other_sites_to_frame_it_or_sniff_its_type(
    client: TestClient, path: str, host: str
) -> None:
    response = client.get(path, headers={"host": host})

    assert response.headers.get_list("x-frame-options") == ["DENY"]
    assert response.headers.get_list("content-security-policy") == ["frame-ancestors 'none'"]
    assert response.headers.get_list("x-content-type-options") == ["nosniff"]


def _chunks(*chunks: bytes) -> Iterator[bytes]:
    """A body sent in `chunks`, with no length declared up front."""
    yield from chunks


def test_a_body_declared_larger_than_the_limit_is_refused_unread(client: TestClient) -> None:
    response = client.post(
        "/api/setup",
        content=b" " * (MAX_REQUEST_BODY + 1),
        headers={"content-type": "application/json"},
    )

    assert response.status_code == 413
    assert not client.get("/api/setup").json()["set_up"]


def test_a_body_that_grows_past_the_limit_as_it_arrives_is_refused(client: TestClient) -> None:
    response = client.post(
        "/api/setup",
        content=_chunks(b" " * MAX_REQUEST_BODY, b" "),
        headers={"content-type": "application/json"},
    )

    assert response.status_code == 413


def test_an_upload_may_be_larger_than_the_limit(
    client: TestClient, catalog: CatalogService
) -> None:
    set_up_as_alice(client)
    track = catalog.add_track(SourceKeyFactory.bilibili(), TrackDetailsFactory.song())
    cover = b"\x89PNG\r\n\x1a\n" + b"x" * MAX_REQUEST_BODY

    response = client.put(f"/api/tracks/{track}/cover", content=_chunks(cover))

    assert response.status_code == 200
