"""Offline checks. All image data comes from the procedural test fixture."""
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

import cv2
import numpy as np

from .frames import prepare, strongest_segment
from .quality import render
from .test_solve import _sequence

CLI = Path(__file__).resolve().parents[1] / 'video-room.py'


class PipelineTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.source = self.home / 'source'
        self.source.mkdir()
        self.work = self.home / 'work'
        self.work.mkdir()

    def invoke(self, *args):
        return subprocess.run([sys.executable, str(CLI), *map(str, args)], cwd=self.home,
                              capture_output=True, timeout=150)

    def test_video_to_local_editor_and_no_overwrite(self):
        _sequence(self.source, 'walk')
        clip = self.home / 'private name.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'image2', '-framerate', '4',
                        '-i', str(self.source / 'private-%d.jpg'), '-vcodec', 'mpeg4',
                        '-q:v', '2', '-metadata', 'title=private note', str(clip)], check=True)
        output = self.home / 'proposal'
        result = self.invoke('--focal-px', '250', clip, output)
        self.assertEqual(result.returncode, 0, result.stderr[-600:])
        self.assertEqual(sorted(file.name for file in output.iterdir()), ['review.json', 'room.glb'])
        raw = (output/'room.glb').read_bytes()
        doc = json.loads(raw[20:20+struct.unpack_from('<I',raw,12)[0]])
        self.assertFalse(doc['scenes'][0]['extras']['measured'])
        self.assertNotIn('uri', doc['images'][0])
        self.assertNotIn('uri', doc['buffers'][0])
        info = (output/'review.json').read_bytes()
        for marker in (b'private-', b'private name', b'private note', str(self.home).encode()):
            self.assertNotIn(marker, raw+info)
        report = json.loads(info)
        self.assertEqual(report['tracking']['registered_frames'], 8)
        self.assertEqual(report['withheld']['attempted'], 0)
        self.assertGreater(report['geometry']['triangles'], 0)
        self.assertNotEqual(self.invoke(clip, output).returncode, 0)
        self.assertEqual(raw, (output/'room.glb').read_bytes())
        self.assertFalse(list(self.home.glob('.scan-work-*')))

    def test_rejects_playlist_flat_frames_and_partial_output(self):
        stream = self.home / 'playlist.mp4'
        stream.write_text('#EXTM3U\nhttps://example.invalid/stream.ts')
        out = self.home/'no'
        self.assertNotEqual(self.invoke(stream, out).returncode, 0)
        self.assertFalse(out.exists())
        for i in range(9):
            cv2.imwrite(str(self.source / f'{i}.png'), np.zeros((170, 240, 3), np.uint8))
        self.assertNotEqual(self.invoke('--frames', self.source, out).returncode, 0)
        self.assertFalse(out.exists())
        self.assertFalse(list(self.home.glob('.scan-work-*')))

    def test_missing_editor_runtime_leaves_no_partial_output(self):
        _sequence(self.source, 'walk')
        target = self.home/'separate'
        empty = self.home/'no-node'
        empty.mkdir()
        result = subprocess.run(
            [sys.executable, str(CLI), '--frames', '--editor', '--fast', '--focal-px', '250',
             str(self.source), str(target)],
            env=dict(os.environ, PATH=str(empty)), cwd=self.home, capture_output=True, timeout=150)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'Could not build the private editor', result.stderr)
        self.assertFalse(target.exists())
        self.assertFalse(list(self.home.glob('.scan-work-*')))

    def test_order_and_holdout_separation(self):
        _sequence(self.source, 'walk', count=16)
        walk = prepare(self.source, True, self.work, 8)
        self.assertEqual(len(walk.frames), 8)
        self.assertEqual(len(walk.checks), 5)
        self.assertTrue(set(walk.frames).isdisjoint(path for path, _ in walk.checks))

    def test_a_repeated_walk_is_not_independent_evidence(self):
        for i, path in enumerate(_sequence(self.source, 'walk')):
            shutil.copyfile(path, self.source/f'private-{i+8}.jpg')
        walk = prepare(self.source, True, self.work, 8)
        # Each repeated pair of bins selects the same sharper observation.
        # Only the remaining four distinct images can count as checks.
        import hashlib
        keys = [hashlib.sha256(p.read_bytes()).digest() for p, _ in walk.checks]
        self.assertGreater(len(keys), 0)
        self.assertLessEqual(len(keys), 4)
        self.assertEqual(len(set(keys)), len(keys))

    def test_no_joining_discontinuous_walks(self):
        _sequence(self.source, 'cut')
        walk = prepare(self.source, True, self.work, 8)
        with self.assertRaisesRegex(ValueError,'continuous'):
            strongest_segment(walk)

    def test_score_withheld_views_against_actual_output(self):
        _sequence(self.source, 'walk', count=16)
        output = self.home / 'report'
        result = self.invoke('--frames', '--max-frames', 8, '--focal-px', 250, self.source, output)
        self.assertEqual(result.returncode, 0, result.stderr[-600:])
        report = json.loads((output/'review.json').read_text())
        self.assertEqual(report['tracking']['registered_frames'], 8)
        self.assertEqual(report['withheld']['attempted'], 5)
        self.assertGreaterEqual(report['withheld']['registered'], 3)
        for view in report['withheld']['views']:
            self.assertTrue(.1 <= view['coverage'] <= 1)
            self.assertTrue(0 <= view['mean_rgb_error'] < 45)

    def test_dense_includes_stereo_and_refuses_fast(self):
        _sequence(self.source, 'walk')
        output = self.home/'dense'
        invalid = self.invoke('--frames', '--dense', '--fast', self.source, output)
        self.assertIn(b'not allowed with argument', invalid.stderr)
        self.assertFalse(output.exists())
        result = self.invoke('--frames', '--focal-px', 250, '--dense', self.source, output)
        self.assertEqual(result.returncode, 0, result.stderr[-600:])
        report = json.loads((output/'review.json').read_text())
        for name in ('refined_points', 'stereo_points', 'dense_points'):
            self.assertIn(name, report['tracking'])
        self.assertFalse(report['geometry']['measured'])
        self.assertEqual(report['geometry']['bytes'], (output/'room.glb').stat().st_size)

    def test_baked_photos_keep_independent_checks_and_unscaled_output(self):
        _sequence(self.source, 'walk', count=16)
        output = self.home/'photos'
        result = self.invoke('--frames', '--focal-px', 250, '--max-frames', 8, '--dense',
                             '--photo-detail', self.source, output)
        self.assertEqual(result.returncode, 0, result.stderr[-600:])
        report = json.loads((output/'review.json').read_text())
        self.assertFalse(report['geometry']['measured'])
        stats = report['geometry']['appearance']
        self.assertEqual(stats['source_views'], 8)
        self.assertGreater(stats['corroborated_texels'], 100)
        self.assertGreaterEqual(stats['inferred_triangles'], stats['additional_proposal_triangles'])
        self.assertEqual(report['withheld']['attempted'], 5)
        self.assertGreaterEqual(report['withheld']['registered'], 3)

    def test_reprojection_checks_depth_and_barycentric_interpolation(self):
        camera = dict(K=np.eye(3), R=np.eye(3), t=np.zeros(3))
        xy = np.array([[1,1,1],[7,1,1],[1,7,1]], float)
        mesh = (np.array([xy*2,xy]), np.array([[[.75,.5]]*3, [[.25,.5]]*3]),
                np.array([0,1]), ['back','front'], np.array([[[30,50,70],[0,255,0]]],np.uint8))
        rgb, owner = render(mesh,camera,8,8,8)
        self.assertEqual(owner[2,2],1)
        self.assertEqual(owner[7,7],-1)
        np.testing.assert_array_equal(rgb[2,2],[30,50,70])
