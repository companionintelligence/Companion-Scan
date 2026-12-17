"""CPU-only checks for the default supplement and full synthetic trajectory. No simulator or image input."""

import json
import math
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from supplement_path import full_path, matrix, path, plan


class SupplementTest(unittest.TestCase):
    reference = {
        "floor": {"xz": [[0, 0], [6, 0], [6, 3], [3, 3], [3, 5], [0, 5]], "elevationM": .09},
        "heightM": 8.75,
    }
    spaces = [{"box3": [0, 0, 0, 1, 1, 1], "origin": [1, .09, 1], "rotation": [0, 0, 0, 1]}]
    prior = [[[2.5, 1.56, .5], [0, 0, 0, 1]]] * 72

    def test_shallow_furniture_views_preserve_stereo_counts_and_room_clearance(self):
        poses, report = plan(self.prior, self.reference, self.spaces)
        self.assertEqual(len(poses), 16)
        self.assertEqual((report["originalPoseCount"], report["newPoseCount"]), (72, 16))
        self.assertEqual(len(report["newPositions"]), 16)
        for i, ((position, rotation), detail) in enumerate(zip(poses, report["newPositions"])):
            x, y, z = position
            self.assertTrue(0 < x < 6 and 0 < z < 5 and (x < 3 or z < 3))
            self.assertGreater(detail["minimumOutlineAndBoxClearanceM"], .15)
            self.assertAlmostEqual(np.linalg.norm(rotation), 1)
            # Check the actual OpenXR forward vector independently of the requested pitch.
            view = np.array(matrix(position + rotation))
            pitch = math.degrees(math.asin(-view[1, 2]))
            self.assertAlmostEqual(pitch, detail["pitchDegrees"])
            if i < 12:
                self.assertEqual(detail["ring"], "overhead")
                self.assertAlmostEqual(y, 4.09)
                self.assertLessEqual(pitch, -54.99)
            else:
                self.assertEqual(detail["ring"], "waist")
                self.assertAlmostEqual(y, 1.21)
                self.assertTrue(-29 < pitch < -12)

    def test_full_replays_the_prior_and_texture_pass_before_arc_and_detail(self):
        for height in (3, 8.75):
            reference = {**self.reference, "heightM": height}
            supplement, _ = plan(self.prior, reference, self.spaces)
            poses, report = plan(self.prior, reference, self.spaces, full=True)
            self.assertEqual(poses[:88], self.prior + supplement)
            self.assertEqual(len(poses), 116)
            self.assertEqual(report["newPoseCount"], 44)
            self.assertEqual((report["arc"]["first"], report["detail"]["first"]), (88, 100))
            target = np.array(report["arc"]["target"])
            for pos, q in poses[88:100]:
                ray = target - pos
                np.testing.assert_allclose(-np.array(matrix(pos + q))[:3, 2], ray / np.linalg.norm(ray), atol=1e-9)
            for i, (pos, q) in enumerate(poses[100:]):
                pitch = math.degrees(math.asin(-matrix(pos + q)[1][2]))
                if height > 5:
                    self.assertGreater(pos[1], height / 2)
                    self.assertAlmostEqual(pitch, 57 if i >= 12 else 12 if i % 3 == 1 else 0)
                else:
                    self.assertLess(pos[1], 1.12)
                    self.assertAlmostEqual(pitch, (-4, 4, -10, 10)[i % 4])

    def test_empty_room_uses_a_lateral_pass_without_claiming_a_target(self):
        poses, report = plan(self.prior, self.reference, [], full=True)
        self.assertIsNone(report["arc"]["target"])
        self.assertEqual(len({tuple(p) for p, _ in poses[88:100]}), 12)

    def test_bad_pose_and_room_data_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "rotation"):
            plan(self.prior[:-1] + [[[0, 0, 0], [0] * 4]], self.reference, [], full=True)
        with self.assertRaisesRegex(ValueError, "floor"):
            plan(self.prior, {**self.reference, "heightM": float("nan")}, [], full=True)
        for key, value in [("box3", [0] * 5), ("origin", [0, 0, float("inf")]), ("rotation", [0] * 4)]:
            with self.assertRaisesRegex(ValueError, "box"):
                plan(self.prior, self.reference, [{**self.spaces[0], key: value}], full=True)

    def test_cannot_mix_old_and_new_views_on_resume(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source" / "Room"
            target = Path(directory) / "new" / "Room"
            for folder in (source, target):
                bounds = folder / "bounds"
                bounds.mkdir(parents=True)
                for name in ("floor.csv", "ceiling.csv", "scene.csv"):
                    (bounds / name).write_text(name)
                (bounds / "floor-reference.json").write_text(json.dumps(self.reference))
                (bounds / "spaces.json").write_text(json.dumps({"spaces": self.spaces}))
            (source / "trajectory.json").write_text(json.dumps(self.prior))
            (source / "source.jsonl").write_text("\n".join(json.dumps({"requested": p}) for p in self.prior))
            with patch.dict(os.environ, PREVIOUS_SIMULATOR=str(source.parent)):
                full = full_path(target)
                self.assertEqual(len(full), 116)
                (target / "trajectory.json").write_text(json.dumps(full))
                self.assertEqual(full_path(target), full)
                with self.assertRaisesRegex(ValueError, "poses differ"):
                    path(target)
                full[-1][1] = [0, 0, 0, 1]
                (target / "trajectory.json").write_text(json.dumps(full))
                with self.assertRaisesRegex(ValueError, "poses differ"):
                    full_path(target)
                (target / "trajectory.json").unlink()
                poses = path(target)
                (target / "trajectory.json").write_text(json.dumps(poses))
                self.assertEqual(path(target), poses)
                poses[-1][1] = [0, 0, 0, 1]
                (target / "trajectory.json").write_text(json.dumps(poses))
                with self.assertRaisesRegex(ValueError, "poses differ"):
                    path(target)
                (target / "bounds" / "ceiling.csv").write_text("changed")
                with self.assertRaisesRegex(ValueError, "Mismatched ceiling"):
                    path(target)


if __name__ == "__main__":
    unittest.main()
