"""Build a visual shell from a single field's optical depth and measured enclosure.
Raw measured triangles stay in the capture for comparison. This mesh is inferred.
"""

import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
from scipy import ndimage
from scipy.spatial import ConvexHull
from skimage.measure import marching_cubes
import fast_simplification
from geometry_check import inside
from image_check import inputs


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def enclosure(planes, step):
    poly = np.asarray(planes["floor"]["xz"])
    floor, ceiling = [planes[key]["elevationM"] for key in ("floor", "ceiling")]
    if (
        poly.ndim != 2
        or poly.shape[1] != 2
        or not np.isfinite(poly).all()
        or len(poly) < 3
        or not 0 < step < 0.2
        or not 0 < ceiling - floor < 25
    ):
        raise ValueError("Invalid room")
    x0, z0 = poly.min(0)
    x1, z1 = poly.max(0)
    start = np.array([x0, floor, z0], np.float32) - 4 * step
    dims = np.ceil((np.array([x1, ceiling, z1]) + 4 * step - start) / step).astype(int)
    if np.any(dims < 4) or np.any(dims > 1600) or np.prod(dims) > 8000000:
        raise ValueError("Volume exceeds mobile room budget")
    axes = [a + np.arange(n, dtype="f") * step for a, n in zip(start, dims)]
    x, y, z = axes
    p = np.stack(np.meshgrid(x, z, indexing="ij"), -1).reshape(-1, 2)
    dist = np.full(len(p), np.inf)
    for a, b in zip(poly, np.roll(poly, -1, axis=0)):
        v = b - a
        q = p - a
        t = np.clip((q @ v) / max(v @ v, 1e-12), 0, 1)
        dist = np.minimum(dist, np.linalg.norm(q - t[:, None] * v, axis=1))
    dist[~inside(p, poly)] *= -1
    wall = dist.reshape(len(x), 1, len(z))
    vertical = np.minimum(y - floor, ceiling - y)[None, :, None]
    room = np.minimum(wall, vertical).astype("f")
    return axes, room, vertical


def native_free_space(folder, axes, step, T, room, sha):
    # Camera sweeps look outward. No optical measurement through the middle of
    # the sweep does not imply a solid there. Flood-fill from the tracked eyes
    # with the native shell as a barrier, only inside the camera hull.
    (mesh,) = [
        m
        for m in json.loads((folder / "spaces.json").read_text())["spaces"]
        if m.get("label") == "GLOBAL_MESH"
    ]
    file = folder / mesh["meshFile"]
    if file.resolve().parent != folder.resolve() or digest(file) != sha:
        raise ValueError("Different measured mesh")
    if not (
        0 < mesh["vertices"] < 500000
        and 0 < mesh["indices"] <= 1500000
        and mesh["indices"] % 3 == 0
        and file.stat().st_size == 12 * mesh["vertices"] + 4 * mesh["indices"]
    ):
        raise ValueError("Invalid measured mesh length")
    v = np.fromfile(file, dtype="<f4", count=3 * mesh["vertices"]).reshape(-1, 3)
    idx = np.fromfile(file, dtype="<u4", offset=v.size * 4).reshape(-1, 3)
    q = np.array(mesh["rotation"])
    if q.shape != (4,) or not abs(np.linalg.norm(q) - 1) < 0.001 or idx.max() >= len(v):
        raise ValueError("Invalid mesh pose or index")
    u = q[:3] / np.linalg.norm(q)
    v = v + 2 * np.cross(u, np.cross(u, v) + q[3] * v) + np.asarray(mesh["origin"])
    if not np.isfinite(v).all() or np.max(abs(v)) > 500 or len(idx) > 500000:
        raise ValueError("Invalid measured mesh")
    base = np.array([x[0] for x in axes])
    walls = np.zeros_like(room, dtype=bool)
    tri = (v[idx] - base) / step
    spans = np.max(np.linalg.norm(tri - np.roll(tri, 1, axis=1), axis=2), 1)
    # Conservative surface rasterization with at most one voxel between samples.
    for power in range(12):
        size = 2**power
        choose = (spans <= size) & (spans > size / 2 if power else True)
        if not choose.any():
            continue
        r, c = np.tril_indices(size + 1)
        bary = np.array([1 - r / size, (r - c) / size, c / size]).T
        cur = tri[choose]
        for chunk in np.array_split(cur, 1 + len(cur) * len(r) // 100000):
            ijk = np.rint(bary @ chunk).reshape(-1, 3).astype(int)
            ijk = ijk[np.all((ijk >= 0) & (ijk < room.shape), axis=1)]
            walls[tuple(ijk.T)] = True
    poses = T[:, :3, 3]
    seed = np.zeros_like(walls)
    pix = np.rint((poses - base) / step).astype(int)
    if np.any((pix < 0) | (pix >= room.shape)):
        raise ValueError("Camera outside grid")
    seed[tuple(pix.T)] = True
    free = ndimage.binary_propagation(seed, mask=(room > 0) & (~ndimage.binary_dilation(walls)))
    free = ndimage.binary_dilation(free, iterations=1) & ~walls
    x, y, z = axes
    hull = ConvexHull(poses[:, [0, 2]]).equations
    interior = np.ones((len(x), len(z)), bool)
    for a, b, c in hull:
        interior &= (a * x[:, None] + b * z + c) < 0.14
    return free & interior[:, None, :] & (room > step)


def mixed_volume(depths, T, K, axes, room, vertical, step, free):
    # Positive signed distance is on the visible, free-space side.
    trunc = 3.0 * step
    if depths.ndim != 3 or len(depths) != len(T) or depths.dtype != np.uint16:
        raise ValueError("Expected one uint16 camera-Z image in millimetres per left pose")
    value = np.zeros_like(room)
    weight = np.zeros_like(room)
    count = np.zeros(room.shape, np.uint16)
    h, w = depths.shape[1:]
    # Slabs keep memory bounded for larger rooms.
    for begin in range(0, len(axes[0]), 32):
        j = slice(begin, begin + 32)
        voxels = np.stack(np.meshgrid(axes[0][j], *axes[1:], indexing="ij"), axis=-1).reshape(-1, 3)
        points = np.flatnonzero(room[j].ravel() > -trunc)
        xyz = voxels[points]
        num = value[j].ravel()
        den = weight[j].ravel()
        hits = count[j].ravel()
        for dep, cam in zip(depths, T.astype("f")):
            rays = (xyz - cam[:3, 3]) @ cam[:3, :3]
            z = -rays[:, 2]
            inv = 1 / np.maximum(0.08, z)
            u = K[0, 0] * rays[:, 0] * inv + K[0, 2]
            v = -K[1, 1] * rays[:, 1] * inv + K[1, 2]
            valid = (u >= 1) & (v >= 1) & (u < w - 1) & (v < h - 1) & (z > 0.13)
            idx = np.flatnonzero(valid)
            d = dep[v[idx].astype(int), u[idx].astype(int)] * 0.001
            delta = d - z[idx]
            keep = (d > 0.12) & (delta >= -trunc)
            a = points[idx[keep]]
            diff = np.minimum(delta[keep] / trunc, 1)
            # Distance decay and limited free-space voting keep far views from carving away thin objects.
            vote = np.minimum(1, 2.5 / np.maximum(d[keep], 0.1)) ** 2 * np.where(diff >= 1, 0.30, 1.0)
            num[a] += diff * vote
            den[a] += vote
            hits[a] += 1
    prior = np.clip(room / trunc, -1, 1)
    # Protect the measured floor / ceiling where the optical field sees no nearby obstruction.
    # Outside the envelope the room remains closed. No image confidence is claimed for these areas.
    blend = np.where(
        (vertical < 0.08) & (room >= vertical - 0.01), 4.0, np.where(room < 0.055, 1.4, 0.0)
    )
    mean = (value + blend * prior) / (weight + blend + 1e-8)
    sdf = np.where(count >= 2, mean, np.where((count == 1) & (weight > 0.08), mean, -0.8))
    inferred = free & (count == 0)
    sdf[inferred] = 0.75
    sdf = np.minimum(sdf, prior + 0.06)
    sdf[room < 0] = np.minimum(sdf[room < 0], prior[room < 0])
    sdf = ndimage.gaussian_filter(sdf.astype(np.float32), 1.12)
    # Keep only connected free space accessible from the captured trajectory. This rejects
    # isolated pockets in the unobserved solid, without closing visible furniture silhouettes.
    labels, n = ndimage.label(sdf > 0)
    if not n:
        raise ValueError("No connected free space in this reconstruction")
    sizes = np.bincount(labels.ravel())
    largest = 1 + np.argmax(sizes[1:])
    mask = labels == largest
    sdf[(~mask) & (sdf > 0)] = -0.1
    obstacle, _ = ndimage.label(~mask)
    counts = np.bincount(obstacle.ravel())
    small = (counts[obstacle] < 220) & (obstacle > 0)
    sdf[small] = 0.1
    return sdf, dict(
        inferredFreeVoxels=int(inferred.sum()),
        visibleVoxels=int((count >= 2).sum()),
        connectedVoxels=int(mask.sum()),
        voxels=int(room.size),
        truncationM=trunc,
    )


def triangles(sdf, axes, step, budget):
    pts, faces, _, _ = marching_cubes(sdf, level=0, allow_degenerate=False)
    # Select winding by sampling which side points into free space.
    a, b, c = pts[faces].transpose(1, 0, 2)
    normal = np.cross(b - a, c - a)
    gradient = np.stack(np.gradient(sdf), axis=-1)
    direction = gradient[tuple(np.rint((a + b + c) / 3).astype(int).T)]
    if np.sum(normal * direction) < 0:
        faces = faces[:, [0, 2, 1]]
    raw = len(faces)
    start = np.array([a[0] for a in axes])
    pts = pts * step + start
    if len(faces) > budget:
        pts, faces = fast_simplification.simplify(
            pts.astype("d"), faces.astype(np.int32), target_count=budget, agg=6
        )
    if not np.isfinite(pts).all() or faces.min() < 0 or faces.max() >= len(pts):
        raise ValueError("Invalid surface topology")
    return pts.astype("<f4"), faces.astype("<u4"), raw


def build(src, model, path, out, step, budget):
    with np.load(path, allow_pickle=False) as file:
        depths = file["depth_mm"]
        channel = str(file["channel"]) if "channel" in file else "optical"
        if channel not in {"surface", "optical"}:
            raise ValueError("Unknown depth channel")
        if str(file["field_sha256"]) != digest(model / "field.npz"):
            raise ValueError("Depth belongs to another field")
    cfg = json.loads((src / "transforms.json").read_text())
    metric = json.loads((model / "metrics.json").read_text())
    _, T, K = inputs(src)
    if not np.allclose(
        T, np.array([m["T"] for m in metric["manifest"] if m["eye"] == 0]), atol=1e-6, rtol=0
    ):
        raise ValueError("Camera mismatch")
    if depths.ndim != 3 or depths.shape[1] * cfg["w"] != depths.shape[2] * cfg["h"] or budget < 4:
        raise ValueError("Invalid depth dimensions or mesh budget")
    K[:2] *= np.array([depths.shape[2] / cfg["w"], depths.shape[1] / cfg["h"]])[:, None]
    planes = json.loads((src / "bounds/floor-reference.json").read_text())
    if digest(src / "bounds/floor-reference.json") != metric["guidance"]["reference_sha256"]:
        raise ValueError("Different enclosure")
    axes, room, vertical = enclosure(planes, step)
    free = native_free_space(src / "bounds", axes, step, T, room, metric["guidance"]["mesh_sha256"])
    sdf, report = mixed_volume(depths, T, K.astype("f"), axes, room, vertical, step, free)
    v, f, raw = triangles(sdf, axes, step, budget)
    out.mkdir(exist_ok=True, parents=True)
    dest = out / "corrected.bin"
    dest.write_bytes(v.tobytes() + f.tobytes())
    result = dict(
        vertices=len(v),
        indices=f.size,
        rotation=[0, 0, 0, 1],
        origin=[0, 0, 0],
        meshSha256=metric["guidance"]["mesh_sha256"],
        fieldSha256=digest(model / "field.npz"),
        depthSha256=digest(path),
        correctedMeshSha256=digest(dest),
        rawFaces=raw,
        stepM=step,
        method=f"Projective TSDF from {channel} depth of one learned field in OpenXR STAGE, closed using measured footprint and vertical extent. For visualization only. Occluded and unsupported surfaces may be inferred.",
        **report,
    )
    (out / "corrected.json").write_text(json.dumps(result, indent=2) + "\n")
    print(result)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    for arg in ["capture", "model", "depths", "output"]:
        cli.add_argument(arg, type=Path)
    cli.add_argument("--voxel", type=float, default=0.04)
    cli.add_argument("--triangles", type=int, default=18000)
    a = cli.parse_args()
    build(a.capture, a.model, a.depths, a.output, a.voxel, a.triangles)
