"""Synthetic analytic checks of the CPU scorer. No GPU or real photos."""
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import numpy as np

from . import splat_score as scoring


def gaussian(p=(0, 0, 2), colour=(.5, .5, .5), scale=(.04, .04, .04),
             quat=(1, 0, 0, 0), opacity=.5, rest=()):
    values = dict(zip('xyz', p), opacity=math.log(opacity/(1-opacity)))
    for key, fields in (('f_dc', (np.asarray(colour)-.5)*math.sqrt(4*math.pi)),
                        ('rot', quat), ('scale', np.log(scale)), ('f_rest', rest)):
        values.update((f'{key}_{i}', v) for i, v in enumerate(fields))
    return values


def write(path, *rows):
    # Brush 0.3 sorts fields lexically, including f_rest_10 before f_rest_2.
    names = sorted(rows[0])
    header = ['ply', 'format binary_little_endian 1.0', 'comment Exported from Brush',
              f'element vertex {len(rows)}', *(f'property float {n}' for n in names), 'end_header']
    data = np.array([[row[key] for key in names] for row in rows], dtype='<f4')
    path.write_bytes(('\n'.join(header)+'\n').encode()+data.tobytes())
    return scoring.load(path)


def camera():
    return dict(K=np.array([[60., 0, 31], [0, 60., 31], [0, 0, 1]]),
                R=np.eye(3), t=np.zeros(3))


def draw(model):
    return scoring.render(model, **camera(), width=64, height=64)


class SplatScoreTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)/'private-test.ply'

    def test_reject_overflow_truncation_ambiguous_layout_and_invalid_params(self):
        write(self.path, gaussian())
        data = self.path.read_bytes()
        for altered in (data[:-1], data+b'\0', data.replace(b'vertex 1', b'vertex 500001'),
                        data.replace(b'end_header', b'element face 0\nend_header'),
                        data.replace(b'comment ', b'comment '+b'a'*9000),
                        data.replace(b'little', b'big'), data.replace(b'float x', b'float z'),
                        data.replace(b'float x', b'double x'), data.replace(b'f_dc_0', b'f_rest_0')):
            self.path.write_bytes(altered)
            with self.assertRaises(ValueError):
                scoring.load(self.path)
        for row in (gaussian(quat=(0, 0, 0, 0)), gaussian(p=(0, 0, float('nan'))),
                    gaussian(rest=(1.,)), dict(gaussian(), opacity=float('inf')),
                    dict(gaussian(), scale_1=31)):
            with self.assertRaises(ValueError):
                write(self.path, row)

    def test_depth_sort_near_clip_and_batch_boundaries(self):
        m = write(self.path, gaussian(p=(0, 0, 3), colour=(0, 0, 1)),
                  gaussian(p=(0, 0, -.1), colour=(0, 1, 0)),
                  gaussian(p=(0, 0, .003), colour=(0, 1, 0)),
                  gaussian(colour=(1, 0, 0)))
        rgb, alpha = draw(m)
        self.assertAlmostEqual(alpha[31, 31], .75)
        # Near red contributes half the energy and far blue gets one quarter.
        np.testing.assert_allclose(rgb[31, 31], [127.5, 0, 63.75], atol=1)
        with patch.object(scoring, 'BATCH', 1):
            other, blend = draw(m)
        np.testing.assert_array_equal(other, rgb)
        np.testing.assert_allclose(blend, alpha, atol=1.e-10)
        with patch.object(scoring, 'MAX_WORK', 10), self.assertRaises(ValueError):
            draw(m)

    def test_project_ellipse_scale_rotation_and_depth(self):
        base = gaussian(scale=(.2, .02, .02))
        _, normal = draw(write(self.path, base))
        _, rotated = draw(write(self.path, dict(base, rot_0=2, rot_3=2)))
        _, distant = draw(write(self.path, dict(base, z=4)))
        self.assertGreater(normal[31, 37], .29)
        self.assertEqual(normal[37, 31], 0)
        self.assertGreater(rotated[37, 31], .29)
        self.assertEqual(rotated[31, 37], 0)
        self.assertAlmostEqual(normal[31, 37], .5*math.exp(-18/36.3), places=5)
        self.assertLess(distant[31, 37], .08)

    def test_spherical_harmonics_in_world_space_and_channel_order(self):
        for degree, expected in enumerate((0., .488602512, .630783131, .746352665)):
            n = (degree+1)**2-1
            rest = np.zeros((3, n))
            if degree:
                rest[2, degree*(degree+1)-1] = 1
            m = write(self.path, gaussian(colour=(0, 0, 0), rest=rest.ravel()))
            self.assertEqual(m.degree, degree)
            rgb, _ = draw(m)
            np.testing.assert_allclose(rgb[31, 31], [0, 0, expected*127.5], atol=.51)
        m = write(self.path, gaussian(colour=(0, 0, 0), rest=[0, 0, -1]+[0]*6))
        # Look down world +X from two units left of the splat.
        cam = camera()
        cam.update(R=np.array([[0, 0, -1], [0, 1, 0], [1, 0, 0]]), t=np.array([2, 0, 2]))
        rgb, _ = scoring.render(m, **cam, width=64, height=64)
        np.testing.assert_allclose(rgb[31, 31], [62, 0, 0], atol=1)

    def test_no_coverage_and_no_pose_never_earn_credit_for_black_pixels(self):
        m = write(self.path, gaussian(p=(0, 0, -1)))
        image, alpha = draw(m)
        self.assertFalse(np.any(alpha))
        views = [dict(camera(), image=image)] + [None]*9
        result = scoring.score(self.path, views)
        self.assertEqual(result['scored'], 1)
        self.assertEqual(result['psnr'], 120)
        self.assertEqual(result['coverage'], 0)
        self.assertEqual(result['reasons'], ['coverage', 'geometry', 'registration'])
        self.assertFalse(result['passed'])
        empty = scoring.score(self.path, [None]*10)
        self.assertEqual(empty['scored'], 0)
        for field in ('psnr', 'ssim', 'coverage', 'worst'):
            self.assertIsNone(empty[field])
        self.assertNotIn('private', json.dumps(empty, allow_nan=False))
        with self.assertRaises(ValueError):
            scoring.score(self.path, views[1:])

    def test_invalid_camera_and_camera_repeats_do_not_count(self):
        write(self.path, gaussian())
        image = np.full((64, 64, 3), 70, np.uint8)
        valid = dict(camera(), image=image)
        views = [valid, dict(valid, image=image+3), dict(valid, t=np.ones(3)),
                 dict(valid, R=np.zeros((3, 3))), dict(valid, K=np.eye(3)*np.nan)]
        result = scoring.score(self.path, views+[None]*5)
        self.assertIn('render', result['reasons'])
        self.assertIn('duplicate', result['reasons'])
        self.assertEqual(result['registered'], 5)
        self.assertEqual(result['scored'], 1)
        self.assertFalse(result['passed'])

    def test_resize_scales_focal_length_and_pixel_centres(self):
        k = np.array([[700., 0, 511.5], [0, 720., 255.5], [0, 0, 1]])
        original = k.copy()
        image = np.full((512, 1024, 3), 174, np.uint8)
        resized, scaled, _, _ = scoring._view(dict(camera(), K=k, image=image))
        self.assertEqual(resized.shape, (256, 512, 3))
        np.testing.assert_allclose(scaled, [[350, 0, 255.5], [0, 360, 127.5], [0, 0, 1]])
        np.testing.assert_array_equal(k, original)

    def test_quality_uses_every_view_and_reports_worst_patch(self):
        # The self-rendered references here check gate logic only.
        splats = [gaussian(p=(x/12, y/12, 2+.11*math.cos(x)),
                            colour=(.7+.25*math.sin(y), .5, .25), opacity=.9, scale=(.06,)*3)
                  for x in range(-16, 17) for y in range(-16, 17)]
        model = write(self.path, *splats)
        views = []
        for i in range(10):
            cam = dict(camera(), t=np.array([i*.01, 0, 0]))
            image, _ = scoring.render(model, **cam, width=64, height=64)
            views.append(dict(cam, image=image))
        result = scoring.score(self.path, views, seed=model.centres)
        self.assertTrue(result['passed'], result['reasons'])
        self.assertEqual(result['coverage'], 1.)
        self.assertEqual(result['scored'], 10)
        self.assertAlmostEqual(result['ssim'], 1.)
        self.assertFalse(scoring._geometry(model, model.centres+10))
        self.assertFalse(scoring._geometry(model, model.centres*.1))
        views[6]['image'][32:48, 16:32] = 0
        bad = scoring.score(self.path, views, seed=model.centres)
        self.assertFalse(bad['passed'])
        self.assertIn('psnr', bad['reasons'])
        self.assertIn('patch', bad['reasons'])
        self.assertEqual(bad['worst']['sample'], 7)
        self.assertEqual((bad['worst']['row'], bad['worst']['col']), (2, 1))
        self.assertNotIn('private-test', json.dumps(bad, allow_nan=False))
        # Even nine exact matches cannot hide a single low-contrast reference.
        views[6]['image'][:] = 128
        contrast = scoring.score(self.path, views)
        self.assertGreater(contrast['ssim'], .8)
        self.assertIn('ssim', contrast['reasons'])


class LimitedRenderTest(unittest.TestCase):
    def test_tilted_ellipses_keep_the_same_pixels_depth_order_and_alpha(self):
        with TemporaryDirectory() as tmp:
            points = [gaussian(p=(x, y, z), colour=col, scale=(.91, .015, .04),
                               quat=(math.cos(r), 0, 0, math.sin(r)), opacity=.78)
                      for x, y, z, col, r in [
                          (-.01, .033, 2, (1, 0, 0), .39),
                          (.015, -.03, 2.1, (0, 1, 0), -.35),
                          (-1.25, -.65, 1.7, (0, 0, 1), .42),
                          (1.12, .37, 1.9, (0, .4, 1), .47),
                      ]]
            model = write(Path(tmp)/'shapes.ply', *points)
            reference = draw(model)
            *_, areas, _ = scoring._project(model, **camera(), width=64, height=64)
            self.assertGreater(areas.sum(), 4500)
            with patch.object(scoring, 'MAX_WORK', 4500), patch.object(scoring, 'BATCH', 83):
                actual = draw(model)
            np.testing.assert_array_equal(actual[0], reference[0])
            np.testing.assert_allclose(actual[1], reference[1], atol=1.e-10)

    def test_true_overflow_and_excessive_scanline_counts_still_stop(self):
        with TemporaryDirectory() as tmp:
            model = write(Path(tmp)/'full.ply', gaussian(scale=(10., 10., 10.)))
            for limit in [50, 3500]:
                with patch.object(scoring, 'MAX_WORK', limit), self.assertRaises(ValueError):
                    draw(model)
