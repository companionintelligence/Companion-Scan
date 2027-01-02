"""Training-only pane checks in synthetic cameras with known poses."""
from copy import deepcopy
import math
import unittest

import numpy as np

from . import panes


def camera(x=0., yaw=0., width=100, height=80):
    a = math.radians(yaw)
    return dict(w=width, h=height, fl_x=80., fl_y=80., cx=width/2, cy=height/2,
                transform_matrix=[[math.cos(a), 0., math.sin(a), x], [0., 1., 0., 0.],
                                  [-math.sin(a), 0., math.cos(a), 0.], [0., 0., 0., 1.]])


def corners(frame, xyz):
    m = np.asarray(frame['transform_matrix'])
    v = (xyz-m[:3, 3]) @ m[:3, :3]
    return (v[:, :2]/(-v[:, 2:])*[frame['fl_x'], -frame['fl_y']] +
            [frame['cx'], frame['cy']]).tolist()


def picks(frames, *pieces):
    return dict(schema=panes.SCHEMA, panes=[dict(views=[
        dict(frame=i, corners=corners(f, p)) for i, f in enumerate(frames[:2])
    ]) for p in pieces])


class PaneTests(unittest.TestCase):
    def setUp(self):
        self.frames = [camera(), camera(.8), camera(-.6)]
        self.window = np.array([[-1., .5, -4.], [1., .5, -4.], [1., -.5, -4.], [-1., -.5, -4.]])
        self.doc = picks(self.frames, self.window)

    def test_recovers_world_and_third_camera_interior_without_mutation(self):
        before = deepcopy((self.frames, self.doc))
        result = panes.triangulate(self.frames, self.doc)
        self.assertEqual(len(result), 1)
        np.testing.assert_allclose(result[0], self.window, atol=1e-10)
        mask = panes.masks(self.frames[2], result)
        self.assertEqual(mask.dtype, bool)
        known = np.zeros((80, 100), dtype=bool)
        known[30:50, 42:82] = True
        np.testing.assert_array_equal(mask, known)
        self.assertEqual((self.frames, self.doc), before)

    def test_rotated_different_lenses_and_offsets(self):
        frames = [camera(-.38, -6), camera(.47, 8)]
        frames[1].update(fl_y=94., cy=37.4, fl_x=110., cx=51.)
        tilted = self.window.copy()
        tilted[:, 2] += tilted[:, 0]*.4
        for scale in (.00001, 1., 1000.):
            offset = np.array([174., -92., 8.])
            shifted = deepcopy(frames)
            for f in shifted:
                m = np.asarray(f['transform_matrix'])
                m[:3, 3] = m[:3, 3]*scale+offset
                f['transform_matrix'] = m.tolist()
            doc = picks(shifted, tilted*scale+offset)
            doc['calibration'] = 'f1'*32
            for v in doc['panes'][0]['views']:
                v['corners'].reverse()
            found = panes.triangulate(shifted, doc)
            np.testing.assert_allclose(found[0], tilted[::-1]*scale+offset, rtol=1e-9)

    def test_planar_fit_with_small_click_noise(self):
        self.doc['panes'][0]['views'][0]['corners'][0][0] += .12
        result = panes.triangulate(self.frames, self.doc)[0]
        self.assertLess(np.linalg.svd(result-result.mean(0))[1][-1], 1e-10)
        self.assertLess(np.abs(result-self.window).max(), .05)

    def test_half_pixel_edges_and_union(self):
        first = self.window+[.025, -.025, 0.]
        second = first+[.5, .5, 0.]
        result = panes.triangulate(self.frames, picks(self.frames, first, second))
        known = np.zeros((80, 100), dtype=bool)
        known[31:50, 31:70] = True
        known[21:40, 41:80] = True
        np.testing.assert_array_equal(panes.masks(self.frames[0], result), known)
        self.assertFalse(panes.masks(self.frames[0], []).any())

    def test_rejects_unknown_fields_wrong_shapes_and_out_of_frame_picks(self):
        part = self.doc['panes'][0]
        view = part['views'][0]
        bad = [None, [], {}, dict(self.doc, schema='v2'), dict(self.doc, extra=1),
               dict(self.doc, calibration='AB'*32), dict(self.doc, calibration=42),
               dict(self.doc, panes=[]), dict(self.doc, panes=[part]*17),
               dict(self.doc, panes=[None]), dict(self.doc, panes=[dict(part, extra=0)]),
               dict(self.doc, panes=[dict(views=[view])]), dict(self.doc, panes=[part, part])]
        for replacement in [None, {}, dict(view, extra=1), dict(view, corners=view['corners'][:3]),
                            *(dict(view, frame=f) for f in (True, -1, 3, .0, '0', 1, None))]:
            doc = deepcopy(self.doc)
            doc['panes'][0]['views'][0] = replacement
            bad.append(doc)
        for value in (False, '31', -1, .49, 99.51, [], None, math.nan, math.inf, 10**400):
            doc = deepcopy(self.doc)
            doc['panes'][0]['views'][0]['corners'][0][0] = value
            bad.append(doc)
        for i, doc in enumerate(bad):
            with self.subTest(i=i), self.assertRaises(ValueError):
                panes.triangulate(self.frames, doc)

    def test_invalid_calibration_geometry_and_parallax(self):
        for field, value in [('w', True), ('h', 0), ('w', 10**9), ('fl_y', -10), ('fl_x', math.inf),
                             ('cx', '0'), ('cy', 100), ('transform_matrix', [[1]*4]*4),
                             ('transform_matrix', np.diag([1, 1, -1, 1]).tolist())]:
            frames = [dict(self.frames[0], **{field: value}), self.frames[1]]
            with self.subTest(field=field), self.assertRaises(ValueError):
                panes.triangulate(frames, self.doc)
            with self.assertRaises(ValueError):
                panes.masks(frames[0], [])
        for second in (camera(), camera(.001), camera(0., 3.)):
            frames = [camera(), second]
            with self.assertRaises(ValueError):
                panes.triangulate(frames, picks(frames, self.window))

    def test_negative_depth_folded_shape_reprojection_and_inconsistent_order(self):
        shifted = self.window.copy()
        shifted[0, 2] = -5.8
        wide = self.window*[1.6, 3.7, 1.]
        tiny = self.window*[.2, .2, 1.]
        for xyz in (shifted, wide, tiny, self.window*[1., 1., -1.]):
            with self.assertRaises(ValueError):
                panes.triangulate(self.frames, picks(self.frames, xyz))
        for idx in ([0, 2, 1, 3], [1, 2, 3, 0], [0, 3, 2, 1], [0, 0, 2, 3]):
            doc = deepcopy(self.doc)
            doc['panes'][0]['views'][1]['corners'] = corners(self.frames[1], self.window[idx])
            with self.assertRaises(ValueError):
                panes.triangulate(self.frames, doc)
        for p in self.doc['panes'][0]['views'][1]['corners']:
            p[1] += 8
        with self.assertRaisesRegex(ValueError, 'pixels'):
            panes.triangulate(self.frames, self.doc)

    def test_offscreen_and_plane_crossing_agree_with_independent_ray_intersections(self):
        mask = panes.masks(self.frames[0], [self.window+[0, 0, 9], self.window+[80, 0, 0]])
        self.assertFalse(mask.any())
        # Plane z = x - 1, -1 < x < 2. Two corners behind the camera.
        crossing = np.array([[-1, .2, -2], [2, .2, 1], [2, -.2, 1], [-1, -.2, -2]])
        y, x = np.mgrid[:80, :100]
        u, v = (x+.5-50)/80, (40-y-.5)/80
        depth = 1/(1+u)
        expected = (u*depth > -1+1e-9) & (np.abs(v*depth) < .2-1e-9)
        for shape in (crossing, crossing[::-1], crossing*.0001):
            np.testing.assert_array_equal(panes.masks(camera(), [shape]), expected)
