"""CPU contract tests for the WildTrack3D adapter. Never loads the checkpoint."""
import hashlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path

from file_links import link_or_skip

try:
    import numpy as np
    from PIL import Image
except ImportError:
    np = None

if np is not None:
    path = Path(__file__).resolve().parents[3] / "scripts" / "wildtrack3d.py"
    spec = importlib.util.spec_from_file_location("scan_tracking", path)
    worker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)


@unittest.skipIf(np is None, "Requires NumPy and Pillow")
class WildTrackWorkerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)
        data = io.BytesIO()
        Image.new("RGB", (128, 64), color="blue").save(data, format="JPEG")
        self.frames = []
        for i in range(2):
            (self.work / f"wt-{i:04d}.jpg").write_bytes(data.getvalue())
            self.frames.append({
                "K": [70, 72, 64+i, 32, 128, 64],
                "timeMs": 7000+250*i,
                "sha256": hashlib.sha256(data.getvalue()).hexdigest(),
            })
        self.request = {"version": 1, "frames": self.frames, "clips": [
            {"frames": [0, 1], "boxes": [[.25, .25, .75, .75]]}
        ]}

    def test_rejects_wrong_checkpoint_before_deserialization(self):
        path = self.work / "test.ckpt"
        digest = hashlib.sha256(b"abc").hexdigest()
        self.assertFalse(worker.verified(path, 3, digest))
        path.write_bytes(b"abc")
        self.assertFalse(worker.verified(path, 4, digest))
        self.assertFalse(worker.verified(path, 3, "wrong"))
        self.assertTrue(worker.verified(path, 3, digest))

    def test_calibration_and_mask_backprojection(self):
        class ModelFixture:
            def track(self, images, boxes, k, times):
                np.testing.assert_array_equal(k, [[70, 0, 64], [0, 72, 32], [0, 0, 1]])
                np.testing.assert_array_equal(boxes, [[32, 16, 96, 48]])
                np.testing.assert_array_equal(times, [0, .25])
                np.testing.assert_array_equal(images[1].shape, (64, 128, 3))
                mask = np.zeros((1, 64, 128), dtype=bool)
                mask[0, 0, 1] = True
                row = dict(center=np.array([[0, 1, 2]]), dims=np.ones((1, 3)),
                           R=np.eye(3)[None], score=[.8], masks=mask)
                return [row, row]
        worker.run(self.work, self.request, ModelFixture())
        output = json.loads((self.work / "wildtrack-output.json").read_text())
        self.assertEqual(output["clips"][0][0][0]["center"], [0, 1, 2])
        for i in (0, 1):
            mask = (self.work / f"wt-0-{i}-0.mask").read_bytes()
            self.assertEqual(len(mask), 1024)
            self.assertEqual(mask[0], 2 << i)

    def test_rejects_symlinked_images(self):
        image = self.work / "wt-0001.jpg"
        image.unlink()
        link_or_skip(self, image, self.work / "wt-0000.jpg")
        with self.assertRaisesRegex(ValueError, "Invalid input"):
            worker.run(self.work, self.request, None)

    def test_rejects_tampered_images(self):
        (self.work / "wt-0001.jpg").write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "Changed camera image"):
            worker.run(self.work, self.request, None)

    def test_rejects_wrong_lens_bad_box_and_time(self):
        self.frames[1]["K"][2] = 90
        with self.assertRaisesRegex(ValueError, "Inconsistent"):
            worker.validate(self.request)
        self.frames[1]["K"][2] = 64
        self.frames[1]["timeMs"] = 7000
        with self.assertRaisesRegex(ValueError, "Inconsistent"):
            worker.validate(self.request)
        self.frames[1]["timeMs"] = 7500
        self.request["clips"][0]["boxes"][0][2] = 1.1
        with self.assertRaisesRegex(ValueError, "Invalid box"):
            worker.validate(self.request)
