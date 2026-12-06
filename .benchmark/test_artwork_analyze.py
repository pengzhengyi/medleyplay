"""The comparison refuses incomplete evidence and uses corresponding sample pairs."""

import unittest
from copy import deepcopy

from artwork_analyze import PROFILES, Evidence, analyze, no_regression, paired


def phase(*, compact: bool = False, required: int = 142, count: int = 1) -> Evidence:
    """Create synthetic gate input for one gallery; it is not a measured browser trace."""
    mounted = [
        {
            "name": f"/api/covers/{index:064x}",
            "size": "compact" if compact else "medium",
            "x": (index % 5) * 180,
            "y": (index // 5) * 180,
            "width": 142,
            "height": 142,
            "required": required,
            "naturalWidth": 256 if compact else 512,
            "naturalHeight": 256 if compact else 512,
        }
        for index in range(count)
    ]
    return {
        "ready": True,
        "contentMs": 10,
        "readyMs": 700 if compact else 1000,
        "cards": count,
        "mountedImages": count,
        "mounted": mounted,
        "visible": deepcopy(mounted[:5]),
        "destinations": [
            {"href": f"#/album?artist=A&name={index}", "text": f"Album {index}"}
            for index in range(count)
        ],
        "images": [{"url": f"http://fixture{mounted[0]['name']}?size={mounted[0]['size']}"}],
        "bytes": 500 if compact else 1000,
        "bodyBytes": 500 if compact else 1000,
        "cpuMs": {"ScriptDuration": 10},
    }


def passing_comparison() -> Evidence:
    """Create minimal complete gate input with cold gains and unchanged controls."""
    samples = []
    for profile in PROFILES:
        for gallery in ("mosaic",) if profile == "mosaic" else ("artists", "albums"):
            for index in range(7):
                for variant in ("baseline", "candidate"):
                    required = 284 if profile in ("retina", "phone", "zoom", "large-text") else 142
                    cold = phase(
                        compact=profile == "primary" and variant == "candidate", required=required
                    )
                    detail, warm = phase(required=required), phase(required=required)
                    warm["bodyBytes"] = 0
                    if profile == "large-text":
                        for value in (cold, detail, warm):
                            value["visible"] = []
                            for image in value["mounted"]:
                                image["y"] = 1000
                                image["naturalWidth"] = image["naturalHeight"] = 0
                    samples.append(
                        {
                            "profile": profile,
                            "gallery": gallery,
                            "round": index,
                            "variant": variant,
                            "cold": cold,
                            "detail": detail,
                            "warm": warm,
                            "full": phase(count=240),
                            "scroll": {"times": [10] * 8, "gaps": 0},
                            "volume": {"times": [10] * 3, "advancing": True},
                            "load": 1,
                        }
                    )
    return {
        "smoke": False,
        "rounds": 7,
        "errors": [],
        "external": [],
        "samples": samples,
        "host": {"cpus": 4},
        "cpu_steal_percent": 0,
        "generation": {
            "identical": True,
            "baseline_ms": [100] * 7,
            "candidate_ms": [120] * 7,
            "compact_bytes": 20,
            "legacy_bytes": 100,
            "loads": [0.2] * 42,
            "cpu_steal_percent": 0,
        },
    }


class RetentionTests(unittest.TestCase):
    def test_complete_valid_evidence_passes(self) -> None:
        result = analyze(passing_comparison())
        self.assertTrue(result["passed"], [g for g in result["gates"] if not g["passed"]])

    def test_full_reading_artwork_and_destinations_cannot_change(self) -> None:
        for field in ("name", "width", "required", "destination"):
            with self.subTest(field=field):
                raw = passing_comparison()
                row = next(
                    v
                    for v in raw["samples"]
                    if v["profile"] == "primary"
                    and v["gallery"] == "albums"
                    and v["variant"] == "candidate"
                )
                if field == "destination":
                    row["full"]["destinations"][0]["href"] = "#/wrong"
                else:
                    image = row["full"]["mounted"][-1]
                    image[field] = "/api/covers/wrong" if field == "name" else 300
                    if field == "required":
                        image["size"] = "compact"
                self.assertFalse(analyze(raw)["passed"])

    def test_below_fold_artwork_is_checked_even_when_none_is_visible(self) -> None:
        raw = passing_comparison()
        row = next(
            v
            for v in raw["samples"]
            if v["profile"] == "large-text" and v["variant"] == "candidate"
        )
        row["cold"]["mounted"][0]["name"] = "/api/covers/wrong"

        self.assertFalse(analyze(raw)["passed"])

    def test_compact_pre_requests_cannot_hide_behind_a_final_medium_source(self) -> None:
        raw = passing_comparison()
        row = next(
            v for v in raw["samples"] if v["profile"] == "retina" and v["variant"] == "candidate"
        )
        name = row["cold"]["mounted"][0]["name"]
        row["cold"]["images"].insert(0, {"url": f"http://fixture{name}?size=compact"})

        self.assertFalse(analyze(raw)["passed"])

    def test_generation_requires_its_own_load_and_steal_evidence(self) -> None:
        for field, value in (("cpu_steal_percent", 5), ("loads", [5] * 42), ("loads", [])):
            with self.subTest(field=field, value=value):
                raw = passing_comparison()
                raw["generation"][field] = value
                self.assertFalse(analyze(raw)["passed"])

    def test_paired_saving_is_not_the_difference_between_separate_medians(self) -> None:
        result = paired([100, 1000, 500], [90, 600, 490])
        self.assertEqual(result["saving"], 10)
        self.assertEqual(result["baseline"] - result["candidate"], 10)
        self.assertEqual(result["wins"], 3)
        result = paired([100, 300, 200], [90, 290, 110])
        self.assertEqual(result["saving"], 10)
        self.assertEqual(result["baseline"] - result["candidate"], 90)

    def test_control_regression_needs_both_limits_exceeded(self) -> None:
        self.assertFalse(no_regression(paired([40] * 7, [46] * 7)))
        self.assertTrue(no_regression(paired([100] * 7, [106] * 7)))
        self.assertTrue(no_regression(paired([20] * 7, [24] * 7)))

    def test_missing_samples_cannot_pass(self) -> None:
        result = analyze(
            {
                "smoke": False,
                "rounds": 7,
                "errors": [],
                "external": [],
                "samples": [],
                "host": {"cpus": 4},
            }
        )
        self.assertFalse(result["passed"])
        self.assertTrue(
            any(g["name"] == "complete matrix" and not g["passed"] for g in result["gates"])
        )

    def test_unequal_pairs_are_rejected(self) -> None:
        with self.assertRaises(ValueError):
            paired([100, 200], [50])


if __name__ == "__main__":
    unittest.main()
