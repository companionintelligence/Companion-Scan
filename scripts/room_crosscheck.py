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
from room_furniture import consolidate
from room_art import check_art, art_support

RF = "rf-detr-seg-small"
SAM = "grounded-sam2"
ALIASES = {"tv": "monitor", "dining table": "table", "couch": "sofa"}
STORAGE = {"cabinet", "shelf", "dresser"}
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


def trim_storage(group):
    """One broad view can extend a storage unit far beyond the corroborated run."""
    if group["label"] not in STORAGE:
        return
    cells = np.asarray(group["cells5cm"])
    shared = cells[cells[:, 3] >= 2, :3]
    if len(shared) < 100:
        return
    low, high = np.quantile((shared + 0.5) * 0.05, [0.02, 0.98], axis=0)
    span = max(group["visibleSizeM"]["x"], group["visibleSizeM"]["z"])
    supported = max(high[0] - low[0], high[2] - low[2])
    if supported >= 0.4 and span >= 2 * supported:
        fit_bounds(group, low, high)


def fit_bounds(group, low, high):
    # Never expand the measured extent to the edges of the quantized cells.
    for k, lo, hi in zip("xyz", low, high):
        origin = group["worldPos"][k]
        radius = group["visibleSizeM"][k] / 2
        lo, hi = max(lo - 0.025, origin - radius), min(hi + 0.025, origin + radius)
        if hi > lo:
            group["worldPos"][k] = round(float((lo + hi) / 2), 5)
            group["visibleSizeM"][k] = round(float(hi - lo), 5)


def fit_surface(group):
    """Use repeated depth to identify a tabletop or wall art behind foreground clutter.

    This refines only the visible bounding box. Keep the unfiltered votes
    for duplicate and collision checks, including votes outside this slab.
    """
    if group["label"] not in ("table", "painting") or len(group["views"]) < 2:
        return False
    cells = np.asarray(group["cells5cm"])
    repeated = cells[:, 3] >= 2
    if repeated.sum() < 10:
        return False
    if group["label"] == "table":
        bins = cells[:, 1:2]
    else:
        # Vote over gravity-aligned planes at five degree intervals. Each
        # repeated cell votes once, even if one angle was photographed often.
        xz = cells[:, (0, 2)]
        theta = np.arange(36) * np.pi / 36
        bins = np.rint((xz - xz.mean(axis=0)) @ np.vstack((np.cos(theta), np.sin(theta))))

    def peak(axis):
        positions, counts = np.unique(bins[repeated, axis], return_counts=True)
        index = counts.argmax()
        return counts[index], axis, positions[index]

    count, axis, offset = max(map(peak, range(bins.shape[1])))
    near = np.abs(bins[:, axis] - offset) <= 1
    if group["label"] == "table":
        # Reject narrow leg and shelf edges even if their heights repeat.
        span = np.ptp(cells[near & repeated][:, (0, 2)], axis=0)
        # Low angles include the legs and floor between them. Let a large,
        # independently measured top outweigh those one-view samples.
        broad = (span.min() >= 10 and count >= 100 and near[repeated].mean() >= .55
                 and len(group["views"]) >= 3)
        if (count < max(30, 0.35 * repeated.sum()) or span.min() < 4 or
                near.mean() < (0.35 if broad else 0.50)):
            return False
    elif near.mean() < 0.40 or near[repeated].mean() < 0.55 or np.ptp(cells[near, 1]) < 2:
        return False

    if not near.all():
        fit_bounds(group, *np.quantile((cells[near, :3] + 0.5) * 0.05, [0.02, 0.98], axis=0))
    return True


def fixture_support(group, observations, pairs, fitted):
    """A high-quality pair can resolve a weak prompt or one disputed view of wall art."""
    painting = group["label"] == "painting"
    if painting:
        if (not fitted or group["visibleSizeM"]["y"] >= 1.8 or
                sum("alternativeLabels" in m for _, _, m in observations.values()) > 1):
            return False
        if art_support(group, observations, pairs):
            return True
    elif group["label"] in STORAGE:
        if any("alternativeLabels" in m for _, _, m in observations.values()):
            return False
    else:
        return False

    cells = group["_cells"]
    for a, b in pairs:
        masks = [observations[n][2] for n in (a, b)]
        if any(m["maskSource"] != SAM or "alternativeLabels" in m for m in masks):
            continue
        low, high = sorted(m["detectorScore"] for m in masks)
        quality = min(m["predictedIoU"] for m in masks)
        common = overlap(cells[a], cells[b])
        if painting:
            if (low >= 0.35 and high >= 0.38 and quality >= 0.88 and
                    common >= (0.50 if low >= 0.55 else 0.75) and len(cells[a] & cells[b]) >= 10):
                return True
        elif (low >= 0.30 and high >= 0.35 and quality >= 0.95 and
              common >= 0.55 and len(cells[a] & cells[b]) >= 60):
            # Require relief of at least one voxel on both horizontal axes.
            # Closed doors and flat walls are repeatable rectangles too.
            xz = np.asarray(list(cells[a] | cells[b]))[:, (0, 2)]
            if np.linalg.eigvalsh(np.cov(xz.T)).min() > 1:
                return True
    return False


def review(group, frames, rows, *, fitted=False):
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
    # Both passes can propose both chair and sofa on the same upholstered
    # seat. Agreement on a mask is not independent agreement on the label.
    if group["label"] == "sofa" and max(group["visibleSizeM"][k] for k in "xz") < 1.0:
        complete = set()
        for name, (_, _, mask) in observations.items():
            if "chair" not in mask.get("alternativeLabels", ()):
                break
            frame = frames[name]
            box = mask.get("bboxPx")
            if box and min(box[0], box[1], frame["width"]-1-box[2], frame["height"]-1-box[3]) > 0:
                complete.add(name)
        else:
            if any(a in complete and b in complete for a, b in pairs):
                return "conflicting-label"
    if any("confirmedBy" in mask for _, _, mask in observations.values()):
        return None
    strong = {digest for digest, _, mask in observations.values() if mask["detectorScore"] >= 0.55}
    stable = {name for name, (_, _, mask) in observations.items() if mask["maskSource"] == SAM
              and mask["detectorScore"] >= 0.30 and mask["predictedIoU"] >= 0.85}
    if len(strong) >= 4 or len({observations[name][0] for name in stable}) >= 4:
        return None
    if fixture_support(group, observations, pairs, fitted):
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


def projection(cells, name, index, frames, rows, cache, visible_fraction, *, full_denominator=False):
    """Compute overlap with a mask, optionally penalizing off-screen cells."""
    points = (np.asarray(cells)[:, :3] + 0.5) * 0.05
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
        return position, None
    key = (name, index)
    if key not in cache:
        cache[key] = footprint(frame["instances"][index], (w, h))
    mask = cache[key]
    pixels = mask[(v[visible]*mask.shape[0]).astype(int), (u[visible]*mask.shape[1]).astype(int)]
    if full_denominator:
        return position, np.count_nonzero(pixels) / len(points)
    return position, pixels.mean()


def projected_views(cells, group, frames, rows, cache, *, visible_fraction=0.50, corroborate=False):
    """Count views in which the measured surface falls inside another silhouette."""
    hits = {}
    for name, index in group["views"].items():
        frame = frames[name]
        position, score = projection(cells, name, index, frames, rows, cache, visible_fraction)
        if score is None:
            continue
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


def uncertain_crop(group, frames, rows):
    """Keep weak, edge-clipped furniture crops in photos until a wider view resolves them."""
    if group["label"] not in STORAGE | {"bed"} or group["confidence"] >= 0.70:
        return False
    for name, index in group["views"].items():
        frame, row = frames[name], rows[name][0]
        if not row.get("simulated") and row.get("scaleMode") not in ("native-metric", "webxr-metric"):
            return False
        box = frame["instances"][index].get("bboxPx")
        # One complete view is enough to exempt a small piece of furniture.
        if not box or min(box[0], box[1], frame["width"]-1-box[2], frame["height"]-1-box[3]) > 0:
            return False
    if group["label"] in STORAGE:
        size = group["visibleSizeM"]
        return size["y"] < 0.20 and max(size["x"], size["z"]) < 0.40
    # Project occupied cells onto the principal horizontal axes. A rotated
    # console can look broad in a world-aligned box. Trim isolated depth noise.
    xz = np.asarray(group["cells5cm"], dtype=float)[:, (0, 2)] * 0.05
    _, axes = np.linalg.eigh(np.cov(xz.T))
    low, high = np.quantile(xz @ axes, [0.02, 0.98], axis=0)
    short, long = sorted(high-low)
    return short < 0.60 or long < 1.25


def storage_pairs(groups, frames, rows):
    """A drawer unit may be called a dresser from the front and a cabinet from the side."""
    singles = []
    for group in groups:
        if len(group["views"]) != 1 or group["label"] not in ("cabinet", "dresser"):
            continue
        name, index = next(iter(group["views"].items()))
        mask = frames[name]["instances"][index]
        if (mask["maskSource"] == SAM and mask["detectorScore"] >= 0.35 and
                mask["predictedIoU"] >= 0.95 and not mask.get("confirmedBy")):
            singles.append((group, name, mask))

    partners = [[] for _ in singles]
    for i, j in combinations(range(len(singles)), 2):
        a, n, left = singles[i]
        b, m, right = singles[j]
        if (a["label"] == b["label"] or frames[n]["sha256"] == frames[m]["sha256"] or
                len(left.get("alternativeLabels", [])) + len(right.get("alternativeLabels", [])) > 1 or
                any(abs(a["worldPos"][k]-b["worldPos"][k]) > 0.15 for k in "xyz")):
            continue
        p, q = (pose(rows[name][0]["pose"])[0] for name in (n, m))
        if np.linalg.norm(p-q) < 0.10:
            continue
        x, y = a["_cells"][n], b["_cells"][m]
        if len(x & y) < max(100, 0.55 * max(len(x), len(y))):
            continue
        # Both views must resolve a substantial body rather than a flat panel.
        if any(np.linalg.eigvalsh(np.cov(np.asarray(list(v))[:, (0, 2)].T)).min() <= 1 for v in (x, y)):
            continue
        partners[i].append(j)
        partners[j].append(i)

    # No best-effort tie breaks between several possible cabinets.
    for i, choices in enumerate(partners):
        if len(choices) != 1 or choices[0] <= i or len(partners[choices[0]]) != 1:
            continue
        yield join_storage(singles[i][0], singles[choices[0]][0], frames)


def join_storage(a, b, frames):
    (n, i), (m, j) = (next(iter(g["views"].items())) for g in (a, b))
    left, right = frames[n]["instances"][i], frames[m]["instances"][j]
    label = a["label"] if a["label"] == b["label"] else "cabinet"
    x, y = a["_cells"][n], b["_cells"][m]
    low, high = np.quantile((np.asarray(list(x | y)) + 0.5) * 0.05, [0.02, 0.98], axis=0)
    for mask in (left, right):
        mask.setdefault("sourceLabel", mask["label"])
        mask["label"] = label
    return dict(label=label, views=a["views"] | b["views"], _cells=a["_cells"] | b["_cells"],
               confidence=max(a["confidence"], b["confidence"]),
               worldPos=dict(zip("xyz", ((low+high)/2).round(5).tolist())),
               visibleSizeM=dict(zip("xyz", (high-low).round(5).tolist())),
               cells5cm=[[*v, int(v in x) + int(v in y)] for v in sorted(x | y)])


def duplicate_rank(group, frames, rows, confirmed):
    """Rank already accepted same-label alternatives. Lower is better."""
    size = len(group["cells5cm"])
    evidence = 0
    if group["label"] in STORAGE | {"bed", "sofa"}:
        # A narrow view of bulky furniture can hide most of its extent.
        # Prefer coverage at equal corroboration. With only one detector,
        # prefer consistent geometry over the largest possible footprint.
        if confirmed:
            evidence = size
        else:
            cells = group["_cells"]
            points = {n: pose(rows[n][0]["pose"])[0] for n in group["views"]}
            for a, b in combinations(points, 2):
                if frames[a]["sha256"] == frames[b]["sha256"] or np.linalg.norm(points[a]-points[b]) < 0.05:
                    continue
                shared = len(cells[a] & cells[b])
                if shared:
                    evidence = max(evidence, shared / (len(cells[a]) + len(cells[b]) - shared))
    return -min(2, confirmed), -evidence, -confirmed/len(group["views"]), -size


def complementary_pair(left, right, frames, rows, cache, *, lamp=False):
    """Two crops can have a small IoU while resolving the same measured surface.

    Verify the visible parts against the other photo. Require relief within the
    shared region itself so a flat door or wall does not confirm a cabinet.
    """
    (a, i, x), (b, j, y) = left, right
    if a == b or frames[a]["sha256"] == frames[b]["sha256"]:
        return False
    masks = [frames[n]["instances"][idx] for n, idx in ((a, i), (b, j))]
    if any(m["maskSource"] != SAM or m.get("alternativeLabels") or not m.get("maskPng")
           or m["predictedIoU"] < 0.85 or m["detectorScore"] < 0.30 for m in masks):
        return False
    shared = x & y
    if len(shared) < max(60, 0.18 * max(len(x), len(y))):
        return False
    voxels = np.array(sorted(shared))
    if np.ptp(voxels[:, 1]) < 4 or np.linalg.eigvalsh(np.cov(voxels[:, (0, 2)].T)).min() < 0.5:
        return False
    # At least a quarter of each cloud must be in the opposite camera.
    p, ab = projection(sorted(x), b, j, frames, rows, cache, 0.25)
    q, ba = projection(sorted(y), a, i, frames, rows, cache, 0.25)
    if ab is None or ba is None or np.linalg.norm(p-q) < 0.10:
        return False
    score = max(m["detectorScore"] for m in masks)
    quality = min(m["predictedIoU"] for m in masks)
    if lamp:
        return score >= 0.35 and quality >= 0.90 and min(ab, ba) >= 0.80
    if min(ab, ba) >= 0.80 and max(ab, ba) >= 0.90:
        return score >= 0.40 or quality >= 0.95
    # A detail crop may describe a single door of a long, clipped cabinet.
    # Accept it only when the wider unit is cropped at a side of the image.
    big, wide = (a, masks[0]) if ab < ba else (b, masks[1])
    box = wide.get("bboxPx")
    return (score >= 0.35 and quality >= 0.90 and min(ab, ba) >= 0.30 and max(ab, ba) >= 0.95
            and len(shared) >= 100 and box is not None and (box[0] == 0 or box[2] == frames[big]["width"]-1))


def complementary_storage(groups, frames, rows, cache):
    """Associate partial cabinet views only when each has just one plausible partner."""
    singles = [g for g in groups if len(g["views"]) == 1 and g["label"] in {"cabinet", "shelf"}]
    matches = [[] for _ in singles]
    for i, j in combinations(range(len(singles)), 2):
        a, b = singles[i], singles[j]
        if abs(a["worldPos"]["y"] - b["worldPos"]["y"]) > 0.15:
            continue
        pair = [(n, idx, g["_cells"][n]) for g in (a, b) for n, idx in g["views"].items()]
        if complementary_pair(*pair, frames, rows, cache):
            matches[i].append(j)
            matches[j].append(i)
    for i, choices in enumerate(matches):
        if len(choices) == 1 and choices[0] > i and len(matches[choices[0]]) == 1:
            yield join_storage(singles[i], singles[choices[0]], frames)


def review_groups(groups, frames, rows):
    """Disambiguate masks that described the same 3D volume under different labels."""
    check_art(groups, frames, rows)

    def reject(group, reason):
        for name, index in group["views"].items():
            frames[name]["instances"][index]["review"].append(reason)

    cache = {}
    candidates = list(storage_pairs(groups, frames, rows))
    paired = {view for candidate in candidates for view in candidate["views"].items()}
    remaining = [g for g in groups if not paired.intersection(g["views"].items())]
    for candidate in complementary_storage(remaining, frames, rows, cache):
        candidates.append(candidate)
        paired.update(candidate["views"].items())
    for group in sorted(remaining, key=lambda g: (-len(g["views"]), -g["confidence"])):
        if paired.intersection(group["views"].items()):
            continue
        fitted = fit_surface(group)
        reason = review(group, frames, rows, fitted=fitted)
        if reason == "weak-evidence" and group["label"] in STORAGE | {"lamp"}:
            observations = [(n, i, group["_cells"][n]) for n, i in group["views"].items()]
            if any(complementary_pair(a, b, frames, rows, cache, lamp=group["label"] == "lamp")
                   for a, b in combinations(observations, 2)):
                reason = None
        if reason:
            reject(group, reason)
        else:
            candidates.append(group)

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
            candidates.sort(key=lambda g: duplicate_rank(g, frames, rows, confirmations(g)))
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
        if uncertain_crop(group, frames, rows):
            reject(group, "weak-evidence")
        else:
            trim_storage(group)
            result.append(group)
    return consolidate(result, frames, rows, projection, cache)
