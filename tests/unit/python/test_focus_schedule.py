"""Scheduling is advisory. Test the saved-worker path without GPU or downloads."""
from contextlib import ExitStack
import hashlib
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
import grounded_sam2_worker as worker


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


class FocusScheduleTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        folder = Path(temp.name) / "session"
        folder.mkdir()
        self.args = SimpleNamespace(session_dir=folder, scan_id="scan", threshold=.3,
                                    frame=[], focus=["chair", "table"], species=False, bioclip=False,
                                    engine="grounded-sam2", prioritize_focus=True, raw_masks=False,
                                    evidence_only=False, out=folder / "staging")
        self.labels = ["chair", "table", "lamp"]
        self.frames = []
        self.prior = folder / "grounded-sam2.json"
        self.broad = dict(schemaVersion=1, models=dict(worker.REVISIONS), threshold=.3, engine=self.args.engine,
                          sessionId=folder.name, scanId="scan", labels=self.labels, frames=self.frames)
        log = folder / "keyframes.jsonl"
        for i in range(12):
            image = folder / f"kf-{i:05d}.jpg"
            depth = image.with_suffix(".depth")
            image.write_bytes(bytes([i]))
            depth.write_bytes(bytes([i, i]))
            self.args.frame.append(image.name)
            row = dict(file=image.name, depth=dict(file=depth.name), epoch=1, arRunId="run",
                       intrinsics=dict(width=8, height=8, fx=8, fy=8, cx=4, cy=4),
                       pose=dict(position=dict(x=.01*i, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1)),
                       imageSha256=digest(image.read_bytes()), depthSha256=digest(depth.read_bytes()),
                       scaleMode="native-metric")
            line = json.dumps(row).encode()
            with log.open("ab") as handle:
                handle.write(line + b"\n")
            instances = [dict(label=label, detectorScore=.69, review=[], depthCoverage=.60, depthSamples=32)
                         for label in self.args.focus]
            self.frames.append(dict(file=image.name, sha256=row["imageSha256"], depthSha256=row["depthSha256"],
                                    recordSha256=digest(line), instances=instances))
        # The last frame needs the second requested class.
        self.frames[-1]["instances"].pop()

    def plan(self, **changes):
        self.prior.write_text(json.dumps({**self.broad, **changes}))
        order, later = worker.focus_queue(self.args, self.labels)
        self.assertEqual(sorted(order), list(range(len(self.frames))))
        if later:
            self.assertEqual(order[-len(later):], [entry["index"] for entry in later])
            self.assertEqual(len({entry["key"] for entry in later}), len(later))
        return order, later

    def test_both_labels_twice_with_depth_support_before_deferring(self):
        order, later = self.plan()
        self.assertTrue(later)
        self.assertEqual(self.plan(), (order, later))
        self.assertEqual(order[0], 0)
        self.assertLess(order.index(11), len(order) - len(later))
        for change in (dict(review=["near-full-frame"]), dict(depthCoverage=.49),
                       dict(depthSamples=23), dict(detectorScore=.49), dict(focusLabel="table")):
            with self.subTest(change=change):
                item = self.frames[later[0]["index"]]["instances"][1]
                before = item.copy()
                item.update(change)
                _, next_later = self.plan()
                for i in (later[0]["index"], later[0]["index"]+1):
                    self.assertNotIn(i, [entry["index"] for entry in next_later])
                item.clear()
                item.update(before)

    def test_wrong_prompt_session_model_or_changed_inputs_keep_priority(self):
        for change in (dict(threshold=.45), dict(models={}), dict(labels=["chair"]),
                       dict(scanId="another"), dict(sessionId="another"), dict(focusLabels=self.args.focus)):
            self.assertFalse(self.plan(**change)[1])
        _, later = self.plan()
        idx = later[0]["index"]
        image = self.args.session_dir / self.args.frame[idx]
        for path in (image, image.with_suffix(".depth"), image.parent / "keyframes.jsonl"):
            before = path.read_bytes()
            path.write_bytes(b"changed")
            self.assertNotIn(idx, [entry["index"] for entry in self.plan()[1]])
            path.write_bytes(before)
        self.prior.write_text("broken")
        self.assertEqual(worker.focus_queue(self.args, self.labels), (list(range(12)), []))

    def test_new_baselines_rotations_tracking_and_calibration_take_priority(self):
        row = json.loads((self.args.session_dir / "keyframes.jsonl").read_text().splitlines()[0])
        self.assertTrue(worker._repeat_camera(row, row))
        for diff in (dict(epoch=2), dict(arRunId="new"), dict(intrinsics={}),
                     dict(pose={**row["pose"], "position": dict(x=.21, y=0, z=0)}),
                     dict(pose={**row["pose"], "rotation": dict(x=0, y=1, z=0, w=0)})):
            self.assertFalse(worker._repeat_camera(row, {**row, **diff}))

    def test_full_queue_on_both_execution_paths_restores_capture_order_before_lift(self):
        order, later = self.plan()
        for cuda in (True, False):
            with self.subTest(cuda=cuda), ExitStack() as stack:
                device = SimpleNamespace(device="cuda" if cuda else "cpu", vendor="test", is_cuda=cuda,
                                         use_autocast_fp16=lambda: False)
                transformers = Mock()
                transformers.Sam2Config.get_config_dict.return_value = ({"model_type": "sam2"}, {})
                transformers.Sam2Model.from_pretrained.return_value = (
                    Mock(), dict(missing_keys=[], mismatched_keys=[], error_msgs=[]))
                stack.enter_context(patch.dict(sys.modules, {
                    "transformers": transformers, "huggingface_hub.errors": SimpleNamespace(LocalEntryNotFoundError=OSError),
                }))
                stack.enter_context(patch.object(worker, "checkpoints", return_value=("dino", "sam")))
                stack.enter_context(patch.object(worker, "KeyframeDetector", return_value=device))
                observed = []
                def produce(raw, *_, **kwargs):
                    observed.append(raw[0])
                    return 8, 8, []
                for name in ("segment_boxes", "grounded"):
                    stack.enter_context(patch.object(worker, name, side_effect=produce))
                detect = stack.enter_context(patch.object(worker, "detect_boxes", return_value=[]))
                lift = stack.enter_context(patch("mask_geometry.lift", return_value=[]))
                self.assertEqual(worker.infer(self.args, self.labels, device, Mock()), 0)
                self.assertEqual(observed, order)
                if cuda:
                    self.assertEqual([call.args[0][0] for call in detect.call_args_list], order)
                self.assertEqual([f["file"] for f in lift.call_args.args[1]], self.args.frame)
                result = json.loads(self.args.out.read_text())
                self.assertEqual([f["file"] for f in result["frames"]], self.args.frame)
                self.assertEqual(result["focusSchedule"], dict(order=order, drained=later))
                self.assertEqual(json.loads(self.prior.read_text()), self.broad)
