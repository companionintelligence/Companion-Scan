"""Synthetic depth and free-space checks for the optional near-field pass."""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
try:
    import open3d_sweep as sweep
except ModuleNotFoundError as exc:
    if exc.name not in {'numpy', 'scipy', 'open3d'}:
        raise
    sweep = None


@unittest.skipIf(sweep is None, 'Run with scripts/requirements-open3d.txt')
class SweepTests(unittest.TestCase):
    def setUp(self):
        self.tile = np.array([[[-.03, -.03, -1], [.03, -.03, -1], [0, .03, -1]]], dtype='f4')
        self.look = np.array([[0, 0, 0, 0, 0, -1, 1., 3.]])
        self.measured = self.tile.mean(axis=1)

    def test_depth_step_does_not_become_a_chord(self):
        z = np.ones((7, 13))
        z[:, 6:] *= 1.6
        xyz = np.stack([*np.indices(z.shape), z], axis=-1)
        cells = sweep.quad(z, xyz, np.ones_like(z, bool))
        self.assertEqual(set(cells[:, 0, 2]), {1., 1.6})
        self.assertFalse(np.ptp(cells[:, :, 2], axis=1).any())
        self.assertEqual(sweep.quad(z, xyz, np.zeros_like(z, bool)).shape, (0, 4, 3))

    def test_half_pixel_ignores_a_distant_neighbour_and_borders(self):
        y, x = np.indices((5, 9))
        z = np.ones(x.shape)
        z[:, 5:] += .2
        xyz = np.stack((x*.003, y*.003, z), axis=-1)
        q = sweep.footprints(z, xyz, (x == 4) | (x == 0))
        self.assertEqual(q.shape, (3, 4, 3))
        self.assertTrue((q[:, :, 2] == 1.).all())
        np.testing.assert_allclose(np.ptp(q[:, :, 0], axis=1), .003)

    def test_recast_catches_a_second_occluder(self):
        # Both wrong layers have to go, including the one initially hidden.
        stack = np.vstack((self.tile * .5, self.tile * .75, self.tile))
        recovered = sweep.clip_return_patches(stack, self.look, self.measured, subdivide=False)
        np.testing.assert_array_equal(recovered, self.tile)
        self.assertEqual(len(sweep.clip_return_patches(stack, self.look, self.measured, limit=2)), 0)
        self.assertEqual(len(sweep.clip_return_patches(stack, self.look[:0], self.measured)), 0)

    def test_subdivision_keeps_only_uncontested_portions(self):
        rays = self.look.copy()
        rays[0, 6] = 2
        clipped = sweep.clip_return_patches(self.tile, rays, self.measured, limit=16)
        self.assertGreater(len(clipped), 0)
        self.assertLessEqual(len(clipped), 16)
        model = sweep.detail.scene(*sweep.fit(clipped))
        self.assertTrue(np.isinf(sweep.cast(model, rays[:, :6])[0]).all())

    def test_repeated_free_space_vetoes_exposed_facets(self):
        frame = (6, 8, 4, 4, 3, 4, np.eye(4))
        def check(depth):
            return sweep.reject_exposed(self.tile, [(np.full((8, 6), depth), frame)] * 4, np.array([False]))
        self.assertFalse(len(check(1.2)))
        np.testing.assert_array_equal(check(1.), self.tile)
        np.testing.assert_array_equal(check(.8), self.tile)
        # A missing sample cannot claim free space.
        np.testing.assert_array_equal(check(0.), self.tile)

    def test_one_contradiction_vetoes_a_grazing_corner(self):
        frame = (6, 8, 4, 4, 3, 4, np.eye(4))
        source = [(np.ones((8, 6)), frame)] * 7 + [(np.full((8, 6), 2.), frame)]
        retained = sweep.reject_exposed(self.tile, source, np.array([False]))
        np.testing.assert_array_equal(retained, self.tile)
        self.assertFalse(len(sweep.reject_exposed(self.tile, source, np.array([True]))))

    def test_no_headroom_keeps_accepted_faces(self):
        fixed = (*sweep.fit(self.tile), None)
        self.assertIsNone(sweep.measured_return([(Path('.'), []), (Path('.'), [])], [], fixed, 0, 1))
