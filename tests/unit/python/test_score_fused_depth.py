"""Preserve first-pass scoring while accepting independently measured depth-only geometry."""
import json
from pathlib import Path
import runpy
import unittest

try:
    import numpy as np
    scorer = runpy.run_path(str(Path(__file__).resolve().parents[2] / 'support/score-fused-depth.py'))
except ModuleNotFoundError as exc:
    if exc.name not in {'numpy', 'open3d', 'scipy'}:
        raise
    scorer = None


@unittest.skipIf(scorer is None, "Requires the Open3D geometry worker")
class SupplementalSupportTests(unittest.TestCase):
    def setUp(self):
        self.check = scorer['check_support']
        # A translated camera facing straight down with one noncentral depth sample.
        pose = [[1, 0, 0, .2], [0, 0, 1, 1.25], [0, -1, 0, -.4], [0, 0, 0, 1]]
        self.frame = [480, 360, 350, 350, 240, 180, pose]
        self.depth = np.zeros((360, 480), '<u2')
        self.depth[160, 280] = 1250
        self.point = np.array([[.2+40.5*1.25/350, 0., -.4-19.5*1.25/350]])
        self.distances = np.array([.2])
        self.gray = np.full((1, 3), .5, dtype=np.float32)

    def floor(self, count=1):
        return {'frames.json': json.dumps([self.frame]), '0.u16': self.depth.tobytes()}, count

    def test_original_support_rule_is_unchanged_without_accepted_floor(self):
        self.check(self.point, np.array([.05501]))
        with self.assertRaisesRegex(ValueError, 'unsupported'):
            self.check(self.point, np.array([.05502]), self.gray)

    def test_metric_camera_depth_and_vertex_distance_limit(self):
        self.check(self.point, self.distances, self.gray, self.floor())
        self.check(self.point + [0, .055, 0], self.distances, self.gray, self.floor())
        with self.assertRaisesRegex(ValueError, 'unsupported'):
            self.check(self.point + [0, .05502, 0], self.distances, self.gray, self.floor())

    def test_neutral_color_and_declared_count_are_both_required(self):
        for colors, count in [(self.gray, 0), (self.gray, True), (None, 1), (self.gray+.01, 1)]:
            with self.assertRaisesRegex(ValueError, 'uncolored'):
                self.check(self.point, self.distances, colors, self.floor(count))

    def test_missing_or_wrongly_oriented_depth_cannot_supply_support(self):
        self.depth.fill(0)
        with self.assertRaisesRegex(ValueError, 'unsupported'):
            self.check(self.point, self.distances, self.gray, self.floor())
        self.frame[-1] = np.eye(4).tolist()
        with self.assertRaisesRegex(ValueError, 'downward'):
            self.check(self.point, self.distances, self.gray, self.floor())
