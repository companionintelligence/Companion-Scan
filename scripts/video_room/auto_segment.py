"""Offline, review-only furniture suggestions for a single video-room model."""
from pathlib import Path

import cv2
import numpy as np

from .frames import _read
from .scene import _glb, require, MAX_NODES
from .segment import (anchors, camera, group, load, locate, raster, MAX_BYTES,
                      _digest, _read_file, TooManyParts)


# Match server/nanodet.ts and the native class table. Only map classes with
# an equivalent in the room editor. Never promote a runner-up (e.g. a person).
MODEL_HASH = '4b82da9944b88577175ee23a459dce2e26e6e4be573def65b1055dc2d9720186'
CATEGORIES = {45: 'Bowl', 56: 'Chair', 57: 'Sofa', 60: 'Table', 68: 'Microwave',
              69: 'Oven', 71: 'Sink', 72: 'Refrigerator'}
SIDE = 416


class NoSuggestions(ValueError):
    """Safe CLI guidance, with aggregate counts and no source identifiers."""


def detector():
    path = Path(__file__).resolve().parents[2]/'meta/app/src/main/assets/nanodet.onnx'
    raw = _read_file(path, 5*1024**2)
    require(_digest(raw) == MODEL_HASH, 'Expected the bundled NanoDet-Plus 416 model.')
    return cv2.dnn.readNetFromONNX(np.frombuffer(raw, np.uint8))


def _overlap(a, b):
    w, h = np.maximum(0, np.minimum(a[2:], b[2:])-np.maximum(a[:2], b[:2]))
    return w*h > .5*(np.prod(a[2:]-a[:2])+np.prod(b[2:]-b[:2])-w*h)


def decode(outputs, w, h, x, y):
    layers = {a.shape: a[0] for a in outputs}
    candidates = []
    for stride in (8, 16, 32):
        side = SIDE//stride
        scores, distances = [layers[1, side**2, channels] for channels in (80, 32)]
        for i in np.flatnonzero(scores.max(1) > np.float32(.38)):
            best = scores[i].argmax()
            if best not in CATEGORIES or scores[i, best] > 1:
                continue
            # Four independent eight-bin edge distributions, in stride units.
            logits = distances[i].reshape(4, 8)
            weights = np.exp(logits-logits.max(1, keepdims=True))
            edges = (weights @ np.arange(8))/weights.sum(1)*stride
            cx = i % side*stride+(stride-1)/2-x
            cy = i // side*stride+(stride-1)/2-y
            box = np.clip(([cx, cy, cx, cy] + edges*[-1, -1, 1, 1])/[w, h, w, h], 0, 1)
            if np.all(box[:2] < box[2:]):
                candidates.append((CATEGORIES[best], box, scores[i, best]))
    kept = []
    for label, box, _ in sorted(candidates, key=lambda row: -row[2]):
        if not any(label == prev and _overlap(box, prev_box) for prev, prev_box in kept):
            kept.append((label, box))
        if len(kept) == 8:
            break
    return kept


def detect(net, image):
    height, width = image.shape[:2]
    w, h = [max(1, n*SIDE//max(width, height)) for n in (width, height)]
    x, y = (SIDE-w)//2, (SIDE-h)//2
    data = np.zeros((SIDE, SIDE, 3), np.float32)
    data[y:y+h, x:x+w] = cv2.resize(image, (w, h), interpolation=cv2.INTER_AREA)
    data -= [103.53, 116.28, 123.675]
    data /= [57.375, 57.12, 58.395]
    net.setInput(cv2.dnn.blobFromImage(data))
    return decode(net.forward(net.getUnconnectedOutLayersNames()), w, h, x, y)


def foreground(image, boxes):
    """Trim the background with GrabCut. Ambiguous overlaps never vote."""
    h, w = image.shape[:2]
    sh, sw = [round(n*SIDE/max(w, h)) for n in (h, w)]
    small = cv2.resize(image, (sw, sh), interpolation=cv2.INTER_AREA)
    labels = np.zeros((sh, sw), np.int16)
    for code, (_, box) in enumerate(boxes, 1):
        x, y, right, bottom = np.rint(box * [sw, sh, sw, sh]).astype(int)
        area = (right-x)*(bottom-y)
        if min(right-x, bottom-y) < 10 or area > .9*sw*sh:
            continue
        mask = np.zeros_like(labels, np.uint8)
        rect = tuple(map(int, (x, y, right-x, bottom-y)))
        cv2.grabCut(small, mask, rect, None, None, 2, cv2.GC_INIT_WITH_RECT)
        inside = (mask == cv2.GC_PR_FGD) | (mask == cv2.GC_FGD)
        if inside.sum() >= .1*area:
            labels[inside] = np.where(labels[inside] == 0, code, -1)
    return cv2.resize(labels, (w, h), interpolation=cv2.INTER_NEAREST)


def observations(image, rendered, boxes, count):
    """Test only visible fragments that agree with the appearance in the GLB."""
    rgb, owner = rendered
    labels = foreground(image, boxes)
    difference = cv2.absdiff(cv2.blur(image, (5, 5)), cv2.blur(rgb, (5, 5)))
    valid = owner >= 0
    sizes = np.bincount(owner[valid], minlength=count)
    valid &= difference.mean(2) <= 50
    seen = []
    for code, (label, _) in enumerate(boxes, 1):
        hits = np.bincount(owner[valid & (labels == code)], minlength=count)
        ids = np.flatnonzero((hits >= 3) & (hits >= .65*sizes))
        if len(ids) >= 3:
            seen.append((label, set(ids)))
    return seen


def associate(frames, count):
    """Associate by shared mesh support. Never combine two masks in one view."""
    tracks = []
    votes = np.zeros((len(frames), count), np.int16)
    for frame, observations_in_view in enumerate(frames):
        for label, ids in sorted(observations_in_view, key=lambda item: -len(item[1])):
            candidates = []
            for i, (name, history) in enumerate(tracks):
                if name != label or frame in history:
                    continue
                # Require a match to an actual observation, not the accumulated
                # union of a chain of barely touching detections.
                best = 0
                for other in history.values():
                    shared = len(ids & other)
                    if shared >= 3 and shared >= .4*min(len(ids), len(other)):
                        best = max(best, shared/(len(ids)+len(other)-shared))
                if best >= .12:
                    candidates.append((best, i))
            candidates.sort(reverse=True)
            if candidates and (len(candidates) == 1 or candidates[0][0] > 1.2*candidates[1][0]):
                index = candidates[0][1]
            else:
                index = len(tracks)
                tracks.append((label, {}))
            tracks[index][1][frame] = ids
            votes[frame, list(ids)] = index+1
    # Retain single-view votes too. A contradictory observation must veto
    # assignment even if that object is never recognized again.
    parts = [dict(label=label, editable=False) for label, _ in tracks]
    return parts, votes


def auto_segment(raw, files):
    mesh, view, _ = load(raw)
    pose, size = camera(view)
    reference = anchors(mesh, pose, raster(mesh, pose, size))
    net = detector()
    poses, frames, seen = [], [], set()
    detected = 0
    samples = np.linspace(0, len(files)-1, min(16, len(files)), dtype=int)
    for index in samples:
        image = _read(files[index])
        if abs(image.shape[1]/image.shape[0]/view['aspect']-1) >= .01:
            continue
        image = cv2.resize(image, size, interpolation=cv2.INTER_AREA)
        digest = _digest(image.tobytes())
        if digest in seen:
            continue
        seen.add(digest)
        fit = locate(reference, image, pose['K'])
        if fit is None:
            continue
        poses.append(fit[0])
        boxes = detect(net, image)
        detected += len(boxes)
        frames.append(observations(image, raster(mesh, fit[0], size), boxes, len(mesh[0]))
                      if boxes else [])
    status = f'Registered {len(poses)} of {len(samples)} samples.'
    if len(poses) < 2:
        raise NoSuggestions(f'{status} Need two different camera views. Try sharp, overlapping frames.')
    if not detected:
        raise NoSuggestions(f'{status} No supported furniture detected. Outline items with --seeds.')
    parts, votes = associate(frames, len(mesh[0]))
    try:
        entries, info, diagnostics = group(mesh, parts, votes, poses)
        if len(info) > 32:
            raise TooManyParts('Too many parts.')
    except TooManyParts as exc:
        raise NoSuggestions(f'{status} Result exceeds 32 groups or {MAX_NODES} nodes. '
                            'Select fewer items with --seeds.') from exc
    except ValueError as exc:
        raise NoSuggestions(f'{status} Found {detected} boxes without enough matching visible faces. '
                            'Move sideways around the item or trace it with --seeds.') from exc
    for index, row in enumerate(info, 1):
        row.update(key=f'part-{index}', reviewRequired=True)
    output = _glb(entries, mesh[-1], view)
    require(len(output) <= MAX_BYTES, 'Room too large for the editor.')
    diagnostics.update(sampledViews=len(samples), detectedBoxes=detected,
                       unconfirmedItems=len(parts)-len(info))
    return output, dict(schema='companion.room-segments.v1', measured=False,
                        method='nanodet-grabcut', reviewRequired=True, modelSha256=_digest(output),
                        segments=info, diagnostics=diagnostics)
