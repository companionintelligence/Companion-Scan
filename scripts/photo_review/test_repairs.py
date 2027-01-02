"""Fixed-camera metrics and geometry protections for simulation repairs."""
import unittest

import numpy as np

from .compare_repairs import COLS, ROWS, STRIDE, check_patches, check_support, combine, count, validate


def patch(points=((0, 0), (0, 1), (1, 0)), radii=(2., 2., 2.)):
    uv = (np.array(points, dtype=float)+[COLS/2, ROWS/2])/[COLS, ROWS]
    uv[:, 1] = 1-uv[:, 1]
    yaw, pitch = ((uv-.5)*[2*np.pi, np.pi]).T
    xyz = np.column_stack((np.cos(pitch)*np.sin(yaw), np.sin(pitch), -np.cos(pitch)*np.cos(yaw)))
    xyz *= np.asarray(radii)[:, None]
    return xyz.astype('f4'), uv.astype('f4')


class RepairChecks(unittest.TestCase):
    def setUp(self):
        self.previous = np.array([[5, 5+STRIDE, 6]], dtype='u4')
        self.indices = np.array([[0, 1, 2]], dtype='u4')

    def test_holes_repaired_and_new_holes_are_counted_separately(self):
        a = count(np.array([True, True, False]), np.array([False, False, True]))
        b = count(np.array([True, True]), np.array([True, True]))
        total = combine([a, b])
        self.assertEqual((a['healed'], a['regressed']), (2, 1))
        self.assertEqual((total['beforeMissing'], total['afterMissing']), (4, 3))
        self.assertEqual(total['reductionPct'], 25)

    def test_separate_foreground_and_background_can_meet_in_the_image(self):
        # A midpoint cut along two edges leaves two surfaces with the same UVs and different depths.
        points = [(0, 0), (0, 1), (1, 0), (.5, .5), (.5, 0), (.5, 0), (.5, .5)]
        xyz, uv = patch(points, (1., 1., 4., 1., 1., 4., 4.))
        i = (ROWS//2)*STRIDE + COLS//2
        ids = np.array([i, i+STRIDE, i+1, i+STRIDE+2, i+STRIDE+3, i+STRIDE+4, i+STRIDE+5], dtype='u4')
        vertices = np.zeros((ids.max()+1, 3), 'f4')
        tex = np.zeros((len(vertices), 2), 'f4')
        vertices[ids], tex[ids] = xyz, uv
        original = np.array([[i-1, i-1+STRIDE, i], [i+STRIDE, i+STRIDE+1, i+1]], dtype='u4')
        indices = ids[[[0, 1, 3], [0, 3, 4], [2, 5, 6]]]
        report = check_patches(vertices, tex, original, indices)
        self.assertEqual(report['repairedHalfCells'], 1)
        with self.assertRaisesRegex(ValueError, 'depth jump'):
            check_patches(xyz, uv, self.previous, self.indices)

    def test_rejects_floating_and_unsupported_depths(self):
        vertices = np.array([[1., 0., 0.], [1., 0., 0.], [1., 0., 0.],
                             [1.01, 0., 0.], [1., 0., 0.], [1., 0., 0.]])
        with self.assertRaisesRegex(ValueError, 'no original support'):
            check_support(vertices, self.indices, self.indices+3, self.indices)
        with self.assertRaisesRegex(ValueError, 'unsupported'):
            check_support(vertices, self.indices, np.array([[0, 3, 4]]), self.indices)

    def test_rejects_excess_depth_at_both_scales(self):
        for radii in [(1., 1., 1.08), (8., 8., 8.16)]:
            with self.subTest(radii=radii), self.assertRaisesRegex(ValueError, 'depth jump'):
                check_patches(*patch(radii=radii), self.previous, self.indices)

    def test_rejects_other_cells_bad_winding_and_duplicate_coverage(self):
        for points, message in [
            (((0, 0), (0, 1), (2, 0)), 'multiple grid cells'),
            (((0, 0), (0, 1), (1, 1)), 'diagonal'),
            (((0, 0), (1, 0), (0, 1)), 'reversed'),
        ]:
            with self.subTest(points=points), self.assertRaisesRegex(ValueError, message):
                check_patches(*patch(points), self.previous, self.indices)
        i = (ROWS//2)*STRIDE + COLS//2
        with self.assertRaisesRegex(ValueError, 'overlays'):
            check_patches(*patch(), np.array([[i, i+STRIDE, i+1]], dtype='u4'), self.indices)

    def test_undo_requires_original_prefixes_even_for_signed_zero(self):
        xyz = np.zeros((STRIDE*(ROWS+1), 3), 'f4')
        uv = np.zeros((len(xyz), 2), 'f4')
        original = xyz, self.previous, 'before', uv
        validate(original, original, restored=True)
        changed = xyz.copy()
        changed[0, 0] = -0.
        with self.assertRaisesRegex(ValueError, 'positions'):
            validate(original, (changed, self.previous, 'after', uv))
        with self.assertRaisesRegex(ValueError, 'Extra indices'):
            validate(original, (xyz, np.vstack([self.previous, self.indices]), 'undo', uv), restored=True)


if __name__ == '__main__':
    unittest.main()
