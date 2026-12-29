"""CPU regression checks in the optional Open3D environment."""
from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3]/'scripts'))
try:
    import open3d_geometry as geometry
except ModuleNotFoundError as exc:
    if exc.name != 'open3d':
        raise
    geometry = None


@unittest.skipIf(geometry is None, 'Run with scripts/requirements-open3d.txt')
class SurfaceTests(unittest.TestCase):
    def test_insufficient_or_unobservable(self):
        z = np.zeros((100, 3))
        self.assertIsNone(geometry.refine(z, z))
        rng = np.random.default_rng(2345)
        plane = rng.uniform(-2, 2, (20000, 3))
        plane[:, 0] = -1
        self.assertIsNone(geometry.refine(plane, plane))
        plane[0, 2] = np.nan
        with self.assertRaises(ValueError):
            geometry.refine(plane, plane)

    def test_error_recovery_in_independent_noisy_captures(self):
        rng = np.random.default_rng(1177)

        def room():
            faces = []
            for axis, offset in [(0, -1), (2, 2), (1, 0), (0, 2)]:
                face = rng.uniform([-1,0,-2], [2,2,2], (7500,3))
                face[:,axis] = offset
                faces.append(face + rng.normal(0, .003, face.shape))
            return np.vstack(faces)

        source, target, unseen = room(), room(), room()
        offset = [.016, 0, -.024]
        # Transient foreground in just one pass.
        moved = np.vstack([source + offset, rng.uniform(.2,.8,(1400,3))])
        proposal = geometry.refine(moved, target)
        self.assertIsNotNone(proposal)
        correction = np.array(proposal['delta']).reshape(4,4).T
        errors = np.linalg.norm(geometry.apply(unseen+offset,correction) - unseen, axis=1)
        self.assertLess(np.quantile(errors,.95), .003)
        np.testing.assert_array_equal(correction[1], [0,1,0,0])
        self.assertLess(proposal['residualM'],proposal['beforeM'])
        self.assertIsNone(geometry.refine(source+[10,0,0], target))
        self.assertIsNone(geometry.refine(source+[.15,0,.15], target))

@unittest.skipIf(geometry is None, 'Run with scripts/requirements-open3d.txt')
class VolumeBudget(unittest.TestCase):
    def test_repeated_surface_is_charged_once_and_sparse_noise_is_bounded(self):
        tracked = set()
        flat = np.full((480, 640), 2000, dtype=np.uint16)
        geometry.reserve_blocks(tracked, flat, np.eye(4), 450, 450, 320, 240)
        self.assertTrue(0 < len(tracked) < 120)
        snapshot = tracked.copy()
        geometry.reserve_blocks(tracked, flat, np.eye(4), 450, 450, 320, 240)
        self.assertEqual(tracked, snapshot)
        noise = np.random.default_rng(456).integers(100, 6000, flat.shape, dtype=np.uint16)
        with self.assertRaisesRegex(ValueError, "volume budget"):
            geometry.reserve_blocks(tracked, noise, np.eye(4), 165, 125, 320, 240)
