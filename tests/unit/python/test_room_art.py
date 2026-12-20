"""Camera, silhouette and depth fixtures without model weights or reference labels."""
import base64
import copy
import io
from itertools import combinations
from pathlib import Path
import sys
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
from room_art import art_support, check_art


def patch(x, y, z):
    return {(i, j, z) for i in range(x-4, x+4) for j in range(y-4, y+4)}


def group(views, cells, pos):
    from collections import Counter
    count = Counter(p for subset in cells.values() for p in subset)
    return dict(label="painting", views=views, confidence=.60, _cells=cells,
                worldPos=dict(zip("xyz", pos)), visibleSizeM=dict(x=.40, y=.40, z=.05),
                cells5cm=[[*p, count[p]] for p in sorted(count)])


def view(x, y):
    u, v = round(99.5-100*x/2.025), round(99.5-100*y/2.025)
    pixels = np.zeros((200, 200), np.uint8)
    pixels[v-9:v+10, u-9:u+10] = 255
    buf = io.BytesIO()
    Image.fromarray(pixels).save(buf, format="PNG")
    return dict(label="painting", detectorScore=.60, predictedIoU=.95, review=[],
                maskPng=base64.b64encode(buf.getvalue()).decode(), centroidPx=[u, v],
                bboxPx=[u-9, v-9, u+9, v+9])


def adjacent():
    lens = dict(width=200, height=200, fx=100, fy=100, cx=100, cy=100)
    frames, rows = {}, {}
    for i, x in enumerate([-.95, -.60, -.20, .25, .60, .98]):
        pose = dict(position=dict(x=x, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1))
        rows[i] = (dict(pose=pose, depth=dict(intrinsics=lens)), "")
        frames[i] = dict(width=200, height=200, sha256=str(i), depthSource="color-frame",
                         instances=[view(x, 0), view(x, .60)])
    # Depth hits a foreground occluder in the first three views. In the
    # fourth, the lower mask is incorrectly attached to the upper print.
    lower = group({i: 0 for i in range(3)}, {i: patch(0, 0, -21) for i in range(3)}, (0, 0, -1))
    top = group({0: 1, 1: 1, 2: 1, 3: 0, 4: 1, 5: 1},
                {i: patch(0, 0 if i == 3 else 12, -41) for i in range(6)}, (0, .50, -2))
    mixed = patch(0, 0, -41) | patch(0, 0, -21)
    far = group({4: 0, 5: 0}, {4: mixed, 5: mixed}, (0, 0, -1.5))
    return [lower, top, far], frames, rows


class ArtTests(unittest.TestCase):
    def test_crossed_track_recovers_the_correct_picture_and_measured_depth(self):
        groups, frames, rows = adjacent()
        check_art(groups, frames, rows)
        self.assertEqual(len(groups), 2)
        lower, upper = sorted(groups, key=lambda g: g["worldPos"]["y"])
        self.assertEqual(lower["views"], {i: 0 for i in range(6)})
        self.assertEqual(upper["views"], {i: 1 for i in (0, 1, 2, 4, 5)})
        self.assertAlmostEqual(lower["worldPos"]["z"], -2.025)
        self.assertTrue(all(z == -41 and votes == 3 for x, y, z, votes in lower["cells5cm"]))
        self.assertTrue(all(y >= 8 for x, y, z, votes in upper["cells5cm"]))

    def test_clipped_retried_stationary_conflicting_or_hollow_masks_cannot_repair(self):
        for case in ("clipped", "retried", "stationary", "conflict", "hollow"):
            with self.subTest(case=case):
                groups, frames, rows = adjacent()
                initial = copy.deepcopy(groups)
                for i in range(6):
                    mask = frames[i]["instances"][0]
                    if case == "clipped":
                        mask["bboxPx"][0] = 0
                    elif case == "retried":
                        frames[i]["sha256"] = "repeat"
                    elif case == "stationary":
                        rows[i][0]["pose"]["position"]["x"] = 0
                    elif case == "conflict":
                        mask["alternativeLabels"] = ["monitor"]
                    else:
                        # The reported center is inside the box, outside the silhouette.
                        mask["maskPng"] = frames[i]["instances"][1]["maskPng"]
                check_art(groups, frames, rows)
                self.assertEqual(groups, initial)

    def test_sightlines_cannot_supply_missing_depth(self):
        groups, frames, rows = adjacent()
        for g in groups:
            for i, k in g["views"].items():
                if k == 0:
                    g["_cells"][i] = patch(0, 0, -21)
        check_art(groups, frames, rows)
        self.assertEqual(len(groups), 1)
        self.assertTrue(all(k == 1 for k in groups[0]["views"].values()))
        self.assertTrue(all("discontinuous-depth" in f["instances"][0]["review"] for f in frames.values()))

    def test_wall_fit_needs_two_distinct_peers_and_its_own_measured_patch(self):
        for peers, include_patch in [(1, True), (2, False), (2, True)]:
            _, frames, rows = adjacent()
            anchors = [group({i: k for i in range(3)}, {i: patch(k*12, 0, -41) for i in range(3)},
                             (k*.6, 0, -2)) for k in range(peers)]
            points = patch(0, 12, -29)
            if include_patch:
                points |= patch(0, 12, -41)
            subject = group({i: 2 for i in range(3)}, {i: points for i in range(3)}, (0, .6, -1.7))
            for f in frames.values():
                f["instances"].append(copy.deepcopy(f["instances"][1]))
                for m in f["instances"]:
                    m.pop("centroidPx")
            check_art([*anchors, subject], frames, rows)
            expected = -2.025 if peers == 2 and include_patch else -1.7
            self.assertAlmostEqual(subject["worldPos"]["z"], expected)

    def test_moderate_detections_need_three_independent_views_of_the_same_patch(self):
        mask = dict(maskSource="grounded-sam2", predictedIoU=.87, detectorScore=.4)
        obs = {n: (str(n), None, mask.copy()) for n in range(3)}
        pairs = list(combinations(obs, 2))
        g = {"_cells": {n: patch(0, 0, -41) for n in obs}}
        self.assertTrue(art_support(g, obs, pairs))
        self.assertFalse(art_support(g, obs, pairs[:-1]))
        obs[0][2]["alternativeLabels"] = ["screen"]
        self.assertFalse(art_support(g, obs, pairs))
        del obs[0][2]["alternativeLabels"]
        g["_cells"][1] = patch(6, 0, -41)
        self.assertFalse(art_support(g, obs, pairs))
