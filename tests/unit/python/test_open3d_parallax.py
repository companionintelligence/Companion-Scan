"""Synthetic depth consistency checks for the oblique return pass."""
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
try:
    import open3d_geometry as geometry
    import open3d_parallax as parallax
except ModuleNotFoundError as exc:
    if exc.name not in {'numpy', 'scipy', 'open3d'}:
        raise
    parallax = None


@unittest.skipIf(parallax is None, 'Run with scripts/requirements-open3d.txt')
class ParallaxTests(unittest.TestCase):
    def setUp(self):
        self.pose = np.eye(4)
        self.frame = (8, 6, 6, 6, 4, 3)
        self.tile = np.array([[[-.005, -.005, -1], [.005, -.005, -1],
                               [-.005, .005, -1], [.005, .005, -1]]], dtype='f4')
        self.origin = np.zeros(3)

    def views(self, *depths):
        observations = []
        for i, depth in enumerate(depths):
            pose = self.pose.copy()
            pose[0, 3] = i * .02
            observations.append((np.full((6, 8), depth), pose, *self.frame[2:]))
        return observations

    def test_shared_centroid_queries_match_strict_boundary_and_cell_corners(self):
        rng = np.random.default_rng(4217)
        tree = parallax.cKDTree([[0., 0., 0.], [-2., -1., .4]])
        # Negative cells, neighbouring points straddling .35m and exact
        # equality must all have the same result as the original query.
        edge = np.array([[np.nextafter(.35, 0.), 0., 0.], [.35, 0., 0.],
                         [np.nextafter(.35, 1.), 0., 0.], [.33, .03, -.03]])
        points = np.vstack((edge, rng.uniform(-.4, .4, (3500, 3)),
                            rng.uniform(-.4, .4, (3500, 3)) + tree.data[1]))
        for batch in (points[:0], edge, np.tile(edge, (100, 1)), points, points.astype('f4')):
            expected = np.isfinite(tree.query(batch, distance_upper_bound=.35)[0])
            np.testing.assert_array_equal(parallax._near_layer(tree, batch), expected)

    def test_depth_rays_use_each_frames_intrinsics_and_pose(self):
        from unittest.mock import patch
        import open3d_sweep as sweep
        expected = []
        obs = []
        for i, (w, h, fx, fy, cx, cy) in enumerate(((5, 7, 5., 6., 2., 3.), (5, 7, 5., 6., 2., 3.),
                                                  (5, 7, 6., 7., 3., 2.), (7, 5, 6., 7., 3., 2.))):
            pose = np.eye(4)
            pose[0, 3] = i * .031
            obs.append((np.ones((h, w)), pose, fx, fy, cx, cy))
            y, x = np.mgrid[:h, :w]
            direction = np.stack(((x + .5 - cx) / fx, (cy - y - .5) / fy, -np.ones_like(x)), axis=2)
            expected.append(np.concatenate((np.broadcast_to(pose[:3, 3], direction.shape), direction), axis=2))

        def cast(mesh, rays):
            np.testing.assert_array_equal(rays, expected.pop(0).astype('f4'))
            shape = rays.shape[:2]
            return np.full(shape, .5), np.zeros(shape, dtype='u4')

        with patch.object(sweep, 'cast', side_effect=cast):
            _, conflict, packed = parallax.depth_tiles(obs, None, 0, self.tile[:, :3], 20)
            self.assertTrue(conflict.all())
            self.assertEqual([len(group) for group in packed], [35] * 4)
            self.assertFalse(expected)

    def test_quorum_and_conflict(self):
        def accepted(distance, *depths):
            views = self.views(*depths)
            return len(parallax._accepted(self.tile, self.origin, np.array([distance]), views))
        self.assertFalse(accepted(np.inf, *([1.] * 5)))
        self.assertTrue(accepted(np.inf, *([1.] * 6)))
        self.assertFalse(accepted(np.inf, *([1.] * 6), 2.))
        self.assertFalse(accepted(1.04, *([1.] * 8)))
        self.assertFalse(accepted(2., *([1.] * 8), *([2.] * 4)))
        self.assertTrue(accepted(2., *([1.] * 8)))
        self.assertFalse(accepted(2., 2., 2., 2.))
        self.assertFalse(len(parallax._accepted(self.tile, self.origin, np.array([np.inf]), self.views(1.) * 9)))

    def test_no_depth_or_outside_lens_is_not_a_vote(self):
        pts = np.array([[0., 0., -1.], [0., 0., 1.], [2., 1., -1.]])
        a, b = parallax._votes(pts, self.views(0., 2., 1., .5))
        np.testing.assert_array_equal(a, [1, 0, 0])
        np.testing.assert_array_equal(b, [1, 0, 0])

    def test_cached_tile_prefix_and_newer_faces_must_clear_the_same_probe(self):
        import open3d_sweep as sweep
        # Each half on its own leaves two probes clear. Together they
        # occlude all five of the central tile. Neither can be ignored.
        halves = np.repeat(self.tile, 2, axis=0) * 2
        halves[:, :, 0] += np.array([-.009, .009])[:, None]
        halves[:, :, 2] = -.98
        left, right = np.split(sweep.triangles(halves), 2)
        tiles = np.vstack((self.tile, self.tile + [.05, 0, 0]))
        cached = parallax._tile_scene(left), len(left)
        for tail in (right, right[:0], right * 2):
            joined = np.vstack((left, tail))
            full = parallax.independent_tiles(tiles, self.origin, joined)
            split = parallax.independent_tiles(tiles, self.origin, joined, prefix=cached)
            np.testing.assert_array_equal(split, full)
        self.assertEqual(len(parallax.independent_tiles(tiles, self.origin, left)), 2)
        self.assertEqual(len(parallax.independent_tiles(tiles, self.origin, right)), 2)
        np.testing.assert_array_equal(
            parallax.independent_tiles(tiles, self.origin, np.vstack((left, right)), prefix=cached),
            tiles[1:])

    def test_vertex_contacts_recheck_the_complete_tile_scene(self):
        from unittest.mock import patch

        # A split accelerator may miss a vertex that a single scene hits,
        # or vice versa. A near-corner contact in either part forces the
        # original full-scene decision for all candidates in that frame.
        corner = self.tile[:, :3] * .9
        corner += (corner - corner.mean(1, keepdims=True)) * .00045
        far = self.tile[:, :3] * 2
        for first, last in ((corner, far), (far, corner)):
            joined = np.vstack((first, last))
            prefix = parallax._tile_scene(first), len(first)
            expected = parallax.independent_tiles(self.tile, self.origin, joined)
            with patch.object(parallax, '_tile_scene', wraps=parallax._tile_scene) as build:
                actual = parallax.independent_tiles(self.tile, self.origin, joined, prefix=prefix)
                self.assertIs(build.call_args.args[0], joined)
                np.testing.assert_array_equal(actual, expected)

    def test_coincident_measurements_are_not_additive(self):
        large = np.array([[[-1, -1, -1], [1, -1, -1], [0, 1, -1]]], dtype='f4')
        self.assertFalse(len(parallax.independent_tiles(self.tile, self.origin, large)))
        self.assertTrue(len(parallax.independent_tiles(self.tile, self.origin, large * 2)))

    def test_supplemental_validation_preserves_the_original_pass(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            path = root / 'parallax'
            path.mkdir()
            for i in range(2):
                np.full((6, 8), 1000, dtype='<u2').tofile(path / f'{i}.u16')
            for angle, count in [(55, 2), (0, 0), (80, 0), (-55, 0)]:
                s, c = np.sin(np.deg2rad(angle)), np.cos(np.deg2rad(angle))
                pose = self.pose.copy()
                pose[1:3, 1:3] = [[c, -s], [s, c]]
                views = [[*self.frame, pose.tolist()]] * 2
                (path / 'frames.json').write_text(json.dumps(views))
                self.assertEqual(len(geometry.optional_depth(root, parallax=True)), count)
            (path / '1.u16').unlink()
            self.assertEqual(geometry.optional_depth(root, parallax=True), [])

    def test_subdivision_preserves_winding_and_area(self):
        facet = self.tile[:, [0, 2, 3]]
        def normals(t):
            return np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
        cut = parallax._quarter(parallax._quarter(facet))
        self.assertEqual(cut.shape, (16, 3, 3))
        self.assertTrue((normals(cut) @ normals(facet).T > 0).all())
        np.testing.assert_allclose(normals(cut).sum(axis=0), normals(facet)[0], rtol=1e-6)

    def test_occlusion_guard_requires_alternate_returns_for_every_probe(self):
        v = np.array([[-2, -2, 2], [2, -2, 2], [0, 2, 2]], dtype='f4')
        f = np.array([[0, 1, 2]], dtype='u4')
        p = np.array([[[-.1, -.1, 1], [.1, -.1, 1], [0, .1, 1]],
                      [[1.2, 0., 1], [1.3, 0., 1], [1.25, .1, 1]]], dtype='f4')
        org = np.array([[-.1, 0., 0.], [.1, 0., 0.]])
        keep = parallax.protected_edges
        self.assertEqual(keep(v, f, p, p[:0], org).tolist(), [False, True])
        self.assertTrue(keep(v, f[:0], p, p[:0], org).all())
        self.assertTrue(keep(v, f, p, p[:0], org[:1]).all())
        self.assertTrue(keep(v, f, p, p[:0], org * 0).all())
        # A neighbouring disputed edge is protected even when its own probes hit.
        seam = np.array([[[.2, 0, 1], [.21, 0, 1], [.2, .1, 1]],
                         [[.213, 0, 1], [1.2, 0, 1], [1.25, .1, 1]]], dtype='f4')
        self.assertTrue(keep(v, f, seam, p[:0], org).all())
        self.assertFalse(keep(v, f, seam[:1], p[:0], org).any())

    def test_shared_probes_cast_once_and_protect_all_owners(self):
        from unittest.mock import patch
        facet = self.tile[:, [0, 2, 3]]
        twins = np.vstack([facet, facet[:, ::-1]])
        origins = np.array([[0., 0., 0.], [.1, 0., 0.]])
        # A backstop covering the entire patch. The only miss is on a
        # shared corner in the first view, so the other six probes must
        # still run at the second camera and at the centre.
        with patch.object(parallax.detail, 'scene') as scene:
            def cast(rays, nthreads):
                hit = np.ones(len(rays.numpy()))
                if len(hit) == 7:
                    hit[0] = np.inf
                return {'t_hit': parallax.o3d.core.Tensor(hit)}
            scene.return_value.cast_rays.side_effect = cast
            keep = parallax.protected_edges(facet[0], np.array([[0, 1, 2]]), twins, twins[:0], origins)
            self.assertEqual(keep.tolist(), [True, True])
            calls = scene.return_value.cast_rays.call_args_list
            self.assertEqual([len(c.args[0].numpy()) for c in calls], [7, 6, 6])

    def test_budget_and_empty_sweep_fall_back(self):
        v = self.tile[0]
        f = np.array([[0, 1, 2]], dtype='u4')
        self.assertIsNone(parallax.refine([], (v, f), (v, f), 500000, None))
        self.assertIsNone(parallax.refine([], (v, f[:0]), (v, f), 1, None))
        self.assertIsNone(parallax.refine([], (v, f[:0]), (v, f), 500000, None))

    def test_registered_return_must_support_every_new_uncoloured_corner(self):
        from scipy.spatial import cKDTree
        near = np.array([[[-.25, -.25, -1.], [-.25, .25, -1.], [.25, -.25, -1.]]])
        far = near.copy()
        far[0, 2, 2] = -1.08
        extra = np.vstack((near, far))
        with TemporaryDirectory() as temp:
            path = Path(temp)
            depth = np.full((4, 4), 1000, dtype='<u2')
            depth.tofile(path / '0.u16')
            group = [(path, [(4, 4, 2, 2, 2, 2, np.eye(4))])]
            rgb = cKDTree([[0., 0., -2.]])
            np.testing.assert_array_equal(parallax.supported_tiles(extra, rgb, group), near)
            rgb = cKDTree([far[0, 2]])
            np.testing.assert_array_equal(parallax.supported_tiles(extra, rgb, group), extra)
            depth[1, 1] = 0
            depth.tofile(path / '0.u16')
            self.assertFalse(len(parallax.supported_tiles(extra, rgb, group)))

    def test_equal_hit_counts_cannot_hide_a_new_hole(self):
        from unittest.mock import patch
        import open3d_completion as completion
        def hits(_folder, _frames, which, _faces, *, coverage, masks):
            coverage.append(2)
            masks.append(np.array([True, True, False] if which == 0 else [True, False, True]))
            return (2, 1, 1) if which == 0 else (2, 2, 0)
        with patch.object(completion.detail, 'first_hits', side_effect=hits):
            self.assertFalse(completion.valid_gain(None, [0], 0, None, 1, None, preserve_samples=True))

    def test_large_backdrop_matches_first_hits_even_at_the_camera(self):
        from unittest.mock import patch

        # A finite backdrop with probes both inside and outside its edges.
        grid = np.linspace(-.45, .45, 21)
        centres = np.array([[x, y, 0.] for x in grid for y in grid])
        cells = self.tile[:, [0, 1, 2]] + centres[:, None]
        v = self.tile[0] * [100, 100, 2]
        f = np.array([[0, 1, 2], [1, 3, 2]])
        actual = parallax.detail.scene(v, f)
        methods = []

        class Trace:
            def compute_distance(self, rays, nthreads):
                return actual.compute_distance(rays, nthreads=nthreads)

            def cast_rays(self, rays, nthreads):
                methods.append('first')
                return actual.cast_rays(rays, nthreads=nthreads)

            def test_occlusions(self, rays, nthreads):
                methods.append('any')
                mask = actual.test_occlusions(rays, nthreads=nthreads)
                first = actual.cast_rays(rays, nthreads=nthreads)['t_hit'].numpy()
                np.testing.assert_array_equal(mask.numpy(), np.isfinite(first) & (first > 0))
                return mask

        with patch.object(parallax.detail, 'scene', return_value=Trace()):
            cameras = np.array([[-.05, 0., 0.], [.05, 0., 0.]])
            keep = parallax.protected_edges(v, f, cells, cells[:0], cameras)
            self.assertTrue(keep.any() and not keep.all())
            self.assertEqual(methods, ['any'] * 3)
            methods.clear()
            cameras[0, 2] = -2.
            parallax.protected_edges(v, f, cells, cells[:0], cameras)
            self.assertEqual(methods[0], 'first')

    def test_batched_backdrop_keeps_shared_probes_until_all_faces_are_protected(self):
        # Two faces per square deliberately share edge probes. Compare the
        # batched masks to an independent traversal from every eye.
        rng = np.random.default_rng(28713)
        v = self.tile[0] * [110, 110, 2]
        f = np.array([[0, 1, 2], [1, 3, 2]])
        mesh = parallax.detail.scene(v, f)
        cells = self.tile + rng.uniform([-.35, -.35, -.02], [.35, .35, .02], (750, 1, 3))
        q = cells[:, [0, 1, 2, 1, 3, 2]].reshape(-1, 3, 3)
        mid = (q + np.roll(q, 1, axis=1)) * .5
        pts = np.concatenate((q, mid, q.mean(1, keepdims=True)), axis=1)
        points, reverse = np.unique(pts.reshape(-1, 3), axis=0, return_inverse=True)
        path = rng.uniform([-.1, -.1, -.01], [.1, .1, .01], (27, 3))
        missing = np.zeros(len(points), bool)
        for eye in path:
            rays = np.column_stack((np.broadcast_to(eye, points.shape), points - eye))
            hits = mesh.cast_rays(parallax.o3d.core.Tensor(rays.astype('f4')), nthreads=1)
            missing |= ~np.isfinite(hits['t_hit'].numpy())
        reference = missing[reverse].reshape(-1, 7).any(1)
        self.assertTrue(reference.any() and not reference.all())
        actual = parallax._backdrop_misses(mesh, points, reverse, path)
        np.testing.assert_array_equal(actual[reverse].reshape(-1, 7).any(1), reference)

    def test_parallel_vote_slices_preserve_origin_groups_and_output_order(self):
        from unittest.mock import patch
        rng = np.random.default_rng(890)
        points = rng.uniform([-.7, -.5, -1.2], [.7, .5, -.8], (131075, 3))
        views = self.views(*np.linspace(.9, 1.1, 9))
        # The same origin must never count twice, even with a contradiction.
        views.append((np.full((6, 8), 1.2), *views[0][1:]))
        with patch.object(parallax.detail, 'RAY_THREADS', 1):
            expected = parallax._votes(points, views)
        for cap in (2, 4):
            with patch.object(parallax.detail, 'RAY_THREADS', cap):
                actual = parallax._votes(points, views)
            for count, reference in zip(actual, expected):
                np.testing.assert_array_equal(count, reference)

    def test_virtual_probe_consensus_counts_views_and_vetoes_full_holes(self):
        # A face has seven probes. Some are shared, and the failure at eye
        # 32 is in the last partial batch after alternating the path ends.
        class Backdrop:
            def test_occlusions(self, rays, **_):
                a = rays.numpy()
                eye = a[..., 1]
                probe = a[..., 3]
                partial = ((eye == 0) | (eye == 64)) & (probe < 4)
                extra = (eye == 32) & (probe == 7)
                entire = (eye == 1) & (probe >= 14) & (probe < 21)
                return parallax.o3d.core.Tensor(~(partial | extra | entire))

        pts = np.zeros((28, 3))
        pts[:, 0] = np.arange(len(pts))
        faces = np.arange(28).reshape(4, 7)
        faces[1, 1] = 0
        eyes = np.zeros((65, 3))
        eyes[:, 1] = np.arange(len(eyes))
        veto = np.empty(4, bool)
        missed = parallax._backdrop_misses(Backdrop(), pts, faces, eyes, veto_by_face=veto)
        np.testing.assert_array_equal(missed[faces].any(1), [True, True, True, False])
        np.testing.assert_array_equal(veto, [False, True, True, False])

    def test_partial_visibility_matches_unbatched_vote_per_eye(self):
        # Many faces share probes. One vote per eye must survive
        # partial final batches, including a full miss by the last eye.
        rng = np.random.default_rng(1654)
        points = np.zeros((860, 3))
        points[:, 0] = np.arange(len(points))
        faces = rng.integers(0, len(points), size=(500, 7))

        class Backdrop:
            def test_occlusions(self, rays, **_):
                packed = rays.numpy()
                eye = packed[..., 1].astype(int)
                probe = packed[..., 3].astype(int)
                return parallax.o3d.core.Tensor(~failures[eye, probe])

        for count, cap in [(65, 4), (96, 2), (131, 4)]:
            eyes = np.zeros((count, 3))
            eyes[:, 1] = np.arange(count)
            failures = rng.random((count, len(points))) < .004
            failures[:, faces[0]] = False
            failures[count // 2, faces[0]] = True
            failures[:, faces[1]] = False
            failures[0, faces[1, :6]] = True
            missed = failures[:, faces]
            partial = missed.any(axis=2).sum(axis=0)
            expected = missed.all(axis=2).any(axis=0) | (partial > min(cap, (count - 1) // 32))
            veto = np.empty(len(faces), bool)
            result = parallax._backdrop_misses(Backdrop(), points, faces.ravel(), eyes,
                                                veto_by_face=veto, max_partial=cap)
            np.testing.assert_array_equal(veto, expected)
            np.testing.assert_array_equal(result[faces].any(axis=1), partial > 0)

    def test_small_walk_cannot_request_an_alternate_backdrop(self):
        q = self.tile[0, :3]
        cells = np.tile(q, (300, 1, 1))
        cells[:, :, 0] += np.arange(len(cells))[:, None] * .00217
        origins = np.zeros((63, 3))
        origins[:, 0] = np.arange(len(origins)) * .01
        optional = []
        keep = parallax.protected_edges(q * 1.5, np.array([[0, 1, 2]]), cells,
                                        cells[:0], origins, consensus=optional)
        self.assertEqual(optional, [])
        self.assertTrue(keep.all())
