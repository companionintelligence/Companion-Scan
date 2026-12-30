"""Review proposals using detector agreement, image crops and multi-view geometry only."""
import argparse
import hashlib
import json
from pathlib import Path
import uuid

import cv2
import numpy as np

from fuse import Depth, clusters, overlap
from hybrid import overlap as box_iou
from model_pins import revisions
from views import W, H, cameras

# These names often share a DINO text token. Use the whole crop for the subcategory.
STRUCTURES = {"building", "greenhouse", "house"}
CONFIRMERS = revisions('owl', 'siglip')


def review(obj, scores, boxes):
    initial = obj["label"]
    label = initial
    best = max(scores, key=scores.get)
    if initial in STRUCTURES and best in STRUCTURES and scores[best] >= scores[initial] + .5:
        label = best
    support = len(set(obj["views"]))
    peer = max((b["confidence"] for b in boxes if b["label"] == label and
                box_iou(b["bbox"], obj["bbox"]) >= .45), default=0.)
    # Treat model scores independently. SigLIP scores are logits, not probabilities.
    crop = best == label and scores[label] >= -5.5 and obj["confidence"] >= .35
    repeat = support >= 4 or (support >= 3 and obj["confidence"] >= .6)
    corroborated = crop or peer >= .30 or (support >= 6 and peer >= .10 and obj["maskIoU"] >= .75)
    if not repeat or not corroborated or obj["confidence"] < .30:
        return None
    evidence = dict(initialLabel=initial, initialScore=obj["confidence"],
                    labelSource="siglip2" if initial != label else "grounding-dino",
                    cropTop=best, cropLogit=scores[label], peerConfidence=round(peer, 5),
                    support=support, inputObjectId=obj["objectId"])
    result = dict(obj, label=label, recognition=evidence)
    if label != initial:
        uid = uuid.uuid5(uuid.NAMESPACE_URL, obj["objectId"] + "/" + label)
        result.update(id="thing-sg-" + uid.hex, objectId=str(uid))
    return result


def nearest(mask, target, depth):
    """Look for a genuine foreground hit, without assigning a default range at a depth cut."""
    ys, xs = np.nonzero(mask)
    if not len(xs):
        return None
    cost = (xs-float(target[0]))**2 + (ys-float(target[1]))**2
    for _ in range(32):
        i = cost.argmin()
        if not np.isfinite(cost[i]):
            break
        x, y = int(xs[i]), int(ys[i])
        hit = depth.cast(x, y)
        if hit:
            return (x, y), *hit
        cost[(xs-x)**2+(ys-y)**2 < 16] = np.inf
    return None


def anchor(obj, group, primary, foreground):
    """Select a single representative pixel. Never use a reference depth or pose."""
    label = obj["label"]
    views = list(group["views"].values())
    if 0 not in group["views"] or len(views) < 3:
        return None
    votes = np.sum(views, axis=0, dtype=np.uint8)
    consensus = (votes*2 >= len(views)).astype("u1")
    x, y, w, h = cv2.boundingRect(primary)
    cx, cy = x + w/2, y + h/2
    clipped = x == 0 or y == 0 or x+w == W or y+h == H
    yy, xx = np.nonzero(primary)
    mean = (xx.mean(), yy.mean())
    if label in STRUCTURES and (not primary[round(mean[1]), round(mean[0])] or
                               foreground[obj["pixel"][1], obj["pixel"][0]]):
        # A single mean across disconnected patches can lie on an occluder.
        # Aim inside the largest visible patch, avoiding uncertain edge pixels.
        visible = primary & (votes >= 2) & (foreground == 0)
        core = cv2.erode(visible, np.ones((3, 3), dtype="u1"))
        count, labels, stats, _ = cv2.connectedComponentsWithStats(core, connectivity=8)
        if count <= 1:
            return None
        index = 1 + np.argmax(stats[1:, cv2.CC_STAT_AREA])
        left, top, width, height, _ = stats[index]
        center = (left + (width-1)/2, top + (height-1)/2)
        return "visible-facade", (labels == index).astype("u1"), center
    if label == "stool":
        return "compact", consensus, (cx, cy)
    if label == "table" and not clipped:
        if not primary[int(cy), int(cx)]:
            return "open-frame", consensus, (cx, cy)
        # Prefer the shared surface when it covers a substantial fraction of
        # the mask. A tiny intersection can be a sliver on a cropped edge.
        shared = (votes == len(views)).astype("u1")
        if cv2.countNonZero(shared) >= .33 * cv2.countNonZero(primary):
            moments = cv2.moments(shared)
            return "shared-surface", shared, (moments["m10"]/moments["m00"], moments["m01"]/moments["m00"])
    return None


def position(obj, group, primary, depth, foreground):
    selection = anchor(obj, group, primary, foreground)
    if selection is None:
        return
    method, mask, target = selection
    hit = nearest(mask, target, depth)
    if not hit:
        return
    pixel, ray, distance = hit
    # Match the exported pixel to the mask actually used to compute it.
    digest = hashlib.sha256(mask.tobytes()).hexdigest()
    agreement = np.mean([overlap(mask, m) for m in group["views"].values()])
    obj["recognition"].update(anchor=method, originalMaskSha256=obj["maskSha256"])
    obj.update(pixel=pixel, ray=ray.tolist(), position=(ray*distance).tolist(), rangeM=distance,
               placement="depth" if distance > 5 else "hit-test", maskSha256=digest,
               maskId=digest[:16], maskIoU=round(float(agreement), 6))


def curate(scenes, scores, boxes, folder):
    # Require outputs of the pinned recognition run, and a distinct result
    # for every frame. Refuse to consume reference objects or old phone feeds.
    catalog = cameras()
    if len(scenes) != len(catalog) or len(catalog) != 15:
        raise ValueError("Expected all 15 capture environments")
    for scene, camera in zip(scenes, catalog):
        name = camera["name"]
        if any(scene[k] != val for k, val in camera.items()) or "projection" in scene:
            raise ValueError("Input camera mismatch")
        provenance = json.loads((folder / "models.json").read_text())
        if scene["models"] != provenance or provenance != {**revisions('dino', 'sam'),
                "vocabulary": "19af54f83da02b4a3c80fcd62bc62fd6cf68d6563e6aa44f40de910633e9096a"}:
            raise ValueError("Expected independently generated grounded observations")
        if set(scores[name]) != {o["objectId"] for o in scene["objects"]}:
            raise ValueError("Mismatched crop scores")
        scene["models"].update(CONFIRMERS)
        rows = json.loads((folder / (name + ".json")).read_text())
        selected = {}
        for obj in scene["objects"]:
            candidate = review(obj, scores[name][obj["objectId"]], boxes[name])
            if candidate:
                key = obj["label"], obj["maskSha256"]
                if key in selected:
                    raise ValueError("Repeated observation")
                selected[key] = candidate
        depth = Depth(scene)
        result = []
        groups = []
        foreground = np.zeros((H, W), dtype=np.uint8)
        for g, mask, _ in clusters(rows, False, True):
            key = g["label"], hashlib.sha256(mask.tobytes()).hexdigest()
            if key not in selected:
                continue
            candidate = selected.pop(key)
            if candidate["label"] in ("tree", "fence", "car"):
                foreground |= mask
            groups.append((candidate, g, mask))
        for candidate, g, mask in groups:
            position(candidate, g, mask, depth, foreground)
            result.append(candidate)
        if selected:
            raise ValueError("Missing detector mask")
        scene["objects"] = result
        print(name, len(result), flush=True)
    return scenes


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("input", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--masks", type=Path, default=Path("grounded-general"))
    p.add_argument("--siglip", type=Path, default=Path("siglip.json"))
    p.add_argument("--owl", type=Path, default=Path("owl.json"))
    opt = p.parse_args()
    result = curate(json.loads(opt.input.read_text()), json.loads(opt.siglip.read_text()),
                    json.loads(opt.owl.read_text()), opt.masks)
    opt.output.write_text(json.dumps(result, indent=2))
