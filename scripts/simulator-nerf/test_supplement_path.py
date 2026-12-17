"""CPU-only checks for the 16 texture viewpoints. No simulator or image input."""

import json
import math
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from supplement_path import matrix, path, plan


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
