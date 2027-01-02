"""Integration checks for the JSON worker and its camera-space depth warp."""
import base64
import json
import subprocess
import sys
import unittest

import cv2
import numpy as np

from . import review as worker


W, H = 320, 240
K = np.array([[260., 0., 159.5], [0., 260., 119.5], [0., 0., 1.]])


def encode(array):
    return base64.b64encode(array.tobytes()).decode('ascii')


def textured():
    data = np.random.default_rng(471).integers(0, 256, (H//2, W//2), dtype=np.uint8)
    return cv2.cvtColor(cv2.resize(data, (W, H)), cv2.COLOR_GRAY2RGBA)


def pair(frame, render, photo):
    return dict(frame=frame, width=W, height=H, targets=[],
                lens=[260., 260., 159.5, 119.5], render=encode(render), photo=encode(photo))


def run_worker(views, status=0):
    result = subprocess.run([sys.executable, '-B', worker.__file__], capture_output=True,
                            input=json.dumps({'views': views}).encode(), timeout=30)
    if result.returncode != status or result.stderr:
        raise AssertionError((result.returncode, result.stderr[:300]))
    if status:
        if result.stdout:
            raise AssertionError('Worker returned a partial report for invalid input')
        return None
    return json.loads(result.stdout)


class WorkerTest(unittest.TestCase):
    def test_clean_and_unresolved_views_produce_no_issues(self):
        texture = textured()
        blank = np.full_like(texture, 255)
        views = [pair('same', texture, texture), pair('blank', blank, blank)]
        report = run_worker(views)
        self.assertEqual(report['issues'], [])
        self.assertEqual([v['camera']['mode'] for v in report['views']], ['rotation', 'unresolved'])
        self.assertEqual(report['views'][0]['render'], report['views'][0]['photo'])
        self.assertRegex(report['revision'], r'^[a-f0-9]{64}$')
        self.assertEqual(worker.review({'views': views})['revision'], report['revision'])
        views[0]['frame'] = 'new'
        self.assertNotEqual(worker.review({'views': views})['revision'], report['revision'])

    def test_worker_ranks_coverage_and_verified_object_shift(self):
        render = textured()
        render[40:160, 60:180, :3] = 97
        photo = render.copy()
        data = np.random.default_rng(97).integers(0, 245, (20, 20, 3), dtype=np.uint8)
        patch = cv2.resize(data, (80, 80), interpolation=cv2.INTER_NEAREST)
        render[60:140, 80:160, :3] = patch
        photo[53:133, 91:171, :3] = patch
        render[100:205, 202:300] = 0
        sample = pair('moved', render, photo)
        sample['targets'] = [dict(id='chair', label='Chair', box=[80/W, 60/H, 160/W, 140/H])]
        result = run_worker([sample])
        self.assertEqual(result['views'][0]['camera']['mode'], 'rotation')
        gap, shift = result['issues']
        self.assertEqual((gap['kind'], gap['targetId'], gap['dx'], gap['dy']), ('coverage', None, 0, 0))
        self.assertGreater(gap['score'], shift['score'])
        self.assertEqual((shift['kind'], shift['targetId']), ('alignment', 'chair'))
        self.assertAlmostEqual(shift['dx'], 11/W)
        self.assertAlmostEqual(shift['dy'], -7/H)

    def test_sparse_overlap_returns_original_render_without_a_correction(self):
        render = textured()
        rotation = cv2.Rodrigues(np.array([0., .063, 0.]))[0]
        photo = cv2.warpPerspective(render, K @ rotation @ np.linalg.inv(K), (W, H))
        render[:, 45:, 3] = 0
        result = run_worker([pair('sparse', render, photo)])
        record, = result['views']
        self.assertEqual(record['camera']['mode'], 'unresolved')
        self.assertIn('common image area', record['camera']['reason'])
        self.assertEqual(record['render'], worker.image_url(cv2.cvtColor(render, cv2.COLOR_RGBA2BGR)))
        self.assertEqual(result['issues'], [])

    def test_bad_payloads_fail_without_partial_report(self):
        blank = np.zeros((H, W, 4), np.uint8)
        sample = pair('blank', blank, blank)
        run_worker([sample, sample], status=2)
        target = dict(id='chair', label='Chair', box=[.1, .1, .2, .4])
        bad = [dict(width=True), dict(lens=[True, 240., 160., 120.]), dict(lens=[260., 260., W, H]),
               dict(depth='AAAA'), dict(render='!'+sample['render'][1:]),
               dict(targets=[target, target]), dict(targets=[dict(target, depthM=-1)]),
               dict(targets=[dict(target, box=[0, 0, 0, 1])])]
        for change in bad:
            with self.subTest(field=next(iter(change))), self.assertRaises(ValueError):
                worker.review({'views': [dict(sample, **change)]})
        for views in ([], [sample]*5):
            with self.assertRaises(ValueError):
                worker.review({'views': views})

    def test_image_dimensions_are_limited_even_when_bytes_match(self):
        for w, h in ((721, 80), (720, 450), (79, 240), (640, 500)):
            blank = encode(np.zeros((h, w, 4), np.uint8))
            view = dict(frame='blank', width=w, height=h, targets=[],
                        lens=[240., 240., w/2, h/2], photo=blank, render=blank)
            with self.subTest(width=w, height=h):
                if (w, h) == (640, 500):  # exactly 320,000 pixels
                    self.assertEqual(worker.review({'views': [view]})['issues'], [])
                else:
                    with self.assertRaises(ValueError):
                        worker.review({'views': [view]})

    def test_depth_warp_keeps_nearer_sample_and_masks_unobserved_pixels(self):
        # Translation +2 at fx=1 sends pixel 0 at z=1 and pixel 1 at z=2
        # to the same column. A simple last-write-wins scatter would be wrong.
        rgb = np.zeros((2, 5, 3), np.uint8)
        rgb[0, 0] = (12, 34, 56)
        rgb[0, 1] = (89, 76, 54)
        depth = np.array([[1, 2, 0, 0, 1], [1, 0, 0, 0, 0]], dtype=np.float32)
        covered = np.ones((2, 5), bool)
        covered[1, 0] = False
        camera = dict(mode='pose', rotation=np.eye(3), translation=[2, 0, 0])
        aligned, valid, mask = worker.warp(rgb, covered, np.eye(3), camera, depth)
        self.assertEqual(int(valid.sum()), 1)
        self.assertTrue(valid[0, 2])
        np.testing.assert_array_equal(mask, valid)
        np.testing.assert_array_equal(aligned[0, 2], rgb[0, 0])
        self.assertFalse(aligned[~valid].any())

    def test_translation_does_not_assign_guessed_depth_to_targets(self):
        target = dict(id='chair', label='Chair', box=[.1, .2, .3, .4])
        targets = [target, dict(target, id='known', depthM=2.)]
        valid = np.ones((H, W), bool)
        args = (targets, K, np.eye(3), np.array([.2, 0, 0]), W, H, valid)
        mapped, = worker.project_targets(*args)
        self.assertEqual(mapped['id'], 'known')
        np.testing.assert_allclose(mapped['box'], [.1+26/W, .2, .3+26/W, .4])
        valid[:] = False
        self.assertEqual(worker.project_targets(*args), [])


if __name__ == '__main__':
    unittest.main()
