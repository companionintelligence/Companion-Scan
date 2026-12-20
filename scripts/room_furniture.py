"""Join independently accepted furniture fragments using measured surfaces and masks."""

from collections import Counter
from itertools import combinations

import numpy as np

from mask_geometry import pose


def _points(cells):
    return (np.asarray(sorted(cells)) + .5) * .05


def _volume_pair(a, b, frames, rows, project):
    """Require a measured seam and independent, reciprocal support for both faces."""
    if abs(a["worldPos"]["y"]-b["worldPos"]["y"]) > .10:
        return False
    repeated = [{tuple(c[:3]) for c in g["cells5cm"] if c[3] >= 2} for g in (a, b)]
    if min(map(len, repeated)) < 20:
        return False
    lamp = a["label"] == "lamp"
    if lamp:
        # Thin tripods and shades do not fill each other's silhouette. Require
        # extensive shared depth before allowing a smaller mask fraction.
        # Dice overlap treats a cropped shade and a full-length observation symmetrically.
        shared = len(repeated[0] & repeated[1])
        if shared < 20 or 2*shared / sum(map(len, repeated)) < 1/3:
            return False
    else:
        if not repeated[0] & repeated[1]:
            return False
        for key in "xz":
            distance = abs(a["worldPos"][key]-b["worldPos"][key])
            if distance > .5*(a["visibleSizeM"][key]+b["visibleSizeM"][key])+.05:
                return False
    for surface, peer in zip(repeated, (b, a)):
        points = sorted(surface)
        support = {}
        for n, i in peer["views"].items():
            mask = frames[n]["instances"][i]
            if (mask["detectorScore"] >= .6 if lamp else "confirmedBy" in mask):
                if project(points, n, i) >= (.4 if lamp else .6):
                    support[frames[n]["sha256"]] = pose(rows[n][0]["pose"])[0]
        if not any(np.linalg.norm(p-q) >= .10 for p, q in combinations(support.values(), 2)):
            return False
    return True


def _top(group):
    """Return a broad horizontal patch supported by repeated measurements."""
    cells = group["cells5cm"]
    peak, count = Counter(c[1] for c in cells).most_common(1)[0]
    surface = {tuple(c[:3]) for c in cells if c[1] == peak and c[3] >= 2}
    if count >= .2*len(cells) and len(surface) >= 12 and np.ptp(list(surface), axis=0)[[0, 2]].min() >= 3:
        return peak, sorted(surface)


def _table_candidates(tables, frames, project):
    tops = {i: top for i, g in tables.items() if (top := _top(g))}
    for i, (height, patch) in tops.items():
        for n, index in tables[i]["views"].items():
            if "confirmedBy" not in frames[n]["instances"][index] or project(patch, n, index) < .60:
                continue
            # A broad view must itself touch each crop in 3D and contain its
            # repeated tabletop in 2D. Never follow a chain of pairwise matches.
            anchor = tables[i]["_cells"][n]
            same = {i}
            for j, (y, points) in tops.items():
                if i == j or y != height:
                    continue
                overlap = sum(tuple(c[:3]) in anchor for c in tables[j]["cells5cm"] if c[1] == height)
                if overlap >= 10 and len(anchor.intersection(points)) >= 3 and project(points, n, index) >= .60:
                    same.add(j)
            if len(same) > 1:
                yield frozenset(same)


def _join(parts):
    views, cells = {}, {}
    for part in parts:
        views.update(part["views"])
        cells.update(part["_cells"])
    # Preserve every real observation. Do not fill gaps with interpolated votes.
    votes = Counter(cell for occupied in cells.values() for cell in occupied)
    label = parts[0]["label"]
    repeated = [v for v, hits in votes.items() if hits >= 2]
    if label == "table":
        height = _top(parts[0])[0]
        repeated = [v for v in repeated if v[1] == height]
    low, high = np.quantile(_points(repeated), [.02, .98], axis=0)
    return dict(label=label, views=views, _cells=cells, confidence=max(g["confidence"] for g in parts),
                worldPos=dict(zip("xyz", ((low+high)/2).round(5).tolist())),
                visibleSizeM=dict(zip("xyz", (high-low+.05).round(5).tolist())),
                cells5cm=[[*v, votes[v]] for v in sorted(votes)])


def consolidate(groups, frames, rows, projection, cache):
    """Only mutually unambiguous sets with no co-visible instances can collapse."""
    def project(cells, name, index):
        # A crop containing just a sliver of the other track is not evidence.
        return projection(cells, name, index, frames, rows, cache, 0, full_denominator=True)[1]

    tables = {i: g for i, g in enumerate(groups) if g["label"] == "table"}
    candidates = set(_table_candidates(tables, frames, project)) if len(tables) > 1 else set()
    for label in ("lamp", "sofa"):
        for i, j in combinations((i for i, g in enumerate(groups) if g["label"] == label), 2):
            if _volume_pair(groups[i], groups[j], frames, rows, project):
                candidates.add(frozenset((i, j)))
    # A photograph that sees two instances vetoes the entire proposed join.
    maximal = [c for c in candidates if not any(c < other for other in candidates)]
    used = Counter(i for c in maximal for i in c)
    output = dict(enumerate(groups))
    for candidate in maximal:
        if any(used[i] > 1 for i in candidate):
            continue
        indices = sorted(candidate)
        photos = [{frames[n]["sha256"] for n in groups[i]["views"]} for i in indices]
        if any(a & b for a, b in combinations(photos, 2)):
            continue
        output[indices[0]] = _join([output.pop(i) for i in indices])
    return [output[i] for i in sorted(output)]
