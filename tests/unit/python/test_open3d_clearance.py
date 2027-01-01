"""Regression tests for free-space clipping at depth discontinuities."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
try:
    import open3d_clearance as clearance
    import open3d_completion as completion
    import open3d_occlusion as occlusion
    import open3d_parallax as parallax
except ModuleNotFoundError as exc:
    if exc.name not in {'scipy', 'open3d'}:
        raise
    clearance = None


@unittest.skipIf(clearance is None, 'Run with scripts/requirements-open3d.txt')
class ClearanceTests(unittest.TestCase):
    def setUp(self):
        self.pose = np.eye(4)
        self.pose[1:3, 1:3] = [[0, -1], [1, 0]]
        self.face = np.array([[-.2, 1., -.2], [.2, 1., -.2], [0., 1., .2]], dtype='f4')
        self.index = np.array([[0, 1, 2]], dtype='u4')

    def view(self, depth, x=0):
        pose = self.pose.copy()
        pose[0, 3] = x
        return np.array([[depth]]), pose, 100, 100, .5, .5

    def test_distance_uses_metric_offset_and_ignores_absent_evidence(self):
        points = np.array([[0., 1., 0.], [0., -1., 0.], [.2, 1., 0.]])
        free, near = clearance.distances(points, [self.view(1., .003), self.view(2., .0005)])
        np.testing.assert_allclose(free, [.0005, np.inf, np.inf])
        np.testing.assert_allclose(near, [.003, np.inf, np.inf])
        a, b = clearance.distances(points, [self.view(0.), self.view(1.02)])
        self.assertTrue(np.isinf(a).all() and np.isinf(b).all())

    def required(self, observed, background, *, pending=None):
        with TemporaryDirectory() as tmp:
            np.array([observed], dtype='<u2').tofile(Path(tmp) / '0.u16')
            frames = [(1, 1, 100, 100, .5, .5, self.pose)]
            if pending is None:
                pending = self.face[None]
            return clearance.required_by_capture(
                [(Path(tmp), frames)], background, self.index, pending[:0], pending
            ).tolist()

    def test_restore_when_removal_would_lose_or_worsen_a_measured_hit(self):
        self.assertEqual(self.required(1000, self.face * 1.12), [True])
        self.assertEqual(self.required(1000, self.face * 1.06), [True])
        self.assertEqual(self.required(1090, self.face * 1.21), [True])
        self.assertEqual(self.required(1300, self.face + [1., 0., 0.]), [True])
        self.assertEqual(self.required(1300, self.face * 1.3), [False])
        self.assertEqual(self.required(1000, self.face * .5), [False])
        self.assertEqual(self.required(0, self.face * 1.5), [False])

    def test_two_disputed_facets_do_not_protect_each_other(self):
        pending = np.stack([self.face, self.face * 1.01])
        self.assertEqual(self.required(1000, self.face * 1.30, pending=pending), [True, False])

    def test_only_free_ray_between_probe_and_surface_disputes_edge(self):
        point = np.array([[0., 0., -1.]])
        def camera(x, z):
            pose = np.eye(4)
            pose[0, 3] = x
            return np.array([[z]]), pose, 200., 200., .5, .5

        seen = camera(.001, 1.)
        through = camera(.0005, 1.3)
        for views, expected in [([seen, through], True), ([through], False),
                                ([seen, camera(-.0005, 1.3)], False),
                                ([seen, camera(.0015, 1.3)], False),
                                ([seen, camera(.0005, 0.)], False)]:
            self.assertEqual(clearance.outside_edge(point, views).tolist(), [expected])

    def test_no_cut_on_bad_span_or_repeated_observation(self):
        surface = self.face, self.index
        repeated = [self.view(2.)] * 4
        for start, end, limit in [(0, 1, 2), (0, 1, 1), (-1, 1, 2), (0, 2, 2)]:
            self.assertIs(clearance.trim([], surface, start, end, limit, None, repeated), surface)

    def test_rejected_trim_retries_filled_then_preserves_prior_mesh(self):
        proposal = self.face, self.index
        fitted = self.face * 1.2, self.index
        filled = self.face * 1.1, self.index
        trimmed = self.face * 1.15, self.index
        for decisions, expected in [([False], None), ([True, False, False], fitted),
                                    ([True, False, True], filled), ([True, True], trimmed)]:
            with patch.object(parallax, 'refine', return_value=(fitted, 1, [])), \
                    patch.object(occlusion, 'refine', return_value=filled), \
                    patch.object(clearance, 'trim', return_value=trimmed), \
                    patch.object(completion, 'valid_gain', side_effect=decisions) as check:
                actual = completion.refine_return([(None, [])], proposal, proposal, 500, None)
                self.assertIs(actual, expected)
                self.assertTrue(all(item.kwargs['preserve_samples'] for item in check.call_args_list))

    def test_restore_whole_parent_when_one_new_midpoint_lacks_support(self):
        # Two independently contradicted faces. The first has one unsupported
        # child. Preserve it intact and still allow the second supported edit.
        faces = np.vstack([self.index, self.index + 3, self.index + 6, self.index + 9])
        points = np.vstack([self.face * d for d in (.5, 1., 1.1, 1.2)]).astype('f4')
        source = points, faces
        views = [self.view(1.5), self.view(1.5, .01)]

        def disputed(pts, _):
            return np.zeros(len(pts)), np.full(len(pts), 2)

        def evidence(pts, _):
            free = np.ones(len(pts))
            free[[0, 16]] = 0.
            return free, np.full(len(pts), .003)

        def supported(parts, *_):
            result = np.ones(len(parts), bool)
            result[0] = False
            return result

        with patch.object(parallax, '_votes', side_effect=disputed), \
                patch.object(clearance, 'distances', side_effect=evidence), \
                patch.object(parallax, 'protected_edges', return_value=np.zeros(2, bool)), \
                patch.object(clearance, 'required_by_capture', side_effect=lambda *a: np.zeros(len(a[-1]), bool)), \
                patch.object(parallax, 'supported_faces', side_effect=supported):
            v, f = clearance.trim([], source, 1, 3, 100, None, views)
            self.assertEqual(len(f), 18)
            np.testing.assert_array_equal(f[:3], faces[[0, 1, 3]])
            np.testing.assert_array_equal(v[f[3:]], parallax._quarter(parallax._quarter(points[faces[2:3]]))[1:])
            self.assertIs(clearance.trim([], source, 1, 3, 10, None, views), source)

    def test_clearance_band_needs_a_finite_surface_and_a_backstop(self):
        # A passing line inside the inner 40% may clear a disputed cell
        # only when the rest of the mesh can cover it. Equality stays.
        points = np.vstack([self.face, self.face * 1.1]).astype('f4')
        source = points, np.vstack([self.index, self.index + 3])

        def evidence(pts, _):
            free = np.full(len(pts), .004)
            free[:4] = [.0039, .004, .0039, .0001]
            measured = np.full(len(pts), .010)
            measured[3] = np.inf
            return free, measured

        with patch.object(parallax, '_votes', side_effect=lambda p, _: (None, np.full(len(p), 2))), \
                patch.object(clearance, 'distances', side_effect=evidence), \
                patch.object(clearance, 'outside_edge', side_effect=lambda p, _: np.zeros(len(p), bool)), \
                patch.object(parallax, 'protected_edges', return_value=(np.arange(16) == 2)), \
                patch.object(clearance, 'required_by_capture', side_effect=lambda *a: np.zeros(len(a[-1]), bool)), \
                patch.object(parallax, 'supported_faces', side_effect=lambda p, *_: np.ones(len(p), bool)):
            v, f = clearance.trim([], source, 1, 2, 100, None, [self.view(1.5)])
            self.assertEqual(len(f), 16)
            expected = parallax._quarter(parallax._quarter(points[source[1][1:]]))[1:]
            np.testing.assert_array_equal(v[f[1:]], expected)

    def test_validation_mesh_preserves_all_triangle_coordinates_and_order(self):
        bg = self.face * 1.3
        shared = np.stack([self.face, self.face[::-1], self.face]).astype(float)
        signed = shared.copy()
        signed[1, 0, 0] = -0.
        for extra in (shared, shared[:0], signed):
            v, f = clearance._validation_mesh(bg, self.index, extra)
            points, faces = clearance.sweep.extend(bg, self.index, extra)
            self.assertEqual(v[f].tobytes(), points[faces].tobytes())
            if extra is signed:
                self.assertEqual(v.tobytes(), points.tobytes())
                self.assertEqual(f.tobytes(), faces.tobytes())

    def test_exchange_carries_only_newly_appended_vertices_and_faces(self):
        base = self.face, self.index
        ext = np.vstack((self.face, self.face * 1.1)), np.vstack((self.index, self.index + 3))
        repair = np.vstack((self.face, self.face * 1.4)), np.vstack((self.index, self.index + 3))
        x, y = clearance.transfer_edges(base, ext, repair, 3)
        np.testing.assert_array_equal(x[y], np.stack([self.face, self.face * 1.1, self.face * 1.4]))
        self.assertIs(clearance.transfer_edges(base, ext, repair, 2), repair)
        self.assertIs(clearance.transfer_edges(base, ext, base, 3), base)
        for bad in (0, 6):
            welded = repair[0], repair[1].copy()
            welded[1][1, 0] = bad
            self.assertIs(clearance.transfer_edges(base, ext, welded, 3), welded)
        moved = repair[0].copy(), repair[1]
        moved[0][0, 0] -= .001
        self.assertIs(clearance.transfer_edges(base, ext, moved, 3), moved)

    def test_extra_clearance_requires_six_distinct_through_votes(self):
        points = np.vstack([self.face, self.face * 1.1])
        base = points, np.vstack((self.index, self.index + 3))
        def veto(v, f, cells, fixed, origins, *, consensus):
            consensus.append(np.zeros(len(cells), bool))
            return np.arange(len(cells)) != 0

        def votes(p, _):
            through = np.full(len(p), 5)
            through[1] = 6
            return None, through

        alternatives = []
        with patch.object(parallax, '_votes', side_effect=votes), \
                patch.object(clearance, 'distances', side_effect=lambda p, _: (np.zeros(len(p)), np.ones(len(p)))), \
                patch.object(parallax, 'protected_edges', side_effect=veto), \
                patch.object(clearance, 'required_by_capture', side_effect=lambda *a: np.zeros(len(a[-1]), bool)), \
                patch.object(parallax, 'supported_faces', side_effect=lambda p, *_: np.ones(len(p), bool)):
            _, strict = clearance.trim([], base, 1, 2, 100, None, [self.view(1.5)], alternatives=alternatives)
        self.assertEqual(len(strict), 16)
        self.assertEqual(len(alternatives), 1)
        self.assertEqual(len(alternatives[0][1]), 15)

    def test_rejected_alternate_retains_the_validated_stitches(self):
        proposal, surface, filled, trimmed, repaired, stitched, enhanced = [
            (self.face * i, self.index) for i in range(1, 8)]
        def samples(*args, residuals, **kwargs):
            residuals.append(True)
            return filled
        def first_trim(*args, alternatives):
            alternatives.append(trimmed)
            return trimmed
        for passes in (True, False):
            with patch.object(parallax, 'refine', return_value=(surface, 1, [])), \
                    patch.object(occlusion, 'refine', side_effect=samples), \
                    patch.object(clearance, 'trim', side_effect=first_trim), \
                    patch.object(occlusion, 'revisit', return_value=repaired), \
                    patch.object(occlusion, 'stitch_edges', return_value=stitched), \
                    patch.object(clearance, 'transfer_edges', return_value=enhanced), \
                    patch.object(completion, '_valid_groups', side_effect=[True]*4+[passes]) as valid:
                result = completion.refine_return([], proposal, proposal, 100, None)
                self.assertIs(result, enhanced if passes else stitched)
                self.assertIs(valid.call_args.args[1], stitched)
                self.assertTrue(valid.call_args.kwargs['preserve_samples'])
