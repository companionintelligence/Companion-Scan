"""Read-only post-score diagnostics. Never called during inference or placement."""
import argparse
import json
from pathlib import Path

import numpy as np

from fuse import Depth, mask_for
from views import ROOT, W, H


def closest(mask, depth, reference):
    """Minimum 3D error on this mask. Reject a ray only if its whole line is farther away."""
    y, x = np.nonzero(mask)
    rays = depth.camera @ np.vstack([x, y, np.ones(len(x))])
    rays[2] *= -1
    rays /= np.linalg.norm(rays, axis=0)
    target = np.asarray(reference, dtype=float)
    lower = np.linalg.norm(np.cross(rays.T, target), axis=1)
    best = np.inf
    for i in lower.argsort():
        if lower[i] > best:
            break
        hit = depth.cast(x[i], y[i])
        if hit:
            best = min(best, float(np.linalg.norm(hit[0]*hit[1] - target)))
    return best if np.isfinite(best) else None


def explain(report, scenes, folder):
    if report["stage"] != "Compass":
        raise ValueError("Expected a completed Compass replay")
    annotations = json.loads((ROOT / "environments.json").read_text())
    for result, scene, reference in zip(report["scenes"], scenes, annotations, strict=True):
        if not result["name"] == scene["name"] == reference["name"]:
            raise ValueError("Mismatched catalogs")
        if not result["missed"]:
            continue
        depth = Depth(scene)
        inputs = json.loads((folder / (scene["name"] + ".json")).read_text())
        for item in result["detections"]:
            if item["errorM"] <= .25:
                continue
            target = next(o for o in reference["objects"] if o["objectId"] == item["reference"])
            obj = next(o for o in scene["objects"] if o["objectId"] == item["objectId"])
            tally = np.zeros((H, W), dtype=np.uint16)
            samples = {"reference": target["pixel"], "prediction": obj["pixel"]}
            labels = {k: {} for k in samples}
            for row in inputs:
                mask = mask_for(row)
                if row["label"] == obj["recognition"]["initialLabel"]:
                    tally |= mask.astype(np.uint16) << row["view"]
                for key, (x, y) in samples.items():
                    if mask[y, x]:
                        labels[key].setdefault(row["label"], set()).add(row["view"])
            repeated = (tally & (tally - 1)) != 0
            votes = {k: {l: sorted(v) for l, v in vv.items()} for k, vv in labels.items()}
            yield dict(scene=scene["name"], label=obj["label"], errorM=item["errorM"], pixels=samples,
                       maskViews=votes, closestRepeatedMaskM=closest(repeated, depth, target["position"]))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("results", type=Path)
    p.add_argument("scenes", type=Path)
    p.add_argument("--masks", type=Path, default=Path("grounded-general"))
    opt = p.parse_args()
    rows = explain(json.loads(opt.results.read_text()), json.loads(opt.scenes.read_text()), opt.masks)
    print(json.dumps(list(rows), indent=2))
