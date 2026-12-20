"""Offline review suggestions between disjoint view sets from one static Meta replay."""
import argparse
import hashlib
import json
from pathlib import Path
import re

import numpy as np

from mask_geometry import records, samples, support
from room_crosscheck import projection


def cells_of(obj):
    return {tuple(c[:3]) for c in obj["cells5cm"]}


def center(obj):
    return np.asarray([obj["worldPos"][axis] for axis in "xyz"])


def verified_views(folder, rows, frames):
    """Do not align unrelated rooms, repeated photos or unavailable poses."""
    if not 2 <= len(frames) <= 32 or len({f["sha256"] for f in frames}) != len(frames):
        raise ValueError("Expected disjoint views")
    epochs = set()
    for frame in frames:
        name = frame["file"]
        if not re.fullmatch(r"kf-\d{5}\.jpg", name) or name not in rows:
            raise ValueError("Unknown camera")
        row, digest = rows[name]
        image = folder / name
        if (row.get("simulated") is not True or row.get("poseUnavailable") or
                row.get("depth", {}).get("source") != "simulator-mesh" or row.get("imageSha256") != frame["sha256"] or
                frame.get("recordSha256") != digest or image.is_symlink() or image.stat().st_size > 16 << 20 or
                hashlib.sha256(image.read_bytes()).hexdigest() != frame["sha256"]):
            raise ValueError("Invalid simulated view")
        epochs.add((row.get("epoch"), row.get("arRunId")))
    if len(epochs) != 1 or None in {e[0] for e in epochs}:
        raise ValueError("Mixed tracking epochs")


def candidates(current, previous):
    """Preserve accepted objects. A competing or near-duplicate placement needs manual review."""
    occupied = [(center(o), cells_of(o)) for o in current]
    for index, obj in enumerate(previous):
        cells = cells_of(obj)
        if len(obj["views"]) < 3 or len(cells) < 60:
            continue
        if not any(len(cells & other) >= .10 * min(len(cells), len(other)) or
                   np.linalg.norm(center(obj) - position) < .30 for position, other in occupied):
            yield index, obj, cells


def checked_frames(observation):
    """Bind each accepted tag to unique, same-label masks within its own pass."""
    frames = {f["file"]: f for f in observation["frames"]}
    used = set()
    for obj in observation["objects"]:
        for name, index in obj["views"].items():
            # Python would otherwise accept negative positions and booleans.
            if (name not in frames or type(index) is not int or
                    not 0 <= index < len(frames[name]["instances"]) or (name, index) in used):
                raise ValueError("Invalid or repeated mask reference")
            item = frames[name]["instances"][index]
            if item["label"] != obj["label"] or item["review"] != []:
                raise ValueError("Unconfirmed or mismatched mask reference")
            used.add((name, index))
    return frames


def links(folder, current, previous):
    """Show the current observation alongside a prior candidate. Never create a new accepted tag."""
    rows = records(folder)
    verified_views(folder, rows, current["frames"] + previous["frames"])
    history = checked_frames(previous)
    targets = checked_frames(current)
    prior = list(candidates(current["objects"], previous["objects"]))
    output, cache = {}, {}
    for name, frame in targets.items():
        proposals = [(i, c) for i, c in enumerate(frame["instances"]) if
                     c["review"] == ["needs-another-view"] and (c.get("predictedIoU") or 0) >= .85]
        if not proposals:
            continue
        grid = samples(folder, frame.copy(), rows[name][0])
        for index, item in proposals:
            points = support(dict(item, review=[]), grid)
            if points is None:
                continue
            mask = set(map(tuple, np.floor(points / .05).astype(int).tolist()))
            matches = []
            for i, obj, cells in prior:
                common = len(mask & cells)
                if obj["label"] != item["label"] or common < max(60, .5 * min(len(mask), len(cells))):
                    continue
                # Disagreement on the class requires stronger evidence in BOTH directions.
                threshold = .9 if item.get("alternativeLabels") else .75
                p, score = projection(sorted(cells), name, index, targets, rows, cache, .5)
                if score is None or score < threshold:
                    continue
                for other, idx in obj["views"].items():
                    q, back = projection(sorted(mask), other, idx, history, rows, cache, .5)
                    if back is not None and back >= threshold and np.linalg.norm(p - q) >= .1:
                        matches.append((i, dict(frame=name, index=index, label=item["label"],
                            alternatives=item.get("alternativeLabels", []), priorFrame=other, priorIndex=idx,
                            commonCells=common, projection=round(float(score), 3), reverse=round(float(back), 3))))
                        break
            if len(matches) == 1:
                i, proof = matches[0]
                output.setdefault(i, []).append(proof)
    return [dict(priorObject=i, evidence=proof, status="review") for i, proof in output.items()]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ["replay", "current", "previous"]:
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    print(json.dumps(links(args.replay, json.loads(args.current.read_text()), json.loads(args.previous.read_text())), indent=2))
