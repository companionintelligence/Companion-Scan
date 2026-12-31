"""Only procedural examples, with a known unmeasured similarity and adverse controls."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import cv2
import numpy as np

from .align import Features, _sensitivity, register, run
from .alignment_model import decode
from .scene import _glb


def _panels():
    """Four disjoint textured surfaces at different depths."""
    texture = np.random.default_rng(10).integers(0, 256, (384, 384, 3), dtype=np.uint8)
    atlas = cv2.GaussianBlur(texture, (7, 7), 1.5)
    parts = []
    corners = np.array([[[0, 0], [1, 0], [1, 1]], [[0, 0], [1, 1], [0, 1]]])
    for i in range(4):
        uv = (corners + [i % 2, i // 2])/2
        xy = .82*(uv-.5)
        xyz = np.concatenate((xy, -np.ones((2, 3, 1))), axis=-1)*(3 + i*.65)
        parts.append(('component' if i == 2 else 'surface', xyz, uv))
    return _glb(parts, atlas, dict(eye=[0, 0, 0], target=[0, 0, -1],
                                   up=[0, 1, 0], fov=60, aspect=1))


def _features():
    rng = np.random.default_rng(47)
    xyz = rng.random((80, 3)) - .5
    screen = np.stack(np.meshgrid(np.linspace(.15, .85, 10),
                                  np.linspace(.15, .85, 8)), axis=-1).reshape(-1, 2)
    return Features(xyz, screen, np.arange(80) % 4, np.eye(80, 128, dtype='f'), 1.)


class AlignmentTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.left = self.root/'private-source.glb'
        self.right = self.root/'private-target.glb'
        self.out = self.root/'result'

    def test_offline_alignment_reopens_in_reference_frame(self):
        transform = np.eye(4)
        transform[:3, :3] = 1.7*cv2.Rodrigues(np.array([.17, -.2, .4]))[0]
        transform[:3, 3] = [3., -1., 8.]
        original = _panels()
        room = decode(original)
        reference = room.transformed(transform)
        self.left.write_bytes(original)
        self.right.write_bytes(reference)
        report = run(self.left, self.right, self.out)
        self.assertTrue(report['accepted'])
        self.assertFalse(report['measured'])
        self.assertGreaterEqual(report['heldOutInliers'], 4)
        self.assertLess(report['regionDriftFraction'], .04)
        np.testing.assert_allclose(report['movingToReference'], transform, atol=.003)
        data = (self.out/'aligned.glb').read_bytes()
        receipt = (self.out/'alignment.json').read_text()
        self.assertEqual(json.loads(receipt), report)
        self.assertNotIn('private-', receipt)
        self.assertEqual(self.left.read_bytes(), original)
        self.assertEqual(self.right.read_bytes(), reference)
        for label, payload in (('moving', original), ('reference', reference), ('aligned', data)):
            self.assertEqual(report[label+'SHA256'], hashlib.sha256(payload).hexdigest())
        after, expected = decode(data), decode(reference)
        np.testing.assert_array_equal(after.atlas, room.atlas)
        np.testing.assert_allclose(after.eye, expected.eye, atol=.003)
        np.testing.assert_allclose(after.up, expected.up, atol=.003)
        self.assertEqual(len(after.parts), len(room.parts))
        for (kind, xyz, uv), (expected_kind, coords, tex) in zip(after.parts, expected.parts):
            self.assertEqual(kind, expected_kind)
            np.testing.assert_allclose(xyz, coords, atol=.003)
            np.testing.assert_array_equal(uv, tex)
        with self.assertRaises(ValueError):
            run(self.left, self.right, self.out)
        self.assertEqual((self.out/'aligned.glb').read_bytes(), data)

    def test_missing_texture_emits_refusal_without_model(self):
        room = decode(_panels())
        room.atlas[:] = 0
        self.left.write_bytes(room.transformed(np.eye(4)))
        self.right.write_bytes(_panels())
        report = run(self.left, self.right, self.out)
        self.assertFalse(report['accepted'])
        self.assertIsNone(report['movingToReference'])
        self.assertIsNone(report['alignedSHA256'])
        self.assertEqual([x.name for x in self.out.iterdir()], ['alignment.json'])

    def test_malformed_or_identical_inputs_are_not_two_visits(self):
        original = _panels()
        self.left.write_bytes(original)
        for other in (original, original[:-8], original.replace(b'"measured":false', b'"measured":true '),
                      original.replace(b'"bufferView"', b'"badBuffers"'),
                      original.replace(b'"component-1"', b'"component-2"')):
            with self.subTest(size=len(other)):
                self.right.write_bytes(other)
                with self.assertRaises(ValueError):
                    run(self.left, self.right, self.out)
                self.assertFalse(self.out.exists())

    def test_reject_single_part_flat_or_localized_matches(self):
        for mode in ('flat', 'one-part', 'tiny-area', 'ambiguous-descriptors'):
            with self.subTest(mode=mode):
                a, b = _features(), _features()
                for frame in (a, b):
                    if mode == 'flat':
                        frame.points[:, 2] = 0
                    elif mode == 'one-part':
                        frame.parts[:] = 2
                    elif mode == 'tiny-area':
                        frame.screen *= .02
                    else:
                        frame.descriptors[:] = 1.
                self.assertFalse(register(a, b)['accepted'])

    def test_hidden_correspondences_cannot_fit_the_model(self):
        a, b = _features(), _features()
        withheld = np.random.default_rng(27).permutation(80)[::4]
        b.points[withheld] *= -1.
        result = register(a, b)
        self.assertEqual(result['reason'], 'failed-holdout')
        self.assertFalse(result['accepted'])
        self.assertIsNone(result['movingToReference'])

    def test_competing_poses_rejected_but_isolated_outliers_tolerated(self):
        a, b = _features(), _features()
        b.points[:12] += [.2, .1, 0.]
        result = register(a, b)
        self.assertTrue(result['accepted'])
        self.assertEqual(result['inliers'], 68)
        np.testing.assert_allclose(result['movingToReference'], np.eye(4), atol=1e-8)
        b.points[12:40] += [.2, .1, 0.]
        result = register(a, b)
        self.assertFalse(result['accepted'])
        self.assertEqual(result['reason'], 'competing-alignment')

    def test_leaving_out_one_region_exposes_unstable_rotation(self):
        a = _features()
        # Most observations lie on a line, with a single cell constraining
        # rotation about that line. Removing that cell makes the fit arbitrary.
        a.points[:, 1:] = 0
        a.points[:8, 1:] = np.random.default_rng(18).uniform(.08, .2, (8, 2))
        a.screen[:8] = [.03, .04]
        rot = cv2.Rodrigues(np.array([.45, 0., 0.]))[0]
        b = a.points @ rot.T
        drift = _sensitivity(a.points, b, (a.screen,), rot, np.zeros(3))
        self.assertGreater(drift, .04)
