"""CPU regression checks in the optional Open3D environment."""
from pathlib import Path
import json
import sys
import tempfile
import unittest
from unittest.mock import patch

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


@unittest.skipIf(geometry is None, 'Run with scripts/requirements-open3d.txt')
class MeasuredSurfaces(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        # A measured 54 mm jamb, with no depth on either side. The old
        # 40 mm lattice sees a single column of voxels and loses the jamb.
        frames, samples = [], []
        y, x = np.indices((256, 256))
        for index, dx in enumerate((0., .02)):
            pose = np.eye(4)
            pose[0, 3] = dx
            u = (x + .5 - 128) / 256 + dx
            valid = (abs(u) > .2) | ((u > 0) & (u < .054))
            depth = np.where(valid, 1000, 0).astype('<u2')
            depth.tofile(self.folder / f'{index}.u16')
            frames.append([256, 256, 256, 256, 128, 128, pose.tolist()])
            samples.append(np.column_stack([u[valid], (127.5 - y[valid])/256, -np.ones(valid.sum())]))
        (self.folder/'frames.json').write_text(json.dumps(frames))
        np.concatenate(samples).astype('<f4').tofile(self.folder/'observed.f32')

    def test_recovers_measured_jamb_without_bridging_empty_pixels(self):
        geometry.fuse(self.folder)
        vertices = np.fromfile(self.folder/'vertices.f32', '<f4').reshape(-1, 3)
        faces = np.fromfile(self.folder/'faces.u32', '<u4').reshape(-1, 3)
        x = vertices[faces, 0]
        self.assertTrue(np.any(((x > 0) & (x < .054)).all(axis=1)))
        self.assertTrue(np.all(((x > 0) & (x < .054)).all(axis=1)
                               | (x < -.2).all(axis=1) | (x > .2).all(axis=1)))
        self.assertLess(np.max(np.abs(vertices[:, 2] + 1)), .001)
        self.assertEqual(json.loads((self.folder/'fusion.json').read_text())['voxelM'], .032)

    def test_invalid_optional_calibration_keeps_valid_primary_surface(self):
        data = json.loads((self.folder/'frames.json').read_text())
        for group in ('floor', 'followup'):
            folder = self.folder / group
            folder.mkdir()
            data[0][2] = 1.
            (folder / 'frames.json').write_text(json.dumps(data))
        geometry.fuse(self.folder)
        meta = json.loads((self.folder/'fusion.json').read_text())
        self.assertNotIn('floorFrames', meta)
        self.assertNotIn('followupFrames', meta)
        self.assertGreater((self.folder / 'faces.u32').stat().st_size, 0)

    def test_fallback_stays_in_budget_and_reports_actual_resolution(self):
        with patch.object(geometry, 'MAX_FACES', 700):
            geometry.fuse(self.folder)
        self.assertLessEqual((self.folder/'faces.u32').stat().st_size, 700 * 12)
        self.assertEqual(json.loads((self.folder/'fusion.json').read_text())['voxelM'], .04)
        with patch.object(geometry, 'MAX_FACES', 300):
            with self.assertRaisesRegex(ValueError, 'budget'):
                geometry.fuse(self.folder)

    def test_large_cloud_starts_at_the_coarser_resolution(self):
        with patch.object(geometry, 'MAX_FINE_SAMPLES', 100):
            with patch.object(geometry, 'integrate', wraps=geometry.integrate) as runner:
                geometry.fuse(self.folder)
            self.assertEqual(runner.call_count, 1)
        self.assertEqual(json.loads((self.folder/'fusion.json').read_text())['voxelM'], .04)

    def test_invalid_input_is_not_retried_at_a_coarser_resolution(self):
        (self.folder/'0.u16').write_bytes(b'bad')
        with patch.object(geometry, 'integrate', wraps=geometry.integrate) as runner:
            with self.assertRaises(ValueError):
                geometry.fuse(self.folder)
            self.assertEqual(runner.call_count, 1)


@unittest.skipIf(geometry is None, 'Run with scripts/requirements-open3d.txt')
class FollowupTests(unittest.TestCase):
    def test_only_bounded_calibrated_upward_observations(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertEqual(geometry.followup_depth(root), [])
            d = root / 'followup'
            d.mkdir()
            frame = [4, 4, 4, 4, 2, 2, [[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]]]
            for i in range(2):
                np.full((4, 4), 1300, dtype='<u2').tofile(d / f'{i}.u16')
            def put(frames):
                (d / 'frames.json').write_text(json.dumps(frames))
            put([frame, frame])
            self.assertEqual(geometry.followup_depth(root), [frame, frame])
            for bad in [[frame], [frame] * 13, [frame, frame[:6] + [np.eye(4).tolist()]]]:
                put(bad)
                with self.assertRaises(ValueError):
                    geometry.followup_depth(root)
            put([frame, frame])
            for bad_depth in [np.zeros(17), np.full(16, 6001)]:
                bad_depth.astype('<u2').tofile(d / '1.u16')
                with self.assertRaises(ValueError):
                    geometry.followup_depth(root)

    def test_optional_sweep_is_bounded_and_independent(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            d = root / 'sweep'
            d.mkdir()
            frame = [4, 4, 4, 4, 2, 2, [[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]]]
            for i in range(18):
                np.full((4, 4), 900, dtype='<u2').tofile(d / f'{i}.u16')
            (d / 'frames.json').write_text(json.dumps([frame] * 18))
            self.assertEqual(geometry.optional_depth(root, sweep=True), [frame] * 18)
            self.assertFalse(geometry.optional_depth(root))
            for bad in [[frame] * 19, [frame], [frame, frame[:6] + [np.eye(4).tolist()]]]:
                (d / 'frames.json').write_text(json.dumps(bad))
                self.assertFalse(geometry.optional_depth(root, sweep=True))
