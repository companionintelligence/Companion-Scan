"""Small calibrated views exercise the optional foreground recovery pass."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
try:
    import open3d_occlusion as occlusion
    from scipy.spatial import cKDTree
except ModuleNotFoundError as exc:
    if exc.name not in {'scipy', 'open3d'}:
        raise
    occlusion = None


@unittest.skipIf(occlusion is None, 'Run with scripts/requirements-open3d.txt')
class OcclusionTests(unittest.TestCase):
    def setUp(self):
        # The camera looks along +Y. Only the final two triangles are a
        # provisional layer. A separate, older patch is outside the view.
        self.pose = np.eye(4)
        self.pose[1:3, 1:3] = [[0, -1], [1, 0]]
        self.v = np.array([[-.05, 1.12, -.05], [.05, 1.12, -.05],
                           [-.05, 1.12, .05], [.05, 1.12, .05],
                           [1., 1.12, 0], [1.1, 1.12, 0], [1., 1.12, .1]], dtype='f4')
        self.f = np.array([[4, 5, 6], [0, 1, 2], [1, 3, 2]], dtype='u4')
        self.original = self.v, self.f
        self.support = cKDTree([[0., 2., 0.]])  # all new corners require registered depth

    def view(self, depth):
        return np.full((6, 8), depth), self.pose, 250, 250, 4, 3

    def recover(self, *depths, limit=500000, prefix=1):
        observations = [self.view(d) for d in depths]
        with TemporaryDirectory() as folder:
            rows = []
            for i, (z, pose, fx, fy, cx, cy) in enumerate(observations):
                rows.append((8, 6, fx, fy, cx, cy, pose))
                np.rint(z * 1000).astype('<u2').tofile(Path(folder) / f'{i}.u16')
            return occlusion.refine([(Path(folder), rows)], self.original, prefix,
                                    limit, self.support, observations)

    def test_supported_plane_recovers_without_moving_previous_facets(self):
        v, f = self.recover(1.)
        self.assertGreater(len(f), len(self.f))
        np.testing.assert_array_equal(v[:len(self.v)], self.v)
        np.testing.assert_array_equal(f[:len(self.f)], self.f)
        added = v[f[len(self.f):]]
        np.testing.assert_allclose(added[:, :, 1], 1.)
        normal = np.cross(added[:, 1] - added[:, 0], added[:, 2] - added[:, 0])
        self.assertTrue((normal[:, 1] < 0).all())
        rays = np.array([[0, 0, 0, 0, 1, 0], [0, 0, 0, .03, 1, 0]])
        z, _ = occlusion.sweep.cast(occlusion.detail.scene(v, f), rays)
        np.testing.assert_allclose(z, [1., 1.12])

    def test_unsupported_or_ambiguous_depth_preserves_the_proposal(self):
        for values in [(0.,), (1.08,), (1.2,), (1., 1., 1.12)]:
            with self.subTest(depths=values):
                self.assertIs(self.recover(*values), self.original)
        # An old first hit cannot seed recovery even when another provisional
        # triangle is present elsewhere.
        self.f[:] = self.f[[1, 2, 0]]
        self.assertIs(self.recover(1., prefix=2), self.original)

    def test_budgets_and_invalid_prefix_fail_closed(self):
        for limit in [len(self.f), len(self.f) + 1]:
            self.assertIs(self.recover(1., limit=limit), self.original)
        for prefix in [-1, len(self.f), len(self.f) + 1]:
            self.assertIs(self.recover(1., prefix=prefix), self.original)

    def test_collinear_and_disconnected_returns_do_not_make_a_surface(self):
        strip = np.column_stack((np.arange(6) * .003, np.zeros(6), np.ones(6)))
        square = np.array([[0., 1., 0.], [.005, 1., 0.], [0., 1., .005], [.005, 1., .005]])
        for samples in [strip, square * 4]:
            self.assertIsNone(occlusion._connect(samples, np.ones(len(samples), bool), np.zeros_like(samples)))
        self.assertIsNone(occlusion._connect(square, np.zeros(4, bool), np.zeros_like(square)))

    def test_depth_step_is_not_bridged(self):
        xz = np.array([[0., 0.], [.005, 0.], [0., .005], [.005, .005]])
        points = np.vstack([np.column_stack((xz[:, 0], np.full(4, y), xz[:, 1])) for y in [1., 1.12]])
        q = occlusion._connect(points, np.ones(len(points), bool), np.zeros_like(points))
        self.assertEqual(len(q), 4)
        self.assertTrue((np.ptp(q[:, :, 1], axis=1) == 0).all())
