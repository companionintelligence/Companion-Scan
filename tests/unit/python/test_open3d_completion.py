"""Check measured pixel size and the fallback of a combined repair."""

from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
try:
    import numpy as np
    import open3d_completion as completion
    from scipy.spatial import cKDTree
except ModuleNotFoundError as exc:
    if exc.name not in {'numpy', 'scipy', 'open3d'}:
        raise
    completion = None


@unittest.skipIf(completion is None, 'Run with scripts/requirements-open3d.txt')
class CompletionTests(unittest.TestCase):
    def setUp(self):
        self.points = np.array([[0., 0., -1.], [.01, 0., -1.], [0., .01, -1.], [.01, .01, -1.]])
        self.faces = np.array([[0, 1, 2], [0, 2, 3], [0, 3, 1]])
        self.support = cKDTree(self.points)
        self.colors = np.arange(4)

    def test_axes_follow_nearest_valid_measurements_only(self):
        frame = 5, 5, 100, 200, 2.5, 2.5, np.eye(4)
        x = y = np.array([2])
        depth = np.ones((5, 5))
        depth[2, 1] = 2
        depth[3, 2] = 0
        centre, axes, _ = completion.footprints(depth, x, y, frame, self.support)
        np.testing.assert_allclose(centre, [[0, 0, -1]])
        np.testing.assert_allclose(axes, [[[.01, 0., 0.], [0., -.005, 0.]]])
        depth[2, 3] = 1.5
        self.assertFalse(completion.footprints(depth, x, y, frame, self.support)[0].size)

    def test_budget_cannot_delete_a_patch_or_open_a_boundary(self):
        self.assertIsNone(completion.fit_completion(self.points, self.faces, 1, 2))
        points, faces = completion.fit_completion(self.points, self.faces, 1, 3)
        np.testing.assert_allclose(points[faces], self.points[self.faces])

    def proposal(self, counts, offset=0.):
        def measure(folder, frames, v, f, *, coverage):
            current = len(f) == len(self.faces)
            coverage.extend([10, 10] if current else counts)
            return (20, 12, 3) if current else (sum(counts), 15, 2)

        more = self.points + offset, self.faces[1:]
        with patch.object(completion.detail, 'clipped_overhead', return_value=True), \
             patch.object(completion, 'repair_floor', return_value=(self.points, self.faces, None)), \
             patch.object(completion, 'repair_ceiling', return_value=(self.points, self.faces)), \
             patch.object(completion, 'missing_pixels', return_value=more), \
             patch.object(completion.detail, 'foreground_patches',
                          side_effect=lambda a, b, c, v, f, *args, **kwargs: (v, f)), \
             patch.object(completion.detail, 'first_hits', side_effect=measure):
            return completion.complete_detail(None, [], self.support, self.points, self.faces, self.colors, 1, 50)

    def test_better_total_must_preserve_each_input_view(self):
        self.assertIs(self.proposal([9, 14])[1], self.faces)
        self.assertIs(self.proposal([10, 13], offset=.08)[1], self.faces)
        points, faces, ids = self.proposal([10, 13])
        self.assertEqual(len(faces), 5)
        np.testing.assert_allclose(self.support.data[ids], points)
