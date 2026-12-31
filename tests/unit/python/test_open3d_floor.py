import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
try:
    import open3d_floor as floor
    import numpy as np
    from scipy.spatial import cKDTree
except ModuleNotFoundError as exc:
    if exc.name not in {"numpy", "open3d", "scipy"}:
        raise
    floor = None


@unittest.skipIf(floor is None, "Requires the Open3D geometry worker")
class FloorRepairTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.folder = Path(root.name)
        self.frames = []
        for index, offset in enumerate((0, .25)):
            pose = np.eye(4)
            pose[:3, :3] = [[1, 0, 0], [0, 0, 1], [0, -1, 0]]
            pose[:3, 3] = [offset, 1.5, 0]
            self.frames.append((64, 64, 60, 60, 32, 32, pose))
            self.depth(index, 1500)
        x, z = np.mgrid[-6:6, -6:6]
        self.ground = np.column_stack([x.ravel() * .03, x.ravel() * .0001, z.ravel() * .03])
        self.edge = np.column_stack([np.zeros(8), np.linspace(.08, .28, 8), np.zeros(8)])

    def depth(self, index, mm):
        np.full((64, 64), mm, "<u2").tofile(self.folder / f"{index}.u16")

    def rim(self):
        return floor._floor_rim(self.folder, self.frames, self.ground, self.edge)

    def cells(self, samples):
        return floor._floor_cells(
            self.folder, self.frames, cKDTree(samples),
            np.array([[5, 0, 5], [5, 0, 6], [6, 0, 5]]), np.array([[0, 1, 2]]),
            np.zeros(3), 0.,
        )

    def test_two_distinct_views_must_see_floor_behind_edge(self):
        self.assertIsNotNone(self.rim())
        self.frames[1] = self.frames[0]
        self.assertIsNone(self.rim())

    def test_observed_edge_and_missing_depth_veto_repair(self):
        self.depth(2, 1320)
        self.frames.append(self.frames[0])
        self.depth(0, 0)
        self.assertIsNone(self.rim())
        self.depth(0, 1500)
        self.edge[:, 1] = [.08, .09, .17, .18, .19, .20, .26, .28]
        self.assertIsNone(self.rim())

    def test_only_measured_samples_and_no_bridges_across_gaps(self):
        samples = self.ground[np.abs(self.ground[:, 0]) > .06]
        points, faces = self.cells(samples)
        tris = points[faces[1:]]
        self.assertGreater(len(tris), 0)
        self.assertTrue((np.ptp(tris[:, :, 0], axis=1) < .11).all())
        self.assertEqual(cKDTree(samples).query(tris)[0].max(), 0.)
        self.assertTrue((np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])[:, 1] > 0).all())
        self.depth(1, 1800)
        self.assertIsNone(self.cells(samples))
        self.assertIsNone(self.cells(samples[:10]))

    def seam(self, separation=1.64):
        # Downward views with 25 mm sensor pixels. The bottom and top
        # rows of independent frames face one another across a 65 mm gap.
        for sign, frame in zip((-1, 1), self.frames):
            frame[-1][:3, 3] = [0, 1.5, sign * separation / 2]
        return floor._floor_seams(self.folder, self.frames, cKDTree(self.ground), 0.)

    def test_floor_seam_uses_measured_borders_only(self):
        points, faces = self.seam()
        cells = points[faces]
        self.assertGreater(len(cells), 0)
        z = np.abs(cells[:, :, 2])
        self.assertTrue((np.isclose(z, .0325) | np.isclose(z, .0575)).all())
        self.assertTrue(np.isclose(z, .0575).any())
        np.testing.assert_allclose(cells[:, :, 1], 0.)
        self.assertTrue((np.ptp(cells[:, :, 2], axis=1) > .06).any())
        self.assertTrue((np.cross(cells[:, 1]-cells[:, 0], cells[:, 2]-cells[:, 0])[:, 1] > 0).all())

    def test_overlapping_or_discontinuous_borders_cannot_authorize_seam(self):
        self.assertIsNone(self.seam(1.50))
        self.depth(1, 0)
        self.assertIsNone(self.seam())
        depth = np.full((64, 64), 1500, '<u2')
        depth[1] = 1200
        depth.tofile(self.folder / '1.u16')
        self.assertIsNone(self.seam())

    def test_floor_seam_rejects_hole_inside_supported_perimeter(self):
        # Each corner and the centre have support, but the edge between
        # the first two corners crosses an unobserved region.
        tri = np.array([[-.10, 0, -.08], [.10, 0, -.08], [0, 0, .08]])
        sparse = cKDTree(np.vstack((tri, tri.mean(axis=0))))
        self.assertFalse(floor._supported_cells(sparse, tri[None])[0])
        self.assertTrue(floor._supported_cells(cKDTree(self.ground), tri[None])[0])

    def test_sensor_border_tolerance_leaves_interior_and_depth_alone(self):
        points = np.array([[-.7875, 0., 0.], [.7875, 0., 0.], [.0125, 0., .0125]])
        before = points.copy()
        floor._preserve_sensor_edges(self.frames, points, {0: None})
        self.assertLess(points[0, 0], before[0, 0])
        self.assertGreater(points[1, 0], before[1, 0])
        self.assertLess(np.abs(points - before).max(), 1.e-6)
        np.testing.assert_array_equal(points[2], before[2])
        np.testing.assert_array_equal(points[:, 1:], before[:, 1:])

    def test_rim_cannot_cross_visible_vertex_or_jump_to_another_component(self):
        # The directly observed vertex 2 joins two disputed sections.
        # A third, disconnected triangle sits only millimetres away.
        points = self.edge.copy()
        points[2, 1] = 0.
        points[5:] = points[:3] + [.002, .005, 0.]
        faces = np.array([[0, 1, 2], [2, 3, 4], [5, 6, 7]])
        found = floor._rim_component(
            self.folder, self.frames, points, faces, np.arange(8), np.array([0]),
        )
        np.testing.assert_array_equal(found, [0, 1])

    def test_single_free_vertex_does_not_authorize_an_occluded_component(self):
        points = self.edge[:4].copy()
        points[1:, 1] = -.1
        found = floor._rim_component(
            self.folder, self.frames, points, np.array([[0, 1, 2], [1, 2, 3]]),
            np.arange(4), np.array([0]),
        )
        self.assertEqual(found.size, 0)

    def test_observed_side_preserves_a_free_space_veto(self):
        points = np.array([[0., 0., 0.], [0., .2, 0.], [0., -.1, 0.]])
        seen, free = floor._visibility(self.folder, self.frames, points)
        np.testing.assert_array_equal(seen, [True, False, False])
        np.testing.assert_array_equal(free, [False, True, False])
        self.depth(1, 1600)
        seen, free = floor._visibility(self.folder, self.frames, points)
        self.assertTrue(seen[0] and free[0])
        np.testing.assert_array_equal(seen & ~free, [False, False, True])

    def test_no_rim_leaves_original_arrays_intact(self):
        faces = np.array([[0, 1, 2]])
        points, tris, preserved = floor.repair_floor(
            self.folder, self.frames, cKDTree(self.ground), self.ground, faces, 1, 1000,
        )
        self.assertIs(points, self.ground)
        self.assertIs(tris, faces)
        self.assertIsNone(preserved)
