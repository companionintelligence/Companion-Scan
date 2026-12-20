"""Fixed-category mask contracts. No network, model downloads or PyTorch required."""
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

try:
    import numpy as np
    from PIL import Image
except ModuleNotFoundError:
    np = None

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts"))
import scan_tag_models as models
from _torch_device import resolve_mask_device
from grounded_sam2_worker import (
    GroundingDinoDetector, KeyframeDetector, RequestError, detect_batch, detect_boxes, encode_instance,
    repeats_mask, segment, with_memory_retry,
)


class Tensor:
    def __init__(self, pixels):
        self.pixels = np.array(pixels)

    def cpu(self):
        return self

    def numpy(self):
        return self.pixels


class GroundedBatch(unittest.TestCase):
    def test_reuses_only_the_image_encoder_for_one_photo_even_on_failure(self):
        class Module:
            def eval(self):
                return self

            def __call__(self, *args):
                return self.forward(*args)

        with patch.object(GroundingDinoDetector, "__init__", return_value=None):
            detector = KeyframeDetector("fixture", "cpu")
        detector._torch = SimpleNamespace(nn=SimpleNamespace(Module=Module))
        encoder = Mock(training=False, side_effect=lambda raw, mask: raw)
        backbone = SimpleNamespace(conv_encoder=encoder)
        detector._model = SimpleNamespace(model=SimpleNamespace(backbone=backbone))
        labels = ["saw", "bag", "glove"]
        prompts = []

        def detect(raw, prompt, threshold, text_threshold):
            # The shared detector also takes this lock inside each call.
            with detector._lock:
                self.assertEqual(backbone.conv_encoder(raw, None), raw)
                prompts.append(prompt)
                if raw == b"fail" and prompt == ["saw"]:
                    raise MemoryError()
                return 128, 48, [], [], []

        detector.detect = detect
        for raw in (b"first", b"second"):
            detect_boxes(raw, labels, .3, detector, labels[:2])
            self.assertIs(backbone.conv_encoder, encoder)
        self.assertEqual(prompts, [labels, ["saw"], ["bag"]] * 2)
        self.assertEqual(encoder.call_count, 2)
        with self.assertRaises(MemoryError):
            detect_boxes(b"fail", labels, .3, detector, labels[:2])
        self.assertIs(backbone.conv_encoder, encoder)
        detect_boxes(b"retry", labels, .3, detector)
        self.assertEqual(encoder.call_count, 4)
        encoder.training = True
        detect_boxes(b"uncached", labels, .3, detector, labels[:2])
        self.assertEqual(encoder.call_count, 7)

    def test_focus_recovers_other_trunks_without_evicting_or_repeating_wide_hits(self):
        detector = Mock()
        detector.detect.side_effect = [
            (100, 80, [.8, .6], [[3, 0, 12, 70], [16, 0, 23, 10]], ["tree trunk", "fern"]),
            (100, 80, [.99, .7], [[3, 0, 12, 70], [50, 0, 60, 70]], ["tree trunk", "tree trunk"]),
            (100, 80, [.9], [[50, 50, 76, 77]], ["rock"]),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "kf-00001.jpg"
            path.write_bytes(b"fixture")
            broad = ["tree trunk", "rock", "fern"]
            ((_, (_, _, items), _),) = detect_batch([path], detector, broad, .3, ["tree trunk", "rock"])
        self.assertEqual([c.args[1] for c in detector.detect.call_args_list], [broad, ["tree trunk"], ["rock"]])
        # The first trunk duplicates the wide hit. Round one therefore adds
        # only the rock and the second round adds the other trunk.
        self.assertEqual([d.get("focusLabel") for d in items], [None, None, "rock", "tree trunk"])
        self.assertEqual(items[0]["confidence"], .8)
        self.assertEqual(items[3]["bbox"], [50, 0.0, 10, 70])

    def test_full_wide_pass_skips_extra_detector_calls(self):
        detector = Mock()
        boxes = [[x, 0, x+5, 12] for x in range(0, 120, 10)]
        detector.detect.return_value = 128, 48, [.6]*12, boxes, ["trunk"]*12
        self.assertEqual(len(detect_boxes(b"photo", ["trunk", "fern"], .3, detector, ["fern"])[2]), 12)
        self.assertEqual(detector.detect.call_count, 1)

    @unittest.skipIf(np is None, "requires Numpy")
    def test_focus_drops_duplicate_pixels_and_competing_copies_but_keeps_nested_parts(self):
        prior = np.packbits(np.array([1]*38 + [0]*7))
        kept = [({"areaPx": 38, "label": "tree"}, prior)]
        self.assertTrue(repeats_mask({"areaPx": 38, "label": "shrub"}, prior, kept))
        small = np.packbits(np.array([1]*26 + [0]*19))
        self.assertTrue(repeats_mask({"areaPx": 26, "label": "tree"}, small, kept))
        self.assertFalse(repeats_mask({"areaPx": 26, "label": "branch"}, small, kept))

    def setUp(self):
        self.cuda = SimpleNamespace(is_available=lambda: True, OutOfMemoryError=MemoryError,
                                    empty_cache=Mock())
        self.torch = SimpleNamespace(cuda=self.cuda)
        self.auto = resolve_mask_device(self.torch, "auto")

    def test_staged_detection_holds_only_boxes_and_checks_the_photo_before_sam(self):
        detector = Mock()
        detector.detect.return_value = 20, 10, [.9, .8], [[1, 1, 6, 5]] * 2, ["lamp", "lamp"]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "kf-00001.jpg"
            path.write_bytes(b"frame")
            boxes, = detect_batch([path], detector, ["lamp"], .3)
            detector.detect.assert_called_once_with(b"frame", ["lamp"], .3, .25)
            run = Mock(return_value=(20, 10, []))
            frame = segment(path, run, None, prepared=boxes)
            run.assert_called_once_with(b"frame", (20, 10, [
                {"bbox": [1, 1, 5, 4], "label": "lamp", "confidence": .9}]))
            self.assertEqual(frame["sha256"], boxes[0])
            path.write_bytes(b"replacement")
            with self.assertRaisesRegex(ValueError, "changed"):
                segment(path, run, None, prepared=boxes)
            self.assertEqual(run.call_count, 1)

    def test_only_auto_retries_one_batch_after_allocator_failure(self):
        for wrapped in (False, True):
            stages = []

            def infer(device):
                stages.append(device.device)
                if device.device == "cpu":
                    return 0
                try:
                    raise MemoryError()
                except MemoryError:
                    if wrapped:
                        raise RequestError(503, "detector failure") from None
                    raise

            with patch.object(sys, "stderr", io.StringIO()):
                self.assertEqual(with_memory_retry(self.torch, self.auto, "grounded-sam2", infer), 0)
            self.assertEqual(stages, ["cuda", "cpu"])
        self.assertEqual(self.cuda.empty_cache.call_count, 2)
        fail = Mock(side_effect=MemoryError())
        with self.assertRaises(MemoryError), patch.object(sys, "stderr", io.StringIO()):
            with_memory_retry(self.torch, self.auto, "room-crosscheck", fail)
        self.assertEqual(fail.call_count, 2)

    def test_device_pins_unrelated_errors_and_fixed_models_never_retry(self):
        for pin, engine, error in (("cuda", "grounded-sam2", MemoryError()),
                                   ("auto", "grounded-sam2", RequestError(503, "loading")),
                                   ("auto", "grounded-sam2", RequestError(400, "invalid")),
                                   ("auto", "rf-detr-seg-small", MemoryError())):
            run = Mock(side_effect=error)
            chosen = resolve_mask_device(self.torch, pin)
            with self.assertRaises(type(error)):
                with_memory_retry(self.torch, chosen, engine, run)
            run.assert_called_once_with(chosen)
        self.cuda.empty_cache.assert_not_called()


class MaskModels(unittest.TestCase):
    def test_onnx_slots_match_the_editor_catalog(self):
        import yolo_masks
        output = subprocess.check_output([
            "node", "--input-type=module", "-e",
            "import { MASK_ENGINES } from './src/shared/mask-engines.ts';"
            "console.log(JSON.stringify(MASK_ENGINES.filter(e => e.kind === 'onnx').map(e => e.id)))"
        ], cwd=ROOT)
        self.assertCountEqual(json.loads(output), yolo_masks.ENGINES)

    def test_operator_client_and_worker_agree_on_fixed_engines(self):
        output = subprocess.check_output([
            "node", "--input-type=module", "-e",
            "import { MASK_ENGINES } from './src/shared/mask-engines.ts';"
            "console.log(JSON.stringify(MASK_ENGINES.filter(e => e.kind === 'coco').map(e => e.id)))"
        ], cwd=ROOT)
        self.assertCountEqual(json.loads(output), models.MASK_ENGINES)
        self.assertEqual(len(set(models.MASK_ENGINES.values())), len(models.MASK_ENGINES))
        for repo in models.MASK_ENGINES.values():
            self.assertRegex(models.REVISIONS[repo], r"^[0-9a-f]{40}$")
            self.assertCountEqual(models.FILES[repo], ["config.json", "preprocessor_config.json", "model.safetensors"])
            for sha256 in models.FILES[repo].values():
                self.assertRegex(sha256, r"^[0-9a-f]{64}$")

    def test_offline_rejects_missing_or_wrong_weights_and_bad_download_is_never_published(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(models, "ROOT", Path(tmp)), \
                patch("urllib.request.urlopen", return_value=io.BytesIO(b"invalid")) as download, \
                patch.object(sys, "stderr", io.StringIO()):
            for repo in models.MASK_ENGINES.values():
                with self.assertRaises(SystemExit) as caught:
                    models.directory(repo)
                self.assertEqual(caught.exception.code, 78)
            folder = Path(tmp) / models.RF_LARGE.split("/")[1]
            folder.mkdir()
            weights = folder / "model.safetensors"
            weights.write_bytes(b"corrupt")
            with self.assertRaises(SystemExit):
                models.directory(models.RF_LARGE)
            download.assert_not_called()
            with self.assertRaisesRegex(ValueError, "digest mismatch"):
                models.directory(models.RF_LARGE, install=True)
            self.assertIn(models.REVISIONS[models.RF_LARGE], download.call_args.args[0])
            self.assertEqual(list(folder.iterdir()), [weights])
            self.assertEqual(weights.read_bytes(), b"corrupt")

    @unittest.skipIf(np is None, "NumPy and Pillow are needed for image tests")
    def test_rf_binary_masks_keep_overlaps_and_sparse_ids_while_filtering_and_resizing(self):
        categories = {0: "N/A", 62: "chair", 63: "couch"}
        self.assertEqual(models.category_ids(categories, [], False), {62, 63})
        selected = models.category_ids(categories, ["chair"], False)
        with self.assertRaisesRegex(ValueError, "Unknown COCO"):
            models.category_ids(categories, ["chair", "wall"], False)
        result = {
            "segments_info": [{"id": 1, "label_id": 63, "score": 0.91},
                              {"id": 2, "label_id": 62, "score": 0.89},
                              {"id": 3, "label_id": 62, "score": 0.88}],
            "segmentation": [Tensor([[True, True, True]]), Tensor([[True, True, False]]),
                             Tensor([[False, True, True]])],
        }
        masks = models.encode_segments(result, categories, selected, False, (6, 3), encode_instance, 12)
        self.assertEqual([m["bboxPx"] for m in masks], [[0, 0, 3, 2], [2, 0, 5, 2]])
        self.assertTrue(all(m["label"] == "chair" and m["areaPx"] == 12 and not m["review"] for m in masks))

    @unittest.skipIf(np is None, "NumPy and Pillow are needed for image tests")
    def test_panoptic_segment_ids_surface_families_and_object_priority(self):
        categories = {56: "chair", 87: "floor-wood", 122: "floor-other-merged", 131: "wall-other-merged"}
        self.assertEqual(models.category_ids(categories, ["floor"], True), {87, 122})
        self.assertEqual(models.category_ids(categories, ["wall"], True), {131})
        selected = models.category_ids(categories, [], True)
        result = {
            "segments_info": [{"id": 0, "label_id": 87, "score": 0.98},
                              {"id": 9, "label_id": 56, "score": 0.68}],
            "segmentation": Tensor([[0] * 9 + [9]]),
        }
        masks = models.encode_segments(result, categories, selected, True, (10, 1), encode_instance, 2)
        self.assertEqual([m["label"] for m in masks], ["chair", "floor-wood"])
        self.assertEqual(masks[0]["bboxPx"], [9, 0, 9, 0])
        self.assertEqual(masks[1]["review"], ["near-full-frame", "surface"])
        self.assertEqual(models.encode_segments(result, categories, selected, True, (10, 1), encode_instance, 1),
                         masks[:1])


def load_tests(loader, tests, pattern):
    # The lightweight model contract runs without numerical packages. Include
    # real pixel and geometry checks in npm run verify on CPU-capable builds.
    if pattern == "test_scan_tag_models.py":
        try:
            import scipy
            import numpy
            import PIL
        except ModuleNotFoundError:
            def unavailable():
                raise unittest.SkipTest("Install scripts/requirements-vps-cpu.txt for indoor mask tests")
            tests.addTest(unittest.FunctionTestCase(unavailable))
        else:
            for name in ("test_fuse_masks", "test_indoor_sampling", "test_mask_geometry",
                         "test_room_art", "test_room_furniture", "test_room_storage",
                         "test_bioclip_field", "test_yolo_masks", "test_inat_species"):
                tests.addTests(loader.loadTestsFromName(name))
    return tests


if __name__ == "__main__":
    unittest.main()
