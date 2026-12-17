import tempfile
import unittest
from pathlib import Path

import numpy as np
from fuse_depth import build, enclosure, mixed_volume, triangles

BOX = {
    "floor": {"xz": [[-1, -1], [-1, 1], [1, 1], [1, -1]], "elevationM": -1},
    "ceiling": {"elevationM": 1},
}


class FusionTests(unittest.TestCase):
    def test_closed_and_inward(self):
        axes, sdf, _ = enclosure(BOX, 0.1)
        verts, faces, _ = triangles(sdf, axes, 0.1, 20000)
        edges = np.concatenate((faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]))
        _, counts = np.unique(np.sort(edges, axis=1), axis=0, return_counts=True)
        self.assertTrue((counts == 2).all())
        a, b, c = verts[faces].transpose(1, 0, 2)
        self.assertLess(float((np.cross(b - a, c - a) * a).sum()), 0)
        self.assertTrue((np.abs(verts) <= 1.001).all())

    def test_clear_unseen_middle_keep_measured_obstruction(self):
        axes, room, vertical = enclosure(BOX, 0.1)
        cam = np.eye(4)[None, :, :]
        k = np.array([[8, 0, 8], [0, 8, 8], [0, 0, 1]])
        depth = np.full((1, 16, 16), 500, np.uint16)
        sdf, report = mixed_volume(depth, cam, k, axes, room, vertical, 0.1, room > 0.1)
        self.assertGreater(report["inferredFreeVoxels"], 0)
        self.assertGreater(sdf[14, 14, 14], 0)
        self.assertLess(sdf[14, 14, 8], 0)
        with self.assertRaisesRegex(ValueError, "camera-Z"):
            mixed_volume(depth.astype("f"), cam, k, axes, room, vertical, 0.1, room > 0.1)

    def test_depth_provenance(self):
        with tempfile.TemporaryDirectory() as folder:
            p = Path(folder)
            np.savez(p / "depth.npz", field_sha256="wrong", depth_mm=np.zeros((1, 3, 3), np.uint16))
            (p / "field.npz").write_bytes(b"model")
            with self.assertRaisesRegex(ValueError, "another field"):
                build(p, p, p / "depth.npz", p, 0.04, 2000)

    def test_reject_invalid_bounds(self):
        with self.assertRaisesRegex(ValueError, "Invalid room"):
            enclosure({**BOX, "ceiling": {"elevationM": -2}}, 0.05)
        with self.assertRaisesRegex(ValueError, "budget"):
            enclosure(BOX, 0.001)


if __name__ == "__main__":
    unittest.main()
