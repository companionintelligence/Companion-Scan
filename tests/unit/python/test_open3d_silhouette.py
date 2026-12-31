"""Independent visibility and winding checks for partial depth cells."""

from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
try:
    import open3d_silhouette as edge
except ModuleNotFoundError as exc:
    if exc.name != "open3d":
        raise
    edge = None


@unittest.skipIf(edge is None, "Run with scripts/requirements-open3d.txt")
class SplitCellTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        pose = np.eye(4)
        pose[1:3, 1:3] = [[0., -1.], [1., 0.]]
        other = pose.copy()
        other[0, 3] = .125
        self.frames = [[64, 64, 200., 200., 32., 32., p] for p in (pose, other)]
        for i in range(2):
            np.full((64, 64), 1000, dtype="<u2").tofile(self.folder / f"{i}.u16")
        self.vertices = np.array([[-1., 1.5, -1.], [1., 1.5, -1.], [0., 1.5, 1.]])
        self.faces = np.array([[0, 1, 2]])
        x, z = np.mgrid[-.18:.30:.02, -.18:.18:.02]
        self.support = edge.detail.cKDTree(np.column_stack([x.ravel(), np.ones(x.size), z.ravel()]))

    def test_partial_cell_preserves_winding_and_never_bridges_a_depth_jump(self):
        frame = [2, 2, 200., 200., .5, .5, self.frames[0][-1]]
        for invalid in (0., 1.1):
            for corner in range(4):
                depth = np.ones((2, 2))
                depth.flat[corner] = invalid
                result = edge._split(depth, np.arange(4), frame, self.support)
                self.assertEqual(result.shape, (1, 3, 3))
                a, b, c = result[0]
                self.assertTrue((result[0, :, 1] == 1.).all())
                self.assertLess(np.cross(b - a, c - a)[1], 0.)
        # A row boundary is not an adjacent sample in image space.
        depth = np.array([[1., 0.], [0., 1.]])
        self.assertFalse(edge._split(depth, np.arange(4), frame, self.support).size)

    def repaired(self):
        return edge.split_cells(self.folder, self.frames, self.support, self.vertices, self.faces, limit=7)

    def test_acceptance_is_bounded_and_additive(self):
        v, f = self.repaired()
        np.testing.assert_array_equal(v[:3], self.vertices)
        np.testing.assert_array_equal(f[:1], self.faces)
        self.assertEqual(len(f), 8)
        self.assertTrue((v[3:, 1] == 1.).all())
        self.assertFalse((f[1:] < 3).any())

    def test_identical_poses_and_conflicting_depth_are_rejected(self):
        self.frames[1][-1][0, 3] = 0.
        self.assertIs(self.repaired()[1], self.faces)
        self.frames[1][-1][0, 3] = .125
        self.frames.append([64, 64, 80., 80., 32., 32., self.frames[0][-1]])
        np.full((64, 64), 1200, dtype="<u2").tofile(self.folder / "2.u16")
        self.assertIs(self.repaired()[1], self.faces)

    def test_color_support_cannot_come_from_the_background(self):
        self.support = edge.detail.cKDTree(self.vertices)
        self.assertIs(self.repaired()[1], self.faces)
