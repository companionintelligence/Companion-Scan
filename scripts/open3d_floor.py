"""Repair a low, unsupported TSDF rim when independent views measure floor behind it."""

import numpy as np
from scipy.ndimage import maximum_filter
from scipy.spatial import Delaunay, QhullError, cKDTree

import open3d_detail as detail


def _observations(folder, frames, points):
    for i, (w, h, fx, fy, cx, cy, transform) in enumerate(frames):
        pose = np.asarray(transform)
        local = (points - pose[:3, 3]) @ pose[:3, :3]
        z = -local[:, 2]
        ids = np.flatnonzero((z > .1) & (z < 6))
        x = np.floor(cx + local[ids, 0] * fx / z[ids]).astype(int)
        y = np.floor(cy - local[ids, 1] * fy / z[ids]).astype(int)
        ok = (x >= 0) & (x < w) & (y >= 0) & (y < h)
        if ok.any():
            depth = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h, w)
            yield i, ids[ok], z[ids[ok]], depth, y[ok], x[ok]


def _floor_rim(folder, frames, samples, base):
    # A low, tight band of measured points must carry at least 5% of the cloud.
    if len(samples) < 100:
        return None
    y = samples[:, 1]
    band = y[np.abs(y - np.quantile(y, .05)) < .005]
    if len(band) * 20 < len(samples):
        return None
    floor = np.median(band)
    candidates = np.flatnonzero((base[:, 1] > floor + .05) & (base[:, 1] < floor + .4))
    if len(candidates) < 6 or len(candidates) > 32768:
        return None
    p = base[candidates]
    origins = np.array([np.asarray(frame[-1])[:3, 3] for frame in frames])
    seen = np.zeros(len(p), bool)
    independent = np.zeros(len(p), bool)
    first = np.full(len(p), -1)
    for i, ids, z, depth, y, x in _observations(folder, frames, p):
        raw = depth[y, x] * .001
        seen[ids] |= np.abs(raw - z) < .02
        height = origins[i, 1] + (p[ids, 1] - origins[i, 1]) * raw / z
        free = ids[(raw - z > .055) & (np.abs(height - floor) < .005)]
        prior = first[free]
        independent[free] |= (prior >= 0) & (np.linalg.norm(origins[prior] - origins[i], axis=1) >= .12)
        first[free[prior < 0]] = i
    ids = candidates[independent & ~seen]
    if len(ids) < 6 or len(ids) > 512:
        return None
    # A vertical cluster distinguishes a protruding edge from isolated noise.
    near = cKDTree(base[ids]).query_ball_point(base[ids], .14)
    groups = [q for q in near if len(q) >= 6 and np.ptp(base[ids[q], 1]) >= .12]
    if not groups:
        return None
    rim = ids[max(groups, key=len)]
    return floor, base[rim].mean(axis=0), rim


def _local_samples(folder, frames, points):
    # A bounded source window for accurate point-to-edge distances and
    # reusing the standard corroborated foreground patch pass.
    samples, windows = [], {}
    remaining = 4096
    for i, _, _, depth, y, x in _observations(folder, frames, points):
        w, h, fx, fy, cx, cy, transform = frames[i]
        pose = np.asarray(transform)
        cells = np.zeros(((h+7)//8, (w+7)//8), bool)
        cells[y//8, x//8] = True
        y, x = np.nonzero(maximum_filter(cells, size=7))
        if len(x) > remaining:
            return None, None
        remaining -= len(x)
        if pose[1, 2] >= .5:
            ok = (x * 8 < w - 1) & (y * 8 < h - 1)
            windows[i] = y[ok] * 8, x[ok] * 8
        dy, dx = np.mgrid[:8, :8]
        y = (y[:, None] * 8 + dy.ravel()).ravel()
        x = (x[:, None] * 8 + dx.ravel()).ravel()
        valid = (x < w) & (y < h)
        y, x = y[valid], x[valid]
        z = depth[y, x] * .001
        xyz = np.column_stack([(x+.5-cx)*z/fx, (cy-y-.5)*z/fy, -z])
        samples.append(xyz[z > .1] @ pose[:3, :3].T + pose[:3, 3])
    return (np.vstack(samples) if samples else None), windows


def _preserve_sensor_edges(frames, patch, windows):
    """Keep the optical centre of outer pixels inside their own float32 faces."""
    # At the physical frame boundary there is no adjacent quad on one side.
    # Absorb float32 rounding only in the measured pixel, not into gaps.
    for i in windows:
        w, h, fx, fy, cx, cy, transform = frames[i]
        pose = np.asarray(transform)
        local = (patch - pose[:3, 3]) @ pose[:3, :3]
        z = -local[:, 2]
        ids = np.flatnonzero(z > .1)
        x = cx + fx * local[ids, 0] / z[ids]
        y = cy - fy * local[ids, 1] / z[ids]
        dx = (np.abs(x - (w - .5)) < 1.e-6).astype(int) - (np.abs(x - .5) < 1.e-6)
        dy = (np.abs(y - .5) < 1.e-6).astype(int) - (np.abs(y - (h - .5)) < 1.e-6)
        edge = (dx != 0) | (dy != 0)
        if edge.any():
            dp = dx[edge, None] * pose[:3, 0] + dy[edge, None] * pose[:3, 1]
            selected = ids[edge]
            margin = np.spacing(np.maximum(1., np.abs(patch[selected]).max(axis=1)).astype('f4')) * 4
            patch[selected] += dp * np.minimum(margin, .00001)[:, None]


def _floor_cells(folder, frames, support, points, faces, focus, floor):
    # Triangulate observed ground samples only. No extension outside the
    # samples or over large gaps. Keep actual point heights and colours.
    ids = support.query_ball_point([focus[0], floor, focus[2]], .4)
    samples = support.data[ids]
    samples = samples[np.abs(samples[:, 1] - floor) < .002]
    samples = samples[np.unique(np.round(samples[:, [0, 2]] / .005), axis=0, return_index=True)[1]]
    if not 12 <= len(samples) <= 1024:
        return None
    try:
        triangles = Delaunay(samples[:, [0, 2]]).simplices[:, ::-1]
    except QhullError:
        return None
    p = samples[triangles]
    a, b, c = np.linalg.norm(p - np.roll(p, 1, axis=1), axis=-1).T
    normal = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    # A circumradius below the support bound also bounds distances inside.
    valid = (normal[:, 1] > 1e-6) & (a*b*c <= 2 * .055 * normal[:, 1])
    centres = p.mean(axis=1)
    for _, idx, z, depth, y, x in _observations(folder, frames, centres):
        valid[idx] &= depth[y, x] * .001 - z <= .055
    # Skip existing ground instead of layering another face on top.
    # A covered centre can conceal an incomplete edge. Require a real
    # gap at the centre or one of the three edge midpoints.
    probes = np.concatenate([centres[:, None], (p + np.roll(p, 1, axis=1)) / 2], axis=1)
    directions = np.broadcast_to([0, -1, 0], probes.shape)
    rays = np.concatenate([probes + [0, .05, 0], directions], axis=-1)
    hit = detail.scene(points, faces).cast_rays(detail.o3d.core.Tensor(rays.astype("f4")), nthreads=2)
    valid &= (np.abs(hit['t_hit'].numpy() - .05) > .005).any(axis=1)
    if not np.any(valid):
        return None
    return np.vstack([points, samples]), np.vstack([faces, triangles[valid] + len(points)])


def _visibility(folder, frames, points):
    """Keep sample agreement and free-space conflicts as independent signals."""
    seen = np.zeros(len(points), dtype=bool)
    free = np.zeros(len(points), dtype=bool)
    for _, ids, z, depth, y, x in _observations(folder, frames, points):
        residual = depth[y, x] * .001 - z
        seen[ids] |= np.abs(residual) <= .020
        free[ids] |= residual > .020
    return seen, free


def _rim_component(folder, frames, vertices, base, disputed, rim):
    """Follow only disputed mesh edges, never occluded neighbours across a gap."""
    # A grazing ray can agree in depth even when its Euclidean offset is
    # outside the sample radius. Keep such vertices as barriers to traversal.
    seen, free = _visibility(folder, frames, vertices[disputed])
    eligible = disputed[~seen]
    boundary = detail.boundary_vertices(base, len(vertices))
    # Limit connectivity to this already bounded candidate set (<=64).
    adjacent = np.isin(base, eligible)
    faces = base[adjacent.sum(axis=1) >= 2]
    seeds = np.intersect1d(eligible, rim)
    best = eligible[:0]
    while seeds.size:
        connected = seeds[:1]
        while True:
            neighbours = faces[np.isin(faces, connected).any(axis=1)]
            reached = np.union1d(connected, np.intersect1d(neighbours, eligible))
            if len(reached) == len(connected):
                break
            connected = reached
        seeds = np.setdiff1d(seeds, connected)
        contradicted = np.intersect1d(connected, disputed[free])
        # A depth discontinuity can hide individual edge vertices, but a
        # majority of the component must lie in directly observed free space.
        if (
            len(connected) > len(best)
            and len(contradicted) * 2 > len(connected)
            and np.intersect1d(connected, boundary).size
        ):
            best = connected
    return best


def repair_floor(folder, frames, support, v, faces, base_count, max_faces):
    """Propose one bounded repair, to be rechecked on all measured input rays."""
    if not base_count or base_count > len(faces) or (len(faces) - base_count) % 2:
        return v, faces, None
    base = faces[:base_count]
    vertices = v[:base.max()+1]
    found = _floor_rim(folder, frames, support.data, vertices)
    if found is None:
        return v, faces, None
    floor, focus, rim = found
    ids = np.flatnonzero((np.linalg.norm(vertices-focus, axis=1) < .20) & (vertices[:, 1] > floor+.04))
    if not len(ids) or len(ids) > 1024:
        return v, faces, None
    nearby, _ = _local_samples(folder, frames, vertices[ids])
    if nearby is None or len(nearby) < 12:
        return v, faces, None
    local = cKDTree(nearby)
    disputed = ids[local.query(vertices[ids])[0] > .020]
    if not 1 <= len(disputed) <= 64 or not np.intersect1d(rim, disputed).size:
        return v, faces, None
    disputed = _rim_component(folder, frames, vertices, base, disputed, rim)
    if not len(disputed):
        return v, faces, None
    _, windows = _local_samples(folder, frames, vertices[disputed])
    if not windows:
        return v, faces, None
    # Keep every supported vertex and restrict changes to the TSDF.
    keep = np.ones(len(faces), dtype=bool)
    keep[:base_count] = ~np.isin(base, disputed).any(axis=1)
    points, triangles = detail.foreground_patches(
        folder, frames, support, v, faces[keep], min(max_faces, len(faces)+1024), windows=windows,
    )
    if len(triangles) <= keep.sum():
        return v, faces, None
    _preserve_sensor_edges(frames, points[len(v):], windows)
    patch = _floor_cells(folder, frames, support, points, triangles, focus, floor)
    if patch is None:
        return v, faces, None
    points, triangles = patch
    # Preserve faces with directly measured centres on the object side.
    # Pull their weakly constrained corners toward the closest samples.
    cut = np.flatnonzero(~keep[:base_count])
    centres = vertices[base[cut]].mean(axis=1)
    seen, free = _visibility(folder, frames, centres)
    retained = base[cut[seen & ~free]]
    count = int(keep[:base_count].sum())
    if len(retained):
        triangles = np.vstack((triangles[:count], retained, triangles[count:]))
        count += len(retained)
        indices = np.unique(retained)
        distance, nearest = local.query(vertices[indices])
        adjust = (distance > .010) & (distance < .040)
        indices = indices[adjust]
        if len(indices):
            delta = .25 * (nearby[nearest[adjust]] - vertices[indices])
            points = detail.guarded_shift(points, triangles, support, indices, delta, points, 4)
    return points, triangles, count
