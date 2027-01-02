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

    def test_adjacent_returns_only_extend_existing_measurements(self):
        # The original three corners lie on one side of a thin post. Only
        # the fourth measured corner comes from the neighbouring view.
        p = np.array([[0., 1., 0.], [.005, 1., 0.], [0., 1., .005]])
        context = p, np.ones(3, bool), np.zeros_like(p)
        old = p[None].astype('f4')
        self.assertIsNone(occlusion._continuation(context, [], old))
        far = np.array([[.05, 1., .05]])
        self.assertIsNone(occlusion._continuation(context, [(far, far * 0)], old))
        close = np.array([[.005, 1., .005]])
        extra = occlusion._continuation(context, [(close, close * 0)], old)
        self.assertGreater(len(extra), 0)
        self.assertTrue(np.all(np.any(np.all(extra == close.astype('f4'), axis=2), axis=1)))
        repeated = occlusion._continuation(context, [(close, close * 0)], extra[:, ::-1])
        self.assertEqual(len(repeated), 0)

    def test_bounds_cull_ray_queries_but_keep_pixel_neighbours(self):
        from unittest.mock import patch
        # The first pixel is 17.9 cm from a provisional centroid. Its
        # neighbour lies outside the search radius but remains context.
        layer = np.array([[[-.179, 1., 0.]] * 3])
        observation = np.ones((1, 3)), self.pose, 100, 100, .5, .5
        def cast(mesh, rays):
            self.assertEqual(len(rays), 1)
            return np.array([1.2]), np.array([1])
        with patch.object(occlusion.sweep, 'cast', side_effect=cast):
            samples, _ = occlusion._samples(None, layer, 1, [observation])
        points, seeds, _ = samples
        np.testing.assert_allclose(points[:, 0], [0., .01])
        np.testing.assert_array_equal(seeds, [True, False])

    def test_extension_requires_three_independent_views_and_a_clear_margin(self):
        from unittest.mock import patch

        views = []
        for x in (-.02, 0., .02):
            pose = self.pose.copy()
            pose[0, 3] = x
            views.append((np.ones((24, 24)), pose, 250, 250, 12, 12))
        tri = np.array([[[-.005, 1., -.005], [.005, 1., -.005], [0., 1., .005]]], dtype='f4')
        tree = cKDTree(tri[0])

        def extension(observations, offset):
            # Pass above the top vertex and keep the unexpanded footprint clear.
            ray = np.array([[0, 0, 0, 0, 1, offset, 1.2, 1.3]])
            with patch.object(occlusion.sweep, 'affected_rays', return_value=ray):
                return occlusion._verified(None, tri, [], observations, tree, tri[0], extension=True)

        self.assertIsNone(extension(views[:2] + views[:1], .007))
        self.assertFalse(len(extension(views, .0052)))
        np.testing.assert_array_equal(extension(views, .007), tri)

    def test_reject_grazing_returns_hidden_behind_another_rejected_probe(self):
        from unittest.mock import patch

        near = np.array([[-.005, 1., -.003], [.005, 1., -.003], [0., 1., .006]], dtype='f4')
        layers = np.stack((near, 1.09 * near))
        tree = cKDTree(layers.reshape(-1, 3))
        # The measured ray crosses only the safety margins of both layers.
        ray = np.array([[0., 0., 0., 0., 1., -.00325, 2.5, 3.]])
        votes = np.array([4, 4]), np.array([0, 0])
        with patch('open3d_parallax._votes', return_value=votes), \
                patch.object(occlusion.sweep, 'affected_rays', return_value=ray):
            kept = occlusion._verified(None, layers, [], [], tree, near, extension=True)
        self.assertFalse(len(kept))

    def test_depth_step_is_not_bridged(self):
        xz = np.array([[0., 0.], [.005, 0.], [0., .005], [.005, .005]])
        points = np.vstack([np.column_stack((xz[:, 0], np.full(4, y), xz[:, 1])) for y in [1., 1.12]])
        q = occlusion._connect(points, np.ones(len(points), bool), np.zeros_like(points))
        self.assertEqual(len(q), 4)
        self.assertTrue((np.ptp(q[:, :, 1], axis=1) == 0).all())

    def test_measured_gaps_require_distinct_views_and_nearby_edges(self):
        points = np.array([[0., 1., 0.], [.005, 1., 0.], [0., 1., .005]])
        samples = points[:2], np.ones(2, bool), points[:2] * 0
        adjacent = [(points[2:], points[2:] * 0)]
        corner = np.array([[.005, 1., .005]])
        views = []
        for x in np.arange(6) * .02 - .05:
            pose = self.pose.copy()
            pose[0, 3] = x
            views.append((np.ones((48, 48)), pose, 200, 200, 24, 24))

        def fill(observations, p=corner, limit=5, prior=points[None]):
            return occlusion._gap_patches(samples, adjacent, [(p, p * 0)], prior, observations, limit)

        result = fill(views)
        self.assertGreater(len(result), 0)
        self.assertTrue(np.any(np.all(result == corner.astype('f4'), axis=2), axis=1).all())
        self.assertEqual(len(fill(views, limit=1)), 1)
        self.assertEqual(len(fill(views, prior=result[:, ::-1])), 0)
        self.assertIsNone(fill(views, limit=0))
        self.assertIsNone(fill(views, p=corner + [.02, 0., 0.]))
        self.assertIsNone(fill(views[:1] * 10))
        self.assertFalse(len(fill(views[:5])))

    def test_gap_without_an_occluded_measurement_cannot_seed_a_fit(self):
        from unittest.mock import patch

        missed = np.array([[[-.001, 1., 0.]] * 3])
        gaps = []
        depth = np.array([[1., 0., np.nan]])
        view = depth, self.pose, 250, 250, .5, .5
        with patch.object(occlusion.sweep, 'cast', return_value=(np.array([np.inf]), np.array([1]))):
            self.assertIsNone(occlusion._samples(None, missed, 1, [view], gaps=gaps))
        np.testing.assert_allclose(gaps[0][0], [[0., 1., 0.]])

    def test_gap_rechecks_available_budget_after_trim(self):
        from unittest.mock import patch

        pending = (None, None, None, None, 32)
        with patch.object(occlusion, '_gap_patches', return_value=None) as build:
            for remaining in (0, 2, 100):
                result = occlusion.seal_gaps([], self.original, len(self.f) + remaining,
                                             self.support, [], pending)
                self.assertIs(result, self.original)
                self.assertEqual(build.call_args.args[-1], min(remaining, 32))

    def test_recast_only_keeps_unresolved_foreground_and_its_neighbours(self):
        from unittest.mock import patch
        depth = np.array([[1., 1., 1., 1., 1., 0.]])
        obs = [(depth, self.pose, 250, 250, 2.5, .5)]
        layer = np.array([[[0., 1., 0.]] * 3])
        residuals = []
        with patch.object(occlusion.sweep, 'cast', return_value=(
                np.array([1., 1.2, 1.15, np.inf, .5]), np.array([1, 1, 0, -1, 1]))):
            occlusion._samples(None, layer, 1, obs, residuals=residuals)
        self.assertEqual(len(residuals), 1)
        np.testing.assert_array_equal(residuals[0][2], [1, 2])
        near = cKDTree([[0., 1., 0.]])
        with patch.object(occlusion.sweep, 'cast', return_value=(np.array([1., 1.2]), None)):
            points, seeds, _ = occlusion._revisit_samples(None, obs, residuals, near)
            np.testing.assert_array_equal(seeds, [False, True, False])
            np.testing.assert_allclose(points[:, 0], [-.004, 0., .004])
            far = cKDTree([[0., 1.2, 0.]])
            self.assertIsNone(occlusion._revisit_samples(None, obs, residuals, far))
        with patch.object(occlusion.sweep, 'cast', return_value=(np.array([1., np.inf]), None)):
            self.assertIsNone(occlusion._revisit_samples(None, obs, residuals, near))

    def test_revisit_needs_four_independent_views_and_budget(self):
        # Four overlapping depth images of a flat foreground surface.
        # Repeated frames from one position must not satisfy the vote.
        z, pose, lens = np.ones((6, 16)), self.pose, (250, 250, 8, 3)
        self.v[:, 1] = 1.08
        def run(offsets, limit=500000):
            observations, residuals, rows = [], [], []
            with TemporaryDirectory() as folder:
                for i, offset in enumerate(offsets):
                    eye = pose.copy()
                    eye[0, 3] = offset
                    observations.append((z, eye, *lens))
                    residuals.append((i, *np.nonzero(z)))
                    rows.append((16, 6, *lens, eye))
                    np.rint(z * 1000).astype('<u2').tofile(Path(folder) / f'{i}.u16')
                return occlusion.revisit([(Path(folder), rows)], self.original, 1, limit,
                                         self.support, observations, residuals)
        offsets = [-.016, -.0055, .0055, .016]
        self.assertIs(run([0.] * 5), self.original)
        self.assertIs(run(offsets[:3]), self.original)
        self.assertIs(run(offsets, len(self.f)), self.original)
        self.assertIs(run(offsets, len(self.f) + 1), self.original)
        v, f = run(offsets)
        self.assertGreater(len(f), len(self.f))
        np.testing.assert_array_equal(v[:len(self.v)], self.v)
        np.testing.assert_array_equal(f[:len(self.f)], self.f)
        np.testing.assert_allclose(v[f[len(self.f):], 1], 1.)

    def test_revisit_overflow_discards_partial_camera_history(self):
        from unittest.mock import patch
        z = np.ones((257, 256))
        layer = np.array([[[0., 1., 0.]] * 3])
        residuals = []
        def cast(mesh, rays):
            return np.full(len(rays), 1.2), np.zeros(len(rays), int)
        with patch.object(occlusion.sweep, 'cast', side_effect=cast):
            occlusion._samples(None, layer, 1, [(row, self.pose, 2000, 2000, 128, 128)
                                                 for row in (z[:1], z, z[:1])], residuals=residuals)
        self.assertEqual(residuals, [])

    def test_truncated_context_cannot_seed_a_partial_revisit(self):
        from unittest.mock import patch
        z = np.ones((257, 256))
        layer = np.array([[[0., 1., 0.]] * 3])
        residuals = []
        def cast(mesh, rays):
            # Fewer than 65536 residuals, but too many neighbours.
            return np.where(np.arange(len(rays)) % 2, 1.2, 1.), np.ones(len(rays), int)
        with patch.object(occlusion.sweep, 'cast', side_effect=cast):
            data = [(z, self.pose, 2000, 2000, 128, 128)]
            self.assertIsNone(occlusion._samples(None, layer, 1, data, residuals=residuals))
        self.assertEqual(residuals, [])

    def test_large_layer_prefilter_retains_exact_vertex_comparison(self):
        face = self.v[self.f[:1]]
        other = face.copy()
        other[0, 1, 2] += .1
        original = np.repeat(face, 32768, axis=0)
        repeated = np.roll(face[:, ::-1], 1, axis=1).astype(float)
        repeated[0, 0, 0] += 1e-10
        patches = np.vstack((repeated, other, other[:, ::-1]))
        np.testing.assert_array_equal(occlusion._novel(patches, original), other)

    def test_parallel_slabs_keep_serial_face_order_and_winding(self):
        from unittest.mock import patch
        rng = np.random.default_rng(7823)
        points = rng.uniform(-.12, .12, (8192, 3))
        seeds = rng.random(len(points)) > .5
        eyes = rng.normal(size=points.shape)
        def triangulate(count):
            with patch.object(occlusion.detail, 'RAY_THREADS', count):
                return occlusion._connect(points, seeds, eyes)
        expected = triangulate(1)
        self.assertGreater(len(expected), 0)
        np.testing.assert_array_equal(triangulate(4), expected)

    def test_sparse_foreground_keeps_exact_image_indices(self):
        from unittest.mock import patch
        depth = np.asfortranarray([[0., 1., 0., 1.], [1., 0., 1., 0.]])
        layer = np.array([[[0., 1., 0.]] * 3])
        obs = [(depth, self.pose, 250, 250, 2., 1.)]
        hit = np.array([1., 1.2, 1.2, np.inf])
        residuals = []
        with patch.object(occlusion.sweep, 'cast', return_value=(hit, np.ones(4, int))):
            sampled, _ = occlusion._samples(None, layer, 1, obs, residuals=residuals)
        self.assertEqual(len(residuals), 1)
        np.testing.assert_array_equal(residuals[0][1], [0, 1])
        np.testing.assert_array_equal(residuals[0][2], [3, 0])
        np.testing.assert_array_equal(sampled[1], [False, True, True, False])

    def test_edge_neighbourhood_matches_clipped_window(self):
        rng = np.random.default_rng(92)
        for shape in ((1, 1), (1, 6), (6, 1), (5, 9), (254, 212)):
            depth = rng.integers(0, 5000, size=shape) * .001
            expected = occlusion.maximum_filter(depth, 3)
            np.testing.assert_array_equal(occlusion._depth_maximum(depth), expected)

    def test_ordered_sightlines_preserve_face_order_and_misses(self):
        mesh = occlusion.detail.scene(*self.original)
        rng = np.random.default_rng(21)
        centres = rng.uniform([-.06, .96, -.06], [.06, 1.1, .06], (127, 3)).astype('f4')
        centres[::7] = centres[0]
        eyes = rng.uniform(-.12, .12, (19, 3))
        hits = []
        for eye in eyes:
            rays = np.column_stack((np.broadcast_to(eye, centres.shape), centres - eye))
            hits.append(occlusion.sweep.cast(mesh, rays)[0])
        hits = np.asarray(hits)
        finite = np.isfinite(hits)
        expected = ((hits > 1.055) & finite).any(0) & ((~finite).sum(0) <= len(eyes) // 16)
        self.assertTrue(expected.any() and not expected.all())
        np.testing.assert_array_equal(occlusion._sightlines(mesh, centres, eyes), expected)

    def test_sightline_prefilter_keeps_threshold_rays_and_counts_misses(self):
        from unittest.mock import patch

        mesh = occlusion.detail.scene(*self.original)
        # One trivial hit, three around the displacement boundary, one
        # complete miss. The fifth eye also exercises a partial batch.
        ratios = np.array([1., 1.051, 1.05499, 1.05501, 1.2])
        centres = np.zeros((len(ratios), 3), dtype='f4')
        centres[:, 1] = 1.12 / ratios
        centres[-1, 0] = .5
        eyes = np.zeros((5, 3))
        with patch.object(occlusion.sweep, 'cast', wraps=occlusion.sweep.cast) as cast:
            keep = occlusion._sightlines(mesh, centres, eyes)
            self.assertEqual(keep.tolist(), [False, False, False, True, False])
            self.assertEqual([call.args[1].shape for call in cast.call_args_list], [(16, 6), (4, 6)])
            cast.reset_mock()
            self.assertFalse(occlusion._sightlines(mesh, centres[:1], eyes).any())
            cast.assert_not_called()
        self.assertTrue(occlusion._sightlines(mesh, centres[3:4], eyes).all())

    def test_edges_use_only_the_nearer_side_of_a_measured_depth_break(self):
        view = self.view(1.)
        tree = cKDTree([[0., 1., 0.]])
        for other in (0., 1., 1.04):
            view[0][:, 4:] = other
            self.assertIsNone(occlusion._edge_samples([view], tree))
        view[0][:, 4:] = 1.2
        self.assertIsNone(occlusion._edge_samples([view], self.support))
        points, eyes = occlusion._edge_samples([view], tree)
        self.assertEqual(len(points), 6)
        np.testing.assert_allclose(points[:, 0], -.002)
        np.testing.assert_allclose(points[:, 1], 1.)
        np.testing.assert_array_equal(eyes, np.zeros_like(points))

    def test_edge_stitch_needs_budget_measurements_and_distinct_eyes(self):
        view = self.view(1.)
        for count, prefix, limit in ((0, 1, 50000), (4, 1, 50000), (4, -1, 50000),
                                     (4, 3, 50000), (4, 1, len(self.f))):
            self.assertIs(occlusion.stitch_edges([('test', [])], self.original, prefix, limit,
                                                 self.support, [view] * count), self.original)

    def test_hole_or_nearby_wall_is_not_a_displaced_background(self):
        mesh = occlusion.detail.scene(*self.original)
        eyes = np.array([[.01, 0, 0], [-.01, 0, 0], [0, 0, .01], [0, 0, -.01]])
        centres = np.array([[0, 1., 0], [0, 1.11, 0], [0, 1.16, 0], [.5, 1., 0]])
        np.testing.assert_array_equal(occlusion._sightlines(mesh, centres, eyes),
                                      [True, False, False, False])

    def test_backdrop_gap_scales_with_range_at_a_fixed_metric_offset(self):
        # Both centres are 40 mm in front of the same wall. At the farther
        # eye the gap represents less than 5.5 percent of the centre range.
        mesh = occlusion.detail.scene(*self.original)
        centres = np.array([[0., 1.08, 0.]])
        for y, expected in ((0., False), (.58, True)):
            self.assertEqual(occlusion._sightlines(mesh, centres, [[0., y, 0.]])[0], expected)

    def test_facet_keys_keep_first_winding_and_handle_index_limits(self):
        rng = np.random.default_rng(478)
        for upper in (750000, 1 << 21, 1 << 22):
            rows = rng.integers(0, upper, (1024, 3))
            rows[0] = [0, upper - 1, 1]
            rows[1] = [0, 1, 1]
            faces = np.vstack((rows, rows[::-1, ::-1], rows[:, [1, 2, 0]]))
            expected = np.unique(np.sort(faces, axis=1), axis=0, return_index=True)[1]
            for dtype in ('u4', 'i8'):
                np.testing.assert_array_equal(occlusion._first_facets(faces.astype(dtype)), expected)
        self.assertEqual(len(occlusion._first_facets(np.empty((0, 3), int))), 0)

    def test_dense_and_sparse_frames_preserve_pixels_across_calibrations(self):
        from unittest.mock import patch
        depth = np.ones((5, 8))
        depth[1, 2] = 0.
        depth[2, 1] = 4.
        sparse = np.zeros_like(depth)
        sparse[2, 2:5] = 1.
        layer = np.array([[[0., 1., 0.]] * 3])
        obs = [(z, self.pose, fx, 250, 4., 2.5) for z, fx in
               ((depth, 250), (sparse, 150), (depth, 250), (depth, 300))]
        def project(_, rays):
            return np.full(len(rays), 1.2), np.ones(len(rays), int)
        residuals, expected = [], []
        with patch.object(occlusion.sweep, 'cast', side_effect=project):
            (points, seeds, _), _ = occlusion._samples(None, layer, 1, obs, residuals=residuals)
        self.assertEqual(len(residuals), len(obs))
        for i, (z, pose, *lens) in enumerate(obs):
            y, x = np.nonzero(z == 1)
            expected.append(occlusion._project(pose, lens, y, x))
            self.assertEqual(i, residuals[i][0])
            np.testing.assert_array_equal(y, residuals[i][1])
            np.testing.assert_array_equal(x, residuals[i][2])
        np.testing.assert_array_equal(points, np.vstack(expected))
        self.assertTrue(seeds.all())
