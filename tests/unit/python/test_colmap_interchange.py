"""Exercise the local exchange using non-sequential IDs and two lenses of equal size."""
import importlib.util
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[3]/'scripts'))
available = all(importlib.util.find_spec(n) for n in ('numpy', 'scipy', 'PIL'))
if available:
    import numpy as np
    from PIL import Image
    import colmap_interchange as ci


@unittest.skipUnless(available, 'Needs numpy, scipy and Pillow')
class Interchange(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source, self.output = self.root/'dataset', self.root/'result'
        self.sparse = self.source/'sparse'/'0'
        self.images = self.source/'images'
        self.sparse.mkdir(parents=True)
        self.images.mkdir()
        (self.sparse/'cameras.txt').write_text(
            '7 PINHOLE 64 48 53 54 32 24\n24 PINHOLE 64 48 51 52 31.5 24\n')
        self.a = '12 1 0 0 0 0 0 0 24 a.jpg\n'
        self.b = '4 0.7071067811865476 0 0.7071067811865476 0 -3 -2 1 7 b.png\n'
        self.frames = self.sparse/'images.txt'
        self.frames.write_text('# images\n'+self.a+'1.5 2 11 5 7 -1\n'+self.b+'\n')
        (self.sparse/'points3D.txt').write_text('11 1 2 3 250 110 10 0.001 12 0\n')
        for name in ('a.jpg', 'b.png'):
            Image.new('RGB', (64, 48), 'blue').save(self.images/name)

    def test_two_equal_size_lenses_seeds_and_rotated_pose_round_trip(self):
        info = ci.exchange('import', self.source, self.output)
        self.assertEqual(info['scale'], 'unverified')
        self.assertFalse(info['tracksPreserved'])
        self.assertEqual([i['transcoded'] for i in info['images']], [False, True])
        self.assertEqual((self.output/'kf-00000.jpg').read_bytes(), (self.images/'a.jpg').read_bytes())
        self.assertEqual(struct.unpack('<fffBBB', (self.output/'colmap.point-cloud.ply').read_bytes()[-15:]),
                         (1., 2., 3., 250, 110, 10))
        target = self.root/'export'
        ci.exchange('export', self.output, target)
        self.assertEqual((target/'sparse/0/points3D.txt').read_text().split(), '11 1.0 2.0 3.0 250 110 10 0'.split())
        ci.exchange('import', target, self.root/'again')
        rows = list(ci.source_frames(self.root/'again'))
        self.assertEqual([c['fy'] for _, c, _ in rows], [52, 54])
        m = rows[1][2]
        np.testing.assert_allclose(-m[:, :3].T @ m[:, 3], [1, 2, 3])
        self.assertFalse((self.output/'keyframes.jsonl').exists())

    def test_reject_expanded_jpeg_before_committing_import(self):
        self.frames.write_text(self.b+'\n')
        limit = (self.images/'b.png').stat().st_size
        with mock.patch.object(ci, 'MAX_PHOTO_BYTES', limit, create=True):
            with self.assertRaisesRegex(ValueError, 'Converted photo'):
                ci.exchange('import', self.source, self.output)
        self.assertFalse(self.output.exists())

    def test_a_folder_that_takes_the_name_meanwhile_is_kept(self):
        import_model = ci.import_model

        def while_importing(source, folder):
            self.output.mkdir()
            (self.output/'notes.txt').write_text('mine')
            return import_model(source, folder)

        with mock.patch.object(ci, 'import_model', while_importing), self.assertRaises(OSError):
            ci.exchange('import', self.source, self.output)
        self.assertEqual([p.name for p in self.output.iterdir()], ['notes.txt'])
        self.assertCountEqual([p.name for p in self.root.iterdir()], ['dataset', 'result'])

    def test_native_ar_camera_and_mixed_epochs(self):
        fn = self.root/'walk'
        fn.mkdir()
        row = dict(index=60, file='kf-00060.jpg', arRunId='capture', epoch=1, scaleMode='webxr-metric',
                   intrinsics=dict(width=64, height=48, fx=50, fy=50, cx=32, cy=24, perFrame=True),
                   pose=dict(position=dict(x=1, y=2, z=3), rotation=dict(x=0, y=0, z=0, w=1)))
        (fn/row['file']).write_bytes((self.images/'a.jpg').read_bytes())
        ledger = fn/'keyframes.jsonl'
        ledger.write_text(json.dumps(row))
        ci.exchange('export', fn, self.output)
        ci.exchange('import', self.output, self.root/'again')
        matrix = next(ci.source_frames(self.root/'again'))[2]
        np.testing.assert_allclose(matrix @ [1, 3, 1, 1], [0, -1, 2])
        ledger.write_text(json.dumps(row)+'\n'+json.dumps(dict(row, epoch=2)))
        with self.assertRaisesRegex(ValueError, 'tracking frame'):
            ci.exchange('export', fn, self.root/'mixed')

    def test_reject_malformed_features_and_invalid_pose_without_partial_import(self):
        for text in (self.a+self.b+'\n', self.a, self.a+'nan 2 11\n', self.a+'1 2 bad\n',
                     self.a+'\n'+self.a+'\n', self.a.replace('12 1', '12 3')+'\n',
                     self.a.replace('a.jpg', '../a.jpg')+'\n', self.a.replace('24 a', '8 a')+'\n'):
            self.frames.write_text(text)
            with self.subTest(text=text), self.assertRaises(ValueError):
                ci.exchange('import', self.source, self.output)
            self.assertFalse(self.output.exists())

    def test_reject_links_wrong_size_and_overwrite(self):
        symlink = self.images/'a.jpg'
        symlink.rename(self.root/'outside.jpg')
        symlink.symlink_to(self.root/'outside.jpg')
        with self.assertRaises(ValueError):
            ci.exchange('import', self.source, self.output)
        symlink.unlink()
        Image.new('RGB', (65, 48)).save(symlink)
        with self.assertRaises(ValueError):
            ci.exchange('import', self.source, self.output)
        self.output.mkdir()
        with self.assertRaisesRegex(ValueError, 'new output'):
            ci.exchange('import', self.source, self.output)
        with self.assertRaisesRegex(ValueError, 'outside'):
            ci.exchange('import', self.source, self.source/'more')

    def test_reject_distortion_seed_nan_and_ambiguous_calibration(self):
        (self.sparse/'points3D.txt').write_text('3 nan 1 2 3 4 5 0\n')
        with self.assertRaisesRegex(ValueError, 'seed'):
            ci.exchange('import', self.source, self.output)
        (self.sparse/'points3D.txt').write_text('')
        ci.exchange('import', self.source, self.output)
        path = self.output/'colmap.poses.json'
        data = json.loads(path.read_text())
        del data['frames'][0]['cameraIndex']
        path.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, 'Ambiguous lens'):
            ci.exchange('export', self.output, self.root/'bad')
        (self.sparse/'cameras.txt').write_text('7 OPENCV 64 48 53 54 32 24 0 0 0 0\n')
        with self.assertRaisesRegex(ValueError, 'PINHOLE'):
            ci.exchange('import', self.source, self.root/'bad')

    def test_registered_poses_and_untracked_seeds_survive_colmap_converter(self):
        """Exercise a real COLMAP binary when installed, with no database or solver."""
        from shutil import copytree, which
        from subprocess import run

        converter = which('colmap')
        if converter is None:
            self.skipTest('COLMAP is unavailable')
        ci.exchange('import', self.source, self.output)
        export = self.root/'undistorted'
        ci.exchange('export', self.output, export)
        binary = self.root/'binary'
        converted = self.root/'converted'
        text = converted/'sparse'/'0'
        binary.mkdir()
        text.mkdir(parents=True)
        for src, dest, fmt in [(export/'sparse'/'0', binary, 'BIN'), (binary, text, 'TXT')]:
            run([converter, 'model_converter', '--input_path', str(src), '--output_path', str(dest),
                 '--output_type', fmt], cwd=self.root, check=True, capture_output=True, timeout=30)
        copytree(export/'images', converted/'images')
        target = self.root/'reader'
        meta = ci.exchange('import', converted, target)
        self.assertEqual(meta['seeds'], 1)
        self.assertEqual((target/'colmap.point-cloud.ply').read_bytes(),
                         (self.output/'colmap.point-cloud.ply').read_bytes())
        cameras = {name: (cam, pose) for name, cam, pose in ci.source_frames(self.output)}
        imported = {r['file']: r['source'] for r in meta['images']}
        self.assertCountEqual(imported.values(), cameras.keys())
        for name, cam, pose in ci.source_frames(target):
            expected, transform = cameras[imported[name]]
            self.assertEqual(cam, expected)
            np.testing.assert_allclose(pose, transform, atol=1e-12)
