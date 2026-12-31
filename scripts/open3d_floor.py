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


def _border_runs(folder, frames, ground, floor):
    """Return only continuous runs of measured floor at the top and bottom sensor edges."""
    samples, cameras, edges, interior, columns = [], [], [], [], []
    count = 0
    for i, _, _, depth, _, _ in _observations(folder, frames, ground.data):
        w, h, fx, fy, cx, cy, transform = frames[i]
        if h < 4 or w < 3:
            continue
        pose = np.asarray(transform)
        x, y = np.meshgrid(np.arange(w), [0, 1, h-1, h-2])
        z = depth[y, x] * .001
        local = np.stack(((x+.5-cx)*z/fx, (cy-y-.5)*z/fy, -z), axis=-1)
        world = local @ pose[:3, :3].T + pose[:3, 3]
        # Each sample needs both neighbours and the row behind them.
        ok = ((z > .1) & (z < 6) & (np.abs(world[:, :, 1]-floor) < .002))
        paired = ok[::2] & ok[1::2]
        side, col = np.nonzero(paired[:, :-2] & paired[:, 1:-1] & paired[:, 2:])
        points = world[2*side, col+1]
        keep = ground.query(points, distance_upper_bound=.055)[0] < .055
        if keep.any():
            count += int(keep.sum())
            if count > 2048:
                return None
            samples.append(points[keep])
            interior.append(world[2*side[keep]+1, col[keep]+1])
            columns.append(col[keep])
            cameras.append(np.full(keep.sum(), i))
            edges.append(side[keep])
    if len(samples) < 2:
        return None
    return np.vstack(samples), np.concatenate(cameras), np.concatenate(edges), np.vstack(interior), np.concatenate(columns)


def _supported_cells(ground, cells):
    """Certify the entire interior against the union of 55 mm measured floor balls."""
    # A single ball containing all three corners also contains their convex hull.
    # Split only inconclusive cells and discard any still uncertain at the limit.
    ok = np.ones(len(cells), bool)
    ids = np.arange(len(cells))
    for _ in range(9):
        distance, index = ground.query(cells.mean(axis=1))
        ok[ids[distance > .055]] = False
        uncertain = ok[ids] & (np.linalg.norm(cells-ground.data[index, None], axis=2).max(axis=1) > .055)
        cells, ids = cells[uncertain], ids[uncertain]
        if not len(ids) or len(ids) > 4096:
            break
        lengths = np.linalg.norm(cells-np.roll(cells, -1, axis=1), axis=2)
        order = (np.argmax(lengths, axis=1)[:, None] + [0, 1, 2]) % 3
        a, b, c = cells[np.arange(len(cells))[:, None], order].transpose(1, 0, 2)
        mid = .5 * (a+b)
        cells = np.vstack([np.stack((a, mid, c), axis=1), np.stack((mid, b, c), axis=1)])
        ids = np.tile(ids, 2)
    ok[ids] = False
    return ok


def _floor_seams(folder, frames, ground, floor, guide=None):
    """Stitch small gaps between opposing, independently measured image borders."""
    found = _border_runs(folder, frames, ground, floor)
    if found is None:
        return None
    samples, cameras, edges, interior, columns = found
    try:
        tris = Delaunay(samples[:, [0, 2]]).simplices[:, ::-1]
    except QhullError:
        return None
    p = samples[tris]
    normal = np.cross(p[:, 1]-p[:, 0], p[:, 2]-p[:, 0])
    valid = (np.ptp(edges[tris], axis=1) != 0) & (normal[:, 1] > 1e-6)
    view = cameras[tris]
    # Exactly two source cameras, with viewpoints at least 12 cm apart.
    lo, hi = view.min(axis=1), view.max(axis=1)
    origin = np.array([np.asarray(frame[-1])[:3, 3] for frame in frames])
    valid &= ((view == lo[:, None]) | (view == hi[:, None])).all(axis=1)
    valid &= np.linalg.norm(origin[lo]-origin[hi], axis=1) >= .12
    # Both borders must face a genuine inter-frame gap, not an overlapping view.
    centre = p.mean(axis=1)
    for i in np.unique(view[valid]):
        rows, cols = np.nonzero(view == i)
        w, h, fx, fy, cx, cy, transform = frames[i]
        local = (centre[rows] - origin[i]) @ np.asarray(transform)[:3, :3]
        top = edges[tris[rows, cols]] == 0
        outside = np.where(top, fy*local[:, 1] > -cy*local[:, 2],
                           fy*local[:, 1] < (h-cy)*local[:, 2])
        valid[rows[~outside | (local[:, 2] >= -.1)]] = False
    tris = tris[valid]
    if not 0 < len(tris) <= 512:
        return None
    tris = tris[_supported_cells(ground, samples[tris])]
    if not len(tris):
        return None
    if guide is not None:
        views = cameras[tris]
        pairs = np.stack((views.min(axis=1), views.max(axis=1)), axis=1)
        distinct, counts = np.unique(pairs, axis=0, return_counts=True)
        pair = distinct[counts.argmax()]
        target = samples[tris[(pairs == pair).all(axis=1)]].mean(axis=(0, 1))
        guide.update(target=target.tolist(), poses=pair.tolist())
    # Include the adjacent sensor cell on the captured side of each seam.
    # These cells were checked for continuous floor depth in _border_runs.
    a, b = tris.ravel(), np.roll(tris, -1, axis=1).ravel()
    edge = (cameras[a] == cameras[b]) & (edges[a] == edges[b]) & (np.abs(columns[a]-columns[b]) == 1)
    a, b = a[edge], b[edge]
    inner = len(samples)
    adjacent = np.column_stack((b, a, a+inner, b, a+inner, b+inner)).reshape(-1, 3)
    if len(adjacent):
        samples = np.vstack([samples, interior])
        p = samples[adjacent]
        normal = np.cross(p[:, 1]-p[:, 0], p[:, 2]-p[:, 0])
        keep = (normal[:, 1] > 1e-6) & _supported_cells(ground, p)
        tris = np.vstack([tris, adjacent[keep]])
    return samples, tris


def _floor_cells(folder, frames, support, points, faces, focus, floor, guide=None):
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
    first = np.vstack([points, samples]), np.vstack([faces, triangles[valid] + len(points)])
    seams = _floor_seams(folder, frames, cKDTree(samples), floor, guide)
    if seams is None:
        return first
    border, tris = seams
    p = border[tris]
    probes = np.concatenate([p.mean(axis=1)[:, None], (p + np.roll(p, 1, axis=1)) / 2], axis=1)
    _, free = _visibility(folder, frames, probes.reshape(-1, 3))
    rays = np.concatenate([probes + [0, .05, 0], np.broadcast_to([0, -1, 0], probes.shape)], axis=-1)
    hit = detail.scene(*first).cast_rays(detail.o3d.core.Tensor(rays.astype("f4")), nthreads=2)
    needed = (np.abs(hit['t_hit'].numpy() - .05) > .005).any(axis=1)
    keep = needed & ~free.reshape(-1, 4).any(axis=1)
    if not keep.any():
        return first
    used, remap = np.unique(tris[keep], return_inverse=True)
    return np.vstack([first[0], border[used]]), np.vstack([first[1], remap.reshape(-1, 3) + len(first[0])])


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


def repair_floor(folder, frames, support, v, faces, base_count, max_faces, guide=None):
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
    patch = _floor_cells(folder, frames, support, points, triangles, focus, floor, guide)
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
