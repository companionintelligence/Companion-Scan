"""Metric, two-depth WebXR fixtures independent of the Meta replay renderer."""
import importlib.util
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
available = all(importlib.util.find_spec(name) for name in ('cv2', 'numpy', 'scipy', 'PIL'))
if available:
    import numpy as np
    from PIL import Image
    import webxr_stereo as stereo


@unittest.skipUnless(available, 'Install scripts/requirements-vps-cpu.txt')
class WebXRStereo(unittest.TestCase):
    def setUp(self):
        stereo.cv2.setNumThreads(1)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.rows = []
        self.rgb = np.random.default_rng(81).integers(24, 230, (240, 320, 3), dtype=np.uint8)
        # Camera looks along world -X, and moves along -Z.
        for i, step in enumerate([-1, 0, 1]):
            img = np.vstack([np.roll(self.rgb[:120], -12*step, axis=1),
                             np.roll(self.rgb[120:], -6*step, axis=1)])
            name = f'kf-{i:05d}.jpg'
            Image.fromarray(img).save(self.root / name, quality=95)
            self.rows.append(dict(index=i, file=name, scaleMode='webxr-metric', epoch=2, arRunId='run.2',
                                  intrinsics=dict(perFrame=True, width=320, height=240, fx=240, fy=240, cx=160, cy=120),
                                  pose=dict(position=dict(x=2, y=1, z=3-.08*step),
                                            rotation=dict(x=0, y=.5**.5, z=0, w=.5**.5))))

    def load(self):
        (self.root / 'keyframes.jsonl').write_text('\n'.join(map(json.dumps, self.rows)))
        return stereo.load(self.root, [0, 1, 2])

    def test_two_depths_colours_and_rotated_world_frame_survive_glb(self):
        rows, images = self.load()
        points, rgb, depth, _ = stereo.fuse(rows, images)
        self.assertGreater(len(points), .6*depth.size)
        data = stereo.glb(points, rgb)
        magic, version, length, n, chunk = struct.unpack_from('<4sIII4s', data)
        self.assertEqual((magic, version, length, chunk), (b'glTF', 2, len(data), b'JSON'))
        scene = json.loads(data[20:20+n])
        self.assertEqual(scene['meshes'][0]['primitives'][0]['mode'], 0)
        self.assertEqual(scene['accessors'][0]['count'], len(points))
        raw = np.frombuffer(data, '<f4', count=len(points)*3, offset=28+n).reshape(-1, 3)
        np.testing.assert_allclose(raw, points, atol=1e-5)
        y, x = np.nonzero(depth)
        expected = np.where(y < 120, 1.6, 3.2)
        self.assertLess(np.percentile(np.abs(depth[y, x] - expected), 95), .05)
        np.testing.assert_allclose(raw[:, 0], 2-depth[y, x], atol=1e-5)
        np.testing.assert_allclose(raw[:, 1], 1-(y-119.5)*depth[y, x]/240, atol=1e-5)
        np.testing.assert_allclose(raw[:, 2], 3-(x-159.5)*depth[y, x]/240, atol=1e-5)
        np.testing.assert_array_equal(rgb, images[1][y, x])

    def test_same_image_pan_and_random_frames_do_not_create_a_cloud(self):
        rows, _ = self.load()
        rng = np.random.default_rng(12)
        for pictures in ([self.rgb]*3, [np.roll(self.rgb, i, axis=1) for i in [12, 0, -12]],
                         [rng.permutation(self.rgb) for _ in rows]):
            with self.assertRaisesRegex(ValueError, 'support|flat pan'):
                stereo.fuse(rows, pictures)

    def test_low_contrast_depth_between_features_requires_real_matches(self):
        rows, _ = self.load()
        # Faint detail on two planes, with small distinct patches every
        # sixteen pixels. Leave a blank strip through both planes.
        y, x = np.indices((240, 320))
        rng = np.random.default_rng(23)
        faint = rng.integers(126, 133, (240, 320, 3), dtype=np.uint8)
        clear = (x % 16 < 4) & (y % 16 < 4)
        faint[clear] = rng.integers(48, 196, (clear.sum(), 3), dtype=np.uint8)
        faint[:, 144:176] = 128
        images = [np.vstack([np.roll(faint[:120], -12*step, axis=1), np.roll(faint[120:], -6*step, axis=1)])
                  for step in (-1, 0, 1)]
        _, _, depth, _ = stereo.fuse(rows, images)
        self.assertGreater(np.mean(depth > 0), .60)
        self.assertFalse(depth[:, 148:172].any())
        expected = np.where(y < 120, 1.6, 3.2)
        self.assertLess(np.percentile(np.abs(depth - expected)[depth > 0], 95), .025)

    def test_depth_step_not_smoothed_across_an_occlusion(self):
        rows, images = self.load()
        _, _, depth, _ = stereo.fuse(rows, images)
        # A neighbourhood covering both depths must abstain near the edge.
        self.assertFalse(depth[117:123, 40:-40].any())

    def test_fitted_depth_requires_two_dimensional_seeds_and_agreement(self):
        y, x = np.indices((64, 64))
        tilted = 1/(.25 + .0005*x + .001*y)
        line = np.where(y == 32, tilted, 0.)
        self.assertFalse(stereo.local_consensus(line, tilted).any())
        sparse = np.where((y % 4 == 0) & (x % 4 == 0), tilted, 0.)
        candidate = tilted.copy()
        candidate[22, 22] = 0.
        candidate[33, 33] *= 1.05
        fitted = stereo.local_consensus(sparse, candidate)
        self.assertEqual(fitted[22, 22], 0)
        self.assertEqual(fitted[33, 33], 0)
        np.testing.assert_allclose(fitted[24:32, 24:32], tilted[24:32, 24:32], atol=1e-6)

    def test_supplied_scale_error_cannot_be_detected_from_the_images(self):
        rows, images = self.load()
        _, _, reference, _ = stereo.fuse(rows, images)
        for i in [0, 2]:
            pose = rows[i]['pose']['position']
            pose['z'] = 3 + 1.05*(pose['z'] - 3)
        _, _, biased, _ = stereo.fuse(rows, images)
        common = (reference > 0) & (biased > 0)
        self.assertGreater(common.mean(), .6)
        np.testing.assert_allclose(biased[common], 1.05*reference[common], atol=1e-5)

    def test_no_or_inconsistent_displacement(self):
        rows, images = self.load()
        for z in (3., 2.96, 3.16, 10.):
            rows[0]['pose']['position']['z'] = z
            with self.assertRaises(ValueError):
                stereo.fuse(rows, images)

    def test_refuse_uncertain_calibration_mixed_tracking_and_traversal(self):
        for key, value in [('arRunId', 'other'), ('epoch', 1), ('scaleMode', 'xr8-absolute'),
                           ('file', '../kf-00000.jpg'), ('file', 'kf-00001.jpg'), ('poseUnavailable', True)]:
            old = self.rows[0].get(key)
            self.rows[0][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.load()
            self.rows[0][key] = old
        lens = self.rows[1]['intrinsics']
        for key, value in [('perFrame', False), ('fx', 0.), ('cy', float('nan')), ('height', 242)]:
            old = lens[key]
            lens[key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.load()
            lens[key] = old

    def test_reject_symlinked_photo(self):
        file = self.root / self.rows[1]['file']
        file.unlink()
        file.symlink_to(self.rows[2]['file'])
        with self.assertRaises(ValueError):
            self.load()


if __name__ == '__main__':
    unittest.main()
