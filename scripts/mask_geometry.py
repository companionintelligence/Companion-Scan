"""Measured RGB-D mask support in the scan frame (+Y up, camera looking down -Z).
No fallback distance. Unplaced masks stay in the session with a review reason.
"""
import base64
import hashlib
import io
import json
import math
import zlib

import numpy as np
from PIL import Image
from scipy.spatial.transform import Rotation


def records(folder):
    path = folder / "keyframes.jsonl"
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 32 << 20:
        return {}
    result = {}
    for line in path.read_bytes().splitlines():
        try:
            row = json.loads(line)
            if isinstance(row, dict) and isinstance(row.get("file"), str):
                result[row["file"]] = (row, hashlib.sha256(line).hexdigest())
        except (ValueError, RecursionError):
            pass
    return result


def pose(camera):
    p, q = camera["position"], camera["rotation"]
    pos = np.array([p[k] for k in "xyz"], dtype=float)
    quat = np.array([q[k] for k in "xyzw"], dtype=float)
    if not np.isfinite(pos).all() or not 0.99 <= np.linalg.norm(quat) <= 1.01:
        raise ValueError("invalid-pose")
    return pos, Rotation.from_quat(quat)


def lens(i, width, height):
    if i.get("width", width) != width or i.get("height", height) != height:
        raise ValueError("lens-size")
    fx, fy, cx, cy = (float(i[k]) for k in ("fx", "fy", "cx", "cy"))
    if not all(map(math.isfinite, (fx, fy, cx, cy))) or min(fx, fy) <= 0:
        raise ValueError("invalid-lens")
    return fx, fy, cx, cy


def samples(folder, frame, row, *, budget=320000):
    """Project the depth sensor into the JPEG, retaining only the nearest sample per pixel."""
    if row.get("poseUnavailable"):
        raise ValueError("invalid-pose")
    if row.get("imageSha256", frame["sha256"]) != frame["sha256"]:
        raise ValueError("changed-image")
    if row.get("scaleMode") not in (None, "native-metric", "webxr-metric"):
        raise ValueError("non-metric")
    depth = row["depth"]
    w, h = depth["width"], depth["height"]
    W, H = frame["width"], frame["height"]
    if not (0 < w <= 4096 and 0 < h <= 4096 and w*h <= 4194304):
        raise ValueError("depth-size")
    phone = depth.get("registration") == "color-frame" and depth.get("unit") == "millimetre"
    sensor = depth.get("units") == "mm" and depth.get("kind") == "z"
    if not phone and not sensor:
        raise ValueError("unregistered-depth")
    expected = frame["file"].removesuffix(".jpg") + (".depth" if phone else ".sensor-depth.png")
    path = folder / expected
    if depth.get("file") != expected or path.is_symlink() or path.stat().st_size > 16 << 20:
        raise ValueError("depth-file")
    raw = path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    if row.get("depthSha256", digest) != digest:
        raise ValueError("changed-depth")
    if phone:
        if depth["type"] != "uint16le" or depth["encoding"] not in ("raw", "deflate") or w*h > 1048576:
            raise ValueError("depth-format")
        if depth["encoding"] == "deflate":
            dec = zlib.decompressobj()
            raw = dec.decompress(raw, 2*w*h+1)
            if not dec.eof or dec.unused_data:
                raise ValueError("depth-stream")
        values = np.frombuffer(raw, dtype="<u2").reshape(h, w)
    else:
        if raw[:8] != b"\x89PNG\r\n\x1a\n" or raw[24:26] != b"\x10\x00":
            raise ValueError("depth-png")
        with Image.open(io.BytesIO(raw)) as image:
            if image.size != (w, h):
                raise ValueError("depth-size")
            values = np.asarray(image)
    # Bound the geometry per frame. Coverage is relative to the original sampling grid.
    step = max(1, math.ceil(math.sqrt(w*h / budget)))
    y, x = np.nonzero(values[::step, ::step])
    x, y = step*x, step*y
    z = values[y, x].astype(float)/1000
    good = (z >= 0.12) & (z <= 12)
    x, y, z = x[good]+0.5, y[good]+0.5, z[good]
    pos, rot = pose(row["pose"])
    if phone:
        x, y = x*W/w, y*H/h
        fx, fy, cx, cy = lens(depth["intrinsics"], W, H)
        origin, rotation = pos, rot
    else:
        fx, fy, cx, cy = lens(depth["intrinsics"], w, h)
        origin, rotation = pose(depth["pose"])
    camera = np.column_stack(((x-cx)*z/fx, (cy-y)*z/fy, -z))
    points = rotation.apply(camera) + origin
    if sensor:
        fx, fy, cx, cy = lens(row["intrinsics"], W, H)
        rgb = rot.inv().apply(points-pos)
        z = -rgb[:, 2]
        x = cx + fx*rgb[:, 0]/np.maximum(z, 0.01)
        y = cy - fy*rgb[:, 1]/np.maximum(z, 0.01)
    keep = (z > 0.1) & (x >= 0) & (x < W) & (y >= 0) & (y < H)
    pixels = y[keep].astype(int)*W + x[keep].astype(int)
    sorted_ids = np.argsort(z[keep])
    pixels, first = np.unique(pixels[sorted_ids], return_index=True)
    ids = sorted_ids[first]
    frame["depthSha256"] = digest
    frame["depthSource"] = "color-frame" if phone else "sensor-reprojected"
    return pixels, points[keep][ids], z[keep][ids], min(1, w*h/(step*step*W*H))


def support(item, grid):
    pixels, points, z, density = grid
    mask = np.asarray(Image.open(io.BytesIO(base64.b64decode(item["maskPng"]))), dtype=bool)
    inside = mask.ravel()[pixels]
    depths = z[inside]
    coverage = min(1, len(depths)/(density * item["areaPx"]))
    item["depthCoverage"] = round(coverage, 4)
    if len(depths) < 24 or coverage < 0.50:
        item["review"].append("sparse-depth")
        return None
    # Suppress background through holes and depth discontinuities before estimating the visible extent.
    median = np.median(depths)
    deviation = np.abs(depths-median)
    good = deviation <= min(0.65, max(0.06, 3.5*np.median(deviation)))
    if good.sum() < max(24, 0.65*len(depths)):
        item["review"].append("discontinuous-depth")
        return None
    obj = points[inside][good]
    item["depthSamples"] = len(obj)
    item["medianDepthM"] = round(float(median), 4)
    # Keep only the sample in memory across frames, not the full backing array.
    return obj[::max(1, math.ceil(len(obj)/2048))].copy()


def spans_instances(voxels, other_frames):
    """Veto a merged silhouette only when one view sees two distinct surfaces.

    Seeing different parts of one chair in *different* photos is normal.
    Overlapping proposals in one photo can also describe the same chair.
    """
    for name, peers in other_frames:
        covered = []
        for index, peer in peers:
            # Each peer must explain a substantial part of the combined mask
            # and be mostly contained by it. Ignore tiny boundary contacts.
            required = max(3, 0.20*len(voxels), 0.60*len(peer))
            if min(len(peer), len(voxels)) < required or len(voxels & peer) < required:
                continue
            for prior_index, prev in covered:
                if len(peer & prev) <= 0.10*min(len(peer), len(prev)):
                    return {"file": name, "indices": [prior_index, index]}
            covered.append((index, peer))
    return None


def overlap(a, b):
    shared = len(a & b)
    return shared/min(len(a), len(b)) if shared >= 3 else 0


def common_views(cells, rows):
    """Require two independent photos, each directly overlapping every member."""
    # A retry with another filename must not be treated as a separate view.
    images = {rows[name][0].get("imageSha256") for name in cells}
    if not all(images) or len(images) != len(cells):
        return False
    anchors = []
    for filename, voxels in cells.items():
        if any(overlap(voxels, other) < 0.35 for other in cells.values() if other is not voxels):
            continue
        position, _ = pose(rows[filename][0]["pose"])
        if any(np.linalg.norm(position - p) >= 0.05 for p in anchors):
            return True
        anchors.append(position)
    return False


def reconcile(groups, rows):
    """A narrow initial crop can split one object into two groups.

    Join only mutually unique pairs with no shared photo and two common
    anchors. Decide all pairs before merging to prevent transitive joins.
    """
    matches = [[] for _ in groups]
    for i, a in enumerate(groups):
        if len(a["views"]) < 2:
            continue
        for j in range(i+1, len(groups)):
            b = groups[j]
            if len(b["views"]) < 2 or a["label"] != b["label"] or a["views"].keys() & b["views"].keys():
                continue
            if common_views(a["cells"] | b["cells"], rows):
                matches[i].append(j)
                matches[j].append(i)
    for i, group in enumerate(groups):
        partner = matches[i][0] if len(matches[i]) == 1 else None
        if partner is not None and len(matches[partner]) == 1:
            if partner < i:
                continue
            other = groups[partner]
            group["views"].update(other["views"])
            group["cells"].update(other["cells"])
            group["points"].extend(other["points"])
            group["scores"].extend(other["scores"])
        yield group


def lift(folder, frames, *, single_frame=False, review_groups=None):
    """Group only matching labels with shared 5 cm surface voxels in distinct views.
    Every member must agree directly with an anchor, avoiding transitive chain merges.
    """
    rows = records(folder)
    groups = []
    observations = []
    by_label = {}
    spaces = {(str(row.get("arRunId", "")), str(row.get("epoch", 0))) for row, _ in rows.values()}
    for frame in frames:
        row, digest = rows.get(frame["file"], ({}, None))
        frame["recordSha256"] = digest
        frame["epoch"] = row.get("epoch", 0)
        try:
            if len(spaces) > 1:
                raise ValueError("mixed-tracking-frames")
            if not row.get("depth"):
                raise ValueError("no-depth")
            grid = samples(folder, frame, row)
        except (KeyError, TypeError, AttributeError, ValueError, OSError, OverflowError, zlib.error) as exc:
            reason = str(exc) if isinstance(exc, ValueError) and str(exc) in {
                "mixed-tracking-frames", "no-depth", "changed-image", "non-metric", "unregistered-depth",
                "changed-depth", "lens-size", "invalid-pose", "invalid-lens"} else "invalid-depth-or-pose"
            for item in frame["instances"]:
                item["review"].append(reason)
            continue
        for index, item in enumerate(frame["instances"]):
            # A fresh target segmentation constrains a projected outline,
            # but the category still comes from just one source photograph.
            # A plant component is also part of its parent's silhouette.
            # Keep both as 2D evidence only, never independent votes in 3D.
            if item["review"] or str(item.get("confirmation", "")).startswith(("registered:", "detail:")):
                continue
            xyz = support(item, grid)
            if xyz is None:
                continue
            if single_frame:
                # Do not associate a moving animal across camera poses or give it static point votes.
                groups.append(dict(label=item["label"], views={frame["file"]: index}, points=[xyz],
                                   scores=[item["detectorScore"]]))
                continue
            voxels = set(map(tuple, np.floor(xyz/0.05).astype(int).tolist()))
            observations.append((frame["file"], index, item, xyz, voxels))
            by_label.setdefault(item["label"], {}).setdefault(frame["file"], []).append((index, voxels))

    # Inspect all views before choosing group seeds. Otherwise an early merged
    # mask can absorb one instance and reject the other as a same-frame duplicate.
    for filename, index, item, xyz, voxels in observations:
        peers = by_label[item["label"]]
        split = spans_instances(voxels, ((name, sets) for name, sets in sorted(peers.items())
                                        if name != filename and len(sets) >= 2))
        if split:
            # A review link to the two disjoint masks, never an object ID or a vote for the gap.
            item["splitEvidence"] = split
            item["review"].append("spans-multiple-instances")
            continue
        best, score = None, 0
        for group in groups:
            if item["label"] != group["label"]:
                continue
            fraction = overlap(voxels, group["voxels"])
            if fraction >= 0.35 and fraction > score:
                best, score = group, fraction
        if best is not None and filename in best["views"]:
            item["review"].append("overlapping-same-frame")
            continue
        if best is None:
            best = dict(label=item["label"], voxels=voxels, views={}, cells={}, points=[], scores=[])
            groups.append(best)
        best["views"][filename] = index
        best["cells"][filename] = voxels
        best["points"].append(xyz)
        best["scores"].append(item["detectorScore"])
    result = []
    for group in groups if single_frame else reconcile(groups, rows):
        low, high = np.quantile(np.concatenate(group["points"]), [0.02, 0.98], axis=0)
        vec = lambda arr: dict(zip("xyz", arr.round(5).tolist()))
        # One vote per view per cell, independent of image resolution. Include single votes as
        # vetoes against claiming a cell also occupied by a different candidate.
        votes = {}
        for cells in group.get("cells", {}).values():
            for voxel in cells:
                votes[voxel] = votes.get(voxel, 0) + 1
        result.append(dict(label=group["label"], worldPos=vec((low+high)/2), visibleSizeM=vec(high-low),
                           confidence=max(group["scores"]), views=group["views"],
                           cells5cm=[[*cell, votes[cell]] for cell in sorted(votes)]))
        if review_groups:
            # A vote count cannot tell whether the two high-quality masks overlap
            # each other. Retain per-photo support until review, never in JSON.
            result[-1]["_cells"] = group.get("cells", {})
    if review_groups:
        result = review_groups(result, {frame["file"]: frame for frame in frames}, rows)
        for item in result:
            item.pop("_cells", None)
    return result
