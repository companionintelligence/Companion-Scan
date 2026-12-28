"""Optional, bounded recovery after a saved Grounded SAM 2 focus pass."""
from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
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


def _cabinet_side(appliance, box, width):
    """Return the side of an appliance an adjacent, vertically overlapping panel occupies."""
    x, y, a, b = appliance
    l, t, r, u = box
    if min(b, u) - max(t, y) < .4 * (u - t + 1):
        return None
    if abs(r - x) < .05 * width:
        return "left"
    if abs(l - a) < .05 * width:
        return "right"
    return None


def _extent(item):
    """Use the same pixel bounds before and after segmentation."""
    if "bboxPx" in item:
        return item["bboxPx"]
    x, y, w, h = item["bbox"]
    return x, y, x + w - 1, y + h - 1


def _cabinet_crops(items, width, height, staged):
    """Look on the opposite side of a tall refrigerator from a run of cabinets."""
    phrases = {"kitchen cabinet": "cabinet", "cupboard door": "cabinet",
               "pantry": None, "refrigerator": None}
    # When an overhead run continues past the appliance, it can dominate
    # the close-up. Centre the query below the already identified doors.
    # Keep two possible windows when staging before SAM, one per side.
    direct = [it for it in items if not it.get("review") and not it.get("confirmation")]
    tops = {"left": 0, "right": 0}
    for fridge in direct:
        if fridge["label"] != "refrigerator":
            continue
        x, y, a, _ = _extent(fridge)
        for it in direct:
            if it["label"] != "cabinet":
                continue
            left, top, right, bottom = _extent(it)
            if top > .05 * height or not .15 * height <= bottom <= min(y, .30 * height):
                continue
            if abs(right - x) < .05 * width:
                tops["left"] = round(height / 4)
            if abs(left - a) < .05 * width:
                tops["right"] = round(height / 4)
    crops = {"left": (0, tops["left"], round(2 * width / 3), round(.75 * height)),
             "right": (round(width / 3), tops["right"], width, round(.75 * height))}
    if staged:
        return [(box, phrases) for box in crops.values()]
    fridges = [it["bboxPx"] for it in items if it["label"] == "refrigerator" and
               not it["review"] and not it.get("confirmation") and it["predictedIoU"] >= .8]
    if len(fridges) != 1:
        return []
    x, y, a, b = fridges[0]
    if b - y < height / 2:
        return []
    free = {"left", "right"}
    for it in items:
        if it["label"] == "cabinet":
            free.discard(_cabinet_side(fridges[0], it["bboxPx"], width))
    if len(free) != 1:
        return []
    side, = free
    if (x if side == "left" else width - a) < width / 6:
        return []
    return [(crops[side], phrases)]


def _central_rock(labels, items, width, height):
    """A subject crossing the middle of the frame is clipped by both side crops."""
    if not {"rock", "tree stump"}.issubset(labels) or min(width, height) < 128 or max(width, height) > 1600:
        return None
    for item in items:
        if item["label"] != "tree stump" or item.get("review") or item.get("confirmation"):
            continue
        x, y, a, b = _extent(item)
        if width / 4 < x < width / 2 < a < .75 * width and height / 4 < y < b < .75 * height:
            return ((round(width / 4), round(height / 4), round(.75 * width), round(.75 * height)),
                    {"mossy rock": "rock", "tree stump": None, "tree trunk": None})
    return None


def _confirm_rock(frame, raw, crop, target, sources, cv2, detail, segment, threshold, focus):
    """Require close-up SAM and exceptionally strong independent registration."""
    if "tree stump" in focus:
        return
    for index, old in enumerate(frame["instances"]):
        if old["label"] != "tree stump" or old["review"] or old.get("confirmation"):
            continue
        pixels = bitmap(old)
        witness = _supports_rock(pixels, target, sources, cv2, tracked=True)
        if not witness:
            continue
        for p in detail(raw, frame["file"], crop):
            if p["label"] != "rock" or not max(threshold, .5, old["detectorScore"]) <= p["confidence"] <= 1:
                continue
            for m in segment(raw, (frame["width"], frame["height"], [p]))[2]:
                if m["label"] != "rock" or m["review"] or m["predictedIoU"] < .8:
                    continue
                new = bitmap(m)
                if any(other["label"] == "rock" and np.count_nonzero(new & bitmap(other)) > .50 *
                       min(other["areaPx"], m["areaPx"]) for other in frame["instances"]):
                    continue
                if np.count_nonzero(new & pixels) >= .9 * np.count_nonzero(new | pixels):
                    frame["instances"][index] = dict(
                        m, confirmation="registered:" + witness, witness=witness,
                        alternative=dict(label=old["label"], detectorScore=old["detectorScore"]))
                    return


def _ground_crop(labels, items, width, height, *, staged=False):
    """Inspect a path spanning both borders for small foreground detail."""
    if min(width, height) < 128 or max(width, height) > 1600:
        return []
    subjects = [it for it in items if not it.get("review") and not it.get("confirmation")]
    found = [it["label"] for it in subjects]
    if "forest path" not in found or found.count("tree trunk") < 2:
        return []
    paths = [it for it in subjects if it["label"] == "forest path"]
    if not staged and not any(it["areaPx"] > .30 * width * height and
                              it["bboxPx"][2] - it["bboxPx"][0] > .95 * width and
                              it["detectorScore"] < .40 for it in paths):
        return []
    crops = []
    if "moss" in labels and found.count("rock") >= 2 and "bush" in found and "moss" not in found:
        sides = (0, width // 2)
        if not staged:
            bush = max((it for it in subjects if it["label"] == "bush"), key=lambda it: it["areaPx"])
            sides = (0 if sum(bush["bboxPx"][::2]) < width else width // 2,)
        crops = [((left, round(height / 4), left + width // 2, height),
                  {"green moss on rocks": "moss", "moss": "moss", "fern": None}) for left in sides]
        if not staged:
            return crops
    if ("tree stump" in labels and found.count("tree trunk") >= 3 and
            not any(it["label"] == "tree stump" and it.get("detectorScore", 0) > .4 for it in subjects)):
        crops.append(((round(.275 * width), round(.55 * height), round(.725 * width), height),
                      {"moss covered tree stump": "tree stump", "tree trunk": None, "log": None, "roots": None}))
    return crops


def _ground_detail(frame, raw, crop, threshold, cv2, detail, segment, encode, focus, limit):
    width, height = frame["width"], frame["height"]
    items = frame["instances"]
    # Never evict a focused detection, review item, or the last path.
    path = None
    if len(items) >= limit:
        paths = [it for it in items if it["label"] == "forest path" and
                 not it["review"] and not it.get("confirmation")]
        if "forest path" in focus or len(paths) < 2:
            return
        path = max(paths, key=lambda it: it["areaPx"])
        small = min(paths, key=lambda it: it["areaPx"])
        if (path["areaPx"] < 4 * small["areaPx"] or path["detectorScore"] >= .4 or
                np.count_nonzero(bitmap(path) & bitmap(small)) < .8 * small["areaPx"]):
            return
    proposals = [p for p in detail(raw, frame["file"], crop) if p["label"] in crop[1].values() and
                 threshold <= p["confidence"] <= 1]
    if not proposals:
        return
    active = [it for it in items if it is not path]
    trial = dict(frame, instances=active)
    if proposals[0]["label"] == "moss":
        _detail(trial, raw, crop, threshold, cv2, lambda *_: proposals, segment, encode, limit)
    else:
        proposal = proposals[0]
        left, top, right, bottom = crop[0]
        for mask in segment(raw, (width, height, [proposal]))[2]:
            x, y, a, b = mask["bboxPx"]
            if (mask["label"] != "tree stump" or mask["review"] or not .60 <= mask["predictedIoU"] <= 1 or
                    not .002 <= mask["areaPx"] / (width * height) <= .04 or
                    not .6 <= (a - x + 1) / (b - y + 1) <= 1.8 or
                    min(x - left, y - top, right - a, bottom - b) < 3):
                continue
            pixels = bitmap(mask)
            if any(np.count_nonzero(pixels & bitmap(it)) > .45 * min(it["areaPx"], mask["areaPx"])
                   for it in items if it["label"] != "forest path" or it["areaPx"] < mask["areaPx"] * 8):
                continue
            active.append(dict(mask, confirmation="detail:tree stump"))
            break
    if len(active) > len(items) - int(path is not None):
        items[:] = active


def _counter_recheck(frame, raw, checks, segment, focus, threshold):
    """A front panel may read as a door, or a checkout as a shelf."""
    items = frame["instances"]
    if (not any(p["label"] == "glass display case" and p["confidence"] >= .5 for p in checks) or
            not any(p["label"] == "bar stool" and p["confidence"] >= threshold for p in checks)):
        return
    for proposal in checks:
        if proposal["label"] != "checkout counter" or not max(.35, threshold) <= proposal["confidence"] <= 1:
            continue
        x, y, w, h = proposal["bbox"]
        box = x, y, x + w, y + h
        if not .6 <= w / max(h, 1) <= 2 or y + .5 * h < .4 * frame["height"]:
            continue
        # A second description must concur when the first score is lower.
        agreement = any(p["label"] == "reception desk" and p["confidence"] >= max(.35, threshold) and
                        _fraction(box, _extent(p)) >= .90 and _fraction(_extent(p), box) >= .90 for p in checks)
        for i, old in enumerate(items):
            if (old["label"] not in {"door", "shelf"} or old["label"] in focus or old.get("confirmation") or
                    old["review"] or old["detectorScore"] > .4 or _fraction(old["bboxPx"], box) < .90 or
                    (proposal["confidence"] < old["detectorScore"] + .05 and not agreement)):
                continue
            for mask in segment(raw, (frame["width"], frame["height"], [dict(proposal, label="counter")]))[2]:
                if mask["review"] or mask["label"] != "counter" or mask["predictedIoU"] < .8:
                    continue
                pixels = bitmap(mask)
                common = np.count_nonzero(pixels & bitmap(old))
                if common < max(.90 * old["areaPx"], .55 * mask["areaPx"]):
                    continue
                if any(it["label"] == "counter" and np.count_nonzero(pixels & bitmap(it)) >
                       .5 * min(it["areaPx"], mask["areaPx"]) for it in items):
                    continue
                items[i] = dict(mask, confirmation="checkout counter",
                                alternative=dict(label=old["label"], detectorScore=old["detectorScore"]))
            return


def detail_crops(labels, items, width, height, *, staged=False):
    """Choose at most one close-up from the utility or landscape context."""
    if min(width, height) < 128 or max(width, height) > 1600:
        return []
    subjects = [it for it in items if not it.get("review") and not it.get("confirmation")]
    kinds = [it["label"] for it in subjects]
    if "cabinet" in labels and "refrigerator" in kinds and "cabinet" in kinds:
        return _cabinet_crops(items, width, height, staged)
    if "railing" in labels and kinds.count("railing") == 1:
        # A cropped foreground rail can hide a second run at eye level.
        rail = next(it for it in subjects if it["label"] == "railing")
        halves = (0, width // 2)
        if not staged:
            x, y, a, b = rail["bboxPx"]
            if y < height / 2 or b < height - 3:
                return []
            halves = (0 if x + a < width else width // 2,)
        return [((left, round(height / 4), left + width // 2, round(.75 * height)), {"railing": "railing"})
                for left in halves]
    if "rock" in labels and kinds.count("rock") >= 3 and "tree trunk" in kinds and "bush" not in kinds:
        # A closer scale for small stones between more prominent boulders.
        return [((round(width / 3), round(height / 6), round(2 * width / 3), round(2 * height / 3)),
                 {"rock": "rock", "tree trunk": None})]
    if "tree" in labels and kinds.count("tree") >= 3:
        halves = (0, width - width // 4)
        if not staged:
            boxes = [it["bboxPx"] for it in items if it["label"] == "tree"]
            if sum(b - y > height / 4 for _, y, _, b in boxes) < 2:
                return []
            gaps = min(x for x, _, _, _ in boxes), width - max(a for _, _, a, _ in boxes)
            halves = [left for left, gap in zip(halves, gaps) if width / 8 <= gap < width / 4][:1]
        return [((left, 0, left + width // 4, height),
                 {"evergreen": "tree", "pine tree": "tree", "house": None, "mountain": None}) for left in halves]
    if "pipe" in labels and kinds.count("pipe") >= 2:
        # Avoid magnifying the centre when all runs are peripheral.
        if not staged and not any(it["label"] == "pipe" and it["bboxPx"][2] >= width / 3
                                  and it["bboxPx"][0] <= 2 * width / 3 for it in subjects):
            return []
        return [((round(width / 4), round(height / 4), round(.75 * width), round(.75 * height)),
                 {"pipe": "pipe"})]
    if "moss" in labels and "moss" not in kinds and "bush" in kinds and kinds.count("rock") >= 2:
        halves = (0, width // 2)
        if not staged:
            bush = max((it for it in subjects if it["label"] == "bush"), key=lambda it: it["areaPx"])
            x, _, a, _ = bush["bboxPx"]
            if a - x < .2 * width:
                return []
            halves = (0 if x + a < width else width // 2,)
        return [((left, round(height / 3), left + width // 2, round(5 * height / 6)), {"moss": "moss"})
                for left in halves]
    return []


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


def _detail(frame, raw, crop, threshold, cv2, detail, segment, encode, limit):
    """Keep only SAM-supported, distinct detail in the original photograph."""
    width, height = frame["width"], frame["height"]
    evidence = frame["instances"]
    proposals = [p for p in detail(raw, frame["file"], crop)
                 if p["label"] in crop[1].values() and max(.35, threshold) <= p["confidence"] <= 1]
    if not proposals:
        return
    by_score = {(p["label"], p["confidence"]): p for p in proposals}
    for mask in segment(raw, (width, height, proposals))[2]:
        label = mask["label"]
        proposal = by_score.pop((label, mask["detectorScore"]), None)
        if (not proposal or mask["review"] or not .65 <= mask["predictedIoU"] <= 1 or
                len(evidence) >= limit):
            continue
        if label == "cabinet":
            # A front panel is evidence of a surface, not an additional
            # unit. Do not count it as a second 3D object.
            fridge = next((it["bboxPx"] for it in evidence if it["label"] == "refrigerator"
                           and not it["review"] and not it.get("confirmation") and it["predictedIoU"] >= .8), None)
            side = "left" if crop[0][0] == 0 else "right"
            x, y, a, b = mask["bboxPx"]
            if (not fridge or mask["predictedIoU"] < .8 or b - y < max(.32 * height, 1.3 * (a - x)) or
                    _cabinet_side(fridge, mask["bboxPx"], width) != side):
                continue
            apply(frame, [mask], [dict(proposal, confirmation="detail:cabinet")], (), limit)
        elif label == "pipe":
            x, y, a, b = mask["bboxPx"]
            if max(a - x, b - y) < 4 * min(a - x + 1, b - y + 1):
                continue
            apply(frame, [mask], [proposal], (), limit)
        elif label in {"rock", "railing"} and mask["predictedIoU"] >= .8:
            apply(frame, [mask], [proposal], (), limit)
        elif label == "tree" and mask["predictedIoU"] >= .8:
            # A canopy detector can include a stand of neighbouring trees.
            # Keep only a distinct, vertically extended edge component.
            pixels = bitmap(mask).copy()
            for old in evidence:
                pixels &= ~bitmap(old)
            n, labels, stats, _ = cv2.connectedComponentsWithStats(pixels.astype(np.uint8))
            if n < 2:
                continue
            best = 1 + int(stats[1:, cv2.CC_STAT_AREA].argmax())
            x, y, w, h, area = stats[best]
            if ((x > 2 and x + w < width - 2) or h < 2 * w or
                    area < max(.02 * pixels.size, .45 * mask["areaPx"])):
                continue
            item = encode(proposal, labels == best, mask["predictedIoU"])
            if item and not item["review"]:
                item["confirmation"] = "detail:tree"
                item["detail"] = dict(detectorBox=proposal["bbox"], componentIoU=mask["predictedIoU"])
                evidence.append(item)
        elif label == "moss":
            # A general "moss" prompt can return an entire forest floor.
            # Restrict it to green SAM pixels outside existing objects.
            image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
            if image is None or image.shape[:2] != (height, width):
                continue
            hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
            supported = bitmap(mask) & (cv2.inRange(hsv, (28, 35, 20), (55, 255, 245)) != 0)
            for old in evidence:
                if old["label"] != "rock":
                    supported &= ~bitmap(old)
            if np.count_nonzero(supported) < max(.009 * supported.size, .15 * mask["areaPx"]):
                continue
            item = encode(proposal, supported, mask["predictedIoU"])
            if item and not item["review"]:
                item["confirmation"] = "detail:moss"
                item["detail"] = dict(detectorBox=proposal["bbox"], componentIoU=mask["predictedIoU"])
                evidence.append(item)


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
        if label == "cabinet" and (h < 1.3 * w or h < .4 * (bottom - top)):
            continue
        if label == "pipe" and (max(w, h) < 4 * min(w, h) or candidate["confidence"] < .35):
            continue
        if label == "moss" and candidate["confidence"] < .35:
            continue
        if label == "rock" and (x < 2 or y < 2 or x + w > right - left - 2 or y + h > bottom - top - 2):
            continue
        if label != "pipe" and any(p["label"] == label for p in result):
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


def _terrain_needed(items, crop):
    """Reserve close-ups for ambiguous stumps or incompletely filled trunks.

    A magnified crop can repair a trunk only *inside* its original box.
    Skip broad masks filling most of that box and tiny edge intersections.
    """
    (left, top, right, bottom), phrases = crop
    if "fallen log" in phrases:
        return True
    for item in items:
        if item["review"] or item["label"] not in ("tree stump", "tree trunk") or _registered_prompt(item):
            continue
        x, y, a, b = item["bboxPx"]
        x, y, a, b = max(x, left), max(y, top), min(a + 1, right), min(b + 1, bottom)
        if x >= a or y >= b:
            continue
        if item["label"] == "tree stump":
            return True
        if b - y < .25 * (bottom - top) or a - x < .1 * (right - left):
            continue
        pixels = bitmap(item)[y:b, x:a]
        if np.count_nonzero(pixels) < .65 * pixels.size:
            return True
    return False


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


def _supports_rock(pixels, target, sources, cv2, *, tracked=False):
    """A crop alone cannot distinguish an occluded stone from a stump."""
    if target is None:
        return None
    gray = target[0]
    size = gray.shape[::-1]
    for frame, source in sources:
        if source is None or source[0].shape != gray.shape:
            continue
        rocks = [it for it in frame["instances"] if it["label"] == "rock" and
                 not it["review"] and (.65 if tracked else .70) <= it["predictedIoU"] <= 1]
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
            if tracked and (np.count_nonzero(common) < .85 * np.count_nonzero(region | pixels)
                            or np.count_nonzero(common[seeds[:, 1], seeds[:, 0]]) < 12
                            or min(np.std(x), np.std(y)) < 10 or not np.corrcoef(x, y)[0, 1] > .97
                            or not _local_tracks(gray, other, common, cv2)):
                continue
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
    return _describe(gray, cv2)


def _describe(gray, cv2):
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


def _changed_view(h, size):
    """An exposure variant by itself cannot settle a disputed label."""
    center = np.array([size[0] / 2, size[1] / 2, 1.])
    dest = h @ center
    return abs(dest[2]) > 1e-6 and np.linalg.norm(dest[:2] / dest[2] - center[:2]) > .02 * min(size)


def _resolve_shape(frame, gray, candidates, cv2):
    """Resolve a generic shape only on agreement of two other photographs.

    Preserve the original SAM outline, retain the competing label and record
    registration so this observation cannot create an independent 3D vote.
    """
    kinds = {"opening": {"door", "window"}, "arch": {"window", "door"}, "path": {"ramp"}}
    for index, local in enumerate(frame["instances"]):
        options = kinds.get(local["label"])
        if not options or local["review"] or local.get("confirmation") or local["predictedIoU"] < .80:
            continue
        votes = {}
        moved = False
        outline = bitmap(local)
        for _, other, photo, (h, seeds), source, _ in candidates:
            if (other["label"] not in options | {local["label"]} or other.get("confirmation") or
                    other["predictedIoU"] < .80 or other["detectorScore"] < .40):
                continue
            if np.count_nonzero(outline[seeds[:, 1], seeds[:, 0]]) < 4:
                continue
            size = gray.shape[::-1]
            warped = cv2.warpPerspective(bitmap(other).astype(np.uint8), h, size, flags=cv2.INTER_NEAREST)
            if np.count_nonzero(outline & warped) < .85 * np.count_nonzero(outline | warped):
                continue
            a, b = gray[outline][::5], cv2.warpPerspective(photo, h, size)[outline][::5]
            if min(np.std(a), np.std(b)) < 6 or not np.corrcoef(a, b)[0, 1] > .92:
                continue
            # Two recompressions or exposure variants alone cannot settle
            # a label. Require an actual viewpoint change in the registration.
            if _changed_view(h, size):
                moved = True
            votes.setdefault(other["label"], {})[source["sha256"]] = (source["file"], other["detectorScore"])
        if not moved or len(votes) != 1:
            continue
        label, support = next(iter(votes.items()))
        if len(support) < 2 or label not in options:
            continue
        witnesses = sorted(support.values())
        frame["instances"][index] = dict(
            local, label=label, detectorScore=min(score for _, score in witnesses),
            confirmation="registered:" + witnesses[0][0], witnesses=[name for name, _ in witnesses],
            alternative=dict(label=local["label"], detectorScore=local["detectorScore"]))


def _split_trunks(frame, gray, candidates, cv2, encode, limit):
    """Split only existing SAM pixels when two registered views agree on two stems."""
    items = frame["instances"]
    if len(items) >= limit:
        return
    for index, old in enumerate(items):
        if old["label"] != "tree trunk" or old["review"] or old.get("confirmation"):
            continue
        x, y, a, b = old["bboxPx"]
        if b - y < max(.6 * gray.shape[0], 5 * (a - x + 1)) or old["predictedIoU"] < .75:
            continue
        pixels = bitmap(old)
        support = {}
        for _, other, photo, (h, _), source, _ in candidates:
            if (other["label"] != "tree trunk" or other["predictedIoU"] < .75 or
                    other.get("confirmation") or other["detectorScore"] < .35):
                continue
            u, v, r, d = other["bboxPx"]
            if d - v < 7 * (r - u + 1):
                continue
            region = cv2.warpPerspective(bitmap(other).astype(np.uint8), h, gray.shape[::-1],
                                         flags=cv2.INTER_NEAREST) > 0
            common = region & pixels
            area = np.count_nonzero(common)
            if (area < .70 * np.count_nonzero(region) or not .2 <= area / old["areaPx"] <= .65):
                continue
            aligned = cv2.warpPerspective(photo, h, gray.shape[::-1])
            left, right = gray[common], aligned[common]
            if min(np.std(left), np.std(right)) < 6 or not np.corrcoef(left, right)[0, 1] > .92:
                continue
            support.setdefault(source["sha256"], []).append(
                (source["file"], common, _local_tracks(gray, aligned, common, cv2)))
        pairs = []
        for match in support.values():
            if len(match) != 2:
                continue
            match.sort(key=lambda entry: np.nonzero(entry[1])[1].mean())
            first, second = [m[1] for m in match]
            if (np.any(first & second) or np.count_nonzero(first | second) < .65 * old["areaPx"]):
                continue
            pairs.append(match)
        if len(pairs) < 2 or not all(any(m[2] for m in side) for side in zip(*pairs)):
            continue
        if any(np.count_nonzero(p[1] & q[1]) < .80 * np.count_nonzero(p[1] | q[1])
               for pair in pairs[1:] for p, q in zip(pair, pairs[0])):
            continue
        # Only assign pixels from this image. A neighbouring mask cannot
        # fill a hole, and neither half may vote as a new 3D observation.
        distances = [cv2.distanceTransform((~m[1]).astype(np.uint8), cv2.DIST_L2, 5) for m in pairs[0]]
        left = distances[0] < distances[1]
        parts = [encode(dict(label="tree trunk", confidence=old["detectorScore"]), pixels & side,
                        old["predictedIoU"]) for side in (left, ~left)]
        if all(m and not m["review"] and m["areaPx"] >= .20 * old["areaPx"] for m in parts):
            witnesses = [p[0][0] for p in pairs]
            items[index:index + 1] = [dict(m, confirmation="registered:" + witnesses[0],
                                           witnesses=witnesses) for m in parts]
            return


def _tile_mask(frame, raw, proposal, segment, encode, *, quadrant=False):
    """Run SAM on a native-resolution tile with the unchanged prompt."""
    width, height = frame["width"], frame["height"]
    x, y, w, h = proposal["bbox"]
    tw, th = max(width // 2, w), max(height // 2, h)
    if quadrant:
        left = width - tw if x >= width // 2 else 0
        top = height - th if y >= height // 2 else 0
    else:
        left = max(0, min(width - tw, round(x + (w - 1 - tw) / 2)))
        top = max(0, min(height - th, round(y + (h - 1 - th) / 2)))
    if (x < left or y < top or x + w > left + tw or y + h > top + th or
            tw > width or th > height or min(tw, th) < 64):
        return None
    with Image.open(io.BytesIO(raw)) as image:
        if image.size != (width, height):
            return None
        buf = io.BytesIO()
        image.crop((left, top, left + tw, top + th)).convert("RGB").save(buf, format="PNG", compress_level=1)
    query = dict(label=proposal["label"], confidence=proposal["confidence"], bbox=[x-left, y-top, w, h])
    for local in segment(buf.getvalue(), (tw, th, [query]))[2]:
        if (local["label"] != proposal["label"] or local["review"] or
                not .7 <= local["predictedIoU"] <= 1):
            continue
        mask = np.zeros((height, width), dtype=bool)
        mask[top:top+th, left:left+tw] = bitmap(local)
        return encode(query, mask, local["predictedIoU"])
    return None


def _nested_pane(items):
    """A single window recorded as a unit and its two separate panes."""
    windows = [(i, m) for i, m in enumerate(items) if m["label"] == "window" and
               not m["review"] and not m.get("confirmation") and m["predictedIoU"] >= .8]
    if len(windows) < 3:
        return None
    for index, parent in windows:
        x, y, a, b = parent["bboxPx"]
        parts = [(j, m) for j, m in windows if m["detectorScore"] <= parent["detectorScore"] - .10 and
                 m["detectorScore"] < .40 and .30 <= m["areaPx"] / parent["areaPx"] <= .60 and
                 m["bboxPx"][2] - m["bboxPx"][0] >= .90 * (a-x) and
                 _fraction(m["bboxPx"], parent["bboxPx"]) >= .98]
        if len(parts) != 2 or _fraction(parts[0][1]["bboxPx"], parts[1][1]["bboxPx"]) > 0:
            continue
        full = bitmap(parent)
        matches = [(np.count_nonzero(bitmap(m) & full), j, m) for j, m in parts]
        if (sum(count for count, _, _ in matches) < .80 * parent["areaPx"] or
                any(count < .80 * m["areaPx"] for count, _, m in matches)):
            continue
        for count, j, m in matches:
            if count >= .999 * m["areaPx"]:
                return index, j
    return None


def _recover_pipe(frame, raw, pair, prompts, segment, encode, focus, limit):
    """Consolidate a duplicate pane only after an independently confirmed pipe."""
    items = frame["instances"]
    for p in prompts:
        if p["label"] != "pipe" or "projection" not in p:
            continue
        _, _, w, h = p["bbox"]
        if max(w, h) < 10 * min(w, h):
            continue
        pipe = _tile_mask(frame, raw, p, segment, encode)
        if not pipe:
            return
        parent_index, pane_index = pair
        parent, pane = items[parent_index], items[pane_index]
        # Keep the exact union and all supporting evidence of the window.
        merged = encode(dict(label="window", confidence=parent["detectorScore"]), bitmap(parent) | bitmap(pane),
                        min(parent["predictedIoU"], pane["predictedIoU"]))
        if not merged or merged["review"]:
            return
        trial = items.copy()
        trial[parent_index] = dict(parent, **merged, pane=pane)
        trial.pop(pane_index)
        apply(dict(frame, instances=trial), [pipe], [p], focus, limit)
        if len(trial) == len(items):
            items[:] = trial
        return


def _recheck_seat(frame, raw, segment, encode):
    """Overlapping seats can hide the second seat back in a whole-frame mask."""
    width, height = frame["width"], frame["height"]
    items = frame["instances"]
    seats = [(i, m) for i, m in enumerate(items) if m["label"] == "stool" and
             not m.get("confirmation") and not m["review"]]
    if len(seats) < 2:
        return
    for idx, old in sorted(seats, key=lambda pair: pair[1]["predictedIoU"]):
        x, y, a, b = old["bboxPx"]
        w, h = a-x+1, b-y+1
        if (old["detectorScore"] < .4 or old["predictedIoU"] >= .75 or h <= w or
                not .2 * height <= h <= .5 * height or w > width / 2):
            continue
        original = bitmap(old)
        others = [bitmap(m) for j, m in seats if j != idx]
        if not any(np.count_nonzero(mask & original) >= .25 * old["areaPx"] for mask in others):
            continue
        proposal = dict(label="stool", confidence=old["detectorScore"], bbox=[x, y, w, h])
        new = _tile_mask(frame, raw, proposal, segment, encode, quadrant=True)
        if not new:
            continue
        if new["predictedIoU"] < old["predictedIoU"] + .05:
            return
        pixels = bitmap(new)
        if np.count_nonzero(original & pixels) < .9 * old["areaPx"]:
            return
        more = np.zeros_like(pixels)
        more[y:b+1, x:a+1] = pixels[y:b+1, x:a+1]
        for mask in others:
            more &= ~mask
        if .04 <= np.count_nonzero(more & ~original) / old["areaPx"] <= .4:
            merged = encode(proposal, original | more, old["predictedIoU"])
            if merged and not merged["review"]:
                items[idx] = dict(old, **merged, detail=dict(prompt=proposal["bbox"], componentIoU=new["predictedIoU"]))
        return


def _recheck_water(frame, raw, target, sources, segment, cv2):
    """Try contrast-normalized registration when glare obscures the waterline."""
    items = frame["instances"]
    local = [(j, m) for j, m in enumerate(items) if m["label"] == "pond"]
    if len(local) != 1 or target is None:
        return
    index, old = local[0]
    x, _, a, _ = old["bboxPx"]
    width, height = frame["width"], frame["height"]
    if (old["review"] or old.get("confirmation") or old["predictedIoU"] >= .75 or
            old["detectorScore"] < .55 or a - x < .8 * width or np.median(target[0]) < 180):
        return
    # Equalize for keypoints only. Photos and SAM inputs stay untouched.
    registered = []
    for other, features in sources:
        if features is None or other["sha256"] == frame["sha256"]:
            continue
        water = [m for m in other["instances"] if m["label"] == "pond" and not m["review"]
                 and not m.get("confirmation") and m["predictedIoU"] >= .80]
        if water:
            registered.append((dict(other, instances=water), _describe(cv2.equalizeHist(features[0]), cv2)))
    if not registered:
        return
    enhanced = _describe(cv2.equalizeHist(target[0]), cv2)
    trial = dict(frame, instances=[m for m in items if m is not old])
    for prompt in project(enhanced, trial, registered, cv2):
        for new in segment(raw, (width, height, [prompt]))[2]:
            # Use the compact-subject registration gate, with a stricter
            # SAM requirement. The new outline must reduce the original spill.
            if (new["label"] != "pond" or new["review"] or new["areaPx"] >= old["areaPx"] or
                    not .85 <= new["predictedIoU"] <= 1):
                continue
            pixels, expected = bitmap(new), prompt["projection"]
            if (np.count_nonzero(pixels & bitmap(old)) < .25 * min(old["areaPx"], new["areaPx"]) or
                    np.count_nonzero(pixels & expected) < .80 * np.count_nonzero(pixels | expected)):
                continue
            items[index] = dict(new, confirmation=prompt["confirmation"])
            return


def project(target, frame, neighbours, cv2, *, pack=None, workers=None, resolve=None, encode=None, limit=12):
    """Use a neighbouring observation as a *box prompt*, never as the result.

    The photograph must register globally and locally on textured object pixels.
    SAM must still find a matching, distinct mask in the target photograph.
    """
    if target is None:
        return []
    gray = target[0]
    height, width = gray.shape
    candidates = []
    sources = [(other, source) for other, source in neighbours
               if source is not None and gray.shape == source[0].shape and
               other["sha256"] != frame["sha256"] and
               any(not it["review"] and it["predictedIoU"] >= .50 for it in other["instances"])]
    # Resolve in input order, including ties. The workers read only image
    # data and never share mutable detector state, masks or file handles.
    def align(row):
        return _alignment(row[1], target, cv2)

    aligned = workers.map(align, sources) if workers else map(align, sources)
    for (other, source), pair in zip(sources, aligned):
        if not pair:
            continue
        for bit, old in enumerate(other["instances"]):
            if old["review"] or old["predictedIoU"] < .50:
                continue
            score = old["detectorScore"] * old["predictedIoU"]
            candidates.append((score, old, source[0], pair, other, bit))
    if resolve is not None and candidates:
        _resolve_shape(resolve, gray, candidates, cv2)
        if encode:
            _split_trunks(resolve, gray, candidates, cv2, encode, limit)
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


def _small_towel(item, width, height):
    if (item["label"] != "towel" or item.get("review") or item.get("confirmation") or
            item.get("confidence", item.get("detectorScore", 1)) >= .45):
        return False
    x, y, right, bottom = _extent(item)
    return (right + 1 - x) * (bottom + 1 - y) <= .015 * width * height


def towel_query(labels, items, width, height):
    """Budget a contrast check for a weak, small textile in a bathroom."""
    if ("towel" in labels and any(it["label"] in {"bathtub", "toilet", "sink"}
                                  and not it.get("review") for it in items) and
            any(_small_towel(it, width, height) for it in items)):
        return ("bath towel", "bathroom scale", "bath mat", "soap dish", "bottle")
    return ()


def _review_towels(frame, query, checks, threshold):
    """Do not label the competing item. Ask for another view of a disputed towel."""
    for item in frame["instances"]:
        if not _small_towel(item, frame["width"], frame["height"]):
            continue
        x, y, right, bottom = item["bboxPx"]
        box = (x, y, right + 1, bottom + 1)
        competitors = []
        for check in checks:
            if check["label"] not in query or not threshold <= check["confidence"] <= 1:
                continue
            l, t, w, h = check["bbox"]
            other = (l, t, l + w, t + h)
            if min(_fraction(box, other), _fraction(other, box)) >= .8:
                competitors.append(check)
        if (competitors and not any(c["label"] == "bath towel" for c in competitors) and
                max(c["confidence"] for c in competitors) >= item["detectorScore"] - .05):
            item["review"] = ["needs-another-view"]


def _review_glare(frame, checked):
    """Hold weak bathroom tags on nearly featureless highlights for a different exposure."""
    gray = None
    for item in frame["instances"]:
        if item["review"] or item["label"] not in {"towel", "sink"} or item["detectorScore"] >= .4:
            continue
        if gray is None:
            with Image.open(io.BytesIO(checked(frame))) as image:
                gray = np.asarray(image.convert("L"))
        values = gray[bitmap(item)]
        if values.size and np.mean(values >= 240) >= .90:
            item["review"] = ["needs-another-view"]


def _clipped_stump(frame, focus):
    """Only contest a weak, unconfirmed edge fragment outside the user's focus."""
    if "tree stump" in focus:
        return None
    candidates = [it for it in frame["instances"] if it["label"] == "tree stump"]
    if len(candidates) != 1:
        return None
    it = candidates[0]
    left, _, right, _ = it["bboxPx"]
    if (not it.get("confirmation") and not it["review"] and not it.get("focusLabel")
            and it["detectorScore"] < .40 and (left == 0 or right == frame["width"] - 1)):
        return it


def _terrain_witnesses(frame, local, target, sources, cv2):
    """Two distinct originals must contradict the fragment at its actual location."""
    gray = target[0]
    shape = (frame["width"], frame["height"])
    fragment = bitmap(local)
    votes = {}
    for photo, features in sources:
        key = photo["sha256"]
        if (features is None or features[0].shape != gray.shape or
                (photo["width"], photo["height"]) != shape or key == frame["sha256"] or key in votes):
            continue
        pair = _alignment(features, target, cv2)
        if pair is None:
            continue
        h, _ = pair
        aligned = cv2.warpPerspective(features[0], h, shape)
        if not _correlated(gray, aligned, fragment):
            continue
        for item in photo["instances"]:
            if (item["label"] not in {"tree trunk", "rock", "tree stump"} or item["review"] or
                    item.get("confirmation") or not .65 <= (item.get("predictedIoU") or 0) <= 1):
                continue
            region = cv2.warpPerspective(bitmap(item).astype(np.uint8), h, shape,
                                         flags=cv2.INTER_NEAREST).astype(bool)
            if np.count_nonzero(fragment & region) < .60 * np.count_nonzero(fragment | region):
                continue
            if item["label"] == "tree stump" or any(item["label"] != v[0] for v in votes.values()):
                return []
            # Keep looking for contradictory votes, retaining at most two images.
            if len(votes) < 2:
                votes[key] = (item["label"], photo, h, aligned)
    if len(votes) != 2 or not any(_changed_view(vote[2], shape) for vote in votes.values()):
        return []
    return list(votes.values())


def _correlated(a, b, pixels):
    x, y = a[pixels], b[pixels]
    return x.size >= 64 and min(x.std(), y.std()) >= 5 and np.corrcoef(x, y)[0, 1] >= .90


def _terrain_projection(witness, target, label, labels, checked, detail, segment, threshold, cv2):
    """Independently detect on the source JPEG. A propagated mask can never seed a prompt."""
    _, source, h, aligned = witness
    shape = (source["width"], source["height"])
    crops = [region for region in _ground_crop(labels, source["instances"], *shape, staged=True)
             if label in region[1].values()]
    if not crops:
        return
    raw = checked(source)
    for region in crops:
        candidates = [p for p in detail(raw, source["file"], region)
                      if p["label"] == label and threshold <= p["confidence"] <= 1]
        if len(candidates) != 1:
            continue
        masks = segment(raw, (*shape, candidates))[2]
        if (len(masks) != 1 or masks[0]["review"] or masks[0]["label"] != label or
                not .60 <= (masks[0].get("predictedIoU") or 0) <= 1):
            continue
        region_mask = cv2.warpPerspective(bitmap(masks[0]).astype(np.uint8), h, shape,
                                         flags=cv2.INTER_NEAREST).astype(bool)
        if _correlated(target[0], aligned, region_mask):
            return region_mask, candidates[0]["confidence"], _local_tracks(target[0], aligned, region_mask, cv2)


def _verify_terrain(frame, raw, target, sources, labels, focus, checked, detail, segment, encode, threshold, cv2):
    local = _clipped_stump(frame, focus)
    if local is None or target is None:
        return
    votes = _terrain_witnesses(frame, local, target, sources, cv2)
    if not votes:
        return
    # A trunk at the edge can obscure a separate, short stump. On a rocky
    # floor, moss may have been absorbed into a general rock mask.
    label = "tree stump" if votes[0][0] == "tree trunk" else "moss"
    items = frame["instances"]
    if label not in labels or any(m is not local and m["label"] == label for m in items):
        return
    evidence = []
    for vote in votes:
        projection = _terrain_projection(vote, target, label, labels, checked, detail, segment, threshold, cv2)
        if projection is None:
            return
        evidence.append(projection)
    if not any(e[2] for e in evidence):
        return
    a, b = (e[0] for e in evidence)
    if np.count_nonzero(a & b) < .45 * np.count_nonzero(a | b):
        return
    strongest = max(evidence, key=lambda e: e[1])
    prompt = dict(label=label, confidence=min(e[1] for e in evidence),
                  bbox=list(cv2.boundingRect(strongest[0].astype(np.uint8))))
    result = segment(raw, (frame["width"], frame["height"], [prompt]))[2]
    if (len(result) != 1 or result[0]["review"] or result[0]["label"] != label or
            not .75 <= (result[0].get("predictedIoU") or 0) <= 1):
        return
    mask = result[0]
    pixels = bitmap(mask).copy()
    if (np.count_nonzero(pixels & strongest[0]) < .75 * np.count_nonzero(pixels | strongest[0]) or
            np.count_nonzero(pixels & a & b) < .65 * pixels.sum() or np.any(pixels & bitmap(local))):
        return
    if label == "moss":
        image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
        if image is None or image.shape[:2] != pixels.shape:
            return
        # Measure colour support before removing other subjects, then
        # score only the common visible footprint. A leaf already assigned
        # to a shrub cannot be reused as evidence for the exposed rock.
        green = cv2.inRange(cv2.cvtColor(image, cv2.COLOR_BGR2HSV), (28, 35, 20), (55, 255, 245)) != 0
        if np.count_nonzero(pixels & green) < .15 * mask["areaPx"]:
            return
        pixels &= a & b
        for it in items:
            if it["label"] != "rock":
                pixels &= ~bitmap(it)
        available = np.count_nonzero(pixels)
        pixels &= green
        if np.count_nonzero(pixels) < max(.009 * pixels.size, .15 * available):
            return
        mask = encode(prompt, pixels, mask["predictedIoU"])
        if not mask or mask["review"]:
            return
    else:
        x, y, right, bottom = mask["bboxPx"]
        if (not .002 <= pixels.mean() <= .04 or not .6 <= (right - x + 1) / (bottom - y + 1) <= 1.8 or
                any(np.count_nonzero(pixels & bitmap(it)) > .45 * min(it["areaPx"], mask["areaPx"])
                    for it in items if it["label"] != "forest path" or it["areaPx"] < mask["areaPx"] * 8)):
            return
    names = [v[1]["file"] for v in votes]
    items[items.index(local)] = dict(mask, confirmation="registered:" + names[0], witnesses=names,
                                      alternative={k: local[k] for k in ("label", "bboxPx", "detectorScore")})


def revisit(frames, load, detect, segment, labels, focus, threshold, limit, *, cv2=None, detail=None, encode=None):
    """Bound photo memory and prohibit chaining a recovery into another photo."""
    from contextlib import nullcontext

    # More threads on top of a threaded OpenCV build cause oversubscription.
    # Single-threaded OpenCV can instead prepare independent views together.
    parallel = cv2 is not None and len(frames) > 1 and getattr(cv2, "getNumThreads", lambda: 0)() == 1
    with (ThreadPoolExecutor(max_workers=3) if parallel else nullcontext()) as workers:
        _revisit(frames, load, detect, segment, labels, focus, threshold, limit, cv2, detail, encode, workers)


def _revisit(frames, load, detect, segment, labels, focus, threshold, limit, cv2, detail, encode, workers):
    import hashlib
    import time

    def checked(frame):
        raw = load(frame["file"])
        if hashlib.sha256(raw).hexdigest() != frame["sha256"]:
            raise ValueError("Keyframe changed before mask recovery")
        return raw

    # A suspect highlight must never become a registered prompt, even if
    # the photograph containing it appears later in the job.
    for frame in frames:
        _review_glare(frame, checked)
        # A disputed label must never seed another view. Keep the one
        # whole-photo retry budget and give positive recovery priority.
        query = towel_query(labels, frame["instances"], frame["width"], frame["height"])
        if query and not retry_queries(labels, frame["instances"]):
            started = time.monotonic()
            _review_towels(frame, query, detect(checked(frame), frame["file"], query), threshold)
            frame["elapsedMs"] += round((time.monotonic() - started) * 1000)
    originals = [dict(f, instances=list(f["instances"])) for f in frames]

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
        central = _central_rock(labels, frame["instances"], *shape) if detail else None
        if terrain and not _terrain_needed(frame["instances"], terrain):
            terrain = None
        queries = retry_queries(labels, frame["instances"])
        counter = ("checkout counter" in queries and any(it["label"] == "stool" and not it["review"]
                                                     for it in frame["instances"]))
        if queries and (_can_add(frame, focus, limit) or counter):
            checks = detect(raw, frame["file"], queries)
            if counter:
                _counter_recheck(frame, raw, checks, segment, focus, threshold)
            chosen = select(frame, checks, labels, threshold)
            if _can_segment(frame, chosen, focus, limit):
                masks = segment(raw, (*shape, chosen))[2]
                apply(frame, masks, chosen, focus, limit)
        # Only attempt local registration for ordinary-sized photographs.
        sources = []
        target = None
        slot_available = _can_add(frame, focus, limit)
        contest = (detail and encode and "forest path" in labels and
                   _clipped_stump(frame, focus) is not None)
        pane = (_nested_pane(frame["instances"]) if encode and "pipe" in labels and
                len(frame["instances"]) == limit and not slot_available else None)
        if cv2 is not None and max(shape) <= 1600 and (slot_available or terrain or central or pane or contest):
            nearby = range(max(0, index - 4), min(len(frames), index + 5))
            cache = {i: v for i, v in cache.items() if i in nearby}
            missing = [i for i in nearby if i not in cache and
                       shape == (originals[i]["width"], originals[i]["height"])]
            # Keep the file reader on the calling thread. Bound concurrent
            # JPEG buffers separately from the nine-entry descriptor cache.
            for start_index in range(0, len(missing), 3):
                batch = missing[start_index:start_index + 3]
                if workers and len(batch) > 1:
                    jobs = {i: workers.submit(_features, checked(originals[i]), cv2) for i in batch}
                    cache.update((i, job.result()) for i, job in jobs.items())
                    del jobs
                else:
                    for i in batch:
                        cache[i] = _features(checked(originals[i]), cv2)
            sources = [(originals[i], cache[i]) for i in nearby if i != index and i in cache
                       and shape == (originals[i]["width"], originals[i]["height"])]
            target = cache[index]
            if pane:
                projected = project(target, originals[index], sources, cv2, pack=pack, workers=workers)
                _recover_pipe(frame, raw, pane, projected, segment, encode, focus, limit)
            prompts = project(target, originals[index], sources, cv2, pack=pack, workers=workers,
                              resolve=frame, encode=encode, limit=limit) if slot_available else []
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
        if central and target is not None:
            independent = [(f, source) for f, source in sources if f["sha256"] != frame["sha256"]]
            _confirm_rock(frame, raw, central, target, independent, cv2, detail, segment, threshold, focus)
        if detail and encode and target is not None and len(frame["instances"]) < limit:
            _foliage(frame, raw, target[0], labels, threshold, cv2, detail, segment, encode)
        if detail and encode and cv2 is not None and len(frame["instances"]) < limit:
            for crop in detail_crops(labels, frame["instances"], *shape):
                _detail(frame, raw, crop, threshold, cv2, detail, segment, encode, limit)
        if detail and encode and cv2 is not None:
            _recheck_seat(frame, raw, segment, encode)
            _recheck_water(frame, raw, target, sources, segment, cv2)
            for crop in _ground_crop(labels, frame["instances"], *shape):
                _ground_detail(frame, raw, crop, threshold, cv2, detail, segment, encode, focus, limit)
        if contest and target is not None:
            _verify_terrain(frame, raw, target, sources, labels, focus, checked, detail, segment,
                            encode, threshold, cv2)
        frame["elapsedMs"] += round((time.monotonic() - start) * 1000)
