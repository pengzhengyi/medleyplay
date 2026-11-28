"""Start a medleyplay server for the end-to-end tests, over a fresh data folder and music.

The music is silent WAV files named for their Tracks: `Alpha`, `Bravo`, and
`Charlie` in a folder, and `Delta` compressed in a zip archive, so it must be
prepared before it plays. Run from `web/` with `uv run --project .. python e2e/serve.py`.

The Mode's connectivity check asks a small server on this machine, so a run reaches
no site.
"""

import http.server
import os
import shutil
import sys
import threading
import wave
import zipfile
from pathlib import Path

import uvicorn

from medleyplay.plugin_host.loader import plugin_names
from medleyplay.server import PluginSource, Settings, build_app
from medleyplay.web.pages import CLIENT_DIR

PORT = 4174
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent / ".cache" / "e2e"
RATE = 8000

sys.path.insert(0, str(HERE.parents[1]))
from tests.support.fakes import MemorySecrets  # noqa: E402 -- the fixture is in the repository


def silence(path: Path, seconds: int) -> None:
    """Write `seconds` of 8 kHz, 8-bit, mono silence to `path`."""
    with wave.open(str(path), "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(1)
        audio.setframerate(RATE)
        audio.writeframes(b"\x80" * RATE * seconds)


class _NoContent(http.server.BaseHTTPRequestHandler):
    """Answers every request with 204, as a connectivity check expects."""

    def do_GET(self) -> None:
        self.send_response(204)
        self.end_headers()

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002 -- the signature it overrides
        """Keep the server's output for the tests."""


def local_check() -> str:
    """Start a server on this machine for the Mode's check, and return its URL."""
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _NoContent)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_port}/generate_204"


def serve(
    data_dir: Path,
    port: int,
    source: PluginSource = PluginSource(),  # noqa: B008 -- a frozen value
    *,
    local_library_only: bool = False,
    client_dir: Path = CLIENT_DIR,
) -> None:
    """Run a server on `port` over `data_dir`, with the plugins in `source`."""
    data_dir.mkdir(parents=True, exist_ok=True)
    config = f'[[mode.checks]]\nurl = "{local_check()}"\nstatus = 204\n'
    if local_library_only:
        config += "".join(
            f"\n[plugins.{name}]\nenabled = false\n"
            for name in plugin_names(source.package)
            if name not in {"fsspec-library", "tinytag-tags"}
        )
    (data_dir / "medleyplay.toml").write_text(config, encoding="utf-8")
    settings = Settings(data_dir=data_dir, allowed_hosts=("127.0.0.1", "localhost"))
    app = build_app(settings, source, secrets=MemorySecrets(), client_dir=client_dir)
    uvicorn.run(app, host="127.0.0.1", port=port)


def main() -> None:
    """Make the music and the data folder, then become the server."""
    accessibility = os.environ.get("MEDLEYPLAY_E2E_ACCESSIBILITY") == "1"
    root = ROOT.with_name("accessibility-e2e") if accessibility else ROOT
    port = 4181 if accessibility else PORT
    client_dir = ROOT.with_name("accessibility-client") if accessibility else CLIENT_DIR
    if root.exists():
        shutil.rmtree(root)
    music = root / "Music"
    music.mkdir(parents=True)
    silence(music / "Alpha.wav", 60)
    silence(music / "Bravo.wav", 60)
    silence(music / "Charlie.wav", 2)
    silence(root / "Delta.wav", int(os.environ.get("MEDLEYPLAY_E2E_ZIP_SECONDS", "60")))
    with zipfile.ZipFile(root / "Old Mixes.zip", "w", zipfile.ZIP_DEFLATED) as archive:
        archive.write(root / "Delta.wav", "Delta.wav")
    (root / "Delta.wav").unlink()
    serve(
        root / "data",
        port,
        local_library_only=os.environ.get("MEDLEYPLAY_E2E_LOCAL_ONLY") == "1",
        client_dir=client_dir,
    )


if __name__ == "__main__":
    main()
