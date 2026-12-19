"""A peer supplies 2D evidence. It cannot assign objects, poses or scan IDs."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
from fuse_masks import checked_fixed
from grounded_sam2_worker import encode_instance
from scan_tag_models import RF_SMALL, REVISIONS


class PeerMasks(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        config = self.root / RF_SMALL.split("/")[1] / "config.json"
        config.parent.mkdir()
        config.write_text(json.dumps({"id2label": {"1": "chair", "2": "N/A"}}))
        from scan_tag_models import FILES
        self.enterContext(patch("scan_tag_models.ROOT", self.root))
        self.enterContext(patch.dict(FILES[RF_SMALL], {"config.json": hashlib.sha256(config.read_bytes()).hexdigest()}))
        frame = self.root / "kf-00002.jpg"
        Image.new("RGB", (20, 15)).save(frame)
        mask = np.zeros((15, 20), dtype=bool)
        mask[1:10, 8:17] = True
        self.instance = encode_instance({"label": "chair", "confidence": 0.9}, mask, None)
        self.data = dict(schemaVersion=1, device="cuda (AMD ROCm, fp32)", models={RF_SMALL: REVISIONS[RF_SMALL]},
                         engine="rf-detr-seg-small", threshold=.3, labels=[], frames=[dict(
                             file=frame.name, width=20, height=15, elapsedMs=9, instances=[self.instance],
                             sha256=hashlib.sha256(frame.read_bytes()).hexdigest())])

    def validate(self, data):
        path = self.root / "masks.json"
        path.write_text(json.dumps(data))
        return checked_fixed(path, "rf-detr-seg-small", .3, self.root, ["kf-00002.jpg"])

    def test_evidence_is_bound_to_original_and_pinned_checkpoint(self):
        self.assertEqual(self.validate(self.data), self.data)
        for changes in [dict(engine="other"), dict(threshold=.1), dict(frames=[]),
                        dict(models={RF_SMALL: "different"}), dict(device="url\n")]:
            with self.assertRaises(ValueError):
                self.validate({**self.data, **changes})
        for changes in [dict(file="../kf-00002.jpg"), dict(sha256="0"*64), dict(width=19),
                        dict(depthSource="untrusted"), dict(instances=[self.instance]*13)]:
            with self.assertRaises(ValueError):
                self.validate({**self.data, "frames": [{**self.data["frames"][0], **changes}]})

    def test_mask_cannot_alter_geometry_or_supply_a_tag(self):
        for changes in [dict(areaPx=1), dict(bboxPx=[1, 2, 4, 5]), dict(maskPng="broken"),
                        dict(review=["overlapping-object"]), dict(confirmedBy="untrusted"),
                        dict(detectorScore=1.1), dict(detectorScore=True), dict(detectorScore=.1), dict(label="N/A"),
                        dict(label="unexpected"), dict(review=["surface"]), dict(centroidPx=[0, 0]),
                        dict(predictedIoU=0.7), dict(centroidPx=[100, 0])]:
            data = deepcopy(self.data)
            data["frames"][0]["instances"][0].update(changes)
            with self.assertRaises(ValueError):
                self.validate(data)
