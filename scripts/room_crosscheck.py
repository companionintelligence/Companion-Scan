"""Fuse two independent mask passes. Only promote repeatable RGB-D observations."""
import base64
import io
import json
from itertools import combinations

import numpy as np
from PIL import Image
from scipy.spatial import cKDTree

from mask_geometry import lens, overlap, pose
from scan_tag_models import RF_SMALL, REVISIONS

RF = "rf-detr-seg-small"
SAM = "grounded-sam2"
ALIASES = {"tv": "monitor", "dining table": "table", "couch": "sofa"}
LARGE_FURNITURE = {"bed", "table", "sofa"}


def read_evidence(path, args, limit):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > limit:
        raise ValueError("Invalid RF-DETR evidence file")
    data = json.loads(path.read_bytes())
    if (data["schemaVersion"] != 1 or data["models"] != {RF_SMALL: REVISIONS[RF_SMALL]} or
            data["engine"] != RF or data["labels"] or data["threshold"] != args.threshold or
            data["sessionId"] != args.session_dir.name or data["scanId"] != args.scan_id or
            [frame["file"] for frame in data["frames"]] != args.frame):
        raise ValueError("RF-DETR evidence does not match this job")
    return data


def footprint(mask, size):
    # Compare silhouettes, not boxes. Objects on top of a desk may be inside its bounding box.
    with Image.open(io.BytesIO(base64.b64decode(mask["maskPng"], validate=True))) as image:
        if image.size != size or image.format != "PNG":
            raise ValueError("Invalid mask dimensions")
        return np.asarray(image.resize((192, 192), Image.Resampling.NEAREST), dtype=bool)


def combine(frame, evidence, limit):
    if any(frame[key] != evidence[key] for key in ("file", "sha256", "width", "height")):
        raise ValueError("Photo changed between mask passes")
    candidates = []
    for source, batch in ((RF, evidence), (SAM, frame)):
        if len(batch["instances"]) > limit:
            raise ValueError("Too many masks")
        for mask in batch["instances"]:
            label = mask["label"]
            candidates.append(dict(mask, maskSource=source, sourceLabel=label, label=ALIASES.get(label, label)))
    # Detector scores are not calibrated across models. Prefer high confidence detections,
    # then the room prompt. Weak conflicting labels need repeated geometric support below.
    candidates.sort(key=lambda m: (bool(m["review"]), m["detectorScore"] < 0.80,
                                   m["maskSource"] != SAM, -m["detectorScore"]))
    kept = []
    for mask in candidates:
        pixels = footprint(mask, (frame["width"], frame["height"]))
        for other, previous in kept:
            same = mask["label"] == other["label"]
            intersection = np.count_nonzero(pixels & previous)
            if not intersection or intersection < (0.50 if same else 0.70) * np.count_nonzero(pixels | previous):
                continue
            if not mask["review"] and not other["review"]:
                if not same:
                    other.setdefault("alternativeLabels", []).append(mask["label"])
                elif other["maskSource"] != mask["maskSource"]:
                    other["confirmedBy"] = mask["maskSource"]
            break
        else:
            kept.append((mask, pixels))
    kept.sort(key=lambda pair: (bool(pair[0]["review"]), "confirmedBy" not in pair[0], -pair[0]["detectorScore"]))
    frame["instances"] = [item for item, _ in kept[:limit]]
    frame["elapsedMs"] += evidence["elapsedMs"]


def review(group, frames, rows):
    """Two different photos at least 5 cm apart. Repetition alone can reinforce hallucinations."""
    observations = {}
    for name, index in group["views"].items():
        frame = frames[name]
        point, _ = pose(rows[name][0]["pose"])
        observations[name] = (frame["sha256"], point, frame["instances"][index])
    pairs = [(a, b) for (a, (u, p, _)), (b, (v, q, _)) in combinations(observations.items(), 2)
             if u != v and np.linalg.norm(p-q) >= 0.05]
    if not pairs:
        return "needs-another-view"
    # Even two agreeing detectors can label a handle or toy as room furniture.
    # Keep the photos when the *entire* measured fragment spans under 25 cm.
    if group["label"] in LARGE_FURNITURE | {"chair"} and max(group["visibleSizeM"].values()) < 0.25:
        return "weak-evidence"
    if any("confirmedBy" in mask for _, _, mask in observations.values()):
        return None
    strong = {digest for digest, _, mask in observations.values() if mask["detectorScore"] >= 0.55}
    stable = {name for name, (_, _, mask) in observations.items() if mask["maskSource"] == SAM
              and mask["detectorScore"] >= 0.30 and mask["predictedIoU"] >= 0.85}
    if len(strong) >= 4 or len({observations[name][0] for name in stable}) >= 4:
        return None
    if any("alternativeLabels" in m for _, _, m in observations.values()):
        return "conflicting-label"
    if len(strong) >= 2:
        return None

    # A weaker prompted label can still describe a fixture. Require direct
    # support between the qualifying photos, never a chain via a third crop.
    cells = group["_cells"]
    for a, b in pairs:
        if a not in stable or b not in stable:
            continue
        masks = [observations[n][2] for n in (a, b)]
        common = overlap(cells[a], cells[b])
        if common >= 0.55 and all(m["detectorScore"] >= 0.40 and m["predictedIoU"] >= 0.90 for m in masks):
            return None
        if (common >= 0.75 and max(m["detectorScore"] for m in masks) >= 0.40 and
                any(observations[c][0] not in (observations[a][0], observations[b][0])
                    and min(overlap(cells[c], cells[n]) for n in (a, b)) >= 0.55 for c in stable)):
            return None
    return "weak-evidence"


def projected_views(cells, group, frames, rows, cache, *, visible_fraction=0.50, corroborate=False):
    """Count views in which the measured surface falls inside another silhouette."""
    points = (np.asarray(cells)[:, :3] + 0.5) * 0.05
    hits = {}
    for name, index in group["views"].items():
        frame, row = frames[name], rows[name][0]
        intrinsics = row["depth"]["intrinsics"] if frame["depthSource"] == "color-frame" else row["intrinsics"]
        w, h = frame["width"], frame["height"]
        fx, fy, cx, cy = lens(intrinsics, w, h)
        position, rotation = pose(row["pose"])
        x, y, z = rotation.inv().apply(points-position).T
        u = (cx + fx*x/np.maximum(-z, 0.1))/w
        v = (cy - fy*y/np.maximum(-z, 0.1))/h
        visible = (z < -0.1) & (u >= 0) & (u < 1) & (v >= 0) & (v < 1)
        if visible.sum() < visible_fraction * len(points):
            continue
        key = (name, index)
        if key not in cache:
            cache[key] = footprint(frame["instances"][index], (w, h))
        mask = cache[key]
        pixels = mask[(v[visible]*mask.shape[0]).astype(int), (u[visible]*mask.shape[1]).astype(int)]
        score = pixels.mean()
        if corroborate:
            if score < 0.25:
                return set()  # a clear counterexample in a different view
            if score >= 0.60 and "confirmedBy" in frame["instances"][index]:
                hits[frame["sha256"]] = (position, score)
        elif score >= 0.70:
            hits[frame["sha256"]] = (position, score)
    if corroborate and not any(max(s, t) >= 0.80 and np.linalg.norm(p-q) >= 0.10
                               for (p, s), (q, t) in combinations(hits.values(), 2)):
        return set()
    return set(hits)


def opposite_sides(a, b, frames, rows, cache):
    """Two surfaces can meet at a seam yet share no exact 5 cm cell."""
    if (a["label"] != b["label"] or a["label"] not in LARGE_FURNITURE or
            a["views"].keys() & b["views"].keys() or
            abs(a["worldPos"]["y"] - b["worldPos"]["y"]) > 0.10):
        return False
    # Require at least three nearby samples in each direction. Reject disjoint
    # furniture if either side does not project into two independently verified
    # masks of the other, or if any clear view contradicts the proposed match.
    v, w = (np.asarray(g["cells5cm"])[:, :3] for g in (a, b))
    if any(np.count_nonzero(cKDTree(x).query(y, p=np.inf)[0] <= 1) < 3 for x, y in ((v, w), (w, v))):
        return False
    left = projected_views(a["cells5cm"], b, frames, rows, cache, corroborate=True)
    right = projected_views(b["cells5cm"], a, frames, rows, cache, corroborate=True)
    return bool(left and right) and not left & right


def duplicate(a, b, shared, frames, rows, cache):
    """Only suppress a competing tag. Never extend its peer's measured geometry."""
    if shared < 3:
        return opposite_sides(a, b, frames, rows, cache)
    na, nb = len(a["cells5cm"]), len(b["cells5cm"])
    iou = shared / (na + nb - shared)
    if iou >= 0.70:
        return True
    if a["label"] != b["label"]:
        # Conflicting names for the same area. A small object resting on
        # furniture should survive even if its whole footprint is contained.
        return iou >= 0.50 or (iou >= 0.25 and any(
            y["label"] in frames[n]["instances"][i].get("alternativeLabels", ())
            for x, y in ((a, b), (b, a)) for n, i in x["views"].items()))

    together = a["views"].keys() & b["views"].keys()
    if any(overlap(a["_cells"][n], b["_cells"][n]) <= 0.10 for n in together):
        return False
    # Require substantial overlap on each axis. Adjacent wall art can share
    # many 5 cm cells along the edge without covering the same visible extent.
    def aligned(axis):
        small, large = sorted((a["visibleSizeM"][axis], b["visibleSizeM"][axis]))
        distance = abs(a["worldPos"][axis] - b["worldPos"][axis])
        # Cover at least 40% of the smaller span, with half a voxel for quantization.
        return distance <= 0.5 * (small + large) - 0.40 * small + 0.025

    if shared >= 0.30 * min(na, nb) and all(aligned(axis) for axis in "xyz"):
        return True
    if together:
        return False
    # Opposite sides of a large object can have very little common depth.
    # Require reciprocal reprojection in at least three different photos.
    # A close crop need not cover half a large object. Only allow this
    # exception if most of its own measured footprint is shared.
    fraction = 0.10 if shared >= 0.55 * min(na, nb) else 0.50
    ab = projected_views(a["cells5cm"], b, frames, rows, cache, visible_fraction=fraction)
    if not ab:
        return False
    ba = projected_views(b["cells5cm"], a, frames, rows, cache, visible_fraction=fraction)
    return bool(ba) and len(ab | ba) >= 3


def uncertain_bed(group, frames, rows):
    """Keep weak, edge-clipped furniture crops in photos until a wider view resolves them."""
    if group["label"] != "bed" or group["confidence"] >= 0.70:
        return False
    for name, index in group["views"].items():
        frame, row = frames[name], rows[name][0]
        if not row.get("simulated") and row.get("scaleMode") not in ("native-metric", "webxr-metric"):
            return False
        box = frame["instances"][index].get("bboxPx")
        # One complete view is enough to exempt a small bed from this check.
        if not box or min(box[0], box[1], frame["width"]-1-box[2], frame["height"]-1-box[3]) > 0:
            return False
    # Project occupied cells onto the principal horizontal axes. A rotated
    # console can look broad in a world-aligned box. Trim isolated depth noise.
    xz = np.asarray(group["cells5cm"], dtype=float)[:, (0, 2)] * 0.05
    _, axes = np.linalg.eigh(np.cov(xz.T))
    low, high = np.quantile(xz @ axes, [0.02, 0.98], axis=0)
    short, long = sorted(high-low)
    return short < 0.60 or long < 1.25


def review_groups(groups, frames, rows):
    """Disambiguate masks that described the same 3D volume under different labels."""
    def reject(group, reason):
        for name, index in group["views"].items():
            frames[name]["instances"][index]["review"].append(reason)

    candidates = []
    for group in sorted(groups, key=lambda g: (-len(g["views"]), -g["confidence"])):
        reason = review(group, frames, rows)
        if reason:
            reject(group, reason)
        else:
            candidates.append(group)
    cache = {}
    def confirmations(group):
        return len({frames[n]["sha256"] for n, i in group["views"].items() if
                    "confirmedBy" in frames[n]["instances"][i]})

    # Resolve conflicting names by independent confirmations, then confidence.
    # Within a label prefer corroborated, broader surfaces over narrow crops.
    for same in (False, True):
        kept = []
        if same:
            # A second distinct confirmation outranks a broad unverified crop.
            # Beyond that, extra shots of one side should not beat full coverage.
            candidates.sort(key=lambda g: (-min(2, confirmations(g)), -confirmations(g)/len(g["views"]),
                                           -len(g["cells5cm"])))
        else:
            candidates.sort(key=lambda g: (-confirmations(g), -g["confidence"] if confirmations(g) else 0))
        for group in candidates:
            cells = {tuple(cell[:3]) for cell in group["cells5cm"]}
            if any((other["label"] == group["label"]) == same and
                   duplicate(group, other, len(cells & occupied), frames, rows, cache)
                   for other, occupied in kept):
                reject(group, "overlapping-object")
            else:
                kept.append((group, cells))
        candidates = [g for g, _ in kept]
    # A held-back crop must not reinstate a competing label on the same surface.
    result = []
    for group in sorted(candidates, key=lambda g: (-len(g["views"]), -g["confidence"])):
        if uncertain_bed(group, frames, rows):
            reject(group, "weak-evidence")
        else:
            result.append(group)
    return result
