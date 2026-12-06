"""Serve a disposable synthetic catalog from one frozen production revision."""

import hashlib
import json
import os
import wave
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TypedDict
from uuid import NAMESPACE_URL, uuid5

import uvicorn
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route
from starlette.types import ASGIApp, Message, Receive, Scope, Send
from tests.support.fakes import MemorySecrets

import medleyplay
from medleyplay.application.track_artists import bind_all
from medleyplay.domain.artists import artist_key
from medleyplay.domain.details import Origin
from medleyplay.persistence.schema import (
    ArtistLinkRow,
    ArtistNameRow,
    ArtistRow,
    JobRow,
    LibraryArtistRow,
    LibraryRow,
    SourceRow,
    TrackRow,
    TrackValueRow,
)
from medleyplay.plugin_host.loader import plugin_names
from medleyplay.server import Settings, build_app, open_database


class Asset(TypedDict):
    """The fields needed to copy an original and its thumbnails into the fixture."""

    name: str
    original: str


PORT = int(os.environ["ARTWORK_PORT"])
ASSETS = Path(os.environ["ARTWORK_ASSETS"])
CLIENT = Path(os.environ["ARTWORK_CLIENT"])
REVISION = os.environ["ARTWORK_REVISION"]
SOURCE = Path(os.environ["ARTWORK_SOURCE"]).resolve()
ALBUMS = 240
ARTISTS = 120
SONGS = 8
NOW = datetime(2026, 12, 5, tzinfo=UTC)
assert str(Path(medleyplay.__file__).resolve()).startswith(str(SOURCE / "src"))


class LocalOnly:
    """Keep browser activity on this fixture's origin."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        async def respond(message: Message) -> None:
            if message["type"] == "http.response.start":
                message["headers"] = [
                    *message.get("headers", []),
                    (
                        b"content-security-policy",
                        b"default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; "
                        b"media-src 'self' blob:; script-src 'self' 'unsafe-inline'; "
                        b"style-src 'self' 'unsafe-inline'; font-src 'self' data:; "
                        b"worker-src 'self' blob:; frame-src 'none'; object-src 'none'",
                    ),
                ]
            await send(message)

        await self.app(scope, receive, respond)


def seed(db: Session, music: Path, audio: Path, names: list[str]) -> None:
    """Create deterministic artist bindings, albums, and locally playable silent songs."""
    db.add(LibraryRow(id=1, name="Synthetic", kind="folder", path=str(music), added_at=NOW))
    for index in range(ARTISTS):
        name = f"Artist {index:04d}"
        provider = str(uuid5(NAMESPACE_URL, f"artwork-provider:{index}"))
        local = uuid5(NAMESPACE_URL, f"artwork-library:{index}").hex
        db.add(
            ArtistRow(
                id=provider,
                name=name,
                sort_name=name,
                disambiguation="Synthetic fixture",
                country="",
                found_at=NOW,
                names_at=NOW,
                photo=names[ALBUMS + index] if index < ARTISTS - 1 else None,
            )
        )
        db.flush()
        db.add(LibraryArtistRow(id=local, name=name, musicbrainz_id=provider))
        db.flush()
        db.add_all(
            [
                ArtistLinkRow(key=artist_key(name), name=name, artist_id=provider, linked_at=NOW),
                ArtistNameRow(key=artist_key(name), artist_id=local, position=0),
            ]
        )
    db.flush()
    tracks = []
    for album in range(ALBUMS):
        artist = 0 if album < 48 else 1 + (album - 48) % (ARTISTS - 1)
        if album >= ALBUMS - 3:
            artist = ARTISTS - 1
        for song in range(SONGS):
            identifier = album * SONGS + song + 1
            values = {
                "title": f"Song {identifier:04d}",
                "artist": f"Artist {artist:04d}",
                "album": f"Album {album:04d}",
                "cover": names[album],
            }
            track = TrackRow(id=identifier, **values, duration_ms=60000, year=2024, added_at=NOW)
            tracks.append(track)
            db.add(track)
            db.flush()
            db.add_all(
                [
                    TrackValueRow(
                        track_id=identifier,
                        field=field,
                        origin=Origin.FILES,
                        value=value,
                        recorded_at=NOW,
                    )
                    for field, value in values.items()
                ]
            )
            os.link(audio, music / f"{identifier}.wav")
            db.add(
                SourceRow(
                    id=identifier,
                    track_id=identifier,
                    kind="library",
                    locator=f"1/{identifier}.wav",
                )
            )
    db.flush()
    bind_all(db, tracks)


def run() -> None:
    """Run one isolated production server with ready and compact-backfill fixtures."""
    records: list[Asset] = json.loads((ASSETS / "manifest.json").read_text())[
        : ALBUMS + ARTISTS - 1
    ]
    names = [record["name"] for record in records]
    assert len(names) == 359
    with TemporaryDirectory(prefix="artwork-retention-", dir=ASSETS.parent) as temporary:
        root = Path(temporary)
        music, covers, thumbnails, held = (
            root / "music",
            root / "covers",
            root / "thumbnails" / "2",
            root / "held",
        )
        for folder in (music, covers, thumbnails, held):
            folder.mkdir(parents=True)
        for record in records:
            name = record["name"]
            original = ASSETS / "originals" / record["original"]
            assert hashlib.sha256(original.read_bytes()).hexdigest() == name
            os.link(original, covers / name)
            for size in ("small", "compact", "medium"):
                os.link(ASSETS / "thumbnails" / f"{name}-{size}", thumbnails / f"{name}-{size}")
            (thumbnails / f"{name}.made").touch()
            (thumbnails / f"{name}.compact-made").touch()
        (root / "medleyplay.toml").write_text(
            f'[[mode.checks]]\nurl = "http://127.0.0.1:{PORT}/api/setup"\nstatus = 200\n'
            + "".join(
                f'\n[plugins."{name}"]\nenabled = {"true" if name == "fsspec-library" else "false"}\n'
                for name in plugin_names()
            )
        )
        audio = root / "silence.wav"
        with wave.open(str(audio), "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(1)
            wav.setframerate(8000)
            wav.writeframes(b"\x80" * 8000 * 60)
        engine = open_database(root)
        with Session(engine) as db, db.begin():
            seed(db, music, audio, names)
        engine.dispose()
        app = build_app(Settings(root, ("127.0.0.1",)), secrets=MemorySecrets(), client_dir=CLIENT)
        app.add_middleware(LocalOnly)
        mode = {"value": "ready"}

        async def identity(_request: Request) -> JSONResponse:
            with Session(engine) as db:
                jobs = db.scalar(select(func.count()).select_from(JobRow))
            return JSONResponse(
                {
                    "fixture": "adaptive-artwork",
                    "pid": os.getpid(),
                    "revision": REVISION,
                    "albums": ALBUMS,
                    "artists": ARTISTS,
                    "tracks": ALBUMS * SONGS,
                    "names": names,
                    "jobs": jobs,
                    "mode": mode["value"],
                }
            )

        async def switch(request: Request) -> JSONResponse:
            requested = request.path_params["mode"]
            if requested not in {"ready", "backfill"}:
                return JSONResponse({"error": "Invalid fixture mode"}, status_code=400)
            if requested != mode["value"]:
                source, destination = (
                    (thumbnails, held) if requested == "backfill" else (held, thumbnails)
                )
                for name in names:
                    for suffix in ("-compact", ".compact-made"):
                        (source / f"{name}{suffix}").rename(destination / f"{name}{suffix}")
                mode["value"] = requested
            return await identity(request)

        app.router.routes.insert(0, Route("/_artwork_fixture", identity))
        app.router.routes.insert(0, Route("/_artwork_fixture/{mode}", switch, methods=["POST"]))
        uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")


if __name__ == "__main__":
    run()
