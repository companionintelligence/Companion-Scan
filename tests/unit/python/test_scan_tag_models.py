"""Fixed-category mask contracts. No network, model downloads or PyTorch required."""
import base64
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
    alternate_region_mask, region_mask, repeats_mask, review_broad_overlaps,
    load_sam2_image, segment, segment_boxes, shelf_region, with_memory_retry,
)


class Sam2ImageLoader(unittest.TestCase):
    def setUp(self):
        self.api = Mock()
        self.parts = dict(vision_config={"backbone_channel_list": [768, 384, 192, 96]},
                          prompt_encoder_config={"image_size": 1024}, mask_decoder_config={"iou_head_depth": 3})
        self.config = dict(model_type="sam2_video", architectures=["Sam2VideoModel"], num_maskmem=7,
                           initializer_range=.02, torch_dtype="float32", **self.parts)
        self.api.Sam2Config.get_config_dict.return_value = (self.config, {})
        self.weights = dict(missing_keys=[], mismatched_keys=[], error_msgs=[])
        self.model = Mock()
        self.api.Sam2Model.from_pretrained.return_value = (self.model, self.weights)
        self.model.to.return_value = self.model
        modules = patch.dict(sys.modules, transformers=self.api)
        modules.start()
        self.addCleanup(modules.stop)

    def test_video_checkpoint_loads_only_its_image_components_offline(self):
        processor, model = load_sam2_image("snapshot", "cpu")
        self.api.Sam2Config.get_config_dict.assert_called_once_with("snapshot", local_files_only=True)
        self.api.Sam2Config.from_dict.assert_called_once_with(
            dict(architectures=["Sam2Model"], initializer_range=.02, torch_dtype="float32", **self.parts))
        self.api.Sam2Processor.from_pretrained.assert_called_once_with("snapshot", local_files_only=True)
        self.api.Sam2Model.from_pretrained.assert_called_once_with(
            "snapshot", config=self.api.Sam2Config.from_dict.return_value, local_files_only=True,
            use_safetensors=True, output_loading_info=True)
        self.assertIs(processor, self.api.Sam2Processor.from_pretrained.return_value)
        self.model.to.assert_called_once_with("cpu")
        self.model.eval.assert_called_once_with()
        self.assertIs(model, self.model)

    def test_native_image_config_is_preserved(self):
        config = dict(model_type="sam2", architectures=["Sam2Model"], **self.parts)
        self.api.Sam2Config.get_config_dict.return_value = (config, {})
        load_sam2_image("snapshot", "cpu")
        self.api.Sam2Config.from_dict.assert_called_once_with(config)

    def test_refuses_unrelated_or_incomplete_configs_before_loading_weights(self):
        for invalid in [dict(model_type="sam"), dict(architectures=["OtherModel"]),
                        *({key: None} for key in self.parts)]:
            self.api.Sam2Config.get_config_dict.return_value = (dict(self.config, **invalid), {})
            with self.subTest(invalid=invalid), self.assertRaises(RuntimeError):
                load_sam2_image("snapshot", "cpu")
        self.api.Sam2Model.from_pretrained.assert_not_called()

    def test_incomplete_weights_remain_fatal(self):
        for key in self.weights:
            self.weights[key] = ["bad"]
            with self.subTest(key=key), self.assertRaisesRegex(RuntimeError, "Incomplete SAM 2 image weights"):
                load_sam2_image("snapshot", "cpu")
            self.weights[key] = []
        self.model.to.assert_not_called()


class Tensor:
    def __init__(self, pixels):
        self.pixels = np.array(pixels)

    def cpu(self):
        return self

    def numpy(self):
        return self.pixels


class GroundedBatch(unittest.TestCase):
    @staticmethod
    def candidate(label, box, score=.55):
        return dict(label=label, bbox=box, confidence=score)

    def test_shore_uses_existing_focus_pass_and_keeps_duplicate_for_review(self):
        from grounded_sam2_worker import _prompt_boxes
        labels = ['ramp', 'water', 'path', 'tree', 'bush']
        with patch.object(GroundingDinoDetector, "__init__", return_value=None):
            detector = KeyframeDetector("fixture")
            detector.detect = Mock(side_effect=[
                (100, 100, [.7, .42, .41, .32],
                 [[40, 30, 100, 50], [5, 45, 55, 100], [14, 18, 39, 33], [9, 17, 40, 36]],
                 ['water', 'path', 'tree', 'tree']),
                (100, 100, [.52, .49, .37], [[5, 44, 55, 100], [14, 18, 39, 33], [65, 50, 100, 100]],
                 ['paved ramp', 'low bush', 'sloped path'])])
            found = _prompt_boxes(b'f', labels, .3, detector, ['ramp'])[2]
            self.assertEqual(detector.detect.call_count, 2)
            self.assertEqual(detector.detect.call_args.args[1], ['paved ramp', 'sloped path', 'low bush'])
        self.assertEqual(found[1], dict(self.candidate('ramp', [5, 45, 50, 55], .52), focusLabel='ramp'))
        self.assertEqual(found[2], self.candidate('bush', [14, 18, 25, 15], .49))
        self.assertTrue(found[3]['needsAnotherView'])
        self.assertEqual(len(found), 4)

    def test_only_ambiguous_waterfront_paths_with_agreeing_boxes_change(self):
        from grounded_sam2_worker import _shore_candidates, _contrast_shore
        d = self.candidate
        path = d('path', [0, 50, 40, 50], .45)
        water = d('water', [30, 30, 70, 25])
        tree = d('tree', [15, 5, 25, 18], .46)
        labels = ['water', 'path', 'tree', 'ramp']
        for broad in ([tree, path], [water, dict(path, confidence=.75)], [water, dict(path, needsAnotherView=True)],
                      [water, d('path', [30, 10, 40, 40], .4)], [d('water', [70, 30, 25, 25]), path]):
            self.assertFalse(_shore_candidates(broad, labels, 100, 100))
        broad = [water, path, tree]
        targets = _shore_candidates(broad, labels, 100, 100)
        self.assertEqual(list(targets), [1])  # No bush requested.
        paved = d('paved ramp', path['bbox'])
        for contrast in ([], [dict(paved, confidence=.34)], [paved, d('sloped path', path['bbox'], .76)],
                         [d('paved ramp', [55, 50, 40, 50])]):
            self.assertEqual(_contrast_shore(broad, targets, contrast, ['ramp']), broad)
        existing = broad + [d('ramp', path['bbox'])]
        self.assertEqual(_contrast_shore(existing, targets, [paved], ['ramp']), existing)
        targets = _shore_candidates(broad, [*labels, 'bush'], 100, 100)
        contrast = [paved, d('low bush', tree['bbox'])]
        found = _contrast_shore(broad, targets, contrast, ['ramp', 'bush'])
        self.assertEqual([item.get('focusLabel') for item in found], [None, 'ramp', 'bush'])

    def test_cafe_distinguishes_the_stand_from_a_light_and_holds_the_tray(self):
        from grounded_sam2_worker import _check_coat_rack
        d = self.candidate
        rack = [24, 10, 12, 70]
        lamp = d('lamp', [40, 10, 12, 16], .76)
        tray = d('coat rack', [78, 65, 17, 8], .58)
        broad = [d('lamp', rack, .34), lamp, tray]
        detector = Mock()
        detector.compact_boxes.return_value = [
            d('wall light', lamp['bbox'], .61), d('freestanding coat rack', rack, .52)]
        found = _check_coat_rack(b'frame', detector, broad, .3, ['coat rack'], 100)
        self.assertEqual([it for it in found if it['label']=='lamp'], [lamp])
        self.assertEqual([it for it in found if it.get('needsAnotherView')], [dict(tray, needsAnotherView=True)])
        self.assertEqual(found[-1], dict(d('coat rack', rack, .52), focusLabel='coat rack'))
        # A light without a second, separate detection must remain a light.
        detector.compact_boxes.return_value = [d('freestanding coat rack', rack, .52)]
        held = dict(tray, needsAnotherView=True)
        for cutoff in (.3, .7):
            self.assertEqual(_check_coat_rack(b'frame', detector, broad, cutoff, [], 100), [*broad[:2], held])
        self.assertEqual(_check_coat_rack(b'frame', detector, [tray], .3, [], 100), [held])
        self.assertNotIn('needsAnotherView', tray)

    def test_coat_query_keeps_the_requested_inventory_label(self):
        with patch.object(GroundingDinoDetector, "__init__", return_value=None):
            detector = KeyframeDetector("fixture")
            detector.detect = Mock(return_value=(100, 100, [.75], [[10, 10, 34, 80]], ['freestanding coat rack']))
            self.assertEqual(detect_boxes(b'f', ['coat rack'], .3, detector)[2][0]['label'], 'coat rack')
            self.assertEqual(detector.detect.call_args.args[1], ['freestanding coat rack'])

    @unittest.skipIf(np is None, 'numpy required')
    def test_stool_only_holds_a_contained_fragment(self):
        from grounded_sam2_worker import _review_stool_fragments
        def stool(x, length):
            mask = np.zeros(100, dtype=bool)
            mask[x:x+length] = True
            return dict(label='stool', predictedIoU=.76, areaPx=length, review=[]), np.packbits(mask)
        full, part, neighbor = stool(10, 50), stool(33, 30), stool(55, 30)
        _review_stool_fragments([part, full, neighbor])
        self.assertEqual(part[0]['review'], ['needs-another-view'])
        self.assertEqual(full[0]['review'], [])
        self.assertEqual(neighbor[0]['review'], [])

    def test_coat_hooks_dont_count_as_a_second_stand_or_require_a_retry(self):
        from grounded_sam2_worker import _check_coat_rack
        detector = Mock()
        post = self.candidate('coat rack', [20, 10, 16, 80])
        hooks = self.candidate('coat rack', [20, 10, 17, 13])
        self.assertEqual(_check_coat_rack(b'f', detector, [hooks, post], .3, [], 100), [post])
        self.assertEqual(_check_coat_rack(b'f', detector, [], .3, [], 100), [])
        detector.compact_boxes.assert_not_called()

    def test_context_table_needs_a_supporting_layout_and_cannot_steal_an_unrelated_slot(self):
        from grounded_sam2_worker import _add_context
        d = self.candidate
        box = [5, 55, 82, 34]
        counter = d('kitchen counter', box, .53)
        chairs = [d('chair', [x, 43, 18, 50]) for x in (10, 50)]
        labels = ['chair', 'kitchen counter', 'dining table']
        detector = Mock()
        def run(items):
            return _add_context(b'f', detector, labels, .3, items, ['chair'], 100, 100)
        detector.compact_boxes.return_value = [d('table', box, .81)]
        self.assertEqual(run([counter, *chairs]), [*chairs, d('dining table', box, .81)])
        far = [d('chair', [x, 1, 14, 12]) for x in (10, 50)]
        self.assertEqual(run(far), far)
        for rows in ([counter, chairs[0]], [d('cupboard', box), *chairs], [dict(counter, confidence=.83), *chairs]):
            self.assertEqual(run(rows), rows)
        detector.compact_boxes.return_value = [d('table', box, .25)]
        self.assertEqual(run([counter, *chairs]), [counter, *chairs])

    def test_unrelated_lamp_does_not_block_the_table_check(self):
        with patch.object(GroundingDinoDetector, "__init__", return_value=None):
            frame = KeyframeDetector("fixture", "cpu")
            frame._model = None
            frame.detect = Mock(return_value=(100, 100, [.7, .65, .62],
                [[10, 43, 28, 93], [50, 43, 68, 93], [1, 2, 22, 30]], ['chair', 'chair', 'lamp']))
            frame.compact_boxes = Mock(return_value=[self.candidate('table', [5, 55, 82, 34], .81)])
            labels = ['chair', 'dining table', 'lamp', 'coat rack']
            result = detect_boxes(b'f', labels, .3, frame, ['chair'])[2]
            self.assertIn('dining table', [d['label'] for d in result])
            frame.compact_boxes.assert_called_once()

    def test_clean_single_subject_avoids_repeated_full_inference_but_keeps_weak_hints(self):
        with patch.object(GroundingDinoDetector, "__init__", return_value=None):
            detector = KeyframeDetector("fixture", "cpu")
        detector._model = None
        for extra, count in (([], 1), ([.26], 2)):
            detector.detect = Mock(return_value=(100, 80, [.8, *extra], [[1, 1, 30, 60], [45, 1, 74, 55]], ['sink', 'sink']))
            self.assertEqual(detect_boxes(b'frame', ['sink', 'door'], .3, detector, ['sink'])[2][0]['label'], 'sink')
            self.assertEqual(detector.detect.call_count, count)

    @unittest.skipIf(np is None, "requires NumPy")
    def test_open_storage_requires_separated_rails_texture_and_an_independent_query(self):
        from grounded_sam2_worker import _stacked_storage
        frame = np.zeros((200, 140), dtype=np.uint8)
        frame[25:185:50, :] = 240
        storage = self.candidate('cabinet', [28, 10, 73, 180], .37)
        self.assertIsNone(_stacked_storage(Image.fromarray(frame), [storage]))
        frame[33:60, ::4] = frame[85:118, ::4] = 128
        image = Image.fromarray(frame)
        self.assertIsNotNone(_stacked_storage(image, [storage]))
        for change in (dict(label='window'), dict(confidence=.82), dict(bbox=[0, 0, 120, 70])):
            self.assertIsNone(_stacked_storage(image, [dict(storage, **change)]))
        raw = io.BytesIO()
        image.save(raw, format='PNG')
        with patch.object(GroundingDinoDetector, '__init__', return_value=None):
            detector = KeyframeDetector('fixture', 'cpu')
        detector._processor = SimpleNamespace(image_processor=SimpleNamespace(size={}))
        detector._run = Mock(return_value=([.75], [[0, 0, 39, 180]], ['shelving unit']))
        self.assertEqual(detector.shelf_boxes(raw.getvalue(), .30, [storage]), [])
        detector._run.return_value = ([.57], [[26, 10, 99, 190]], ['shelving unit'])
        shelf, = detector.shelf_boxes(raw.getvalue(), .30, [storage])
        self.assertEqual(shelf['storageMatch'], storage)
        self.assertEqual(shelf['bbox'], storage['bbox'])

    def test_host_preparation_is_scoped_to_verified_phrase_workers(self):
        from _torch_device import VENDOR_NVIDIA, VENDOR_ROCM

        def setup(detector, name, device, whole_phrases):
            detector._device = device
            detector._vendor = name
            detector._whole_phrases = whole_phrases
            detector._model = SimpleNamespace(model=SimpleNamespace(text_backbone=Mock(), encoder=Mock()))

        with patch.object(GroundingDinoDetector, "__init__", setup):
            for name, device, whole in [
                ("fixture", "cpu", True), ("fixture", "cuda", True), ("fixture", "mps", False),
                (VENDOR_NVIDIA, "cuda", False), (VENDOR_ROCM, "cuda", True)
            ]:
                detector = KeyframeDetector(name, device, whole_phrases=whole)
                detector._model.model.text_backbone.register_forward_pre_hook.assert_not_called()
                detector._model.model.encoder.register_forward_pre_hook.assert_not_called()
            gpu = KeyframeDetector(VENDOR_NVIDIA, "cuda:1", whole_phrases=True)
            tokens, positions, mask = Mock(), Mock(), Mock()
            core = gpu._model.model
            core.text_backbone.register_forward_pre_hook.call_args.args[0](None, (tokens,))
            core.encoder.register_forward_pre_hook.call_args.args[0](None, (), {
                "text_position_ids": positions, "text_self_attention_masks": mask})
            for value in (tokens, positions, mask):
                value.to.assert_called_once_with("cuda:1")
            detector = KeyframeDetector("fixture", "mps", whole_phrases=True)
        core = detector._model.model
        tokens = Mock()
        hook = core.text_backbone.register_forward_pre_hook.call_args.args[0]
        self.assertEqual(hook(None, (tokens,)), (tokens.to.return_value,))
        tokens.to.assert_called_once_with("mps")
        hook = core.encoder.register_forward_pre_hook.call_args.args[0]
        mask, positions, pixels = Mock(), Mock(), Mock()
        args, kwargs = hook(None, (), {"text_self_attention_masks": mask, "text_position_ids": positions,
                                      "vision_features": pixels})
        self.assertEqual(args, ())
        self.assertIs(kwargs["text_self_attention_masks"], mask.to.return_value)
        self.assertIs(kwargs["text_position_ids"], positions.to.return_value)
        pixels.to.assert_not_called()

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

    @unittest.skipIf(np is None, "NumPy and Pillow are needed for image tests")
    def test_competing_edges_ignore_small_foreground_objects_in_full_frame_coordinates(self):
        from PIL import Image, ImageDraw

        # Two identical grids. The detector tells us which is a smaller
        # foreground object. Either side may be obscured, even after resizing.
        image = Image.new("L", (288, 180), 38)
        draw = ImageDraw.Draw(image)
        for left in (40, 180):
            for y in range(46, 129, 11):
                draw.rectangle((left, y, left+73, y+2), fill=220)
            for x in range(left, left+75, 24):
                draw.rectangle((x, 42, x+1, 134), fill=220)
        for scale in (1, 2):
            frame = image.resize((288*scale, 180*scale), Image.Resampling.NEAREST)
            original = frame.tobytes()
            baseline = shelf_region(frame)
            self.assertIsNotNone(baseline)
            for x in (51, 187):
                with self.subTest(scale=scale, x=x):
                    box = dict(label="drill", bbox=[x*scale, 60*scale, 42*scale, 42*scale])
                    region = shelf_region(frame, [box])
                    self.assertIsNotNone(region)
                    self.assertEqual(region[0] > frame.width/2, x == 51)
                    for label in ("shelf", "shelving unit"):
                        self.assertEqual(shelf_region(frame, [dict(box, label=label)]), baseline)
            wide = dict(label="workbench", bbox=[0, 0, frame.width, frame.height])
            self.assertEqual(shelf_region(frame, [wide]), baseline)
            self.assertEqual(frame.tobytes(), original)

    @unittest.skipIf(np is None, "NumPy and Pillow are needed for image tests")
    def test_shelf_search_does_not_stop_at_stronger_unbraced_stripes(self):
        from PIL import ImageDraw, ImageOps
        # A corrugated wall competes with a wider-spaced rack. The rack
        # should win on either side of the camera, even at low contrast.
        for foreground, background in [(220, 38), (248, 204), (36, 14), (255, 238)]:
            image = Image.new("L", (320, 220), background)
            draw = ImageDraw.Draw(image)
            for left, period in [(20, 7), (185, 10)]:
                for y in range(45, 170, period):
                    draw.rectangle((left, y, left+110, y+2), fill=foreground)
            for x in range(185, 295, 26):
                draw.rectangle((x, 42, x+1, 170), fill=foreground)
            for frame, center in [(image, 240), (ImageOps.mirror(image), 79)]:
                with self.subTest(contrast=foreground-background, center=center):
                    region = shelf_region(frame)
                    self.assertIsNotNone(region)
                    x1, y1, x2, y2 = region
                    self.assertTrue(x1 < center < x2 and y1 < 106 < y2)
        self.assertIsNone(shelf_region(Image.new("L", image.size, 255)))

    @unittest.skipIf(np is None, "NumPy and Pillow are needed for image tests")
    def test_broken_texture_edges_do_not_support_a_shelf(self):
        from PIL import ImageDraw
        image = Image.new("L", (240, 180), 38)
        draw = ImageDraw.Draw(image)
        for y in range(10, 170, 8):
            for x in range(20, 220, 10):
                draw.rectangle((x, y, x+7, y+2), fill=220)
        self.assertIsNone(shelf_region(image))

    @unittest.skipIf(np is None, "NumPy and Pillow are needed for image tests")
    def test_shelf_requires_geometry_then_a_real_detector_hit(self):
        from PIL import Image, ImageDraw

        image = Image.new("L", (240, 170), 38)
        draw = ImageDraw.Draw(image)
        for y in range(45, 131, 8):
            draw.rectangle((80, y, 180, y+2), fill=220)
        self.assertIsNone(shelf_region(image))  # stripes without posts
        for x in range(80, 180, 24):
            draw.rectangle((x, 40, x+1, 135), fill=220)
        region = shelf_region(image)
        self.assertIsNotNone(region)
        left, top, right, bottom = region
        self.assertTrue(0 <= left < right <= image.width and 0 <= top < bottom <= image.height)
        raw = io.BytesIO()
        image.save(raw, "PNG")
        with patch.object(GroundingDinoDetector, "__init__", return_value=None):
            detector = KeyframeDetector("fixture", "cpu")
        processor = SimpleNamespace(size={"shortest_edge": 800})
        detector._processor = SimpleNamespace(image_processor=processor)
        detector._run = Mock(return_value=([], [], []))
        self.assertEqual(detector.shelf_boxes(raw.getvalue(), .3), [])
        detector._run.return_value = ([.8], [[0, 0, right-left, bottom-top]], ["shelving unit"])
        result = detector.shelf_boxes(raw.getvalue(), .3)
        self.assertEqual(result[0]["bbox"], [left, top, right-left, bottom-top])
        self.assertEqual(result[0]["region"], region)
        self.assertEqual(result[0]["focusLabel"], "shelving unit")
        detector._run.side_effect = MemoryError()
        with self.assertRaises(MemoryError):
            detector.shelf_boxes(raw.getvalue(), .3)
        self.assertEqual(processor.size, {"shortest_edge": 800})

    @unittest.skipIf(np is None, "requires NumPy")
    def test_shelf_keeps_holes_for_confident_small_objects_only(self):
        from grounded_sam2_worker import visible_shelf
        # Include a partial packed byte. Only the exact visible pixels
        # of the foreground object should be removed, never its whole box.
        mask = np.ones((9, 11), dtype=bool)
        tool = np.zeros_like(mask)
        tool[-3:, -3:] = True
        tool[-2, -2] = False
        instance = dict(label="drill", areaPx=int(tool.sum()), review=[], predictedIoU=.8)
        packed = np.packbits(tool)
        visible = visible_shelf(mask, [(instance, packed)])
        np.testing.assert_array_equal(visible, ~tool)
        self.assertTrue(mask.all())
        for attrs in [dict(label="shelf"), dict(label="shelving unit"), dict(predictedIoU=.3),
                      dict(review=["near-full-frame"]), dict(predictedIoU=None)]:
            np.testing.assert_array_equal(visible_shelf(mask, [(dict(instance, **attrs), packed)]), mask)
        large = np.ones_like(mask)
        large[:5] = False
        previous = dict(instance, areaPx=int(large.sum()))
        np.testing.assert_array_equal(visible_shelf(mask, [(previous, np.packbits(large))]), mask)

    @unittest.skipIf(np is None, "requires NumPy")
    def test_crop_saturation_and_spill_are_not_object_evidence(self):
        mask = np.ones((12, 12), dtype=bool)
        self.assertIsNone(region_mask(mask, (2, 2, 6, 6)))
        mask[2:4] = False
        self.assertIsNone(region_mask(mask, (2, 2, 6, 6)))
        mask[:] = False
        mask[4:6, 1:6] = True
        selected = region_mask(mask, (2, 2, 6, 6))
        self.assertEqual(selected.sum(), 8)
        self.assertEqual(mask.sum(), 10)
        self.assertFalse(selected[4, 1])

    @unittest.skipIf(np is None, "NumPy and Pillow are needed for image tests")
    def test_empty_outside_or_weak_shelf_mask_retries_with_same_embedding(self):
        from contextlib import nullcontext
        from PIL import Image

        raw = io.BytesIO()
        Image.new("RGB", (8, 8)).save(raw, "PNG")
        item = dict(label="shelving unit", focusLabel="shelving unit", confidence=.8,
                    bbox=[2, 2, 4, 4], region=(2, 2, 6, 6))
        torch = SimpleNamespace(inference_mode=nullcontext)
        for case in ("empty", "outside", "weak"):
            with self.subTest(case=case), patch.dict(sys.modules, {"torch": torch}):
                first = np.zeros((8, 8), dtype=bool)
                first[:2] = case == "outside"
                first[2:4, 2:4] = case == "weak"
                self.assertEqual(region_mask(first, item["region"]) is None, case != "weak")
                masks = SimpleNamespace(cpu=lambda: first[None, None, None])
                score = .1 if case == "weak" else .85
                initial = SimpleNamespace(pred_masks=masks, iou_scores=np.array([[[score]]]), image_embeddings=object())
                inputs = Mock(input_boxes=np.array([[[2, 2, 6, 6]]]))
                inputs.to.return_value = {}
                processor = Mock(return_value=inputs)
                processor.post_process_masks.return_value = [np.array([[Tensor(first)]], dtype=object)]
                model = Mock(side_effect=[initial, object()])
                retry = np.zeros_like(first)
                retry[3:5, 3:5] = True
                with patch("grounded_sam2_worker.alternate_region_mask", return_value=(retry, .7)):
                    _, _, instances = segment_boxes(raw.getvalue(), (8, 8, [item]), processor, model, "cpu")
                self.assertEqual(model.call_count, 2)
                self.assertIs(model.call_args.kwargs["image_embeddings"], initial.image_embeddings)
                self.assertTrue(model.call_args.kwargs["multimask_output"])
                self.assertEqual([(m["areaPx"], m["predictedIoU"]) for m in instances], [(4, .7)])

    @unittest.skipIf(np is None, "requires NumPy")
    def test_mask_alternatives_require_confidence_bounded_support_and_novel_pixels(self):
        class Masks:
            def __init__(self, data):
                self.data = data

            def __getitem__(self, index):
                return Tensor(self.data[index])

        proposals = np.ones((1, 1, 3, 8, 8), dtype=bool)
        proposals[0, 0, 1:, 3:, :] = False
        prediction = SimpleNamespace(pred_masks=Masks(proposals), iou_scores=np.array([[[.95, .71, .42]]]))
        processor = SimpleNamespace(post_process_masks=lambda data, _: [Masks(data.numpy()[0])])
        mask, score = alternate_region_mask(prediction, processor, None, (0, 0, 8, 8))
        self.assertEqual(score, .71)
        self.assertEqual(mask.sum(), 24)
        prediction.iou_scores[0, 0, 1] = .4
        self.assertEqual(alternate_region_mask(prediction, processor, None, (0, 0, 8, 8)), (None, None))
        whole = np.ones((8, 8), dtype=bool)
        candidate = {"label": "shelving unit", "areaPx": 24}
        prior = [({"label": "shelf", "areaPx": 64}, np.packbits(whole))]
        self.assertTrue(repeats_mask(candidate, np.packbits(mask), prior))
        prior[0][0]["label"] = "workbench"
        self.assertFalse(repeats_mask(candidate, np.packbits(mask), prior))

    def test_extra_shelf_pass_runs_after_other_prompts_and_never_evicts(self):
        with patch.object(GroundingDinoDetector, "__init__", return_value=None):
            detector = KeyframeDetector("fixture", "cpu")
        focus = ["power saw", "shelving unit"]
        full = [{"label": "saw", "bbox": [i * 5, 1, 4, 4]} for i in range(12)]
        detector.focused_boxes = Mock(return_value=(64, 48, full))
        detector.shelf_boxes = Mock(return_value=[{"label": "shelving unit", "bbox": [1, 1, 12, 12]}])
        self.assertEqual(detect_boxes(b"photo", focus, .3, detector, focus)[2], full)
        detector.focused_boxes.assert_called_once_with(b"photo", focus, .3, ["power saw"])
        detector.shelf_boxes.assert_not_called()
        detector.focused_boxes.return_value = (64, 48, full[:-1])
        result = detect_boxes(b"photo", focus, .3, detector, focus)[2]
        detector.shelf_boxes.assert_called_once_with(b"photo", .3, full[:-1])
        self.assertEqual(result[:-1], full[:-1])
        self.assertEqual(result[-1]["label"], "shelving unit")

    @unittest.skipIf(np is None, "requires NumPy")
    def test_lone_uncorroborated_rack_stays_in_photo_review(self):
        with patch.object(GroundingDinoDetector, "__init__", return_value=None):
            detector = KeyframeDetector("fixture", "cpu")
        detector.shelf_boxes = Mock(return_value=[])
        for label, score, focus, expected in [
            ("shelving unit", .4, ["shelving unit"], ["needs-another-view"]),
            ("shelving unit", .5, ["shelving unit"], []),
            ("shelving unit", .4, [], []),
            ("shelf", .4, ["shelving unit"], []),
        ]:
            with self.subTest(label=label, score=score, focus=focus):
                detector.detect = Mock(return_value=(40, 30, [score], [[5, 5, 30, 26]], [label]))
                selected = detect_boxes(b"photo", [label], .3, detector, focus)[2]
                self.assertEqual(len(selected), 1)
                pixels = np.eye(10, dtype=bool)
                self.assertEqual(encode_instance(selected[0], pixels, .85)["review"], expected)
                self.assertEqual(encode_instance(selected[0], ~pixels, .85)["review"], ["near-full-frame"])

    def test_full_frame_may_refine_only_its_single_uncertain_rack_slot(self):
        with patch.object(GroundingDinoDetector, "__init__", return_value=None):
            detector = KeyframeDetector("fixture", "cpu")
        others = [dict(label="drill", bbox=[i*5, 0, 4, 4], confidence=.31) for i in range(11)]
        rack = dict(label="shelving unit", bbox=[15, 0, 30, 32], confidence=.35)
        crop = dict(label="shelving unit", bbox=[30, 4, 28, 32], confidence=.60,
                    focusLabel="shelving unit", region=(30, 4, 60, 40))
        def choose(full, focused):
            detector.focused_boxes = Mock(return_value=(64, 48, full))
            detector.shelf_boxes = Mock(return_value=[focused])
            return detect_boxes(b"photo", ["drill", "shelving unit"], .3, detector, ["drill", "shelving unit"])[2]

        full = [rack, *others]
        self.assertEqual(choose(full, crop), [*others, crop])
        self.assertEqual(choose(full, dict(crop, confidence=.36)), full)
        held = dict(rack, needsAnotherView=True)
        for box in ([50, 4, 9, 32], [44, 2, 19, 32], [25, 5, 2, 3]):
            other = dict(crop, bbox=box)
            with self.subTest(box=box):
                # A separate rack cannot validate this one or take its slot
                # at capacity. With a spare slot, both get a mask.
                self.assertEqual(choose(full, other), [held, *others])
                self.assertEqual(choose([rack], other), [held, other])
        # A crop with enough support can confirm the weak detection without
        # earning a replacement. A higher score is required for a swap.
        self.assertEqual(choose([rack], crop), [crop])
        duplicate = dict(crop, bbox=[16, 1, 30, 32])
        self.assertEqual(choose([rack], duplicate), [duplicate])
        self.assertEqual(choose([rack], dict(duplicate, confidence=.44)), [rack])
        self.assertEqual(choose([rack], dict(duplicate, confidence=.45)), [dict(duplicate, confidence=.45)])
        for protected in [[dict(rack, confidence=.8), *others], [rack, dict(rack, label="shelf"), *others[:-1]]]:
            self.assertEqual(choose(protected, crop), protected)
            detector.shelf_boxes.assert_not_called()

    @unittest.skipIf(np is None, "requires Pillow")
    def test_only_an_independently_supported_rack_can_win_a_full_uncertain_slot(self):
        from grounded_sam2_worker import _shelf_proposals
        photo = io.BytesIO()
        Image.new("RGB", (160, 120)).save(photo, format="PNG")
        weak = dict(label="shelving unit", confidence=.34, bbox=[0, 70, 55, 45])
        other = [dict(label="drill", bbox=[10*i, 8, 5, 8], confidence=.4) for i in range(11)]
        rack = dict(label="shelving unit", bbox=[80, 0, 80, 60], region=(80, 0, 160, 60),
                    focusLabel="shelving unit", confidence=.48)
        detector = Mock()
        detector.shelf_boxes.return_value = [rack]
        def choose(answer):
            detector.compact_boxes.return_value = answer
            return _shelf_proposals(photo.getvalue(), [weak, *other], detector, .3)
        # Padded crop begins at (72, 0). Keep the original detector score.
        yes = dict(label="shelving unit", bbox=[8, 0, 80, 60], confidence=.68)
        self.assertEqual(choose([yes]), [*other, rack])
        self.assertEqual(Image.open(io.BytesIO(detector.compact_boxes.call_args.args[0])).size, (88, 66))
        for wrong in [[], [dict(yes, confidence=.49)], [dict(yes, label="drill")],
                      [dict(yes, bbox=[0, 0, 22, 8])]]:
            self.assertEqual(choose(wrong), [dict(weak, needsAnotherView=True), *other])
        detector.compact_boxes.reset_mock()
        detector.shelf_boxes.return_value = [dict(rack, confidence=.39)]
        choose([yes])
        detector.compact_boxes.assert_not_called()

    def test_branch_refinement_only_queries_elongated_uncertain_tree_limbs(self):
        from grounded_sam2_worker import _branch_prompt
        branch = dict(label="branch", bbox=[100, 20, 420, 90])
        self.assertTrue(_branch_prompt(branch, .51, 960, 720))
        self.assertTrue(_branch_prompt(dict(branch, label="tree branch", bbox=[20, 30, 43, 600]),
                                       .63, 960, 720))
        for other in [dict(label="pipe"), dict(bbox=[25, 20, 65, 60]), dict(recovered=True),
                      dict(region=[0, 0, 100, 100]), dict(bbox=[0, 0, 0, 500])]:
            self.assertFalse(_branch_prompt(dict(branch, **other), .51, 960, 720))
        for score in (0, .3, .7, .98):
            self.assertFalse(_branch_prompt(branch, score, 960, 720))

    @unittest.skipIf(np is None, "requires numpy")
    def test_branch_mask_rejects_a_fragment_a_shift_and_a_worse_fit(self):
        from grounded_sam2_worker import _branch_mask
        original = np.zeros((80, 120), dtype=bool)
        original[10:30, 10:110] = True
        tight = np.zeros_like(original)
        tight[13:27, 15:105] = True
        kept, score = _branch_mask(original, .5, tight, .6)
        self.assertIs(kept, tight)
        self.assertEqual(score, .6)
        piece = original.copy()
        piece[:, 65:] = False
        for alt, quality in [(piece, .82), (np.roll(tight, 30, axis=0), .78),
                             (tight, .45), (tight, 1.1), (original, .7), (tight & False, .8)]:
            kept, score = _branch_mask(original, .5, alt, quality)
            self.assertIs(kept, original)
            self.assertEqual(score, .5)

    @unittest.skipIf(np is None, "requires numpy")
    def test_branch_mask_rejects_perpendicular_spurs_on_both_axes(self):
        from grounded_sam2_worker import _branch_mask
        original = np.zeros((120, 160), dtype=bool)
        original[20:40, 10:110] = True
        spur = np.zeros_like(original)
        spur[21:39, 10:50] = True
        spur[39:99, 21:28] = True
        for source, candidate in [(original, spur), (original.T, spur.T)]:
            kept, score = _branch_mask(source, .5, candidate, .84)
            self.assertIs(kept, source)
            self.assertEqual(score, .5)

    @unittest.skipIf(np is None, "requires NumPy")
    def test_trunk_split_requires_sustained_backlight_and_two_independent_bases(self):
        from grounded_sam2_worker import _stem_gap, _separate_stems
        from PIL import Image
        source = np.zeros((240, 130), dtype=bool)
        source[:, 40:90] = True
        item = dict(label='tree trunk', bbox=[40, 0, 50, 240])
        light = np.full(source.shape, 55, dtype=np.uint8)
        light[:75, 63:67] = 215
        self.assertIsNone(_stem_gap(Image.fromarray(light*0), item, source))
        self.assertIsNone(_stem_gap(Image.fromarray(light), dict(item, label='pipe'), source))
        gap = _stem_gap(Image.fromarray(light), item, source)
        self.assertIsNotNone(gap)
        a, b = source.copy(), source.copy()
        a[:, 70:] = False
        b[:, :60] = False
        left, right = _separate_stems(source, [a, b], [.82, .8], gap)
        self.assertFalse((left & right).any())
        self.assertTrue(left[20, 50] and right[20, 80])
        self.assertFalse((left | right)[20, 65])
        self.assertTrue(source[20, 65])
        for bad in [(a, a), (a, b & False), (b, a)]:
            self.assertIsNone(_separate_stems(source, bad, [.8, .8], gap))
        self.assertIsNone(_separate_stems(source, (a, b), [.8, .42], gap))
        # A fork with one common base must remain a single instance.
        b[140:] = a[140:]
        self.assertIsNone(_separate_stems(source, [a,b], [.82,.8], gap))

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

    def test_focused_dense_frame_prefers_centered_repeat_without_losing_categories(self):
        # Every selected row comes from the original query. No new detector
        # call is needed to pick a near tie from the original surplus.
        det = Mock()
        grid = [[x, 22, x+4, 28] for x in (0, 5, 10, 15, 20, 25, 30, 35, 40, 60, 95, 90, 48)]
        labels = ["post"]*10 + ["lamp", "post", "post"]
        det.detect.return_value = 100, 50, [.6]*10 + [.35, .34, .33], grid, labels
        items = detect_boxes(b"frame", ["post", "lamp"], .3, det, ["post"])[2]
        self.assertEqual(len(items), 12)
        self.assertIn(48, [d["bbox"][0] for d in items])
        self.assertIn("lamp", [d["label"] for d in items])
        self.assertEqual(det.detect.call_count, 1)
        wide = detect_boxes(b"frame", ["post", "lamp"], .3, det)[2]
        self.assertNotIn(48, [d["bbox"][0] for d in wide])

    def test_full_frame_can_exchange_one_weak_repeat_for_a_distinct_focus(self):
        broad = [[10*i, 0, 10*i+6, 12] for i in range(12)]
        names = ["chair"]*10 + ["stool", "chair"]

        def picks(extra, score):
            detector = Mock()
            detector.detect.side_effect = [
                (160, 80, [.7]*9 + [.39, .36, .31], broad, names),
                (160, 80, [score, score], extra, ["lamp", "lamp"]),
            ]
            return detect_boxes(b"frame", ["chair", "stool", "lamp"], .3, detector, ["lamp"])[2]

        distinct = [[120, 0, 126, 12], [140, 0, 146, 12]]
        items = picks(distinct, .61)
        self.assertEqual(len(items), 12)
        self.assertEqual(sum(i["label"] == "lamp" for i in items), 1)
        self.assertEqual(items[-1]["focusLabel"], "lamp")
        self.assertIn("stool", [i["label"] for i in items])
        self.assertNotIn(110, [i["bbox"][0] for i in items])
        for kept in [picks(distinct, .42), picks([broad[0], broad[-1]], .9)]:
            self.assertEqual([i["label"] for i in kept], names)

    def test_detail_decode_excludes_crop_and_recovered_and_bounds_the_batch(self):
        from grounded_sam2_worker import _slender_prompts
        pole = dict(bbox=[1, 0, 10, 85])
        rows = [dict(pole, recovered=True), dict(pole, region=[0, 0, 30, 90]),
                dict(bbox=[0, 0, 2, 20]), dict(bbox=[1, 1, 50, 50]), *[pole]*6]
        self.assertEqual(_slender_prompts(rows, 100, 90), [4, 5, 6])

    @unittest.skipIf(np is None, "requires NumPy")
    def test_detail_refinement_cannot_replace_a_subject_with_a_neighbour(self):
        from grounded_sam2_worker import _slender_mask
        original = np.zeros((30, 20), dtype=bool)
        original[:, :10] = True
        better = original.copy()
        better[:, 10] = True
        accepted, score = _slender_mask(original, .85, better, .9)
        self.assertIs(accepted, better)
        self.assertEqual(score, .9)
        for alt, quality in [(better, .84), (better, 1.1), (better, float('nan')),
                             (~original, .96), (np.ones_like(original), .96),
                             (np.zeros_like(original), .99)]:
            kept, score = _slender_mask(original, .85, alt, quality)
            self.assertIs(kept, original)
            self.assertEqual(score, .85)

    def test_cross_label_copy_cannot_consume_the_last_prompt_slot(self):
        detector = Mock()
        broad = [[x, 0, x+5, 12] for x in range(0, 110, 10)]
        detector.detect.side_effect = [
            (150, 48, [.6]*11, broad, ["trunk"]*11),
            (150, 48, [.8, .7], [broad[0], [120, 0, 140, 30]], ["rock", "rock"]),
            (150, 48, [], [], []),
        ]
        items = detect_boxes(b"frame", ["trunk", "rock", "fern"], .3, detector, ["rock", "fern"])[2]
        self.assertEqual(items[-1]["bbox"][0], 120)
        self.assertEqual(detector.detect.call_count, 2)

    def test_compact_match_rejects_boxes_that_round_to_zero_pixels(self):
        from grounded_sam2_worker import _box_iou
        thin = {"bbox": [11, 12, 0., 6.]}
        self.assertEqual(_box_iou(thin, thin), 0.)

    def test_two_scale_recovery_requires_the_same_object_and_requested_score(self):
        with patch.object(GroundingDinoDetector, "__init__", return_value=None):
            detector = KeyframeDetector("fixture", "cpu")
        detector._model = None
        for name, x, score, keep in [("fern", 11, .42, True), ("fern", 50, .42, False),
                                     ("fern", 11, .29, False), ("bag", 11, .42, False)]:
            with self.subTest(name=name, x=x, score=score):
                detector.detect = Mock(side_effect=[
                    (96, 60, [.79, .28], [[60, 10, 75, 50], [10, 5, 28, 25]], ["rock", "fern"]),
                    (96, 60, [], [], []),
                ])
                detector.compact_boxes = Mock(return_value=[
                    dict(label=name, bbox=[x, 6, 18, 20], confidence=score)])
                found = detect_boxes(b"frame", ["rock", "fern"], .3, detector, ["rock"])[2]
                self.assertEqual([d["label"] for d in found], ["rock", "fern"] if keep else ["rock"])
                self.assertNotIn("focusLabel", found[-1])
                detector.compact_boxes.assert_called_once_with(b"frame", ["fern"], .3)

    def test_compact_retry_releases_full_frame_cache_and_restores_size_after_failure(self):
        with patch.object(GroundingDinoDetector, "__init__", return_value=None):
            detector = KeyframeDetector("fixture", "cpu")
        detector._model = None
        original = {"shortest_edge": 800, "longest_edge": 1333}
        processor = SimpleNamespace(size=original)
        detector._processor = SimpleNamespace(image_processor=processor)

        def detect(raw, labels, threshold, text):
            if labels == ["fern"]:
                self.assertIsNone(detector._frame_inputs)
                self.assertFalse(detector._cache_inputs)
                self.assertEqual(processor.size["shortest_edge"], 448)
                raise MemoryError()
            detector._frame_inputs = object()
            return 100, 80, [.28], [[0, 0, 24, 50]], ["fern"]

        detector.detect = detect
        with self.assertRaises(MemoryError):
            detect_boxes(b"frame", ["fern", "lamp"], .30, detector, ["lamp"])
        self.assertIs(processor.size, original)
        self.assertIsNone(detector._frame_inputs)
        self.assertFalse(detector._cache_inputs)

    @unittest.skipIf(np is None, "requires NumPy")
    def test_recovered_mask_spilling_out_two_edges_requires_another_view(self):
        # A long foreground prediction can include the adjoining ground.
        item = dict(label="log", confidence=.4, recovered=True)
        pixels = np.zeros((30, 50), dtype=bool)
        pixels[22:, 3:45] = True
        self.assertEqual(encode_instance(item, pixels, .8)["review"], [])
        pixels[22:, 0:4] = True
        self.assertEqual(encode_instance(item, pixels, .8)["review"], ["needs-another-view"])
        self.assertEqual(encode_instance(dict(item, recovered=False), pixels, .8)["review"], [])
        pixels[:] = True
        self.assertEqual(encode_instance(item, pixels, .8)["review"], ["near-full-frame"])

    def test_compact_retry_protects_existing_boxes_and_stays_off_in_wide_mode(self):
        with patch.object(GroundingDinoDetector, "__init__", return_value=None):
            detector = KeyframeDetector("fixture", "cpu")
        detector._model = None
        detector.compact_boxes = Mock()
        detector.detect = Mock(return_value=(
            100, 80, [.7, .28], [[1, 1, 30, 60], [2, 1, 30, 60]], ["rock", "fern"]))
        for focus in ([], ["rock"]):
            items = detect_boxes(b"frame", ["rock", "fern"], .30, detector, focus)[2]
            self.assertEqual([d["label"] for d in items], ["rock"])
        detector.compact_boxes.assert_not_called()

    def test_retry_skips_small_fragments_and_retains_large_or_elongated_objects(self):
        with patch.object(GroundingDinoDetector, "__init__", return_value=None):
            detector = KeyframeDetector("fixture", "cpu")
        detector._model = None
        detector.compact_boxes = Mock(return_value=[])
        for width, height, retry in [(36, 26, False), (5, 17, False), (86, 83, True), (8, 110, True)]:
            with self.subTest(width=width, height=height):
                detector.compact_boxes.reset_mock()
                detector.detect = Mock(side_effect=[
                    (320, 240, [.29], [[0, 0, width, height]], ["branch"]),
                    (320, 240, [], [], []),
                ])
                self.assertEqual(detect_boxes(
                    b"frame", ["branch", "tree"], .30, detector, ["tree"])[2], [])
                self.assertEqual(detector.compact_boxes.call_count, int(retry))

    def test_full_wide_pass_skips_extra_detector_calls(self):
        detector = Mock()
        boxes = [[x, 0, x+5, 12] for x in range(0, 120, 10)]
        detector.detect.return_value = 128, 48, [.6]*12, boxes, ["trunk"]*12
        self.assertEqual(len(detect_boxes(b"photo", ["trunk", "fern"], .3, detector, ["fern"])[2]), 12)
        self.assertEqual(detector.detect.call_count, 1)

    @unittest.skipIf(np is None, "requires Numpy")
    def test_mask_geometry_uses_full_frame_coordinates_including_holes_and_edges(self):
        item = dict(label="fern", confidence=.83, recovered=True)
        pixels = np.zeros((57, 79), dtype=bool)
        self.assertIsNone(encode_instance(item, pixels, .9))
        for y, x in [(18, 60), (22, 63), (26, 72), (56, 10), (30, 78)]:
            pixels[y, x] = True
            yy, xx = np.nonzero(pixels)
            got = encode_instance(item, pixels, .9)
            self.assertEqual(got["areaPx"], int(pixels.sum()))
            self.assertEqual(got["centroidPx"], [round(float(c.mean()), 2) for c in (xx, yy)])
            self.assertEqual(got["bboxPx"], [xx.min(), yy.min(), xx.max(), yy.max()])
            self.assertEqual(got["review"], ["needs-another-view"] if x == 78 else [])

    @unittest.skipIf(np is None, "requires Numpy")
    def test_wide_pass_holds_duplicates_without_silencing_nested_parts(self):
        from contextlib import nullcontext

        photo = io.BytesIO()
        Image.new("RGB", (9, 7)).save(photo, "PNG")
        mask = np.zeros((7, 9), dtype=bool)
        mask[1:6, 1:7] = True
        part = mask.copy()
        part[1:3] = False  # same object threshold, distinct part of another class
        items = [
            dict(label="stump", confidence=.99, needsAnotherView=True),
            dict(label="rock", confidence=.90),
            dict(label="stump", confidence=.72),
            dict(label="rock", confidence=.61),
            dict(label="moss", confidence=.50),
        ]
        for item in items:
            item["bbox"] = [1, 1, 6, 5]
        pixels = [mask, mask, mask, part, part]
        inputs = Mock()
        inputs.to.return_value = {}
        processor = Mock(return_value=inputs)
        processor.post_process_masks.side_effect = [[np.array([[Tensor(p)]], dtype=object)] for p in pixels]
        output = SimpleNamespace(pred_masks=SimpleNamespace(cpu=lambda: np.array(pixels)[None, :, None]),
                                 iou_scores=np.full((1, len(items), 1), .9))
        with patch.dict(sys.modules, {"torch": SimpleNamespace(inference_mode=nullcontext)}):
            _, _, instances = segment_boxes(photo.getvalue(), (9, 7, items), processor,
                                            Mock(return_value=output), "cpu")
        hold = ["needs-another-view"]
        self.assertEqual([m["review"] for m in instances], [hold, [], hold, hold, []])
        for instance, p in zip(instances, pixels, strict=True):
            with Image.open(io.BytesIO(base64.b64decode(instance["maskPng"]))) as decoded:
                np.testing.assert_array_equal(np.asarray(decoded), p)

    @unittest.skipIf(np is None, "requires Numpy")
    def test_only_reliable_wide_masks_can_hold_another_detection(self):
        pixels = np.packbits(np.ones(17, dtype=bool))
        for extra, expected in [
            (dict(predictedIoU=.6), ["needs-another-view"]),
            (dict(predictedIoU=.5999), []),
            (dict(predictedIoU=None), []),
            (dict(predictedIoU=1.1), []),
            (dict(focusLabel="wall"), []),
            (dict(recoveredAtScale=448), []),
            (dict(review=["near-full-frame"]), []),
        ]:
            with self.subTest(extra=extra):
                weak = dict(label="building", areaPx=17, detectorScore=.31, predictedIoU=.88, review=[])
                strong = dict(weak, label="wall", detectorScore=.57, **extra)
                review_broad_overlaps([(weak, pixels), (strong, pixels)])
                self.assertEqual(weak["review"], expected)
                self.assertEqual(strong["review"], extra.get("review", []))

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
            for name in ("test_fuse_masks", "test_indoor_sampling", "test_mask_geometry", "test_focus_schedule",
                         "test_mask_recovery", "test_room_art", "test_room_furniture", "test_room_storage",
                         "test_bioclip_field", "test_yolo_masks", "test_inat_species"):
                tests.addTests(loader.loadTestsFromName(name))
    return tests


if __name__ == "__main__":
    unittest.main()
