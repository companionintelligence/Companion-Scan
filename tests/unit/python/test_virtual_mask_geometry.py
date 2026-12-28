"""Replay visible masks from the Scan renderer. No detector, model download or solve."""
from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from scipy.spatial.transform import Rotation

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts"))
from grounded_sam2_worker import MAX_INSTANCES, encode_instance
from mask_geometry import lift


def replay(root, recorded, *, refine=False):
    answers = root / "kitchen.masks"
    capture = root / "sess-virtual-kitchen"
    # Never add depth, masks or truth poses to the original RGB-only capture.
    worker = root / ("recorded" if recorded else "exact")
    if refine:
        worker = worker.with_name(worker.name + "-refined")
    worker.mkdir()
    manifest = json.loads((answers / "manifest.json").read_text())
    lens = manifest["intrinsics"]
    width, height = lens["width"], lens["height"]
    labels = manifest["labels"]
    objects = [name for name in labels if name not in {"room", "floor", "ceiling", "no hit"}]
    rows = [json.loads(line) for line in (capture / "keyframes.jsonl").read_text().splitlines()]
    frames = []
    for row, view in zip(rows, manifest["frames"], strict=True):
        filename = view["file"]
        if row["file"] != filename:
            raise ValueError("Camera and mask order differ")
        if not recorded:
            quat = Rotation.from_matrix(view["rotation"]).as_quat().tolist()
            row["pose"] = dict(position=dict(zip("xyz", view["position"])), rotation=dict(zip("xyzw", quat)))
        raw = (answers / view["depth"]).read_bytes()
        path = worker / Path(filename).with_suffix(".depth")
        path.write_bytes(raw)
        row["depth"] = dict(file=path.name, width=width, height=height, unit="millimetre", type="uint16le",
                            registration="color-frame", encoding="raw", intrinsics=lens)
        row["depthSha256"] = sha256(raw).hexdigest()
        row["imageSha256"] = sha256((capture / filename).read_bytes()).hexdigest()
        ids = np.fromfile(answers / view["mask"], dtype=np.uint8).reshape(height, width)
        frames.append((filename, row["imageSha256"], ids))
    (worker / "keyframes.jsonl").write_text("".join(json.dumps(row)+"\n" for row in rows))

    # Respect the production per-frame limit. A label belongs to one batch
    # across the whole walk. No cross-batch or pre-association merging.
    groups, rejected = Counter(), Counter()
    for start in range(0, len(objects), MAX_INSTANCES):
        batch = []
        for name, digest, ids in frames:
            instances = []
            for label in objects[start:start+MAX_INSTANCES]:
                item = encode_instance(dict(label=label, confidence=1), ids == labels.index(label), None)
                if item:
                    instances.append(item)
            batch.append(dict(file=name, sha256=digest, width=width, height=height, instances=instances))
        with patch.dict(os.environ, SCAN_MASK_SURFACE_ASSOCIATION="1" if refine else "0"):
            results = lift(worker, batch)
        # No disappearing masks or cross-label joins, including nested parts.
        expected = {(f["file"], i, m["label"]) for f in batch for i, m in enumerate(f["instances"])
                    if not m["review"]}
        actual = [(file, i, obj["label"]) for obj in results for file, i in obj["views"].items()]
        if len(actual) != len(expected) or set(actual) != expected:
            raise AssertionError("Each accepted mask must belong to exactly one object of its own class")
        groups.update(obj["label"] for obj in results)
        rejected.update(reason for f in batch for item in f["instances"] for reason in item["review"])
    return objects, groups, rejected


class VirtualKitchen(unittest.TestCase):
    def test_occlusion_and_reported_pose_noise(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "render"
            subprocess.run(["node", "scripts/virtual-scan-run.ts", str(root), "kitchen", "--masks"],
                           cwd=ROOT, check=True, timeout=90)
            for recorded, refine, limit in [(False, False, 19), (True, False, 23),
                                            (False, True, 16), (True, True, 16)]:
                with self.subTest(recorded=recorded, refine=refine):
                    objects, groups, rejected = replay(root, recorded, refine=refine)
                    print(json.dumps(dict(pose="recorded" if recorded else "exact", objects=len(objects),
                                          refine=refine,
                                          groups=sum(groups.values()), byLabel=groups, rejected=rejected)))
                    self.assertEqual(len(objects), 16)
                    self.assertEqual(set(groups), set(objects))
                    self.assertEqual(groups["refrigerator"], 1)
                    self.assertEqual(groups["cutting board"], 1)
                    if refine:
                        self.assertEqual(groups, Counter(objects))
                    self.assertLessEqual(sum(groups.values()), limit)
                    self.assertEqual(rejected, {"sparse-depth": 4, "discontinuous-depth": 1})


if __name__ == "__main__":
    unittest.main()
