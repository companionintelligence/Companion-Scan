"""No network or borrowed input. Check the dense pass with calibrated fixtures."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import cv2
import numpy as np

from .dense import refine_dense
from .scene import MAX_TRIANGLES, _paint, _tracked, _View, build_scene
from .test_scene import _fixture as room, _read_glb
from .test_stereo import _fixture as planar_walk


class DenseTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)

    def test_adds_three_camera_observations_without_moving_originals(self):
        source, frames = planar_walk(self.folder)
        original = len(source['points'])
        result = refine_dense(source, frames)
        n = result['metrics']['dense_points']
        self.assertGreater(n, 250)
        self.assertLessEqual(n, 4500*(len(frames)-2))
        self.assertEqual(len(result['points']), n+original)
        self.assertNotIn('dense_points', source['metrics'])
        np.testing.assert_array_equal(result['points'][:original], source['points'])
        np.testing.assert_array_equal(result['colors'][:original], source['colors'])
        # This fixture has a single planar surface at a known depth of 3 units.
        self.assertLess(np.percentile(abs(result['points'][original:, 2]-3), 95), .005)
        seen = np.zeros(n, dtype=int)
        for before, after in zip(source['cameras'], result['cameras']):
            for key in ('K', 'dist', 'R', 't'):
                np.testing.assert_array_equal(before[key], after[key])
            for key in ('ids', 'uv'):
                np.testing.assert_array_equal(before[key], after[key][:len(before[key])])
            start = len(before['ids'])
            added = after['ids'][start:]
            self.assertEqual(len(np.unique(added)), len(added))
            seen[added-original] += 1
            points = result['points'][added]
            pixels = cv2.projectPoints(points, after['R'], after['t'], after['K'], after['dist'])[0]
            error = np.linalg.norm(pixels.reshape(-1, 2)-after['uv'][start:], axis=1)
            self.assertTrue((error < .951).all())
        self.assertTrue((seen == 3).all())
        # A dense region cannot displace original vertices or change the scene bounds.
        fixed, _, scale, _ = _tracked(source, len(frames))
        pooled, _, new_scale, split = _tracked(result, len(frames))
        np.testing.assert_array_equal(fixed, pooled[:split])
        self.assertEqual(scale, new_scale)
        self.assertLessEqual(len(pooled)-split, 10_000)
        with self.assertRaises(ValueError):
            refine_dense(result, frames)

    def test_no_tracks_without_motion_or_contrast(self):
        for case in ('blank', 'stationary'):
            with self.subTest(case=case):
                source, frames = planar_walk(self.folder, **{case: True})
                result = refine_dense(source, frames)
                self.assertEqual(result['metrics']['dense_points'], 0)
                np.testing.assert_array_equal(result['points'], source['points'])

    def test_unseen_strip_stays_open_and_model_stays_unmeasured(self):
        source, frames = room(self.folder, gap=True)
        source['metrics'] = {'dense_points': 0}
        output = self.folder/'proposal.glb'
        stats = build_scene(source, frames, output)
        doc, parts, _ = _read_glb(output)
        self.assertFalse(doc['scenes'][0]['extras']['measured'])
        self.assertLessEqual(stats['triangles'], MAX_TRIANGLES)
        for node, vertices, _ in parts:
            x = (vertices[:, 0]+node['translation'][0]).reshape(-1, 3)
            self.assertTrue(((x.min(1) > 0) | (x.max(1) < 0)).all())

    def test_color_fusion_requires_two_unoccluded_sources(self):
        view = _View(0, (8, 8), np.eye(3), np.zeros(5), np.eye(3), np.zeros(3), np.ones(1, bool))
        xyz = np.array([[4., 4., 1.]])
        # The ranking prefers camera 0, but its ray is blocked by a nearer surface.
        textures = [(view, np.full((8, 8, 3), value, np.uint8), np.full((8, 8), z), 1.)
                    for value, z in [(60, .3), (100, 1.), (130, 1.)]]
        for count in (2, 3):
            rgb, valid = _paint(textures[:count], np.ones((count, 1)), np.arange(count)[:, None],
                                np.array([0]), xyz, fuse=True)
            self.assertEqual(bool(valid[0]), count == 3)
            if count == 3:
                np.testing.assert_array_equal(rgb[0], [110, 110, 110])


if __name__ == '__main__':
    unittest.main()
