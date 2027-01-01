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

    def test_vertex_partition_preserves_xyz_order_and_corner_ids(self):
        rng = np.random.default_rng(2846)
        for n in (0, 1, 17, 1024):
            cells = rng.integers(-5, 7, (n, 3, 3)).astype(float)
            for points in (cells, -cells, cells[:, ::-1] + .001):
                old, inverse = np.unique(points.reshape(-1, 3).astype('f4'), axis=0, return_inverse=True)
                vertices, ids = sweep.fit(points)
                self.assertEqual(vertices.tobytes(), old.tobytes())
                self.assertEqual(ids.tobytes(), inverse.astype('u4').tobytes())
                self.assertEqual(ids.shape, (n, 3))

    def test_depth_step_does_not_become_a_chord(self):
        z = np.ones((7, 13))
        z[:, 6:] *= 1.6
        xyz = np.stack([*np.indices(z.shape), z], axis=-1)
        cells = sweep.quad(z, xyz, np.ones_like(z, bool))
        self.assertEqual(set(cells[:, 0, 2]), {1., 1.6})
        self.assertFalse(np.ptp(cells[:, :, 2], axis=1).any())
        self.assertEqual(sweep.quad(z, xyz, np.zeros_like(z, bool)).shape, (0, 4, 3))

    def test_sparse_quadtree_matches_full_window_extrema(self):
        from scipy.ndimage import maximum_filter, minimum_filter
        rng = np.random.default_rng(482)
        for h, w, step in [(7, 5, 8), (35, 37, 16), (32, 64, 8)]:
            z = rng.choice([0, .95, 1., 1.001], size=(h, w))
            xyz = np.stack([*np.indices(z.shape), z], axis=-1)
            mask = rng.random(z.shape) < .05
            mask[-1, -1] = True
            # Every emitted tile covers a relevant cell, and every tile
            # that can be subdivided is checked at the next smaller scale.
            active = maximum_filter(mask, 3)
            expected = []
            pending = np.ones(z.shape, bool)
            size = step
            while size:
                y, x = np.mgrid[:h - 1:size, :w - 1:size]
                origin = -((size + 1) // 2)
                hi = maximum_filter(z, size + 1, origin=origin)
                lo = minimum_filter(z, size + 1, origin=origin)
                relevant = maximum_filter(active, size + 1, origin=origin)
                valid = pending & relevant & (lo > .1) & (hi < 2.1) & (hi - lo < .018 + .013 * lo)
                cells = valid[y, x] & (x + size < w) & (y + size < h)
                for r, c in zip(y[cells], x[cells]):
                    expected.append((r, c, size))
                    pending[r:r + size, c:c + size] = False
                size //= 2
            tiles = sweep.quad(z, xyz, mask, maxstep=step)
            self.assertCountEqual([(a[0], a[1], b[1] - a[1]) for a, b, *_ in tiles], expected)

    def test_recheck_includes_other_pixels_on_a_deleted_face(self):
        # The left ray rejects the first two faces in turn. The right
        # ray agreed with the second face and was idle in the first
        # round. It must reject the smaller occluder now exposed.
        rays = np.tile(self.look, (2, 1))
        rays[:, 3] = [-.01, .01]
        rays[0, 6] = 2.
        front = self.tile * .2 + [-.005, 0., -.3]
        back = self.tile * .2 + [.015, 0., -1.3]
        stack = np.vstack([front, self.tile, back])
        result = sweep.clip_return_patches(stack, rays, self.measured, subdivide=False)
        self.assertFalse(len(result))

    def test_bounded_recast_keeps_every_intersecting_ray(self):
        from tempfile import TemporaryDirectory
        pose = np.eye(4)
        pose[1:3, 1:3] = [[0, -1], [1, 0]]
        pose[:3, 3] = [5.4, -.6, -12.5]
        h, w = 31, 47
        frame = w, h, 35, 35, 20.25, 12.5, pose
        tile = self.tile * 4 @ pose[:3, :3].T + pose[:3, 3]
        mesh = sweep.detail.scene(*sweep.fit(tile))
        bounds = sweep.patch_bounds(tile)
        with TemporaryDirectory() as temp:
            root = Path(temp)
            np.full((h, w), 1600, dtype='<u2').tofile(root / '0.u16')
            full, _ = next(sweep.rays(root, [frame]))
            crop, _ = next(sweep.rays(root, [frame], bounds=bounds))
            self.assertLess(len(crop), len(full))
            def hits(rays):
                return rays[np.isfinite(sweep.cast(mesh, rays)[0])]
            self.assertGreater(len(hits(full)), 0)
            np.testing.assert_array_equal(hits(full), hits(crop))
            crossing = tile.copy()
            crossing[0, 0, 1] = -.7
            retried, _ = next(sweep.rays(root, [frame], bounds=sweep.patch_bounds(crossing)))
            np.testing.assert_array_equal(full, retried)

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

    def test_disconnected_patch_windows_preserve_first_hits_once_in_raster_order(self):
        from tempfile import TemporaryDirectory

        rng = np.random.default_rng(311)
        pose = np.eye(4)
        pose[1:3, 1:3] = [[0, -1], [1, 0]]
        h, w = 116, 211
        frame = w, h, 123, 137, 98.25, 55.5, pose
        offsets = rng.uniform(-.032, .032, (160, 1, 3))
        offsets[:, 0, 0] += np.repeat([-.45, .55], 80)
        triangles = self.tile + offsets
        # Include a corner far outside its centroid cluster.
        triangles[0, 0, 1] -= .26
        triangles = triangles @ pose[:3, :3].T
        mesh = sweep.detail.scene(*sweep.fit(triangles))

        def hits(rays, depth):
            keep = np.isfinite(sweep.cast(mesh, rays)[0])
            return np.column_stack((rays[keep], depth[keep]))

        with TemporaryDirectory() as folder:
            path = Path(folder)
            rng.integers(0, 6200, (h, w), dtype='<u2').tofile(path / '0.u16')
            full = next(sweep.rays(path, [frame]))
            cropped = next(sweep.rays(path, [frame], bounds=sweep.patch_bounds(triangles)))
            self.assertGreater(len(hits(*full)), 0)
            self.assertLess(len(cropped[0]), len(full[0]) / 2)
            np.testing.assert_array_equal(hits(*full), hits(*cropped))
            triangles[0, 0, 1] = -.1
            retry = next(sweep.rays(path, [frame], bounds=sweep.patch_bounds(triangles)))
            np.testing.assert_array_equal(full[0], retry[0])
