"""A plugin that answers for `bilibili` Sources with scripted videos, so no test meets the site.

The video id says how the plugin behaves:

| Video | Reads as | Downloads as |
| --- | --- | --- |
| `BV1Xx41117Tz` | *Night Drive* by *Blue Room*, one part | `audio.m4a` |
| `BV17x411w7KC` | *Mixtape*, three parts | `audio.m4a` |
| `BVgone` | gone | gone |
| `BVmembers` | needs a login | an `AuthError` without a login |
| `BVSignedIn` | one part | `audio.m4a` with a login, an `AuthError` without |
| `BVremoved` | one part | gone: removed after it was added |
| `BVrefused…` | one part | an `AuthError`: the site refuses the login |
| `BVProviderRefused` | one part | a download refusal that does not reject the login |
| `BVdown` | a `NetworkError` | a `NetworkError` |
| `BVflaky` | a `NetworkError` the first time it is read, then one part | `audio.m4a` |
| `BVdenied` | an `AuthError`: the site refuses the read | `audio.m4a` |
| `BVbroken` | a fault | a fault |
| `BVleaky` | one part | a fault whose message holds the login |
| `BVescape`, `BVtext` | one part | a file outside the folder, or of another type |
| `BVempty`, `BVlink` | one part | an empty file, or a link |
| `BVProxyEcho` | one part, titled with the proxy it was read through | a file saying the proxy |
| `BVProxyLeak` | a fault whose message holds the proxy | a fault whose message holds it |
| `BVProxyProgress` | one part | progress that holds the proxy, then `audio.m4a` |

A downloaded file holds what the download was asked, so a test can read back the
quality and the login it got: `BV1Xx41117Tz/p1 quality=30280 login=<text> mode=0o600`.

`https://b23.tv/night` leads to `BV1Xx41117Tz`, `https://b23.tv/away` off the site,
and `https://b23.tv/liar` names a video on a link off the site. `https://b23.tv/proxy`
names `BVproxied` when the call carried a proxy and `BVdirect` when it did not, and
both read as `BVProxyEcho` does.
"""

# cspell:ignore alac

import re
import shutil
import time
from collections.abc import Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Final

from medleyplay.plugin_api import (
    CREDENTIAL_SPEC,
    SOURCE_DOWNLOADER,
    SOURCE_RESOLVER,
    AudioQuality,
    AuthError,
    Canonical,
    Canonicalize,
    CheckedLogin,
    CheckLogin,
    Downloaded,
    DownloadPart,
    DownloadRefusedError,
    NetworkError,
    PartDetails,
    Plugin,
    ProviderStopError,
    ReadVideo,
    Registry,
    VideoDetails,
    VideoStatus,
    report_progress,
)
from medleyplay.plugins.bilibili.providers import BilibiliDownloader
from tests.support.audio import m4a_tone
from tests.support.plugins.download_fixture import transfer

NIGHT_DRIVE: Final = "BV1Xx41117Tz"
MIXTAPE: Final = "BV17x411w7KC"
JOIN_RETRY: Final = "BV1ab411c7DE"
LONG_VIDEO: Final = "BV1cd411e7FG"
LONG_PARTS: Final = 72
QUALITIES: Final = (
    AudioQuality(id="30280", label="192 kbps", kbps=192),
    AudioQuality(id="30232", label="132 kbps", kbps=132),
    AudioQuality(id="30216", label="64 kbps", kbps=64),
)
_TITLES: Final = {
    NIGHT_DRIVE: ("Night Drive", 1),
    MIXTAPE: ("Mixtape", 3),
    JOIN_RETRY: ("Mixtape", 3),
    LONG_VIDEO: ("Long Mixtape", LONG_PARTS),
    "BVMediaStop": ("Mixtape", 3),
}
_VIDEO: Final = re.compile(r"/video/(?P<video>BV\w+)/?")
_PART: Final = re.compile(r"[?&]p=(?P<part>\d+)")
_SHORT: Final = {
    "night": f"https://www.bilibili.com/video/{NIGHT_DRIVE}",
    "away": "https://evil.example/video/BV1Xx41117Tz",
}


class Resolver:
    """Names scripted videos, and reads them as the table says."""

    def __init__(self) -> None:
        self._flaky_reads = 0

    def canonicalize(self, request: Canonicalize) -> Canonical:
        link = request.link
        if "b23.tv/liar" in link:
            return Canonical(video=NIGHT_DRIVE, link="https://evil.example/")
        if "b23.tv/proxy" in link:
            named = "BVproxied" if request.proxy else "BVdirect"
            return Canonical(video=named, link=f"https://www.bilibili.com/video/{named}")
        for code, target in _SHORT.items():
            if f"b23.tv/{code}" in link:
                link = target
        video, part = _VIDEO.search(link), _PART.search(link)
        if video is None or "evil.example" in link:
            return Canonical(video=None, link=link)
        return Canonical(video=video["video"], part=int(part["part"]) if part else None, link=link)

    def read(self, request: ReadVideo) -> VideoDetails:
        video = request.video
        _fail_as(video)
        if video == "BVgone":
            return VideoDetails(status=VideoStatus.GONE, message="The video was removed.")
        if video == "BVmembers":
            return VideoDetails(status=VideoStatus.NEEDS_LOGIN, message="Members only.")
        if video == "BVdenied":
            message = "Bilibili refused the read."
            raise AuthError(message)
        if video == "BVflaky":
            self._flaky_reads += 1
            if self._flaky_reads == 1:
                message = "Bilibili couldn't be reached."
                raise NetworkError(message)
        if video == "BVProxyLeak":
            message = f"Failed through {request.proxy}"
            raise ValueError(message)
        title, parts = _TITLES.get(video, (video, 1))
        if video in {"BVProxyEcho", "BVproxied", "BVdirect"}:
            title = f"proxy={request.proxy or 'none'}"
        return VideoDetails(
            title=f"【MV】{title}",
            uploader="Blue Room",
            parts=tuple(
                PartDetails(
                    part=n,
                    title=title if parts == 1 else f"{title} {n}",
                    duration_ms=1000 if video != LONG_VIDEO or n == 1 else None,
                )
                for n in range(1, parts + 1)
            ),
            qualities=QUALITIES,
        )


class Downloader:
    """Writes a file saying what it was asked, or misbehaves as the video id says."""

    def download(self, request: DownloadPart) -> Downloaded:
        video, folder = request.video, Path(request.folder)
        if video == "BVProviderRefused":
            message = "Bilibili returned HTTP 567. The download stopped."
            raise DownloadRefusedError(message)
        _fail_as(video)
        _stop_download(video, folder, request.part)
        if video in {"BVgone", "BVremoved"}:
            return Downloaded(file=None, gone=True, message="The video was removed: private-sample")
        if video == "BVleaky" and request.login is not None:
            message = f"Failed with {Path(request.login).read_text(encoding='utf-8')}"
            raise ValueError(message)
        if video.startswith("BVrefused") or (
            video in {"BVmembers", "BVSignedIn"} and request.login is None
        ):
            message = "Bilibili refused the login."
            raise AuthError(message)
        if video == "BVProxyLeak":
            message = f"Failed through {request.proxy}"
            raise ValueError(message)
        report_progress(
            0.5, f"Through {request.proxy}" if video == "BVProxyProgress" else "Downloading"
        )
        if video == "BVProxyProgress":
            time.sleep(2)
        quality = "30280" if request.quality == "best" else request.quality
        if request.bounded_http:
            return _joined_part(request, folder, quality)
        name = _misbehave(video, folder)
        if name is None:
            name = "audio.m4a"
            said = (
                f"proxy={request.proxy or 'none'}"
                if video == "BVProxyEcho"
                else _said(request, quality)
            )
            (folder / name).write_text(said, encoding="utf-8")
        return Downloaded(file=name, quality=quality, backend="tube")


def _stop_download(video: str, folder: Path, part: int) -> None:
    if video == "BVMediaStop" and part == 1:
        message = "Media endpoint returned HTTP 567. No retry scheduled."
        raise ProviderStopError(message, reason="response_unknown", status=567, media=True)
    if video == "BVMaintenance" and not (folder.parents[2] / "provider-ready").exists():
        message = "Bilibili answered 503; trying again later."
        raise NetworkError(message, http_status=503)
    if video == "BVLongFault":
        message = "provider-payload:" + "x" * 9_000
        raise ValueError(message)


def _joined_part(request: DownloadPart, folder: Path, quality: str) -> Downloaded:
    """Give each part a different tone; for the retry video, part 3 waits for a test marker."""
    if request.video == JOIN_RETRY and request.part == 3:
        controls = folder.parents[3]
        if (controls / "hold-part").exists():
            report_progress(0.5, "Part 3 is waiting")
        while (controls / "hold-part").exists():
            time.sleep(0.05)
        if not (controls / "part-restored").exists():
            return Downloaded(file=None, gone=True, message="The part was removed.")
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        message = "Synthetic audio needs FFmpeg."
        raise RuntimeError(message)
    odd = request.part % 2 == 1
    m4a_tone(
        ffmpeg,
        folder / "audio.m4a",
        frequency=request.part * 220,
        sample_rate=44100 if odd else 32000,
        channels=1 if odd else 2,
        codec="aac" if odd else "alac",
    )
    return Downloaded(file="audio.m4a", quality=quality, backend="tube")


class Login:
    """Keeps the `SESSDATA` lines of a cookies file, which expires when the first one does."""

    def check(self, request: CheckLogin) -> CheckedLogin:
        kept = [line for line in request.text.splitlines() if "\tSESSDATA\t" in line]
        if not kept:
            return CheckedLogin(valid=False, message="The file holds no session.")
        expiry = int(kept[0].split("\t")[4])
        expires_at = datetime.fromtimestamp(expiry, UTC) if expiry else None
        return CheckedLogin(valid=True, login="\n".join(kept) + "\n", expires_at=expires_at)


def _fail_as(video: str) -> None:
    if video == "BVdown":
        message = "Bilibili couldn't be reached."
        raise NetworkError(message)
    if video == "BVbroken":
        message = "The page changed."
        raise ValueError(message)


def _misbehave(video: str, folder: Path) -> str | None:
    match video:
        case "BVescape":
            return "../escape.m4a"
        case "BVtext":
            (folder / "notes.txt").write_text("not audio", encoding="utf-8")
            return "notes.txt"
        case "BVempty":
            (folder / "audio.m4a").touch()
            return "audio.m4a"
        case "BVlink":
            (folder / "audio.m4a").symlink_to("/etc/hosts")
            return "audio.m4a"
        case _:
            return None


def _said(request: DownloadPart, quality: str) -> str:
    login, mode = "none", "none"
    if request.login is not None:
        path = Path(request.login)
        login = path.read_text(encoding="utf-8").strip()
        mode = oct(path.stat().st_mode & 0o777)
    return f"{request.video}/p{request.part} quality={quality} login={login} mode={mode}"


def _transfer_for_bilibili(_url: str, *, folder: str, **_kwargs: object) -> Mapping[str, object]:
    path = transfer(Path(folder), "bilibili")
    return {"requested_downloads": [{"filepath": str(path)}], "format_id": "30280"}


class ContractDownloader(Downloader):
    """Run the real Bilibili adapter for the shared backend contract fixture."""

    def download(self, request: DownloadPart) -> Downloaded:
        """Send the contract selection through the real adapter's transfer interface."""
        if request.video == "BVContract":
            return BilibiliDownloader(download_with=_transfer_for_bilibili).download(request)
        return super().download(request)


def register(registry: Registry) -> None:
    """Add the resolver, the downloader, and the login check for `bilibili`."""
    registry.add(SOURCE_RESOLVER, "bilibili", Resolver())
    registry.add(SOURCE_DOWNLOADER, "bilibili", ContractDownloader())
    registry.add(CREDENTIAL_SPEC, "bilibili", Login())


plugin = Plugin(api_version=1, register=register)
