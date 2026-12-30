"""Local prompted, fixed-category and panoptic masks over selected Scan keyframes."""
from __future__ import annotations

import argparse
import base64
import contextlib
import gc
import hashlib
import io
from itertools import zip_longest
import json
import math
import os
from pathlib import Path
import re
import sys
import threading
import time

from _exit_with_parent import exit_with_parent
from grounding_dino_server import GroundingDinoDetector, RequestError, parse_labels, shape_detections
import scan_tag_models as extra
import yolo_masks

DINO = "IDEA-Research/grounding-dino-tiny"
SAM = "facebook/sam2.1-hiera-tiny"
REVISIONS = {
    DINO: "a2bb814dd30d776dcf7e30523b00659f4f141c71",
    SAM: "de431c4043854a71d8101e17995dfe596bf101a5",
}
MAX_INSTANCES = 12
SHELVING = "shelving unit"
MAX_OUTPUT = 32 * 1024 * 1024


def checkpoints(install=False, sam_only=False):
    from huggingface_hub import snapshot_download

    return [snapshot_download(repo, revision=revision, local_files_only=not install,
                              allow_patterns=["*.json", "*.txt", "model.safetensors"], max_workers=3)
            for repo, revision in REVISIONS.items() if not sam_only or repo == SAM]


def load_sam2_image(path, device):
    """Load the still-image modules of the pinned local SAM 2.1 checkpoint."""
    from transformers import Sam2Config, Sam2Model, Sam2Processor

    config, _ = Sam2Config.get_config_dict(path, local_files_only=True)
    if config.get("model_type") == "sam2_video":
        # The video checkpoint shares these modules with Sam2Model. Keep the
        # checkpoint's Hiera dimensions, without importing tracking and memory settings.
        parts = ("vision_config", "prompt_encoder_config", "mask_decoder_config")
        if config.get("architectures") != ["Sam2VideoModel"] or not all(
                isinstance(config.get(key), dict) and config[key] for key in parts):
            raise RuntimeError("Invalid SAM 2 video checkpoint for image segmentation.")
        config = {key: config[key] for key in (*parts, "initializer_range", "torch_dtype") if key in config}
        config["architectures"] = ["Sam2Model"]
    elif config.get("model_type") != "sam2":
        raise RuntimeError("Expected a local SAM 2 image or video checkpoint.")

    processor = Sam2Processor.from_pretrained(path, local_files_only=True)
    model, loaded = Sam2Model.from_pretrained(
        path, config=Sam2Config.from_dict(config), local_files_only=True,
        use_safetensors=True, output_loading_info=True)
    if any(loaded[key] for key in ("missing_keys", "mismatched_keys", "error_msgs")):
        raise RuntimeError("Incomplete SAM 2 image weights. Check the pinned checkpoint and transformers version.")
    model.to(device).eval()
    return processor, model


def proposals(detections):
    """Suppress duplicate boxes for one phrase while keeping nested objects of other classes."""
    selected = []
    for item in detections:
        x, y, w, h = item["bbox"]
        if w <= 0 or h <= 0:
            continue
        for other in selected:
            if other["label"] != item["label"]:
                continue
            a, b, c, d = other["bbox"]
            intersection = max(0, min(x+w, a+c) - max(x, a)) * max(0, min(y+h, b+d) - max(y, b))
            if intersection > 0.65 * (w*h + c*d - intersection):
                break
        else:
            selected.append(item)
            if len(selected) == MAX_INSTANCES:
                break
    return selected


def encode_instance(detection, mask, predicted_iou):
    import numpy as np
    from PIL import Image

    # Locate sparse support with cheap boolean reductions. Accumulate pixel
    # counts only inside its bounds, keeping centroids in camera coordinates.
    rows = np.flatnonzero(mask.any(axis=1))
    if not rows.size:
        return None
    cols = np.flatnonzero(mask.any(axis=0))
    x0, y0, x1, y1 = int(cols[0]), int(rows[0]), int(cols[-1]), int(rows[-1])
    crop = mask[y0:y1+1, x0:x1+1]
    counts_y, counts_x = crop.sum(axis=1), crop.sum(axis=0)
    area = int(counts_y.sum())
    cx = float(np.arange(x0, x1+1) @ counts_x) / area
    cy = float(np.arange(y0, y1+1) @ counts_y) / area
    buf = io.BytesIO()
    Image.fromarray(mask).save(buf, format="PNG")
    review = ["near-full-frame"] if area >= 0.9 * mask.size else []
    # An uncertain retry spanning two image borders can absorb the floor
    # or skyline while covering a thin subject. Preserve it for photo review.
    spill = detection.get("recovered") and sum((
        y0 == 0, y1 == mask.shape[0]-1, x0 == 0, x1 == mask.shape[1]-1)) >= 2
    if not review and (detection.get("needsAnotherView") or spill):
        review.append("needs-another-view")
    return {"label": detection["label"], "detectorScore": detection["confidence"],
            "review": review,
            "predictedIoU": round(float(predicted_iou), 4) if predicted_iou is not None else None, "areaPx": area,
            "centroidPx": [round(cx, 2), round(cy, 2)],
            "bboxPx": [x0, y0, x1, y1],
            "maskPng": base64.b64encode(buf.getvalue()).decode("ascii")}


def shelf_region(image, detections=()):
    """Find one patch of stacked horizontal edges and uprights. Only DINO can label it."""
    import numpy as np

    ratio = min(1., 320 / max(image.size))
    width, height = (round(n * ratio) for n in image.size)
    if min(width, height) < 100:
        return None
    # Lift shadows in this cheap search only. In a bright frame with no
    # candidate, apply the same lift to highlight differences. This does
    # not add another detector pass. Both models see the original colors.
    gray = np.asarray(image.convert("L").resize((width, height)), dtype=np.float32)
    window = _shelf_window(gray, ratio, detections)
    if window is None and gray.mean() >= 2 * 255 / 3:
        window = _shelf_window(255 - gray, ratio, detections)
    if window is None:
        return None
    # Keep context beyond the leading edges. Return full-resolution, clamped XYXY.
    x, y, size = (round(n / ratio) for n in window)
    px, py = round(.3 * size), round(.1 * size)
    return max(0, x-px), max(0, y-py), min(image.width, x+size+px), min(image.height, y+size+py)


def _shelf_window(gray, ratio, detections):
    import numpy as np

    dy, dx = (np.abs(a) for a in np.gradient(np.sqrt(255 * gray)))
    side = round(min(gray.shape) * .30)

    # A small tool in front of a rack can dominate the edge search.
    # Ignore its edges when choosing the crop. Both models still receive
    # the original pixels. Keep possible shelf labels and large structures.
    for detection in detections:
        if detection["label"] in (SHELVING, "shelf"):
            continue
        x, y, w, h = (v * ratio for v in detection["bbox"])
        if w >= side or h >= side:
            continue
        occupied = np.s_[round(y):round(y+h), round(x):round(x+w)]
        dy[occupied] = dx[occupied] = 0

    def edge_power(a, b):
        # Reward long aligned runs rather than a few high-contrast pixels.
        edges = ((a > 8) & (a > 1.5 * b)).astype(np.float32)
        pad = np.pad(edges, ((1, 1), (0, 0)))
        runs = np.maximum.reduce([pad[:-2], edges, pad[2:]])
        sums = np.cumsum(runs, axis=1)
        density = (sums[:, side:] - sums[:, :-side]) / side
        sums = np.cumsum(density ** 2, axis=0)
        return (sums[side:] - sums[:-side]) / side, runs

    # A roof or a blind can win on horizontal edges alone. Require posts
    # before ranking, so that a weaker but braced rack still gets a vote.
    horizontal, runs = edge_power(dy, dx)
    vertical = edge_power(dx.T, dy.T)[0].T
    supported = (horizontal >= .45) & (vertical >= .04) & (vertical <= .2)
    ys, xs = np.nonzero(supported)
    if not len(xs):
        return None
    # Center one crop on the overlapping windows around the peak. A single
    # strong edge can drift to either side as exposure and viewing angle change.
    scores = horizontal[ys, xs]
    peak = scores.argmax()
    nearby = (np.abs(xs - xs[peak]) < side) & (np.abs(ys - ys[peak]) < side)
    weights = scores[nearby]
    x, y = (round(float(np.average(axis[nearby], weights=weights))) for axis in (xs, ys))
    if not supported[y, x]:
        x, y = int(xs[peak]), int(ys[peak])

    # Scattered short edges (leaves, gravel) can have high combined density.
    # Require two separated rails. Allow narrow interruptions from the
    # uprights but require at least a third of a row to be continuous.
    window = runs[y+1:y+side+1, x+1:x+side+1]  # match the cumulative sums above
    column = np.arange(1, side+1)
    lengths = column - np.maximum.accumulate(np.where(window, 0, column), axis=1)
    rails = np.flatnonzero((lengths.max(axis=1) >= side/3) & (window.mean(axis=1) >= .85))
    if len(rails) < 2 or rails[-1] - rails[0] < side/4:
        return None
    return x, y, side


def _stacked_storage(image, detections):
    """Look for open, loaded bays inside tall uncertain storage detections."""
    import numpy as np

    candidates = []
    for d in detections:
        if d["label"] not in (SHELVING, "cabinet") or d["confidence"] >= .5:
            continue
        x, y, w, h = map(round, d["bbox"])
        if w < 32 or h < max(.4 * image.height, 1.3 * w):
            continue
        # Work on a thumbnail. Doors and empty blinds have long horizontal
        # edges too, but lack the scattered vertical edges of stored items.
        ratio = min(1., 240 / w, 640 / h)
        rw, rh = round(w*ratio), round(h*ratio)
        if rw < 24:
            continue
        patch = image.crop((x, y, x+w, y+h)).convert("L").resize((rw, rh))
        gray = np.asarray(patch, dtype=np.float32)
        border = round(.07 * rw)
        dy, dx = np.abs(np.gradient(gray[:, border:-border]))
        texture = np.mean(dx > 12)
        if texture < .1:
            continue
        edges = (dy > 12) & (dy > 1.4*dx)
        bands = np.maximum.reduce([edges[j:rh-6+j] for j in range(7)]).mean(axis=1)
        peaks = []
        for j in np.argsort(-bands):
            if bands[j] < .63:
                break
            if all(abs(k-j) >= .1*rh for k in peaks):
                peaks.append(j)
        if len(peaks) < 2 or max(peaks)-min(peaks) < .15*rh:
            continue
        pad = round(.35*w)
        region = max(0, x-pad), max(0, y-pad), min(image.width, x+w+pad), min(image.height, y+h+pad)
        candidates.append((texture, region, d))
    return max(candidates, key=lambda a: a[0], default=None)


class KeyframeDetector(GroundingDinoDetector):
    """Private to this serial worker. Never install a cache on the HTTP detector."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # _run takes this lock for each prompt. Also hold it across the
        # entire photo so a concurrent detect() cannot see another frame.
        self._lock = threading.RLock()
        self._frame_inputs = None
        self._cache_inputs = False
        from _torch_device import VENDOR_NVIDIA
        self._host_tokens = (getattr(self, "_device", None) == "mps" or
                             getattr(self, "_vendor", None) == VENDOR_NVIDIA) and self._whole_phrases
        if self._host_tokens:
            # In the pinned Grounding DINO, phrase boundaries are built using
            # many scalar reads. Build them on the host, then transfer just the
            # completed masks and positions when each consumer needs them.
            core = self._model.model
            device = self._device

            def text_inputs(module, args):
                return tuple(value.to(device) for value in args)

            def encoder_inputs(module, args, kwargs):
                for key in ("text_self_attention_masks", "text_position_ids"):
                    kwargs[key] = kwargs[key].to(device)
                return args, kwargs

            core.text_backbone.register_forward_pre_hook(text_inputs)
            core.encoder.register_forward_pre_hook(encoder_inputs, with_kwargs=True)

    def _run(self, frame, labels, threshold, text_threshold):
        # The base constructor warms up the model before the hooks are installed.
        if not getattr(self, "_host_tokens", False):
            return super()._run(frame, labels, threshold, text_threshold)
        from grounding_dino_server import phrase_at_token
        from transformers.image_transforms import center_to_corners_format

        with self._lock, self._torch.inference_mode():
            if self._frame_inputs is None:
                pixels = self._processor.image_processor(images=frame, return_tensors="pt").to(self._device)
                if self._cache_inputs:
                    self._frame_inputs = pixels
            else:
                pixels = self._frame_inputs
            text = self._processor(text=[labels], return_tensors="pt")
            text["attention_mask"] = text["attention_mask"].to(self._device)
            with (self._torch.autocast(device_type="cuda", dtype=self._torch.float16)
                  if self._autocast else contextlib.nullcontext()):
                outputs = self._model(**text, **pixels)
            # No partial text decoding. Match the winning token to its original
            # phrase. Read the small query results once instead of synchronizing
            # the GPU for each selected token.
            scores, indices = outputs.logits[0].sigmoid().max(dim=-1)
            scores, indices = scores.cpu(), indices.cpu()
            keep = scores > threshold
            boxes = center_to_corners_format(outputs.pred_boxes[0].cpu()[keep]).float()
            boxes *= self._torch.tensor([frame.width, frame.height] * 2)
            tokens = text.input_ids[0].tolist()
            period = self._processor.tokenizer.convert_tokens_to_ids(".")
            names = [phrase_at_token(labels, tokens, period, i) for i in indices[keep].tolist()]
            return scores[keep].tolist(), boxes.tolist(), names

    def shelf_boxes(self, raw, threshold, detections=()):
        """Run only after the full-frame inputs and encoder cache have been released."""
        from PIL import Image

        with Image.open(io.BytesIO(raw)) as image:
            stack = _stacked_storage(image, detections)
            region = stack[1] if stack else shelf_region(image, detections)
            if region is None:
                return []
            crop = image.crop(region).convert("RGB")

        with self._lock:
            processor = self._processor.image_processor
            previous = processor.size
            try:
                processor.size = {"shortest_edge": 384, "longest_edge": 640}
                scores, boxes, names = self._run(crop, [SHELVING], threshold, .25)
            finally:
                processor.size = previous
        detections = shape_detections(scores, boxes, names, crop.width, crop.height, len(scores))
        for item in detections:
            x, y, width, height = item["bbox"]
            if item["label"] == SHELVING and width * height >= .25 * crop.width * crop.height:
                found = dict(item, bbox=[x + region[0], y + region[1], width, height],
                             focusLabel=SHELVING, region=region)
                if stack:
                    if _box_iou(stack[2], found) < .55:
                        continue
                    found["storageMatch"] = stack[2]
                return [found]
        return []

    def compact_boxes(self, raw, labels, threshold):
        """Run a small second-scale query outside the full-resolution cache."""
        with self._lock:
            processor = self._processor.image_processor
            previous = processor.size
            try:
                processor.size = {"shortest_edge": 448, "longest_edge": 747}
                w, h, scores, boxes, names = self.detect(raw, labels, threshold, .25)
            finally:
                processor.size = previous
        return shape_detections(scores, boxes, names, w, h, len(scores))

    def focused_boxes(self, raw, labels, threshold, focus):
        with self._lock:
            self._cache_inputs = True
            try:
                width, height, selected, weak = self._one_frame(raw, labels, threshold, focus)
            finally:
                self._frame_inputs = None
                self._cache_inputs = False

        if weak:
            selected = _recover_scale(raw, self, set(labels)-set(focus), threshold, weak, selected, width, height)
        return width, height, selected

    def _one_frame(self, raw, labels, threshold, focus):
        # In the pinned Transformers model conv_encoder only sees the photo
        # and padding mask. Prompt-dependent attention, scoring and NMS must
        # still run independently. Keep the feature maps for one JPEG only.
        backbone = getattr(getattr(self._model, "model", None), "backbone", None)
        encoder = getattr(backbone, "conv_encoder", None)
        if encoder is None or encoder.training:
            return _prompt_boxes(raw, labels, threshold, self, focus)

        class OneFrame(self._torch.nn.Module):
            def __init__(self, source):
                super().__init__()
                self.source = source
                self.features = None

            def forward(self, pixels, mask):
                if self.features is None:
                    self.features = self.source(pixels, mask)
                return self.features

        frame = OneFrame(encoder).eval()
        backbone.conv_encoder = frame
        try:
            return _prompt_boxes(raw, labels, threshold, self, focus)
        finally:
            # Restore before SAM, on an exception or on an accelerator retry.
            backbone.conv_encoder = encoder
            frame.features = None


def detect_boxes(raw, labels, threshold, detector, focus=()):
    return _detect_boxes(raw, labels, threshold, detector, focus, reuse=True)


def _stand_shape(item, height):
    w, h = item["bbox"][2:]
    return h >= .4 * height and 0 < w <= .67 * h


def _rack_hint(selected, height):
    return any(d["label"] == "coat rack" or
               (d["label"] == "lamp" and d["confidence"] < .5 and _stand_shape(d, height))
               for d in selected)


def _check_coat_rack(raw, detector, selected, threshold, focus, height):
    """Distinguish a coat stand from nearby lighting and small tabletop objects."""
    def upright(d):
        return _stand_shape(d, height)

    if not _rack_hint(selected, height):
        return selected
    # Keep an ambiguous fragment out of the inventory even if the check
    # fails or the rest of the frame is already at the mask budget.
    selected = [dict(d, needsAnotherView=True)
                if d["label"] == "coat rack" and not upright(d) and d["confidence"] < .6
                else d for d in selected]
    # A clean upright detection without a competing light needs no second pass.
    stands = [d for d in selected if d["label"] == "coat rack" and upright(d)]
    if len(stands) == 1 and not any(
            d["label"] == "lamp" and _box_iou(d, stands[0]) > .5 for d in selected):
        rack, checks = stands[0], []
    elif any(d["confidence"] < .5 and
             (d["label"] == "coat rack" or (d["label"] == "lamp" and upright(d))) for d in selected):
        # Contrast labels never add unrequested classes to the output.
        checks = detector.compact_boxes(raw, ["freestanding coat rack", "wall light", "tray"], threshold)
        rack = next((d for d in checks if d["label"] == "freestanding coat rack"
                     and d["confidence"] >= max(.45, threshold) and upright(d)), None)
    else:
        rack = None
    if rack is None:
        return selected
    # Only replace a lamp with independent support for a *different* light.
    def separate_light():
        return any(light["label"] == "wall light" and light["confidence"] >= max(.45, threshold)
                   and _box_iou(light, rack) < .25 and any(
                       d["label"] == "lamp" and _box_iou(d, light) >= .65 for d in selected)
                   for light in checks)

    result = []
    for d in selected:
        overlap = _box_iou(d, rack)
        if d["label"] == "lamp" and overlap >= .65:
            if d["confidence"] >= rack["confidence"] or not separate_light():
                return selected
            continue
        if d["label"] == "coat rack":
            # Discard a duplicate of the entire stand or just its hooks.
            x, y, w, h = d["bbox"]
            a, b, c, e = rack["bbox"]
            if overlap >= .65 or (a <= x+w/2 <= a+c and b <= y+h/2 <= b+e and h < .5*e):
                continue
        result.append(d)
    if len(result) >= MAX_INSTANCES:
        return selected
    candidate = dict(rack, label="coat rack")
    if "coat rack" in focus:
        candidate["focusLabel"] = "coat rack"
    return [*result, candidate]


def _context_queries(labels, selected):
    """Use competing visual descriptions for ambiguous or absent categories."""
    wanted = set(labels)
    present = {d["label"] for d in selected}
    missing = wanted - present
    if "counter" in wanted and "stool" in wanted and "shelf" in present:
        return {"checkout counter": "counter", "bar chair": "stool", "display case": None}
    if "coffee table" in missing and present.intersection(("sofa", "armchair", "cushion")):
        return {"low table": "coffee table", "coffee table": "coffee table"}
    if "dining table" in missing and sum(d["label"] == "chair" for d in selected) >= 2:
        return {"table": "dining table"}
    if "window" in wanted and "arch" in present:
        return {"window opening": "window", "arched window": "window"}
    if "shrub" in wanted and "tree" in present:
        return {"bush": "shrub", "hedge": "hedge" if "hedge" in wanted else "shrub"}
    return {}


def _add_context(raw, detector, labels, threshold, selected, focus, width, height):
    """A single short query, at most two supported objects, within the original mask budget."""
    queries = _context_queries(labels, selected)
    if not queries:
        return selected
    checks = detector.compact_boxes(raw, list(queries), threshold)
    added = set()
    for d in checks:
        label = queries.get(d["label"])
        if not label or label in added or label not in labels:
            continue
        x, y, w, h = d["bbox"]
        if d["confidence"] < threshold or w*h < .005 * width * height:
            continue
        if label.endswith("table"):
            if w < h or y+h/2 < height/2 or d["confidence"] < .36:
                continue
            if label == "dining table":
                nearby = sum(_box_iou(p, d) > .05 for p in selected if p["label"] == "chair")
                if nearby < 2 or d["confidence"] < .7:
                    continue
        elif d["confidence"] < .34:
            continue
        conflicts = [p for p in selected if _box_iou(p, d) >= .65]
        if conflicts:
            if len(conflicts) != 1:
                continue
            old = conflicts[0]
            # Preserve all unrelated detections and strong competing labels.
            if (label, old["label"]) == ("dining table", "kitchen counter"):
                if d["confidence"] < old["confidence"] + .15:
                    continue
            elif (label, old["label"]) in (("window", "arch"), ("stool", "chair")):
                if old["confidence"] >= .5 or d["confidence"] <= old["confidence"]:
                    continue
            else:
                continue
        elif len(selected) >= MAX_INSTANCES:
            old = _replaceable_repeat(selected, focus, threshold)
            if old is None or d["confidence"] < old["confidence"] + .1:
                continue
        else:
            old = None
        item = dict(d, label=label)
        if label in focus:
            item["focusLabel"] = label
        selected = [p for p in selected if p is not old] + [item]
        added.add(label)
        if len(added) >= 2:
            break
    return selected


def _detect_boxes(raw, labels, threshold, detector, focus, *, reuse=False):
    # A crop must never read the full image's cached features. Also give all
    # ordinary prompts their slots first, even in the uncached benchmark.
    shelf = SHELVING in focus and isinstance(detector, KeyframeDetector)
    regular = [name for name in focus if name != SHELVING] if shelf else focus
    if regular and reuse and isinstance(detector, KeyframeDetector):
        width, height, selected = detector.focused_boxes(raw, labels, threshold, regular)
    else:
        width, height, selected, weak = _prompt_boxes(raw, labels, threshold, detector, regular)
        if weak:
            selected = _recover_scale(raw, detector, set(labels)-set(regular), threshold, weak, selected, width, height)
    if isinstance(detector, KeyframeDetector):
        if "coat rack" in labels and _rack_hint(selected, height):
            selected = _check_coat_rack(raw, detector, selected, threshold, focus, height)
        elif focus:
            selected = _add_context(raw, detector, labels, threshold, selected, focus, width, height)
    if shelf:
        selected = _shelf_proposals(raw, selected, detector, threshold)
    return width, height, selected


def _rack_in_context(raw, rack, detector, threshold):
    """Recheck a crop-filling rack with more context before spending a contested slot."""
    from PIL import Image

    left, top, right, bottom = rack["region"]
    w, h = right - left, bottom - top
    if _box_iou(rack, {"bbox": [left, top, w, h]}) < .75:
        return False
    dx, dy = round(w * .1), round(h * .1)
    with Image.open(io.BytesIO(raw)) as image:
        box = (max(0, left-dx), max(0, top-dy), min(image.width, right+dx), min(image.height, bottom+dy))
        if (box[2]-box[0]) * (box[3]-box[1]) < 1.15 * w*h:
            return False
        data = io.BytesIO()
        image.crop(box).convert("RGB").save(data, format="PNG")
    for item in detector.compact_boxes(data.getvalue(), [SHELVING], threshold):
        x, y, width, height = item["bbox"]
        mapped = dict(item, bbox=[x + box[0], y + box[1], width, height])
        if (item["label"] == SHELVING and item["confidence"] >= max(.5, threshold)
                and _box_iou(mapped, rack) >= .6):
            return True
    return False


def _shelf_proposals(raw, selected, detector, threshold):
    """A focused query may refine a weak rack, never displace a different class."""
    shelves = [d for d in selected if d["label"] in ("shelf", SHELVING)]
    # A single plank need not have uprights. Only question a lone unit that
    # the broad pass itself scored below half confidence.
    weak = (shelves[0] if len(shelves) == 1 and shelves[0]["label"] == SHELVING
            and shelves[0]["confidence"] < .5 else None)
    full = len(selected) >= MAX_INSTANCES
    if full and weak is None:
        return selected
    focused = detector.shelf_boxes(raw, threshold, selected)
    if focused and "storageMatch" in focused[0]:
        # The same tall object was proposed at two scales. Separate the
        # corroborated open unit from any other, still ambiguous, cabinet.
        rack = focused[0]
        matched = rack["storageMatch"]
        kept = [dict(d, needsAnotherView=True) if d is weak else d for d in selected
                if d is not matched and not (d["label"] == SHELVING and _box_iou(d, rack) > .65)]
        return [*kept, rack]
    if weak:
        confirmed = False
        if focused:
            # The same rack can extend outside the crop, but two boxes
            # touching along a thin strip do not corroborate each other.
            rack = focused[0]
            x, y, w, h = weak["bbox"]
            a, b, c, d = rack["bbox"]
            shared = max(0, min(x+w, a+c)-max(x, a)) * max(0, min(y+h, b+d)-max(y, b))
            union = w*h + c*d - shared
            confirmed = union > 0 and shared >= .25 * union
            # Check the stronger duplicate before ordinary suppression.
            # Scores from shape_detections are rounded to four decimals.
            # If the frame is full, a distinct new rack can win this one
            # slot only with support in a second crop. It never upgrades
            # the unconfirmed broad detection at the other location.
            stronger = round(rack["confidence"] - weak["confidence"], 4) >= .1
            if stronger and (confirmed or (full and _rack_in_context(raw, rack, detector, threshold))):
                # Process foreground masks first so the rack can exclude them.
                return [item for item in selected if item is not weak] + [rack]
        if not confirmed:
            selected = [dict(d, needsAnotherView=True) if d is weak else d for d in selected]
    # With a spare slot keep both and preserve the review flag.
    if not full:
        return proposals([*selected, *focused])
    return selected


def _broad_order(detections, focus, width, height):
    """Break near ties among repeated classes without losing any category."""
    picked = proposals(detections)
    if not focus or len(picked) < MAX_INSTANCES or len(detections) <= MAX_INSTANCES:
        return picked
    # The highest-scoring representative of each existing class is protected.
    # Scores themselves are immutable. A centered subject gains at most five
    # points over an edge fragment and an explicit focus gains five more.
    first = {}
    for item in picked:
        first.setdefault(item["label"], item)

    def priority(item):
        x, y, w, h = item["bbox"]
        dx, dy = (x+w/2)/width - .5, (y+h/2)/height - .5
        return item["confidence"] + .05 * (item["label"] in focus) - .1 * (dx*dx + dy*dy)

    repeats = [item for item in detections if item["label"] in first]
    chosen = proposals([*first.values(), *sorted(repeats, key=priority, reverse=True)])
    return sorted(chosen, key=lambda d: d["confidence"], reverse=True)


def _box_iou(a, b):
    x, y, w, h = a["bbox"]
    s, t, u, v = b["bbox"]
    if min(w, h, u, v) <= 0:  # a subpixel proposal may have rounded to zero
        return 0.
    overlap = max(0, min(x+w, s+u)-max(x, s)) * max(0, min(y+h, t+v)-max(y, t))
    return overlap / (w*h + u*v - overlap)


def _recover_scale(raw, detector, labels, threshold, weak, selected, width, height):
    """Require an independent query on a different scale to accept a hint."""
    present = {d["label"] for d in selected}
    missing = [d for d in weak if d["label"] in labels and d["label"] not in present
               and d["confidence"] >= .8 * threshold and
               not any(_box_iou(d, item) >= .7 for item in selected)]
    # The second image is smaller. Spend that pass on a large feature or
    # an elongated one with a useful baseline, rather than shrinking a
    # cluster of small fragments. Keep the original query order and context.
    def visible(item):
        _, _, w, h = item["bbox"]
        return (w*h >= width*height/16 or
                (max(w, h) >= min(width, height)/8 and max(w, h) >= 2.5*min(w, h)))

    if not any(visible(d) for d in missing):
        return selected
    queries = list(dict.fromkeys(d["label"] for d in missing))[:3]
    if not queries:
        return selected
    for item in detector.compact_boxes(raw, queries, threshold):
        label = item["label"]
        if label not in queries or item["confidence"] < threshold:
            continue
        if not any(d["label"] == label and _box_iou(d, item) >= .7 for d in missing):
            continue
        if any(_box_iou(d, item) >= .7 for d in selected):
            continue
        # Bound the retry to one missing object. Keep the actual new score.
        return [*selected, dict(item, recovered=True)]
    return selected


def _replaceable_repeat(selected, focus, threshold):
    """Allow one marginal repeat to compete for crowded decoder slots."""
    seen = set()
    repeats = []
    for item in selected:
        label = item["label"]
        if label in seen and label not in focus and item["confidence"] < threshold + .1:
            repeats.append(item)
        seen.add(label)
    return min(repeats, key=lambda d: d["confidence"], default=None)


def _shore_candidates(selected, labels, width, height):
    """Find ambiguous foreground paths meeting the waterline, and low vegetation."""
    water = [d["bbox"] for d in selected if d["label"] == "water" and d["confidence"] >= .45]
    targets = {}
    for i, item in enumerate(selected):
        if item["confidence"] >= .5 or item.get("needsAnotherView"):
            continue
        x, y, w, h = item["bbox"]
        if (item["label"] == "path" and y+h >= .9*height and w >= .3*width and h >= .25*height
                and any(a <= x+w+.1*width and x <= a+c+.1*width and b <= y <= b+d+.1*height
                        for a, b, c, d in water)):
            targets[i] = ("paved ramp", "ramp")
        elif (item["label"] == "tree" and "bush" in labels and w >= 1.2*h and h <= .3*height
              and min(x, y, width-x-w, height-y-h) > .02*min(width, height)):
            targets[i] = ("low bush", "bush")
    return targets if any(name == "ramp" for _, name in targets.values()) else {}


def _contrast_shore(selected, targets, detections, focus):
    """Keep the original geometry. Only change a label with independent, local support."""
    revised = list(selected)
    for i, (phrase, label) in targets.items():
        if revised[i].get("needsAnotherView"):
            continue
        item = selected[i]
        matched = [d for d in detections if _box_iou(item, d) >= .8]
        best = max(matched, key=lambda d: d["confidence"], default=None)
        if (not best or best["label"] != phrase or best["confidence"] < max(.4, .9*item["confidence"])
                or any(d["label"] == label and _box_iou(item, d) > .65 for d in revised)):
            continue
        revised[i] = dict(item, label=label, confidence=best["confidence"])
        # The score came from a second query. Only a requested focus can
        # count as a focused hit; a nearby bush may be incidental evidence.
        if label in focus:
            revised[i]["focusLabel"] = label
        # The original label's weaker duplicate would otherwise bypass
        # same-class mask review after its primary gets a more specific name.
        for j, other in enumerate(revised):
            if (other["label"] == item["label"] and other["confidence"] < item["confidence"]
                    and _box_iou(item, other) >= .6):
                revised[j] = dict(other, needsAnotherView=True)
    return revised


def _prompt_boxes(raw, labels, threshold, detector, focus):
    recover = focus and isinstance(detector, KeyframeDetector) and .1 < threshold <= .5
    cutoff = max(.1, .8 * threshold) if recover else threshold
    query = labels
    if isinstance(detector, KeyframeDetector) and "coat rack" in labels and "freestanding coat rack" not in labels:
        query = ["freestanding coat rack" if label == "coat rack" else label for label in labels]
    width, height, scores, boxes, names = detector.detect(raw, query, cutoff, 0.25)
    if query is not labels:
        names = ["coat rack" if name == "freestanding coat rack" else name for name in names]
    strong, weak = [], []
    for score, box, name in zip(scores, boxes, names):
        (strong if score > threshold else weak).append((score, box, name))

    def shaped(rows):
        return shape_detections(*zip(*rows), width, height, len(rows)) if rows else []

    selected = _broad_order(shaped(strong), focus, width, height)
    repeat = _replaceable_repeat(selected, focus, threshold) if focus else None
    if not focus or (len(selected) == MAX_INSTANCES and repeat is None):
        return width, height, selected, []
    groups = []
    for label in focus:
        if recover:
            # A stable primary box with no other weak candidates needs no
            # repeated full-resolution query. Keep the recall pass for groups.
            if label == "coat rack":
                continue  # a separate compact check also contrasts nearby lamps
            if (label not in ("tree trunk", "rock", "railing")
                    and any(d["label"] == label and d["confidence"] >= .5 for d in selected)
                    and not any(name == label for _, _, name in weak)):
                continue
        targets = _shore_candidates(selected, labels, width, height) if recover and label == "ramp" else {}
        query = [label]
        if targets:
            # Contrast a launch slope with an ordinary path using the existing
            # focus pass. A generic "ramp" alone can also select the beach.
            query = ["paved ramp", "sloped path"]
            if any(name == "bush" for _, name in targets.values()):
                query.append("low bush")
        w, h, detections, _ = _prompt_boxes(raw, query, threshold, detector, ())
        if (w, h) != (width, height):
            raise ValueError("Focused detection dimensions changed")
        if targets:
            selected = _contrast_shore(selected, targets, detections, focus)
            repeat = _replaceable_repeat(selected, focus, threshold)
            continue
        # A near-identical box under another label usually gets suppressed
        # downstream. Let a distinct subject take the limited decoder slot.
        groups.append([dict(d, focusLabel=label) for d in detections
                       if d["label"] == label and not any(
                           other["label"] != label and _box_iou(other, d) > .9 for other in selected)])
        # With one remaining slot the first valid result wins round robin.
        if (repeat is None and len(selected) == MAX_INSTANCES - 1 and
                len(proposals(selected + groups[-1][:1])) == MAX_INSTANCES):
            break
    for row in zip_longest(*groups):
        for d in row:
            if d is None:
                continue
            if len(selected) < MAX_INSTANCES:
                selected = proposals([*selected, d])
            elif repeat is not None and d["confidence"] >= max(.5, repeat["confidence"] + .1):
                # Keep the best representative of every broad category. Check
                # duplicates before giving up a slot, including the donor.
                if any(_box_iou(d, other) > .65 for other in selected):
                    continue
                selected.remove(repeat)
                repeat = None
                selected.append(d)
        if len(selected) == MAX_INSTANCES and repeat is None:
            break
    hints = shaped(weak) if recover and len(selected) < MAX_INSTANCES else []
    return width, height, selected, hints


def region_mask(mask, region):
    """Require some support inside the crop, reject saturation and spill."""
    import numpy as np

    x, y, right, bottom = region
    inside = mask[y:bottom, x:right]
    area = np.count_nonzero(inside)
    if not area or area >= .9 * inside.size or area < .5 * np.count_nonzero(mask):
        return None
    # Only pixels inside this query's field of view have detector support.
    clipped = np.zeros_like(mask)
    clipped[y:bottom, x:right] = inside
    return clipped


def alternate_region_mask(prediction, processor, sizes, region):
    """Choose the most confident bounded alternative. Never accept a solid crop."""
    scores = prediction.iou_scores[0, 0].tolist()
    for j in sorted(range(len(scores)), key=lambda k: scores[k], reverse=True):
        if not .5 <= scores[j] <= 1:
            continue
        low_res = prediction.pred_masks[:, :, j:j+1].cpu()
        mask = processor.post_process_masks(low_res, sizes)[0][0, 0].numpy()
        clipped = region_mask(mask, region)
        if clipped is not None:
            return clipped, scores[j]
    return None, None


def visible_shelf(mask, kept):
    """Avoid claiming a small object's visible pixels as part of its rack."""
    import numpy as np

    area = np.count_nonzero(mask)
    visible = None
    for previous, packed in kept:
        # Leave large structures, other shelves and uncertain masks alone.
        score = previous["predictedIoU"]
        if (previous["label"] in (SHELVING, "shelf") or previous["review"]
                or score is None or not .5 <= score <= 1 or previous["areaPx"] > area/4):
            continue
        if visible is None:
            visible = np.packbits(mask)
        visible &= ~packed
    if visible is None:
        return mask
    return np.unpackbits(visible, count=mask.size).view(bool).reshape(mask.shape)


def repeats_mask(item, pixels, kept, *, focused=True):
    """Compare at native resolution. Keep nested parts, reject competing copies."""
    import numpy as np
    for previous, packed in kept:
        a, b = previous["areaPx"], item["areaPx"]
        # A focused crop can be a subset of an existing full-frame shelf.
        if focused and item["label"] == SHELVING and previous["label"] in (SHELVING, "shelf"):
            if np.count_nonzero(np.unpackbits(packed & pixels)) >= .8 * b:
                return True
        limit = .60 if previous["label"] == item["label"] else .85
        if min(a, b) < limit * max(a, b):
            continue
        intersect = np.count_nonzero(np.unpackbits(packed & pixels))
        if intersect >= limit * (a + b - intersect):
            return True
    return False


def _review_stool_fragments(kept):
    """Two proposals can cover one stool and just its legs or seat."""
    import numpy as np
    stools = [(i, p) for i, p in kept if i["label"] == "stool" and not i["review"]
              and i["predictedIoU"] is not None and .6 <= i["predictedIoU"] <= 1]
    stools.sort(key=lambda pair: -pair[0]["areaPx"])
    for j, (item, pixels) in enumerate(stools):
        area = item["areaPx"]
        for whole, mask in stools[:j]:
            if whole["review"] or not .4 * whole["areaPx"] <= area <= .7 * whole["areaPx"]:
                continue
            if np.count_nonzero(np.unpackbits(mask & pixels)) >= .85 * area:
                item["review"] = ["needs-another-view"]
                break


def review_broad_overlaps(kept):
    """Route copies from the same broad query to photo review, retaining their evidence."""
    active = []
    # Compare scores within the broad prompt only. Focused prompts and
    # second-scale retries have separate scores and suppression rules.
    for item, pixels in sorted(kept, key=lambda pair: pair[0]["detectorScore"], reverse=True):
        if item["review"] or "focusLabel" in item or "recoveredAtScale" in item:
            continue
        if repeats_mask(item, pixels, active, focused=False):
            item["review"] = ["needs-another-view"]
        elif item["predictedIoU"] is not None and .6 <= item["predictedIoU"] <= 1:
            active.append((item, pixels))


def grounded(raw, labels, threshold, detector, processor, model, device, *, record_proposal=False, focus=(),
             embeddings=None):
    boxes = detect_boxes(raw, labels, threshold, detector, focus)
    return segment_boxes(raw, boxes, processor, model, device, record_proposal=record_proposal,
                         embeddings=embeddings)


def _slender_mask(mask, score, alternative, quality):
    """Only refine an existing subject. Reject mergers, fragments and runaway edges."""
    import numpy as np
    if not (.8 <= score < quality <= 1):
        return mask, score
    area = np.count_nonzero(mask)
    shared = np.count_nonzero(mask & alternative)
    total = np.count_nonzero(alternative)
    if area and shared >= .95 * area and total <= 1.20 * shared:
        return alternative, quality
    return mask, score


def _slender_prompts(selected, width, height):
    """Use one cached SAM decode for at most three long, narrow subjects."""
    rows = []
    for i, item in enumerate(selected):
        if "region" in item or item.get("recovered"):
            continue
        _, _, w, h = item["bbox"]
        if min(w, h) > 0 and max(w, h) >= max(min(width, height) * .5, 6 * min(w, h)):
            rows.append(i)
    return rows[:3]


def _branch_prompt(item, score, width, height):
    """A long branch may include more canopy than wood in its detector rectangle."""
    if (item["label"] not in ("branch", "tree branch") or item.get("recovered")
            or "region" in item or not .4 <= score < .7):
        return False
    _, _, w, h = item["bbox"]
    return min(w, h) > 0 and max(w, h) >= max(.4 * min(width, height), 3 * min(w, h))


def _branch_mask(mask, score, alternative, quality):
    """Allow a tighter outline only when it improves the score and follows the same limb."""
    import numpy as np
    if not score < quality <= 1:
        return mask, score
    area = np.count_nonzero(mask)
    total = np.count_nonzero(alternative)
    common = mask & alternative
    if not (area and .4 * area <= total < area and np.count_nonzero(common) >= .5 * total):
        return mask, score
    # An inset query can latch onto a twig at just one end. Require the
    # tighter result to cover most of the original long axis.
    spans = [np.count_nonzero(mask.any(axis=k)) for k in (0, 1)]
    axis = 0 if spans[0] >= spans[1] else 1
    if np.count_nonzero(common.any(axis=axis)) >= .65 * spans[axis]:
        return alternative, quality
    return mask, score


def _stem_gap(image, item, mask):
    """Find a persistent backlit gap with mask support on both sides."""
    import numpy as np
    if item['label'] != 'tree trunk' or item.get('recovered') or 'region' in item:
        return None
    x, y, w, h = map(round, item['bbox'])
    if min(x, y) < 0:
        return None
    w, h = min(w, image.width-x), min(h, image.height-y)
    if w < 32 or h < max(w*4, .55*image.height):
        return None
    gray = np.asarray(image.crop((x, y, x+w, y+h)).convert('L'), dtype=np.int16)
    support = mask[y:y+h, x:x+w]
    r = int(.15*w)
    lo, hi = w//2-r, w//2+r
    sides = np.maximum(gray[:, lo-r:hi-r], gray[:, lo+r:hi+r])
    gap = (gray[:, lo:hi]-sides > 35) & support[:, lo-r:hi-r] & support[:, lo+r:hi+r]
    # Use sustained evidence over a fifth of the trunk, not a bright speck.
    n = h//5
    votes = gap[:4*n].reshape(4, n, -1).sum(axis=1)
    band, col = np.unravel_index(votes.argmax(), votes.shape)
    if votes[band, col] < .75*n:
        return None
    return x, y, w, h, lo+int(col), gap, lo


def _separate_stems(mask, proposals, scores, seam):
    """Preserve two visible stems only when both prompts independently support each base."""
    import numpy as np
    if not all(.6 <= q <= 1 for q in scores):
        return None
    x, y, w, h, cut, gap, lo = seam
    a, b = proposals
    roi = np.s_[y:y+h, x:x+w]
    src, l, r = mask[roi], a[roi], b[roi]
    if np.count_nonzero(src & (l | r)) < .9 * np.count_nonzero(src):
        return None
    # A fork, a duplicate or a sliver of one trunk is not another stem.
    for left, right, side in ((l, r, slice(0, cut)), (r, l, slice(cut, w))):
        unique = (src & left & ~right)[:, side]
        strong = unique.sum(axis=1) >= .1*w
        if strong.sum() < .55*h or strong[-h//4:].sum() < .12*h:
            return None
    output = []
    for candidate, side in ((l, slice(0, cut)), (r, slice(cut, w))):
        part = np.zeros_like(mask)
        crop = part[roi]
        crop[:, side] = (candidate & src)[:, side]
        crop[:, lo:lo+gap.shape[1]][gap] = False
        output.append(part)
    return output


class PhotoEmbeddings:
    """Short-lived feature reuse within one focused job, model and device."""
    def __init__(self, budget=96 * 1024**2):
        self.remaining = budget
        self._features = {}

    def get(self, digest):
        return self._features.get(digest)

    def remember(self, digest, features):
        # Bound the backing storage, including views into a larger tensor.
        if digest not in self._features and features:
            size = sum(t.untyped_storage().nbytes() for t in features)
            if 0 < size <= self.remaining:
                self._features[digest] = features
                self.remaining -= size


def segment_boxes(raw, boxes, processor, model, device, *, record_proposal=False, embeddings=None):
    import numpy as np
    import torch
    from PIL import Image

    width, height, selected = boxes
    instances = []
    if selected:
        kept = []
        prompts = [[x, y, x+w, y+h] for x, y, w, h in (item["bbox"] for item in selected)]
        with Image.open(io.BytesIO(raw)) as image, torch.inference_mode():
            digest = hashlib.sha256(raw).digest() if embeddings is not None else None
            saved = embeddings.get(digest) if embeddings is not None else None
            if saved is None:
                inputs = processor(images=image.convert("RGB"), input_boxes=[prompts], return_tensors="pt")
            else:
                inputs = processor(original_sizes=[[image.height, image.width]], input_boxes=[prompts],
                                   return_tensors="pt")
            sizes = inputs.pop("original_sizes")
            model_inputs = inputs.to(device)
            if saved is not None:
                model_inputs["image_embeddings"] = saved
            output = model(**model_inputs, multimask_output=False)
            if saved is None and embeddings is not None:
                embeddings.remember(digest, output.image_embeddings)
            # One embedding for all boxes. Copy the bounded low-resolution
            # predictions once and expand one mask at a time at full resolution.
            masks = output.pred_masks.cpu()
            scores = output.iou_scores[0, :, 0].tolist()
            narrow = [i for i in _slender_prompts(selected, width, height) if .8 <= scores[i] < 1]
            branch = next((i for i, d in enumerate(selected)
                           if _branch_prompt(d, scores[i], width, height)), None)
            refine = narrow + ([branch] if branch is not None else [])
            if refine:
                queries = inputs.input_boxes[:, refine]
                if branch is not None:
                    # These are SAM coordinates. Advanced indexing produced
                    # a copy, so the original prompts stay intact for retries.
                    inset = (queries[:, -1, 2:] - queries[:, -1, :2]) * .1
                    queries[:, -1, :2] += inset
                    queries[:, -1, 2:] -= inset
                detail = model(image_embeddings=output.image_embeddings,
                               input_boxes=queries,
                               multimask_output=True)
                detail_scores = detail.iou_scores[0].tolist()
            split_attempted = False
            for i, item in enumerate(selected):
                mask = processor.post_process_masks(masks[:, i:i+1], sizes)[0][0, 0]
                bitmap = mask.numpy()
                if i in refine:
                    j = refine.index(i)
                    best = max(range(len(detail_scores[j])), key=detail_scores[j].__getitem__)
                    quality = detail_scores[j][best]
                    if scores[i] < quality <= 1:
                        low = detail.pred_masks[:, j:j+1, best:best+1].cpu()
                        alt = processor.post_process_masks(low, sizes)[0][0, 0].numpy()
                        pick = _branch_mask if i == branch else _slender_mask
                        bitmap, scores[i] = pick(bitmap, scores[i], alt, quality)
                if "region" in item:
                    # Require the same support from the first shelf mask as
                    # from a retry, even when it happens to fit in the crop.
                    weak_shelf = item.get("focusLabel") == SHELVING and not .5 <= scores[i] <= 1
                    bitmap = None if weak_shelf else region_mask(bitmap, item["region"])
                    if bitmap is None:
                        # Reuse SAM's image features. Ask for alternatives for
                        # this single ambiguous box, never the whole prompt set.
                        alternatives = model(image_embeddings=output.image_embeddings,
                                             input_boxes=inputs.input_boxes[:, i:i+1],
                                             multimask_output=True)
                        bitmap, scores[i] = alternate_region_mask(alternatives, processor, sizes, item["region"])
                        if bitmap is None:
                            continue
                    if item.get("focusLabel") == SHELVING:
                        bitmap = visible_shelf(bitmap, kept)
                if item.get("recovered") and not .6 <= scores[i] <= 1:
                    continue
                # At most one extra pair of prompts per frame. Preserve all
                # earlier detections and never exceed the instance limit.
                if (not split_attempted and len(selected) < MAX_INSTANCES and scores[i] >= .75
                        and item['label'] == 'tree trunk'):
                    gap = _stem_gap(image, item, bitmap)
                    if gap is not None and not any(
                            j != i and other['label'] == item['label'] and _box_iou(other, item) > .25
                            for j, other in enumerate(selected)):
                        split_attempted = True
                        boxes = inputs.input_boxes[:, [i, i]]
                        width_sam = boxes[0, 0, 2] - boxes[0, 0, 0]
                        boxes[0, 0, 2] -= .52 * width_sam
                        boxes[0, 1, 0] += .52 * width_sam
                        pair = model(image_embeddings=output.image_embeddings, input_boxes=boxes,
                                     multimask_output=False)
                        quality = pair.iou_scores[0, :, 0].tolist()
                        masks2 = processor.post_process_masks(pair.pred_masks.cpu(), sizes)[0][:, 0].numpy()
                        parts = _separate_stems(bitmap, masks2, quality, gap)
                        if parts is not None:
                            encoded = [(encode_instance(item, part, q), np.packbits(part))
                                       for part, q in zip(parts, quality)]
                            if all(obj and not obj['review'] and not repeats_mask(obj, bits, kept)
                                   for obj, bits in encoded):
                                for obj, bits in encoded:
                                    if 'focusLabel' in item:
                                        obj['focusLabel'] = item['focusLabel']
                                    if record_proposal:
                                        obj['detectorBoxPxXYWH'] = item['bbox']
                                    instances.append(obj)
                                    kept.append((obj, bits))
                                continue
                instance = encode_instance(item, bitmap, scores[i])
                if instance:
                    if len(selected) > 1:
                        pixels = np.packbits(bitmap)
                        if ("focusLabel" in item or item.get("recovered")) and repeats_mask(instance, pixels, kept):
                            continue
                        kept.append((instance, pixels))
                    if item.get("recovered"):
                        instance["recoveredAtScale"] = 448
                    if "focusLabel" in item:
                        instance["focusLabel"] = item["focusLabel"]
                    if record_proposal:
                        instance["detectorBoxPxXYWH"] = item["bbox"]
                    instances.append(instance)
        review_broad_overlaps(kept)
        _review_stool_fragments(kept)
    return width, height, instances


def read_frame(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 32 * 1024 * 1024:
        raise ValueError("Expected a regular keyframe of at most 32 MiB")
    return path.read_bytes()


def strong_broad(instances, focus):
    """Only detections from the broad pass can provide the repeated-label signal."""
    return bool(focus) and set(focus) <= {
        item["label"] for item in instances if item.get("review") == [] and
        "focusLabel" not in item and .5 <= item["detectorScore"] <= 1
    }


def _repeat_camera(first, second):
    # A position close by after a reset or looking in a new direction is a new view.
    if first is None or any(first[k] != second[k] for k in ("epoch", "arRunId", "intrinsics", "scaleMode")):
        return False
    a, b = first["pose"], second["pose"]
    if not math.dist([a["position"][k] for k in "xyz"], [b["position"][k] for k in "xyz"]) <= .20:
        return False
    q = [[p["rotation"][k] for k in "xyzw"] for p in (a, b)]
    norms = [math.hypot(*v) for v in q]
    return (all(.99 <= n <= 1.01 for n in norms) and
            abs(sum(x*y for x, y in zip(*q))) >= math.prod(norms) * math.cos(math.radians(12)/2))


def _supported_broad(folder, name, focus, old, rows):
    row, record_hash = rows[name]
    frame = old[name]
    items = frame["instances"]
    if not strong_broad(items, focus):
        return
    # Protect unresolved regions even if every requested class has one strong hit.
    if any(m.get("review") != [] or not 24 <= m.get("depthSamples", 0) <= 320000 or
           not .5 <= m.get("depthCoverage", 0) <= 1 for m in items):
        return
    if (frame.get("recordSha256") != record_hash or frame["sha256"] != row["imageSha256"] or
            frame["depthSha256"] != row["depthSha256"] or not row["arRunId"] or row.get("poseUnavailable") or
            not isinstance(row["epoch"], int) or row["epoch"] < 0 or
            row["scaleMode"] not in ("webxr-metric", "native-metric") or not row["intrinsics"]):
        return
    # Paths come from this job, never from an old mask result or the log.
    depth = row["depth"]["file"]
    if depth not in (name.removesuffix(".jpg")+".depth", name.removesuffix(".jpg")+".sensor-depth.png"):
        return
    if (hashlib.sha256(read_frame(folder / name)).hexdigest() != frame["sha256"] or
            hashlib.sha256(read_frame(folder / depth)).hexdigest() != frame["depthSha256"]):
        return
    return row


def focus_queue(args, labels):
    """Stable partition within a single saved job. Every frame remains pending.

    Use only a compatible broad result from this session. A faulty or missing
    hint must never block inference, skip a frame or supply any output masks.
    """
    from mask_geometry import records
    folder = args.session_dir
    fallback = (list(range(len(args.frame))), [])
    invalid = (OSError, ValueError, TypeError, AttributeError, KeyError, OverflowError, RecursionError)
    try:
        prior = json.loads(read_frame(folder / "grounded-sam2.json"))
        if (not args.scan_id or prior["scanId"] != args.scan_id or prior["sessionId"] != folder.name or
                prior["schemaVersion"] != 1 or prior["engine"] != "grounded-sam2" or prior.get("focusLabels") or
                prior["threshold"] != args.threshold or prior["labels"] != labels or
                any(prior["models"].get(repo) != version for repo, version in REVISIONS.items()) or
                len(prior["frames"]) > 16):
            return fallback
        old = {frame["file"]: frame for frame in prior["frames"]}
        if len(old) != len(prior["frames"]):
            return fallback
        rows = records(folder)
    except invalid:
        return fallback
    priority, later = [], []
    previous = None
    for index, name in enumerate(args.frame):
        try:
            row = _supported_broad(folder, name, args.focus, old, rows)
            if row and _repeat_camera(previous, row):
                # The saved job owns these entries until publication. Its retries
                # reproduce the same keys and retain a stable 1/8 audit sample.
                key = hashlib.sha256(json.dumps([
                    "full-frame-v1", args.scan_id, folder.name, name, row["imageSha256"], rows[name][1],
                    REVISIONS, labels, args.focus, args.threshold, extra.REVISIONS[extra.BIO] if args.bioclip else None,
                    args.species,
                ], sort_keys=True, allow_nan=False).encode()).hexdigest()
                if int(key[:2], 16) % 8:
                    later.append({"index": index, "key": key})
                    previous = row
                    continue
        except invalid:
            row = None
        priority.append(index)
        previous = row
    return priority + [entry["index"] for entry in later], later


def detect_batch(paths, detector, labels, threshold, focus=(), *, recovery=None):
    """Keep only bounded, native Python proposals between GPU stages."""
    results = []
    for path in paths:
        started = time.monotonic()
        raw = read_frame(path)
        boxes = detect_boxes(raw, labels, threshold, detector, focus)
        if recovery is not None:
            # CUDA frees DINO before loading SAM. Mask review may change
            # the context, so only reuse an exact query match later.
            from mask_recovery import (_central_rock, _ground_crop, detail_crops, inspect_crop, retry_queries,
                                       staged_foliage_crops, terrain_crop, towel_query)
            query = retry_queries(labels, boxes[2]) or towel_query(labels, boxes[2], *boxes[:2])
            if query:
                recovery[path.name] = (query, detector.compact_boxes(raw, list(query), threshold))
            terrain = terrain_crop(labels, boxes[2], *boxes[:2])
            crops = staged_foliage_crops(labels, boxes[2], *boxes[:2])
            crops.extend(detail_crops(labels, boxes[2], *boxes[:2], staged=True))
            crops.extend(_ground_crop(labels, boxes[2], *boxes[:2], staged=True))
            central = _central_rock(labels, boxes[2], *boxes[:2])
            if central:
                crops.append(central)
            if terrain:
                crops.insert(0, terrain)
            recovery[("detail", path.name)] = [
                (crop, inspect_crop(raw, crop, detector, threshold)) for crop in crops]
        results.append((hashlib.sha256(raw).hexdigest(), boxes, time.monotonic() - started))
    return results


def staged_detail(recovery, file, region):
    """Never reuse a different crop, even if it requested the same category."""
    for original, checks in recovery.get(("detail", file), ()):
        if original == region:
            return checks
    return []


def segment(path, run, suggest, combine=None, prepared=None):
    started = time.monotonic()
    raw = read_frame(path)
    digest = hashlib.sha256(raw).hexdigest()
    if prepared is None:
        width, height, instances = run(raw)
    else:
        original, boxes, elapsed = prepared
        if digest != original:
            raise ValueError("Keyframe changed between detection and segmentation")
        started -= elapsed
        width, height, instances = run(raw, boxes)
    frame = {"file": path.name, "sha256": digest,
             "width": width, "height": height, "instances": instances, "elapsedMs": 0}
    if combine:
        combine(frame)
    if suggest:
        suggest(raw, frame["instances"])
    frame["elapsedMs"] += round((time.monotonic() - started) * 1000)
    return frame


def main():
    exit_with_parent("grounded-sam2")
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
    if sys.argv[1:] in (["--install"], ["--install-sam2"]):
        checkpoints(install=True, sam_only=sys.argv[1] == "--install-sam2")
        print("Cached the requested checkpoints")
        return 0
    os.environ["HF_HUB_OFFLINE"] = "1"
    parser = argparse.ArgumentParser()
    parser.add_argument("--session-dir", type=Path, required=True)
    parser.add_argument("--frame", action="append", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--prompt", required=True)
    parser.add_argument("--threshold", type=float, required=True)
    parser.add_argument("--device", default="auto")
    parser.add_argument("--engine", choices=["grounded-sam2", "room-crosscheck", *extra.MASK_ENGINES, *yolo_masks.ENGINES, "megadetector-sam2"], default="grounded-sam2")
    parser.add_argument("--bioclip", action="store_true")
    parser.add_argument("--species", action="store_true")
    parser.add_argument("--focus", action="append", default=[])
    parser.add_argument("--prioritize-focus", action="store_true")
    parser.add_argument("--recover-focus", action="store_true")
    parser.add_argument("--scan-id")
    parser.add_argument("--evidence-only", action="store_true")
    parser.add_argument("--raw-masks", action="store_true", help="Return only 2D evidence for local fusion")
    parser.add_argument("--rf-evidence", type=Path)
    args = parser.parse_args()
    if len(args.frame) > 16 or any(not re.fullmatch(r"kf-[0-9]+\.(?:jpe?g|png)", f, re.I) for f in args.frame):
        parser.error("Expected up to 16 keyframe names")
    labels = parse_labels(args.prompt)
    if args.species and not args.bioclip:
        parser.error("Species comparison requires BioCLIP")
    if args.focus and (args.engine != "grounded-sam2" or len(labels) < 2 or len(args.focus) > 2 or
                       len(set(args.focus)) != len(args.focus) or any(name not in labels for name in args.focus)):
        parser.error("Choose one or two distinct focus labels from a multi-label Grounded SAM 2 prompt")
    if args.prioritize_focus and (not args.focus or not args.scan_id or args.raw_masks or args.evidence_only):
        parser.error("Focus priority requires a saved, focused mask job")
    if args.recover_focus and (not args.focus or args.bioclip):
        parser.error("Focus recovery requires a Grounded SAM 2 focus job without BioCLIP")
    cross = args.engine == "room-crosscheck"
    if cross != bool(args.rf_evidence) or (args.evidence_only and (args.engine != "rf-detr-seg-small" or labels or args.bioclip)):
        parser.error("Expected a paired RF-DETR Small and Grounded SAM 2 job")
    wildlife = args.engine == "megadetector-sam2"
    if wildlife:
        if labels and labels != ["animal"]:
            parser.error("MegaDetector supports animal sightings only")
        labels = ["animal"]
    if len(labels) > 16 or (not labels and (cross or args.engine == "grounded-sam2")) or not 0.1 <= args.threshold <= 1:
        parser.error("Expected 1 to 16 labels and a threshold between 0.1 and 1")

    if args.engine in yolo_masks.ENGINES:
        return infer(args, labels, None, None)
    import torch
    from _torch_device import resolve_mask_device
    try:
        chosen = resolve_mask_device(torch, args.device)
    except ValueError as exc:
        parser.error(str(exc))
    return with_memory_retry(torch, chosen, args.engine,
                             lambda target: infer(args, labels, target, torch))


def with_memory_retry(torch, chosen, engine, infer_batch):
    """Only auto may move a job off a selected accelerator. Retry the complete batch once."""
    if not (chosen.is_cuda and chosen.requested == "auto" and engine in ("grounded-sam2", "room-crosscheck")):
        return infer_batch(chosen)
    try:
        return infer_batch(chosen)
    except (torch.cuda.OutOfMemoryError, RequestError) as exc:
        # The detector translates an allocator failure to HTTP 503 with "from None".
        # Check the original exception so a malformed photo or busy model never retries.
        if isinstance(exc, RequestError) and not (
                exc.status == 503 and isinstance(exc.__context__, torch.cuda.OutOfMemoryError)):
            raise
    print("GPU memory exhausted, retrying mask batch on CPU", file=sys.stderr, flush=True)
    # Outside the except block so the traceback cannot hold the model or intermediate tensors.
    from _torch_device import resolve_mask_device
    gc.collect()
    torch.cuda.empty_cache()
    return infer_batch(resolve_mask_device(torch, "cpu"))


def _configure_registration(cv2, count):
    """Reserve parallelism for independent views in this worker subprocess."""
    # Zero disables OpenCV parallel regions. Apple's GCD backend can still
    # report the full core count after setNumThreads(1).
    if count > 1 and "OPENCV_FOR_THREADS_NUM" not in os.environ:
        cv2.setNumThreads(0)


def infer(args, labels, chosen, torch):
    from mask_geometry import lift
    order, later = focus_queue(args, labels) if args.prioritize_focus else (list(range(len(args.frame))), [])
    cross = args.engine == "room-crosscheck"
    wildlife = args.engine == "megadetector-sam2"
    if cross:
        import room_crosscheck as room
        evidence = room.read_evidence(args.rf_evidence, args, MAX_OUTPUT)
    prepared = None
    recovery = {} if getattr(args, "recover_focus", False) else None
    embeddings = PhotoEmbeddings() if recovery is not None else None
    if args.engine in yolo_masks.ENGINES:
        run, provider, revisions = yolo_masks.load(args.engine, args.device, labels, args.threshold, encode_instance, MAX_INSTANCES)
        device_label = f"ONNX Runtime ({provider}, fp32)"
        device = "cpu"  # Optional BioCLIP is separate from the ONNX execution provider.
    else:
        device = chosen.device
        device_label = f"{device} ({chosen.vendor}, fp32)"
    if args.engine in extra.MASK_ENGINES:
        repo = extra.MASK_ENGINES[args.engine]
        run = extra.fixed_segmenter(repo, device, labels, args.threshold, encode_instance, MAX_INSTANCES)
        revisions = {repo: extra.REVISIONS[repo]}
    elif args.engine not in yolo_masks.ENGINES:
        from huggingface_hub.errors import LocalEntryNotFoundError
        try:
            paths = checkpoints(sam_only=wildlife)
        except LocalEntryNotFoundError:
            setup = "setup:megadetector" if wildlife else "setup:grounded-sam2"
            print(f"Missing local model files. Run npm run {setup}.", file=sys.stderr)
            return 78

        sam_path = paths[-1]
        if wildlife:
            import megadetector as md
            detector = md.AnimalDetector(chosen)
            device_label = "MegaDetector CPU, SAM 2 " + device_label
            revisions = {md.MODEL: md.MODEL_SHA256, SAM: REVISIONS[SAM]}
        else:
            detector = KeyframeDetector(paths[0], device, whole_phrases=True)
            if detector.device != device:
                raise RuntimeError("Grounding DINO lost the selected mask device")
            if chosen.use_autocast_fp16():
                device_label = f"Grounding DINO {detector.device_label}, SAM 2 {device_label}"
            revisions = dict(REVISIONS)
            if chosen.is_cuda:
                # A shared GPU may only have room for one model. Detect every frame first
                # and release DINO before loading SAM. Never cache the full JPEG batch.
                prepared = detect_batch((args.session_dir / args.frame[i] for i in order),
                                        detector, labels, args.threshold, args.focus, recovery=recovery)
                del detector
                gc.collect()
                torch.cuda.empty_cache()
        processor, model = load_sam2_image(sam_path, device)
        if prepared is not None:
            def run(raw, boxes):
                return segment_boxes(raw, boxes, processor, model, device, embeddings=embeddings)
        else:
            def run(raw):
                return grounded(raw, labels, args.threshold, detector, processor, model, device,
                                record_proposal=wildlife, focus=args.focus, embeddings=embeddings)

    if cross:
        revisions.update(evidence["models"])
        device_label = f'RF-DETR Small {evidence["device"]}, Grounded SAM 2 {device_label}'
    suggest = None
    if args.bioclip:
        try:
            suggest = extra.bioclip(device, min_side=64 if wildlife else 20, species=args.species)
        except ModuleNotFoundError:
            return 78
        revisions[extra.BIO] = extra.REVISIONS[extra.BIO]
    data = {"schemaVersion": 1, "models": revisions, "device": device_label, "engine": args.engine,
            "scanId": args.scan_id, "sessionId": args.session_dir.name,
            "labels": labels, "threshold": args.threshold, "maxInstancesPerFrame": MAX_INSTANCES,
            "frames": [None] * len(args.frame)}
    if args.focus:
        data["focusLabels"] = args.focus
    size = 0
    for slot, index in enumerate(order):
        file = args.frame[index]
        combine = (lambda frame: room.combine(frame, evidence["frames"][index], MAX_INSTANCES)) if cross else None
        frame = segment(args.session_dir / file, run, suggest, combine,
                        None if prepared is None else prepared[slot])
        size += len(json.dumps(frame, allow_nan=False))
        if size > MAX_OUTPUT - 4096:
            raise ValueError("Mask output exceeds 32 MiB. Request fewer frames or labels.")
        data["frames"][index] = frame
        print(f"{file}: {len(frame['instances'])} instances ({frame['elapsedMs']} ms)", file=sys.stderr, flush=True)
    if args.prioritize_focus:
        data["focusSchedule"] = {"order": order, "drained": later}
    if recovery is not None:
        import mask_recovery
        try:
            import cv2
            _configure_registration(cv2, len(data["frames"]))
        except ImportError:
            cv2 = None
        data["focusRecovery"] = {"registeredPrompts": cv2 is not None}

        def contrast(raw, file, queries):
            if prepared is not None:
                original, checks = recovery.get(file, (None, []))
                return checks if original == queries else []
            return detector.compact_boxes(raw, list(queries), args.threshold)

        def refine(raw, boxes):
            return segment_boxes(raw, boxes, processor, model, device, embeddings=embeddings)

        def detail(raw, file, region):
            if prepared is not None:
                return staged_detail(recovery, file, region)
            return mask_recovery.inspect_crop(raw, region, detector, args.threshold)

        mask_recovery.revisit(data["frames"], lambda name: read_frame(args.session_dir / name), contrast, refine,
                              labels, args.focus, args.threshold, MAX_INSTANCES, cv2=cv2,
                              detail=detail, encode=encode_instance)
        if len(json.dumps(data, allow_nan=False)) > MAX_OUTPUT - 4096:
            raise ValueError("Mask output exceeds 32 MiB. Request fewer frames or labels.")
    if not (args.evidence_only or args.raw_masks):
        data["objects"] = lift(args.session_dir, data["frames"], single_frame=wildlife,
                               review_groups=room.review_groups if cross else None)
    args.out.write_text(json.dumps(data, allow_nan=False), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
