"""Score two depth candidates only on the same source pixels in each calibrated centre view."""
import argparse
import importlib.util
import json
from pathlib import Path

import cv2
import numpy as np

spec = importlib.util.spec_from_file_location("depth", Path(__file__).with_name("score-feedforward-depth.py"))
depth = importlib.util.module_from_spec(spec)
spec.loader.exec_module(depth)

MODES = ("raw", "stereoScaled")
MODELS = ("baseline", "mapped")


def project(row, result, mode):
    """Match the GLB float32 round trip in score-webxr-sweeps.py before indexing by pixel."""
    _, points, _, _, scale, origin = result
    if mode == "stereoScaled":
        if scale is None:
            return np.empty(0, dtype=np.int64), np.empty((0, 3))
        depth.stereo.require(np.isfinite(scale) and scale > 0, "Invalid stereo scale")
        points = origin + (points - origin) * scale
    points = points.astype("<f4")
    k, pos, rot = depth.stereo.camera(row)
    local = (points-pos) @ rot
    depth.stereo.require((local[:, 2] > 0).all(), "Invalid point behind camera")
    uv = (local @ k.T)[:, :2] / local[:, 2, None]
    depth.stereo.require((np.abs(uv-np.rint(uv)) < .01).all(), "Sample no longer on original ray")
    x, y = np.rint(uv).astype(np.int64).T
    w, h = row["intrinsics"]["width"], row["intrinsics"]["height"]
    depth.stereo.require(((x >= 0) & (x < w) & (y >= 0) & (y < h)
                          & (x % 4 == 0) & (y % 4 == 0)).all(), "Outside scoring grid")
    keys = y*w + x
    depth.stereo.require(len(keys) == len(np.unique(keys)), "Duplicate camera ray")
    return keys, points


def compare(target, first, second):
    """The point order and the count of valid predictions can differ."""
    target = target.reshape(-1, 3)
    keys, a, b = np.intersect1d(first[0], second[0], return_indices=True, assume_unique=True)
    ok = np.isfinite(target[keys]).all(axis=1)
    reference = target[keys[ok]]
    out = dict(matched=len(reference))
    for model, (indices, xyz), order in zip(MODELS, (first, second), (a, b)):
        errors = np.linalg.norm(reference - xyz[order[ok]], axis=1)
        out[model] = dict(eligible=int(np.isfinite(target[indices]).all(axis=1).sum()),
                          under25mm=int((errors < .025).sum()), over10cm=int((errors > .100).sum()))
    return out


def aggregate(items):
    counts = dict(matched=sum(x["matched"] for x in items))
    for label in MODELS:
        counts[label] = {k: sum(x[label][k] for x in items) for k in ("eligible", "under25mm", "over10cm")}
    return counts


def score_room(fixture, baseline, mapped):
    manifests = [json.loads(depth.stereo.read(p / "predictions.json")) for p in (baseline, mapped)]
    identities = [depth.predictor(m) for m in manifests]
    depth.stereo.require(identities[0]["model"] == depth.MODEL and "mode" in identities[1],
                         "Expected baseline depth and MapAnything in that order")
    # Run calibration and source/prediction hash checks, including the
    # independent odd-row stereo fit, before opening any scoring reference.
    rows, first = depth.reconstruct(fixture/"session", baseline, manifest=manifests[0])
    other_rows, second = depth.reconstruct(fixture/"session", mapped, manifest=manifests[1])
    depth.stereo.require(rows == other_rows and len(first) == len(second) == 4, "Changed camera set")
    frames = []
    for left, right in zip(first, second):
        index = left[0]
        depth.stereo.require(index == right[0], "Mismatched camera")
        row = rows[index]
        target = depth.sweeps.read_reference(fixture, row, index == 72)
        frame = dict(index=index, stereoScale={k: r[4] for k, r in zip(MODELS, (left, right))})
        for mode in MODES:
            frame[mode] = compare(target, project(row, left, mode), project(row, right, mode))
        frames.append(frame)
    return dict(models=dict(zip(MODELS, identities)), frames=frames,
                **{mode: aggregate([f[mode] for f in frames]) for mode in MODES})


def evaluate(fixtures, baseline, mapped):
    rooms = {}
    for folder in sorted(fixtures.iterdir()):
        if folder.is_dir():
            rooms[folder.name] = score_room(folder, baseline/folder.name, mapped/folder.name)
    depth.stereo.require(bool(rooms), "No rooms to score")
    depth.stereo.require(all(r["models"] == next(iter(rooms.values()))["models"] for r in rooms.values()),
                         "Models or conditioning changed between rooms")
    totals = {mode: aggregate([r[mode] for r in rooms.values()]) for mode in MODES}
    return dict(schemaVersion=1, rooms=rooms, totals=totals,
                metric="Euclidean error on common valid 4-pixel rays with finite references, strict <25 mm and >100 mm")


if __name__ == "__main__":
    cv2.setNumThreads(1)
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("fixtures", "baseline", "mapped", "output"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    result = evaluate(args.fixtures, args.baseline, args.mapped)
    with args.output.open("x") as f:
        f.write(json.dumps(result, indent=2, allow_nan=False)+"\n")
    print(json.dumps(result["totals"]))
