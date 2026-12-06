"""Generate deterministic synthetic artwork with the production thumbnailer."""

import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path
from time import perf_counter
from typing import TypedDict

from medleyplay.plugin_api import ImageKind, MakeThumbnails, ThumbnailSize
from medleyplay.plugins.ffmpeg_thumbnails import FfmpegThumbnails

ROOT = Path(os.environ["ARTWORK_ASSETS"])
COUNT = int(os.environ.get("ARTWORK_ASSET_COUNT", "360"))
SIZES = (
    ThumbnailSize(label="small", pixels=128),
    ThumbnailSize(label="compact", pixels=256),
    ThumbnailSize(label="medium", pixels=512),
)


class Asset(TypedDict):
    """A synthetic original and its generated representations."""

    index: int
    name: str
    original: str
    width: int
    height: int
    alpha: bool
    bytes: int
    thumbnails: dict[str, int]
    generation_ms: float


def generate() -> None:
    """Create originals and all three sizes, keeping hashes and generation costs."""
    originals, made = ROOT / "originals", ROOT / "thumbnails"
    originals.mkdir(parents=True, exist_ok=True)
    made.mkdir(exist_ok=True)
    ffmpeg = shutil.which("ffmpeg")
    assert ffmpeg is not None
    records: list[Asset] = []
    for index in range(COUNT):
        width, height = ((1600, 1200), (1200, 1600), (1600, 1600))[index % 3]
        alpha = index % 12 == 0
        extension = "png" if alpha else "jpg"
        source = originals / f"{index:04d}.{extension}"
        filters = f"hue=h={index * 37}"
        if alpha:
            filters += ",format=rgba,colorchannelmixer=aa=0.55"
        subprocess.run(
            [
                ffmpeg,
                "-nostdin",
                "-v",
                "error",
                "-threads",
                "1",
                "-filter_threads",
                "1",
                "-f",
                "lavfi",
                "-i",
                f"testsrc2=size={width}x{height}:rate=1",
                "-vf",
                filters,
                "-frames:v",
                "1",
                "-threads",
                "1",
                "-q:v",
                "4",
                "-y",
                str(source),
            ],
            check=True,
        )
        name = hashlib.sha256(source.read_bytes()).hexdigest()
        request = MakeThumbnails(
            source_path=str(source),
            kind=ImageKind.PNG if alpha else ImageKind.JPEG,
            name=name,
            folder=str(made),
            sizes=SIZES,
            quality=4,
        )
        started = perf_counter()
        result = FfmpegThumbnails().make_thumbnails(request)
        duration = (perf_counter() - started) * 1000
        assert result.made == tuple(size.label for size in SIZES), result
        sizes = {size.label: (made / f"{name}-{size.label}").stat().st_size for size in SIZES}
        assert max(sizes.values()) <= 1024 * 1024
        records.append(
            {
                "index": index,
                "name": name,
                "original": source.name,
                "width": width,
                "height": height,
                "alpha": alpha,
                "bytes": source.stat().st_size,
                "thumbnails": sizes,
                "generation_ms": duration,
            }
        )
    assert len({record["name"] for record in records}) == COUNT
    (ROOT / "manifest.json").write_text(json.dumps(records, indent=2) + "\n")
    print(
        json.dumps(
            {
                "images": len(records),
                "original_bytes": sum(int(record["bytes"]) for record in records),
                "generation_ms": sum(float(record["generation_ms"]) for record in records),
            }
        ),
        flush=True,
    )


if __name__ == "__main__":
    generate()
