"""Synthetic checks for training-only feature recovery and independent pose validation."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import cv2
import numpy as np

from . import splat_input as si
from . import splat_retry as retry
from .frames import Walk
from .test_splat_input import room_walk


class RetryTest(unittest.TestCase):
    def test_tail_ten_register_from_training_landmarks_before_flow(self):
        with TemporaryDirectory() as root:
            source, work = Path(root)/'photos', Path(root)/'work'
            source.mkdir()
            work.mkdir()
            room_walk(source)
            with patch.object(si, '_locate', return_value=None) as flow:
                train, checks, metrics = si.prepare_splat(source, True, work)
            flow.assert_not_called()
            self.assertEqual(metrics['trainingFrames'], 18)
            self.assertEqual(metrics['registeredChecks'], 10, metrics['failures'])
            self.assertEqual(len(checks), 10)
            self.assertEqual(len(list((train/'images').iterdir())), 18)
            self.assertNotIn('check-', (train/'transforms.json').read_text())
            for check in checks:
                self.assertAlmostEqual(np.linalg.det(check['R']), 1., places=5)

    def test_ambiguous_assignments_and_duplicate_keypoints_do_not_vote_twice(self):
        xy = np.array([[1., 3.], [4., 5.], [4.1, 5.1], [8., 9.], [8., 10.]])
        ids, observed, owners = retry._unique(xy, [
            [(1, 0), (2, 1), (3, 3)], [(4, 0), (2, 2), (3, 4)]])
        # Two landmarks compete for the first pixel and one landmark for two
        # different pixels. Only the shared observation remains.
        self.assertEqual(ids, [2])
        self.assertEqual(observed.shape, (1, 2))
        self.assertEqual(owners, [{0, 1}])
        identical = np.ones((3, 128), np.float32)
        self.assertEqual(retry._mutual(identical, (identical, np.arange(3))), [])

    def test_validated_pose_wins_even_if_flow_would_return_a_plausible_offset(self):
        k = np.array([[100., 0., 64.], [0., 100., 64.], [0., 0., 1.]])
        _, maps = si._projection(dict(width=128, height=128, K=k, dist=np.zeros(5)))
        image = np.zeros((128, 128, 3), np.uint8)
        points = np.array([[x/8, y/8, 2.] for x in range(-3, 4) for y in range(-3, 4)])
        training = dict(R=np.eye(3), t=np.zeros(3))
        solution = dict(points=points, cameras=[training, training])
        walk = Walk([None, None], [(None, [])]*10, {})
        failures = []
        # Even with more apparent inliers, a one-anchor flow result can
        # misplace a return camera. Both positions would pass novelty.
        offset = dict(R=np.eye(3), t=np.array([.26, 0., 0.]))
        confirmed = dict(R=np.eye(3), t=np.array([.10, 0., 0.]))
        with patch.object(si, '_read', return_value=image), \
                patch.object(si, '_locate', return_value=(image, offset, 90)) as flow, \
                patch.object(si, 'make_retry') as make:
            make.return_value.return_value = (image, confirmed, 40)
            views = si._views(solution, walk, [si._thumb(image)]*2, k, maps, failures)
        np.testing.assert_array_equal(views[0]['t'], confirmed['t'])
        self.assertEqual(make.return_value.call_count, 10)
        # A duplicate camera is final. The alternative fit cannot rescue it.
        self.assertEqual(views[1:], [None]*9)
        self.assertEqual(failures, [dict(sample=i, reason='insufficient-new-view')
                                    for i in range(2, 11)])
        flow.assert_not_called()

    def test_flow_fallback_cannot_override_a_repeat_or_replace_a_missing_view(self):
        image = np.zeros((128, 128, 3), np.uint8)
        camera = dict(R=np.eye(3), t=np.zeros(3))
        same = (image, camera, 40)
        points = np.array([[x, y, 1.] for x in range(8) for y in range(5)])
        solution = dict(points=points, cameras=[camera, camera])
        walk = Walk([None, None], [(None, [])]*10, {})
        failures = []
        maps = (np.zeros((128, 128), dtype='f'),)*2
        with patch.object(si, '_read', return_value=image), \
                patch.object(si, '_locate', side_effect=[same]+[None]*8) as flow, \
                patch.object(si, 'make_retry') as make:
            make.return_value.side_effect = [same, cv2.error()]+[None]*8
            views = si._views(solution, walk, [si._thumb(image)]*2, np.eye(3), maps, failures)
        self.assertEqual(make.return_value.call_count, 10)
        self.assertEqual(flow.call_count, 9)
        self.assertEqual(views, [None]*10)
        self.assertEqual([f['sample'] for f in failures], list(range(1, 11)))
        self.assertEqual([f['reason'] for f in failures], ['insufficient-new-view']*2+['pose']*8)

    def test_only_observed_sparse_landmarks_within_radius_are_eligible(self):
        uv = np.array([[1., 1.], [10., 10.], [22., 22.]])
        camera = dict(uv=uv, ids=np.array([0, 1, 2]))
        xy = uv + [[.2, .2], [1.6, 0], [0, 0]]
        _, ids = retry._associated((xy, None), camera, 2)
        np.testing.assert_array_equal(ids, [0, -1, -1])

    def test_blank_images_and_feature_budget(self):
        self.assertIsNone(retry._features(np.zeros((128, 128), np.uint8)))
        with self.assertRaises(ValueError):
            retry._features(np.zeros((1601, 128), np.uint8))
        # Blank training frames have no features. Only the nearest anchors
        # should be opened and none should be opened twice for the same walk.
        query = np.random.default_rng(98).integers(256, size=(128, 128, 3), dtype=np.uint8)
        cameras = [dict(width=128, height=128)]*96
        solution = dict(cameras=cameras, metrics=dict(sparse_points=0), points=np.empty((0, 3)))
        recover = retry.make_retry(solution, range(96))
        with patch.object(cv2, 'imread', return_value=np.zeros((128, 128), np.uint8)) as read:
            for _ in range(2):
                self.assertIsNone(recover(query, list(range(96))))
            self.assertEqual(read.call_count, retry.ANCHORS)

    def test_independent_points_must_agree_and_two_cameras_must_support_pose(self):
        rng = np.random.default_rng(7)
        xyz = rng.uniform([-1.5, -1., 3.], [1.5, 1., 4.5], (150, 3))
        k = np.array([[480., 0., 320.], [0., 480., 240.], [0., 0., 1.]])
        cam = dict(K=k, dist=np.zeros(5), width=640, height=480)
        uv = cv2.projectPoints(xyz, np.zeros(3), np.zeros(3), k, None)[0].reshape(-1, 2).astype('f')
        owners = [{0, 1}]*len(uv)
        pose, n = retry._fit(xyz, uv, owners, cam)
        np.testing.assert_allclose(pose['t'], np.zeros(3), atol=1.e-5)
        self.assertEqual(n, 120)
        self.assertIsNone(retry._fit(xyz, uv, [{0}]*len(uv), cam))
        self.assertIsNone(retry._fit(xyz, uv, owners, {**cam, 'width': 6400}))
        # Poison just the independent observations. A fit-only residual check
        # would miss the error since all 120 fitting points are still correct.
        uv[np.random.default_rng(27).permutation(len(uv))[:30]] += [40, -25]
        self.assertIsNone(retry._fit(xyz, uv, owners, cam))
