"""Scenery cannot add geometry or fake coverage, including on perfect RGB matches."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import cv2
import numpy as np

from . import distant, scenery, splat_score as score, train_splat as app
from .test_splat_score import write, gaussian, camera


class DirectionalTraining(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.train = Path(temp.name)
        self.frames = []
        self.mask = np.zeros((64, 64), bool)
        self.mask[10:54, 16:48] = True
        for i in range(5):
            matrix = np.eye(4)
            matrix[0, 3] = i/5
            f = dict(file_path=f'{i}.png', w=64, h=64, cx=32, cy=32, fl_x=50, fl_y=50,
                     transform_matrix=matrix.tolist())
            img = np.full((64, 64, 3), [10, 110, 200], np.uint8)
            if i == 0:
                img[23:36, 22:34] = 240
            self.assertTrue(cv2.imwrite(str(self.train/f['file_path']), img))
            self.frames.append(f)

    def separate(self):
        return distant.separate(self.train, self.frames, [], lambda f, p: self.mask.copy())

    def test_multiple_observations_preserve_near_occluders_and_mask_only_the_interior(self):
        data = self.separate()
        rgba = data['rgba']
        self.assertTrue(np.all(rgba[rgba[:, :, 3] > 0, :3] == [200, 110, 10]))
        self.assertTrue(np.all(rgba[0] == 0))
        for i in range(5):
            a = cv2.imread(str(self.train/f'{i}.png'), cv2.IMREAD_UNCHANGED)
            self.assertTrue(np.all(a[~self.mask, 3] == 255))
            self.assertEqual(a[30, 27, 3], 255 if i == 0 else 0)
            self.assertTrue(np.all(a[40, 31] == 0))

    def test_stationary_camera_or_unobserved_panes_cannot_supply_a_background(self):
        for f in self.frames:
            f['transform_matrix'] = np.eye(4).tolist()
        with self.assertRaises(ValueError):
            self.separate()
        for value in (True, False):
            self.mask[:] = value
            with self.assertRaises(ValueError):
                self.separate()

    def test_disagreeing_photos_do_not_create_colour(self):
        for i in range(5):
            cv2.imwrite(str(self.train/f'{i}.png'), np.full((64, 64, 3), i*60, np.uint8))
        with self.assertRaises(ValueError):
            self.separate()

    def test_binds_ply_preserves_gaussians_and_rejects_stale_calibration(self):
        model = self.train/'room.ply'
        original = write(model, gaussian())
        data = self.separate()
        digest, metadata, bg = app._pair(model, data)
        self.assertEqual(digest, hashlib.sha256(model.read_bytes()).hexdigest())
        np.testing.assert_array_equal(original.centres, score.load(model).centres)
        np.testing.assert_array_equal(data['rgba'], bg.rgba)
        with self.assertRaises(ValueError):
            app._pair(model, data)
        with self.assertRaises(ValueError):
            scenery.decode('0'*64, metadata)
        path = self.train/'panes.json'
        path.write_text(json.dumps(dict(calibration='a'*64)))
        with patch.object(app.panes, 'triangulate') as solve, \
                patch('scripts.video_room.pane_picker.calibration', return_value='b'*64):
            with self.assertRaisesRegex(ValueError, 'do not match'):
                app._extract_scenery(self.train, path)
            solve.assert_not_called()

    def test_perfect_scenery_cannot_rescue_absent_3d_coverage(self):
        path = self.train/'empty.ply'
        model = write(path, gaussian(p=(0, 0, 3)))
        data = self.separate()
        bg = scenery.decode('0'*64, scenery.encode('0'*64, **data))
        views = []
        for i in range(10):
            c = camera()
            c['R'] = np.diag([1., -1., -1.])
            c['t'][0] = i*.1
            image, alpha = score.render(model, **c, width=64, height=64, background=bg)
            self.assertTrue(np.any(image))
            self.assertFalse(np.any(alpha))
            image[0, 0, 0] = i
            views.append(dict(image=image, **c))
        result = score.score(path, views, seed=np.eye(3), background=bg)
        self.assertEqual(result['scored'], 10)
        self.assertEqual(result['coverage'], 0)
        self.assertGreater(result['psnr'], 40)
        self.assertFalse(result['passed'])
        self.assertIn('geometry', result['reasons'])
        self.assertIn('coverage', result['reasons'])

    def test_picker_never_runs_brush_or_receives_withheld_photos(self):
        target = self.train/'private.html'
        with patch.object(app, 'prepare_splat', return_value=(self.train, [None]*10, {})), \
                patch('scripts.video_room.pane_picker.write_picker') as picker, \
                patch.object(app, 'fit') as brush:
            self.assertEqual(app.build(self.train, True, target, None, 96, pick=True), 0)
            picker.assert_called_once_with(self.train, target)
            brush.assert_not_called()
