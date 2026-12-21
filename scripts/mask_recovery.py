"""Optional, bounded recovery after a saved Grounded SAM 2 focus pass."""
from __future__ import annotations

import base64
import io

import numpy as np
from PIL import Image


def retry_queries(labels, instances):
    """Only query requested categories. Other visual alternatives are distractors."""
    wanted = set(labels)
    found = {i["label"] for i in instances if not i.get("review")}
    if "counter" in wanted and found.intersection({"stool", "shelf", "chair"}):
        return {"reception desk": "counter", "counter": "counter", "checkout counter": "counter",
                "bar stool": None, "glass display case": None}
    if "cabinet" in wanted and found.intersection({"refrigerator", "kitchen counter"}):
        return {"kitchen cabinet": "cabinet", "cupboard door": "cabinet",
                "pantry": None, "refrigerator": None}
    if "hedge" in wanted and "hedge" not in found:
        return {"hedge": "hedge", "trimmed bushes": "hedge", "tree": None, "flower bed": None}
    if "shrub" in wanted and found.intersection({"tree", "flower bed"}):
        return {"bush": "shrub", "shrub": "shrub", "green hedge": "hedge" if "hedge" in wanted else "shrub",
                "tree": None}
    return {}


def _fraction(left, right):
    x1, y1, x2, y2 = left
    a, b, c, d = right
    return (max(0, min(x2, c) - max(x1, a)) * max(0, min(y2, d) - max(y1, b)) /
            max(1, (x2 - x1) * (y2 - y1)))


def select(frame, checks, labels, threshold):
    """Choose at most two distinct, plausible regions for fresh SAM masks."""
    items = frame["instances"]
    width, height = frame["width"], frame["height"]
    queries = retry_queries(labels, items)
    result = []
    for candidate in checks:
        phrase = candidate["label"]
        label = queries.get(phrase)
        if label not in labels or not threshold <= candidate["confidence"] <= 1:
            continue
        x, y, w, h = candidate["bbox"]
        if not .004 <= w * h / (width * height) <= .47 or min(w, h) < 8:
            continue
        # Avoid subdividing already detected cupboards into their individual panels.
        if label == "cabinet" and (h < 1.3 * w or h < .32 * height):
            continue
        if label == "hedge" and (w < 2 * h or w < .20 * width):
            continue
        if label == "counter" and (h > 1.5 * w or y + h * .5 < .4 * height or candidate["confidence"] < .35):
            continue
        bbox = [x, y, x + w, y + h]
        if any(min(_fraction(bbox, item["bboxPx"]), _fraction(item["bboxPx"], bbox)) >=
               (.50 if item["label"] == label else .75) for item in items):
            continue
        if any(item["label"] == label for item in result):
            continue
        result.append(dict(candidate, label=label, confirmation=phrase))
        if len(result) == 2:
            break
    return result


def _slot(items, candidate, focus):
    # Preserve review evidence, category diversity and focused detections. Only
    # allow a larger, higher confidence subject to displace a tiny weak repeat.
    eligible = []
    for index, old in enumerate(items):
        if (old["review"] or old["label"] in focus or old.get("confirmation") or
                old["detectorScore"] > .4 or old["areaPx"] * 4 > candidate["areaPx"] or
                old["detectorScore"] >= candidate["detectorScore"]):
            continue
        if sum(x["label"] == old["label"] and not x["review"] for x in items) >= 3:
            eligible.append((old["detectorScore"], index))
    return min(eligible)[1] if eligible else None


def bitmap(item):
    with Image.open(io.BytesIO(base64.b64decode(item["maskPng"]))) as mask:
        return np.asarray(mask, dtype=bool)


def apply(frame, detected, proposals, focus, limit=12):
    """Require SAM support and reject duplicates and strongly competing masks."""
    items = frame["instances"]
    by_label = {d["label"]: d for d in proposals}
    for candidate in detected:
        label = candidate["label"]
        proposal = by_label.pop(label, None)
        if (not proposal or candidate["review"] or
                candidate["detectorScore"] != proposal["confidence"] or
                not .60 <= candidate["predictedIoU"] <= 1):
            continue
        pixels = bitmap(candidate)
        area = candidate["areaPx"]
        if "projection" in proposal:
            expected = proposal["projection"]
            overlap = np.count_nonzero(expected & pixels)
            if overlap < .65 * np.count_nonzero(expected | pixels):
                continue
            # Tiny fragments and compact repeats have the highest ambiguity.
            # Keep prominent subjects, plus long narrow features like trunks.
            x, y, a, b = candidate["bboxPx"]
            short, long = sorted((a - x + 1, b - y + 1))
            if area < .08 * pixels.size and (long < 5 * short or area < .009 * pixels.size):
                continue
        for old in items:
            if not _fraction(candidate["bboxPx"], old["bboxPx"]):
                continue
            same = old["label"] == label
            common = np.count_nonzero(pixels & bitmap(old))
            if common >= (.55 if same else .78) * min(area, old["areaPx"]):
                break
        else:
            index = None
            if len(items) >= limit:
                index = _slot(items, candidate, focus)
                if index is None:
                    continue
            candidate["confirmation"] = proposal["confirmation"]
            if index is not None:
                items[index] = candidate
            else:
                items.append(candidate)


def _features(raw, cv2):
    gray = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_GRAYSCALE | cv2.IMREAD_IGNORE_ORIENTATION)
    if gray is None:
        return None
    scale = min(1, 640 / max(gray.shape))
    small = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    features = cv2.SIFT_create(nfeatures=1024, contrastThreshold=.025)
    points, desc = features.detectAndCompute(small, None)
    if len(points) < 30:
        return None
    return gray, np.array([p.pt for p in points], dtype=np.float32) / scale, desc


def _alignment(source, target, cv2):
    _, left, desc = source
    gray, right, other = target
    pairs = cv2.BFMatcher(cv2.NORM_L2).knnMatch(desc, other, k=2)
    good = [x for x, y in pairs if x.distance < .73 * y.distance]
    if len(good) < 24:
        return None
    src = left[[p.queryIdx for p in good]]
    dst = right[[p.trainIdx for p in good]]
    h, inliers = cv2.findHomography(src, dst, cv2.RANSAC, 2.)
    if h is None or inliers.sum() < max(22, .91 * len(good)):
        return None
    hit = dst[inliers.ravel() != 0]
    if cv2.contourArea(cv2.convexHull(hit)) < gray.size * .12:
        return None
    return h, hit.astype(int)


def project(target, frame, neighbours, cv2):
    """Use a neighbouring observation as a *box prompt*, never as the result.

    The photograph must register globally and locally on textured object pixels.
    SAM must still find a matching, distinct mask in the target photograph.
    """
    if target is None:
        return []
    gray = target[0]
    height, width = gray.shape
    candidates = []
    for other, source in neighbours:
        if source is None or gray.shape != source[0].shape or other["sha256"] == frame["sha256"]:
            continue
        pair = _alignment(source, target, cv2)
        if not pair:
            continue
        h, seeds = pair
        aligned = cv2.warpPerspective(source[0], h, (width, height), flags=cv2.INTER_LINEAR)
        for old in other["instances"]:
            if old["review"] or old["predictedIoU"] < .50:
                continue
            region = cv2.warpPerspective(bitmap(old).view(np.uint8), h, (width, height),
                                         flags=cv2.INTER_NEAREST) > 0
            area = np.count_nonzero(region)
            if not .002 * gray.size < area < .5 * gray.size:
                continue
            if np.count_nonzero(region[seeds[:, 1], seeds[:, 0]]) < 4:
                continue
            x = gray[region][::5].astype(np.float32)
            y = aligned[region][::5].astype(np.float32)
            if min(np.std(x), np.std(y)) < 6 or not np.corrcoef(x, y)[0, 1] > .92:
                continue
            score = old["detectorScore"] * old["predictedIoU"]
            candidates.append((score, old, region, area, other["file"]))
    prompts = []
    for _, old, region, area, name in sorted(candidates, key=lambda v: -v[0]):
        label = old["label"]
        if any(p["label"] == label for p in prompts):
            continue
        if any(np.count_nonzero(region & p["projection"]) >
               .80 * min(area, np.count_nonzero(p["projection"])) for p in prompts):
            continue
        if any(np.count_nonzero(region & bitmap(it)) >
               min(area, it["areaPx"]) * (.40 if it["label"] == label else .80) for it in frame["instances"]):
            continue
        rows, cols = np.nonzero(region)
        box = [int(cols.min()), int(rows.min()), int(np.ptp(cols) + 1), int(np.ptp(rows) + 1)]
        prompts.append(dict(label=label, confidence=old["detectorScore"], bbox=box,
                            projection=region, confirmation="registered:" + name))
        if len(prompts) == 2:
            break
    return prompts


def revisit(frames, load, detect, segment, labels, focus, threshold, limit, *, cv2=None):
    """Bound photo memory and prohibit chaining a recovery into another photo."""
    import hashlib
    import time

    originals = [dict(f, instances=list(f["instances"])) for f in frames]

    def checked(frame):
        raw = load(frame["file"])
        if hashlib.sha256(raw).hexdigest() != frame["sha256"]:
            raise ValueError("Keyframe changed before mask recovery")
        return raw

    cache = {}
    for index, frame in enumerate(frames):
        start = time.monotonic()
        raw = checked(frame)
        shape = frame["width"], frame["height"]
        queries = retry_queries(labels, frame["instances"])
        if queries:
            checks = detect(raw, frame["file"], queries)
            chosen = select(frame, checks, labels, threshold)
            if chosen:
                masks = segment(raw, (*shape, chosen))[2]
                apply(frame, masks, chosen, focus, limit)
        # Only attempt local registration for ordinary-sized photographs.
        if cv2 is not None and max(shape) <= 1600:
            nearby = range(max(0, index - 4), min(len(frames), index + 5))
            cache = {i: v for i, v in cache.items() if i in nearby}
            for i in nearby:
                source = originals[i]
                if i not in cache and shape == (source["width"], source["height"]):
                    cache[i] = _features(checked(source), cv2)
            sources = [(originals[i], cache[i]) for i in nearby if i != index and i in cache]
            prompts = project(cache[index], originals[index], sources, cv2)
            if prompts:
                masks = segment(raw, (*shape, prompts))[2]
                apply(frame, masks, prompts, focus, limit)
        frame["elapsedMs"] += round((time.monotonic() - start) * 1000)
