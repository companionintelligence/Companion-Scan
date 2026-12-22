"""Bounded RGB-D sampling for indoor mask jobs. Geometry never supplies a label."""
import argparse
from collections import Counter
import json
from pathlib import Path
import re

import numpy as np

from _exit_with_parent import exit_with_parent
from mask_geometry import lift, pose, records, samples

# Coarse cells absorb small depth differences. Final fusion still uses the original resolution.
CELL = 0.23
MAX_CELLS = 1024
MAX_INSTANCES = 12
PAIR_BASELINE = .85


def coverage(folder, name, row):
    lens = row["intrinsics"]
    width, height = lens["width"], lens["height"]
    if not (0 < width <= 16384 and 0 < height <= 16384):
        raise ValueError("Invalid image size")
    frame = dict(file=name, sha256=row.get("imageSha256"), width=width, height=height)
    pixels, points, z, _ = samples(folder, frame, row, budget=6500)
    pos, orientation = pose(row["pose"])
    look = orientation.apply([0, 0, -1])
    # Relative height works when the origin is at the camera instead of the floor.
    good = (z >= .30) & (z <= 6) & (points[:, 1] > pos[1]-1.43) & (points[:, 1] < pos[1]+.84)
    u = (pixels[good] % width + .5) / width - .5
    v = (pixels[good] // width + .5) / height - .5
    center = np.maximum(.05, 1-1.8*(u*u+v*v))
    weights = center * np.minimum(1, 2.8/z[good]) * max(.05, 1-abs(look[1]))
    cell_weights = {}
    for key, value in zip(np.floor(points[good]/CELL).astype(int).tolist(), weights):
        cell = tuple(key)
        cell_weights[cell] = max(cell_weights.get(cell, 0), value)
    if len(cell_weights) > MAX_CELLS:
        cell_weights = dict(sorted(cell_weights.items(), key=lambda item: -item[1])[:MAX_CELLS])
    return pos, look, cell_weights


def anchors(views, count, priority=()):
    """Greedily cover new surfaces with independent pairs. Only the first partner is committed."""
    cells = {}
    encoded = []
    for _, _, weights in views:
        keys = np.array([cells.setdefault(cell, len(cells)) for cell in weights], dtype=np.int32)
        encoded.append((keys, np.array(list(weights.values()))))
    pairs = []
    for i, (pos, look, _) in enumerate(views):
        for j in range(i+1, len(views)):
            other, direction, _ = views[j]
            baseline = np.linalg.norm(other - pos)
            alignment = look @ direction
            if baseline < .055 or alignment < .40:
                continue
            shared, a, b = np.intersect1d(encoded[i][0], encoded[j][0], assume_unique=True, return_indices=True)
            if len(shared) < 3:
                continue
            score = np.minimum(encoded[i][1][a], encoded[j][1][b])
            pairs.append((i, j, shared, score, min(1, PAIR_BASELINE/baseline)*alignment))
    used, chosen = set(), []
    covered = np.zeros(len(cells))
    for _ in range(count):
        discount = 1/(1+covered**1.6)
        best = max((pair for pair in pairs if not used.intersection(pair[:2])),
                   key=lambda p: (discount[p[2]] @ p[3])*p[4] *
                   (1.3 if p[0] in priority or p[1] in priority else 1), default=None)
        if best is None:
            return []
        i, j, shared, scores, _ = best
        # Only bias geometrically supported pairs. The second pass must
        # still independently verify the mask at the original resolution.
        chosen.append(j if j in priority and i not in priority else i)
        used.update([i, j])
        covered[shared] += scores
    return sorted(chosen)


def uncertainties(folder, frames):
    """Spend extra views on masks that need direct evidence from another angle."""
    by_name = {f["file"]: f["instances"] for f in frames}
    for obj in lift(folder, frames):
        masks = [by_name[name][i] for name, i in obj["views"].items()]
        confirmed = any("confirmedBy" in m for m in masks)
        strong = sum(m["detectorScore"] >= .55 for m in masks)
        if len(masks) >= 2 and (confirmed or strong >= 2):
            continue
        need = 1 if strong or confirmed else max(1, 4-len(masks))
        cells = np.floor((np.array(obj["cells5cm"])[:, :3]+.5)*.05/CELL).astype(int)
        yield list(obj["views"]), list(map(tuple, cells.tolist())), obj["confidence"], need


def floor_revisit(views, seeds, chosen, votes):
    """Exchange unpaired empty upper sweeps for overhead and reverse low views."""
    if not views or len(chosen)-len(seeds) < 2:
        return sorted(chosen)
    # The bottom decile gives a walk-relative reference even for a capture
    # with high overhead passes. Protect anchors and every actual mask vote.
    height = np.quantile([pos[1] for pos, _, _ in views], .10)
    vacant = [i for i in chosen if i not in seeds and views[i][0][1] > height + 3
              and views[i][1][1] >= -.1 and not votes[i].any()]
    if len(vacant) < 2:
        return sorted(chosen)
    counts = Counter(k for i in seeds for k in views[i][2])
    # Prefer low surfaces not yet seen well from anchor photos.
    utility = {i: sum(v / (1+counts[k]) for k, v in weights.items()
                      if height-1 < (k[1]+.5)*CELL < height-.2)
               for i, (pos, look, weights) in enumerate(views)
               if i not in chosen and len(weights) >= 3 and pos[1] <= height and look[1] < -.5}
    # Look down the same sightline at two elevations, then use an
    # opposing heading if a third unsupported revisit can be replaced.
    pair, best = (), 0
    for j, (pos, look, _) in enumerate(views):
        if j in chosen or len(views[j][2]) < 3 or pos[1] < height + 1.5 or look[1] > -.65:
            continue
        for i, gain in utility.items():
            p, direction, _ = views[i]
            if gain > best and direction @ look > .80 and np.linalg.norm((pos-p)[[0, 2]]) < 1:
                pair, best = (i, j), gain
    if not pair:
        return sorted(chosen)
    if len(vacant) >= 3:
        facing = views[pair[0]][1][[0,2]]
        reverse = [k for k, score in utility.items() if score > 0 and views[k][1][[0,2]] @ facing < 0
                   and np.linalg.norm(views[k][0]-views[pair[0]][0]) >= .055]
        if reverse:
            pair += (max(reverse, key=utility.get),)
    return sorted(set(chosen).difference(vacant[:len(pair)]).union(pair))


def diversify(views, seeds, chosen, votes, slots, coverage_scores):
    """Spend a redundant pair on a poorly supported surface at two angles."""
    def repeats(i):
        pos, look, weights = views[i]
        total = sum(weights.values())
        if total <= 0:
            return False
        nearby = 0
        for j in seeds:
            other, direction, grid = views[j]
            if look @ direction < .96 or np.linalg.norm(pos-other) > .6:
                continue
            if sum(min(w, grid.get(c, 0)) for c, w in weights.items()) >= .80 * total:
                nearby += 1
        return nearby >= 2

    expendable = [i for i in chosen if i not in seeds and repeats(i)]
    if len(expendable) < 2:
        return chosen
    best, pair = 0, ()
    for k, (_, cells, _, need) in enumerate(slots):
        # Prefer surfaces still short by at least two independent views.
        if need - np.count_nonzero(votes[chosen, k] > .15) < 2:
            continue
        level, down = [], []
        for i, (_, look, _) in enumerate(views):
            if i in chosen or coverage_scores[i, k] < .15:
                continue
            if abs(look[1]) < .25:
                level.append((coverage_scores[i, k], i))
            elif look[1] < -.50:
                down.append((coverage_scores[i, k], i))
        if level and down:
            a, i = max(level)
            b, j = max(down)
            # Estimate how many measured cells both new views can support.
            strength = min(a, b) * len(cells)
            if strength > best and np.linalg.norm(views[i][0]-views[j][0]) >= .055:
                best, pair = strength, (i, j)
    return sorted(set(chosen).difference(expendable[:len(pair)]).union(pair))


def revisit(views, names, slots, chosen, limit):
    seeds = chosen[:]
    # A level sweep can leave more ambiguous surfaces in a single sightline
    # than one frame's mask budget. Reserve a separated pair looking down
    # across that clutter, where the horizontal surfaces are easier to see.
    pitched = {}
    votes = np.zeros((len(views), len(slots)))
    coverage_scores = np.zeros_like(votes)
    for i, (pos, look, weights) in enumerate(views):
        if i in chosen:
            continue
        if len(slots) > MAX_INSTANCES and limit-len(chosen) >= 2 and -.87 <= look[1] <= -.50:
            pitched[i] = set()
        for k, (sources, cells, score, _) in enumerate(slots):
            quality = -1
            for name in sources:
                other, direction, _ = views[names.index(name)]
                baseline = np.linalg.norm(other - pos)
                if baseline >= .055:
                    quality = max(quality, 0, (look @ direction)*min(1, PAIR_BASELINE/baseline))
            overlap = sum(weights.get(cell, 0) for cell in cells)/len(cells)
            if quality < 0:
                continue
            coverage_scores[i, k] = overlap
            # Coverage already discounts downwards views by up to 87%.
            # Require a weaker vote in *both* views to nominate a pair.
            if i in pitched and overlap > .05:
                pitched[i].add(k)
            if overlap > .20:
                votes[i, k] = np.sqrt(overlap)*(.2+.8*quality)*(.35+score)
    best, pair = MAX_INSTANCES, ()
    wide = None
    for i, hits in pitched.items():
        if len(hits) <= best:
            continue
        pos, look, _ = views[i]
        for j, other in pitched.items():
            if j >= i:
                break
            baseline = np.linalg.norm(pos - views[j][0])
            if baseline < .055 or look @ views[j][1] < .7:
                continue
            # A wide pair can graze the same coarse cells from opposite
            # sides of an occluder. Discount it like an anchor pair before
            # letting it displace other revisits (including upper surfaces).
            shared = len(hits & other)
            support = shared * min(1, PAIR_BASELINE/baseline)
            if support > best:
                best, pair = support, (j, i)
            elif not pair and shared > MAX_INSTANCES and wide is None:
                wide = j
    chosen.extend(pair)
    remaining = np.array([slot[3] for slot in slots], dtype=float)
    counts = Counter(key for i in chosen for key in views[i][2])
    while len(chosen) < limit:
        # Keep one view into the clutter if the other would be too far
        # away. Let other surfaces get their revisits first.
        if not pair and wide is not None and len(chosen) == limit-1 and wide not in chosen:
            chosen.append(wide)
            break
        credit = votes @ np.where(remaining > 0, 1/np.sqrt(np.maximum(1, remaining)), .10)
        for i, (_, _, weights) in enumerate(views):
            if i in chosen:
                credit[i] = -1
            else:
                credit[i] += .005 * sum(v/(1+counts[cell]**1.4) for cell, v in weights.items())
                # Reserve attention for surfaces not already centered in nearby views.
                facing = views[i][1]
                credit[i] *= (1 - .6*abs(facing[1])) / (1 + .45*sum(
                    (facing @ views[k][1]) > .90 for k in chosen))
                # A dense first sweep can otherwise consume every revisit. Keep support
                # from a later approach to the same surface when most views are adjacent.
                nearby = sum(abs(i-k) < len(views)/5 for k in chosen)
                if nearby >= .65*len(chosen):
                    credit[i] *= .25
        best = int(np.argmax(credit))
        remaining[votes[best] > .15] -= 1
        counts.update(views[best][2].keys())
        chosen.append(best)
    chosen = diversify(views, seeds, chosen, votes, slots, coverage_scores)
    return floor_revisit(views, seeds, chosen, votes)


def select(folder, names, limit, evidence=None, priority=()):
    if (not 2 <= limit <= 16 or not limit < len(names) <= 128 or len(set(names)) != len(names)
            or not all(re.fullmatch(r"kf-[0-9]+\.jpg", name) for name in names)):
        return []
    rows = records(folder)
    if len({(str(r.get("arRunId", "")), str(r.get("epoch", 0))) for r, _ in rows.values()}) != 1:
        return []
    if any(name not in rows for name in names):
        return []
    names = [name for name in names if not rows[name][0].get("poseUnavailable")]
    if len(names) < limit or not all(rows[name][0].get("depth") for name in names):
        return []
    views = [coverage(folder, name, rows[name][0]) for name in names]
    if evidence is None:
        indices = anchors(views, limit//2, {i for i, name in enumerate(names) if name in priority})
    else:
        if evidence.is_symlink() or not evidence.is_file() or evidence.stat().st_size > 32 << 20:
            return []
        frames = json.loads(evidence.read_bytes())["frames"]
        if len(frames) != limit//2 or any(len(frame["instances"]) > MAX_INSTANCES for frame in frames):
            return []
        chosen = [names.index(frame["file"]) for frame in frames]
        if len(set(chosen)) != len(chosen):
            return []
        slots = list(uncertainties(folder, frames))
        indices = revisit(views, names, slots, chosen, limit)
    return [names[i] for i in indices]


if __name__ == "__main__":
    exit_with_parent("indoor-sampling")
    parser = argparse.ArgumentParser()
    parser.add_argument("session", type=Path)
    parser.add_argument("limit", type=int)
    parser.add_argument("frames", nargs="+")
    parser.add_argument("--anchors", type=Path)
    parser.add_argument("--priority", nargs="+", default=[])
    args = parser.parse_args()
    print(json.dumps(select(args.session, args.frames, args.limit, args.anchors, args.priority)))
