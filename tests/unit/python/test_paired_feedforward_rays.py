"""Only compare estimates and references that share an original camera ray."""
import importlib.util
from pathlib import Path
import unittest


available = all(importlib.util.find_spec(name) for name in ("numpy", "PIL", "scipy", "cv2"))
if available:
    import numpy as np
    spec = importlib.util.spec_from_file_location("paired",
        Path(__file__).resolve().parents[2] / "support" / "paired-feedforward-rays.py")
    paired = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(paired)


@unittest.skipUnless(available, "Requires the stereo worker's NumPy, Pillow, OpenCV and SciPy dependencies")
class PairedRays(unittest.TestCase):
    def test_matching_pixel_keys_not_order_or_model_support(self):
        target = np.zeros((6, 3))
        target[1] = np.nan
        first = (np.array([1, 2, 3, 5]), np.array([[0., 0, 0], [.02, 0, 0], [.1, .1, 0], [0, 0, 0]]))
        second = (np.array([3, 2, 1]), np.array([[0., 0, 0], [.12, 0, 0], [0, 0, 0]]))
        out = paired.compare(target, first, second)
        self.assertEqual(out["matched"], 2)
        self.assertEqual(out["baseline"], dict(eligible=3, under25mm=1, over10cm=1))
        self.assertEqual(out["mapped"], dict(eligible=2, under25mm=1, over10cm=1))
        self.assertEqual(paired.aggregate([out, out])["matched"], 4)

    def test_strict_thresholds_and_unsupported_sweep(self):
        target = np.zeros((2, 3))
        points = (np.array([0, 1]), np.array([[.025, 0., 0.], [.1, 0., 0.]]))
        out = paired.compare(target, points, points)
        self.assertEqual(out["mapped"], dict(eligible=2, under25mm=0, over10cm=0))
        unsupported = paired.project({}, (0, None, None, None, None, None), "stereoScaled")
        out = paired.compare(target, points, unsupported)
        self.assertEqual(out["matched"], 0)
        self.assertEqual(out["baseline"], dict(eligible=2, under25mm=0, over10cm=0))
        self.assertEqual(out["mapped"]["eligible"], 0)

    def test_scale_about_the_camera_and_refuse_duplicate_or_off_grid_rays(self):
        row = dict(intrinsics=dict(width=320, height=240, fx=200, fy=200, cx=160.5, cy=120.5, perFrame=True),
                   pose=dict(position=dict(x=10, y=2, z=1), rotation=dict(x=0, y=0, z=0, w=1)))
        def ray(points):
            return paired.project(row, (72, np.array(points), None, None, 2, np.array([10., 2., 1.])), "stereoScaled")
        keys, xyz = ray([[10., 2., 0.]])
        self.assertEqual(keys.tolist(), [120*320 + 160])
        np.testing.assert_allclose(xyz[0], [10., 2., -1.])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            ray([[10., 2., 0.], [10., 2., 0.]])
        with self.assertRaisesRegex(ValueError, "scoring grid"):
            ray([[10.005, 2., 0.]])
