"""Depth registration, occlusion and multi-view invariants without model downloads."""
import base64
import hashlib
import io
from pathlib import Path
import tempfile
import sys
import unittest
import zlib

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
from mask_geometry import lift
from megadetector import animal_boxes
from scan_tag_models import ALIASES

import json


class GeometryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.frames = []
        self.lens = dict(fx=40, fy=40, cx=20, cy=20, width=40, height=40)
        self.pose = dict(position=dict(x=1, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1))

    def add_frame(self, x=1, epoch=0, sensor=False, registration="color-frame", bad=False):
        name = f"kf-{len(self.frames):05d}"
        depth = np.full((40,40), 2000, dtype="<u2")
        if bad:
            depth[:] = 0
        if sensor:
            path = self.folder / (name + ".sensor-depth.png")
            Image.fromarray(depth).save(path)
            record = dict(file=path.name, width=40, height=40, units="mm", kind="z",
                          pose={**self.pose, "position":dict(x=x+0.05, y=0, z=0)}, intrinsics=self.lens)
        else:
            path = self.folder / (name + ".depth")
            path.write_bytes(zlib.compress(depth.tobytes()))
            record = dict(file=path.name, width=40, height=40, unit="millimetre", type="uint16le",
                          registration=registration, encoding="deflate", intrinsics=self.lens)
        row = dict(file=name+".jpg", depth=record, epoch=epoch, pose={**self.pose, "position":dict(x=x, y=0, z=0)},
                   depthSha256=hashlib.sha256(path.read_bytes()).hexdigest(), intrinsics=self.lens, imageSha256="a"*64)
        with (self.folder / "keyframes.jsonl").open("a") as f:
            print(json.dumps(row), file=f)
        instances = []
        for u in (6, 24):
            mask = np.zeros((40,40), dtype=bool)
            mask[15:25,u:u+10] = True
            buf = io.BytesIO()
            Image.fromarray(mask).save(buf, format="PNG")
            instances.append(dict(label="chair", review=[], areaPx=100, detectorScore=0.8,
                                  maskPng=base64.b64encode(buf.getvalue()).decode()))
        self.frames.append(dict(file=row["file"], width=40, height=40, sha256="a"*64, instances=instances))

    def test_two_nearby_chairs_and_reprojected_depth(self):
        self.add_frame()
        self.add_frame(sensor=True)
        tags = lift(self.folder, self.frames)
        self.assertEqual(len(tags), 2)
        self.assertEqual([len(t["views"]) for t in tags], [2, 2])
        for obj, x in zip(tags, [0.55,1.45]):
            self.assertAlmostEqual(obj["worldPos"]["x"], x, places=4)
            self.assertEqual(obj["worldPos"]["z"], -2)
            self.assertTrue(any(cell[3] == 2 for cell in obj["cells5cm"]))

    def test_animal_boxes_are_normalized_center_size_and_filtered_before_sam(self):
        rows = [[0.25, 0.5, 0.5, 0.25, 0.8, 0], [0.5, 0.5, 1, 1, 0.99, 0],
                [0.5, 0.5, 0.2, 0.2, 0.99, 1], [0.5, 0.5, 0.2, 0.2, 0.99, 2],
                [0.5, 0.5, 0.2, 0.2, 0.1, 0], [float("nan"), 0.5, 0.2, 0.2, 0.8, 0]]
        self.assertEqual(animal_boxes(rows, 640, 480, 0.3),
                         (640, 480, [0.8], [[0, 180, 320, 300]], ["animal"]))

    def test_wildlife_keeps_each_sighting_separate_even_in_identical_voxels(self):
        self.add_frame()
        self.add_frame()
        for frame in self.frames:
            for item in frame["instances"]:
                item["label"] = "animal"
        tags = lift(self.folder, self.frames, single_frame=True)
        self.assertEqual(len(tags), 4)
        self.assertTrue(all(len(t["views"]) == 1 and not t["cells5cm"] for t in tags))

    def test_reject_mixed_epochs(self):
        self.add_frame()
        self.add_frame(epoch=2)
        self.assertFalse(lift(self.folder, self.frames))

    def test_different_viewpoints_without_shared_cells_are_separate(self):
        self.add_frame()
        self.add_frame(x=4)
        self.assertEqual(len(lift(self.folder, self.frames)), 4)

    def test_no_evidence_no_geometry(self):
        self.add_frame(registration="unverified")
        self.add_frame(bad=True)
        self.add_frame()
        self.frames[-1]["sha256"] = "b"*64
        self.add_frame()
        (self.folder / "kf-00003.depth").write_bytes(b"wrong")
        self.add_frame()
        for item in self.frames[-1]["instances"]:
            item["review"] = ["near-full-frame"]
        self.assertFalse(lift(self.folder, self.frames))
        self.assertEqual([f["instances"][0]["review"][0] for f in self.frames],
                         ["unregistered-depth", "sparse-depth", "changed-image", "changed-depth", "near-full-frame"])

    def test_monitor_does_not_enter_biological_shortlist(self):
        self.assertNotIn("monitor", ALIASES)
        self.assertEqual(ALIASES["potted plant"], "plant")


if __name__ == "__main__":
    unittest.main()
