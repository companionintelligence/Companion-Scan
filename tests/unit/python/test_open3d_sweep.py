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

    def test_subdivision_skips_idle_rays_but_verifies_all_before_return(self):
        from unittest.mock import patch
        # One foreground conflict. Independent distant rays still have
        # valid hits when the first face is subdivided and renumbered.
        rays = np.repeat(self.look, 25, axis=0)
        rays[0, 3:5] = [.003, .001]
        rays[0, 6] = 2.
        rays[1:, 3] = np.linspace(.09, .11, 24)
        side = self.tile + [.1, 0., 0.]
        stack = np.vstack([self.tile, side])
        expected = sweep.clip_return_patches(self.tile, rays[:1], self.measured)
        with patch.object(sweep, 'cast', wraps=sweep.cast) as traced:
            result = sweep.clip_return_patches(stack, rays, self.measured)
        np.testing.assert_array_equal(result, np.vstack([side, expected]))
        counts = [len(call.args[1]) for call in traced.call_args_list]
        self.assertEqual(counts[0], len(rays))
        self.assertIn(1, counts[1:-1])
        self.assertEqual(counts[-1], len(rays))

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

    def test_shared_subpixel_probes_keep_exact_coordinates_and_votes(self):
        from tempfile import TemporaryDirectory

        rng = np.random.default_rng(2249)
        h, w = 19, 24
        frame = (w, h, 25., 25., 11.5, 9.5, np.eye(4))
        # Include repeated corners, points straddling a pixel boundary
        # inside one float32 ULP, exact borders, invalid and rear points.
        points = rng.uniform([-.55, -.35, -1.1], [.55, .35, -.8], size=(480, 3))
        points[:6] = [[.04 - 1e-11, 0., -1.], [.04 + 1e-11, 0., -1.],
                       [-.44, 0., -1.], [.48, 0., -1.], [0., 0., .3], [0., -0., -1.]]
        shared = points[rng.permutation(np.tile(np.arange(len(points)), 5))]
        unique, order = sweep._shared_probes(shared)
        self.assertEqual(len(unique), len(points))
        self.assertEqual(unique[order].tobytes(), shared.tobytes())
        with TemporaryDirectory() as folder:
            path = Path(folder)
            for i in range(3):
                rng.integers(900, 1100, size=(h, w), dtype='<u2').tofile(path / f'{i}.u16')
            groups = [(path, [frame] * 3)]
            actual = sweep._measurement_clearance(shared, groups)
            # Compare with the original four-corner separation formula.
            u = 11 + 25 * shared[:, 0] / np.maximum(.1, -shared[:, 2])
            v = 9 - 25 * shared[:, 1] / np.maximum(.1, -shared[:, 2])
            valid = (shared[:, 2] < -.1) & (u >= 0) & (u < w - 1) & (v >= 0) & (v < h - 1)
            x, y = u[valid, None], v[valid, None]
            col = x.astype(int) + [0, 1, 0, 1]
            row = y.astype(int) + [0, 0, 1, 1]
            distance = np.maximum(abs(x - col), abs(y - row))
            expected = np.full(len(shared), np.inf)
            votes = np.zeros(len(shared), int)
            for i in range(3):
                image = np.fromfile(path / f'{i}.u16', '<u2').reshape(h, w)
                delta = image[row, col] * .001 + shared[valid, 2, None]
                expected[valid] = np.minimum(expected[valid], np.where(delta > .055, distance, np.inf).min(1))
                votes[valid] += (np.abs(delta) < .015).all(1)
            np.testing.assert_allclose(actual[0], expected, atol=1e-13)
            np.testing.assert_array_equal(actual[1], votes)

    def test_near_offscreen_boxes_do_not_disable_visible_patch_culling(self):
        # These boxes straddle the eye plane but are all outside one
        # padded frustum side. Keep a separate patch in the centre.
        tiles = np.broadcast_to(self.tile, (5, 3, 3)).copy()
        tiles[1:, :, 2] = [-.04, .12, -.08]
        tiles[1:, :, :2] += np.array([[1, 0], [-1, 0], [0, 1], [0, -1]])[:, None]
        boxes = np.concatenate([sweep.patch_bounds(t[None]) for t in tiles])
        args = (np.eye(4), 100, 100, 49, 49, 100, 100)
        expected = sweep._windows(boxes[:1], *args)
        self.assertTrue(expected.any() and not expected.all())
        np.testing.assert_array_equal(sweep._windows(boxes, *args), expected)
        self.assertFalse(sweep._windows(boxes[1:], *args).any())
        tiles[0, 0, 2] = .01
        self.assertIsNone(sweep._windows(sweep.patch_bounds(tiles[:1]), *args))

    def test_local_bounds_keep_full_corners_of_separated_edge_repairs(self):
        # A triangle wider than a grid cell must remain visible all the
        # way to its tips. Empty pixels between the clusters can be skipped.
        triangles = np.repeat(self.tile, 2049, axis=0)
        triangles[:, :, 0] *= 4
        triangles[:1024, :, 0] -= .45
        triangles[1024:, :, 0] += .45
        boxes = sweep.patch_bounds(triangles)
        self.assertEqual(len(boxes), 2)
        mask = sweep._windows(boxes, np.eye(4), 100, 100, 80, 50, 160, 100)
        self.assertFalse(mask[:, 80].any())
        for x, y, _ in triangles[[0, -1]].reshape(-1, 3):
            self.assertTrue(mask[round(50 - 100 * y), round(80 + 100 * x)])

    def test_sparse_cuts_skip_empty_space_between_isolated_facets(self):
        # A single partition can otherwise bridge several thin repairs.
        col, row = np.meshgrid(np.linspace(-.7, .7, 16), np.linspace(-.46, .46, 9))
        centres = np.column_stack((col.ravel(), row.ravel(), np.zeros(col.size)))
        triangles = self.tile * [.25, .25, 1.] + centres[:, None]
        boxes = sweep.patch_bounds(triangles)
        mask = sweep._windows(boxes, np.eye(4), 250, 250, 200, 140, 400, 280)
        self.assertLess(mask.sum(), mask.size // 5)
        y, x = np.indices(mask.shape)
        rays = np.stack([np.zeros_like(x)] * 3 + [(x + .5 - 200) / 250,
                          (140 - y - .5) / 250, -np.ones_like(x)], axis=-1)
        mesh = sweep.detail.scene(*sweep.fit(triangles))
        full, faces = sweep.cast(mesh, rays)
        self.assertEqual(len(np.unique(faces[np.isfinite(full)])), len(triangles))
        self.assertFalse(np.isfinite(full[~mask]).any())
        subset, ids = sweep.cast(mesh, rays[mask])
        np.testing.assert_array_equal(subset, full[mask])
        np.testing.assert_array_equal(ids, faces[mask])

    def test_dense_repairs_keep_gaps_and_full_first_hit_records(self):
        # More than 2048 faces, but thin enough to isolate at 2 cm.
        col, row = np.meshgrid(np.arange(46), np.arange(24))
        centres = np.column_stack((col.ravel() - 23, row.ravel() - 12, np.zeros(col.size))) * .025
        front = self.tile * [.08, .08, 1.] + centres[:, None]
        triangles = np.vstack((front, front - [0, 0, .004]))
        bounds = sweep.patch_bounds(triangles)
        self.assertEqual(len(bounds), len(centres))
        mask = sweep._windows(bounds, np.eye(4), 500, 500, 320, 180, 640, 360)
        self.assertLess(mask.sum(), mask.size // 2)
        y, x = np.indices(mask.shape)
        rays = np.stack([np.zeros_like(x)] * 3 + [(x + .5 - 320) / 500,
                          (180 - y - .5) / 500, -np.ones_like(x)], axis=-1)
        mesh = sweep.detail.scene(*sweep.fit(triangles))
        full, ids = sweep.cast(mesh, rays)
        self.assertGreater(np.isfinite(full).sum(), len(centres))
        self.assertFalse(np.isfinite(full[~mask]).any())
        crop, face = sweep.cast(mesh, rays[mask])
        np.testing.assert_array_equal(crop, full[mask])
        np.testing.assert_array_equal(face, ids[mask])

    def test_overfull_dense_repair_grid_retries_coarser_cells(self):
        col, row = np.meshgrid(np.arange(64), np.arange(50))
        offsets = np.column_stack((col.ravel(), row.ravel(), np.zeros(col.size))) * .025
        triangles = (self.tile + offsets[:, None]).astype('f4')
        boxes = sweep.patch_bounds(triangles)
        coarse = sweep._local_bounds(triangles, triangles.mean(1), .06, 1024)
        self.assertIsNotNone(coarse)
        np.testing.assert_array_equal(boxes, coarse)

    def test_large_odd_patch_partitions_include_every_triangle(self):
        rng = np.random.default_rng(701)
        triangles = rng.normal(size=(3999, 3, 3)).astype('f4') * .003
        triangles += rng.normal(size=(len(triangles), 1, 3))
        boxes = sweep.patch_bounds(triangles)
        self.assertGreater(len(boxes), 32)
        low, high = boxes.min(1), boxes.max(1)
        inside = ((triangles.min(1)[:, None] >= low) & (triangles.max(1)[:, None] <= high))
        self.assertTrue(inside.all(2).any(1).all())

    def test_flat_sweep_keeps_stride_pixel_centres_and_mm_boundaries(self):
        from tempfile import TemporaryDirectory
        pose = np.eye(4)
        pose[1:3, 1:3] = [[0, -1], [1, 0]]
        frame = (9, 3, 100, 100, .5, .5, pose)
        depth = np.zeros((3, 9), '<u2')
        depth[0, ::2] = [100, 101, 6000, 6001, 0]
        depth[2, 0] = 1000
        with TemporaryDirectory() as folder:
            depth.tofile(Path(folder) / '0.u16')
            [(rays, z)] = sweep.rays(Path(folder), [frame], stride=2)
        np.testing.assert_allclose(z, [.101, 6., 1.])
        np.testing.assert_allclose(rays[:, 3:], [[.02, 1., 0.], [.04, 1., 0.], [0., 1., -.02]])

    def test_full_sweep_packed_rays_follow_each_pose_and_lens(self):
        from tempfile import TemporaryDirectory

        z = np.array([[100, 101, 6000, 6001], [1000, 0, 1200, 900]], '<u2')
        frames = []
        with TemporaryDirectory() as root:
            for i, fx in enumerate([100, 100, 200]):
                pose = np.eye(4)
                pose[:3, 3] = [i, 0, .5]
                if i:
                    pose[:2, :2] = [[0, -1], [1, 0]]
                frames.append((4, 2, fx, 100, 1.5, .5, pose))
                z.tofile(Path(root) / f'{i}.u16')
            results = list(sweep.rays(Path(root), frames, all_views=True))
        self.assertEqual(len(results), len(frames))
        y, x = np.nonzero((z > 100) & (z <= 6000))
        for (rays, depth), (_, _, fx, fy, cx, cy, pose) in zip(results, frames):
            local = np.column_stack(((x + .5 - cx) / fx, (cy - y - .5) / fy, -np.ones(len(y))))
            np.testing.assert_array_equal(rays[:, 3:], (local @ pose[:3, :3].T).astype('f4'))
            np.testing.assert_array_equal(rays[:, :3], np.tile(pose[:3, 3], (len(y), 1)))
            np.testing.assert_array_equal(depth, z[y, x] * .001)

    def test_candidate_query_preserves_only_eligible_pixel_centres(self):
        from tempfile import TemporaryDirectory
        from unittest.mock import patch

        z = np.array([[100, 101, 1899, 1900, 0], [1000, 0, 1200, 900, 2000]], '<u2')
        pose = np.eye(4)
        frames = [(5, 2, fx, 100, 2., .5, pose) for fx in (100, 100, 250)]
        def cast(_, rays):
            return np.ones(len(rays)) * .01, np.ones(len(rays), int)
        with TemporaryDirectory() as root, patch.object(sweep, 'cast', side_effect=cast) as called:
            folder = Path(root)
            for i in range(len(frames)):
                z.tofile(folder / f'{i}.u16')
            self.assertIsNone(sweep.candidates(None, folder, frames, 1))
            self.assertEqual(called.call_count, len(frames))
            y, x = np.nonzero((z > 100) & (z < 1900))
            for call, (_, _, fx, fy, cx, cy, _) in zip(called.call_args_list, frames):
                expected = np.column_stack(((x + .5 - cx) / fx, (cy - .5 - y) / fy, -np.ones(len(y))))
                np.testing.assert_array_equal(call.args[1][:, 3:], expected.astype('f4'))
            np.zeros_like(z).tofile(folder / '0.u16')
            self.assertIsNone(sweep.candidates(None, folder, frames[:1], 1))
            self.assertEqual(called.call_count, len(frames))
