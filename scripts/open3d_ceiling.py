"""Short, measured seams between independent upward views of a clipped surface."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext

import numpy as np
import open3d as o3d
from scipy.spatial import Delaunay, QhullError

import open3d_detail as detail


def samples(folder, frames, support):
    """Take locally smooth, color-supported pixels, with source ID and normal."""
    groups = []
    for i in detail.steep_views(frames):
        w, h, fx, fy, cx, cy, transform = frames[i]
        pose = np.asarray(transform)
        if pose[1, 2] > -.85:
            continue
        depth = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h, w) * .001
        step = max(2, int(np.sqrt(w * h / 10000)))
        y, x = np.mgrid[2:h - 2:step, 2:w - 2:step]
        valid = (depth[y, x] > .10) & (depth[y, x] < 1.55)
        if not valid.any():
            continue
        u = x[valid, None] + [0, -1, 1, 0, 0]
        t = y[valid, None] + [0, 0, 0, -1, 1]
        z = depth[t, u]
        xyz = np.stack([(u + .5 - cx) * z / fx, (cy - t - .5) * z / fy, -z], axis=-1)
        xyz = xyz @ pose[:3, :3].T + pose[:3, 3]
        normal = np.cross(xyz[:, 1] - xyz[:, 2], xyz[:, 3] - xyz[:, 4])
        normal /= np.maximum(np.linalg.norm(normal, axis=1)[:, None], 1e-10)
        keep = (np.ptp(z, axis=1) < .04) & (support.query(xyz[:, 0])[0] < .055)
        groups.append(np.column_stack((xyz[keep, 0], normal[keep], np.full(keep.sum(), i))))
    if len(groups) < 2:
        return None
    samples = np.vstack(groups)
    # A repeated position cannot outvote a second camera.
    _, idx = np.unique(np.floor(samples[:, :3] / .01).astype(int), axis=0, return_index=True)
    if not 4 <= len(idx) <= 16384:
        return None
    return samples[idx, :3], samples[idx, 3:6], samples[idx, 6].astype(int)


def candidates(points):
    """Partition the cloud into overlapping local tiles to bound the triangulation."""
    tile = .12
    cells = np.floor(points / tile).astype(int)
    keys = np.unique(cells, axis=0)
    if len(keys) > 512:
        return np.empty((0, 3), int)
    x, y, z = points.astype(float, copy=False).T

    def triangulate(key):
        centre = (key + .5) * tile
        width = tile / 2 + .06
        idx = np.flatnonzero((np.abs(x - centre[0]) < width)
                             & (np.abs(y - centre[1]) < width)
                             & (np.abs(z - centre[2]) < width))
        if not 4 <= len(idx) <= 2048:
            return None
        try:
            tetra = Delaunay(points[idx]).simplices
        except QhullError:
            return None
        if len(tetra) > 24576:
            return None
        faces = idx[tetra[:, [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]]].reshape(-1, 3)]
        # Sum each axis in corner order without materializing all 9 coordinates per face.
        a, b, c = faces.T
        owned = np.ones(len(faces), bool)
        for axis, value in zip(points.T, key):
            owned &= np.floor((axis[a] + axis[b] + axis[c]) / 3 / tile) == value
        return np.sort(faces[owned], axis=1)

    # Independent tiles, in the original order. Bound outstanding work
    # even when an early tile would exhaust the pre-deduplication cap.
    pieces = []
    retained = 0
    workers = detail.RAY_THREADS if len(points) >= 8192 else 1
    batch = 2 * workers
    with (ThreadPoolExecutor(max_workers=workers) if workers > 1 else nullcontext()) as pool:
        process = pool.map if pool else map
        for start in range(0, len(keys), batch):
            for faces in process(triangulate, keys[start:start + batch]):
                if faces is None:
                    continue
                retained += len(faces)
                if retained > 327680:
                    return np.empty((0, 3), int)
                pieces.append(faces)
    if not pieces:
        return np.empty((0, 3), int)
    # Row-major keys preserve the lexicographic order of the sorted triples.
    if len(points) ** 3 > np.iinfo(np.intp).max:
        return np.unique(np.vstack(pieces), axis=0)
    shape = (len(points),) * 3
    packed = np.ravel_multi_index(np.vstack(pieces).T, shape)
    return np.column_stack(np.unravel_index(np.unique(packed), shape))


def clear_sightlines(folder, frames, centres):
    clear = np.ones(len(centres), bool)
    for i, (w, h, fx, fy, cx, cy, transform) in enumerate(frames):
        pose = np.asarray(transform)
        local = (centres - pose[:3, 3]) @ pose[:3, :3]
        z = -local[:, 2]
        ids = np.flatnonzero(clear & (z > .10) & (z < 6))
        x = np.floor(cx + local[ids, 0] * fx / z[ids]).astype(int)
        y = np.floor(cy - local[ids, 1] * fy / z[ids]).astype(int)
        ok = (x >= 0) & (y >= 0) & (x < w) & (y < h)
        if not ok.any():
            continue
        depth = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h, w)
        clear[ids[ok]] &= depth[y[ok], x[ok]] * .001 - z[ids[ok]] <= .055
    return clear


def seam_faces(points, normals, views, origins, support, mesh, folder, frames, *, detail_pass=False, faces=None):
    if faces is None:
        faces = candidates(points)
    if not len(faces):
        return faces
    # Each triangle must contain measured vertices from two separated cameras.
    cameras = origins[views[faces]]
    sep = np.linalg.norm(cameras - np.roll(cameras, 1, axis=1), axis=2)
    faces = faces[sep.max(axis=1) >= .12]
    if not len(faces):
        return faces
    xyz = points[faces]
    centre = xyz.mean(axis=1)
    edges = xyz - np.roll(xyz, 1, axis=1)
    length = np.linalg.norm(edges, axis=2).max(axis=1)
    normal = np.cross(edges[:, 0], edges[:, 1])
    area = np.linalg.norm(normal, axis=1)
    normal /= np.maximum(area[:, None], 1e-15)
    dot = np.einsum('ijk,ik->ij', normals[faces], normal)
    tilt = np.abs(dot)
    # Reject slivers, mismatched tangent planes and long or unsupported spans.
    # A second pass may close curved edges, but also checks all three
    # measured corners against every input image before accepting them.
    if detail_pass:
        valid = (length <= .09) & (area > .13 * length ** 2)
        valid &= (tilt.min(axis=1) > .60) & (tilt.mean(axis=1) > .80)
    else:
        valid = (length <= .09) & (area > .18 * length ** 2)
        valid &= (tilt.min(axis=1) > .75) & (tilt.mean(axis=1) > .91)
    valid &= (dot.min(axis=1) > 0) | (dot.max(axis=1) < 0)
    valid &= np.linalg.norm(xyz - centre[:, None], axis=2).max(axis=1) < .055
    valid &= support.query(centre)[0] < .055
    if not valid.any():
        return faces[:0]
    d = mesh.compute_distance(o3d.core.Tensor(centre[valid].astype('f4')), nthreads=2).numpy()
    ids = np.flatnonzero(valid)[d > (.004 if detail_pass else .006)]
    if not len(ids):
        return faces[:0]
    ids = ids[clear_sightlines(folder, frames, centre[ids])]
    midpoints = (xyz[ids] + np.roll(xyz[ids], 1, axis=1)) / 2
    ids = ids[clear_sightlines(folder, frames, midpoints.reshape(-1, 3)).reshape(-1, 3).all(axis=1)]
    if detail_pass and len(ids):
        clear = clear_sightlines(folder, frames, xyz[ids].reshape(-1, 3))
        ids = ids[clear.reshape(-1, 3).all(axis=1)]
    # Camera-facing winding. Prefer the widest supported seam over a sliver
    # on the same directed edge. Each edge can be shared at most twice.
    out, seen = [], set()
    for i in ids[np.argsort(-area[ids], kind='stable')]:
        a, b, c = faces[i]
        if dot[i].sum() > 0:
            b, c = c, b
        sides = {(a, b), (b, c), (c, a)}
        if seen.isdisjoint(sides):
            seen.update(sides)
            out.append((a, b, c))
        if len(out) == 1024:
            break
    out = np.asarray(out, dtype=int).reshape(-1, 3)
    return visible_seams(mesh, points, out, views, origins) if detail_pass else out


def prepare_ceiling(folder, frames, support):
    """Only triangulation is independent of the current surface."""
    data = samples(folder, frames, support)
    return () if data is None else (*data, candidates(data[0]))


def repair_ceiling(folder, frames, support, v, faces, *, detail_pass=False, prepared=None):
    """Append seams only. The caller enforces the combined face budget."""
    if prepared is None:
        prepared = prepare_ceiling(folder, frames, support)
    if not prepared:
        return v, faces
    pos, normals, views, seams = prepared
    origins = np.array([np.asarray(frame[-1])[:3, 3] for frame in frames])
    added = seam_faces(pos, normals, views, origins, support, detail.scene(v, faces), folder, frames,
                       detail_pass=detail_pass, faces=seams)
    if not len(added):
        return v, faces
    used, remap = np.unique(added.ravel(), return_inverse=True)
    return np.vstack((v, pos[used])), np.vstack((faces, remap.reshape(-1, 3) + len(v)))


def corroborated_tiles(folder, frames, index, tiles, trees):
    """Subdivide a continuous close-range depth image beside verified edges."""
    ring = tiles[:, [0, 2, 3, 1]]
    edges = np.roll(ring, 1, axis=1) - ring
    normals = np.cross(edges, np.roll(edges, 1, axis=1))
    normals /= np.maximum(np.linalg.norm(normals, axis=2)[:, :, None], 1e-10)
    normal = normals.mean(axis=1)
    good = np.linalg.norm(edges, axis=2).max(axis=1) < .045
    # A curved patch may have varying normals. Reject folds and compare
    # metric offsets against a unit normal, even for foreshortened tiles.
    length = np.linalg.norm(normal, axis=1)
    good &= (length > .85) & ((normals * normal[:, None]).sum(axis=2) > 0).all(axis=1)
    normal /= np.maximum(length[:, None], 1e-10)
    centre = ring.mean(axis=1)
    confirmed = np.zeros(len(tiles), bool)
    # The larger search radius applies only to continuous tiles that also
    # pass the nine-point visibility check below.
    confirmed[good] = detail.edge_support(
        frames, index, centre[good], normal[good], trees, nearest=.055, radius=.11)
    ids = np.flatnonzero(confirmed)
    if len(ids):
        test = np.concatenate([ring[ids], centre[ids, None], ring[ids] + edges[ids] * .5], axis=1)
        clear = clear_sightlines(folder, frames, test.reshape(-1, 3))
        confirmed[ids] &= clear.reshape(-1, 9).all(axis=1)
    return confirmed


def visible_seams(mesh, points, faces, views, origins):
    """A long isolated chord on a curved surface can appear well in front of it at a grazing angle.
    Decline that extra facet when all source cameras already see a surface just behind it.
    """
    if not len(faces):
        return faces
    p = points[faces]
    span = np.linalg.norm(p - np.roll(p, 1, axis=1), axis=2).max(axis=1)
    isolated = (np.bincount(faces.ravel())[faces] == 1).all(axis=1)
    ids = np.flatnonzero(isolated & (span > .055))
    if not len(ids):
        return faces
    p = p[ids]
    # Sample centre and edge midpoints. Preserve the chord if any sample
    # would see empty space, a distinct layer or a closer occluder.
    probes = np.concatenate([p.mean(axis=1, keepdims=True), (p + np.roll(p, 1, axis=1)) / 2], axis=1)
    cams = origins[views[faces[ids]], None, :]
    delta = probes[:, None] - cams
    length = np.linalg.norm(delta, axis=-1)
    rays = np.concatenate([np.broadcast_to(cams, delta.shape), delta], axis=-1)
    hit = mesh.cast_rays(o3d.core.Tensor(rays.astype('f4')), nthreads=1)['t_hit'].numpy()
    difference = (hit - 1) * length
    redundant = ((difference >= 0) & (difference <= .055)).all(axis=(1, 2))
    return np.delete(faces, ids[redundant], axis=0)
