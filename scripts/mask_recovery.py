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


def terrain_crop(labels, items, width, height):
    """Spend one extra detector query on a foreground spill or an uncertain edge.

    Both the staged accelerator and post-mask paths can request a crop.
    Use only detector evidence to choose which side needs the closer look.
    """
    if min(width, height) < 96 or not {"rock", "tree trunk"}.issubset(labels):
        return None
    edges = []
    for item in items:
        if "bbox" in item:
            x, y, w, h = item["bbox"]
            score = item["confidence"]
        else:
            x, y, a, b = item["bboxPx"]
            w, h = a + 1 - x, b + 1 - y
            score = item["detectorScore"]
        if (item["label"] == "fallen log" and (item.get("review") or item.get("recovered")) and
                w > .5 * width and y + h > .9 * height):
            return ((0, round(.56 * height), width, height),
                    {"fallen log": "fallen log", "moss covered log": "fallen log",
                     "fallen tree": None, "tree branch": None, "grass": None})
        if item["label"] in ("rock", "tree stump") and score < .42 and y + h > .25 * height:
            # Prefer evidence wholly inside the crop over an uncertain
            # silhouette cut off by a photo edge or by the crop itself.
            inside = (x >= 2 and x + w <= width - 2 and y >= height * .25 and y + h <= height * .80 and
                      (x + w <= width / 2 or x >= width / 2))
            edges.append((not inside, score, x + w / 2))
    if not edges:
        return None
    left = 0 if min(edges)[2] < width / 2 else width // 2
    return ((left, round(height * .25), left + width // 2, round(height * .80)),
            {"tree trunk": "tree trunk", "rock": "rock", "tree stump": None, "moss": None,
             "tree branch": None, "bush": None, "forest path": None})


def _branch_crop(width, height):
    return (0, 0, width, round(.75 * height)), {"tree branch": "branch"}


def _hedge_crop(width, height, left):
    return (left, round(.25 * height), left + width // 2, height), {"hedge": "hedge"}


def _foliage_parent(labels, items, width, height):
    """Rank directly observed parents independently of detector output order."""
    missing = set(labels).difference(it["label"] for it in items)
    if min(width, height) < 128 or not missing.intersection({"branch", "hedge"}):
        return None
    possible = []
    for it in items:
        if it.get("review") or it.get("confirmation"):
            continue
        if "bbox" in it:
            x, y, w, h = it["bbox"]
        else:
            x, y, a, b = it["bboxPx"]
            w, h = a - x + 1, b - y + 1
            if it.get("predictedIoU") is None or not .70 <= it["predictedIoU"] <= 1:
                continue
        rank = (-w * h, x, y, w, h, it["label"], -it.get("detectorScore", it.get("confidence", 0)),
                -(it.get("predictedIoU") or 0), it.get("maskPng", ""))
        if (it["label"] == "tree trunk" and "branch" in missing and
                width / 2 <= w < .95 * width and h >= height / 2):
            possible.append((rank, it, "branch", _branch_crop(width, height)))
        if (it["label"] == "shrub" and "hedge" in missing and w >= width / 4 and
                w > 2 * h and h >= 32 and y + h < .97 * height):
            left = 0 if x + w / 2 < width / 2 else width // 2
            possible.append((rank, it, "hedge", _hedge_crop(width, height, left)))
    return min(possible, key=lambda p: p[0])[1:] if possible else None


def staged_foliage_crops(labels, items, width, height):
    """Before SAM, even a full set of proposals can lose a child or a parent.

    SAM can change extent or move a shrub's center across the midline.
    Check each eligible region once (upper branch, left hedge, right hedge).
    The final pass still selects one surviving parent and requires a free slot.
    """
    if min(width, height) < 128 or max(width, height) > 1600:
        return []
    parents = {it["label"] for it in items if not it.get("review") and not it.get("confirmation")}
    crops = []
    if "tree trunk" in parents and "branch" in labels:
        crops.append(_branch_crop(width, height))
    if "shrub" in parents and "hedge" in labels:
        crops.extend(_hedge_crop(width, height, left) for left in (0, width // 2))
    return crops


def foliage_crop(labels, items, width, height):
    subject = _foliage_parent(labels, items, width, height)
    return subject[-1] if subject else None


def _component(parent, label, gray, cv2):
    """Locate a limb against sky or the shaded front of a clipped hedge.

    Never label from shape alone. The component must also be found by a
    separate detector query and agree with fresh SAM evidence.
    """
    x, y, a, b = parent["bboxPx"]
    h = b - y + 1
    source = bitmap(parent)
    region = np.zeros_like(source)
    if label == "branch":
        top = y + int(.65 * h)
        img = cv2.GaussianBlur(gray[y:top, x:a+1], (5, 5), 1)
        k = int(min(img.shape) * .09) | 1
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        ridges = cv2.morphologyEx(img, cv2.MORPH_BLACKHAT, kernel)
        contrast, dark = cv2.threshold(ridges, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        if contrast < 8:
            return None
        dark &= source[y:top, x:a+1].astype(np.uint8)
        count, ids, stats, _ = cv2.connectedComponentsWithStats(dark)
        if count < 2:
            return None
        idx = int(np.argmax(stats[1:, -1])) + 1
        if stats[idx, cv2.CC_STAT_WIDTH] < (a - x) / 3:
            return None
        region[y:top, x:a+1] = ids == idx
    else:
        local = source[y:b+1, x:a+1]
        bottom = h - 1 - np.argmax(local[::-1], axis=0)
        end = int(np.median(bottom))
        if end < h / 2 or np.median(np.abs(bottom - end)) > .03 * h:
            return None
        # The sunlit top and shadowed front meet in a horizontal seam.
        # Compare bands, not adjacent pixels, so exposure shifts or a leaf
        # casting a thin shadow don't move the boundary arbitrarily.
        rows = np.median(gray[y:b+1, x:a+1], axis=1)
        width = end // 8
        means = np.convolve(rows, np.ones(width) / width, mode="valid")
        drop = means[:-width] - means[width:]
        start = end // 2 - width
        seam = int(np.argmax(drop[start:end-2*width+1])) + start
        if drop[seam] < 8:
            return None
        region[y+seam:b+1] = source[y+seam:b+1]
    return region


def _foliage(frame, raw, gray, labels, threshold, cv2, detail, segment, encode):
    shape = frame["width"], frame["height"]
    subject = _foliage_parent(labels, frame["instances"], *shape)
    if not subject:
        return
    parent, label, crop = subject
    component = _component(parent, label, gray, cv2)
    if component is None or np.count_nonzero(component) < .009 * gray.size:
        return
    rows, cols = np.nonzero(component)
    x, y = int(cols.min()), int(rows.min())
    box = [x, y, int(np.ptp(cols) + 1), int(np.ptp(rows) + 1)]
    for proposal in detail(raw, frame["file"], crop):
        if proposal["label"] != label or not max(threshold, .35) <= proposal["confidence"] <= 1:
            continue
        l, t, w, h = proposal["bbox"]
        if _fraction((x, y, x + box[2], y + box[3]), (l, t, l + w, t + h)) < .80:
            continue
        refined = dict(proposal, bbox=box)
        for mask in segment(raw, (*shape, [refined]))[2]:
            if (mask["label"] != label or mask["review"] or
                    mask["detectorScore"] != proposal["confidence"] or not .60 <= mask["predictedIoU"] <= 1):
                continue
            supported = component & bitmap(mask)
            area = np.count_nonzero(supported)
            if area < max(.009 * gray.size, .5 * np.count_nonzero(component)):
                continue
            item = encode(refined, supported, min(mask["predictedIoU"], parent["predictedIoU"]))
            if item and not item["review"]:
                item["confirmation"] = "detail:" + label
                item["detail"] = dict(parent=parent["label"], parentBox=parent["bboxPx"],
                                      detectorBox=proposal["bbox"], prompt=box,
                                      parentIoU=parent["predictedIoU"], componentIoU=mask["predictedIoU"])
                frame["instances"].append(item)
            return
        return


def inspect_crop(raw, region, detector, threshold):
    """Return camera-pixel proposals. Never run SAM on the magnified view."""
    box, phrases = region
    left, top, right, bottom = box
    with Image.open(io.BytesIO(raw)) as image:
        buf = io.BytesIO()
        crop = image.crop(box).convert("RGB")
        if "fallen log" in phrases:
            # A low, shaded foreground can be much darker than the sky.
            # Meter the detector crop independently. Mask the original photo.
            median = float(np.median(np.asarray(crop.convert("L")))) / 255
            if .03 < median < .25 or .60 < median < .97:
                gamma = np.clip(np.log(.46) / np.log(median), .5, 2)
                curve = [round(255 * (x / 255) ** gamma) for x in range(256)]
                crop = crop.point(curve * 3)
        crop.save(buf, format="PNG", compress_level=1)
    found = detector.compact_boxes(buf.getvalue(), list(phrases), threshold)
    result = []
    for candidate in found:
        label = phrases.get(candidate["label"])
        if not label or not threshold <= candidate["confidence"] <= 1:
            continue
        x, y, w, h = candidate["bbox"]
        if min(w, h) < 10 or w * h < .01 * (right - left) * (bottom - top):
            continue
        # A new box spanning the same foreground swath cannot isolate
        # the log. Keep looking for a distinct, narrower proposal.
        if label == "fallen log" and (w < 3 * h or w < .20 * (right - left) or
                                      (w > .9 * (right - left) and h > .5 * (bottom - top))):
            continue
        if label == "tree trunk" and (h < 1.6 * w or h < .25 * (bottom - top)):
            continue
        if label == "hedge" and y + h >= bottom - top - 2:
            continue
        if label == "rock" and (x < 2 or y < 2 or x + w > right - left - 2 or y + h > bottom - top - 2):
            continue
        if any(p["label"] == label for p in result):
            continue
        result.append(dict(candidate, bbox=[x + left, y + top, w, h], label=label,
                           confirmation="crop:" + candidate["label"]))
        if len(result) >= 2:
            break
    return result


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


def _can_add(frame, focus, limit, score=1.):
    """An upper bound, never a reservation. In-place repairs need no slot."""
    items = frame["instances"]
    best_case = {"detectorScore": score, "areaPx": frame["width"] * frame["height"]}
    return len(items) < limit or _slot(items, best_case, focus) is not None


def _can_segment(frame, prompts, focus, limit):
    # Skip the entire batch or preserve every prompt in its original order.
    # A projected mask needs >= .65 IoU and >= .009 frame area. Even a perfect
    # superset cannot meet both if the source footprint is smaller than this.
    minimum = .65 * .009 * frame["width"] * frame["height"]
    return any(("projection" not in p or np.count_nonzero(p["projection"]) >= minimum)
               and _can_add(frame, focus, limit, p["confidence"]) for p in prompts)


def _registered_prompt(item):
    return str(item.get("confirmation", "")).startswith("registered:")


def _can_refine(items, proposal, sources, limit, encode):
    """Mirror necessary preconditions of _refine before spending a SAM decode."""
    label, score = proposal["label"], proposal["confidence"]
    local = (it for it in items if not _registered_prompt(it))
    if label == "fallen log":
        return len(items) < limit and any(it["label"] == label and it.get("recoveredAtScale") and
                                          it["review"] == ["needs-another-view"] for it in local)
    if label == "tree trunk":
        return encode is not None and any(it["label"] == label and not it["review"] and
                                          score >= it["detectorScore"] + .03 for it in local)
    if label == "rock":
        return (any(it["label"] == "tree stump" and not it["review"] and
                    score >= it["detectorScore"] + .08 for it in local) and
                any(it["label"] == "rock" and not it["review"] and .70 <= it["predictedIoU"] <= 1
                    for other, view in sources if view is not None for it in other["instances"]))
    return False


def bitmap(item):
    with Image.open(io.BytesIO(base64.b64decode(item["maskPng"]))) as mask:
        return np.asarray(mask, dtype=bool)


def _local_tracks(gray, aligned, shared, cv2):
    """Validate small objects that fall between global registration keypoints."""
    points = cv2.goodFeaturesToTrack(gray, maxCorners=24, qualityLevel=.02, minDistance=5,
                                     mask=shared.astype(np.uint8))
    if points is None or len(points) < 4:
        return False
    options = dict(winSize=(9, 9), maxLevel=0)
    moved, ok, _ = cv2.calcOpticalFlowPyrLK(gray, aligned, points, None, **options)
    back, valid, _ = cv2.calcOpticalFlowPyrLK(aligned, gray, moved, None, **options)
    supported = ((ok[:, 0] == 1) & (valid[:, 0] == 1) &
                 (np.linalg.norm((moved - points)[:, 0], axis=1) < 1.5) &
                 (np.linalg.norm((back - points)[:, 0], axis=1) < .75))
    return np.count_nonzero(supported) >= 4


def _supports_rock(pixels, target, sources, cv2):
    """A crop alone cannot distinguish an occluded stone from a stump."""
    if target is None:
        return None
    gray = target[0]
    size = gray.shape[::-1]
    for frame, source in sources:
        if source is None or source[0].shape != gray.shape:
            continue
        rocks = [it for it in frame["instances"] if it["label"] == "rock" and
                 not it["review"] and .70 <= it["predictedIoU"] <= 1]
        pair = _alignment(source, target, cv2) if rocks else None
        if not pair:
            continue
        h, seeds = pair
        for rock in rocks:
            region = cv2.warpPerspective(bitmap(rock).view(np.uint8), h, size,
                                         flags=cv2.INTER_NEAREST) > 0
            common = region & pixels
            if np.count_nonzero(common) < .70 * np.count_nonzero(region | pixels):
                continue
            other = cv2.warpPerspective(source[0], h, size, flags=cv2.INTER_LINEAR)
            x, y = gray[common], other[common]
            if (min(np.std(x), np.std(y)) >= 6 and np.corrcoef(x, y)[0, 1] > .92 and
                    (np.count_nonzero(common[seeds[:, 1], seeds[:, 0]]) >= 4 or
                     _local_tracks(gray, other, common, cv2))):
                return frame["file"]
    return None


def _refine(frame, candidate, proposal, encode, target, sources, cv2, limit):
    """Keep broad detections unless the native-resolution pixels support a correction."""
    items = frame["instances"]
    label = candidate["label"]
    quality = candidate["predictedIoU"]
    if candidate["review"] or not .65 <= quality <= 1 or candidate["detectorScore"] != proposal["confidence"]:
        return
    pixels = bitmap(candidate)
    area = candidate["areaPx"]
    matches = []
    for index, old in enumerate(items):
        if not _fraction(candidate["bboxPx"], old["bboxPx"]):
            continue
        common = np.count_nonzero(pixels & bitmap(old))
        if common >= .15 * min(area, old["areaPx"]):
            # A ground mask can include the object on top of it.
            if old["label"] == "forest path" and old["areaPx"] >= 4 * area:
                continue
            matches.append((index, old, common))
    if len(matches) != 1:
        return
    index, old, common = matches[0]
    # The crop cannot vouch for the entire outline projected from a neighbour.
    # Preserve that provenance even when another local mask allowed this batch.
    if _registered_prompt(old):
        return
    evidence = dict(confidence=candidate["detectorScore"], predictedIoU=quality, bboxPx=candidate["bboxPx"])
    if label == "fallen log" and old["label"] == label:
        if (len(items) >= limit or old["review"] != ["needs-another-view"] or
                not old.get("recoveredAtScale") or common < .85 * area or area > .35 * old["areaPx"]):
            return
        # A second broad swath of forest floor is not a log. Check that
        # foreground pixels are concentrated around one long axis.
        minor, major = np.linalg.eigvalsh(np.cov(np.nonzero(pixels)))
        if major < 16 * max(minor, 1):
            return
        items.append(dict(candidate, confirmation=proposal["confirmation"]))
    elif label == "tree trunk" and old["label"] == label and not old["review"]:
        if (not encode or candidate["detectorScore"] < old["detectorScore"] + .03 or
                not .15 * area <= common <= .8 * area or area > .25 * old["areaPx"] or
                _fraction(candidate["bboxPx"], old["bboxPx"]) < .9):
            return
        # A local view can resolve a hole inside a partially occluded stem.
        # Combine two SAM-supported masks only, with no synthetic dilation.
        merged = encode(dict(label=label, confidence=old["detectorScore"]), pixels | bitmap(old),
                        min(quality, old["predictedIoU"]))
        if merged and not merged["review"]:
            items[index] = dict(old, **merged, detail=evidence, confirmation=proposal["confirmation"])
    elif label == "rock" and old["label"] == "tree stump" and not old["review"]:
        if (common < .80 * max(area, old["areaPx"]) or quality < .7 or
                candidate["detectorScore"] < old["detectorScore"] + .08):
            return
        witness = _supports_rock(pixels, target, sources, cv2)
        if witness:
            items[index] = dict(candidate, confirmation=proposal["confirmation"], witness=witness,
                                alternative=dict(label=old["label"], detectorScore=old["detectorScore"]))


def _plant_context(label, area, other):
    """A little foreground occlusion or a shrub within a planting bed.

    Only for registered plant prompts. Never excuse another plant of
    the same kind or two competing masks of similar size.
    """
    return (label in {"shrub", "bush"} and
            ((other["label"] in {"rock", "tree stump"} and other["areaPx"] <= area / 10) or
             (other["label"] == "flower bed" and area <= other["areaPx"] / 4)))


def apply(frame, detected, proposals, focus, limit=12, *, encode=None):
    """Require SAM support and reject duplicates and strongly competing masks."""
    items = frame["instances"]
    by_score = {(d["label"], d["confidence"]): d for d in proposals}
    for candidate in detected:
        label = candidate["label"]
        proposal = by_score.pop((label, candidate["detectorScore"]), None)
        if not proposal or candidate["review"] or not .60 <= candidate["predictedIoU"] <= 1:
            continue
        pixels = bitmap(candidate)
        area = candidate["areaPx"]
        if "projection" in proposal:
            if encode and label in {"shrub", "bush"}:
                # Do not let a large plant claim a small foreground object.
                for old in items:
                    if old["label"] != "flower bed" and _plant_context(label, area, old):
                        pixels = pixels & ~bitmap(old)
                if np.count_nonzero(pixels) < area:
                    candidate = encode(proposal, pixels, candidate["predictedIoU"])
                    if not candidate or candidate["review"]:
                        continue
                    area = candidate["areaPx"]
            expected = proposal["projection"]
            overlap = np.count_nonzero(expected & pixels)
            union = np.count_nonzero(expected | pixels)
            if overlap < .65 * union:
                continue
            # Tiny fragments and compact repeats have the highest ambiguity.
            # Keep prominent subjects, plus long narrow features like trunks.
            x, y, a, b = candidate["bboxPx"]
            short, long = sorted((a - x + 1, b - y + 1))
            # A compact shrub needs local feature tracks and tight agreement
            # between two independently segmented silhouettes.
            compact = (proposal.get("trackedPlant") and candidate["predictedIoU"] >= .75 and
                       overlap >= .80 * union)
            if area < .08 * pixels.size and ((long < 5 * short and not compact) or area < .009 * pixels.size):
                continue
        for old in items:
            if not _fraction(candidate["bboxPx"], old["bboxPx"]):
                continue
            if "projection" in proposal and old["label"] == "flower bed" and _plant_context(label, area, old):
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


def _registered(src, dst, gray, cv2):
    if len(src) < 24:
        return None
    h, inliers = cv2.findHomography(src, dst, cv2.RANSAC, 2.)
    if h is None or inliers.sum() < max(22, .91 * len(src)):
        return None
    hit = dst[inliers.ravel() != 0]
    if cv2.contourArea(cv2.convexHull(hit)) < gray.size * .12:
        return None
    return h, hit.astype(int)


def _alignment(source, target, cv2):
    original, left, desc = source
    gray, right, other = target
    pairs = cv2.BFMatcher(cv2.NORM_L2).knnMatch(desc, other, k=2)
    good = [x for x, y in pairs if x.distance < .73 * y.distance]
    src = left[[p.queryIdx for p in good]]
    dst = right[[p.trainIdx for p in good]]
    result = _registered(src, dst, gray, cv2)
    if result is not None:
        return result
    # A small camera drift in compressed video can change descriptors.
    # Only try local flow on similar frames. Require a round trip and
    # the same geometric and photometric support as the descriptor path.
    if not np.corrcoef(original[::8, ::8].flat, gray[::8, ::8].flat)[0, 1] > .65:
        return None
    src = left[:512]
    dst, status, _ = cv2.calcOpticalFlowPyrLK(original, gray, src, None)
    back, valid, _ = cv2.calcOpticalFlowPyrLK(gray, original, dst, None)
    good = ((status[:, 0] == 1) & (valid[:, 0] == 1) &
            (np.linalg.norm(back - src, axis=1) < .75) &
            np.all((dst >= 0) & (dst < gray.shape[::-1]), axis=1))
    return _registered(src[good], dst[good], gray, cv2)


def _packed(items):
    """Twelve independent membership planes in one nearest-neighbour image."""
    if len(items) > 16:
        raise ValueError("Too many masks for registration")
    packed = None
    for bit, item in enumerate(items):
        pixels = bitmap(item)
        if packed is None:
            packed = np.zeros(pixels.shape, dtype=np.uint16)
        np.bitwise_or(packed, np.uint16(1 << bit), out=packed, where=pixels)
    return packed


def project(target, frame, neighbours, cv2, *, pack=None):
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
        for bit, old in enumerate(other["instances"]):
            if old["review"] or old["predictedIoU"] < .50:
                continue
            score = old["detectorScore"] * old["predictedIoU"]
            candidates.append((score, old, source[0], pair, other, bit))
    # Rank before touching pixels. Stop once there are enough prompts and
    # warp each neighbouring image only if a distinct mask needs a check.
    prompts = []
    views, regions = {}, {}
    existing = [bitmap(it) for it in frame["instances"]] if candidates else []
    for _, old, source, (h, seeds), other, bit in sorted(candidates, key=lambda v: -v[0]):
        label = old["label"]
        # Two neighbouring trunks may have the same class. Permit a
        # second non-overlapping prompt when its score is unambiguous.
        if any(p["label"] == label and (label != "tree trunk" or p["confidence"] == old["detectorScore"])
               for p in prompts):
            continue
        name = other["file"]
        if name not in regions:
            packed = pack(name) if pack else _packed(other["instances"])
            regions[name] = cv2.warpPerspective(packed, h, (width, height), flags=cv2.INTER_NEAREST)
        transformed = regions[name]
        sparse = np.count_nonzero(transformed[seeds[:, 1], seeds[:, 0]] & (1 << bit)) < 4
        plant = label in {"shrub", "bush", "tree trunk"} and old["predictedIoU"] >= .75
        if sparse and not plant:
            continue
        region = (transformed & (1 << bit)) != 0
        area = np.count_nonzero(region)
        # Failed projection/area combinations would never survive apply().
        if not .65 * .009 * gray.size <= area < .5 * gray.size:
            continue
        if any(np.count_nonzero(region & p["projection"]) >
               (.40 if p["label"] == label else .80) * min(area, np.count_nonzero(p["projection"]))
               for p in prompts):
            continue
        if any(not _plant_context(label, area, it) and
               np.count_nonzero(region & mask) > min(area, it["areaPx"]) *
               (.40 if it["label"] == label else .80) for it, mask in zip(frame["instances"], existing)):
            continue
        if name not in views:
            views[name] = cv2.warpPerspective(source, h, (width, height), flags=cv2.INTER_LINEAR)
        x = gray[region][::5].astype(np.float32)
        y = views[name][region][::5].astype(np.float32)
        if min(np.std(x), np.std(y)) < 6 or not np.corrcoef(x, y)[0, 1] > .92:
            continue
        compact = plant and label != "tree trunk" and .009 * gray.size <= area < .08 * gray.size
        if (sparse or compact) and not _local_tracks(gray, views[name], region, cv2):
            continue
        rows, cols = np.nonzero(region)
        box = [int(cols.min()), int(rows.min()), int(np.ptp(cols) + 1), int(np.ptp(rows) + 1)]
        prompts.append(dict(label=label, confidence=old["detectorScore"], bbox=box,
                            projection=region, confirmation="registered:" + name))
        if compact:
            prompts[-1]["trackedPlant"] = True
        if len(prompts) == 2:
            break
    return prompts


def revisit(frames, load, detect, segment, labels, focus, threshold, limit, *, cv2=None, detail=None, encode=None):
    """Bound photo memory and prohibit chaining a recovery into another photo."""
    import hashlib
    import time

    originals = [dict(f, instances=list(f["instances"])) for f in frames]

    def checked(frame):
        raw = load(frame["file"])
        if hashlib.sha256(raw).hexdigest() != frame["sha256"]:
            raise ValueError("Keyframe changed before mask recovery")
        return raw

    # Bounded to the current job and the nine-photo registration window.
    from functools import lru_cache
    evidence = {frame["file"]: frame["instances"] for frame in originals}

    @lru_cache(maxsize=9)
    def pack(name):
        return _packed(evidence[name])

    cache = {}
    for index, frame in enumerate(frames):
        start = time.monotonic()
        raw = checked(frame)
        shape = frame["width"], frame["height"]
        terrain = terrain_crop(labels, frame["instances"], *shape) if detail else None
        queries = retry_queries(labels, frame["instances"])
        if queries and _can_add(frame, focus, limit):
            checks = detect(raw, frame["file"], queries)
            chosen = select(frame, checks, labels, threshold)
            if _can_segment(frame, chosen, focus, limit):
                masks = segment(raw, (*shape, chosen))[2]
                apply(frame, masks, chosen, focus, limit)
        # Only attempt local registration for ordinary-sized photographs.
        sources = []
        target = None
        slot_available = _can_add(frame, focus, limit)
        if cv2 is not None and max(shape) <= 1600 and (slot_available or terrain):
            nearby = range(max(0, index - 4), min(len(frames), index + 5))
            cache = {i: v for i, v in cache.items() if i in nearby}
            for i in nearby:
                source = originals[i]
                if i not in cache and shape == (source["width"], source["height"]):
                    cache[i] = _features(checked(source), cv2)
            sources = [(originals[i], cache[i]) for i in nearby if i != index and i in cache]
            target = cache[index]
            prompts = project(target, originals[index], sources, cv2, pack=pack) if slot_available else []
            if _can_segment(frame, prompts, focus, limit):
                masks = segment(raw, (*shape, prompts))[2]
                apply(frame, masks, prompts, focus, limit, encode=encode)
        if terrain:
            options = detail(raw, frame["file"], terrain)
            if any(_can_refine(frame["instances"], option, sources, limit, encode) for option in options):
                proposals = {item["label"]: item for item in options}
                masks = segment(raw, (*shape, options))[2]
                witnesses = [(f, source) for f, source in sources if f["sha256"] != frame["sha256"]]
                for mask in masks:
                    proposal = proposals.pop(mask["label"], None)
                    if proposal:
                        _refine(frame, mask, proposal, encode, target, witnesses, cv2, limit)
        if detail and encode and target is not None and len(frame["instances"]) < limit:
            _foliage(frame, raw, target[0], labels, threshold, cv2, detail, segment, encode)
        frame["elapsedMs"] += round((time.monotonic() - start) * 1000)
