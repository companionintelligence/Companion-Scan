"""Preserve first-pass scoring while accepting independently measured depth-only geometry."""
import json
from pathlib import Path
import runpy
import tempfile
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
        return {'floor': {'frames.json': json.dumps([self.frame]), '0.u16': self.depth.tobytes()}}, count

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

    def test_joint_neutral_count_requires_accepted_measurements_from_both_groups(self):
        floor, _ = self.floor()
        pose = [[1, 0, 0, .2], [0, 0, -1, 1.25], [0, 1, 0, -.4], [0, 0, 0, 1]]
        frame = self.frame[:-1] + [pose]
        sweep = {'sweep': {'frames.json': json.dumps([frame]), '0.u16': self.depth.tobytes()}}
        upper = np.array([[.2+40.5*1.25/350, 2.5, -.4+19.5*1.25/350]])
        self.check(upper, self.distances, self.gray, (sweep, 1))
        points = np.vstack([self.point, upper])
        arrays = points, np.array([.2, .2]), np.vstack([self.gray, self.gray])
        self.check(*arrays, ({**floor, **sweep}, 2))
        for one_group in (floor, sweep):
            with self.assertRaisesRegex(ValueError, 'unsupported'):
                self.check(*arrays, (one_group, 2))
        with self.assertRaisesRegex(ValueError, 'uncolored'):
            self.check(*arrays, ({**floor, **sweep}, 1))
        with self.assertRaisesRegex(ValueError, 'upward'):
            self.check(*arrays, ({'sweep': floor['floor']}, 2))


@unittest.skipIf(scorer is None, "Requires the Open3D geometry worker")
class HorizontalCoverageTests(unittest.TestCase):
    def setUp(self):
        self.compare = runpy.run_path(str(Path(__file__).resolve().parents[2] /
                                        'support/compare-fused-rays.py'))['compare']

    def test_glb_only_scoring_rejects_previews_before_using_any_triangles(self):
        compare = runpy.run_path(str(Path(__file__).resolve().parents[2] /
                                     'support/compare-fused-rays.py'))
        with tempfile.TemporaryDirectory() as root:
            model = Path(root) / 'room.glb'
            for kind in ('checkpoint', 'samples'):
                chunk = json.dumps({'extras': {'roomReconstruction': {'depthFallback': kind}}}).encode()
                chunk += b' ' * (-len(chunk) % 4)
                model.write_bytes(b'glTF' + (2).to_bytes(4, 'little') + (20+len(chunk)).to_bytes(4, 'little') +
                                  len(chunk).to_bytes(4, 'little') + b'JSON' + chunk)
                with self.assertRaisesRegex(ValueError, 'Cannot score a preview'):
                    scorer['layers'](model)
                with self.assertRaisesRegex(ValueError, 'Cannot score a preview'):
                    compare['scene'](Path(root))

    def test_equal_totals_cannot_hide_lost_hits_or_error_swaps(self):
        old = np.array([1., np.inf, 1.5, 1.])
        new = np.array([np.inf, 1., 1., 1.5])
        result = self.compare(old, new, np.ones(4))
        self.assertEqual(result['beforeHits'], result['afterHits'])
        self.assertEqual(result['beforeOver10cm'], result['afterOver10cm'])
        self.assertEqual((result['lost'], result['gained'], result['fixed'], result['newErrors']), (1, 1, 1, 1))
        self.assertEqual(result['lostClose'], 2)

    def test_hiding_a_large_error_never_counts_as_repair(self):
        result = self.compare(np.array([1.5]), np.array([np.inf]), np.ones(1))
        self.assertEqual(result['lost'], 1)
        self.assertEqual(result['fixed'], 0)
        with self.assertRaises(ValueError):
            self.compare(np.ones(1), np.ones(2), np.ones(1))
