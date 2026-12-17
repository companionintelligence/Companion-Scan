"""Moving samples are excluded from the loss, not treated as unmeasured rays."""
import json
from pathlib import Path
import runpy
import tempfile
import unittest

try:
    import torch
    import numpy as np
except ImportError:
    torch = None


@unittest.skipUnless(torch is not None, "requires the optional CPU room-field environment")
class RoomFieldMask(unittest.TestCase):
    def test_mask_preserves_indices_and_keeps_unknown_depth(self):
        worker = runpy.run_path(str(Path(__file__).parents[3] / "scripts" / "room-field.py"))
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            frame = {"K": [16, 16, 8, 8, 16, 16], "T": np.eye(4).tolist()}
            (root / "views.json").write_text(json.dumps([frame, frame]))
            rgb = np.zeros((256, 3), dtype=np.uint8)
            rgb[0] = [255, 0, 0]
            rgb[1] = [0, 255, 0]
            z = np.full(256, 2, dtype="<f4")
            z[:2] = [-1, 0]
            for i in [0, 1]:
                rgb.tofile(root / f"{i}.rgb")
                (z if i else np.full_like(z, -1)).tofile(root / f"{i}.z")
            rays, colors, guides, _, _, count = worker["load_views"](root, "cpu")
            self.assertEqual(count, 1)
            self.assertEqual(len(rays), 255)
            self.assertEqual(len(colors), len(rays))
            self.assertEqual(colors[:, 0].sum().item(), 0)
            self.assertEqual(colors[0].tolist(), [0, 1, 0])
            self.assertEqual(guides[0].tolist(), [0, 0, 1])
            self.assertEqual(guides[:, 1].sum().item(), 254)
            np.full_like(z, -1).tofile(root / "1.z")
            with self.assertRaisesRegex(ValueError, "No static"):
                worker["load_views"](root, "cpu")


if __name__ == "__main__":
    unittest.main()
