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


class AngleTest(unittest.TestCase):
    @staticmethod
    def frame(**kwargs):
        return dict(dict(transform_matrix=[[1, 0, 0, 0], [0, 1, 0, 0],
                                           [0, 0, 1, 0], [0, 0, 0, 1]],
                         w=200, h=100, cx=100, cy=50, fl_x=100, fl_y=50), **kwargs)

    def test_narrow_photos_can_miss_the_headset_edges(self):
        narrow = self.frame(fl_x=200, fl_y=100)
        angles = app.angle_check([narrow]*8)
        self.assertEqual(angles['supported'], angles['samples']//4)
        self.assertEqual(angles['thinBands'], ['top', 'bottom', 'left', 'right'])
        full = app.angle_check([self.frame()]*8)
        self.assertEqual(full['supported'], full['samples'])
        self.assertEqual(full['thinBands'], [])

    def test_forward_support_needs_a_second_photo(self):
        behind = self.frame()
        behind['transform_matrix'][0][0] = behind['transform_matrix'][2][2] = -1
        frames = [behind]*9
        frames[4] = self.frame()
        self.assertEqual(app.angle_check(frames)['supported'], 0)
        frames[0] = self.frame()
        frames[0]['transform_matrix'][0][3] = 500
        self.assertEqual(app.angle_check(frames)['supported'], 96*96)

    def test_orientation_and_principal_point(self):
        shifted = self.frame(cy=25, fl_y=75)
        self.assertEqual(app.angle_check([shifted]*8)['thinBands'], ['top', 'left', 'right'])
        turned = self.frame(cy=25, fl_y=75)
        turned['transform_matrix'][:2] = [[0, -1, 0, 3], [1, 0, 0, -2]]
        # A common world rotation leaves the estimate unchanged.
        self.assertEqual(app.angle_check([shifted]*8), app.angle_check([turned]*8))
        # A relative quarter turn covers more of the top, leaving one corner.
        self.assertEqual(app.angle_check([turned]*4 + [shifted]*5)['supported'], 96*96 - 32*32)

    def test_side_pass_in_the_middle_does_not_aim_the_viewer_at_an_uncovered_edge(self):
        # A long pass across a window can put an atypical heading in the middle.
        frames = [self.frame() for _ in range(9)]
        frames[4]['transform_matrix'][:3] = [[.8, 0, .6, 0], [0, 1, 0, 0], [-.6, 0, .8, 0]]
        self.assertIn('left', app.angle_check(frames)['thinBands'])
        index, angles = app.opening_view(frames)
        self.assertNotEqual(index, 4)
        self.assertEqual(angles['supported'], 96**2)
        self.assertEqual(angles, app.angle_check(frames, index))

    def test_unchanged_if_no_improvement_or_middle_already_covered(self):
        frames = [self.frame(fl_x=250) for _ in range(8)]
        self.assertEqual(app.opening_view(frames), (4, app.angle_check(frames)))
        frames = [self.frame() for _ in range(8)]
        self.assertEqual(app.opening_view(frames), (4, app.angle_check(frames)))

    def test_preserve_extra_phone_angles_but_respect_requested_budgets(self):
        for args, limit in [([], 64), (['--frames'], 96), (['--archive'], 96),
                            (['--frames', '--max-frames', '48'], 48)]:
            with self.subTest(args=args), patch.object(app, 'run', return_value=0) as run, \
                 patch.object(app.os, 'umask'), patch('sys.argv', ['train', 'in', 'out', *args]):
                self.assertEqual(app.main(), 0)
                self.assertEqual(run.call_args.args[0].max_frames, limit)

    def test_corrupt_calibration(self):
        for bad in [self.frame(fl_x=0), self.frame(cy=float('nan')), self.frame(transform_matrix=[[1]])]:
            with self.assertRaises(ValueError):
                app.angle_check([bad]*8)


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
                       w=320, h=240, fl_x=120, fl_y=120, cx=160, cy=120) for i in range(18)]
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
        self.assertAlmostEqual(report['camera']['fovX'], 106.26020470831196)
        self.assertEqual(report['camera']['height'], 240)
        self.assertEqual(report['camera']['transform'][0][3], 9)
        self.assertEqual(report['wideView']['supported'], 96*96)
        self.assertFalse(report['quality']['passed'])
        self.assertNotIn(str(self.root), json.dumps(report))

    def test_failed_export_cannot_leave_a_pair(self):
        for kind in ['stopped', 'partial', 'timeout', 'subset']:
            with self.subTest(kind=kind):
                with self.assertRaises((ValueError, subprocess.TimeoutExpired)):
                    self.invoke(kind)
                self.assertFalse(self.out.exists())
                self.assertFalse(list(self.root.glob('.scan-*')))
