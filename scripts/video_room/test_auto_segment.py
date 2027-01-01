"""Automatic furniture suggestions on procedural scenes, without downloads."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import cv2
import numpy as np

from . import auto_segment as auto
from .segment import _digest, camera, consensus, load, raster
from .test_segment import _fixture


class AutomaticSegmentationTest(unittest.TestCase):
    def setUp(self):
        cv2.setRNGSeed(27)
        cv2.setNumThreads(3)

    def test_bundled_detector_runs_offline_and_validates_bytes_before_inference(self):
        self.assertEqual(auto.detect(auto.detector(), np.zeros((400, 220, 3), np.uint8)), [])
        with patch.object(auto, '_read_file', return_value=b'incorrect model'):
            with self.assertRaises(ValueError):
                auto.detector()

    def test_decode_native_classes_letterbox_suppression_and_person_veto(self):
        outputs = [np.zeros((1, n*n, channels), np.float32)
                   for n in (52, 26, 13) for channels in (80, 32)]
        center = 26*52+26
        outputs[0][0, center, 56] = .8
        outputs[0][0, center+1, 56] = .7
        outputs[0][0, center+8, 56] = .38
        outputs[0][0, center-8, [0, 68]] = [.91, .8]
        boxes = auto.decode(outputs, 416, 208, 0, 104)
        self.assertEqual([label for label, _ in boxes], ['Chair'])
        np.testing.assert_allclose(boxes[0][1], np.array([183.5, 79.5, 239.5, 135.5])/[416,208,416,208])

    def test_rejects_occluders_background_and_conflicting_masks(self):
        img = np.zeros((240, 320, 3), np.uint8)
        img[60:180, 100:200] = [155, 72, 43]
        owner = np.indices(img.shape[:2])[0]//40
        box = ('Chair', np.array([.24, .15, .71, .86]))
        # Only small patches of a triangle are inside the mask.
        self.assertFalse(auto.observations(img, (img, owner), [box], 6))
        owner = np.where(img[:, :, 0] > 0, owner, -1)
        self.assertEqual(auto.observations(img, (img, owner), [box], 6),
                         [('Chair', {1, 2, 3, 4})])
        self.assertFalse(auto.observations(img, (255-img, owner), [box], 6))
        self.assertFalse(auto.observations(img, (img, owner), [box, box], 6))

    def test_distinguishes_two_chairs_and_vetoes_a_single_conflict(self):
        one, two = ('Chair', set(range(6))), ('Chair', set(range(6, 12)))
        parts, votes = auto.associate([[one, two], [two, one], [('Sofa', {0, 1, 2})]], 12)
        self.assertEqual([p['label'] for p in parts], ['Chair', 'Chair', 'Sofa'])
        xyz = np.zeros((12, 3, 3))
        xyz[:, :, 2] = -3
        poses = [dict(R=np.eye(3), t=np.array([x, 0, 0])) for x in [0., .4, .8]]
        np.testing.assert_array_equal(consensus(xyz, poses, votes), [0]*3+[1]*3+[2]*6)
        np.testing.assert_array_equal(consensus(xyz, poses[:1]*3, votes), np.zeros(12))

    def test_registered_images_to_locked_suggestions_without_frame_identifiers(self):
        raw = _fixture()
        mesh, view, png = load(raw)
        ref, size = camera(view)
        with TemporaryDirectory() as folder:
            files, detections = [], []
            for i, offset in enumerate([-.12, .12]):
                pose = dict(ref, t=np.array([offset, 0., 0.]))
                image, owner = raster(mesh, pose, size)
                path = Path(folder)/f'secret-{i}.png'
                self.assertTrue(cv2.imwrite(str(path), image))
                files.append(path)
                boxes = []
                for j in range(2):
                    y, x = np.nonzero((owner >= 0) & (mesh[2][owner] == j))
                    box = np.array([x.min()-5, y.min()-5, x.max()+5, y.max()+5])/[*size, *size]
                    boxes.append(('Chair', box))
                detections.append(boxes)
            # Simulate detector rectangles only. Exercise actual registration,
            # mask extraction, occlusion, cross-view association and GLB output.
            with patch.object(auto, 'detect', side_effect=detections):
                result, report = auto.auto_segment(raw, files)
            self.assertEqual(report['modelSha256'], _digest(result))
            self.assertIs(report['reviewRequired'], True)
            self.assertIs(report['measured'], False)
            self.assertEqual(len(report['segments']), 2)
            for item in report['segments']:
                self.assertFalse(item['editable'])
                self.assertIs(item['reviewRequired'], True)
                self.assertEqual(item['views'], 2)
                self.assertTrue(item['id'].startswith('surface-'))
                self.assertEqual(len(item['sourceIds']), 1)
            self.assertNotIn('secret-', json.dumps(report))
            output, new_view, new_png = load(result)
            self.assertEqual((new_view, new_png), (view, png))
            self.assertEqual(len(mesh[0]), len(output[0]))
            self.assertGreater(report['diagnostics']['labeledTriangles'], .7*len(mesh[0]))
            with self.assertRaisesRegex(auto.NoSuggestions, 'two different camera views'):
                auto.auto_segment(raw, [files[0]]*2)
            with patch.object(auto, 'detect', side_effect=detections), \
                    patch.object(auto, 'observations', return_value=[]):
                with self.assertRaisesRegex(auto.NoSuggestions, '4 boxes without enough matching'):
                    auto.auto_segment(raw, files)
            with patch.object(auto, 'detect', side_effect=detections), \
                    patch.object(auto, 'group', side_effect=auto.TooManyParts):
                with self.assertRaisesRegex(auto.NoSuggestions, 'exceeds'):
                    auto.auto_segment(raw, files)

    def test_cli_abstains_privately_when_no_items_are_visible(self):
        raw = _fixture()
        with TemporaryDirectory() as folder:
            root = Path(folder)
            model = root/'secret-room.glb'
            model.write_bytes(raw)
            target = root/'secret-output'
            for i in range(2):
                self.assertTrue(cv2.imwrite(str(root/f'secret-{i}.png'),
                                            np.full((300, 400, 3), i, np.uint8)))
            cli = Path(__file__).resolve().parents[1]/'segment-room.py'
            run = subprocess.run([sys.executable, str(cli), str(model), str(target),
                                  '--frames', str(root), '--auto'],
                                 cwd=root, capture_output=True, timeout=60)
            self.assertNotEqual(run.returncode, 0)
            self.assertIn(b'Registered 0 of 2 samples.', run.stderr)
            self.assertIn(b'overlapping frames', run.stderr)
            self.assertNotIn(b'secret-', run.stdout+run.stderr)
            self.assertFalse(target.exists())
