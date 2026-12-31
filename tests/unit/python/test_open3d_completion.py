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

    def test_reject_a_rescan_when_it_hurts_either_input_set(self):
        added = np.vstack((self.faces, self.faces[0]))
        patch_points = self.points, added
        fixed = self.points, self.faces, self.colors
        for decisions in ([False], [True, False], [True, True]):
            accepted = []
            with patch.object(completion.detail, 'foreground_patches', return_value=patch_points), \
                 patch.object(completion, 'fit_completion', return_value=(self.points, self.faces)), \
                 patch.object(completion, 'valid_gain', side_effect=decisions) as gain:
                result = completion.add_followup(Path('.'), [], self.support, 1, [{}, {}], fixed, accepted)
            self.assertEqual(gain.call_count, len(decisions))
            self.assertEqual(accepted, [2] if all(decisions) else [])
            if not all(decisions):
                self.assertIs(result, fixed)

    def test_no_compaction_means_no_followup_exchange(self):
        fixed = self.points, self.faces, self.colors
        patch_points = self.points, np.vstack((self.faces, self.faces[0]))
        accepted = []
        with patch.object(completion.detail, 'foreground_patches', return_value=patch_points):
            result = completion.add_followup(Path('.'), [], self.support, 1, [{}, {}], fixed, accepted)
        self.assertIs(result, fixed)
        self.assertFalse(accepted)

    def test_overhead_must_survive_floor_exchange_even_if_other_views_improve(self):
        fixed = self.points, self.faces, self.colors
        metadata = {}
        proposal = self.points, np.vstack([self.faces, self.faces[0]])
        with patch.object(completion, 'rescan_depth_patch', return_value=proposal), \
             patch.object(completion, 'fit_completion', return_value=fixed[:2]), \
             patch.object(completion, 'valid_gain', side_effect=[True, True, False]) as quality:
            result = completion.add_floor(Path('.'), [], self.support, 1, [1, 2], [0, 0, 0],
                                          fixed, metadata, [3, 4])
        self.assertIs(result, fixed)
        self.assertEqual(quality.call_args.args[:2], (Path('followup'), [3, 4]))
        self.assertTrue(quality.call_args.kwargs['allow_equal'])
        self.assertEqual(metadata, {})

    def test_neutral_coverage_allowed_only_for_previously_accepted_view_set(self):
        def tied(*args, coverage):
            coverage.extend([10, 10])
            return 20, 16, 1
        with patch.object(completion.detail, 'first_hits', side_effect=tied):
            args = (None, [], self.points, self.faces, self.points, self.faces)
            self.assertFalse(completion.valid_gain(*args))
            self.assertTrue(completion.valid_gain(*args, allow_equal=True))

    def test_secondary_silhouette_veto_keeps_valid_original_repairs(self):
        def unsupported(folder, frames, support, points, triangles):
            return np.vstack([points, self.points + 1]), np.vstack([triangles, self.faces + len(points)])
        with patch.object(completion, 'split_cells', side_effect=unsupported):
            self.assertEqual(len(self.proposal([10, 13])[1]), 5)
