"""Resolve nested masks and check confusing labels in wider views. No review data."""
import argparse
import hashlib
import json
from pathlib import Path

import cv2

from fuse import clusters

PROMPTS = Path(__file__).with_name("confusions.json")
ALTERNATIVES = json.loads(PROMPTS.read_text())


def context_scores(scenes, frames):
    import torch
    from evidence import WORDS, load, siglip

    torch.set_num_threads(3)
    proc, model = load("siglip", Path("siglip"))
    words = WORDS + sorted({alt for choices in ALTERNATIVES.values() for alt in choices} - set(WORDS))
    tight = dict(siglip(proc, model, scenes, frames, words, (.04, .28)))
    wide = dict(siglip(proc, model, scenes, frames, words, (.60, 1.0)))
    return tight, wide


def contrast(label, scores):
    options = ALTERNATIVES.get(label)
    if not options:
        return None
    best = max(options, key=scores.get)
    return dict(label=best, logit=scores[best], margin=round(scores[best]-scores[label], 5))


def verify_label(obj, close, wide):
    """Use margins within each crop scale. Never average CLIP logits with box probabilities."""
    label = obj["label"]
    peer = obj["recognition"]["peerConfidence"]
    tight, context = contrast(label, close), contrast(label, wide)
    obj["recognition"].update(contextLogit=wide[label], alternative=tight, contextAlternative=context)
    if tight and context:
        # Allow strong contextual evidence to reject a plausible isolated crop.
        if ((tight["logit"] > -4 and tight["margin"] >= 2) or
                (context["logit"] > -4 and context["margin"] >= 3) or
                (tight["label"] == context["label"] and tight["logit"] > -4
                 and tight["margin"] >= 1.25 and context["margin"] >= .5)):
            return "competing-label"
    if peer == 0 and wide[label] < -9 and wide[label] < close[label] - 3:
        return "weak-context"
    # A repeated tiny cylindrical silhouette alone is poor evidence of a bottle.
    if label == "bottle" and peer < .30 and max(close[label], wide[label]) < -6:
        return "ambiguous-container"
    return None


def redundancy(items):
    """Suppress group boxes and repeated parts. Protect neighboring seats and tree crowns."""
    areas = [cv2.countNonZero(mask) for _, mask in items]
    rejected = {}
    for i in sorted(range(len(items)), key=lambda n: -areas[n]):
        a, mask = items[i]
        contained, parts = [], []
        for j, (b, other) in enumerate(items):
            if i == j or areas[i] <= areas[j]:
                continue
            common = cv2.countNonZero(mask & other)
            coverage = common / areas[j]
            iou = common / (areas[i] + areas[j] - common)
            if a["label"] == b["label"]:
                if coverage >= .95:
                    contained.append(j)
                if (coverage >= .95 and iou >= .35) or (coverage >= .85 and iou >= .5):
                    parts.append(j)
            elif (a["label"], b["label"]) == ("potted plant", "vase") and coverage >= .95 and iou > .25:
                rejected[j] = "same-arrangement"
            elif ((a["label"], b["label"]) == ("table", "chair") and iou > .5
                  and a["recognition"]["peerConfidence"] < .30):
                rejected[i] = "seat-overlap"
        # A triptych is not a fourth painting. Keep the individual masks.
        if any(cv2.countNonZero(items[j][1] & items[k][1]) == 0
               for j in contained for k in contained if j < k):
            rejected[i] = "aggregate-mask"
        elif i not in rejected:
            for j in parts:
                rejected[j] = "nested-mask"
    return rejected


def recover_masks(objects, rows):
    index = {}
    for _, mask, _ in clusters(rows, False, True):
        index[hashlib.sha256(mask.tobytes()).hexdigest()] = mask
    return [(o, index[o["recognition"].get("originalMaskSha256", o["maskSha256"])]) for o in objects]


def refine(scenes, close, wide, folder):
    rejected = []
    for scene in scenes:
        name = scene["name"]
        keys = {obj["objectId"] for obj in scene["objects"]}
        if set(close[name]) != keys or set(wide[name]) != keys:
            raise ValueError("Mismatched contextual views")
        rows = json.loads((folder / (name + ".json")).read_text())
        items = recover_masks(scene["objects"], rows)
        redundant = redundancy(items)
        scene["models"]["contrastVocabulary"] = hashlib.sha256(PROMPTS.read_bytes()).hexdigest()
        retained = []
        for i, (obj, _) in enumerate(items):
            key = obj["objectId"]
            decision = verify_label(obj, close[name][key], wide[name][key])
            reason = redundant.get(i, decision)
            if not reason:
                retained.append(obj)
            else:
                rejected.append(dict(scene=name, reason=reason, **obj))
        scene["objects"] = retained
    return rejected


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("input", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--rejected", type=Path, default=Path("rejected.json"))
    p.add_argument("--frames", type=Path, default=Path("frames"))
    p.add_argument("--masks", type=Path, default=Path("grounded-general"))
    args = p.parse_args()
    scenes = json.loads(args.input.read_text())
    omitted = refine(scenes, *context_scores(scenes, args.frames), args.masks)
    args.rejected.write_text(json.dumps(omitted, indent=2))
    args.output.write_text(json.dumps(scenes, indent=2))
    print("Kept", sum(len(s["objects"]) for s in scenes), "set aside", len(omitted))
