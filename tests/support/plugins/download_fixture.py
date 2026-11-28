"""A second Bilibili adapter, with a controlled transfer shared by both adapters."""

import shutil
from pathlib import Path

from medleyplay.plugin_api import (
    SOURCE_DOWNLOADER,
    DownloadBackend,
    Downloaded,
    DownloadPart,
    NetworkError,
    Plugin,
    ProviderStopError,
    Registry,
)


def transfer(folder: Path, backend: str) -> Path:
    """Record a request and return the shared AAC fixture or a controlled failure."""
    data = folder.parents[2]
    with (data / "backend-requests").open("a", encoding="utf-8") as calls:
        calls.write(f"{backend}\n")
    if (data / "backend-refuse").exists():
        message = "Synthetic media refusal."
        raise ProviderStopError(message, reason="response_unknown", status=567, media=True)
    if not (data / "tone.m4a").exists():
        message = "Synthetic download unavailable."
        raise NetworkError(message, http_status=503)
    return Path(shutil.copyfile(data / "tone.m4a", folder / "audio.m4a"))


class FixtureDownloader:
    """Download the shared fixture without using the Bilibili adapter."""

    def download(self, request: DownloadPart) -> Downloaded:
        """Return the fixture as a downloaded part."""
        file = transfer(Path(request.folder), "fixture")
        return Downloaded(file=file.name, quality="30280", backend="fixture")


def register(registry: Registry) -> None:
    """Register the two fixture keys, each under a distinct site."""
    registry.add(SOURCE_DOWNLOADER, "bilibili.fixture", FixtureDownloader())
    registry.add(SOURCE_DOWNLOADER, "other.fixture", FixtureDownloader())


plugin = Plugin(
    api_version=1,
    register=register,
    downloaders=(
        DownloadBackend(key="bilibili.fixture", site="bilibili", revision="test-v1"),
        DownloadBackend(key="other.fixture", site="other", revision="test-v1"),
    ),
)
