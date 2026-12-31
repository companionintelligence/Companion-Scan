"""Offline ONNX contract tests using synthetic tensors and isolated model slots."""
import base64
from contextlib import ExitStack
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

try:
    import numpy as np
    from PIL import Image
except ModuleNotFoundError:
    np = None

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
from file_links import link_or_skip
from grounded_sam2_worker import encode_instance
import yolo_masks as yolo


def photo(width, height):
    buf = io.BytesIO()
    Image.new("RGB", (width, height), (255, 0, 51)).save(buf, "PNG")
    return buf.getvalue()


def fake_session():
    session = Mock()
    session.get_inputs.return_value = [SimpleNamespace(name="image", shape=[1, 3, 32, 32], type="tensor(float)")]
    session.get_outputs.return_value = [SimpleNamespace(type="tensor(float)") for _ in range(2)]
    session.get_providers.return_value = ["CPUExecutionProvider"]
    session.get_modelmeta.return_value.custom_metadata_map = {
        "task": "segment", "names": "{0: 'Pine cone', 1: 'Fern'}",
    }
    session.run.return_value = [
        np.array([[[4, 6, 20, 24, .8, 1, 1]]], dtype=np.float32),
        np.ones((1, 1, 8, 8), dtype=np.float32),
    ]
    return session


@unittest.skipIf(np is None, "NumPy and Pillow are required for YOLO tensors")
class Decoder(unittest.TestCase):
    def test_overlapping_silhouettes_with_competing_labels_stay_in_photo_review(self):
        session = fake_session()
        # The first pair agrees on 90% of pixels. The smaller, nested object is distinct.
        session.run.return_value[0] = np.array([[
            [0, 0, 20, 20, .9, 0, 1],
            [0, 0, 18, 20, .8, 1, 1],
            [0, 0, 8, 8, .7, 1, 1],
        ]], dtype=np.float32)
        run = yolo.segmenter(session, ["bed", "couch"], [], .3, encode_instance, 12)
        masks = run(photo(32, 32))[2]
        self.assertEqual([m["review"] for m in masks], [["conflicting-label"], ["conflicting-label"], []])

    def test_raw_channels_decode_xywh_suppress_same_class_and_apply_limit_after_filter(self):
        # Each row below is a box, two probabilities and two mask coefficients.
        pred = np.array([
            [8, 9, 8, 6, .6, .2, 1, 1],
            [8, 9, 8, 6, .2, .7, 0, 1],
            [8, 9, 8, 6, .9, .1, 2, -1],
            [16, 9, 8, 6, .2, .2, 1, 1],
            [16, 9, 0, 6, .8, .1, 1, 1],
        ], dtype=np.float32).T[None]
        proto = np.array([[[[1, 2], [3, 4]], [[3, 2], [1, 0]]]], dtype=np.float32)
        names = ["pine cone", "fern"]
        found = list(yolo.decode([proto, pred], names, {0, 1}, .3, 12))
        self.assertEqual([d[0] for d in found], names)
        self.assertAlmostEqual(found[0][1], .9)
        self.assertEqual(found[0][2], (4, 6, 12, 12))
        self.assertEqual(found[0][4], (2, 2))
        np.testing.assert_array_equal(found[0][3], [-1, 2, 5, 8])
        filtered = list(yolo.decode([pred, proto], names, {1}, .3, 1))
        self.assertEqual([d[0] for d in filtered], ["fern"])
        self.assertEqual(len(list(yolo.decode([pred, proto], names, {0, 1}, .3, 1))), 1)

    def test_final_xyxy_rows_are_already_suppressed(self):
        pred = np.array([[[1, 2, 9, 10, .75, 0, 1], [1, 2, 8, 10, .95, 0, 2]]], dtype=np.float32)
        proto = np.ones((1, 1, 2, 3), dtype=np.float32)
        found = list(yolo.decode([pred, proto], ["fern"], {0}, .5, 12))
        self.assertEqual([d[2] for d in found], [(1, 2, 8, 10), (1, 2, 9, 10)])

    def test_invalid_outputs_fail_instead_of_silently_returning_no_masks(self):
        pred, proto = fake_session().run.return_value
        cases = [(np.zeros((1, 7, 7)), proto), (np.zeros((1, 4, 5)), proto),
                 (pred, proto[0]), (pred, proto * np.nan), (pred.repeat(2, axis=0), proto)]
        for col, value in [(0, np.inf), (4, 1.5), (4, -.1), (5, -1), (5, .5), (5, 2)]:
            bad = pred.copy()
            bad[0, 0, col] = value
            cases.append((bad, proto))
        for i, outputs in enumerate(cases):
            with self.subTest(case=i), self.assertRaises(ValueError):
                list(yolo.decode(outputs, ["pine cone", "fern"], {0, 1}, .3, 12))

    def test_odd_letterbox_padding_is_removed_before_restoring_original_pixels(self):
        # 15 image pixels inside 32 leaves 8 padding pixels before and 9 after.
        for size, box, expected in [((64, 30), [4, 11, 16, 18], [8, 6, 31, 19]),
                                    ((30, 64), [11, 4, 18, 16], [6, 8, 19, 31])]:
            with self.subTest(size=size):
                session = fake_session()
                session.run.return_value[0][0, 0, :4] = box
                run = yolo.segmenter(session, ["pine cone", "fern"], ["fern"], .3, encode_instance, 12)
                width, height, (item,) = run(photo(*size))
                self.assertEqual((width, height), size)
                pixels = session.run.call_args.args[1]["image"]
                self.assertEqual(pixels.shape, (1, 3, 32, 32))
                self.assertEqual(pixels.dtype, np.float32)
                np.testing.assert_allclose(pixels[0, :, 0, 0], [114/255] * 3)
                np.testing.assert_allclose(pixels[0, :, 16, 16], [1, 0, .2])
                self.assertEqual(item["bboxPx"], expected)
                self.assertIsNone(item["predictedIoU"])
                x, y, r, b = expected
                truth = np.zeros((height, width), dtype=bool)
                truth[y:b+1, x:r+1] = True
                with Image.open(io.BytesIO(base64.b64decode(item["maskPng"]))) as image:
                    np.testing.assert_array_equal(np.asarray(image), truth)

    def test_background_logits_exclude_pixels_even_inside_the_box(self):
        session = fake_session()
        proto = session.run.return_value[1]
        proto[:, :, :, :3] = -1
        run = yolo.segmenter(session, ["pine cone", "fern"], [], .3, encode_instance, 12)
        self.assertEqual(run(photo(32, 32))[2][0]["bboxPx"], [12, 6, 19, 23])
        proto.fill(-1)
        self.assertEqual(run(photo(32, 32))[2], [])


def libre_session(rows=((0, 0, 20, 20, .9, .1, .8),)):
    """Each row is a box, two class scores and a mask quality, on a graph LibreYOLO would have written."""
    session = fake_session()
    session.get_outputs.return_value = [SimpleNamespace(name=n, type="tensor(float)") for n in yolo.LIBREYOLO26_OUTPUTS]
    session.get_modelmeta.return_value.custom_metadata_map = {
        "task": "segment", "names": '{"1": "Fern", "0": "Pine cone"}', "model_family": "libreyolo26", "size": "m",
    }
    table = np.array(rows, dtype=np.float32)
    session.run.return_value = [
        table[None, :, :4], table[None, :, 4:6], np.ones((1, len(table), 1), np.float32),
        np.ones((1, 1, 8, 8), np.float32), table[None, :, 6:],
    ]
    return session


@unittest.skipIf(np is None, "NumPy and Pillow are required for YOLO tensors")
class LibreYolo26(unittest.TestCase):
    def rows(self, session, accepted=(0, 1), threshold=.3, limit=12):
        return [(d[0], round(d[1], 4), d[2]) for d in yolo.decoder(session, yolo.LIBREYOLO26)(
            session.run.return_value, ["pine cone", "fern"], set(accepted), threshold, limit)]

    def test_score_combines_class_and_mask_quality_with_the_weight_of_the_model_size(self):
        session = libre_session()
        self.assertEqual(self.rows(session), [("pine cone", round(.9 ** .25 * .8 ** .75, 4), (0, 0, 20, 20))])
        session.get_modelmeta.return_value.custom_metadata_map["size"] = "s"
        self.assertEqual(self.rows(session)[0][1], round(.9 ** .35 * .8 ** .65, 4))

    def test_repeats_go_by_class_score_before_quality_reorders_what_is_left(self):
        session = libre_session([
            (0, 0, 20, 20, .9, 0, .5), (0, 0, 19, 20, .8, 0, 1), (0, 0, 20, 20, 0, .7, .9), (22, 0, 30, 20, .6, 0, .9),
            (0, 22, 9, 30, .9, 0, .1)])
        # The second box repeats the first, whatever its quality. The last one passes by class but not with its quality.
        self.assertEqual([(d[0], d[2]) for d in self.rows(session)],
                         [("fern", (0, 0, 20, 20)), ("pine cone", (22, 0, 30, 20)), ("pine cone", (0, 0, 20, 20))])
        self.assertEqual([d[0] for d in self.rows(session, limit=1)], ["fern"])
        self.assertEqual([d[0] for d in self.rows(session, accepted=(1,))], ["fern"])
        self.assertEqual(self.rows(session, accepted=()), [])

    def test_wrong_layouts_and_values_are_refused(self):
        for index, change in [(0, lambda x: x[:, :, :3]), (1, lambda x: x[:, :, :1]), (1, lambda x: x + 1),
                              (2, lambda x: x.repeat(2, axis=2)), (3, lambda x: x[0]), (3, lambda x: x * np.nan),
                              (4, lambda x: x - 1), (4, lambda x: x[:, :0])]:
            session = libre_session()
            session.run.return_value[index] = change(session.run.return_value[index])
            with self.subTest(index=index), self.assertRaises(ValueError):
                self.rows(session)

    def test_masks_come_out_in_photo_pixels(self):
        session = libre_session([(4, 11, 16, 18, 0, .9, .9)])
        run = yolo.segmenter(session, ["pine cone", "fern"], [], .3, encode_instance, 12, yolo.LIBREYOLO26)
        width, height, (item,) = run(photo(64, 30))
        self.assertEqual((width, height, item["label"], item["bboxPx"]), (64, 30, "fern", [8, 6, 31, 19]))

    def test_the_slot_takes_only_a_libreyolo26_segmentation_graph(self):
        ort = Mock()
        with patch.dict(sys.modules, {"onnxruntime": ort}):
            ort.InferenceSession.return_value = session = libre_session()
            info = yolo.manifest_for(yolo.LIBREYOLO26, b"graph")
            self.assertEqual(info["labels"], ["pine cone", "fern"])
            self.assertEqual(info["sha256"], hashlib.sha256(b"graph").hexdigest())
            with self.assertRaisesRegex(ValueError, "two FP32"):
                yolo.manifest_for("yolo26-seg", b"graph")
            meta = session.get_modelmeta.return_value.custom_metadata_map
            for key, value in [("model_family", "yolo9"), ("size", "huge"), ("task", "detect")]:
                with self.subTest(key=key), patch.dict(meta, {key: value}), self.assertRaises(ValueError):
                    yolo.manifest_for(yolo.LIBREYOLO26, b"graph")
            session.get_outputs.return_value.reverse()
            with self.assertRaisesRegex(ValueError, "five"):
                yolo.manifest_for(yolo.LIBREYOLO26, b"graph")
            ort.InferenceSession.return_value = fake_session()
            with self.assertRaisesRegex(ValueError, "LibreYOLO"):
                yolo.manifest_for(yolo.LIBREYOLO26, b"graph")


@unittest.skipIf(np is None, "NumPy and Pillow are required for YOLO staging")
class Staging(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        base = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        stack.enter_context(patch.object(yolo, "ROOT", base / "weights"))
        self.engine = "yolo11-seg"
        self.slot = yolo.ROOT / self.engine
        self.graph = base / "source.onnx"
        self.graph.write_bytes(b"offline export fixture")
        self.digest = hashlib.sha256(self.graph.read_bytes()).hexdigest()
        self.labels = base / "labels.json"
        self.session = fake_session()
        self.ort = Mock()
        self.ort.InferenceSession.return_value = self.session
        stack.enter_context(patch.dict(sys.modules, {"onnxruntime": self.ort}))
        stack.enter_context(patch("sys.stdout", new=io.StringIO()))
        stack.enter_context(patch("sys.stderr", new=io.StringIO()))

    def stage(self, *args):
        argv = ["yolo_masks.py", self.engine, str(self.graph), self.digest, *args]
        with patch.object(sys, "argv", argv):
            yolo.stage()

    def load(self):
        return yolo.load(self.engine, "cpu", [], .3, encode_instance, 12)

    def test_stage_embedded_vocabulary_load_and_refuse_overwrite(self):
        self.stage()
        info = json.loads((self.slot / "manifest.json").read_text())
        self.assertEqual(info["labels"], ["pine cone", "fern"])
        self.assertEqual(info["sha256"], self.digest)
        self.assertEqual((self.slot / "model.onnx").read_bytes(), self.graph.read_bytes())
        run = self.load()[0]
        self.assertEqual(run(photo(32, 32))[2][0]["label"], "fern")
        with self.assertRaises(SystemExit):
            self.stage()
        self.assertEqual(json.loads((self.slot / "manifest.json").read_text()), info)

    def test_all_three_slots_keep_their_provenance_and_reject_cross_slot_manifests(self):
        engines = ("yolo26-seg", "yolo11-seg", "yolov8-seg")
        for i, engine in enumerate(engines):
            with self.subTest(engine=engine):
                self.engine = engine
                self.graph.write_bytes(("offline export " + engine).encode())
                self.digest = hashlib.sha256(self.graph.read_bytes()).hexdigest()
                self.stage()
                run, _, provenance = self.load()
                self.assertEqual(provenance, {engine: self.digest,
                                             engine + "/labels": yolo.labels_hash(["pine cone", "fern"])})
                self.assertEqual(run(photo(32, 32))[2][0]["label"], "fern")
                path = yolo.ROOT / engine / "manifest.json"
                info = json.loads(path.read_text())
                info["engine"] = engines[i - 1]
                path.write_text(json.dumps(info))
                self.ort.InferenceSession.reset_mock()
                with self.assertRaisesRegex(ValueError, "Wrong model slot"):
                    self.load()
                self.ort.InferenceSession.assert_not_called()

    def test_explicit_labels_required_when_metadata_is_absent(self):
        del self.session.get_modelmeta.return_value.custom_metadata_map["names"]
        with self.assertRaises(SystemExit):
            self.stage()
        self.assertFalse(self.slot.exists())
        self.labels.write_text('["tree trunk", "Moss"]')
        self.stage("--labels", str(self.labels))
        self.assertEqual(self.load()[0](photo(32, 32))[2][0]["label"], "moss")

    def test_conflicting_metadata_and_invalid_class_filters_fail_closed(self):
        self.labels.write_text('["fern", "pine cone"]')
        with self.assertRaises(SystemExit):
            self.stage("--labels", str(self.labels))
        self.assertFalse(self.slot.exists())
        with self.assertRaisesRegex(ValueError, "Unknown class"):
            yolo.segmenter(self.session, ["fern"], ["unknown"], .3, encode_instance, 12)
        for labels in [[], [" "], ["pine cone", " Pine  Cone "], ["leaf;flower"], [1]]:
            with self.subTest(labels=labels), self.assertRaises(ValueError):
                yolo.vocabulary(labels)

    def test_tampered_graph_is_rejected_before_opening_a_session(self):
        self.stage()
        self.ort.InferenceSession.reset_mock()
        (self.slot / "model.onnx").write_bytes(b"replacement")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            self.load()
        self.ort.InferenceSession.assert_not_called()

    def test_swapped_class_order_is_rejected_even_if_a_new_digest_is_supplied(self):
        self.stage()
        manifest = self.slot / "manifest.json"
        info = json.loads(manifest.read_text())
        self.assertEqual(self.load()[2][self.engine + "/labels"], info["labelsSha256"])
        info["labels"].reverse()
        manifest.write_text(json.dumps(info))
        with self.assertRaisesRegex(ValueError, "Class vocabulary SHA-256"):
            self.load()
        info["labelsSha256"] = yolo.labels_hash(info["labels"])
        manifest.write_text(json.dumps(info))
        with self.assertRaisesRegex(ValueError, "disagrees with graph"):
            self.load()

    def test_explicit_cuda_requires_an_active_provider_without_runtime_retry(self):
        self.ort.get_available_providers.return_value = ["CPUExecutionProvider"]
        with self.assertRaisesRegex(ValueError, "unavailable"):
            yolo.session_for(b"", "cuda")
        self.ort.get_available_providers.return_value.insert(0, "CUDAExecutionProvider")
        with self.assertRaisesRegex(ValueError, "could not start"):
            yolo.session_for(b"", "cuda")
        self.session.get_providers.return_value = ["CUDAExecutionProvider", "CPUExecutionProvider"]
        yolo.session_for(b"", "cuda")
        self.session.disable_fallback.assert_called_once()

    def test_graph_symlink_is_rejected(self):
        self.stage()
        graph = self.slot / "model.onnx"
        graph.unlink()
        link_or_skip(self, graph, self.graph)
        with self.assertRaisesRegex(ValueError, "regular"):
            self.load()

    def test_missing_slot_and_invalid_id_do_not_open_a_session(self):
        with self.assertRaises(SystemExit) as missing:
            self.load()
        self.assertEqual(missing.exception.code, 78)
        self.engine = "../user-file"
        with self.assertRaises(ValueError):
            self.load()
        self.ort.InferenceSession.assert_not_called()

    def test_wrong_task_input_shape_or_precision_never_reaches_inference(self):
        meta = self.session.get_modelmeta.return_value.custom_metadata_map
        inp = self.session.get_inputs.return_value[0]
        for task, shape, dtype in [
                ("detect", [1, 3, 32, 32], "tensor(float)"),
                ("segment", [1, 3, "height", 32], "tensor(float)"),
                ("segment", [2, 3, 32, 32], "tensor(float)"),
                ("segment", [1, 3, 32, 32], "tensor(float16)")]:
            with self.subTest(task=task, shape=shape, dtype=dtype), self.assertRaises(ValueError):
                meta["task"] = task
                inp.shape, inp.type = shape, dtype
                self.stage()
        self.session.run.assert_not_called()
        self.assertFalse(self.slot.exists())


if __name__ == "__main__":
    unittest.main()
