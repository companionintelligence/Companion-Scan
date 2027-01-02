"""Conservative rays-first treatment of conflicted return surfaces."""

import numpy as np
import open3d as o3d
import open3d_detail as detail
from open3d_return_edges import return_edges
from scipy.ndimage import maximum_filter
from scipy.spatial import cKDTree


def clip_return_patches(triangles, rays, observed, *, limit=65536, margin=0.055, subdivide=True, probes=None):
    """Trim occluders from proposed triangles without changing existing geometry.

    rays is a packed array of input depth rays initially intersecting patches
    before the original mesh: origin, direction, measured Z, old hit. Only
    split centimetre-scale facets close to a measured foreground residual.
    """
    if not len(triangles) or not len(observed) or not len(rays):
        return triangles[:0]
    if len(triangles) > limit:
        return triangles[:0]
    # An optional expanded probe follows its source triangle through
    # every deletion. It can veto a return but must never enter the mesh.
    if probes is not None and (subdivide or probes.shape != triangles.shape):
        raise ValueError("An edge probe requires one unsplit triangle per face")
    remaining = np.zeros(len(triangles), dtype=int)
    if subdivide:
        lengths = np.linalg.norm(triangles - np.roll(triangles, 1, axis=1), axis=2)
        distance = cKDTree(observed).query(triangles.mean(axis=1))[0]
        can_split = (lengths.max(axis=1) > 0.01) & (distance < 0.0025)
        remaining = np.where(can_split, 2, 0)
    pending = packed = None
    # Recast because removing a foreground triangle may expose a second
    # contradiction. Fail closed on deep or degenerate stacks.
    for _ in range(40):
        if not len(triangles):
            return triangles
        geometry = triangles if probes is None else probes
        mesh = detail.scene(geometry.reshape(-1, 3), np.arange(geometry.size // 3).reshape(-1, 3))
        active = rays if pending is None else rays[pending]
        z, ids = cast(mesh, active[:, :6])
        bad = (z < active[:, 7]) & (np.abs(z - active[:, 6]) > margin)
        if not bad.any() and packed is not None and len(active) < len(rays):
            # Verify convergence on the complete scene. A ray exactly on a
            # rounded edge may resolve differently in the child-only tree.
            pending = None
            z, ids = cast(mesh, rays[:, :6])
            bad = (z < rays[:, 7]) & (np.abs(z - rays[:, 6]) > margin)
        if not bad.any():
            return triangles
        remove = np.unique(ids[bad])
        keep = np.ones(len(triangles), bool)
        keep[remove] = False
        split = remove[remaining[remove] > 0][: (limit - keep.sum()) // 4]
        # Save the nearest face in its current numbering for every ray,
        # even if it was idle on the last iteration. Recast any ray that
        # hit a retired face and remap unaffected ids for the next round.
        hits = np.where(ids < len(keep), ids.astype(int), -1)
        if pending is None:
            nearest = hits
        else:
            nearest[pending] = hits
        dropped = np.r_[~keep, False]
        recast = dropped[nearest]
        remap = np.r_[np.cumsum(keep) - 1, -1]
        nearest = remap[nearest]
        if not len(split):
            pending = np.flatnonzero(recast)
            if probes is not None:
                probes = probes[keep]
            triangles = triangles[keep]
            remaining = remaining[keep]
            continue
        corners = triangles[split]
        midpoints = (corners + np.roll(corners, -1, axis=1)) * 0.5
        outer = np.stack([corners, midpoints, np.roll(midpoints, 1, axis=1)], axis=2)
        pieces = np.concatenate([outer, midpoints[:, None]], axis=1)
        # A rounded half-edge can affect a neighbouring sightline.
        # Check the children by themselves against all incoming rays,
        # then recast their hits against the full remaining geometry.
        child = detail.scene(pieces.reshape(-1, 3), np.arange(pieces.size // 3).reshape(-1, 3))
        if packed is None:
            packed = o3d.core.Tensor.from_numpy(np.ascontiguousarray(rays[:, :6], dtype="f4"))
        recast |= child.test_occlusions(packed, nthreads=detail.RAY_THREADS).numpy()
        pending = np.flatnonzero(recast)
        triangles = np.vstack([triangles[keep], pieces.reshape(-1, 3, 3)])
        remaining = np.concatenate([remaining[keep], np.repeat(remaining[split] - 1, 4)])
    return triangles[:0]


def quad(z, xyz, mask, maxstep=8, spread=1, border=0.018):
    """Bisect at depth breaks instead of joining foreground to the ceiling."""
    h, w = z.shape
    y, x = np.mgrid[: h - 1 : maxstep, : w - 1 : maxstep]
    x = x.ravel()
    y = y.ravel()
    if spread:
        mask = maximum_filter(mask, spread * 2 + 1)
    # Evaluate only the requested windows. The old full-frame extrema
    # filters had origin = -floor((step + 1) / 2), i.e. they looked
    # forward from the sampled pixel with reflection at the far edges.
    if not mask.any():
        return np.empty((0, 4, 3))
    pad = ((0, maxstep), (0, maxstep))
    active = np.pad(mask, pad, mode='symmetric')
    depth = np.pad(z, pad, mode='symmetric')
    result = []
    step = maxstep
    while step and len(x):
        size = (step + 1, step + 1)
        windows = np.lib.stride_tricks.sliding_window_view
        relevant = windows(active, size)[y, x].any(axis=(1, 2))
        if not relevant.any():
            break
        x, y = x[relevant], y[relevant]
        samples = windows(depth, size)[y, x]
        lo = samples.min(axis=(1, 2))
        hi = samples.max(axis=(1, 2))
        ok = (
            (lo > 0.10)
            & (hi < 2.1)
            & (hi - lo < (border + 0.013 * lo))
            & (x + step < w)
            & (y + step < h)
        )
        raw = xyz[y[ok, None] + [0, 0, step, step], x[ok, None] + [0, step, 0, step]]
        if len(raw):
            result.append(raw)
        if step == 1:
            break
        split = ~ok
        step //= 2
        x = (x[split, None] + np.array([0, 1, 0, 1]) * step).ravel()
        y = (y[split, None] + np.array([0, 0, 1, 1]) * step).ravel()
        keep = (x < w - 1) & (y < h - 1)
        x = x[keep]
        y = y[keep]
    if result:
        return np.vstack(result)
    return np.empty((0, 4, 3))


def footprints(z, xyz, mask, r=0.5):
    """Estimate half-pixel support from the nearer continuous neighbours."""
    h, w = z.shape
    y, x = np.nonzero(mask)
    y, x = y[(x > 0) & (y > 0) & (x < w - 1) & (y < h - 1)], x[(x > 0) & (y > 0) & (x < w - 1) & (y < h - 1)]
    pix = xyz[y[:, None] + [0, 0, 0, -1, 1], x[:, None] + [0, -1, 1, 0, 0]]
    fwd = pix[:, [2, 4]] - pix[:, [0]]
    back = pix[:, [0]] - pix[:, [1, 3]]
    a, b = np.linalg.norm(fwd, axis=2), np.linalg.norm(back, axis=2)
    axes = np.where((a < b)[:, :, None], fwd, back)
    ok = (np.minimum(a, b) < 0.024).all(1)
    quads = pix[ok, :1] + r * np.array([[-1, -1], [1, -1], [-1, 1], [1, 1]]) @ axes[ok]
    return quads


def triangles(q):
    return q[:, [0, 2, 3, 0, 3, 1]].reshape(-1, 3, 3)


def fit(q):
    # np.unique(axis=0) sorts records one at a time. Sort numeric columns
    # directly in the same XYZ order, then scatter the shared vertex ids.
    points = q.reshape(-1, 3).astype("f4", copy=False)
    if not len(points) or np.any((points == 0) & np.signbit(points)):
        # Preserve the original representative when +0 and -0 coincide.
        pts, idx = np.unique(points, axis=0, return_inverse=True)
    else:
        order = np.lexsort(points.T[::-1])
        ordered = points[order]
        first = np.empty(len(points), dtype=bool)
        first[0] = True
        first[1:] = np.any(ordered[1:] != ordered[:-1], axis=1)
        pts = ordered[first]
        idx = np.empty(len(points), dtype='u4')
        idx[order] = np.cumsum(first, dtype='u4') - 1
    return pts, idx.reshape(-1, 3).astype("u4", copy=False)


def extend(v, f, q):
    p, t = fit(q)
    return np.vstack((v, p)), np.vstack((f, t + len(v)))


def _local_bounds(xyz, centres, size, limit):
    """Keep separated edge repairs in distinct boxes, even at low density."""
    # Only use the cells to group triangles. Always enclose their
    # original float32 vertices, even when corners extend outside a cell.
    grid = np.floor((centres - centres.min(0)) / size)
    if not np.all((grid >= 0) & (grid < 2048)):
        return None
    x, y, z = grid.astype(np.int64).T
    key = (x * 2048 + y) * 2048 + z
    order = np.argsort(key, kind='stable')
    starts = np.r_[0, np.flatnonzero(np.diff(key[order])) + 1]
    if len(starts) > limit:
        return None
    low = np.minimum.reduceat(xyz.min(1)[order], starts, axis=0)
    high = np.maximum.reduceat(xyz.max(1)[order], starts, axis=0)
    corners = np.indices((2, 2, 2)).reshape(3, -1).T
    return np.where(corners, high[:, None], low[:, None])


def patch_bounds(faces):
    """Enclose every float32 vertex, including corners of long triangles.

    A single box around scattered edge repairs can cover an entire view.
    Split by centroid, but bound the full triangles in each partition.
    """
    xyz = np.asarray(faces, dtype='f4')
    parts = np.arange(len(xyz))[None, :]
    if len(xyz) >= 128:
        centres = xyz.mean(1)
        # Dense repairs often occupy thin strips. Bound the cost by the
        # number of occupied cells, not the number of triangles per strip.
        # Keep the previous coarse grid for widely scattered repairs.
        boxes = _local_bounds(xyz, centres, .02, 3072)
        if boxes is None and len(xyz) >= 2048:
            boxes = _local_bounds(xyz, centres, .06, 1024)
        if boxes is not None:
            return boxes
        # Partition all boxes in each level together. For odd counts
        # repeat one triangle in its own box so no vertex is dropped.
        while len(parts) < 32 or (parts.shape[1] > 48 and len(parts) < 1024):
            points = centres[parts]
            axis = np.ptp(points, axis=1).argmax(1)
            along = points[np.arange(len(parts)), :, axis]
            size = (parts.shape[1] + 1) // 2
            order = np.argpartition(along, size, axis=1)
            parts = np.take_along_axis(parts, order, axis=1)
            if parts.shape[1] % 2:
                parts = np.hstack((parts, parts[:, -1:]))
            parts = parts.reshape(-1, size)
    corners = np.indices((2, 2, 2)).reshape(3, -1).T
    points = xyz[parts].reshape(len(parts), -1, 3)
    return np.where(corners, points.max(1)[:, None], points.min(1)[:, None])


def _windows(bounds, pose, fx, fy, cx, cy, w, h):
    """Project boxes, keeping a full image for any ambiguous near-plane crossing."""
    origin = pose[:3, 3].astype('f4')
    local = (bounds - origin.astype(float)) @ np.linalg.inv(pose[:3, :3]).T
    d = -local[:, :, 2]
    if max(fx, fy, w, h) > 4096:
        return None
    near = d.min(1) < .1
    if near.any():
        # Clip only if every corner is outside the same side of the
        # padded view. These linear inequalities also hold behind the
        # eye, where dividing by axial depth would reverse their sign.
        z = d[near]
        x = fx * local[near, :, 0]
        y = -fy * local[near, :, 1]
        outside = ((z.max(1) < -.01)
                   | ((x + (cx + 2) * z).max(1) < -1)
                   | ((x + (cx - w - 2) * z).min(1) > 1)
                   | ((y + (cy + 2) * z).max(1) < -1)
                   | ((y + (cy - h - 2) * z).min(1) > 1))
        if not outside.all():
            return None
        local, d = local[~near], d[~near]

    def span(coord, limit):
        # Pad by two pixels to include float32 direction rounding.
        first = np.clip(np.floor(coord.min(1)) - 2, 0, limit).astype(int)
        last = np.clip(np.floor(coord.max(1)) + 3, 0, limit).astype(int)
        return first, last

    top, bottom = span(cy - fy * local[:, :, 1] / d, h)
    left, right = span(cx + fx * local[:, :, 0] / d, w)
    # Union before sampling to avoid duplicate rays, preserving raster order.
    mask = np.zeros((h, w), bool)
    used = (top < bottom) & (left < right)
    for y0, y1, x0, x1 in zip(top[used], bottom[used], left[used], right[used]):
        mask[y0:y1, x0:x1] = True
    return mask


def rays(folder, frames, stride=1, *, bounds=None, all_views=False):
    for i, (w, h, fx, fy, cx, cy, m) in enumerate(frames):
        m = np.array(m)
        if not all_views and m[1, 2] > -0.35:
            continue
        # Reject invalid integer depths before converting and project
        # only the selected samples in row-major order.
        z = np.fromfile(folder / f"{i}.u16", "<u2").reshape(h, w)[::stride, ::stride]
        valid = (z > 100) & (z <= 6000)
        if bounds is not None and stride == 1:
            mask = _windows(bounds, m, fx, fy, cx, cy, w, h)
            if mask is not None:
                valid &= mask
        ids = np.flatnonzero(valid)
        if not len(ids):
            continue
        y, x = np.divmod(ids, z.shape[1])
        depth = z.ravel()[ids] * .001
        local = np.column_stack(((x * stride + 0.5 - cx) / fx, (cy - y * stride - 0.5) / fy, -np.ones(len(x))))
        packed = np.empty((len(ids), 6), dtype="f4")
        packed[:, :3] = m[:3, 3]
        np.matmul(local, m[:3, :3].T, out=packed[:, 3:])
        yield packed, depth


def cast(mesh, rays):
    packed = o3d.core.Tensor.from_numpy(np.ascontiguousarray(rays, dtype="f4"))
    result = mesh.cast_rays(packed, nthreads=detail.RAY_THREADS)
    return result["t_hit"].numpy(), result["primitive_ids"].numpy()


def pinhole_grid(h, w, fx, fy, cx, cy):
    """Local directions at pixel centres before applying the camera pose."""
    camera = np.empty((h, w, 3))
    camera[:, :, 0] = (np.arange(w) + .5 - cx) / fx
    camera[:, :, 1] = ((cy - np.arange(h) - .5) / fy)[:, None]
    camera[:, :, 2] = -1.
    return camera


def candidates(mesh, path, sweep, start):
    """Localize additions to occlusion conflicts with the recent detail layer."""
    seeds, observed, cells, edges = [], [], [], []
    count = 0
    previous = None
    for i, (w, h, fx, fy, cx, cy, transform) in enumerate(sweep):
        pose = np.asarray(transform)
        lens = h, w, fx, fy, cx, cy
        if lens != previous:
            grid = pinhole_grid(*lens)
            previous = lens
        pos = pose[:3, 3]
        dirs = grid @ pose[:3, :3].T
        z = np.fromfile(path / f"{i}.u16", "<u2").reshape(h, w) * .001
        # A depth outside the candidate interval cannot seed either
        # mask. Keep the complete point grid for neighbouring corners.
        selected = np.flatnonzero((z > .1) & (z < 1.9))
        if not len(selected):
            continue
        rays = np.empty((len(selected), 6), dtype='f4')
        rays[:, :3] = pos
        rays[:, 3:] = dirs.reshape(-1, 3)[selected]
        pred = np.zeros(z.shape, dtype='f4')
        idx = np.zeros(z.shape, dtype='u4')
        pred.ravel()[selected], idx.ravel()[selected] = cast(mesh, rays)
        xyz = pos + dirs * z[:, :, None]
        bias = (z > 0.10) & (z < 1.9) & (pred - z > 0.055)
        overlap = bias & np.isfinite(pred)
        if bias.sum() > 131072:
            return None
        seeds.append(xyz[overlap & (idx >= start)])
        observed.append(xyz[overlap])
        cells.append(quad(z, xyz, bias))
        edge = maximum_filter(z, 3) - z > 0.055
        edges.append(footprints(z, xyz, maximum_filter(bias, 3) & edge & (z > 0.10) & (z < 1.9)))
        count += len(cells[-1]) + len(edges[-1]) + len(observed[-1])
        if count > 250000:
            return None
    if not seeds:
        return None
    focus = np.vstack(seeds)
    if not len(focus):
        return None
    pieces = np.vstack(cells + edges)
    near = cKDTree(focus).query(pieces.mean(axis=1))[0] < 0.04
    if not 0 < near.sum() <= 32768:
        return None
    return focus, np.vstack(observed), triangles(pieces[near])


def affected_rays(mesh, proposed, groups):
    """Keep measured rays on which a proposed patch would be first in view."""
    patch = detail.scene(*fit(proposed))
    bounds = patch_bounds(proposed)
    gathered = []
    size = 0
    for folder, frames in groups:
        for r, z in rays(folder, frames, bounds=bounds):
            hit, _ = cast(patch, r)
            ids = np.where(np.isfinite(hit))[0]
            if not len(ids):
                continue
            old, _ = cast(mesh, r[ids])
            m = hit[ids] < old
            size += int(m.sum())
            if size > 1000000:
                return None
            if m.any():
                gathered.append(np.column_stack((r[ids[m]], z[ids[m]], old[m])))
    return np.vstack(gathered) if gathered else None


def _shared_probes(points):
    """Evaluate each repeated 3-D probe once without quantizing coordinates."""
    if len(points) < 1024:
        return points, slice(None)
    # Use entire rows as binary keys so even signed zero is preserved. Do
    # not use fit(): subpixel probes can be double precision.
    keys = np.ascontiguousarray(points).view(np.dtype((np.void, points.itemsize * 3))).ravel()
    _, first, inverse = np.unique(keys, return_index=True, return_inverse=True)
    return points[first], inverse.reshape(-1)


def _measurement_clearance(points, roots):
    """Subpixel separation from contradictory free space, plus local witness count."""
    points, inverse = _shared_probes(points)
    clearance = np.full(len(points), np.inf)
    witnesses = np.zeros(len(points), int)
    for folder, frames in roots:
        for i, (w, h, fx, fy, cx, cy, pose) in enumerate(frames):
            m = np.asarray(pose)
            local = (points - m[:3, 3]) @ m[:3, :3]
            depth = -local[:, 2]
            u = cx + fx * local[:, 0] / np.maximum(depth, 0.1) - 0.5
            v = cy - fy * local[:, 1] / np.maximum(depth, 0.1) - 0.5
            inside = (depth > 0.1) & (u >= 0) & (v >= 0) & (u < w - 1) & (v < h - 1)
            if not inside.any():
                continue
            measured = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h * w)
            # The four samples around each centre share the same integer
            # pixel address. Gather directly, avoiding N-by-4 coordinate
            # arrays and processing only depths used by this projection.
            ids = np.flatnonzero(inside)
            x, y = u[ids], v[ids]
            col, row = x.astype(int), y.astype(int)
            index = row * w + col
            z = depth[ids]
            nearest = clearance[ids]
            agree = np.ones(len(ids), bool)
            for offset, dx, dy in ((0, 0, 0), (1, 1, 0), (w, 0, 1), (w + 1, 1, 1)):
                delta = measured[index + offset] * .001 - z
                agree &= np.abs(delta) < .015
                distance = np.maximum(np.abs(x - (col + dx)), np.abs(y - (row + dy)))
                nearest = np.minimum(nearest, np.where(delta > .055, distance, np.inf))
            clearance[ids] = nearest
            witnesses[ids] += agree
    return clearance[inverse], witnesses[inverse]


def supported_return_patches(patches, roots, conflicts):
    """Require stronger evidence as a patch moves away from a measured residual.

    Reserve the central 0.35 px for a clear sightline, leaving a 0.15 px
    uncertainty band at the pixel boundary. A continuous 2x2 depth witness
    can support a nearby surface even if a corner grazes that sightline.
    """
    centres = patches.mean(axis=1)
    probes = np.vstack((centres, patches.reshape(-1, 3)))
    distance, witnesses = _measurement_clearance(probes, roots)
    clear = distance[: len(patches)] > 0.35
    corners = distance[len(patches) :].reshape(-1, 3).min(axis=1)
    seen = witnesses[: len(patches)] > 0
    near = cKDTree(conflicts).query(centres)[0] < 0.015
    sides = patches[:, 1:] - patches[:, :1]
    area = np.linalg.norm(np.cross(sides[:, 0], sides[:, 1]), axis=1) * 0.5
    supported = (clear | (seen & (area > 1e-5))) & (seen | (corners > 0.35))
    keep = supported & (near | (corners > 0.15))
    # A corner directly in a measured sightline is only credible when
    # the centre is clear or the independent sweep has no contradiction.
    graze = (corners <= 0.15) & (distance[: len(patches)] <= 0.75)
    return patches[keep], graze[keep]


def reject_exposed(triangles, source, graze):
    """Reject repeat free-space conflicts unless all probes are frequently obscured.

    Source yields (depth in metres, frame) for each measured sweep image.
    """
    if not len(triangles):
        return triangles
    probes = np.concatenate([triangles, triangles.mean(axis=1, keepdims=True)], axis=1).reshape(-1, 3)
    conflicts = np.zeros(len(probes), dtype=np.int32)
    occluded = np.zeros(len(probes), dtype=np.int32)
    count = 0
    for depth, (width, height, fx, fy, cx, cy, pose) in source:
        count += 1
        transform = np.asarray(pose)
        local = (probes - transform[:3, 3]) @ transform[:3, :3]
        z = -local[:, 2]
        front = np.flatnonzero((z > 0.1) & (z < 6))
        u = cx + fx * local[front, 0] / z[front]
        v = cy - fy * local[front, 1] / z[front]
        in_frame = (u >= 0) & (v >= 0) & (u < width) & (v < height)
        visible = front[in_frame]
        measured = depth[v[in_frame].astype(int), u[in_frame].astype(int)]
        valid = np.isfinite(measured) & (measured > 0.1)
        conflicts[visible] += valid & (measured > z[visible] + 0.055)
        occluded[visible] += valid & (measured < z[visible] - 0.055)
    if not count:
        return triangles[:0]
    disputed = conflicts.reshape(-1, 4).max(axis=1) * 8 > count
    obscured = occluded.reshape(-1, 4).min(axis=1) * 4 >= count
    contradicted = conflicts.reshape(-1, 4).max(axis=1) > 0
    return triangles[(~disputed | obscured) & ~(graze & contradicted)]


def measured_return(groups, sweep, fixed, start, max_faces):
    """Append only depth-backed near-field returns. Never replace accepted faces."""
    v, f, _ = fixed
    budget = min(max_faces - len(f), 65536)
    primary, frames = groups[0]
    followup, overhead = groups[1]
    path = primary / "sweep"
    if (
        not 2 <= len(sweep) <= 18
        or budget <= 0
        or sum(row[0] * row[1] for row in sweep) > 4000000
        or sum(row[0] * row[1] for _, rows in groups for row in rows if row[6][1][2] <= -0.35) > 8000000
    ):
        return None
    mesh = detail.scene(v, f)
    proposal = candidates(mesh, path, sweep, start)
    if proposal is None:
        return None
    seeds, observed, patches = proposal
    # Test the pixels and the corroborated edge patches against the same
    # original mesh. A provisional cell can otherwise hide a true edge and
    # then itself be removed by the free-space check.
    if len(patches) > budget:
        return None
    av, af = return_edges(
        v,
        f,
        path,
        sweep,
        primary,
        frames,
        followup,
        overhead,
        seeds,
        observed,
        limit=budget - len(patches),
    )
    pieces = np.vstack((patches, av[af[len(f) :]])).astype("f4")
    checks = affected_rays(mesh, pieces, [(path, sweep), *groups])
    if checks is None:
        return None
    pieces = clip_return_patches(pieces, checks, observed, limit=budget)
    if not len(pieces):
        return None
    pieces, graze = supported_return_patches(pieces, [(path, sweep), *groups], seeds)
    source = (
        (np.fromfile(path / f"{i}.u16", "<u2").reshape(frame[1], frame[0]) * 0.001, frame)
        for i, frame in enumerate(sweep)
    )
    pieces = reject_exposed(pieces, source, graze)
    normal = np.cross(pieces[:, 1] - pieces[:, 0], pieces[:, 2] - pieces[:, 0])
    pieces = pieces[np.linalg.norm(normal, axis=1) > 1e-10]
    if not len(pieces):
        return None
    # Removing a supported front facet can expose a hidden contradiction.
    # Recheck the final subset, this time with subdivision disabled.
    pieces = clip_return_patches(pieces, checks, observed, limit=budget, subdivide=False)
    if not len(pieces):
        return None
    points, faces = extend(v, f, pieces)
    if len(points) > 750000:
        return None
    return points, faces
