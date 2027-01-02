"""Calibration, visibility, topology and resource caps for measured upward seams."""

import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
try:
    import open3d_ceiling as ceiling
except ModuleNotFoundError as exc:
    if exc.name != 'open3d':
        raise
    ceiling = None


@unittest.skipIf(ceiling is None, 'Run with scripts/requirements-open3d.txt')
class CeilingSeamTests(unittest.TestCase):
    def setUp(self):
        self.cache = TemporaryDirectory()
        self.addCleanup(self.cache.cleanup)
        self.folder = Path(self.cache.name)
        pose = np.eye(4)
        pose[1:3, 1:3] = [[0., -1.], [1., 0.]]
        second = pose.copy()
        second[0, 3] = .125
        self.frames = [[16, 16, 16., 16., 8.5, 8.5, p] for p in (pose, second)]
        for i in range(2):
            np.full((16, 16), 1000, dtype='<u2').tofile(self.folder / f'{i}.u16')
        self.origins = np.array([p[:3, 3] for p in (pose, second)])
        self.points = np.array([[0., 1., 0.], [.04, 1., 0.], [0., 1., .04], [.03, 1., .04]])
        self.normals = np.tile([0., 1., 0.], (4, 1))
        self.views = np.array([0, 0, 1, 1])
        self.base = self.points + [0., .2, 0.]
        self.faces = np.array([[0, 1, 2]])
        self.support = ceiling.detail.cKDTree(self.points)

    def seams(self, *, detail_pass=False):
        mesh = ceiling.detail.scene(self.base, self.faces)
        candidates = np.array([[0, 1, 2], [0, 2, 1], [0, 1, 3]])
        with patch.object(ceiling, 'candidates', return_value=candidates):
            return ceiling.seam_faces(self.points, self.normals, self.views, self.origins,
                                      self.support, mesh, self.folder, self.frames, detail_pass=detail_pass)

    def test_staged_triangulation_still_measures_the_updated_surface(self):
        data = self.points, self.normals, self.views
        with patch.object(ceiling, 'samples', return_value=data), \
             patch.object(ceiling, 'candidates', return_value=self.faces) as build:
            prepared = ceiling.prepare_ceiling(self.folder, self.frames, self.support)
            _, first = ceiling.repair_ceiling(self.folder, self.frames, self.support,
                                              self.base, self.faces, prepared=prepared)
            self.assertEqual(len(first), 2)
            # The proposal now overlaps an existing surface. Recheck visibility.
            _, second = ceiling.repair_ceiling(self.folder, self.frames, self.support,
                                               self.points, self.faces, prepared=prepared, detail_pass=True)
            self.assertIs(second, self.faces)
            self.assertEqual(build.call_count, 1)

    def test_detail_pass_requires_visibility_at_every_corner_of_a_curved_seam(self):
        self.normals[0] = [np.sqrt(.51), .7, 0.]
        self.assertFalse(self.seams().size)
        self.assertEqual(len(self.seams(detail_pass=True)), 1)
        self.frames[0][2] = self.frames[0][3] = 150.
        depth = np.full((16, 16), 1000, dtype='<u2')
        depth[8, 14] = 1150
        depth.tofile(self.folder / '0.u16')
        self.assertFalse(self.seams(detail_pass=True).size)

    def test_detail_pass_cannot_relax_support_range_or_camera_separation(self):
        self.origins[1, 0] = .1
        self.assertFalse(self.seams(detail_pass=True).size)
        self.origins[1, 0] = .125
        self.support = ceiling.detail.cKDTree(self.base)
        self.assertFalse(self.seams(detail_pass=True).size)
        self.support = ceiling.detail.cKDTree(self.points)
        self.normals[0] *= -1.
        self.assertFalse(self.seams(detail_pass=True).size)
        self.normals[0] *= -1.
        self.points[1, 0] = .10
        self.assertFalse(self.seams(detail_pass=True).size)

    def test_separated_sources_and_winding_protect_the_same_edge(self):
        result = self.seams()
        self.assertEqual(len(result), 1)
        a, b, c = self.points[result[0]]
        self.assertLess(np.cross(b - a, c - a)[1], 0.)
        self.origins[1, 0] = .119
        self.assertEqual(len(self.seams()), 0)

    def test_veto_from_an_independent_view_and_support_distance(self):
        np.full((16, 16), 1100, dtype='<u2').tofile(self.folder / '1.u16')
        self.assertEqual(len(self.seams()), 0)
        np.full((16, 16), 1000, dtype='<u2').tofile(self.folder / '1.u16')
        self.support = ceiling.detail.cKDTree(self.base)
        self.assertEqual(len(self.seams()), 0)

    def test_opposing_surfaces_do_not_share_a_seam(self):
        self.normals[0] *= -1
        self.assertFalse(self.seams().size)

    def test_rejects_long_or_sharply_folded_seams(self):
        self.normals[0] = [0., 0., 1.]
        self.assertEqual(len(self.seams()), 0)
        self.normals[0] = [0., 1., 0.]
        self.points[1, 0] = .10
        self.assertEqual(len(self.seams()), 0)

    def test_degenerate_tiling_and_insufficient_frames_keep_existing_mesh(self):
        self.assertEqual(len(ceiling.candidates(self.points)), 0)
        p, f = ceiling.repair_ceiling(self.folder, self.frames[:1], self.support,
                                      self.base, self.faces)
        self.assertIs(p, self.base)
        self.assertIs(f, self.faces)

    def test_budget_limit_bounds_sparse_cloud_and_rejects_duplicate_origins(self):
        spread = np.arange(513)[:, None] * np.ones((1, 3))
        with patch.object(ceiling, 'Delaunay', side_effect=AssertionError('unbounded')):
            self.assertFalse(ceiling.candidates(spread).size)
        self.origins[1] = self.origins[0]
        self.assertFalse(self.seams().size)

    def test_tiled_faces_keep_lexicographic_order_across_worker_counts(self):
        # Eight separated tiles with the same local tetrahedron. Feed the
        # faces in reverse order and twice to check both sort and dedup.
        block = np.tile(np.array([[.01, .01, .01], [.01, .01, .04],
                                  [.01, .04, .01], [.04, .01, .01]]), (256, 1))
        offsets = np.arange(8) * len(block)
        cloud = np.vstack([block + [.36 * i, 0, 0] for i in range(8)])
        local = np.array([[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]])
        expected = np.vstack([local + i for i in offsets])
        with patch.object(ceiling, 'Delaunay') as build:
            build.return_value.simplices = np.array([[3, 2, 1, 0], [0, 1, 2, 3]])
            for workers in (1, 4):
                with patch.object(ceiling.detail, 'RAY_THREADS', workers):
                    np.testing.assert_array_equal(ceiling.candidates(cloud), expected)
            # A duplicate-heavy proposal must still exhaust the original
            # pre-deduplication face budget even with parallel tiles.
            build.return_value.simplices = np.tile([0, 1, 2, 3], (10241, 1))
            self.assertFalse(ceiling.candidates(cloud).size)

    def test_center_visibility_alone_cannot_override_a_conflicting_edge(self):
        # Give the camera enough magnification to distinguish a midpoint
        # from the centre of a small measured triangle.
        self.frames[0][2] = self.frames[0][3] = 200.
        depth = np.full((16, 16), 1000, dtype='<u2')
        depth[8, 12] = 1150
        depth.tofile(self.folder / '0.u16')
        self.assertFalse(self.seams().size)

    def test_distinct_camera_sample_projection_and_normal_direction(self):
        # The reference pixel is [8,8]. A calibrated 12.5 cm
        # offset contributes an extra strip of supported samples.
        pts = np.array([[x, 1., z] for x in np.arange(-.5, .53, .0625)
                       for z in np.arange(-.5, .53, .0625)])
        p, normals, ids = ceiling.samples(self.folder, self.frames, ceiling.detail.cKDTree(pts))
        self.assertEqual(set(ids), {0, 1})
        self.assertTrue((p[:, 1] == 1).all())
        self.assertTrue((normals[:, 1] == 1).all())

    def test_real_tiled_seams_connect_distinct_cameras(self):
        # Noncoplanar measurements near a tile border generate a real tetrahedron.
        self.points[:, 0] += .1
        self.points[-1, 1] += .001
        self.support = ceiling.detail.cKDTree(self.points)
        seams = ceiling.seam_faces(self.points, self.normals, self.views, self.origins,
                                   self.support, ceiling.detail.scene(self.base, self.faces),
                                   self.folder, self.frames)
        self.assertGreater(len(seams), 0)
        for face in seams:
            self.assertEqual(len(set(self.views[face])), 2)

    def test_independent_and_coplanar_support(self):
        first = np.eye(4)
        other = first.copy()
        other[0, 3] = .12
        tile = np.array([[[-.01, -.01, 1.], [.01, -.01, 1.], [-.01, .01, 1.], [.01, .01, 1.]]])

        def accepted(observed, conflict=False):
            clear = np.ones(9, bool)
            clear[-1] = not conflict
            with patch.object(ceiling, 'clear_sightlines', return_value=clear):
                return ceiling.corroborated_tiles(None, [[first], [other]], 0, tile,
                                                  {1: ceiling.detail.cKDTree(observed)})[0]

        self.assertTrue(accepted([[0., 0., 1.]]))
        self.assertFalse(accepted([[0., 0., 1.]], True))
        self.assertFalse(accepted([[0., .06, 1.]]))
        aligned = np.array([[0., .06, 1.], [0., .07, 1.], [.01, .08, 1.]])
        self.assertTrue(accepted(aligned))
        self.assertFalse(accepted(aligned + [0., 0., .03]))
        other[0, 3] = .11
        self.assertFalse(accepted([[0., 0., 1.]]))

    def test_steep_gap_recovery_requires_a_confirming_camera(self):
        with TemporaryDirectory() as storage:
            folder = Path(storage)
            pose = np.eye(4)
            pose[1:3, 1:3] = [[0., -1.], [1., 0.]]
            other = pose.copy()
            other[0, 3] = .15
            frames = [[64, 64, 240., 240., 32., 32., t] for t in (pose, other)]
            depth = np.full((64, 64), 1000, dtype='<u2')
            depth.tofile(folder / '0.u16')
            depth.tofile(folder / '1.u16')
            x, z = np.mgrid[-.15:.30:.02, -.15:.15:.02]
            cloud = np.column_stack([x.ravel(), np.ones(x.size), z.ravel()])
            support = ceiling.detail.cKDTree(cloud)
            v = np.array([[-1., 1.5, -1.], [1., 1.5, -1.], [0., 1.5, 1.]])
            faces = np.array([[0, 1, 2]])

            def patch_count():
                _, result = ceiling.detail.foreground_patches(
                    folder, frames, support, v, faces, 13, seam_test=ceiling.corroborated_tiles)
                return len(result)

            self.assertEqual(patch_count(), 13)
            other[0, 3] = 0.
            self.assertEqual(patch_count(), 1)
            other[0, 3] = .15
            depth.fill(1250)
            depth.tofile(folder / '1.u16')
            self.assertEqual(patch_count(), 1)

    def test_detail_vetoes_long_isolated_chords_over_already_measured_surfaces(self):
        # The longest edge is ~57 mm. Both cameras already see a nearby
        # layer behind this floating triangle in all four directions.
        def check(height):
            wall = np.array([[-.25, height, -.25], [.5, height, -.25], [-.25, height, .5]])
            mesh = ceiling.detail.scene(wall, self.faces)
            return ceiling.visible_seams(mesh, self.points, self.faces, self.views, self.origins)

        self.assertEqual(len(check(1.015)), 0)
        np.testing.assert_equal(check(1.2), self.faces)
        np.testing.assert_equal(check(.99), self.faces)

    def test_missing_return_or_connected_edge_cannot_veto_seam(self):
        wall = np.array([[-.25, 1.015, -.25], [.5, 1.015, -.25], [-.25, 1.015, .5]])
        mesh = ceiling.detail.scene(wall, self.faces)
        faces = np.array([[0, 1, 2], [2, 1, 3]])
        keep = ceiling.visible_seams(mesh, self.points, faces, self.views, self.origins)
        np.testing.assert_equal(keep, faces)
        gap = ceiling.detail.scene(wall + [1., 0., 0.], self.faces)
        keep = ceiling.visible_seams(gap, self.points, self.faces, self.views, self.origins)
        np.testing.assert_equal(keep, self.faces)
