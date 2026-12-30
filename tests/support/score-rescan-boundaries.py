"""Score lateral-view prompts after freezing predictions on the WebXR triplets."""
import argparse
import json
from pathlib import Path
import sys

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import rescan_depth as pilot


def agrees(suggestion, z):
    x, y = suggestion["pixel"]
    span = suggestion["span"]
    pilot.require(span > 0 and span <= x < z.shape[1] - span and 0 <= y < z.shape[0], "Invalid pixels")
    left, right = z[y, x-span], z[y, x+span]
    valid = np.isfinite(left) and np.isfinite(right) and min(left, right) > 0
    return bool(valid and abs(float(right) - float(left)) > .10 and (right > left) == (suggestion["side"] == "right"))


def evaluate(fixtures, predictions, out, moge=None):
    # Save all hypotheses before the first access to reference data.
    rooms = {p.name: pilot.guide(p / "session", predictions / p.name, include_model_only=True,
                                 advisor=True, moge=moge / p.name if moge is not None else None)
             for p in sorted(fixtures.iterdir()) if p.is_dir()}
    pilot.require(rooms, "Expected a WebXR suite")
    pilot.require(len({r["moge"].get("model") for r in rooms.values()}) == 1, "Mixed MoGe checkpoints")
    out.mkdir()
    (out / "predictions.json").write_text(json.dumps(rooms, allow_nan=False))
    arms = ["modelOnly", "suggestion", "mapAdvisor"]
    if moge is not None:
        arms.append("mogeAdvisor")
    totals = {k: dict(offered=0, correct=0, abstained=0) for k in arms}
    for room, report in rooms.items():
        folder = fixtures / room
        rows = pilot.st.records(folder / "session")
        pilot.require([f["index"] for f in report["frames"]] == [72, 216, 360, 504],
                      "Expected four calibrated WebXR triplets")
        for frame in report["frames"]:
            i = frame["index"]
            lens = rows[i]["intrinsics"]
            name = "reference.f32" if i == 72 else f"reference-{i}.f32"
            z = np.frombuffer(pilot.st.read(folder / name), "<f4").reshape(lens["height"], lens["width"])
            for key, summary in totals.items():
                # Advisors run on the identical subset of first-pass abstentions.
                if key.endswith("Advisor") and frame["suggestion"] is not None:
                    continue
                row = frame[key]
                if row is None:
                    summary["abstained"] += 1
                    continue
                row["agrees"] = agrees(row, z)
                summary["offered"] += 1
                summary["correct"] += int(row["agrees"])
    metric = "Both endpoints valid, camera-Z difference over 10 cm and farther endpoint on the suggested side"
    first = totals["suggestion"]
    combined = {key: dict(offered=first["offered"]+v["offered"], correct=first["correct"]+v["correct"],
                          abstained=v["abstained"]) for key, v in totals.items() if key.endswith("Advisor")}
    result = dict(metric=metric, totals=totals, combined=combined, measured=False, rooms=rooms)
    (out / "scores.json").write_text(json.dumps(result, indent=2, allow_nan=False))
    return totals


if __name__ == "__main__":
    cv2.setNumThreads(1)
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("fixtures", "predictions", "out"):
        parser.add_argument(arg, type=Path)
    parser.add_argument("--moge", type=Path, help="Directory of pinned local MoGe predictions, one folder per room")
    args = parser.parse_args()
    print(json.dumps(evaluate(args.fixtures, args.predictions, args.out, args.moge)))
