"""Apply fixed retention gates to paired adaptive-artwork measurements."""

import json
import sys
from pathlib import Path
from statistics import median
from typing import Any
from urllib.parse import parse_qs, urlsplit

# Chromium evidence mixes timing records, image records, and browser metadata.
type Evidence = dict[str, Any]
PROFILES = (
    "primary",
    "native",
    "retina",
    "phone",
    "zoom",
    "large-text",
    "backfill",
    "playing",
    "mosaic",
)


def paired(before: list[float], after: list[float]) -> dict[str, float | int]:
    """Summarize corresponding samples without subtracting unrelated medians."""
    if len(before) != len(after) or not before:
        raise ValueError("Paired samples must be nonempty and complete")
    savings = [old - new for old, new in zip(before, after, strict=True)]
    percentages = [100 * (old - new) / old for old, new in zip(before, after, strict=True)]
    return {
        "baseline": median(before),
        "candidate": median(after),
        "saving": median(savings),
        "percent": median(percentages),
        "wins": sum(value > 0 for value in savings),
        "minimum_saving": min(savings),
        "maximum_saving": max(savings),
    }


def no_regression(summary: dict[str, float | int]) -> bool:
    """Refuse a paired median regression exceeding both 10% and 5 milliseconds."""
    return not (summary["saving"] < -5 and summary["percent"] < -10)


def artwork_checks(before: Evidence, after: Evidence) -> Evidence:
    """Compare all mounted artwork and reject requests that undersample its final box."""
    parity = (
        before["ready"]
        and after["ready"]
        and before["cards"] == after["cards"]
        and before["destinations"] == after["destinations"]
        and before["mountedImages"] == len(before["mounted"])
        and after["mountedImages"] == len(after["mounted"])
        and len(before["mounted"]) > 0
    )
    fidelity = True
    for region in ("mounted", "visible"):
        old, new = before[region], after[region]
        parity &= len(old) == len(new)
        for left, right in zip(old, new):
            parity &= left["name"] == right["name"]
            parity &= all(
                abs(left[key] - right[key]) <= 0.5 for key in ("x", "y", "width", "height")
            )
            if right["size"] == "compact":
                fidelity &= right["required"] <= 256
            old_pixels = min(left["naturalWidth"], left["naturalHeight"])
            new_pixels = min(right["naturalWidth"], right["naturalHeight"])
            if region == "visible":
                fidelity &= old_pixels > 0 and new_pixels > 0
            if new_pixels > 0:
                ceiling = (
                    old_pixels if old_pixels > 0 else (128 if left["size"] == "small" else 512)
                )
                fidelity &= new_pixels >= min(ceiling, right["required"])
    required: dict[str, float] = {}
    for image in after["mounted"]:
        required[image["name"]] = max(required.get(image["name"], 0), image["required"])
    wrong = []
    for image in after["images"]:
        url = urlsplit(image["url"])
        if "compact" in parse_qs(url.query).get("size", []):
            if url.path not in required or required[url.path] > 256:
                wrong.append(image["url"])
    return {"parity": bool(parity), "fidelity": bool(fidelity), "invalid_compact_requests": wrong}


def analyze(raw: Evidence) -> Evidence:
    """Require complete paired evidence, image fidelity, and every declared retention gate."""
    gates: list[Evidence] = []
    summaries: list[Evidence] = []

    def gate(name: str, passed: bool, evidence: object) -> None:
        gates.append({"name": name, "passed": bool(passed), "evidence": evidence})

    gate("not a smoke run", not raw["smoke"] and raw["rounds"] == 7, raw["rounds"])
    gate("no page errors", not raw["errors"], raw["errors"])
    gate("no outside browser requests", not raw["external"], raw["external"])
    samples = raw["samples"]
    gate("complete matrix", len(samples) == (len(PROFILES) * 2 - 1) * 7 * 2, len(samples))
    groups = {}
    for sample in samples:
        key = (sample["profile"], sample["gallery"], sample["round"], sample["variant"])
        if key in groups:
            raise ValueError(f"Duplicate sample {key}")
        groups[key] = sample
    for profile in PROFILES:
        for gallery in ("mosaic",) if profile == "mosaic" else ("artists", "albums"):
            before, after = [], []
            for index in range(7):
                old = groups.get((profile, gallery, index, "baseline"))
                new = groups.get((profile, gallery, index, "candidate"))
                if old is None or new is None:
                    gate(f"{profile}/{gallery}/pairs", False, index)
                    break
                before.append(old)
                after.append(new)
            if len(before) != 7:
                continue
            label = f"{profile}/{gallery}"
            for phase in ("cold", "detail", "warm"):
                timing = paired(
                    [v[phase]["readyMs"] for v in before], [v[phase]["readyMs"] for v in after]
                )
                summaries.append({"case": label, "phase": phase, **timing})
                if profile == "primary" and phase == "cold":
                    gate(
                        f"{label}/readiness",
                        timing["saving"] >= 50 and timing["percent"] >= 20 and timing["wins"] >= 6,
                        timing,
                    )
                    byte_cut = paired(
                        [v[phase]["bytes"] for v in before], [v[phase]["bytes"] for v in after]
                    )
                    gate(f"{label}/bytes", byte_cut["percent"] >= 40, byte_cut)
                elif profile == "backfill" and phase == "cold":
                    gate(f"{label}/temporary redirect cost", timing["saving"] >= -150, timing)
                else:
                    gate(f"{label}/{phase}/no regression", no_regression(timing), timing)
                content = paired(
                    [v[phase]["contentMs"] for v in before], [v[phase]["contentMs"] for v in after]
                )
                gate(f"{label}/{phase}/content", no_regression(content), content)
                scripting = paired(
                    [v[phase]["cpuMs"]["ScriptDuration"] for v in before],
                    [v[phase]["cpuMs"]["ScriptDuration"] for v in after],
                )
                gate(f"{label}/{phase}/script", no_regression(scripting), scripting)
                for index, (old, new) in enumerate(zip(before, after, strict=True)):
                    a, b = old[phase], new[phase]
                    checked = artwork_checks(a, b)
                    gate(
                        f"{label}/{phase}/{index}/parity",
                        checked["parity"],
                        {"baseline": a["cards"], "candidate": b["cards"]},
                    )
                    gate(f"{label}/{phase}/{index}/fidelity", checked["fidelity"], b["mounted"])
                    gate(
                        f"{label}/{phase}/{index}/no ineligible compact requests",
                        not checked["invalid_compact_requests"],
                        checked["invalid_compact_requests"],
                    )
                    if phase == "warm":
                        gate(
                            f"{label}/{index}/warm bodies",
                            b["bodyBytes"] <= a["bodyBytes"],
                            [a["bodyBytes"], b["bodyBytes"]],
                        )
                    if profile == "backfill":
                        original = [v["url"] for v in b["images"] if "size=" not in v["url"]]
                        gate(
                            f"{label}/{phase}/{index}/no original fallback", not original, original
                        )
                        if phase == "cold":
                            gate(
                                f"{label}/{index}/unchanged medium body bytes",
                                b["bodyBytes"] <= a["bodyBytes"],
                                [a["bodyBytes"], b["bodyBytes"]],
                            )
                    if profile in ("retina", "phone", "zoom"):
                        wrong = [
                            v
                            for v in b["visible"]
                            if v["required"] > 256 and v["size"] == "compact"
                        ]
                        gate(f"{label}/{phase}/{index}/density", not wrong, wrong)
            if profile == "primary":
                scrolling = paired(
                    [median(v["scroll"]["times"]) for v in before],
                    [median(v["scroll"]["times"]) for v in after],
                )
                gate(f"{label}/scroll response", no_regression(scrolling), scrolling)
                gate(
                    f"{label}/no uncovered scroll",
                    all(v["scroll"]["gaps"] == 0 for v in after),
                    [v["scroll"] for v in after],
                )
                if gallery == "albums":
                    reading = paired(
                        [v["full"]["readyMs"] for v in before],
                        [v["full"]["readyMs"] for v in after],
                    )
                    gate(f"{label}/reading mode", no_regression(reading), reading)
                    gate(
                        f"{label}/complete reading list",
                        all(v["full"]["cards"] == 240 for v in after),
                        [v["full"]["cards"] for v in after],
                    )
                    for index, (old, new) in enumerate(zip(before, after, strict=True)):
                        checked = artwork_checks(old["full"], new["full"])
                        gate(f"{label}/full/{index}/parity", checked["parity"], checked)
                        gate(f"{label}/full/{index}/fidelity", checked["fidelity"], checked)
                        gate(
                            f"{label}/full/{index}/no ineligible compact requests",
                            not checked["invalid_compact_requests"],
                            checked,
                        )
            if profile == "playing":
                inputs = paired(
                    [median(v["volume"]["times"]) for v in before],
                    [median(v["volume"]["times"]) for v in after],
                )
                gate(f"{label}/playback input", no_regression(inputs), inputs)
                gate(
                    f"{label}/clock advancement",
                    all(v["volume"]["advancing"] for v in after + before),
                    None,
                )
    generation = raw.get("generation", {})
    gate("published legacy encodings identical", generation.get("identical") is True, generation)
    if generation:
        cost = paired(generation["baseline_ms"], generation["candidate_ms"])
        gate("generation cost bounded", cost["percent"] >= -50, cost)
        gate(
            "compact storage bounded",
            generation["compact_bytes"] <= 0.5 * generation["legacy_bytes"],
            generation,
        )
        steal = generation.get("cpu_steal_percent")
        gate(
            "controlled generation CPU steal",
            isinstance(steal, (int, float)) and steal <= 0.5,
            steal,
        )
        loads = generation.get("loads", [])
        gate(
            "controlled generation load",
            len(loads) == 42 and max(loads, default=100) <= raw["host"]["cpus"] * 0.85,
            loads,
        )
    steal = raw.get("cpu_steal_percent")
    gate("controlled CPU steal", isinstance(steal, (int, float)) and steal <= 0.5, steal)
    gate(
        "controlled load",
        max((v["load"] for v in samples), default=100) <= raw["host"]["cpus"] * 0.85,
        max((v["load"] for v in samples), default=None),
    )
    return {"passed": all(g["passed"] for g in gates), "gates": gates, "summaries": summaries}


if __name__ == "__main__":
    path = Path(sys.argv[1])
    result = analyze(json.loads(path.read_text()))
    path.with_name("acceptance.json").write_text(json.dumps(result, indent=2) + "\n")
    failed = [gate for gate in result["gates"] if not gate["passed"]]
    print(
        json.dumps(
            {"passed": result["passed"], "gates": len(result["gates"]), "failed": failed}, indent=2
        )
    )
    raise SystemExit(0 if result["passed"] else 1)
