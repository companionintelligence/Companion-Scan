"""Two-view, partially visible fixtures in registered RGB-D captures."""
import base64
from collections import Counter
import io
from pathlib import Path
import sys
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
from room_crosscheck import SAM, projection, review_groups


def silhouette(blank=False):
    output = io.BytesIO()
    mask = np.zeros((100, 100), dtype=np.uint8)
    if not blank:
        mask[20:80, 12:88] = 255
    Image.fromarray(mask).save(output, "PNG")
    return base64.b64encode(output.getvalue()).decode()


def scene(*, right="shelf", flat=False, same=False, static=False, blank=False, disputed=False):
    frames, rows, groups = {}, {}, []
    for i, (name, label) in enumerate([("left", "cabinet"), ("right", right)]):
        points = {(x, y, z) for x in range(-22+17*i, 1+17*i) for y in range(-8, 8)
                  for z in ([-48] if flat else [-48, -42])}
        xyz = np.asarray(sorted(points)) * .05
        groups.append(dict(label=label, confidence=.36, views={name:0}, _cells={name:points},
                           worldPos=dict(zip("xyz", xyz.mean(axis=0)+.025)),
                           visibleSizeM=dict(zip("xyz", np.ptp(xyz, axis=0)+.05)),
                           cells5cm=[[*p, 1] for p in sorted(points)]))
        item = dict(label=label, sourceLabel=label, maskSource=SAM, review=[], detectorScore=.36,
                    predictedIoU=.98, bboxPx=[12,20,87,79], maskPng=silhouette(blank and i))
        if disputed and i:
            item["alternativeLabels"] = ["sofa"]
        frames[name] = dict(width=100, height=100, depthSource="color-frame", instances=[item],
                            sha256="left" if same else name)
        pose = dict(position=dict(x=0 if static else i*.25, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1))
        lens = dict(fx=50, fy=50, cx=50, cy=50, width=100, height=100)
        rows[name] = (dict(depth=dict(intrinsics=lens), pose=pose), "")
    return groups, frames, rows


class StorageTests(unittest.TestCase):
    def test_complementary_views_keep_source_labels_and_real_votes(self):
        for right in ("cabinet", "shelf"):
            groups, frames, rows = scene(right=right)
            merged, = review_groups(groups, frames, rows)
            self.assertEqual(merged["label"], "cabinet")
            self.assertEqual(frames["right"]["instances"][0]["sourceLabel"], right)
            self.assertEqual(frames["right"]["instances"][0]["label"], "cabinet")
            expected = Counter(p for g in groups for v in g["_cells"].values() for p in v)
            self.assertEqual(merged["cells5cm"], [[*p, expected[p]] for p in sorted(expected)])

    def test_flat_ambiguous_or_nonindependent_crops_remain_in_review(self):
        for case in ("same", "static", "flat", "blank", "disputed", "ambiguous"):
            with self.subTest(case=case):
                groups, frames, rows = scene(**({case:True} if case != "ambiguous" else {}))
                if case == "ambiguous":
                    groups.append(dict(groups[1], views={"right":1}))
                    frames["right"]["instances"].append(dict(frames["right"]["instances"][0]))
                self.assertFalse(review_groups(groups, frames, rows))
                self.assertEqual(frames["right"]["instances"][0]["label"], "shelf")

    def test_offscreen_points_do_not_count_as_reciprocal_support(self):
        _, frames, rows = scene()
        cells = [[0,0,-40], [0,0,40]]
        args = (cells, "left", 0, frames, rows, {})
        self.assertEqual(projection(*args, .5)[1], 1)
        self.assertEqual(projection(*args, 0, full_denominator=True)[1], .5)
        self.assertIsNone(projection(*args, .75)[1])
