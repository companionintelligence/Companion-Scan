"""The optional pass must add observed, consistent geometry without changing the solve."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import cv2
import numpy as np

if __package__:
    from .refine import refine_flow
    from .solve import solve_frames
    from .test_solve import _sequence
else:
    from refine import refine_flow
    from solve import solve_frames
    from test_solve import _sequence


class RefineTest(unittest.TestCase):
    def test_three_view_refinement_preserves_original_evidence(self):
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            paths = _sequence(folder, 'walk')
            base = solve_frames(paths, folder, focal_px=250)
            original = base['points'].copy()
            old_ids = [cam['ids'].copy() for cam in base['cameras']]
            result = refine_flow(base, paths)
        start = len(original)
        count = len(result['points']) - start
        self.assertGreater(count, 10)
        self.assertNotIn('refined_points', base['metrics'])
        self.assertEqual(result['metrics']['refined_points'], count)
        self.assertEqual(result['metrics']['flow_points'], base['metrics']['flow_points'] + count)
        np.testing.assert_array_equal(base['points'], original)
        np.testing.assert_array_equal(result['points'][:start], original)
        np.testing.assert_array_equal(result['colors'][:start], base['colors'])
        support = np.zeros(count, dtype=int)
        for before, after, ids in zip(base['cameras'], result['cameras'], old_ids):
            np.testing.assert_array_equal(before['ids'], ids)
            np.testing.assert_array_equal(after['ids'][:len(ids)], ids)
            np.testing.assert_array_equal(after['uv'][:len(ids)], before['uv'])
            for field in ('R', 't', 'K', 'dist'):
                np.testing.assert_array_equal(before[field], after[field])
            added = after['ids'][len(ids):]
            if not len(added):
                continue
            self.assertGreaterEqual(added.min(), start)
            self.assertEqual(len(np.unique(added)), len(added))
            support[added-start] += 1
            xyz = result['points'][added]
            self.assertTrue(np.all(xyz @ after['R'][2] + after['t'][2] > 0))
            pixels, _ = cv2.projectPoints(xyz, after['R'], after['t'], after['K'], after['dist'])
            delta = pixels.reshape(-1, 2) - after['uv'][len(ids):]
            self.assertLess(np.max(np.linalg.norm(delta, axis=1)), .951)
        self.assertTrue(np.all(support == 3))


if __name__ == '__main__':
    unittest.main()
