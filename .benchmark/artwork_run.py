"""Run a bounded paired comparison using separate frozen server and client trees."""

import contextlib
import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import NotRequired, TypedDict

from artwork_analyze import Evidence, analyze
from artwork_assets import Asset

from medleyplay.plugin_api import ImageKind, MakeThumbnails, ThumbnailSize
from medleyplay.plugins.ffmpeg_thumbnails import FfmpegThumbnails

HERE = Path(__file__).resolve().parent
OUTPUT = Path(os.environ["ARTWORK_OUTPUT"])
ASSETS = Path(os.environ["ARTWORK_ASSETS"])
CONFIG = Path(os.environ["ARTWORK_CONFIG"])


class FrozenTree(TypedDict):
    """One production revision and its isolated server endpoint."""

    source: str
    revision: str
    port: int
    url: str
    client: str
    pid: NotRequired[int]


def cpu() -> tuple[int, int]:
    """Read Linux total and steal ticks; local smoke runs do not claim a steal measurement."""
    path = Path("/proc/stat")
    if not path.exists():
        return 0, 0
    parts = [int(value) for value in path.read_text().splitlines()[0].split()[1:]]
    return sum(parts), parts[7]


def generation() -> Evidence:
    """Compare requested output sets using the unchanged production thumbnailer."""
    before = cpu()
    loads: list[float] = []
    records: list[Asset] = json.loads((ASSETS / "manifest.json").read_text())
    costs = {name: [] for name in ("baseline_ms", "candidate_ms", "backfill_ms")}
    sizes = {
        "baseline_ms": (
            ThumbnailSize(label="small", pixels=128),
            ThumbnailSize(label="medium", pixels=512),
        ),
        "candidate_ms": (
            ThumbnailSize(label="small", pixels=128),
            ThumbnailSize(label="compact", pixels=256),
            ThumbnailSize(label="medium", pixels=512),
        ),
        "backfill_ms": (ThumbnailSize(label="compact", pixels=256),),
    }
    identical = True
    with TemporaryDirectory(prefix="artwork-generation-", dir=ASSETS.parent) as temporary:
        root = Path(temporary)
        for iteration in range(7):
            order = (
                ["baseline_ms", "candidate_ms"]
                if iteration % 2 == 0
                else ["candidate_ms", "baseline_ms"]
            )
            for variant in [*order, "backfill_ms"]:
                loads.append(os.getloadavg()[0])
                folder = root / f"{iteration}-{variant}"
                folder.mkdir()
                started = time.perf_counter()
                for record in records[:12]:
                    response = FfmpegThumbnails().make_thumbnails(
                        MakeThumbnails(
                            source_path=str(ASSETS / "originals" / record["original"]),
                            kind=ImageKind.PNG if record["alpha"] else ImageKind.JPEG,
                            name=record["name"],
                            folder=str(folder),
                            sizes=sizes[variant],
                            quality=4,
                        )
                    )
                    assert response.made == tuple(size.label for size in sizes[variant])
                costs[variant].append((time.perf_counter() - started) * 1000)
                loads.append(os.getloadavg()[0])
            for record in records[:12]:
                for label in ("small", "medium"):
                    filename = f"{record['name']}-{label}"
                    identical &= (root / f"{iteration}-baseline_ms" / filename).read_bytes() == (
                        root / f"{iteration}-candidate_ms" / filename
                    ).read_bytes()
    after = cpu()
    return {
        **costs,
        "images_per_sample": 12,
        "identical": identical,
        "legacy_bytes": sum(v["thumbnails"]["small"] + v["thumbnails"]["medium"] for v in records),
        "compact_bytes": sum(v["thumbnails"]["compact"] for v in records),
        "loads": loads,
        "cpu_steal_percent": (
            100 * (after[1] - before[1]) / (after[0] - before[0]) if after[0] > before[0] else None
        ),
    }


def ready(url: str, process: subprocess.Popen[bytes]) -> None:
    """Wait only for the explicitly started fixture, failing if it exits."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(180):
        if process.poll() is not None:
            raise RuntimeError(f"Fixture exited with {process.returncode}")
        try:
            with opener.open(url + "/_artwork_fixture", timeout=1) as response:
                if response.status == 200:
                    identity = json.load(response)
                    if identity.get("pid") != process.pid:
                        raise RuntimeError("The port belongs to another fixture process")
                    return
        except OSError:
            pass
        time.sleep(1)
    raise TimeoutError("Fixture did not become ready")


def run() -> None:
    """Collect raw evidence, preserve it on failure, and apply the frozen acceptance gates."""
    OUTPUT.mkdir(parents=True, exist_ok=True)
    config: dict[str, FrozenTree] = json.loads(CONFIG.read_text())
    processes: list[subprocess.Popen[bytes]] = []
    with contextlib.ExitStack() as stack:
        try:
            for variant in ("baseline", "candidate"):
                with socket.socket() as available:
                    available.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                    available.bind(("127.0.0.1", config[variant]["port"]))
                source = Path(config[variant]["source"])
                environment = {
                    **os.environ,
                    "PYTHONPATH": os.pathsep.join([str(source / "src"), str(source)]),
                    "ARTWORK_SOURCE": str(source),
                    "ARTWORK_REVISION": config[variant]["revision"],
                    "ARTWORK_PORT": str(config[variant]["port"]),
                    "ARTWORK_CLIENT": config[variant]["client"],
                }
                log = stack.enter_context((OUTPUT / f"server-{variant}.log").open("w"))
                process = subprocess.Popen(
                    [sys.executable, str(HERE / "artwork_fixture.py")],
                    cwd=source,
                    env=environment,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                )
                processes.append(process)
                config[variant]["pid"] = process.pid
            for variant, process in zip(("baseline", "candidate"), processes, strict=True):
                ready(config[variant]["url"], process)
            CONFIG.write_text(json.dumps(config, indent=2))
            if os.environ.get("ARTWORK_SMOKE") != "1":
                limit = (os.cpu_count() or 1) * 0.65
                for _ in range(120):
                    if os.getloadavg()[0] <= limit:
                        break
                    time.sleep(1)
                else:
                    raise RuntimeError("Host load did not settle")
            before = cpu()
            subprocess.run(["node", str(HERE / "artwork_compare.mjs")], check=True)
            after = cpu()
            raw_path = OUTPUT / "results.json"
            raw = json.loads(raw_path.read_text())
            raw["cpu_steal_percent"] = (
                100 * (after[1] - before[1]) / (after[0] - before[0])
                if after[0] > before[0]
                else None
            )
            if not raw["smoke"]:
                raw["generation"] = generation()
            raw_path.write_text(json.dumps(raw, indent=2) + "\n")
            if not raw["smoke"]:
                result = analyze(raw)
                (OUTPUT / "acceptance.json").write_text(json.dumps(result, indent=2) + "\n")
                failed = [gate for gate in result["gates"] if not gate["passed"]]
                print(
                    json.dumps(
                        {
                            "passed": result["passed"],
                            "gates": len(result["gates"]),
                            "failed": failed,
                        },
                        indent=2,
                    )
                )
                if failed:
                    raise SystemExit(1)
        finally:
            for process in processes:
                if process.poll() is None:
                    process.terminate()
            for process in processes:
                try:
                    process.wait(timeout=20)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)


if __name__ == "__main__":
    run()
