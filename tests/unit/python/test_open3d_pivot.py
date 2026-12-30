"""Rigid refinement should not depend on the Place origin."""
from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'scripts'))
try:
    import open3d_geometry as geometry
except ModuleNotFoundError as exc:
    if exc.name != 'open3d':
        raise
    geometry = None


@unittest.skipIf(geometry is None, 'Run with scripts/requirements-open3d.txt')
class PivotTests(unittest.TestCase):
    def test_same_room_far_from_origin(self):
        rng = np.random.default_rng(187)
        def scan():
            faces = []
            for axis, offset in [(0, -2), (2, 2), (1, 0), (0, 2), (2, -2)]:
                points = rng.uniform([-2, 0, -2], [2, 2, 2], (6000, 3))
                points[:, axis] = offset
                faces.append(points + rng.normal(0, .001, points.shape))
            return np.vstack(faces)

        angle = np.deg2rad(.87)
        c, s = np.cos(angle), np.sin(angle)
        rotation = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
        source, target = scan() @ rotation.T, scan()
        # A small number of distant returns must not pull the pivot towards them.
        source = np.vstack([source, rng.uniform(400, 410, (500, 3))])
        for offset in (np.zeros(3), np.array([16., 0., -12.])):
            result = geometry.refine(source + offset, target + offset)
            self.assertIsNotNone(result)
            matrix = np.array(result['delta']).reshape(4, 4).T
            unseen = rng.uniform(-2, 2, (200, 3))
            recovered = geometry.apply(unseen @ rotation.T + offset, matrix)
            np.testing.assert_allclose(unseen + offset, recovered, atol=.002)
            np.testing.assert_allclose(result['pivotXZ'], offset[[0, 2]], atol=.2)
