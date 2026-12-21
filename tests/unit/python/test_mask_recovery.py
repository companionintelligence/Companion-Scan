"""No checkpoint downloads. Registration needs the optional OpenCV runtime."""
import hashlib
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
from grounded_sam2_worker import encode_instance
from mask_recovery import apply, retry_queries, revisit, select


def item(label, x, y, width, height, score=.4):
    mask = np.zeros((200, 320), dtype=bool)
    mask[y:y+height, x:x+width] = True
    return encode_instance(dict(label=label, confidence=score), mask, .85)


def frame(name, raw, *items):
    return dict(width=320, height=200, file=name, sha256=hashlib.sha256(raw).hexdigest(),
                instances=list(items), elapsedMs=0)


class MaskRecoveryTests(unittest.TestCase):
    def test_contrast_uses_only_request_and_retains_detector_score(self):
        src = frame("a", b"one", item("chair", 20, 95, 30, 50))
        labels = ["counter", "chair"]
        self.assertFalse(retry_queries(["desk", "chair"], src["instances"]))
        proposal = dict(label="checkout counter", confidence=.45, bbox=[110, 65, 120, 100])
        checks = [dict(proposal, label="bar stool"), dict(proposal, confidence=.24), proposal]
        chosen = select(src, checks, labels, .3)
        self.assertEqual(chosen, [dict(proposal, label="counter", confirmation=proposal["label"])])
        counter = item("counter", 110, 65, 120, 100, score=.45)
        apply(src, [counter], chosen, ["chair"])
        self.assertEqual(src["instances"][-1]["detectorScore"], .45)
        self.assertEqual(src["instances"][-1]["confirmation"], "checkout counter")
        self.assertFalse(select(src, checks, labels, .3))

    def test_conflict_review_bad_mask_and_capacity_are_not_bypassed(self):
        chair = item("chair", 75, 35, 45, 60)
        chair["review"] = ["needs-another-view"]
        src = frame("a", b"x", chair)
        chosen = [dict(label="counter", confidence=.4, confirmation="checkout counter")]
        for obj in (item("counter", 75, 35, 45, 60),
                    dict(item("counter", 165, 30, 45, 60), review=["near-full-frame"]),
                    dict(item("counter", 165, 30, 45, 60), predictedIoU=.57)):
            apply(src, [obj], chosen, [])
        apply(src, [item("counter", 130, 35, 80, 60)], chosen, [], limit=1)
        self.assertEqual(src["instances"], [chair])

    def test_reject_changed_photo_and_unchanged_budget_for_no_query(self):
        src = frame("a", b"one")
        fail = Mock(side_effect=AssertionError)
        with self.assertRaisesRegex(ValueError, "changed"):
            revisit([src], lambda _: b"two", fail, fail, ["chair"], ["chair"], .3, 12)
        revisit([src], lambda _: b"one", fail, fail, ["chair"], ["chair"], .3, 12)
        fail.assert_not_called()

    def test_registered_prompt_needs_independent_segmentation(self):
        try:
            import cv2
        except ImportError:
            self.skipTest("Registration requires OpenCV")
        rng = np.random.default_rng(4)
        image = rng.integers(0, 255, (200, 320), dtype=np.uint8)
        frames = {"a": cv2.imencode(".png", image)[1].tobytes(),
                  "b": cv2.imencode(".png", np.roll(image, 7, axis=1))[1].tobytes()}
        for x in [40, 87]:
            a = frame("a", frames["a"], item("window", 80, 40, 130, 125))
            b = frame("b", frames["b"])
            sampler = Mock(return_value=(320, 200, [item("window", x, 40, 130, 125)]))
            revisit([a, b], frames.__getitem__, None, sampler, ["window"], ["window"], .3, 12, cv2=cv2)
            sampler.assert_called_once()
            self.assertEqual(len(b["instances"]), int(x == 87))
            if b["instances"]:
                self.assertEqual(b["instances"][0]["confirmation"], "registered:a")
                self.assertEqual(b["instances"][0]["bboxPx"][0], 87)
