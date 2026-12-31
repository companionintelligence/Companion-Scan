"""Reprojection and topology checks for the optional CPU worker."""

import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
try:
    import open3d_detail as geometry
except ModuleNotFoundError as exc:
    if exc.name != "open3d":
        raise
    geometry = None


@unittest.skipIf(geometry is None, "Run with scripts/requirements-open3d.txt")
class SurfaceCorrection(unittest.TestCase):
    def test_half_cell_limit_and_triangle_collapse(self):
        points = np.array(
            [
                [0.0, 0.0, 0.0],
                [0.04, 0.0, 0.0],
                [0.0, 0.04, 0.0],
                [1.0, 0.0, 0.0],
                [1.01, 0.0, 0.0],
                [1.0, 0.01, 0.0],
            ]
        )
        sample = np.vstack((points[:3] + [0.0, 0.0, 0.04], points[3]))
        support = geometry.cKDTree(sample)
        faces = np.array([[0, 1, 2], [3, 4, 5]])
        before = points.copy()
        result = geometry.refine_surface(points, faces, support, 0.032, support.query(points)[1])
        np.testing.assert_array_equal(before, points)
        np.testing.assert_allclose(result[:3], points[:3] + [0.0, 0.0, 0.016])
        # These three vertices share one observed sample. Snapping all
        # three would zero the triangle's area, so retain their positions.
        np.testing.assert_allclose(result[3:], points[3:])

    def test_rejects_coverage_loss_even_with_more_correct_hits(self):
        def accepts(a, b):
            return geometry.improves(
                geometry.first_hits(folder, frames, a, faces),
                geometry.first_hits(folder, frames, b, faces),
            )

        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            frames = [[16, 16, 16, 16, 8, 8, np.eye(4)]]
            depth = np.full((16, 16), 1000, dtype="<u2")
            depth.tofile(folder / "0.u16")
            correct = np.array(
                [[-1.0, -1.0, -1.0], [1.0, -1.0, -1.0], [1.0, 1.0, -1.0], [-1.0, 1.0, -1.0]]
            )
            faces = np.array([[0, 1, 2], [0, 2, 3]])
            wrong = correct + [0.0, 0.0, -0.12]
            partial = correct + [0.95, 0.0, 0.0]
            self.assertTrue(accepts(wrong, correct))
            self.assertFalse(accepts(wrong, partial))
            self.assertFalse(accepts(correct, wrong))
            depth.fill(0)
            depth.tofile(folder / "0.u16")
            self.assertFalse(accepts(wrong, correct))


@unittest.skipIf(geometry is None, "Run with scripts/requirements-open3d.txt")
class TrimTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.depth = np.full((17, 17), 1000, dtype="<u2")
        self.depth[:, 8:] = 1500
        self.depth.tofile(self.folder / "0.u16")
        self.pose = [[1.0, 0, 0, 0], [0, 0, 1, 2], [0, -1, 0, 0], [0, 0, 0, 1]]
        self.frame = [17, 17, 128, 128, 8.5, 8.5, self.pose]
        self.v = np.array([[-2 / 128, 1.0, -2 / 128], [0, 1.0, -2 / 128], [-2 / 128, 1.0, 0]])
        self.f = np.array([[0, 1, 2]])
        self.tree = geometry.cKDTree(self.v)

    def test_only_moves_exposed_vertex(self):
        t = geometry.trim_foreground(self.folder, [self.frame], self.tree, self.v, self.f)
        np.testing.assert_array_equal(t[[0, 2]], self.v[[0, 2]])
        np.testing.assert_array_equal(t[1], [-1 / 128, 1.0, -2 / 128])

    def test_conflicting_measurement_prevents_move(self):
        np.full((17, 17), 1000, dtype="<u2").tofile(self.folder / "1.u16")
        t = geometry.trim_foreground(self.folder, [self.frame] * 2, self.tree, self.v, self.f)
        np.testing.assert_array_equal(t, self.v)

    def test_does_not_collapse_face_onto_edge(self):
        self.v[[0, 2], 0] = -1 / 128
        t = geometry.trim_foreground(self.folder, [self.frame], self.tree, self.v, self.f)
        self.assertGreater(t[1, 0], -1 / 128)
        self.assertLess(t[1, 0], 0)

    def test_two_independent_safe_transforms_must_not_flip_original_face(self):
        self.v[[0, 2], 0] = -0.01
        self.v[[0, 2], 1] = 1.015
        original = self.v.copy()
        original[1, 1] = 1.019

        def normal(v):
            return np.cross(v[1] - v[0], v[2] - v[0])

        # A full move stays on the refined side but crosses the original plane.
        unguarded = geometry.trim_foreground(self.folder, [self.frame], self.tree, self.v, self.f)
        self.assertGreater(normal(unguarded) @ normal(self.v), 0)
        self.assertLess(normal(unguarded) @ normal(original), 0)
        guarded = geometry.trim_foreground(self.folder, [self.frame], self.tree, self.v, self.f, original)
        self.assertGreater(normal(guarded) @ normal(original), 0)
        self.assertGreater(normal(guarded) @ normal(self.v), 0)


@unittest.skipIf(geometry is None, "Run with scripts/requirements-open3d.txt")
class ForegroundTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.v = np.eye(3)
        self.faces = np.array([[0, 1, 2]])
        self.depth = np.full((17, 17), 1000, dtype="<u2")
        self.pose = np.array([[1.0, 0, 0, 0], [0, 0, 1, 2], [0, -1, 0, 0], [0, 0, 0, 1]])

    def run_patch(self, offset=0, budget=500000, repeats=1, second=True):
        self.depth.tofile(self.folder / "0.u16")
        h, w = self.depth.shape
        frame = [w, h, 128, 128, 8.5, 8.5, self.pose.tolist()]
        y, x = np.nonzero(self.depth)
        z = self.depth[y, x] * 0.001
        support = geometry.cKDTree(
            np.column_stack([(x - 8) * z / 128, 2 - z + offset, (y - 8) * z / 128])
        )
        frames = [frame] * repeats
        for i in range(1, repeats):
            self.depth.tofile(self.folder / f"{i}.u16")
        if second:
            pose = self.pose.copy()
            pose[1, 3] += 0.125
            frames.append([w, h, 144, 144, 8.5, 8.5, pose.tolist()])
            np.where(self.depth, self.depth + 125, 0).astype("<u2").tofile(self.folder / f"{repeats}.u16")
        a, b = geometry.foreground_patches(self.folder, frames, support, self.v, self.faces, budget)
        np.testing.assert_array_equal(a[:3], self.v)
        np.testing.assert_array_equal(b[:1], self.faces)
        self.assertTrue((b[1:] >= 3).all() and (b[1:] < len(a)).all())
        self.assertTrue((support.query(a[3:])[0] <= 0.055).all())
        return a, b[1:]

    def test_stationary_views_cannot_establish_or_repeat_detail(self):
        self.assertEqual(len(self.run_patch(repeats=4, second=False)[1]), 0)
        a, b = self.run_patch()
        aa, bb = self.run_patch(repeats=4)
        np.testing.assert_array_equal(a, aa)
        np.testing.assert_array_equal(b, bb)

    def test_valid_patch_faces_camera(self):
        a, b = self.run_patch()
        self.assertTrue(len(b))
        p, q, r = a[b].transpose(1, 0, 2)
        self.assertTrue((np.cross(q - p, r - p)[:, 1] > 0).all())
        self.assertTrue((a[3:, 1] == 1).all())

    def test_hole_inside_quad(self):
        self.depth[2, 2] = 0
        a, b = self.run_patch()
        self.assertTrue(len(b))
        pixel = a[b][:, :, [0, 2]] * 128 + 8
        self.assertFalse(((pixel.min(axis=1) <= 2) & (pixel.max(axis=1) >= 2)).all(axis=1).any())

    def test_no_bridging_across_foreground_edge(self):
        self.depth[:, 8:] = 750
        a, b = self.run_patch()
        self.assertTrue(len(b))
        self.assertTrue((np.ptp(a[b, 1], axis=1) == 0).all())

    def test_reject_unsupported_and_horizontal_views(self):
        self.assertEqual(len(self.run_patch(offset=0.06)[1]), 0)
        self.pose = np.eye(4)
        self.assertEqual(len(self.run_patch()[1]), 0)

    def test_only_whole_quads_fit_budget(self):
        self.assertEqual(len(self.run_patch(budget=4)[1]), 2)
        self.assertEqual(len(self.run_patch(budget=2)[1]), 0)

    def test_free_space_veto_and_independent_support(self):
        # A nearer observation is an occluder. A farther observation
        # exposes free space through the proposed patch and vetoes it.
        pose = np.eye(4)
        frame = [17, 17, 16, 16, 8.5, 8.5, pose]
        other = pose.copy()
        second = [*frame[:-1], other]
        xyz = np.array([[0.0, 0.0, -1.5]])

        def accepts(mm, near=False):
            np.full((17, 17), mm, dtype="<u2").tofile(self.folder / "1.u16")
            return geometry.consistent_cells(self.folder, [frame, second], 0, xyz, np.array([near]))[0]

        self.assertFalse(accepts(1500))
        other[0, 3] = 0.2
        self.assertTrue(accepts(1500))
        self.assertFalse(accepts(0))
        self.assertFalse(accepts(500))
        self.assertFalse(accepts(500, near=True))
        self.assertFalse(accepts(2000, near=True))


@unittest.skipIf(geometry is None, "Run with scripts/requirements-open3d.txt")
class EdgeEvidenceTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        pose = np.array([[1., 0, 0, 0], [0, 0, 1, 2], [0, -1, 0, 0], [0, 0, 0, 1]])
        second = pose.copy()
        second[1, 3] += 0.125
        self.frames = [[17, 17, 128, 128, 8.5, 8.5, pose], [17, 17, 144, 144, 8.5, 8.5, second]]
        self.centre = np.array([[0., 1., 0.]])
        self.normal = np.array([[0., 1., 0.]])
        np.full((17, 17), 1000, dtype="<u2").tofile(self.folder / "0.u16")

    def accepted(self, adjacent=1125, count=3, direct=0):
        depth = np.zeros((17, 17), dtype="<u2")
        # 4 pixels from the centre = 31.25 mm away. Beyond the old 2 cm support.
        depth[7:7+count, 12] = adjacent
        depth[8, 8] = direct
        depth.tofile(self.folder / "1.u16")
        trees = geometry.edge_samples(self.folder, self.frames)
        return geometry.consistent_cells(
            self.folder, self.frames, 0, self.centre, np.array([True]), self.normal, trees
        )[0]

    def test_occluded_edge_requires_independent_neighbours(self):
        self.assertTrue(self.accepted(direct=700))
        self.assertFalse(self.accepted(count=2))
        self.assertFalse(self.accepted(adjacent=1095))  # 30 mm off the source plane
        self.frames[1][-1] = self.frames[0][-1]
        self.assertFalse(self.accepted(adjacent=1000))

    def test_free_space_vetoes_even_coplanar_neighbours(self):
        self.assertTrue(self.accepted())
        self.assertFalse(self.accepted(direct=1300))

    def test_single_origin_and_empty_tree_cannot_supply_support(self):
        self.assertFalse(self.accepted(count=0))
        self.assertFalse(self.accepted(adjacent=0))

    def test_depth_sample_cap(self):
        self.frames[0][:2] = [1024, 1024]
        np.full((1024, 1024), 1000, dtype="<u2").tofile(self.folder / "0.u16")
        trees = geometry.edge_samples(self.folder, self.frames[:1])
        self.assertLessEqual(trees[0].n, 45000)


@unittest.skipIf(geometry is None, "Run with scripts/requirements-open3d.txt")
class PatchViewTests(unittest.TestCase):
    @staticmethod
    def pose(angle):
        c, s = np.cos(np.radians(angle)), np.sin(np.radians(angle))
        return np.array([[1., 0, 0, 0], [0, c, -s, 0], [0, s, c, 0], [0, 0, 0, 1]])

    def test_angles_and_extra_work_are_bounded(self):
        for n, extra in ((256, 18), (1024, 5)):
            frames = [[n, n, n, n, n/2, n/2, self.pose(d)]
                      for d in ([0] + [55] * 35 + [75] * 12)]
            views = geometry.patch_views(frames)
            self.assertEqual(views[:12], geometry.steep_views(frames))
            self.assertEqual(len(views), 12 + extra)
            self.assertNotIn(0, views)
            self.assertEqual(len(set(views)), len(views))

    def test_oblique_patch_has_independent_support_and_free_space_veto(self):
        pose = self.pose(-55)
        other = pose.copy()
        other[:3, 3] += pose[:3, 2] * .125
        first = [17, 17, 128, 128, 8.5, 8.5, pose]
        second = [17, 17, 144, 144, 8.5, 8.5, other]
        # Only a steep frame outside the patch should leave recovery enabled.
        unrelated = [17, 17, 128, 128, 8.5, 8.5, self.pose(90)]
        y, x = np.indices((17, 17))
        local = np.column_stack([(x.ravel() - 8) / 128, (8 - y.ravel()) / 128, -np.ones(x.size)])
        tree = geometry.cKDTree(local @ pose[:3, :3].T)
        v = np.array([[2., 0, 0], [3., 0, 0], [2., 1, 0]])
        f = np.array([[0, 1, 2]])
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            def count(mm, conflict):
                for i, value in enumerate((0, 1000, mm, conflict)):
                    np.full((17, 17), value, dtype="<u2").tofile(folder / f"{i}.u16")
                frames = [unrelated, first, second, first]
                _, tris = geometry.foreground_patches(folder, frames, tree, v, f, 500000)
                return len(tris) - 1

            self.assertGreater(count(1125, 0), 0)
            self.assertEqual(count(0, 0), 0)
            self.assertEqual(count(1125, 1600), 0)

    def test_edge_support_cannot_override_visibility(self):
        pose = self.pose(-55)
        centre = -pose[:3, 2]
        other = pose.copy()
        other[:3, 3] += pose[:3, 2] * .125
        third = pose.copy()
        third[:3, 3] += pose[:3, 2] * .150
        frames = [[17, 17, 128, 128, 8.5, 8.5, p] for p in (pose, other, third)]
        samples = centre + np.array([[-.01, 0, 0], [0., 0, 0], [.01, 0, 0]])
        trees = {1: geometry.cKDTree(samples)}
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            def accepted(mm):
                for i, value in ((1, 0), (2, mm)):
                    np.full((17, 17), value, dtype="<u2").tofile(folder / f"{i}.u16")
                return geometry.consistent_cells(
                    folder, frames, 0, centre[None], np.array([True]), centre[None], trees
                )[0]

            self.assertTrue(accepted(0))
            self.assertFalse(accepted(1700))


@unittest.skipIf(geometry is None, "Run with scripts/requirements-open3d.txt")
class ExtendedPatchTests(unittest.TestCase):
    def test_sweep_depth_limit_and_independent_evidence(self):
        pose = np.array([[1., 0, 0, 0], [0, 0, 1, 2], [0, -1, 0, 0], [0, 0, 0, 1]])
        other = pose.copy()
        other[1, 3] += .125
        y, x = np.indices((17, 17))
        v = np.array([[2., 0, 0], [3., 0, 0], [2., 1, 0]])
        f = np.array([[0, 1, 2]])
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)

            def count(mm, second):
                z = mm / 1000.
                xyz = np.column_stack([(x.ravel()-8) * z/256, np.full(x.size, 2-z), (y.ravel()-8) * z/256])
                tree = geometry.cKDTree(xyz)
                views = [(pose, 256, mm), (other, 256 * (mm+125)/mm, second)]
                frames = []
                for i, (p, focal, depth) in enumerate(views):
                    np.full((17, 17), depth, dtype="<u2").tofile(folder/f"{i}.u16")
                    frames.append([17, 17, focal, focal, 8.5, 8.5, p])
                _, tris = geometry.foreground_patches(folder, frames, tree, v, f, 500000)
                return len(tris) - 1

            self.assertGreater(count(2200, 2325), 0)
            self.assertEqual(count(2250, 2375), 0)
            self.assertEqual(count(2200, 0), 0)
            self.assertEqual(count(2200, 2500), 0)


@unittest.skipIf(geometry is None, "Run with scripts/requirements-open3d.txt")
class DenseDetailTests(unittest.TestCase):
    def setUp(self):
        self.vertices = np.array([[.01, -.008, -.808], [.01, .008, -.808], [.01, 0, -.792]])
        self.faces = np.array([[0, 1, 2]])
        self.samples = np.array([[0, x*.02, -.8 + y*.02] for x in (-1, 0, 1)
                                 for y in (-1, 0, 1) if x or y])
        self.pose = np.array([[1, 0, 0, 0], [0, 0, 1, 0], [0, -1, 0, 0], [0, 0, 0, 1.]])
        self.frames = [[16, 16, 16, 16, 8., 8., self.pose]]

    def correct(self, samples):
        return geometry.refine_silhouettes(
            self.frames, geometry.cKDTree(samples), self.vertices, self.faces, self.vertices)

    def test_moves_only_along_a_measured_side_plane(self):
        result = self.correct(self.samples)
        np.testing.assert_allclose(result[:, 0], 0, atol=1e-7)
        np.testing.assert_allclose(result[:, 1:], self.vertices[:, 1:])
        self.assertTrue(np.all(self.vertices[:, 0] == .01))

    def test_rejects_weak_or_inappropriate_support(self):
        collinear = self.samples.copy()
        collinear[:, 1] = 0
        scattered = self.samples.copy()
        scattered[::2, 0] = .02
        horizontal = self.samples[:, [1, 0, 2]] + [0., .012, 0.]
        for samples in (collinear, scattered, horizontal, self.samples[:7],
                        self.samples + [.05, 0., 0.], self.samples + [.009, 0., 0.]):
            np.testing.assert_array_equal(self.correct(samples), self.vertices)
        self.pose[:3, 3] = [0., 0., 3.]
        np.testing.assert_array_equal(self.correct(self.samples), self.vertices)
        self.pose[:] = np.eye(4)
        np.testing.assert_array_equal(self.correct(self.samples), self.vertices)

    def test_keep_complete_patch_pairs_when_no_fan_can_be_removed(self):
        points = np.arange(33).reshape(11, 3).astype(float)
        triangles = np.array([[0, 1, 2], [3, 4, 5], [4, 6, 5], [7, 8, 9], [8, 10, 9]])
        for limit, count in [(1, 1), (2, 1), (3, 3), (4, 3), (5, 5)]:
            v, f = geometry.fit_patch_budget(points, triangles, 1, limit)
            np.testing.assert_array_equal(v[f], points[triangles[:count]])
            self.assertEqual(len(v), len(np.unique(f)))

    def check_fallback(self, capped_score, compact_score, unsupported=False):
        from unittest.mock import patch

        refined = self.vertices.copy()
        refined[:, 0] = .009
        points = np.vstack((refined, self.samples))
        faces = np.array([[0, 1, 2], [3, 4, 5], [4, 6, 5], [7, 8, 9], [8, 10, 9]])
        compact = points[:7].copy()
        if unsupported:
            compact[0, 0] = 1.
        scores = [(100, 80, 10), (102, 92, 4), capped_score, compact_score]
        with patch.object(geometry, 'first_hits', side_effect=scores), \
             patch.object(geometry, 'refine_surface', return_value=refined), \
             patch.object(geometry, 'trim_foreground', return_value=refined), \
             patch.object(geometry, 'foreground_patches', return_value=(points, faces)), \
             patch.object(geometry, 'fit_patch_budget', return_value=(compact, faces[:3])):
            actual = geometry.recover_detail(
                None, self.frames, geometry.cKDTree(self.samples), self.vertices,
                self.faces, .032, np.arange(3), 3)
        np.testing.assert_array_equal(actual[0][:3], refined)
        return len(actual[1])

    def test_rejected_capped_pass_cannot_lower_the_threshold(self):
        self.assertEqual(self.check_fallback((98, 79, 11), (100, 81, 10)), 1)

    def test_compact_pass_must_keep_support_and_beat_the_capped_pass(self):
        self.assertEqual(self.check_fallback((102, 93, 4), (102, 92, 4)), 3)
        self.assertEqual(self.check_fallback((102, 93, 4), (103, 94, 3), unsupported=True), 3)

    def test_clipped_overhead_requires_a_reliable_upward_observation(self):
        with TemporaryDirectory() as tmp:
            pose = self.pose
            def detected(n, value):
                pixels = np.zeros(256, dtype='<u2')
                pixels[:n] = value
                pixels.tofile(Path(tmp) / '0.u16')
                return geometry.clipped_overhead(Path(tmp), self.frames)
            self.assertFalse(detected(256, 200))  # Downward.
            pose[1:3] *= -1
            self.assertFalse(detected(31, 200))
            self.assertFalse(detected(256, 100))
            self.assertFalse(detected(256, 250))
            self.assertTrue(detected(32, 249))

    def test_interior_pass_leaves_open_edges_in_place(self):
        v = self.vertices
        refined = geometry.refine_silhouettes(
            self.frames, geometry.cKDTree(self.samples), v, self.faces, v, interior=True)
        np.testing.assert_array_equal(refined, v)
        ring = np.array([[.01, .02, -.8], [.01, 0, -.78], [.01, -.02, -.8], [.01, 0, -.82]])
        points = np.vstack((ring, [.01, 0, -.8]))
        faces = np.array([[i, (i+1) % 4, 4] for i in range(4)])
        refined = geometry.refine_silhouettes(
            self.frames, geometry.cKDTree(self.samples), points, faces, points, interior=True)
        np.testing.assert_array_equal(refined[:4], ring)
        self.assertAlmostEqual(refined[4, 0], 0.)
