"""Depth breaks may expose measured background before a sweep rim is trimmed."""
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
try:
    import open3d_clearance as clearance
    import open3d_occlusion as occlusion
    import open3d_completion as completion
except ModuleNotFoundError as exc:
    if exc.name not in {'scipy', 'open3d'}:
        raise
    clearance = None


@unittest.skipIf(clearance is None, 'Run with scripts/requirements-open3d.txt')
class BackgroundTests(unittest.TestCase):
    def setUp(self):
        self.depth = np.full((7, 9), 1.5)
        self.depth[:, :4] = 1.
        self.view = (self.depth, np.eye(4), 200., 200., 4.5, 3.5)
        self.mesh = (np.array([[-.2, -.2, -1.51], [.2, -.2, -1.51], [0., .2, -1.51]], 'f4'),
                     np.array([[0, 1, 2]], 'u4'))

    def test_far_side_only_and_same_layer_tangents(self):
        for hit in (1., np.inf):
            with patch.object(clearance.sweep, 'cast', return_value=(np.full(5, hit), None)):
                cells = clearance._background_cells(None, self.view)
            self.assertEqual(cells.shape, (5, 3, 3))
            np.testing.assert_allclose(cells[:, 0, 2], -1.5)
            np.testing.assert_allclose(cells[:, 1:, 2], 0.)
            np.testing.assert_allclose(cells[:, 1, 0], .0075)
            np.testing.assert_allclose(cells[:, 2, 1], -.0075)

    def test_missing_depth_is_not_a_foreground_edge(self):
        self.depth[:, :4] = 0.
        self.assertEqual(len(clearance._background_cells(None, self.view)), 0)

    def test_measured_return_already_covered(self):
        with patch.object(clearance.sweep, 'cast', return_value=(np.full(5, 1.5), None)):
            self.assertEqual(len(clearance._background_cells(None, self.view)), 0)

    def test_foreground_without_matching_hit_vetoes_a_back_layer(self):
        blocked = (np.full(self.depth.shape, 1.), *self.view[1:])
        p = np.array([[0., 0., -1.5]])
        for hit, expected in ((np.inf, False), (1., False), (1. / 1.5, True)):
            with patch.object(clearance.sweep, 'cast', side_effect=[
                    (np.array([1.]), None), (np.array([hit]), None)]):
                safe, witness = clearance._background_visibility(None, p, [self.view, blocked])
            self.assertEqual(bool(safe[0]), expected)
            self.assertTrue(witness[0])

    def test_no_independent_origins_no_repair(self):
        with patch.object(clearance.sweep, 'cast', return_value=(np.full(5, 1.), None)):
            result = clearance._recover_background([(None, [])], self.mesh, 42, None, [self.view] * 4)
        self.assertIs(result, self.mesh)

    def test_rejected_background_retries_original_rim_checks_only_when_needed(self):
        original, filled = object(), object()
        retry = Mock(return_value=original)

        def recover(*args, fallback):
            fallback.append(retry)
            return filled

        for passes, expected in (([True, True], filled), ([True, False, True], original),
                                 ([True, False, False], self.mesh)):
            retry.reset_mock()
            with patch.object(clearance, 'transfer_edges', return_value=self.mesh), \
                    patch.object(clearance, 'trim_corners', side_effect=recover), \
                    patch.object(completion, '_valid_groups', side_effect=passes) as valid:
                chosen = completion._finish_edges([], None, (None, None), None, [], 0, 10, None, [])
            self.assertIs(chosen, expected)
            self.assertEqual(retry.call_count, int(not passes[1]))
            self.assertTrue(valid.call_args.kwargs['preserve_samples'])
            self.assertIs(valid.call_args.args[1], self.mesh)

    def test_size_and_camera_vetoes_preserve_existing_faces(self):
        cell = np.array([[[0., 0., -1.5], [.005, 0., 0.], [0., -.005, 0.]]])
        with patch.object(clearance, '_background_cells', return_value=cell), \
                patch.object(clearance.parallax, '_votes', return_value=(np.full(4, 4), np.zeros(4))), \
                patch.object(clearance, '_background_visibility', side_effect=lambda mesh, pts, rows:
                             (np.ones(len(pts), bool), np.ones(len(pts), bool))), \
                patch.object(occlusion, '_clip_supported', return_value=None) as clip:
            for cap in (2, 8):
                self.assertIs(clearance._recover_background([(None, [])], self.mesh, cap, None,
                                                           [self.view] * 4), self.mesh)
            clip.assert_not_called()
            self.assertIs(clearance._recover_background([(None, [])], self.mesh, 9, None,
                                                       [self.view] * 4), self.mesh)
            clip.assert_called_once()
            self.assertTrue(clip.call_args.kwargs['extension'])
            patches = clip.call_args.args[1]
            self.assertEqual(patches.shape, (8, 3, 3))
            np.testing.assert_allclose(np.abs(patches[:, :, :2]), .00125)
            clip.return_value = patches[:2]
            points, faces = clearance._recover_background([(None, [])], self.mesh, 9, None,
                                                         [self.view] * 4)
            np.testing.assert_array_equal(faces[0], self.mesh[1][0])
            np.testing.assert_array_equal(points[faces[1:]], patches[:2])


if __name__ == '__main__':
    unittest.main()
