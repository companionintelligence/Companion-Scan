"""Calibrated CPU stereo checks on a synthetic plane with known disparities."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import cv2
import numpy as np

if __package__:
    from .stereo import refine_stereo
else:
    from stereo import refine_stereo


def _fixture(folder, blank=False, stationary=False):
    # Isolate stereo after known poses. No scene-scale or pose fitting here.
    w, h, focal = 384, 240, 300.
    K = np.array([[focal, 0, 191.5], [0, focal, 119.5], [0, 0, 1.]])
    texture = np.random.default_rng(50).integers(0, 256, (h, w+160, 3), dtype=np.uint8)
    texture = cv2.GaussianBlur(texture, (5, 5), .85)
    if blank:
        texture[:] = 120
    xy = np.mgrid[32:h-32:17, 73:w-73:18][::-1].reshape(2, -1).T
    world = np.column_stack(((xy - K[:2, 2])*3/focal, np.full(len(xy), 3.)))
    frames, cams = [], []
    for i in range(5):
        # A 24 cm lateral step produces a 24 pixel displacement at z = 3 m.
        shift = 0 if stationary else (i-2)*24
        image = texture[:, 80+shift:80+shift+w]
        frames.append(folder / f'frame-{i}.jpg')
        if not cv2.imwrite(str(frames[-1]), image, [cv2.IMWRITE_JPEG_QUALITY, 98]):
            raise RuntimeError('Could not create fixture')
        cams.append(dict(index=i, width=w, height=h, K=K, dist=np.zeros(5),
                         R=np.eye(3), t=np.array([-shift*.01, 0, 0]),
                         ids=np.arange(len(world)), uv=xy.astype(float)-[shift, 0]))
    return dict(points=world, colors=np.zeros_like(world, dtype=np.uint8),
                cameras=cams, metrics={'points': len(world)}), frames


class StereoTest(unittest.TestCase):
    def test_stereo_preserves_poses_and_uses_observed_colors(self):
        with TemporaryDirectory() as tmp:
            original, frames = _fixture(Path(tmp))
            images = [cv2.imread(str(path)) for path in frames]
            result = refine_stereo(original, frames)
        start = len(original['points'])
        count = result['metrics']['stereo_points']
        self.assertGreater(count, 250)
        self.assertNotIn('stereo_points', original['metrics'])
        self.assertEqual(result['points'].shape, (start+count, 3))
        np.testing.assert_array_equal(result['points'][:start], original['points'])
        errors = abs(result['points'][start:, 2] - 3.)
        self.assertLess(np.percentile(errors, 95), .04)
        support = np.zeros(count, int)
        samples = np.zeros((count, 3, 3), np.uint8)
        for before, after, im in zip(original['cameras'], result['cameras'], images):
            for field in ('R', 't', 'K', 'dist'):
                np.testing.assert_array_equal(after[field], before[field])
            np.testing.assert_array_equal(after['uv'][:start], before['uv'])
            ids = after['ids'][start:]
            self.assertEqual(len(np.unique(ids)), len(ids))
            uv = after['uv'][start:]
            pixel, _ = cv2.projectPoints(result['points'][ids], after['R'], after['t'],
                                         after['K'], after['dist'])
            self.assertLess(np.max(np.linalg.norm(pixel.reshape(-1, 2)-uv, axis=1)), .951)
            x, y = np.rint(uv).astype(int).T
            samples[ids-start, support[ids-start]] = im[y, x, ::-1]
            support[ids-start] += 1
        self.assertTrue(np.all(support == 3))
        np.testing.assert_array_equal(result['colors'][start:], np.median(samples, axis=1))

    def test_no_geometry_without_contrast_or_baseline(self):
        for option in ('blank', 'stationary'):
            with self.subTest(option=option), TemporaryDirectory() as tmp:
                original, frames = _fixture(Path(tmp), **{option: True})
                result = refine_stereo(original, frames)
                self.assertEqual(result['metrics']['stereo_points'], 0)
                np.testing.assert_array_equal(result['points'], original['points'])


if __name__ == '__main__':
    unittest.main()
