"""Search cost and equivalence tests for the CPU RGB-D matcher."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
has_solver = all(importlib.util.find_spec(name) for name in ('cv2', 'numpy', 'scipy', 'PIL'))
if has_solver:
    import numpy as np
    import vps_rgbd as solver


@unittest.skipUnless(has_solver, 'Install scripts/requirements-vps-cpu.txt')
class MatchingTests(unittest.TestCase):
    def check_exact(self, query, train, limit):
        cv = solver.cv2
        matches = cv.BFMatcher(cv.NORM_L2).knnMatch(query, train, k=2)
        expected = [(a.queryIdx, a.trainIdx, a.distance, a.distance/b.distance)
                    for a, b in matches if a.distance < limit*b.distance]
        got = [m for batch in solver.ratio_matches(query, train, limit) for m in zip(*batch)]
        self.assertEqual(got, expected)

    def test_winners_match_exhaustive_search_including_block_ties_and_short_tail(self):
        rng = np.random.default_rng(567)
        train = rng.integers(0, 100, size=(679, 128)).astype('f')
        train = np.sqrt(train/train.sum(axis=1, keepdims=True))
        train[3] = train[4] = train[-1]
        train[27] = train[2]*.999 + train[7]*.001
        train[27] /= np.linalg.norm(train[27])
        # Cross a query tile boundary. Include exact duplicates, near matches
        # in the same block, positives in the partial last block and negatives.
        query = np.concatenate([train, train[::-1]*.97+train*.03, np.roll(train, 19, axis=1)])
        query /= np.linalg.norm(query, axis=1, keepdims=True)
        for limit in (.77, .96):
            self.check_exact(query, train, limit)
            self.check_exact(query[:20], train[:40], limit)
            self.assertEqual(list(solver.ratio_matches(query, train[:1], limit)), [])
            with_zero = train.copy()
            with_zero[0] = 0
            self.check_exact(query[:30], with_zero, limit)

    def test_borderline_ratios_still_use_opencv_distances(self):
        for limit in (.77, .96):
            for gap in (-1e-6, 0, 1e-6):
                train = np.zeros((257, 128), 'f')
                train[:, -1] = 1
                query = np.zeros((1, 128), 'f')
                query[:, 0] = 1
                # Unit vectors at distances either side of Lowe's cut.
                for i, distance in [(1, .5*(limit+gap)), (256, .5)]:
                    x = 1-distance**2/2
                    train[i, 0], train[i, -1] = x, np.sqrt(1-x*x)
                self.check_exact(query, train, limit)

    def test_tied_detector_scores_cannot_expand_the_similarity_tile(self):
        # nfeatures is a soft cap. Repeated patterns can tie at the cutoff.
        rng = np.random.default_rng(17)
        train = rng.uniform(0., 1., size=(4097, 128)).astype('f')
        train /= np.linalg.norm(train, axis=1)[:, None]
        distance = solver.cv2.batchDistance
        with patch.object(solver.cv2, 'batchDistance', wraps=distance) as exact:
            self.check_exact(train[:310], train, .77)
        self.assertGreater(len(exact.call_args_list), 1)
        for call in exact.call_args_list:
            self.assertLessEqual(call.kwargs['mask'].size, 1 << 20)

    def test_clearly_ambiguous_rows_need_no_exact_distance_scan(self):
        # One descriptor repeated in every block can never win a ratio test.
        query = np.zeros((100, 128), 'f')
        query[:, 1] = 1
        train = np.zeros((300, 128), 'f')
        train[:, 0] = 1
        with patch.object(solver.cv2, 'batchDistance') as exact:
            self.assertEqual(list(solver.ratio_matches(query, train, .96)), [])
            exact.assert_not_called()

    def test_independent_check_requires_fifty_distinct_points_before_pose_fit(self):
        xy = np.array([[x*50.+10., y*45.+30.] for x in range(10) for y in range(5)])
        points = np.column_stack([xy*.01, np.ones(len(xy))])
        matches = [(1., i, p) for i, p in enumerate(points)]
        with patch.object(solver.cv2, 'solvePnPRansac', return_value=(False, None, None, None)) as fit:
            # At least 50 raw matches, but one repeats a 3D cell or query pixel.
            for repeated in [(1., 49, points[0]+.0001), (1., 0, points[49])]:
                solver.solve(matches[:-1]+[repeated], xy, np.eye(3), 640, 480, independent=True)
            fit.assert_not_called()
            solver.solve(matches, xy, np.eye(3), 640, 480, independent=True)
            fit.assert_called_once()
            # The initial pooled fit retains its existing lower threshold.
            solver.solve(matches[:12], xy, np.eye(3), 640, 480)
            self.assertEqual(fit.call_count, 2)

    def test_refusal_short_circuits_remaining_frames_and_revalidates_reference(self):
        ref = solver.Reference([None, None], set(), 'digest')
        data = dict(frames=[1, 2, 3])
        with patch.object(solver, 'reference', return_value=ref), \
                patch.object(solver, 'localize', side_effect=[{'inliers': 60}, None]) as locate, \
                patch.object(solver, 'inventory', return_value=([], 'digest')) as check, \
                contextlib.redirect_stdout(io.StringIO()) as output:
            solver.answer('sample', data, ref)
            self.assertEqual(locate.call_count, 2)
            check.assert_called_once_with('sample')
            self.assertEqual(json.loads(output.getvalue())['results'], [{'inliers': 60}, None, None])
        with patch.object(solver, 'reference', return_value=ref), \
                patch.object(solver, 'localize', return_value=None), \
                patch.object(solver, 'inventory', return_value=([], 'replaced')):
            with self.assertRaisesRegex(ValueError, 'Reference changed'):
                solver.answer('sample', data, ref)


if __name__ == '__main__':
    unittest.main()
