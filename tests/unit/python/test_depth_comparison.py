"""The evaluator should keep independent arms usable without stereo support."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'scripts'))
available = all(importlib.util.find_spec(k) for k in ('cv2', 'numpy', 'PIL', 'scipy'))
if available:
    import numpy as np
    from PIL import Image
    import feedforward_depth
    spec = importlib.util.spec_from_file_location('comparison', ROOT / 'tests/support/score-feedforward-depth.py')
    score = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(score)


@unittest.skipUnless(available, 'Requires OpenCV, NumPy, Pillow and SciPy')
class Comparison(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.root = Path(d.name)
        self.session = self.root/'session'
        self.session.mkdir()
        self.pred = self.root/'pred'
        self.rows = []

    def fixture(self, width=320):
        h = 224
        intr = dict(width=width, height=h, fx=384., fy=384., cx=width/2, cy=h/2, perFrame=True)
        image = io.BytesIO()
        Image.new('RGB', (width,h), '#aaa').save(image, 'JPEG')
        grid = np.full((h,width), 2., dtype='<f4')
        for mid in (72,216,360,504):
            ref = 'reference.f32' if mid == 72 else 'reference-%d.f32' % mid
            (self.root/ref).write_bytes(grid.tobytes())
            for n in (-1,0,1):
                i = mid+12*n
                name = f'kf-{i:05d}.jpg'
                (self.session/name).write_bytes(image.getvalue())
                self.rows.append(dict(index=i,file=name,arRunId='sim',epoch=0,scaleMode='webxr-metric',
                                      intrinsics=intr,pose=dict(position=dict(x=n*.125,y=0,z=0),
                                      rotation=dict(x=0,y=0,z=0,w=1))))
        self.update()
        feedforward_depth.infer(self.session,self.pred,lambda _:grid)

    def update(self):
        (self.session/'keyframes.jsonl').write_text(''.join(json.dumps(r)+'\n' for r in self.rows))

    def test_weak_scene_keeps_independent_scores(self):
        self.fixture()
        report = score.evaluate(self.root,self.pred,self.root/'out')
        self.assertEqual(report['raw']['scored'],320*224//4)
        self.assertGreater(report['twoNeighbors']['scored'],0)
        self.assertEqual(report['stereoScaled']['status'],'skipped')
        self.assertIsNone(report['stereoScaled']['over10cm'])
        self.assertFalse((self.root/'out/stereoScaled.glb').exists())

    def test_local_moge_contract_preserves_model_lens_and_filtered_depth(self):
        import rescan_depth
        self.fixture()
        name = 'microsoft/moge-2-vits-normal'
        def predict(image, degrees):
            self.assertAlmostEqual(degrees, 2*np.rad2deg(np.arctan(160/384)))
            self.assertEqual(image.size, (320, 224))
            return np.full((224, 320), 2., np.float32)
        candidate = self.root/'candidate'
        with patch.object(rescan_depth, 'load_model', return_value=predict):
            rescan_depth.predict_sweep(self.session, candidate, name, None, 'cpu')
        report = score.evaluate(self.root, candidate, self.root/'result')
        self.assertEqual(report['raw']['model'], name)
        self.assertEqual(report['raw']['checkpoint'], rescan_depth.CHECKPOINTS[name][1])
        self.assertFalse(report['raw']['measured'])
        self.assertEqual(report['raw']['over10cm'], 0)
        self.rows[3]['intrinsics']['fx'] += 1
        self.update()
        with self.assertRaisesRegex(ValueError, 'calibration'):
            score.reconstruct(self.session, candidate)

    def test_stereo_lens_does_not_resize_predictions_or_references(self):
        from types import SimpleNamespace
        self.fixture(1024)
        stereo = [SimpleNamespace(rows=self.rows[i:i+3],depth=np.ones((210,960))) for i in range(0,12,3)]
        with patch.object(score.stereo,'solve_sweeps',return_value=(stereo,[])):
            report = score.evaluate(self.root,self.pred,self.root/'out')
        self.assertEqual(report['raw']['scored'],1024*224//4)
        self.assertEqual(report['raw']['over10cm'],0)
        self.assertEqual(report['stereoScaled']['status'],'skipped')

    def test_stale_or_cross_epoch_still_fails(self):
        self.fixture()
        self.rows[1]['epoch'] = 1
        self.update()
        with self.assertRaisesRegex(ValueError,'tracking frame'):
            score.reconstruct(self.session,self.pred)
        self.rows[1]['epoch'] = 0
        self.update()
        (self.pred/'kf-00072.f32').write_bytes(b'bad')
        with self.assertRaisesRegex(ValueError,'Stale'):
            score.reconstruct(self.session,self.pred)

    def test_unverified_map_revision_or_camera_is_refused(self):
        import mapanything_worker as model
        self.fixture()
        file = self.pred/'predictions.json'
        meta = json.loads(file.read_text())
        meta.update(model=model.MODEL, revision='other', measured=False)
        file.write_text(json.dumps(meta))
        with self.assertRaisesRegex(ValueError,'Unexpected predictor'):
            score.reconstruct(self.session,self.pred)
        meta.update(revision=model.REVISION, sourceRevision=model.SOURCE, checkpointSha256=model.WEIGHTS_SHA,
                    mode='posed', method='mapanything-apache', groupSize=3)
        file.write_text(json.dumps(meta))
        with self.assertRaisesRegex(ValueError,'calibration'):
            score.reconstruct(self.session,self.pred)
        for frame,row in zip(meta['frames'],self.rows):
            frame['captureSha256']=hashlib.sha256(json.dumps(row,sort_keys=True).encode()).hexdigest()
        file.write_text(json.dumps(meta))
        evaluated=score.evaluate(self.root,self.pred,self.root/'out')
        self.assertEqual(evaluated['raw']['model'],model.MODEL)
        self.assertFalse(evaluated['raw']['measured'])
        self.rows[0]['pose']['position']['x']+=.01
        self.update()
        with self.assertRaisesRegex(ValueError,'calibration'):
            score.reconstruct(self.session,self.pred)
