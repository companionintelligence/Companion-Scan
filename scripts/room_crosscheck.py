"""Fuse two independent mask passes. Only promote repeatable RGB-D observations."""
import base64
import io
import json

import numpy as np
from PIL import Image

from mask_geometry import pose
from scan_tag_models import RF_SMALL, REVISIONS

RF = "rf-detr-seg-small"
SAM = "grounded-sam2"
ALIASES = {"tv": "monitor", "dining table": "table", "couch": "sofa"}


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
    observations = []
    for name, index in group["views"].items():
        frame = frames[name]
        point, _ = pose(rows[name][0]["pose"])
        observations.append((frame["sha256"], point, frame["instances"][index]))
    if not any(a != b and np.linalg.norm(p-q) >= 0.05 for a, p, _ in observations for b, q, _ in observations):
        return "needs-another-view"
    if any("confirmedBy" in mask for _, _, mask in observations):
        return None
    strong = {digest for digest, _, mask in observations if mask["detectorScore"] >= 0.55}
    # Prompted room fixtures often receive low text scores. Require stable masks on four distinct photos.
    stable = {digest for digest, _, mask in observations if mask["maskSource"] == SAM
              and mask["detectorScore"] >= 0.30 and mask["predictedIoU"] >= 0.85}
    if len(stable) < 4 and any("alternativeLabels" in m for _, _, m in observations) and len(strong) < 4:
        return "conflicting-label"
    if len(strong) < 2 and len(stable) < 4:
        return "weak-evidence"
    return None


def review_groups(groups, frames, rows):
    """Disambiguate masks that described the same 3D volume under different labels."""
    kept = []
    occupied = []
    # Prefer repeated evidence. Overlap relative to the union protects small items on a large surface.
    for group in sorted(groups, key=lambda g: (-len(g["views"]), -g["confidence"])):
        reason = review(group, frames, rows)
        if not reason:
            cells = {tuple(cell[:3]) for cell in group["cells5cm"]}
            for other in occupied:
                shared = len(cells & other)
                if shared >= 3 and shared >= 0.70 * (len(cells) + len(other) - shared):
                    reason = "overlapping-object"
                    break
            else:
                kept.append(group)
                occupied.append(cells)
                continue
        for name, index in group["views"].items():
            frames[name]["instances"][index]["review"].append(reason)
    return kept
