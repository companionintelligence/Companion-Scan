"""Measured RGB-D mask support in the scan frame (+Y up, camera looking down -Z).
No fallback distance. Unplaced masks stay in the session with a review reason.
"""
import base64
import hashlib
import io
import json
import math
import os
import zlib

import numpy as np
from PIL import Image
from scipy.spatial import cKDTree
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


def support(item, grid, *, footprint=None):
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
    # Original mask depths may verify an edge crop even when a large
    # object's side was trimmed by the median. Never vote with those pixels.
    if footprint is not None and len(depths) <= 65536:
        footprint.update(shape=mask.shape, area=item["areaPx"],
                         clipped=bool(mask[0].any() or mask[-1].any() or mask[:, 0].any() or mask[:, -1].any()),
                         pixels=pixels[inside].astype(np.int32), z=depths.astype(np.float32))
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


def surface_agreement(a, b, cells, points, trees):
    """Check measured samples across a voxel boundary without adding votes.

    Require real contact within 1 cm in several cells on both surfaces.
    Only then credit cells with a sample within half a cell of the other
    surface. A pair of isolated sightings needs near-complete contact in
    both directions, since it has no other witnesses.
    """
    if points is None:
        return overlap(cells[a], cells[b]) >= 0.35
    shared = cells[a] & cells[b]
    isolated = len(cells) == 2
    if not isolated and len(shared) >= max(3, 0.35*min(len(cells[a]), len(cells[b]))):
        return True
    covered = False
    for source, target in ((a, b), (b, a)):
        if target not in trees:
            trees[target] = cKDTree(points[target])
        xyz = points[source]
        distance, _ = trees[target].query(xyz, distance_upper_bound=0.025)
        close = set(map(tuple, np.floor(xyz[distance < 0.01]/0.05).astype(int).tolist()))
        if len(close) < 3:
            return False
        if isolated:
            if len(close) < 0.75*len(cells[source]):
                return False
        else:
            near = set(map(tuple, np.floor(xyz[np.isfinite(distance)]/0.05).astype(int).tolist()))
            covered |= len(shared | near) >= 0.35*len(cells[source])
    return isolated or covered


def common_views(cells, rows, points=None):
    """Return two independent photos, each directly overlapping every member."""
    # A retry with another filename must not be treated as a separate view.
    images = {rows[name][0].get("imageSha256") for name in cells}
    if not all(images) or len(images) != len(cells):
        return None
    anchors, trees = [], {}
    for filename in cells:
        if any(not surface_agreement(filename, other, cells, points, trees) for other in cells if other != filename):
            continue
        position, _ = pose(rows[filename][0]["pose"])
        for name, p in anchors:
            if np.linalg.norm(position - p) >= 0.05:
                return name, filename
        anchors.append((filename, position))
    return None


def projection_support(xyz, target, camera):
    """Project one accepted crop onto the measured pixels of a broader mask."""
    origin, rotation, (fx, fy, cx, cy) = camera
    x, y, z = rotation.inv().apply(xyz - origin).T
    z = -z
    u, v = cx+fx*x/np.maximum(z, .1), cy-fy*y/np.maximum(z, .1)
    h, w = target["shape"]
    visible = (z > .1) & (u >= 0) & (u < w) & (v >= 0) & (v < h)
    pixel = v[visible].astype(int)*w + u[visible].astype(int)
    measured = target["pixels"]
    idx = np.minimum(np.searchsorted(measured, pixel), len(measured)-1)
    error = np.abs(target["z"][idx] - z[visible])
    match = (measured[idx] == pixel) & (error < .025)
    # Demand distinct measured pixels even when many samples project into
    # one. A silhouette alone cannot join two offset, parallel surfaces.
    unique = len(np.unique(pixel[match]))
    if unique < 12 or len(np.unique(pixel[match & (error < .01)])) < 6:
        return 0.
    fraction = float(match.sum())/len(xyz)
    return fraction if unique >= 24 else min(fraction, .25)


def clipped_tracks(groups, rows, footprints, crowded, trace):
    """Attach tiny edge crops to one well-observed surface, without chaining."""
    by_label = {}
    for i, group in enumerate(groups):
        if group["label"] not in crowded:
            by_label.setdefault(group["label"], []).append(i)

    joins = {}
    for ids in by_label.values():
        established = [i for i in ids if len(groups[i]["views"]) >= 3]
        if len(ids) < 2 or len(established) != 1:
            continue
        anchor = established[0]
        evidence = footprints.get(groups[anchor]["label"], {})
        names = [name for i in ids for name in groups[i]["views"]]
        hashes = {rows[name][0].get("imageSha256") for name in names}
        if len(hashes) != len(names) or not all(hashes):
            continue
        cameras = {name: pose(rows[name][0]["pose"]) for name in names}

        def separate(a, b):
            return np.linalg.norm(cameras[a][0]-cameras[b][0]) >= .05

        anchors = dict(zip(groups[anchor]["cells"], groups[anchor]["points"], strict=True))
        trees = {}

        def contact(xyz, name):
            # Raw pixels outside the robust depth trim may corroborate a
            # match. Require contact with the retained surface as well.
            if name not in trees:
                trees[name] = cKDTree(anchors[name])
            dist, indexes = trees[name].query(xyz, distance_upper_bound=.025)
            return np.any(dist < .01) and len(np.unique(indexes[np.isfinite(dist)])) >= 3

        def witnesses(group):
            crops = list(group["views"])
            if any(not evidence.get(name, {}).get("clipped") for name in crops):
                return None
            if len(crops) == 2 and not separate(*crops):
                return None
            support = {}
            for name in groups[anchor]["views"]:
                target = evidence.get(name)
                if not target or any(target["area"] < 2*evidence[c]["area"] or
                                     not separate(c, name) for c in crops):
                    continue
                camera = (*cameras[name], target["lens"])
                score = min(projection_support(xyz, target, camera) for xyz in group["points"])
                if score >= .1:
                    support[name] = score
            # Two independent crops must agree with the same overview. One
            # crop needs two independent overviews and a full view's worth of
            # combined overlap. Never recruit a newly attached crop as proof.
            for ref, score in support.items():
                if score < .45 or not all(contact(xyz, ref) for xyz in group["points"]):
                    continue
                if len(crops) == 2:
                    return [ref]
                for other, second in support.items():
                    if separate(ref, other) and score + second >= 1:
                        return [ref, other]
            return None

        joined = [anchor]
        for i in ids:
            if i == anchor:
                continue
            proof = witnesses(groups[i])
            if proof:
                joined.append(i)
                if trace:
                    trace(dict(stage="edge", crops=list(groups[i]["views"]), anchors=proof))
        if len(joined) > 1:
            joined.sort()
            for i in joined:
                joins[i] = joined
    return joins


def join_tracks(groups, ids):
    first = groups[ids[0]]
    for i in ids[1:]:
        other = groups[i]
        first["views"].update(other["views"])
        first["cells"].update(other["cells"])
        first["points"].extend(other["points"])
        first["scores"].extend(other["scores"])
    return first


def reconcile(groups, rows, *, refine=False, trace=None, footprints=None, crowded=()):
    """Require direct witnesses to the whole join. Never join a chain of pairs."""
    # Avoid point searches between distant singletons when a frame contains
    # many objects of the same class.
    bounds = {}
    if refine:
        for i, group in enumerate(groups):
            if len(group["views"]) == 1:
                xyz = group["points"][0]
                bounds[i] = xyz.min(axis=0), xyz.max(axis=0)

    def witnesses(indices):
        cells = {name: voxels for i in indices for name, voxels in groups[i]["cells"].items()}
        if len(cells) != sum(len(groups[i]["views"]) for i in indices):
            return None  # Two detections in one photo must stay separate.
        points = None
        if refine:
            points = {name: xyz for i in indices for name, xyz in
                      zip(groups[i]["cells"], groups[i]["points"], strict=True)}
        anchors = common_views(cells, rows, points)
        if trace:
            trace(dict(stage="reconcile", groups=indices, anchors=anchors))
        return anchors

    # Quantization can fragment a single label into more than two tracks.
    # Try all its repeated tracks together only when the very same pair of
    # cameras directly supports every observation, including both extremes.
    joins = {}
    if refine:
        repeated = {}
        for i, group in enumerate(groups):
            if len(group["views"]) >= 2:
                repeated.setdefault(group["label"], []).append(i)
        for ids in repeated.values():
            if len(ids) > 2 and witnesses(ids):
                for i in ids:
                    joins[i] = ids

    # Otherwise require mutually unique partners. Never use a single
    # sighting to extend an established group.
    matches = [[] for _ in groups]
    for i, a in enumerate(groups):
        single = len(a["views"]) == 1
        if i in joins or (single and not refine):
            continue
        for j in range(i+1, len(groups)):
            b = groups[j]
            if j in joins or a["label"] != b["label"] or single != (len(b["views"]) == 1):
                continue
            if single:
                lo, hi = bounds[i]
                other_lo, other_hi = bounds[j]
                if np.any(lo > other_hi+0.01) or np.any(other_lo > hi+0.01):
                    continue
            if witnesses([i, j]):
                matches[i].append(j)
                matches[j].append(i)
    tracks, sources = [], []
    for i, group in enumerate(groups):
        ids = joins.get(i)
        if not ids:
            partner = matches[i][0] if len(matches[i]) == 1 else None
            ids = sorted((i, partner)) if partner is not None and len(matches[partner]) == 1 else [i]
        if ids[0] != i:
            continue
        tracks.append(join_tracks(groups, ids))
        sources.append(ids)
    edges = clipped_tracks(tracks, rows, footprints, crowded, trace) if footprints else {}
    for i in range(len(tracks)):
        ids = edges.get(i, [i])
        if ids[0] != i:
            continue
        group = join_tracks(tracks, ids)
        if trace:
            seeds = [seed for index in ids for seed in sources[index]]
            trace(dict(stage="result", groups=seeds, label=group["label"], views=dict(group["views"])))
        yield group


def lift(folder, frames, *, single_frame=False, review_groups=None, trace=None):
    """Group matching masks using measured surfaces in independent views.

    SCAN_MASK_SURFACE_ASSOCIATION=1 checks voxel boundaries and clipped surfaces.
    Raw voxel votes are unchanged. The optional trace callback is for local
    diagnosis only. No photo or decision records are written by this function.
    """
    refine = not single_frame and os.getenv("SCAN_MASK_SURFACE_ASSOCIATION") == "1"
    rows = records(folder)
    groups = []
    observations = []
    # Cache bounded sparse depth only for labels that could need an edge
    # check. One candidate per label per photo. A peer vetoes this fallback.
    footprints, crowded, clipped = {}, set(), set()
    if refine:
        for frame in frames:
            seen = set()
            for item in frame["instances"]:
                label = item["label"]
                if label in seen:
                    crowded.add(label)
                seen.add(label)
                box = item.get("bboxPx")
                if not box or box[0] == 0 or box[1] == 0 or box[2] == frame["width"]-1 or box[3] == frame["height"]-1:
                    clipped.add(label)
    track_edges = clipped - crowded if refine and len(frames) <= 16 else set()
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
            footprint = {} if item["label"] in track_edges else None
            xyz = support(item, grid, footprint=footprint)
            if footprint:
                intrinsics = row["depth"]["intrinsics"] if frame["depthSource"] == "color-frame" else row["intrinsics"]
                footprint["lens"] = lens(intrinsics, frame["width"], frame["height"])
                footprints.setdefault(item["label"], {})[frame["file"]] = footprint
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
    shifted = {}
    if refine:
        observations.sort(key=lambda obs: (obs[0], obs[1]))
        # A merged mask can sit across a voxel boundary from the separate
        # instances. Recheck on a second grid only as a veto, never a vote.
        for filename, index, item, xyz, _ in observations:
            if item["label"] in crowded:
                cells = set(map(tuple, np.floor((xyz+0.01)/0.05).astype(int).tolist()))
                shifted.setdefault(item["label"], {}).setdefault(filename, {})[index] = cells
    for filename, index, item, xyz, voxels in observations:
        peers = by_label[item["label"]]
        split = spans_instances(voxels, ((name, sets) for name, sets in sorted(peers.items())
                                        if name != filename and len(sets) >= 2))
        if not split and item["label"] in shifted:
            peers = shifted[item["label"]]
            split = spans_instances(peers[filename][index], ((name, sets.items()) for name, sets in sorted(peers.items())
                                                           if name != filename and len(sets) >= 2))
        if split:
            if trace:
                trace(dict(stage="split", file=filename, index=index, evidence=split))
            # A review link to the two disjoint masks, never an object ID or a vote for the gap.
            item["splitEvidence"] = split
            item["review"].append("spans-multiple-instances")
            continue
        best, score = None, 0
        for group_id, group in enumerate(groups):
            if item["label"] != group["label"]:
                continue
            fraction = overlap(voxels, group["voxels"])
            if trace:
                trace(dict(stage="compare", file=filename, index=index, group=group_id, overlap=fraction))
            if fraction >= 0.35 and fraction > score:
                best, score = group, fraction
        if best is not None and filename in best["views"]:
            item["review"].append("overlapping-same-frame")
            continue
        if best is None:
            best = dict(label=item["label"], voxels=voxels, views={}, cells={}, points=[], scores=[])
            if trace:
                trace(dict(stage="seed", file=filename, index=index, group=len(groups), label=item["label"]))
            groups.append(best)
        best["views"][filename] = index
        best["cells"][filename] = voxels
        best["points"].append(xyz)
        best["scores"].append(item["detectorScore"])
    result = []
    tracks = groups if single_frame else reconcile(groups, rows, refine=refine, trace=trace,
                                                  footprints=footprints, crowded=crowded)
    for group in tracks:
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
