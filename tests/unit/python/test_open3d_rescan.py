import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
try:
    import open3d_rescan as rescan
    import numpy as np
    from scipy.spatial import cKDTree
except ModuleNotFoundError as exc:
    if exc.name not in {"numpy", "open3d", "scipy"}:
        raise
    rescan = None


@unittest.skipIf(rescan is None, "Requires the Open3D geometry worker")
class FloorRescanTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.folder = Path(root.name)
        self.original = self.folder / 'first'
        self.original.mkdir()
        self.views = []
        for i, offset in enumerate((-.10, .10)):
            pose = np.eye(4)
            pose[:3, :3] = [[1, 0, 0], [0, 0, 1], [0, -1, 0]]
            pose[:3, 3] = [offset, 1., 0]
            self.views.append((64, 64, 100., 100., 32., 32., pose))
            self.depth(self.folder, i, 1000)
            self.depth(self.original, i, 1000)
        self.points = np.array([[2., 0., 2.], [3., 0., 2.], [2., 0., 3.]])
        self.faces = np.array([[0, 1, 2]])
        self.support = cKDTree(self.points)

    def depth(self, folder, i, mm):
        np.full((64, 64), mm, '<u2').tofile(folder / f'{i}.u16')

    def patch(self, frames=None, limit=8193, target=(0., 0., 0.)):
        return rescan.rescan_depth_patch(
            self.folder, self.views if frames is None else frames, target, self.support,
            self.points, self.faces, limit, self.original, self.views,
        )

    def unchanged(self, *args, **kwargs):
        points, faces = self.patch(*args, **kwargs)
        self.assertIs(points, self.points)
        self.assertIs(faces, self.faces)

    def test_corroborated_depth_extends_geometry_within_budget(self):
        points, faces = self.patch(limit=13)
        self.assertGreater(len(faces), len(self.faces))
        self.assertLessEqual(len(faces), 13)
        np.testing.assert_array_equal(points[:3], self.points)
        np.testing.assert_array_equal(faces[:1], self.faces)
        np.testing.assert_allclose(points[3:, 1], 0.)
        self.assertLess(faces.max(), len(points))
        self.assertGreater(self.support.query(points[3:])[0].min(), .055)

    def test_missing_or_repeated_camera_cannot_confirm_depth(self):
        self.unchanged(frames=self.views[:1])
        self.unchanged(frames=[self.views[0], self.views[0]])
        self.depth(self.folder, 1, 0)
        self.unchanged()

    def test_bad_input_or_no_budget_preserves_mesh(self):
        self.unchanged(limit=1)
        self.unchanged(target=[np.nan, 0., 0.])
        self.unchanged(target=[5., 0., 5.])
        (self.folder / '0.u16').write_bytes(b'')
        self.unchanged()

    def test_conflicting_original_measurements_veto_new_hits(self):
        for i in range(2):
            self.depth(self.original, i, 800)
        points, faces = self.patch()
        mesh = rescan.detail.scene(points, faces)
        for rays, _ in rescan.detail.measured_rays(self.original, self.views):
            hit = mesh.cast_rays(rays, nthreads=1)['t_hit'].numpy()
            self.assertFalse(np.isfinite(hit).any())

    def test_partial_occlusion_in_a_supplemental_view_cannot_expose_background(self):
        third = np.array(self.views[0][-1])
        third[0, 3] = 0
        extra = [*self.views, (*self.views[0][:-1], third)]
        self.depth(self.folder, 2, 800)
        points, faces = self.patch(frames=extra)
        mesh = rescan.detail.scene(points, faces)
        rays, _ = list(rescan.detail.measured_rays(self.folder, extra))[-1]
        hits = mesh.cast_rays(rays, nthreads=1)['t_hit'].numpy()
        self.assertFalse(np.isfinite(hits).any())
