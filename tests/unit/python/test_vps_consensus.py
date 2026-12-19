"""Replay the support decisions without a private camera archive."""
import importlib.util
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
has_solver = all(importlib.util.find_spec(name) for name in ('cv2', 'numpy', 'scipy', 'PIL'))
if has_solver:
    import numpy as np
    import vps_rgbd as solver


@unittest.skipUnless(has_solver, 'Install scripts/requirements-vps-cpu.txt')
class ConsensusTests(unittest.TestCase):
    def setUp(self):
        self.K = np.array([[400., 0., 320.], [0., 400., 240.], [0., 0., 1.]])
        self.xy = np.array([[90.+50*x, 60.+40*y] for x in range(10) for y in range(10)])
        self.rays = np.c_[self.xy, np.ones(len(self.xy))] @ np.linalg.inv(self.K).T

    def test_geometry_recovers_a_weaker_descriptor_match_without_double_votes(self):
        rng = np.random.default_rng(155)
        xyz = self.rays*rng.uniform(2., 6., (100, 1))
        # The strongest descriptor picks the right 3D point for only 40 pixels.
        # Every other feature has a different, incorrect ratio winner.
        distractors = xyz[40:]+rng.uniform(.4, 2., (60, 3))
        ranked = [(.1, i, point) for i, point in enumerate(xyz[:40])]
        ranked.extend((.2, i, point) for i, point in enumerate(distractors, 40))
        good = [(.4, i, point) for i, point in enumerate(xyz[40:], 40)]

        def solve(additional):
            return solver.solve(ranked+additional, self.xy, self.K, 640, 480, ranked=True, stereo=True)

        self.assertIsNone(solve(good[:9]*8))
        recovered = solve(good*3)
        self.assertEqual(recovered['inliers'], 100)
        self.assertEqual(recovered['matches'], 100)
        self.assertLess(recovered['reprojectionErrorPx'], 1.e-4)
        np.testing.assert_allclose(list(recovered['position'].values()), 0., atol=1.e-5)

    def test_consensus_does_not_reuse_a_depth_sample_or_accept_a_point_behind_the_camera(self):
        # Two neighboring pixels can share a registered depth cell.
        pixels = np.array([[320., 240.], [321., 240.], [260., 240.]])
        candidates = [(.2, 1, [0., 0., 2.]), (.1, 0, [0., 0., 2.]), (.1, 2, [.3, 0., -2.])]
        xyz, uv = solver.consensus(candidates, pixels, self.K, np.zeros(3), np.zeros(3), 4.)
        np.testing.assert_equal(xyz, [[0., 0., 2.]])
        np.testing.assert_equal(uv, [[320., 240.]])

    def test_two_depth_cameras_cannot_rescue_repeating_floor_texture_alone(self):
        pose = dict(position=dict(x=0., y=1.5, z=0.), rotation=dict(x=0., y=0., z=0., w=1.),
                    reprojectionErrorPx=1.)
        xy = self.xy+[0., 240.]
        rays = (np.c_[xy, np.ones(len(xy))] @ np.linalg.inv(self.K).T)*[1., -1., -1.]
        anchors = [np.zeros(3), np.array([.3, 0., 0.])]

        def confirm(count, shared=10):
            heights = np.zeros(len(xy))
            heights[:count] = .6
            points = rays*((heights-1.5)/rays[:, 1])[:, None]+[0., 1.5, 0.]
            candidates = [(.1, i, p) for i, p in enumerate(points)]
            pairs = [(i % 2, i % 2) for i in range(len(xy))]
            candidates += candidates[:shared]
            pairs += [(1-i % 2, 1-i % 2) for i in range(shared)]
            return solver.corroborated(pose, candidates, pairs, xy, self.K, 640, 760, anchors=anchors)

        self.assertFalse(confirm(0))
        self.assertFalse(confirm(3))
        self.assertFalse(confirm(40, 9))
        self.assertTrue(confirm(4))

    def test_disjoint_map_pairs_do_not_confirm_one_another(self):
        pose = dict(position=dict(x=0., y=0., z=0.), rotation=dict(x=0., y=0., z=0., w=1.),
                    reprojectionErrorPx=1.)
        xyz = self.rays*[2., -2., -2.]
        matches = [(.1, i, p) for i, p in enumerate(xyz)]
        pairs = [(0, 1)]*75 + [(2, 3)]*25

        def confirm(ids, scale=1., extra=(1, 2)):
            more = [(.2, i, xyz[i]*scale) for i in ids]
            return solver.corroborated(pose, matches+more, pairs+[extra]*len(ids), self.xy, self.K, 640, 480)

        self.assertFalse(confirm([]))
        self.assertFalse(confirm(list(range(9))*4))
        self.assertFalse(confirm(range(10), extra=(1, 0)))
        self.assertFalse(confirm(range(10), scale=1.2))  # another point on the same ray
        self.assertTrue(confirm(range(10)))


if __name__ == '__main__':
    unittest.main()
