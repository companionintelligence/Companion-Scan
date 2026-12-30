"""One-to-one recognition at three stages. This is the first step allowed to read annotations."""
import argparse
import json
from pathlib import Path

import numpy as np
from scipy.optimize import linear_sum_assignment

from hybrid import overlap as iou
from views import ROOT

ALIASES = {"glasshouse": "greenhouse", "dining table": "table"}


def match(ref, candidates, tolerance):
    """Cardinality dominates IoU. No detection or reviewed object can count twice."""
    pairs = {}
    values = np.zeros((len(ref), len(candidates)))
    for i, target in enumerate(ref):
        for j, tag in enumerate(candidates):
            if ALIASES.get(target["label"], target["label"]) != ALIASES.get(tag["label"], tag["label"]):
                continue
            score = iou(target["bbox"], tag["bbox"])
            if score < .5:
                continue
            error = None
            if "position" in tag:
                error = float(np.linalg.norm(np.subtract(target["position"], tag["position"])))
            if tolerance is not None and (error is None or not error <= tolerance):
                continue
            values[i, j] = len(ref)+1+score
            pairs[i, j] = dict(reference=target["objectId"], label=target["label"], iou=score,
                               errorM=error, objectId=tag.get("objectId"), thingId=tag.get("thingId"))
    return [pairs[i, j] for i, j in zip(*linear_sum_assignment(values, maximize=True)) if values[i, j]]


def score(path, receipts=None):
    annotations = json.loads((ROOT / "environments.json").read_text())
    scenes = json.loads(path.read_text())
    names = [env["name"] for env in annotations]
    assert [s["name"] for s in scenes] == names and len(names) == len(set(names)) == 15
    assert sum(len(env["objects"]) for env in annotations) == 55
    if receipts is not None:
        assert list(receipts) == names
    report = []
    for env, scene in zip(annotations, scenes):
        ref, name = env["objects"], env["name"]
        candidates = scene.get("objects", scene.get("detections"))
        if receipts is not None:
            rendered = receipts[name]
            markers = {m["objectId"]: m for m in rendered}
            assert len(markers) == len(rendered) == len(candidates)
            assert len({m["id"] for m in rendered}) == len(rendered)
            assert set(markers) == {o["objectId"] for o in candidates}
            assert not (set(markers) & {o["objectId"] for o in ref})
            for obj in candidates:
                marker = markers[obj["objectId"]]
                assert marker["label"] == obj["label"] and marker["sprite"]
                assert np.linalg.norm(np.subtract(marker["position"], obj["position"])) < .002
                obj.update(position=marker["position"], thingId=marker["id"])
        boxes = match(ref, candidates, None)
        placed = match(ref, candidates, .25)
        loose = match(ref, candidates, .50)
        accounted = {p["reference"] for p in placed}
        report.append(dict(name=name, title=env["title"], total=len(ref), tags=len(candidates),
                           boxes=len(boxes), placed=len(placed), within50=len(loose),
                           missed=[r["label"] for r in ref if r["objectId"] not in accounted],
                           matches=placed, detections=boxes))
    totals = {k:sum(row[k] for row in report) for k in ("total", "tags", "boxes", "placed", "within50")}
    print(path, "Compass" if receipts is not None else "offline", totals)
    return dict(stage="Compass" if receipts is not None else "offline", totals=totals, scenes=report)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("files", nargs="+", type=Path)
    p.add_argument("--receipts", type=Path)
    p.add_argument("--out", type=Path)
    p.add_argument("--min-placed", type=int, default=0)
    p.add_argument("--min-boxes", type=int, default=0)
    p.add_argument("--max-tags", type=int)
    opt = p.parse_args()
    if not __debug__:
        p.error("Run with Python assertions enabled")
    if (opt.min_placed or opt.min_boxes or opt.max_tags is not None) and not opt.receipts:
        p.error("A regression gate requires Compass receipts")
    if opt.out or opt.receipts:
        assert len(opt.files) == 1
    for file in opt.files:
        result = score(file, json.loads(opt.receipts.read_text()) if opt.receipts else None)
        if opt.out:
            opt.out.write_text(json.dumps(result, indent=2))
        if result["totals"]["boxes"] < opt.min_boxes:
            raise SystemExit("Fewer reviewed objects detected than required")
        if result["totals"]["placed"] < opt.min_placed:
            raise SystemExit("Fewer reviewed objects reached Compass than required")
        if opt.max_tags is not None and result["totals"]["tags"] > opt.max_tags:
            raise SystemExit("Review queue exceeded its proposal budget")
