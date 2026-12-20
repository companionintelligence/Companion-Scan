"""Separate neighboring pictures using independent views and measured support.

A camera ray can identify a picture without measuring its distance. Use the
intersection to *select* corroborated depth samples, never as a 3D tag.
"""
import base64
from collections import Counter
import io
from itertools import combinations

import numpy as np
from PIL import Image

from mask_geometry import lens, pose


def art_support(group, observations, pairs):
    """Three distinct, well-separated photos directly measuring the same patch."""
    if any("alternativeLabels" in mask for _, _, mask in observations.values()):
        return False
    edges = set(pairs)
    cells = group["_cells"]
    good = [n for n, (_, _, m) in observations.items() if m["maskSource"] == "grounded-sam2"
            and m["detectorScore"] >= .33 and m["predictedIoU"] >= .80]
    for a, b, c in combinations(good, 3):
        if (a, b) not in edges or (a, c) not in edges or (b, c) not in edges:
            continue
        count = len(cells[a] & cells[b] & cells[c])
        if count >= 30 and count >= .20 * min(len(cells[n]) for n in (a, b, c)):
            return True
    return False


def _sightings(groups, frames, rows):
    for i, group in enumerate(groups):
        if group["label"] != "painting":
            continue
        for name, index in group["views"].items():
            f, row = frames[name], rows[name][0]
            m = f["instances"][index]
            if ("alternativeLabels" in m or m["detectorScore"] < .35 or
                    (m.get("predictedIoU") or 0) < .85 or not m.get("centroidPx")):
                continue
            # A clipped silhouette has a systematically biased center.
            left, top, right, bottom = m["bboxPx"]
            w, h = f["width"], f["height"]
            if min(left, top, w-1-right, h-1-bottom) <= 0 or min(right-left, bottom-top) < 10:
                continue
            intrinsics = row["depth"]["intrinsics"] if f["depthSource"] == "color-frame" else row["intrinsics"]
            fx, fy, cx, cy = lens(intrinsics, w, h)
            origin, rotation = pose(row["pose"])
            u, v = np.array(m["centroidPx"]) + .5
            ray = rotation.apply([(u-cx)/fx, (cy-v)/fy, -1])
            ray /= np.linalg.norm(ray)
            # Project to offsets from the centroid, in fractions of the box.
            projection = np.array([[fx, 0, u-cx], [0, -fy, v-cy], [0, 0, -1]]) @ rotation.as_matrix().T
            projection[:2] /= np.array([right-left+1, bottom-top+1])[:, None]
            yield (i, name, index), origin, ray, projection


def _tracks(sightings, frames):
    if len(sightings) < 4:
        return
    keys, origins, rays, matrices = zip(*sightings)
    origins, rays, matrices = map(np.asarray, (origins, rays, matrices))
    # Least-squares closest point to rays, excluding near-parallel seeds.
    normal = np.eye(3) - rays[:, :, None] * rays[:, None, :]
    offsets = (normal @ origins[..., None]).squeeze(-1)

    def inliers(point):
        pix = (matrices @ (point - origins)[..., None]).squeeze(-1)
        return ((pix[:, 2] >= .12) & (pix[:, 2] <= 12) &
                (np.linalg.norm(pix[:, :2], axis=1) < .125 * pix[:, 2]))

    seen, candidates = set(), []
    for i, j in combinations(range(len(keys)), 2):
        if keys[i][1] == keys[j][1] or abs(rays[i] @ rays[j]) > .98:
            continue
        seed = np.linalg.solve(normal[i] + normal[j], offsets[i] + offsets[j])
        use = np.flatnonzero(inliers(seed))
        if len(use) < 4 or len(use) > len(frames) or tuple(use) in seen:
            continue
        seen.add(tuple(use))
        if len({frames[keys[k][1]]["sha256"] for k in use}) != len(use):
            continue
        if any(np.linalg.norm(origins[a]-origins[b]) < .05 for a, b in combinations(use, 2)):
            continue
        lhs = normal[use].sum(axis=0)
        if np.linalg.cond(lhs) > 30:
            continue
        point = np.linalg.solve(lhs, offsets[use].sum(axis=0))
        if inliers(point)[use].all():
            candidates.append((use, point))

    assigned = set()
    for use, point in sorted(candidates, key=lambda c: -len(c[0])):
        if assigned.intersection(use):
            continue
        track = [keys[k] for k in use]
        if len({i for i, _, _ in track}) < 2:
            continue
        # A bounding box can surround a hole. Check the projected pixel too.
        for k in use:
            _, name, index = keys[k]
            mask = frames[name]["instances"][index]
            x, y, z = matrices[k] @ (point - origins[k])
            left, top, right, bottom = mask["bboxPx"]
            u, v = mask["centroidPx"]
            pixel = round(u + (right-left+1)*x/z), round(v + (bottom-top+1)*y/z)
            with Image.open(io.BytesIO(base64.b64decode(mask["maskPng"]))) as image:
                if not (left <= pixel[0] <= right and top <= pixel[1] <= bottom and image.getpixel(pixel)):
                    break
        else:
            assigned.update(use)
            yield track, point


def _group(views, cells, frames):
    votes = Counter(p for observed in cells.values() for p in observed)
    repeated = np.asarray([p for p, count in votes.items() if count >= 2])
    if len(repeated) < 10:
        return None
    lo, hi = np.quantile((repeated + .5) * .05, [.02, .98], axis=0)
    if hi[1]-lo[1] < .10 or max(hi[0]-lo[0], hi[2]-lo[2]) < .05:
        return None
    return dict(label="painting", views=views, _cells=cells,
                confidence=max(frames[n]["instances"][i]["detectorScore"] for n, i in views.items()),
                worldPos=dict(zip("xyz", ((lo+hi)/2).round(5).tolist())),
                visibleSizeM=dict(zip("xyz", (hi-lo+.05).round(5).tolist())),
                cells5cm=[[*p, votes[p]] for p in sorted(votes)])


def _shared_wall(groups, frames, rows):
    """Fit past foreground clutter only if two neighboring prints share the wall.

    Peer points only establish the wall. The resulting bounds come entirely
    from this print's own repeated measurements.
    """
    prints = []
    for g in groups:
        if g["label"] != "painting" or len(g["views"]) < 3:
            continue
        points = np.asarray([c[:3] for c in g["cells5cm"] if c[3] >= 2])
        if len(points) < 40 or len({frames[n]["sha256"] for n in g["views"]}) < 3:
            continue
        if any(np.linalg.norm(pose(rows[a][0]["pose"])[0]-pose(rows[b][0]["pose"])[0]) >= .05
               for a, b in combinations(g["views"], 2) if frames[a]["sha256"] != frames[b]["sha256"]):
            prints.append((g, (points+.5)*.05))
    for anchor, patch in prints:
        mid = np.mean(patch, axis=0)
        horizontal = (patch-mid)[:, [0, 2]]
        _, axes = np.linalg.eigh(horizontal.T @ horizontal)
        normal = np.array([axes[0, 0], 0., axes[1, 0]])
        if (np.quantile(abs((patch-mid) @ normal), .90) > .05 or
                np.ptp(horizontal @ axes[:, 1]) < .20 or np.ptp(patch[:, 1]) < .20):
            continue
        neighbors = [(g, xyz, abs((xyz-mid) @ normal) <= .05) for g, xyz in prints
                     if g is not anchor and len(g["views"].keys() & anchor["views"].keys()) >= 2
                     and .20 < np.linalg.norm(xyz.mean(axis=0)-mid) < 1.5]
        for g, xyz, on in neighbors:
            if on.sum() < max(60, .30 * len(xyz)) or abs((xyz.mean(axis=0)-mid) @ normal) < .15:
                continue
            if not any(peer is not g and support.mean() >= .50 for peer, _, support in neighbors):
                continue
            support = xyz[on]
            if np.ptp(support[:, 1]) < .20 or np.ptp(support[:, [0, 2]] @ axes[:, 1]) < .20:
                continue
            lo, hi = np.quantile(support, [.02, .98], axis=0)
            g["worldPos"] = dict(zip("xyz", ((lo+hi)/2).round(5).tolist()))
            g["visibleSizeM"] = dict(zip("xyz", (hi-lo+.05).round(5).tolist()))


def check_art(groups, frames, rows):
    """Repair fragmented tracks without using a foreground occluder as the wall."""
    _shared_wall(groups, frames, rows)
    consumed, additions = set(), []
    for track, point in _tracks(list(_sightings(groups, frames, rows)), frames):
        parents = [groups[i] for i, _, _ in track]
        if any(len(g["views"]) >= 2 and np.linalg.norm(
                np.array([g["worldPos"][k] for k in "xyz"])-point) <= .20 for g in parents):
            continue
        views = {name: index for _, name, index in track}
        # Restrict the fit to four voxels around the shared sightline. A view
        # can witness the identity without contributing any foreground depth.
        cells = {}
        for i, name, _ in track:
            xyz = np.array(sorted(groups[i]["_cells"][name]))
            near = np.linalg.norm((xyz+.5)*.05-point, axis=1) <= .20
            cells[name] = set(map(tuple, xyz[near].tolist()))
        candidate = _group(views, cells, frames)
        if candidate:
            additions.append(candidate)
        elif len(track) >= 6 and not any(cells.values()):
            for name, index in views.items():
                frames[name]["instances"][index]["review"].append("discontinuous-depth")
        else:
            continue
        consumed.update(views.items())

    if not consumed:
        return
    kept = []
    for g in groups:
        if not consumed.intersection(g["views"].items()):
            kept.append(g)
            continue
        views = {n: k for n, k in g["views"].items() if (n, k) not in consumed}
        remainder = _group(views, {n: g["_cells"][n] for n in views}, frames)
        if remainder:
            kept.append(remainder)
        else:
            for name, index in views.items():
                frames[name]["instances"][index]["review"].append("needs-another-view")
    groups[:] = kept + additions
