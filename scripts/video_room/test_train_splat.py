"""Exercise the GPU boundary with a stub. The CPU renderer has separate analytic tests."""
import argparse
import hashlib
import json
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from . import train_splat as app


class TrainingTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).resolve()
        self.frames = self.root/'source'
        self.frames.mkdir()
        self.out = self.root/'output'
        self.args = argparse.Namespace(source=self.frames, output=self.out, frames=True, archive=False,
                                       max_frames=64)

    def test_archive(self):
        archive = self.root/'walk.zip'
        name = 'walk-1/room-2-epoch-3'
        frame = dict(file='part-1/frame-000004.jpg', position=[0, 1, 2], rotation=[0, 0, 0, 1],
                     timestamp=10)
        with zipfile.ZipFile(archive, 'w') as z:
            z.writestr(name+'/'+frame['file'], b'\xff\xd8\xffabc\xff\xd9')
            z.writestr(name+'/poses.json', json.dumps(dict(version=1, frames=[frame])))
        self.args.source = archive
        self.args.archive, self.args.frames = True, False

        def segment(source, folder, target, binary, limit):
            self.assertTrue(folder)
            self.assertEqual(target.name, 'walk-1-room-2-epoch-3-part-1')
            self.assertEqual([f.name for f in source.iterdir()], ['frame-000004.jpg'])
            return 3

        with patch.object(app, 'brush_binary', return_value='brush'), patch.object(app, 'build', segment):
            self.assertEqual(app.run(self.args), 3)
        self.assertFalse(list(self.root.glob('.scan-*')))

    def test_archive_rejects_aliases_links_and_unknown_members(self):
        for i, name in enumerate(['../leak.jpg', '/absolute', 'poses.json', 'walk-1/room-1-epoch-0/poses.json']):
            with self.subTest(member=name):
                scratch = self.root/str(i)
                scratch.mkdir()
                path = self.root/'walk.zip'
                info = zipfile.ZipInfo(name)
                if i == 3:
                    info.external_attr = (stat.S_IFLNK | 0o777) << 16
                with zipfile.ZipFile(path, 'w') as z:
                    z.writestr(info, b'not an image')
                with self.assertRaises(ValueError):
                    app.unpack(path, scratch)
        self.assertFalse((self.root/'leak.jpg').exists())

    def test_no_overwrite(self):
        self.out.mkdir()
        with self.assertRaises(ValueError):
            app.run(self.args)
        self.args.output = self.frames/'exposed'
        with self.assertRaises(ValueError):
            app.run(self.args)

    def test_trainer_missing_or_wrong_release(self):
        with patch.object(app.shutil, 'which', return_value=None):
            with self.assertRaises(ValueError):
                app.brush_binary()
        with patch.object(app.shutil, 'which', return_value='brush'), \
             patch.object(app.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, b'unknown')):
            with self.assertRaises(ValueError):
                app.brush_binary()

    @staticmethod
    def prepare(source, folder, scratch, count):
        train = scratch/'train'
        train.mkdir()
        frames = [dict(transform_matrix=[[1, 0, 0, i], [0, 1, 0, 1], [0, 0, 1, 0], [0, 0, 0, 1]],
                       h=240, fl_y=120) for i in range(18)]
        (train/'transforms.json').write_text(json.dumps(dict(frames=frames)))
        return train, [None]*10, dict(trainingFrames=18, registeredChecks=0,
                                     failures=[dict(sample=i+1, reason='pose') for i in range(10)])

    def invoke(self, output='complete'):
        def simulate(command, **options):
            self.assertEqual(command[0], 'brush')
            self.assertEqual(Path(command[1]).name, 'train')
            self.assertEqual(command[command.index('--total-steps')+1], '30000')
            self.assertNotIn('--eval-split-every', command)
            self.assertNotIn(str(self.frames), command)
            target = Path(command[command.index('--export-path')+1])
            self.assertFalse(list(target.iterdir()))
            model = 'room_30000.ply' if output != 'partial' else 'room_3000.ply'
            (target/model).write_bytes(b'stand-in for checked PLY')
            n = 17 if output == 'subset' else 18
            options['stdout'].write(f'Loaded dataset with {n} training, 0 eval views\n'.encode())
            if output != 'stopped':
                options['stdout'].write(b'Done training!\n')
            if output == 'timeout':
                raise subprocess.TimeoutExpired(command, 1)

        result = dict(passed=False, attempted=10, registered=0, scored=0, count=4000, degree=3,
                      worst=None, reasons=['registration'])
        with patch.object(app, 'prepare_splat', self.prepare), \
             patch.object(app, 'read_seed', return_value=range(250)), \
             patch.object(app, 'score', return_value=result) as scorer, \
             patch.object(app.subprocess, 'run', side_effect=simulate):
            code = app.build(self.frames, True, self.out, 'brush', 64)
            scorer.assert_called_once()
            return code

    def test_missing_views_stay_review_only_and_bind_model(self):
        self.assertEqual(self.invoke(), 3)
        self.assertEqual(set(p.name for p in self.out.iterdir()), {'room.ply', 'quality.json'})
        report = json.loads((self.out/'quality.json').read_text())
        model = (self.out/'room.ply').read_bytes()
        self.assertEqual(report['sha256'], hashlib.sha256(model).hexdigest())
        self.assertEqual(report['bytes'], len(model))
        self.assertEqual(report['iterations'], 30000)
        self.assertFalse(report['measured'])
        self.assertAlmostEqual(report['camera']['fovY'], 90)
        self.assertEqual(report['camera']['height'], 240)
        self.assertEqual(report['camera']['transform'][0][3], 9)
        self.assertFalse(report['quality']['passed'])
        self.assertNotIn(str(self.root), json.dumps(report))

    def test_failed_export_cannot_leave_a_pair(self):
        for kind in ['stopped', 'partial', 'timeout', 'subset']:
            with self.subTest(kind=kind):
                with self.assertRaises((ValueError, subprocess.TimeoutExpired)):
                    self.invoke(kind)
                self.assertFalse(self.out.exists())
                self.assertFalse(list(self.root.glob('.scan-*')))
