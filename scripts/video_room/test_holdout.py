"""Ten predetermined checks must stay separate from the training solve."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import cv2
import numpy as np

from . import holdout
from .frames import prepare, Walk
from .test_solve import _sequence


CLI = Path(__file__).resolve().parents[1] / 'video-room.py'


class HoldoutTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.source = self.home/'source'
        self.source.mkdir()
        self.work = self.home/'work'
        self.work.mkdir()
        self.output = self.home/'result'

    def invoke(self, *args):
        return subprocess.run([sys.executable, str(CLI), '--frames', '--check-views',
                               *args, str(self.source), str(self.output)],
                              cwd=self.home, capture_output=True, timeout=150)

    def test_too_few_contaminated_or_censored_checks_leave_no_artifacts(self):
        files = _sequence(self.source, 'walk', count=17)
        run = self.invoke()
        self.assertNotEqual(run.returncode, 0)
        self.assertIn(b'at least 18', run.stderr)
        self.assertIn(b'not allowed', self.invoke('--best-segment').stderr)
        extra = self.source/'private-17.jpg'
        for repeated in (files[2], files[-1]):
            shutil.copyfile(repeated, extra)
            run = self.invoke()
            self.assertNotEqual(run.returncode, 0)
            self.assertIn(b'Repeated holdout', run.stderr)
            self.assertNotIn(b'private-', run.stderr)
            self.assertFalse(self.output.exists())
        shutil.copyfile(files[1], files[2])
        self.assertIn(b'eight sharp training', self.invoke().stderr)
        self.assertFalse(list(self.home.glob('.scan-work-*')))

    def test_exact_consecutive_tail_is_frozen_before_training(self):
        files = _sequence(self.source, 'walk', count=24)
        split = prepare(self.source, True, self.work, 8, check_views=True)
        self.assertEqual(split.stats['withheld'], 10)
        self.assertEqual(split.stats['holdout'], 'tail-10')
        expected = [path.read_bytes() for path in files[-10:]]
        for path in files[-10:]:
            path.unlink()
        self.assertEqual([path.read_bytes() for path, _ in split.checks], expected)
        self.assertTrue(all(near == [7, 6, 5, 4, 3] for _, near in split.checks))
        # Even removing the entire tail cannot change the training selection.
        other = self.home/'other'
        other.mkdir()
        normal = prepare(self.source, True, other, 8)
        self.assertEqual([path.read_bytes() for path in split.frames],
                         [path.read_bytes() for path in normal.frames])

    def test_cli_paired_render_uses_only_training_frames_and_discards_baseline(self):
        _sequence(self.source, 'walk', count=26)
        result = self.invoke('--photo-detail', '--focal-px', '250', '--max-frames', '10')
        self.assertEqual(result.returncode, 0, result.stderr[-600:])
        text = (self.output/'review.json').read_text()
        report = json.loads(text)
        self.assertNotIn('private-', text)
        self.assertEqual(report['input']['holdout'], 'tail-10')
        self.assertEqual(report['geometry']['appearance']['source_views'], 10)
        check = report['withheld']
        self.assertEqual(check['attempted'], 10)
        self.assertEqual(check['registered']+check['pose_failures'], 10)
        self.assertEqual(len(check['views'])+len(check['failures']), 10)
        self.assertGreaterEqual(check['scored'], 2)
        self.assertGreater(check['common']['pixels'], 300)
        self.assertEqual(check['common']['pixels'], sum(row['common']['pixels'] for row in check['views']))
        self.assertIn(check['worst_region']['sample'], range(1, 11))
        self.assertEqual({p.name for p in self.output.iterdir()}, {'room.glb', 'review.json'})
        self.assertFalse(list(self.home.glob('.scan-work-*')))

    def test_failures_unseen_nodes_regions_and_identical_pixel_comparison(self):
        image = np.full((90, 90, 3), 60, np.uint8)
        walk = Walk([], [(None, [])]*10, dict(holdout='tail-10'))
        mesh = (None, None, np.array([0, 1, 0, 2]), ['surface-1', 'surface-2', 'component-1'], None)
        pose = image, dict(K=np.eye(3), dist=np.zeros(4)), 55
        proposed = image.copy()
        proposed[:30, :30] += 30
        baseline = image+5
        owner = np.zeros((90, 90), int)
        owner[60:, 60:] = -1
        owner[0, 0] = 1
        prior = np.zeros_like(owner)
        prior[:30, :30] = -1
        # Only one view can be scored. Different visibility in the two GLBs
        # must not contaminate the shared-pixel result.
        with patch.object(holdout, 'geometry', return_value=mesh), \
             patch.object(holdout, '_read', return_value=image), \
             patch.object(holdout, '_locate', side_effect=[None]*6+[cv2.error(), pose, pose, pose]), \
             patch.object(holdout, 'render', side_effect=[ValueError(), (image, prior*0-1),
                                                          (baseline, prior), (proposed, owner), (baseline, prior)]):
            report = holdout.evaluate({}, walk, 'glb', 'base')
        self.assertEqual(report['pose_failures'], 7)
        self.assertEqual(report['scored'], 1)
        self.assertEqual([f['reason'] for f in report['failures']], ['pose']*7+['render', 'coverage'])
        self.assertEqual(report['unobserved_surfaces'], ['component-1'])
        self.assertEqual(report['unobserved_triangles'], 2)
        self.assertEqual(report['unobserved_by_part'], {'surface-1': 1, 'component-1': 1})
        self.assertEqual(report['weakly_observed_surfaces'], ['surface-1', 'surface-2'])
        self.assertEqual(report['worst_region']['region'], 'top-left')
        self.assertEqual(report['least_covered_region']['region'], 'bottom-right')
        self.assertEqual(report['common'], dict(pixels=6300, baseline_mean_rgb_error=5, detail_mean_rgb_error=0))
        with patch.object(holdout, 'geometry', return_value=mesh), \
             patch.object(holdout, '_read', return_value=image), \
             patch.object(holdout, '_locate', return_value=None):
            unavailable = holdout.evaluate({}, walk, 'glb', 'base')
        self.assertEqual(unavailable['pose_failures'], 10)
        self.assertIsNone(unavailable['worst_region'])
        self.assertIsNone(unavailable['common']['detail_mean_rgb_error'])
        self.assertCountEqual(unavailable['unobserved_surfaces'], mesh[3])
