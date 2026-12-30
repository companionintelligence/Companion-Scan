"""Score the frozen visual audit after inference and Compass replay. Never select proposals."""
from collections import Counter
import csv
import json
from pathlib import Path
import argparse

from score import score


def read_review():
    with Path(__file__).with_name("extra-reviews.csv").open(newline="") as f:
        entries = list(csv.DictReader(f))
    for i, row in enumerate(entries, start=1):
        if (int(row["number"]) != i or row["verdict"] not in {"real", "duplicate", "false"}
                or bool(row["duplicateOf"]) != (row["verdict"] == "duplicate") or not row["reason"]):
            raise ValueError("Invalid extra review at row " + str(i))
    if len(entries) != 107 or len({r["objectId"] for r in entries}) != 107:
        raise ValueError("Incomplete or repeated review IDs")
    return entries


def index(scenes):
    indexed = {}
    for scene in scenes:
        for obj in scene["objects"]:
            if obj["objectId"] in indexed:
                raise ValueError("Repeated detection ID")
            indexed[obj["objectId"]] = (scene["name"], obj)
    return indexed


def compare(before, after, known, receipts, entries):
    """Keep every original match and every validated new instance, including tiny ones."""
    reviewed = {r["objectId"] for r in entries}
    if set(before) != known | reviewed or known & reviewed or len(known) != 55:
        raise ValueError("Unreviewed or stale pre-filter proposal set")
    if not set(after) <= set(before) or not known <= set(after):
        raise ValueError("Unexpected output or lost reference match")
    for key, (scene, obj) in after.items():
        original_scene, old = before[key]
        if original_scene != scene or any(obj[k] != old[k] for k in ("label", "bbox", "pixel", "position", "maskSha256")):
            raise ValueError("Retained observation changed during filtering")
    summary = Counter()
    for row in entries:
        key = row["objectId"]
        name, obj = before[key]
        if name != row["scene"] or obj["label"] != row["label"]:
            raise ValueError("Stale review " + key)
        for parent in row["duplicateOf"].split():
            if parent == key or parent not in before or before[parent][0] != name:
                raise ValueError("Invalid duplicate target")
        row["kept"] = key in after
        if row["kept"]:
            summary[row["verdict"]] += 1
            row["thingId"] = receipts[key]
    return dict(references=len(known), kept=len(after), real=summary["real"],
                duplicates=summary["duplicate"], falsePositives=summary["false"],
                precision=(len(known)+summary["real"]) / len(after))


def audit(preliminary, selected, replay):
    markers = json.loads((replay / "markers.json").read_text())
    report = score(selected, markers)
    if report != json.loads((replay / "results.json").read_text()):
        raise ValueError("Stale Compass report")
    initial = score(preliminary)
    def matches(data):
        return {m["reference"]: m["objectId"] for s in data["scenes"] for m in s["detections"]}
    if matches(initial) != matches(report):
        raise ValueError("Changed reference pairing")
    entries = read_review()
    before, after = (index(json.loads(p.read_text())) for p in (preliminary, selected))
    ids = {m["objectId"]: m["id"] for batch in markers.values() for m in batch}
    summary = compare(before, after, set(matches(initial).values()), ids, entries)
    return dict(summary=summary, baseline=Counter(r["verdict"] for r in entries), entries=entries)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("preliminary", type=Path)
    p.add_argument("selected", type=Path)
    p.add_argument("replay", type=Path)
    args = p.parse_args()
    if not __debug__:
        p.error("Run with assertions enabled")
    data = audit(args.preliminary, args.selected, args.replay)
    (args.replay / "extras.json").write_text(json.dumps(data, indent=2))
    result = data["summary"]
    print(result)
    if result["real"] != 84 or result["duplicates"] or result["falsePositives"] > 1:
        raise SystemExit("Extra-tag recall or precision has regressed")
