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
        self.assertEqual(len(alternatives[0][0][1]), 15)
        self.assertEqual(alternatives[0][1].shape, (0, 3))

    def test_rejected_alternate_retains_the_validated_stitches(self):
        proposal, surface, filled, trimmed, repaired, stitched, enhanced = [
            (self.face * i, self.index) for i in range(1, 8)]
        def samples(*args, residuals, **kwargs):
            residuals.append(True)
            return filled
        def first_trim(*args, alternatives):
            alternatives.append((trimmed, np.zeros((0, 3), bool)))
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

    def test_all_corner_rotations_preserve_winding_and_area(self):
        cuts = np.vstack([np.roll(mask, i) for mask in ([True, False, False], [False, True, True])
                          for i in range(3)])
        faces = np.repeat(self.face[None], 6, axis=0)
        parts, use = clearance._corner_splits(faces, cuts)
        self.assertEqual(use.sum(1).tolist(), [2, 2, 2, 1, 1, 1])
        def area(t):
            return np.cross(t[..., 1, :] - t[..., 0, :], t[..., 2, :] - t[..., 0, :])[..., 1]
        ratio = area(parts) / area(faces)[:, None]
        self.assertTrue((ratio[use] > 0).all())
        np.testing.assert_allclose((ratio * use).sum(1), [.9375] * 3 + [.5625] * 3, atol=1e-6)

    def test_corner_backstop_rejects_exposed_edges_and_near_mesh_eyes(self):
        origins = np.array([[x, 0, 0] for x in np.linspace(-.1, .1, 32)])
        back = self.face * [6., 2., 6.]
        test = clearance._backed_corners
        self.assertTrue(test(back, self.index, self.face[None], origins)[0])
        self.assertFalse(test(back + [4., 0., 0.], self.index, self.face[None], origins)[0])
        origins[3] = [0., 2., 0.]
        self.assertFalse(test(back, self.index, self.face[None], origins)[0])

    def test_corner_cut_preserves_other_layers_and_obeys_all_vetoes(self):
        rows = [self.view(1.5, x) for x in np.linspace(-.01, .01, 4)]
        mesh = np.vstack([self.face * i for i in (3, 1, 2)]), np.arange(9, dtype='u4').reshape(3, 3)
        def attempt(*, keep=False, support=True, surface=.003, inside=.002, cap=4, views=rows):
            witnessed = np.array([[True, False, False]])
            with patch.object(clearance, 'distances', side_effect=[
                        (np.array([.0005]), np.array([s])) for s in (surface, inside, inside)]), \
                    patch.object(clearance, '_backed_corners', return_value=np.array([True])), \
                    patch.object(parallax, 'supported_faces', return_value=np.full(2, support)), \
                    patch.object(clearance, 'required_by_capture', return_value=np.array([keep])):
                return clearance.trim_corners([], mesh, 1, witnessed, cap, None, views)
        v, f = attempt()
        self.assertEqual(len(f), 4)
        np.testing.assert_array_equal(f[:2], mesh[1][[0, 2]])
        np.testing.assert_array_equal(v[:9], mesh[0])
        for args in (dict(keep=True), dict(support=False), dict(surface=np.inf),
                     dict(inside=.0003), dict(cap=3), dict(views=rows[:1] * 5)):
            self.assertIs(attempt(**args), mesh)

    def test_tip_clearance_only_uses_finite_witnesses_and_checks_the_interior(self):
        faces = np.repeat(self.face[None], 6, axis=0)
        gaps = np.array([[.0015, 0, 0], [.003, .002, 0], [np.inf, 0, 0],
                         [.0009, 0, 0], [.0015, .0015, .0015], [.002, 0, 0]])
        # Only the first, second and sixth faces have eligible tips.
        # The last of those fails the free-space check inside its cut.
        with patch.object(clearance, 'distances', return_value=(
                np.array([.0001, .0001, .002]), np.full(3, .002))):
            ids, mask, widths = clearance._adaptive_tips(faces, gaps, [])
        np.testing.assert_array_equal(ids, [0, 1])
        _, axes = clearance._section(faces[ids], mask[ids])
        np.testing.assert_allclose(np.linalg.norm(axes, axis=1) * widths, np.array([.0015, .002]) * (2 / 3))
        probes = clearance._lateral_probes(faces[ids], mask[ids], widths)
        self.assertEqual(probes.shape, (2, 9, 3))
        self.assertTrue(np.isfinite(probes).all())

    def test_variable_widths_keep_winding_and_limit_the_cut(self):
        faces = np.repeat(self.face[None], 2, axis=0) * .001
        gaps = np.array([[.002, 0, 0], [.002, .003, 0]])
        with patch.object(clearance, 'distances', return_value=(np.zeros(2), np.full(2, .002))):
            ids, mask, widths = clearance._adaptive_tips(faces, gaps, [])
        np.testing.assert_allclose(widths, [1 / 3, 1 / 3])
        parts, use = clearance._corner_splits(faces, mask, np.array([.2, .3]))
        def area(t):
            return np.cross(t[..., 1, :] - t[..., 0, :], t[..., 2, :] - t[..., 0, :])[..., 1]
        ratio = area(parts) / area(faces)[:, None]
        self.assertTrue((ratio[use] > 0).all())
        np.testing.assert_allclose((ratio * use).sum(1), [.96, .49], atol=1e-6)

    def test_off_centre_miss_restores_only_the_corresponding_tip(self):
        eyes = np.zeros((9, 3))
        eyes[-1, 0] = -.2
        centre = np.array([[[0., 1., 0.]]] * 2)
        extra = np.array([[[.125, 1., -.15]]])
        removed = np.repeat(self.face[None], 2, axis=0)
        restore = clearance.required_by_capture(
            [], self.face * 2, self.index, removed[:0], removed,
            cut_checks=(centre, eyes), cross_checks=(np.array([False, True]), extra))
        self.assertEqual(restore.tolist(), [False, True])

    def test_tip_only_and_mixed_budget_keep_the_correct_parent(self):
        rows = [self.view(1.5, x) for x in np.linspace(-.01, .01, 4)]
        mesh = np.vstack([self.face * i for i in (1, 2, 3)]), np.arange(9, dtype='u4').reshape(3, 3)
        witnessed = np.array([[True, False, False]] * 2)
        for measured, expected in [([.0015, .0005], 1), ([.003, .0015], 1)]:
            # Only one extra face fits. In the mixed case the original
            # fixed-width correction takes precedence over the new one.
            evidence = [(np.zeros(2), np.array(measured))] + [(np.zeros(1), np.full(1, .002))] * 2
            with patch.object(clearance, 'distances', side_effect=evidence), \
                    patch.object(clearance, '_backed_corners', side_effect=lambda v, f, t, o, **kw: np.ones(len(t), bool)), \
                    patch.object(parallax, 'supported_faces', return_value=np.full(2, True)), \
                    patch.object(clearance, 'required_by_capture', return_value=np.array([False])):
                v, f = clearance.trim_corners([], mesh, 0, witnessed, 4, None, rows)
            self.assertEqual(len(f), 4)
            np.testing.assert_array_equal(f[:2], mesh[1][expected:])

    def test_complete_backdrop_excludes_partial_miss(self):
        origins = np.column_stack((np.linspace(-.01, .01, 20), np.zeros((20, 2))))
        # A single partially exposed parent may take the ordinary
        # trim, but is never eligible to move a second time.
        complete = np.zeros(2, bool)
        def partial(mesh, points, reverse, path, *, veto_by_face, max_partial):
            self.assertEqual(max_partial, 2)
            veto_by_face[:] = False
            missed = np.zeros(len(points), bool)
            missed[reverse.reshape(2, 7)[1, 3]] = True
            return missed
        with patch.object(parallax, '_backdrop_misses', side_effect=partial):
            ok = clearance._backed_corners(self.face * 4, self.index,
                                          np.stack((self.face, self.face + [.1, 0, 0])),
                                          origins, complete=complete)
        self.assertEqual(ok.tolist(), [True, True])
        self.assertEqual(complete.tolist(), [True, False])

    def test_extension_needs_three_distinct_cameras_and_metric_clearance(self):
        faces = np.repeat(self.face[None], 5, axis=0)
        mask = np.array([[True, False, False]] * 5)
        widths = np.array([.2, .3, .1, .1, .1])
        free = np.array([.0002, .0002, .0002, .0002, .001])
        measured = np.array([.002, .002, np.inf, .0009, .0012])
        with patch.object(clearance, 'distances', return_value=(free, measured)), \
                patch.object(parallax, '_votes', return_value=(None, np.full(5, 3))):
            eligible, new = clearance._extensions(faces, mask, widths, [])
        self.assertEqual(eligible.tolist(), [True, True, False, False, False])
        np.testing.assert_allclose(new, [.4, .5, .2, .2, .2])
        # Repeated frames at one position are a single through vote.
        large = (np.full((100, 100), 2.), self.pose, 100, 100, 50, 50)
        with patch.object(clearance, 'distances', return_value=(free, measured)):
            eligible, _ = clearance._extensions(faces, mask, widths, [large] * 4)
        self.assertFalse(eligible.any())

    def test_rim_needs_distinct_views_finite_support_and_direction(self):
        points = np.zeros((6, 3))
        # Unseen, too close, ambiguous, on the occupied side, verified.
        evidence = (np.array([0., 0., .0009, 0., .0002]),
                    np.array([np.inf, .0005, .0011, .001, .001]))
        with patch.object(parallax, '_votes', return_value=(None, np.array([2, 3, 3, 3, 3, 3]))), \
                patch.object(clearance, 'distances', return_value=evidence) as distances, \
                patch.object(clearance, 'outside_edge', return_value=np.array([False, True])) as side:
            valid = clearance._rim_evidence(points, [], minimum=.0005, directional=True)
        self.assertEqual(valid.tolist(), [False] * 5 + [True])
        self.assertEqual(len(distances.call_args.args[0]), 5)
        self.assertEqual(len(side.call_args.args[0]), 2)

    def test_fine_tips_preserve_existing_cuts_and_bound_new_displacement(self):
        faces = np.repeat(self.face[None], 5, axis=0)
        faces[2] *= .001
        faces[4] = 0
        gaps = np.array([[.001, 0., 0.], [0., .0006, 0.], [.0006, .0006, 0.],
                         [np.inf, .0004, 0.], [.0005, 0., 0.]])
        previous = np.array([0]), gaps >= .001, np.array([.18])
        with patch.object(clearance, '_rim_evidence', return_value=np.ones(3, bool)) as verify:
            ids, mask, widths = clearance._fine_tips(faces, gaps, [], previous)
        self.assertEqual(ids.tolist(), [0, 1, 2])
        self.assertTrue(verify.call_args.kwargs['directional'])
        self.assertFalse(previous[1][1].any())
        self.assertEqual(mask[2].tolist(), [True, True, False])
        self.assertEqual(widths[0], .18)
        self.assertEqual(widths[2], .25)
        _, delta = clearance._section(faces[ids], mask[ids])
        self.assertAlmostEqual(np.linalg.norm(delta[1]) * widths[1], .0006)

    def test_short_retry_cannot_unlock_a_larger_cut_in_the_same_pass(self):
        faces = np.repeat(self.face[None], 4, axis=0)
        mask = np.array([[True, False, False]] * 4)
        widths = np.full(4, .25)
        initial = np.array([False, False, True, True]), np.full(4, .5)
        with patch.object(clearance, '_extensions', return_value=initial), \
                patch.object(clearance, '_rim_evidence',
                             side_effect=[np.array([True, False]), np.array([False, True])]) as check:
            ok, amount = clearance._refine_widths(faces, mask, widths, [None] * 4)
        self.assertEqual(ok.tolist(), [True, False, True, True])
        np.testing.assert_allclose(amount[ok], [.375, .5, 2 / 3])
        self.assertEqual([len(c.args[0]) for c in check.call_args_list], [2, 2])
        self.assertTrue(check.call_args.kwargs['directional'])

    def test_joint_extension_retains_each_original_split_on_veto(self):
        faces = np.repeat(self.face[None], 5, axis=0)
        faces[:, :, 0] += np.arange(5)[:, None]
        mask = np.array([[True, False, False], [True, True, False],
                         [False, True, False], [False, False, True], [True, False, True]])
        widths = np.full(5, .25)
        pieces, use = clearance._corner_splits(faces, mask, widths)
        previous = pieces.copy()
        complete = np.array([True, True, False, True, True])
        origins = np.zeros((4, 3))
        def check(groups, v, f, trial, parents, *, cut_checks, cross_checks):
            probes, eyes = cut_checks
            np.testing.assert_array_equal(parents, faces[[0, 1, 4]])
            self.assertEqual(len(trial), use.sum())
            self.assertEqual(len(eyes), 9)
            self.assertEqual(probes.shape[1], 3)
            indexes, lateral = cross_checks
            self.assertTrue(indexes.all())
            self.assertEqual(lateral.shape, (3, 38, 3))
            return np.array([False, True, False])
        with patch.object(clearance, '_extensions', return_value=(np.ones(4, bool), np.full(4, .5))), \
                patch.object(parallax, 'supported_faces',
                             return_value=np.array([True, True, True, False, True, True])), \
                patch.object(clearance, 'required_by_capture', side_effect=check):
            clearance._extend_backed([], self.face, self.index, pieces, use, faces, mask,
                                     widths, complete, None, [], origins)
        expected, _ = clearance._corner_splits(faces, mask, np.where([1, 0, 0, 0, 1], .5, .25))
        np.testing.assert_array_equal(pieces, expected)
        np.testing.assert_array_equal(pieces[1:4], previous[1:4])

    def test_extension_work_limit_keeps_accepted_cuts(self):
        faces = np.repeat(self.face[None], 512, axis=0)
        mask = np.array([[True, False, False]] * len(faces))
        widths = np.full(len(faces), .25)
        pieces, use = clearance._corner_splits(faces, mask, widths)
        old = pieces.copy()
        complete = np.ones(len(faces), bool)
        with patch.object(clearance, '_extensions', return_value=(complete, widths * 2)), \
                patch.object(parallax, 'supported_faces') as checked:
            clearance._extend_backed([], self.face, self.index, pieces, use, faces, mask,
                                     widths, complete, None, [], np.zeros((96, 3)))
        checked.assert_not_called()
        np.testing.assert_array_equal(pieces, old)

    def test_corner_recheck_uses_refined_surface_as_fallback(self):
        refined, split = (self.face, self.index), (self.face * 2, self.index)
        for passes in (True, False):
            with patch.object(clearance, 'transfer_edges', return_value=refined), \
                    patch.object(clearance, 'trim_corners', return_value=split), \
                    patch.object(completion, '_valid_groups', side_effect=[True, passes]) as valid:
                result = completion._finish_edges([], None, (None, 2), None, [], 1, 100, None, [])
            self.assertIs(result, split if passes else refined)
            self.assertIs(valid.call_args.args[1], refined)
            self.assertIs(valid.call_args_list[0].kwargs['save_after'], valid.call_args.kwargs['saved_before'])
            self.assertTrue(valid.call_args.kwargs['preserve_samples'])

    def test_partial_exposure_inside_one_cut_restores_its_parent(self):
        # At eye 9 the background no longer covers the near corner.
        # All eight earlier eyes see the same point on the backstop.
        eyes = np.zeros((9, 3))
        eyes[-1, 0] = -.2
        checks = np.array([[[0., 1., 0.], [.125, 1., -.15]]]), eyes
        args = ([], self.face * 2, self.index, np.empty((0, 3, 3)), self.face[None])
        self.assertFalse(clearance.required_by_capture(*args, cut_checks=(checks[0], eyes[:8]))[0])
        self.assertTrue(clearance.required_by_capture(*args, cut_checks=checks)[0])

    def test_corner_capture_guard_includes_horizontal_cameras(self):
        with TemporaryDirectory() as tmp:
            np.array([1000], dtype='<u2').tofile(Path(tmp) / '0.u16')
            frames = [(1, 1, 100, 100, .5, .5, np.eye(4))]
            face = self.face[:, [0, 2, 1]].copy()
            face[:, 2] *= -1
            args = ([(Path(tmp), frames)], face * 2, self.index, np.empty((0, 3, 3)), face[None])
            checks = np.array([[[0., 0., -1.]]]), np.zeros((1, 3))
            self.assertFalse(clearance.required_by_capture(*args)[0])
            self.assertTrue(clearance.required_by_capture(*args, cut_checks=checks)[0])

    def test_rim_inset_only_changes_confirmed_edge_and_keeps_winding(self):
        # Two candidate edges on the first face. The second has more
        # support. A neighbouring parent is vetoed by a measured ray.
        source = np.vstack([self.face * d for d in (3, 1, 2, 4)])
        indices = np.arange(len(source), dtype='u4').reshape(-1, 3)
        origins = np.zeros((4, 3))
        mask = np.array([[True, False, False], [True, False, False]])
        evidence = [
            np.array([True, True, True, False]),
            np.array([1, 1, 0, 0, 1, 1, 1, 1, 1, 1, 1, 0], dtype=bool),
            np.array([True, True]),
        ]

        def check(groups, v, f, trial, parents, *, cut_checks):
            np.testing.assert_array_equal(f, indices[[0, 3]])
            np.testing.assert_array_equal(parents, source[indices[1:3]])
            probes, views = cut_checks
            self.assertEqual(probes.shape, (2, 20, 3))
            self.assertEqual(len(views), 9)
            return np.array([False, True])

        with patch.object(clearance, '_rim_evidence', side_effect=evidence), \
                patch.object(clearance, '_backed_corners', return_value=np.ones(2, bool)), \
                patch.object(parallax, 'supported_faces', return_value=np.ones(2, bool)), \
                patch.object(clearance, 'required_by_capture', side_effect=check):
            v, f = clearance._inset_edges([(None, [])], (source, indices), 1, mask, None, [], origins)
        np.testing.assert_array_equal(f[[0, 2, 3]], indices[[0, 2, 3]])
        np.testing.assert_array_equal(v[:len(source)], source)
        a, b, c = self.face
        np.testing.assert_allclose(v[f[1]], [c, a + (c - a) / 8, b + (c - b) / 8])

    def test_rim_inset_needs_footage_and_clearance_across_the_strip(self):
        surface = (self.face, self.index)
        mask = np.array([[True, False, False]])
        origins = np.zeros((4, 3))
        self.assertIs(clearance._inset_edges([], surface, 0, mask, None, [], origins), surface)
        mid = np.array([True, False])
        for evidence in ([np.zeros(2, bool)], [mid, np.array([True, False, False, False])],
                         [mid, np.ones(4, bool), np.zeros(1, bool)]):
            with patch.object(clearance, '_rim_evidence', side_effect=evidence), \
                    patch.object(clearance, '_backed_corners') as backed:
                result = clearance._inset_edges([(None, [])], surface, 0, mask, None, [], origins)
                self.assertIs(result, surface)
                backed.assert_not_called()

    def test_subpixel_fallback_needs_midpoint_direction_and_joint_capture_guard(self):
        # The short strip covers ambiguous foreground samples. Only one
        # wider strip is clear at its centre and on the occupied side of
        # the new rim. Check all guards again on that exact geometry.
        vertices = np.vstack([self.face * d for d in (1, 2, 3, 4)])
        indices = np.arange(len(vertices), dtype='u4').reshape(-1, 3)
        original = vertices, indices
        mask = np.array([[True, False, False]] * 3)
        origins = np.array([[x, 0., 0.] for x in (0., .02, .04)])
        observations = [self.view(1., p[0]) for p in origins]
        # For each parent, select the edge from vertex 2 to vertex 0.
        tip, ends = vertices[indices[:3, 1]], vertices[indices[:3, [2, 0]]]
        small = ends + (tip[:, None] - ends) / 8
        large = ends + (tip[:, None] - ends) / 4

        for veto in (False, True):
            evidence = [
                np.array([True, False] * 3),
                np.ones(12, bool),
                np.array([True, False, False]),
                np.array([True, True]),
                np.array([True, False]),
            ]
            with patch.object(clearance, '_rim_evidence', side_effect=evidence) as rim, \
                    patch.object(clearance, '_backed_corners', return_value=np.ones(2, bool)), \
                    patch.object(parallax, 'supported_faces', return_value=np.ones(2, bool)), \
                    patch.object(clearance, 'required_by_capture', return_value=np.array([False, veto])) as check:
                v, f = clearance._inset_edges([(None, [])], original, 0, mask, None, observations, origins)
            np.testing.assert_allclose(rim.call_args_list[3].args[0], small[1:].mean(1))
            np.testing.assert_allclose(rim.call_args.args[0], large[1:].mean(1))
            self.assertTrue(rim.call_args.kwargs['directional'])
            check.assert_called_once()
            trial = check.call_args.args[3]
            np.testing.assert_allclose(trial[:, 1:], [small[0], large[1]])
            np.testing.assert_array_equal(check.call_args.args[2], indices[2:])
            np.testing.assert_allclose(v[f[0, 1:]], small[0])
            np.testing.assert_allclose(v[f[1, 1:]], vertices[indices[1, 1:]] if veto else large[1])
            np.testing.assert_array_equal(f[2:], indices[2:])
