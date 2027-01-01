"""Procedural room lighting, occlusion and coverage. No camera roll required."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import cv2
import numpy as np

from .photo_detail import exposure_gains, blend_supported
from .scene import _paint, _View, build_scene
from .test_scene import _fixture, _read_glb


class DetailTest(unittest.TestCase):
    def test_exposure_follows_visible_overlap_only(self):
        colors = np.broadcast_to(np.array([96, 120, 150, 80])[:, None, None], (4, 90, 12)).copy()
        colors[1, :6] = 214
        mask = np.ones((4, 90), bool)
        mask[3] = False
        gains = exposure_gains(colors, mask)
        self.assertEqual(gains[3], 1)
        self.assertLess(np.ptp(gains[:3]*[96, 120, 150]), 4)
        self.assertTrue(np.all(np.abs(np.log(gains)) <= .221))
        flat = exposure_gains(colors, np.zeros_like(mask))
        np.testing.assert_array_equal(flat, np.ones(4))

    def test_occluded_winner_yields_to_an_independent_pair(self):
        view = _View(0, (8, 8), np.eye(3), np.zeros(5), np.eye(3), np.zeros(3), np.ones(1, bool))
        xyz = np.array([[3.6, 3.6, 1.]])
        # A single tap in the leading photo comes from a different depth.
        textures = [(view, np.full((8, 8, 3), value, np.uint8), np.ones((8, 8)), 1.)
                    for value in [114, 240, 90, 105]]
        textures[0][2][3, 3] = .3
        report = dict(corroborated_texels=0, unconfirmed_texels=0)
        for count in (3, 4):
            rgb, valid = _paint(textures[:count], np.ones((count, 1)), np.arange(count)[:, None],
                                np.array([0]), xyz, photo=report)
            self.assertEqual(bool(valid[0]), count == 4)
            if count == 4:
                self.assertTrue(((90 < rgb) & (rgb < 101)).all())
        self.assertEqual(report, dict(corroborated_texels=1, unconfirmed_texels=1))

    def test_high_contrast_boundaries_do_not_double(self):
        report = dict(corroborated_texels=0, unconfirmed_texels=0)
        colors = np.array([[[130, 110, 115]], [[167, 109, 120]]], np.int16)
        rgb, valid = blend_supported(colors, np.ones((2, 1), bool), report)
        self.assertTrue(valid[0])
        np.testing.assert_array_equal(rgb[0], colors[0, 0])

    def test_indirect_gap_geometry_stays_separate_from_measurements(self):
        with TemporaryDirectory() as root:
            folder = Path(root)
            solution, frames = _fixture(folder, gap=True)
            for path, gain in zip(frames, [.80, .88, 1, 1.12, 1.16]):
                image = np.clip(cv2.imread(str(path))*gain, 0, 255).astype(np.uint8)
                if gain == 1:
                    image[84:148, 99:125] = (255, 0, 255)
                self.assertTrue(cv2.imwrite(str(path), image))
            solution['metrics'] = {'dense_points': 0}
            output = folder/'result.glb'
            stats = build_scene(solution, frames, output, photo_detail=True)
            doc, parts, atlas = _read_glb(output)
            self.assertFalse(stats['measured'])
            self.assertEqual(stats['appearance']['source_views'], 5)
            self.assertGreaterEqual(stats['appearance']['exposure_adjusted_views'], 3)
            self.assertGreater(stats['appearance']['corroborated_texels'], 100)
            self.assertLessEqual(stats['appearance']['inferred_triangles'], stats['triangles'])
            self.assertNotIn('private-', json.dumps([doc, stats]))
            self.assertFalse(((atlas[:, :, 0] > 225) & (atlas[:, :, 2] > 225)).any())
            for node, pos, _ in parts:
                x = (pos[:, 0]+node['translation'][0]).reshape(-1, 3)
                self.assertTrue(((x.min(1) > 0) | (x.max(1) < 0)).all())
