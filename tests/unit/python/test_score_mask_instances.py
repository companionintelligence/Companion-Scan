import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
from score_mask_instances import DESK, JPEG_SHA, score


class MaskScoreTest(unittest.TestCase):
    def test_two_identical_labels_require_two_different_detections(self):
        frames = [
            dict(file=f"kf-{i:05d}.jpg", width=640, height=480, sha256=JPEG_SHA[i], instances=[])
            for i in range(len(DESK))
        ]
        item = dict(label="monitor", bboxPx=DESK[0]["monitor"][0], detectorScore=0.8)
        frames[0]["instances"] = [item, item]
        self.assertEqual(score({"frames": frames})["monitor"],
                         dict(predicted=2, matched=1, expected=15, precision=0.5, recall=0.0667))
        frames[0]["instances"].append(dict(item, bboxPx=DESK[0]["monitor"][1]))
        self.assertEqual(score({"frames": frames})["monitor"]["matched"], 2)
        frames[1]["sha256"] = JPEG_SHA[0]
        with self.assertRaises(ValueError):
            score({"frames": frames})


if __name__ == "__main__":
    unittest.main()
