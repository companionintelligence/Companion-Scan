"""Score local photo retrieval, including whether the first two citations are supportable."""

import json
import math
import statistics
import sys
from pathlib import Path

FILES = Path(__file__).parent
LABELS = json.loads((FILES / "labels.json").read_text())
ROOMS = LABELS["calibration"] + LABELS["test"]
FRAMES = [f"{room}-{turn}" for room in ROOMS for turn in range(8)]
QUERIES = LABELS["shared"] + LABELS["extra"]


def check_inputs(scores):
    if set(scores) != set(FRAMES):
        raise ValueError("Expected one result for each fixture view")
    for row in scores.values():
        if set(row) != set(QUERIES) or not all(
            type(s) in (float, int) and 0 <= s <= 1 for s in row.values()
        ):
            raise ValueError("Expected a complete row of finite scores")


def trial(truth, scores, floor):
    """One query within one continuous segment. A later sighting cannot fix a bad pair."""
    hits = [i for i, score in enumerate(scores) if score >= floor]
    citations = hits[:2] if len(hits) >= 2 else []
    return {
        "tp": len(set(hits).intersection(truth)),
        "fp": len(set(hits).difference(truth)),
        "fn": len(set(truth).difference(hits)),
        "eligible": int(len(truth) >= 2),
        "answered": int(bool(citations)),
        "supported": int(bool(citations) and set(citations).issubset(truth)),
        "early": int(bool(citations) and (len(truth) < 2 or citations[1] < truth[1])),
        "abstained": int(not citations),
        "false_answer_while_absent": int(bool(citations) and not truth),
        "supported_through_end": int(bool(citations) and set(hits).issubset(truth)),
        "wrong_links_through_end": len(set(hits).difference(truth)) if citations else 0,
    }


def aggregate(scores, labels, rooms, floor):
    data = [
        trial(LABELS["turns"][room].get(label, []),
              [scores[f"{room}-{i}"][label] for i in range(8)], floor)
        for room in rooms for label in labels
    ]
    return {key: sum(row[key] for row in data) for key in data[0]}


def calibrate(scores):
    # One threshold per model, only the four calibration rooms and shared labels.
    # Scores need not be calibrated percentages. Search observed nonzero values.
    def quality(floor):
        result = aggregate(scores, LABELS["shared"], LABELS["calibration"], floor)
        tp = result["tp"]
        return (5 * tp / (5 * tp + 4 * result["fp"] + result["fn"]), floor)

    candidates = {scores[f"{room}-{i}"][label] for room in LABELS["calibration"]
                  for label in LABELS["shared"] for i in range(8)}
    return max((candidates - {0}) | {1}, key=quality)


def summarize(result):
    timings = sorted(result["ms"])
    if len(timings) != len(FRAMES) or not all(0 < t < math.inf for t in timings):
        raise ValueError("Expected one elapsed time per view")
    summary = {
        "p50_ms": round(statistics.median(timings), 2),
        "p95_ms": round(timings[math.ceil(0.95 * len(timings)) - 1], 2),
        "peak_mib": round(result["peak_kib"] / 1024, 1),
        "first_ms": round(result["first_ms"], 2),
    }
    if "lookup_us" in result:
        lookups = sorted(result["lookup_us"])
        if len(lookups) != len(FRAMES) * len(QUERIES):
            raise ValueError("Expected one lookup per prefix and query")
        summary["lookup_us_p50_p95"] = [statistics.median(lookups), lookups[math.ceil(0.95 * len(lookups)) - 1]]
    for method, scores in result["methods"].items():
        check_inputs(scores)
        floor = 1 if method in {"all_tags", "strong_tags"} else calibrate(scores)
        summary[method] = {
            "floor": floor,
            **{group: aggregate(scores, LABELS[group], LABELS["test"], floor)
               for group in ("shared", "extra")},
        }
    return summary


def compare(results):
    reports = []
    hashes = None
    by_method = {}
    for raw in results:
        if set(raw["hashes"]) != set(FRAMES) or (hashes is not None and hashes != raw["hashes"]):
            raise ValueError("Mismatched benchmark images")
        hashes = raw["hashes"]
        if not raw["methods"] or by_method.keys() & raw["methods"].keys():
            raise ValueError("Expected one result per method")
        reports.append(summarize(raw))
        by_method.update(raw["methods"])
    if {"siglip", "siglip_cached"} <= by_method.keys():
        error = max(abs(by_method["siglip"][f][q] - by_method["siglip_cached"][f][q])
                    for f in FRAMES for q in QUERIES)
        if error > 1e-5:
            raise ValueError(f"Cached SigLIP scores disagree by {error}")
    return reports


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit("Pass the local result JSON file(s)")
    print(json.dumps(compare(json.loads(Path(f).read_text()) for f in sys.argv[1:]), indent=2))
