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
