"""Synthetic interchange and projection checks for the directional atlas."""
import base64
import json
import unittest

import numpy as np

from . import scenery


PLY = bytes(range(32)).hex()
AXES = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]])
CV = np.diag([1, -1, -1])
PIXELS = np.array([[[255, 0, 0, 255], [0, 255, 0, 255]],
                   [[0, 0, 255, 255], [0, 0, 0, 0]]], np.uint8)
# Also computed by the web client, with non-symmetric axes and off-axis lens.
VECTOR = dict(schema='companion.directional-rgb.v1', width=2, height=2,
              fx=2.5, fy=1.75, cx=.75, cy=1.25, axes=AXES.tolist(),
              rgba='/wAA/wD/AP8AAP//AAAAAA==',
              sha256='f6db37b12b3b3feba0ad89d5ff90f35c2d58c8d91e238570ff82373b5a39bd83')


def encode(axes=AXES, pixels=PIXELS, lens=(2.5, 1.75, .75, 1.25)):
    return scenery.encode(PLY, axes, pixels, *lens)


class InterchangeTest(unittest.TestCase):
    def test_reference_vector_and_json_round_trip(self):
        axes = AXES.astype(float)
        axes[0, 1] = -0.
        doc = encode(axes, np.asfortranarray(PIXELS), np.array([2.5, 1.75, .75, 1.25]))
        self.assertEqual(doc, VECTOR)
        result = scenery.decode(PLY, json.loads(json.dumps(doc, allow_nan=False)))
        np.testing.assert_array_equal(result.axes, AXES)
        np.testing.assert_array_equal(result.rgba, PIXELS)
        self.assertFalse(result.axes.flags.writeable)
        self.assertFalse(result.rgba.flags.writeable)

    def test_digest_binds_ply_lens_orientation_and_pixels(self):
        for ply in (None, '00'*32, PLY.upper(), PLY[:62]+'  ', PLY+'\n'):
            with self.subTest(ply=ply), self.assertRaises(ValueError):
                scenery.decode(ply, VECTOR)
        changed = encode(pixels=PIXELS[:, ::-1])
        for patch in (dict(fx=2.6), dict(fy=2), dict(cx=.5), dict(cy=.5),
                      dict(axes=AXES.T.tolist()), dict(rgba=changed['rgba']),
                      dict(sha256=changed['sha256'])):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                scenery.decode(PLY, {**VECTOR, **patch})

    def test_ambiguities_and_bad_shapes(self):
        for invalid in (None, [], {}, dict(VECTOR, extra=1), dict(VECTOR, schema='v2')):
            with self.assertRaises(ValueError):
                scenery.decode(PLY, invalid)
        for key, bad in (
            ('width', (2., True, -1, 513, 10**500)),
            ('height', ('2', None, 0, 513)),
            ('axes', (None, AXES, AXES.ravel().tolist(), [[1, 0]]*3,
                      [[True, 0, 0], *VECTOR['axes'][1:]], [[10**500]*3]*3)),
            ('fx', (float('inf'), '2.5', 10**500)),
            ('cy', (float('nan'), False, [])),
            ('sha256', (None, VECTOR['sha256'].upper())),
        ):
            for value in bad:
                with self.subTest(field=key, value=value), self.assertRaises(ValueError):
                    scenery.decode(PLY, {**VECTOR, key: value})

    def test_only_canonical_padded_base64(self):
        text = VECTOR['rgba']
        alias = text[:-3] + 'B=='
        self.assertEqual(base64.b64decode(text), base64.b64decode(alias))
        for value in (None, text.encode(), alias, text[:-1], text + '\n',
                      text.replace('/', '_'), text.replace('/', 'Ö'), 'A'*len(text)):
            with self.subTest(value=value), self.assertRaises(ValueError):
                scenery.decode(PLY, dict(VECTOR, rgba=value))

    def test_size_and_lens_limits(self):
        for w, h in ((1, 1), (512, 1), (1, 512), (225, 200)):
            pixels = np.full((h, w, 4), 255, np.uint8)
            doc = encode(pixels=pixels, lens=(1, 8192, w, h))
            bg = scenery.decode(PLY, doc)
            self.assertEqual((bg.width, bg.height), (w, h))
        for w, h in ((0, 1), (1, 0), (513, 1), (1, 513), (225, 201)):
            with self.subTest(size=(w, h)), self.assertRaises(ValueError):
                encode(pixels=np.full((h, w, 4), 255, np.uint8))
        for lens in ((.99, 1, 0, 0), (1, 8193, 0, 0), (1, 1, -.1, 0), (1, 1, 0, 2.1),
                     (float('nan'), 1, 1, 1), (True, 1, 1, 1), (1, 1, 1, 10**500)):
            with self.subTest(lens=lens), self.assertRaises(ValueError):
                encode(lens=lens)

    def test_reject_reflections_nonunit_axes_and_bad_pixels(self):
        for axes in (np.eye(4), np.diag([1, 1, -1]), np.diag([1, 1.001, 1]),
                     np.eye(3)*1.000004, np.full((3, 3), np.inf), np.eye(3, dtype=bool)):
            with self.subTest(axes=axes), self.assertRaises(ValueError):
                encode(axes)
        hidden = PIXELS.copy()
        hidden[1, 1, 0] = 1
        partial = PIXELS.copy()
        partial[1, 1, 3] = 1
        for pixels in (None, PIXELS[..., :3], PIXELS.astype(float),
                       np.zeros_like(PIXELS), hidden, partial):
            with self.subTest(pixels=pixels), self.assertRaises(ValueError):
                encode(pixels=pixels)


class ProjectionTest(unittest.TestCase):
    def setUp(self):
        self.bg = scenery.decode(PLY, encode(CV, lens=(1, 1, 1, 1)))

    def pixel(self, u, v):
        K = np.array([[1, 0, 1-u], [0, 1, 1-v], [0, 0, 1]])
        return scenery.sample(self.bg, K, np.eye(3), 1, 1)[0, 0]

    def test_camera_and_atlas_centres_differ_by_half_pixel(self):
        bg = scenery.decode(PLY, VECTOR)
        K = np.array([[2.5, 0, .25], [0, 1.75, .75], [0, 0, 1]])
        rgb = scenery.sample(bg, K, CV @ AXES.T, 2, 2)
        np.testing.assert_allclose(rgb, PIXELS[..., :3]/255, atol=1.e-12)

    def test_world_to_camera_roll_about_nontrivial_atlas(self):
        bg = scenery.decode(PLY, encode(AXES, lens=(1, 1, 1, 1)))
        roll = np.array([[0, -1, 0], [1, 0, 0], [0, 0, 1]])
        K = np.array([[1, 0, .5], [0, 1, .5], [0, 0, 1]])
        rgb = scenery.sample(bg, K, roll @ CV @ AXES.T, 2, 2)
        np.testing.assert_array_equal(rgb, np.rot90(PIXELS[..., :3], -1)/255)

    def test_bilinear_on_black_including_unobserved_texels(self):
        np.testing.assert_allclose(self.pixel(1, 1), [.25, .25, .25])
        np.testing.assert_allclose(self.pixel(.75, .5), [.75, .25, 0])
        np.testing.assert_allclose(self.pixel(1.5, 1), [0, .5, 0])
        np.testing.assert_array_equal(self.pixel(1.5, 1.5), [0, 0, 0])

    def test_clamp_only_inside_forward_field(self):
        np.testing.assert_array_equal(self.pixel(0, 0), [1, 0, 0])
        np.testing.assert_array_equal(self.pixel(1.999, .1), [0, 1, 0])
        np.testing.assert_array_equal(self.pixel(.2, 1.999), [0, 0, 1])
        for u, v in ((-.001, .5), (.5, -.001), (2, .5), (.5, 2)):
            np.testing.assert_array_equal(self.pixel(u, v), [0, 0, 0])
        for rotation in (CV, AXES):
            rgb = scenery.sample(self.bg, np.eye(3), rotation, 1, 1)
            np.testing.assert_array_equal(rgb, np.zeros((1, 1, 3)))

    def test_malformed_cameras_and_large_renders(self):
        I = np.eye(3)
        for K, R, w, h in ((np.eye(4), I, 1, 1), (I, -I, 1, 1),
                           (np.diag([0, 1, 1]), I, 1, 1), (np.ones((3, 3)), I, 1, 1),
                           (I, I, 513, 1), (I, I, 1, 0), (I, I, 1, True)):
            with self.subTest(K=K, R=R, w=w, h=h), self.assertRaises(ValueError):
                scenery.sample(self.bg, K, R, w, h)
        self.assertEqual(scenery.sample(self.bg, I, I, 512, 100).shape, (100, 512, 3))
