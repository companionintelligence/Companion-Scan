"""Offline candidate checks with a fake predictor. No model download or GPU."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest

root = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(root/'scripts'))
available = all(importlib.util.find_spec(n) for n in ('numpy', 'PIL', 'scipy', 'cv2'))
if available:
    import numpy as np
    from PIL import Image
    import feedforward_depth as ff
    spec = importlib.util.spec_from_file_location('score', root/'tests/support/score-feedforward-depth.py')
    score = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(score)


@unittest.skipUnless(available, 'Needs numpy, Pillow, scipy and OpenCV')
class DepthPilot(unittest.TestCase):
    def setUp(self):
        b = io.BytesIO()
        Image.new('RGB', (4, 2)).save(b, format='JPEG')
        self.image = b.getvalue()
        self.row = dict(index=1, file='kf-00001.jpg', intrinsics=dict(width=4, height=2))

    def test_prediction_hash_and_validity_without_source_changes(self):
        with tempfile.TemporaryDirectory() as path:
            s = Path(path)
            (s/'keyframes.jsonl').write_text(json.dumps(self.row))
            (s/self.row['file']).write_bytes(self.image)
            values = [[0., -1, 20, 21], [np.inf, np.nan, 1., 2.]]
            info = ff.infer(s, s/'results', lambda im: values)
            frame = info['frames'][0]
            self.assertTrue(info['experimental'])
            self.assertEqual(frame['valid'], 3)
            raw = (s/'results/kf-00001.f32').read_bytes()
            self.assertEqual(hashlib.sha256(raw).hexdigest(), frame['depthSha256'])
            self.assertEqual(hashlib.sha256(self.image).hexdigest(), frame['imageSha256'])
            np.testing.assert_array_equal(np.frombuffer(raw, '<f4'), [0, 0, 20, 0, 0, 0, 1, 2])
            with self.assertRaises(FileExistsError):
                ff.infer(s, s/'results', lambda im: values)
            self.assertFalse((s/'depth').exists())

    def test_reject_empty_and_wrong_size(self):
        for values in (np.zeros((2, 4)), np.ones((4, 2))):
            with self.assertRaises(ValueError):
                ff.depth_candidate(self.row, self.image, lambda im: values)

    def test_scale_ignores_entire_test_lattice_and_sparse_support(self):
        model = np.ones((32, 8))
        stereo = 1.5*model
        stereo[::2] = 21.
        self.assertEqual(score.scale_from_stereo(model, stereo), 1.5)
        stereo[1, 1] = 0
        self.assertIsNone(score.scale_from_stereo(model, stereo))

    def test_experimental_points_are_distinguishable_in_a_generic_viewer(self):
        raw = score.stereo.glb(np.ones((1, 3)), np.ones((1, 3), dtype='uint8'),
                               {'measured': False}, name='Experimental feed-forward depth')
        length = int.from_bytes(raw[12:16], 'little')
        node = json.loads(raw[20:20+length])['nodes'][0]
        self.assertEqual(node['name'], 'Experimental feed-forward depth')
        self.assertFalse(node['extras']['measured'])

    def test_projection_rejects_occluded_behind_and_outside_samples(self):
        row = dict(intrinsics=dict(width=200, height=200, fx=170, fy=170, cx=100.5, cy=100.5, perFrame=True),
                   pose=dict(position=dict(x=0, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1)))
        xyz = np.array([[0, 0, -2], [0, 0, -2.1], [0, 0, 2], [2, 0, -2]])
        np.testing.assert_array_equal(score.agrees(xyz, row, np.full((200, 200), 2.)),
                                      [True, False, False, False])
