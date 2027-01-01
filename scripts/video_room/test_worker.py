"""Local worker integration with a synthetic phone export."""
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from .test_solve import _sequence
from . import worker
from .worker import inventory


class WorkerTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.source = self.home/'private-source'
        self.target = self.home/'private-output'
        self.room = self.source/'walk-1'/'room-1-epoch-0'
        self.part = self.room/'part-1'
        self.part.mkdir(parents=True)
        self.files = []
        self.rows = []
        for i, image in enumerate(_sequence(self.part, 'walk', count=10)):
            path = self.part/f'frame-{i:06}.jpg'
            self.files.append(image.rename(path))
            self.rows.append(dict(file=f'part-1/{path.name}', timestamp=i*150, scaleMode='native-metric',
                                  position=[1,2,3], rotation=[0,0,0,1], lens=dict(width=288, height=196,
                                  fx=250, fy=250, cx=144, cy=98, fovYDeg=43)))
        self.manifest = self.room/'poses.json'
        self.save()

    def save(self):
        self.manifest.write_text(json.dumps(dict(version=1, frames=self.rows)))

    def invoke(self, *flags):
        run = subprocess.run([sys.executable, '-m', 'scripts.video_room.worker', str(self.source),
                              str(self.target), *flags], cwd=Path(__file__).resolve().parents[2],
                             capture_output=True, timeout=150)
        self.assertNotIn(b'private-', run.stdout+run.stderr)
        return run

    def test_real_reconstruction_resume_and_independent_failure(self):
        bad = self.room.parent/'room-2-epoch-3'
        (bad/'part-1').mkdir(parents=True)
        image = self.files[0]
        (bad/'part-1'/image.name).write_bytes(image.read_bytes())
        (bad/'poses.json').write_text(json.dumps(dict(version=1, frames=self.rows[:1])))
        flags = ('--dense', '--photo-detail')
        first = self.invoke(*flags)
        self.assertEqual(first.returncode, 1, first)
        self.assertIn(b'room-1-epoch-0-part-1 finished', first.stdout)
        self.assertIn(b'room-2-epoch-3-part-1 failed', first.stdout)
        room = self.target/'walk-1-room-1-epoch-0-part-1'
        self.assertFalse((self.target/'walk-1-room-2-epoch-3-part-1').exists())
        model = room/'room.glb'
        review = room/'review.json'
        self.assertIn('appearance', json.loads(review.read_bytes())['geometry'])
        self.assertFalse(json.loads(review.read_bytes())['measured'])
        self.assertEqual(model.read_bytes()[:4], b'glTF')
        if os.name == 'posix':
            self.assertEqual(self.target.stat().st_mode & 0o077, 0)
        modified = model.stat().st_mtime_ns
        self.assertEqual(self.invoke(*flags).returncode, 2)
        self.assertEqual(self.invoke('--resume').returncode, 2)
        retry = self.invoke('--resume', *flags)
        self.assertEqual(retry.returncode, 1)
        self.assertIn(b'verified', retry.stdout)
        self.assertIn(b'failed', retry.stdout)
        self.assertEqual(model.stat().st_mtime_ns, modified)
        self.rows[0]['timestamp'] += 1
        self.save()
        self.assertEqual(self.invoke('--resume', *flags).returncode, 2)
        self.rows[0]['timestamp'] -= 1
        self.save()
        original = image.read_bytes()
        image.write_bytes(self.files[1].read_bytes())
        self.assertEqual(self.invoke('--resume', *flags).returncode, 2)
        image.write_bytes(original)
        for path in (model, review):
            data = path.read_bytes()
            path.write_bytes(data+b' ')
            run = self.invoke('--resume', *flags)
            self.assertIn(b'blocked', run.stdout)
            self.assertEqual(path.read_bytes(), data+b' ')
            path.write_bytes(data)
        self.assertFalse(list(self.home.glob('.scan-*')))

    def test_rejects_inexact_manifests_and_invalid_poses(self):
        for patch in (dict(file='../image.jpg'), dict(file='part-2/frame-000000.jpg'),
                      dict(file='part-1/frame-000001.jpg'), dict(lens=dict(width=288)),
                      dict(rotation=[0,0,0,0]), dict(timestamp=float('nan')), dict(scaleMode='meters')):
            original = self.rows[0]
            self.rows[0] = dict(original, **patch)
            self.save()
            with TemporaryDirectory() as temp, self.assertRaises((KeyError, ValueError)):
                inventory(self.source, Path(temp))
            self.rows[0] = original
        self.save()
        (self.part/'unlisted.jpg').write_bytes(self.files[0].read_bytes())
        self.assertEqual(self.invoke().returncode, 2)
        self.assertFalse(self.target.exists())

    def test_reject_links_above_or_inside_archive_and_output(self):
        link = self.home/'link'
        try:
            link.symlink_to(self.home, target_is_directory=True)
        except OSError:
            self.skipTest('Local symlinks unavailable')
        self.target = link/'private-output'
        self.assertEqual(self.invoke().returncode, 2)
        self.target = self.home/'private-output'
        path = self.files[0]
        path.unlink()
        path.symlink_to(self.files[1])
        self.assertEqual(self.invoke().returncode, 2)
        self.assertFalse(self.target.exists())

    def test_resume_missing_result_after_interruption_then_reject_extra_files(self):
        args = SimpleNamespace(source=self.source, output=self.target, resume=False,
                               dense=False, photo_detail=False, max_frames=32)
        with patch.object(worker, 'process', side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            worker.run(args)
        self.assertEqual([f.name for f in self.target.iterdir()], ['queue.json'])
        run = self.invoke('--resume')
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn(b'finished', run.stdout)
        room = self.target/'walk-1-room-1-epoch-0-part-1'
        self.assertEqual(self.invoke('--resume').returncode, 0)
        note = room/'user-note'
        note.write_text('keep')
        self.assertIn(b'blocked', self.invoke('--resume').stdout)
        self.assertEqual(note.read_text(), 'keep')

    def test_partial_queue_and_in_tree_destination_refused(self):
        self.target.mkdir()
        note = self.target/'user-note'
        note.write_text('keep')
        self.assertEqual(self.invoke('--resume').returncode, 2)
        self.assertEqual(note.read_text(), 'keep')
        self.target = self.source/'results'
        self.assertEqual(self.invoke().returncode, 2)
        self.assertFalse(self.target.exists())
