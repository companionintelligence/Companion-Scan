"""Synthetic camera checks. Run with python -m unittest scripts.photo_review.test_recover."""
import json
import unittest
from unittest.mock import patch

import cv2
import numpy as np

from . import recover as camera


W, H = 600, 400
K = np.array([[510., 0., 299.5], [0., 510., 199.5], [0., 0., 1.]])
R = cv2.Rodrigues(np.array([.03, -.06, .025]))[0]
T = np.array([.155, -.038, .06])


def photographed_panels(translation):
    """Three textured fronto-parallel boards at independently known depths."""
    rng = np.random.default_rng(512)
    gray = rng.integers(0, 256, (H//2, W//2), dtype=np.uint8)
    render = cv2.cvtColor(cv2.resize(gray, (W, H)), cv2.COLOR_GRAY2BGR)
    photo = np.zeros_like(render)
    depth = np.zeros((H, W), np.float32)
    # Far to near for occlusion.
    for index, metres in enumerate((5., 3., 1.85)):
        depth[:, index*W//3:(index+1)*W//3] = metres
        homography = K @ (R + np.outer(translation, [0, 0, 1/metres])) @ np.linalg.inv(K)
        mask = cv2.warpPerspective(np.uint8(depth == metres), homography, (W, H),
                                   flags=cv2.INTER_NEAREST) > 0
        photo[mask] = cv2.warpPerspective(render, homography, (W, H))[mask]
    return render, photo, depth


def angular_error(matrix):
    return np.degrees(np.linalg.norm(cv2.Rodrigues(R.T @ matrix)[0]))


class RecoveryTest(unittest.TestCase):
    def test_recovers_relative_pose_with_depth_and_an_occluding_patch(self):
        actual, observed, depth = photographed_panels(T)
        observed[130:230, 10:190] = (64, 128, 0)
        result = camera.recover(actual, observed, K, depth)
        self.assertEqual(result['mode'], 'pose', result)
        self.assertLess(angular_error(result['rotation']), .25)
        self.assertLess(np.linalg.norm(np.array(result['translation']) - T), .015)
        self.assertLess(result['errorPx'], 1.5)
        self.assertGreaterEqual(result['heldOut'], 5)
        json.dumps(result, allow_nan=False)

    def test_pure_pan_even_with_depth_does_not_claim_translation(self):
        render, photo, depth = photographed_panels(np.zeros(3))
        for grid in (None, depth):
            result = camera.recover(render, photo, K, grid)
            self.assertEqual(result['mode'], 'rotation', result)
            self.assertIsNone(result['translation'])
            self.assertLess(angular_error(result['rotation']), .10)

    def test_repeated_view_does_not_supply_a_baseline(self):
        image, _, depth = photographed_panels(T)
        result = camera.recover(image, image, K, depth)
        self.assertEqual(result['mode'], 'rotation')
        self.assertIsNone(result['translation'])
        np.testing.assert_allclose(result['rotation'], np.eye(3), atol=1e-6)

    def test_blank_or_localized_evidence_cannot_anchor_a_camera(self):
        image, _, _ = photographed_panels(T)
        patch_only = np.zeros_like(image)
        for image_size in (0, 64):
            patch_only[:image_size, :image_size] = image[:image_size, :image_size]
            result = camera.recover(patch_only, patch_only, K)
            self.assertEqual(result['mode'], 'unresolved')
            self.assertIsNone(result['rotation'])
            self.assertIsNone(result['errorPx'])

    def test_missing_or_unusable_depth_does_not_turn_motion_into_a_pan(self):
        render, photo, depth = photographed_panels(T)
        for grid in (None, depth * 0, np.full_like(depth, np.nan), np.full_like(depth, 2)):
            self.assertEqual(camera.recover(render, photo, K, grid)['mode'], 'unresolved')

    def test_holdout_contradiction_invalidates_an_otherwise_perfect_fit(self):
        image, _, _ = photographed_panels(T)
        rng = np.random.default_rng(230)
        p = rng.uniform([0, 0], [W, H], (100, 2))
        pairs = np.stack((p, p), axis=1)
        with patch.object(camera, '_pairs', return_value=pairs):
            result = camera.recover(image, image, K)
            self.assertEqual((result['inliers'], result['heldOut']), (80, 20))
            pairs[-20:, 1, 0] += 12.
            self.assertEqual(camera.recover(image, image, K)['mode'], 'unresolved')

    def test_holdout_contradiction_also_invalidates_a_metric_pose(self):
        image, _, depth = photographed_panels(T)
        uv = np.random.default_rng(412).integers([0, 0], [W, H], (100, 2))
        rays = np.column_stack((uv, np.ones(len(uv)))) @ np.linalg.inv(K).T
        xyz = rays * depth[uv[:, 1], uv[:, 0], None]
        screen = (xyz @ R.T + T) @ K.T
        pairs = np.stack((uv, screen[:, :2] / screen[:, 2:]), axis=1)
        with patch.object(camera, '_pairs', return_value=pairs):
            self.assertEqual(camera.recover(image, image, K, depth)['mode'], 'pose')
            pairs[-20:, 1, 0] += 12.
            self.assertEqual(camera.recover(image, image, K, depth)['mode'], 'unresolved')

    def test_degenerate_pnp_does_not_invalidate_accepted_orientation(self):
        render, photo, depth = photographed_panels(np.zeros(3))
        with patch.object(cv2, 'solvePnPRansac', side_effect=cv2.error()):
            result = camera.recover(render, photo, K, depth)
            self.assertEqual(result['mode'], 'rotation')
            self.assertIsNone(result['translation'])

    def test_rejects_dimension_and_calibration_mismatch(self):
        render, photo, depth = photographed_panels(T)
        for wrong in (np.eye(2), K*np.nan, np.diag([0, 510, 1])):
            with self.assertRaises(ValueError):
                camera.recover(render, photo, wrong)
        with self.assertRaises(ValueError):
            camera.recover(render, photo, K, depth[:-1])
        with self.assertRaises(ValueError):
            camera.recover(render[:-1], photo, K)


if __name__ == '__main__':
    unittest.main()
