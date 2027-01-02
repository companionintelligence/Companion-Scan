"""Bounded first-pass corrections for registered depth. No reference scene or scoring view."""

import os

import numpy as np
import open3d as o3d
from scipy.ndimage import maximum_filter, minimum_filter
from scipy.spatial import cKDTree


# The server chooses a per-worker cap. Standalone scripts keep their
# previous two-thread default and never forward arbitrary numeric input.
RAY_THREADS = {'1': 1, '4': 4}.get(os.environ.get('SCAN_OPEN3D_RAY_THREADS'), 2)


# Bound near-field detail recovery to the tested range.
PATCH_MAX_MM = 2250


class CaptureViews(tuple):
    """Reusable camera evidence for one immutable depth folder and fusion attempt."""

    def __new__(cls, folder, frames):
        views = super().__new__(cls, frames)
        views.folder = folder
        views.measurements = None
        views.edges = None
        return views


def nearest_support(support, vertices):
    """Share the ray thread budget on large, independent colour lookups."""
    if len(vertices) < 32768 or RAY_THREADS == 1:
        return support.query(vertices)
    return support.query(vertices, workers=RAY_THREADS)


def steep_views(frames):
    # Inspect the closest-to-vertical sweeps first and bound the extra work.
    return sorted(
        (i for i, frame in enumerate(frames) if abs(frame[-1][1][2]) >= 0.85),
        key=lambda i: -abs(frames[i][-1][1][2]),
    )[:12]


def scene(points, faces):
    result = o3d.t.geometry.RaycastingScene(nthreads=2)
    result.add_triangles(
        o3d.core.Tensor(points.astype("f4", copy=False)), o3d.core.Tensor(faces.astype("u4", copy=False))
    )
    return result


def measured_rays(folder, frames):
    """Check only training frames at the volume stride, up to 512k rays."""
    limit = 524288 // len(frames)
    for i, (w, h, fx, fy, cx, cy, transform) in enumerate(frames):
        step = 4
        while ((w + step - 1) // step) * ((h + step - 1) // step) > limit:
            step *= 2
        pose = np.asarray(transform, dtype=float)
        depth = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h, w)[::step, ::step]
        y, x = np.nonzero(depth)
        if not len(x):
            continue
        # Preserve axial depth. Pixel centres are at +.5 and camera Z is -1.
        camera = np.column_stack(
            [(step * x + 0.5 - cx) / fx, -(step * y + 0.5 - cy) / fy, -np.ones(len(x))]
        )
        rays = np.empty((len(x), 6), np.float32)
        rays[:, :3] = pose[:3, 3]
        rays[:, 3:] = camera @ pose[:3, :3].T
        yield o3d.core.Tensor.from_numpy(rays), depth[y, x] * 0.001


def _measured_batch(folder, frames):
    # The volume stride bounds each group at 524288 rays (16 MiB including
    # depths). Share only the immutable inputs, never the mesh or hit result.
    cache = isinstance(frames, CaptureViews) and frames.folder == folder
    if cache and frames.measurements is not None:
        return frames.measurements
    rows = list(measured_rays(folder, frames))
    rays = np.vstack([r.numpy() for r, _ in rows]) if rows else None
    batch = rays, tuple(z for _, z in rows)
    if cache:
        frames.measurements = batch
    return batch


def first_hits(folder, frames, points, faces, *, visible=None, coverage=None, masks=None, mesh=None):
    if mesh is None:
        mesh = scene(points, faces)
    hits = close = wrong = 0
    # The stride caps the whole group at 524288 rays. Query a single
    # tensor and split the returned depths at the original frame boundaries.
    rays, rows = _measured_batch(folder, frames)
    if not rows:
        return 0, 0, 0
    cast = mesh.cast_rays(o3d.core.Tensor.from_numpy(rays), nthreads=RAY_THREADS)
    offset = 0
    depths = cast["t_hit"].numpy()
    if visible is not None:
        visible[cast["primitive_ids"].numpy()[np.isfinite(depths)]] = True
    for z in rows:
        t = depths[offset:offset + len(z)]
        offset += len(z)
        measured = np.isfinite(t)
        if masks is not None:
            masks.append(measured)
        error = np.abs(t[measured] - z[measured])
        if coverage is not None:
            coverage.append(len(error))
        hits += len(error)
        close += np.count_nonzero(error <= 0.05)
        wrong += np.count_nonzero(error > 0.10)
    return hits, close, wrong


def improves(before, after):
    hits, close, wrong = before
    new_hits, new_close, new_wrong = after
    return new_hits >= hits and new_close > close and new_wrong <= wrong


def refine_surface(v, faces, support, voxel_m, ids=None):
    """Pull TSDF vertices toward their observed color samples by at most half a cell.

    Keep the same triangles, colors and support radius. Reverse a correction
    if any incident triangle folds or shrinks below 1/4 of its projected area.
    Restoring one triangle can affect a neighbour, so check again or return
    the original surface when the fixed iteration budget is exhausted.
    """
    if ids is None:
        _, ids = nearest_support(support, v)
    delta = support.data[ids] - v
    distance = np.linalg.norm(delta, axis=1)
    weight = np.minimum(1.0, (voxel_m / 2) / np.maximum(distance, 1.0e-9))
    candidate = (v + delta * weight[:, None]).astype(np.float32)
    source = v.astype(np.float32, copy=False)

    def normals(points, tri):
        origin = points[tri[:, 0]]
        return np.cross(points[tri[:, 1]] - origin, points[tri[:, 2]] - origin)

    original = normals(source, faces)
    minimum = np.einsum("ij,ij->i", original, original) * 0.25
    affected = np.arange(len(faces))
    changed = np.empty(len(v), dtype=bool)
    for _ in range(16):
        current = normals(candidate, faces[affected])
        projected = np.einsum("ij,ij->i", original[affected], current)
        bad = affected[projected < minimum[affected]]
        if not len(bad):
            return candidate
        changed[:] = False
        changed[faces[bad].ravel()] = True
        candidate[changed] = source[changed]
        affected = np.flatnonzero(changed[faces[:, 0]] | changed[faces[:, 1]] | changed[faces[:, 2]])
    return v


def trim_foreground(folder, frames, support, v, faces, original=None):
    """Retract TSDF vertices hanging in measured free space toward observed edges."""
    bestdist = np.full(len(v), np.inf)
    bestxyz = v.copy()
    agree = np.zeros(len(v), dtype=bool)
    for i in steep_views(frames):
        w, h, fx, fy, cx, cy, transform = frames[i]
        pose = np.asarray(transform)
        local = (v - pose[:3, 3]) @ pose[:3, :3]
        z = -local[:, 2]
        idx = np.flatnonzero((z > 0.10) & (z < 2.4))
        x = np.floor(cx + local[idx, 0] * fx / z[idx]).astype(int)
        y = np.floor(cy - local[idx, 1] * fy / z[idx]).astype(int)
        good = (x >= 0) & (y >= 0) & (x < w) & (y < h)
        idx = idx[good]
        depth = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h, w)
        delta = depth[y[good], x[good]] * 0.001 - z[idx]
        agree[idx] |= abs(delta) < 0.02
        idx = idx[(delta > 0.045) & ~agree[idx]]
        if not len(idx):
            continue
        # Limit density of the local tree even for high-resolution frames.
        stride = max(1, int(np.ceil(np.sqrt(w * h / 200000))))
        sample = depth[::stride, ::stride]
        y, x = np.where((sample > 100) & (sample < 2450))
        z = sample[y, x] * 0.001
        xyz = np.column_stack([(x * stride + 0.5 - cx) * z / fx, -(y * stride + 0.5 - cy) * z / fy, -z])
        dist, nn = cKDTree(xyz).query(local[idx], distance_upper_bound=0.045)
        better = dist < bestdist[idx]
        target = idx[better]
        bestxyz[target] = xyz[nn[better]] @ pose[:3, :3].T + pose[:3, 3]
        bestdist[target] = dist[better]
    idx = np.flatnonzero(~agree & np.isfinite(bestdist))
    if not len(idx):
        return v
    return guarded_shift(v, faces, support, idx, bestxyz[idx] - v[idx], original, 6)


def guarded_shift(v, faces, support, idx, shift, original, attempts):
    """Shorten unsafe displacements until both reference windings are safe."""
    result = v.copy()
    affected = faces[np.isin(faces, idx).any(axis=1)]

    def normals(points):
        a, b, c = points[affected].astype(np.float32, copy=False).transpose(1, 0, 2)
        return np.cross(b - a, c - a)

    bases = [normals(v)]
    if original is not None and original is not v:
        bases.append(normals(original))
    # Avoid folding or collapsing thin triangles.
    for _ in range(attempts):
        result[idx] = (v[idx] + shift).astype(np.float32)
        updated = normals(result)
        # Compare both to the incoming surface and to the original TSDF.
        # Otherwise two independently valid rotations could flip a face.
        degenerate = np.zeros(len(affected), dtype=bool)
        for before in bases:
            degenerate |= np.sum(before * updated, axis=1) < 0.05 * np.sum(before * before, axis=1)
        reject = np.isin(idx, affected[degenerate]) | (support.query(result[idx])[0] > 0.055)
        if not np.any(reject):
            return result
        shift[reject] *= 0.5
    return v


def clipped_overhead(folder, frames):
    """A close obstruction dominates a measured upward view."""
    for i, (w, h, *_, pose) in enumerate(frames):
        if pose[1][2] > -np.sqrt(.5):
            continue
        depth = np.fromfile(folder / f"{i}.u16", dtype="<u2")
        valid = depth > 100
        # Require at least an eighth of the frame to have valid depth.
        count = np.count_nonzero(valid)
        if count * 8 >= w * h and np.count_nonzero(valid & (depth < 250)) * 2 > count:
            return True
    return False


def boundary_vertices(faces, size):
    paired = np.roll(faces, 1, axis=1)
    edges = np.minimum(faces, paired).astype(np.int64) * size + np.maximum(faces, paired)
    edge, count = np.unique(edges, return_counts=True)
    open_edges = edge[count != 2]
    return np.union1d(open_edges % size, open_edges // size)


def refine_silhouettes(frames, support, v, faces, original, *, interior=False):
    """Correct grazing rays near steep sweeps.

    Fit a tangent plane only to a compact, non-collinear neighbourhood of
    depth samples. Pull the existing surface along that normal. Keep its
    topology and protect the winding of both this and the original mesh.
    """
    steep = steep_views(frames)
    if not steep or support.n < 8:
        return v
    origins = np.array([np.asarray(frames[i][-1])[:3, 3] for i in steep])
    distance = cKDTree(origins).query(v, distance_upper_bound=1.5)[0]
    ids = np.flatnonzero(np.isfinite(distance))
    if len(ids) > 32768:
        ids = ids[np.argsort(distance[ids], kind='stable')[:32768]]
    if not len(ids):
        return v
    d, nn = support.query(v[ids], k=8, distance_upper_bound=0.10)
    valid = np.isfinite(d[:, -1])
    if not valid.any():
        return v
    ids = ids[valid]
    pts = support.data[nn[valid]]
    centre = pts.mean(axis=1)
    residual = pts - centre[:, None]
    eig, basis = np.linalg.eigh((residual.transpose(0, 2, 1) @ residual) / 8)
    normal = basis[:, :, 0]
    delta = np.sum(normal * (centre - v[ids]), axis=1)
    # Nearly horizontal normals at furniture sides. Flat floors and
    # ceilings are already constrained by the predominantly vertical rays.
    mask = ((eig[:, 0] < 0.003 ** 2) & (eig[:, 1] > 0.008 ** 2)
            & (np.abs(normal[:, 1]) < 0.7)
            & (np.abs(delta) >= 0.002) & (np.abs(delta) < 0.03))
    if interior and mask.any():
        # Keep every open edge fixed on a partially occluded surface.
        # Only adjust interior sides of nearly vertical features.
        boundary = boundary_vertices(faces, len(v))
        mask &= (np.abs(normal[:, 1]) < .30) & ~np.isin(ids, boundary)
    ids = ids[mask]
    if not len(ids):
        return v
    shift = normal[mask] * delta[mask, None]
    return guarded_shift(v, faces, support, ids, shift, original, 22 if interior else 10)


def vertex_indices(count, triangles):
    """Compact mesh indices in vertex order without sorting every face corner."""
    # Internal mesh indices already occupy [0, count). A prefix sum
    # gives exactly the sorted ranks of the retained vertices. Avoid
    # allocating that table for a sparse subset of a large mesh.
    if count > triangles.size:
        used, ids = np.unique(triangles.ravel(), return_inverse=True)
        return used, ids.reshape(triangles.shape)
    retained = np.zeros(count, dtype=bool)
    retained[triangles] = True
    rank = np.cumsum(retained, dtype=np.intp)
    rank -= 1
    return np.flatnonzero(retained), rank[triangles]


def fit_patch_budget(points, triangles, base_count, max_faces):
    """Recover room for complete, independently measured pairs of triangles."""
    from open3d_budget import compact_flats

    base = compact_flats(points, triangles[:base_count], len(triangles) - max_faces)
    keep = (max_faces - len(base)) // 2 * 2
    combined = np.vstack((base, triangles[base_count:base_count + keep]))
    used, inverse = vertex_indices(len(points), combined)
    return points[used], inverse


def edge_samples(folder, frames):
    """Source-separated metric samples for occluded and clipped silhouettes.

    Keep at most 12 x 45,000 points. Samples are only supporting evidence,
    never vertices. New triangles still come from one continuous depth cell.
    """
    cache = isinstance(frames, CaptureViews) and frames.folder == folder
    if cache and frames.edges is not None:
        return frames.edges
    trees = {}
    for i in steep_views(frames):
        w, h, fx, fy, cx, cy, transform = frames[i]
        pose = np.asarray(transform, dtype=float)
        step = max(1, int(np.ceil(np.sqrt(w * h / 45000))))
        while ((w + step - 1) // step) * ((h + step - 1) // step) > 45000:
            step += 1
        depth = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h, w)[::step, ::step]
        y, x = np.where((depth > 100) & (depth < 3000))
        if len(x) < 3:
            continue
        z = depth[y, x] * 0.001
        xyz = np.column_stack(((x * step + 0.5 - cx) * z / fx, (cy - y * step - 0.5) * z / fy, -z))
        trees[i] = cKDTree(xyz @ pose[:3, :3].T + pose[:3, 3])
    if cache:
        frames.edges = trees
    return trees


def edge_support(frames, index, centres, normals, trees, *, nearest=.02, radius=.05):
    """A second view must measure a close sample or three coplanar neighbours."""
    origin = np.asarray(frames[index][-1])[:3, 3]
    confirmed = np.zeros(len(centres), dtype=bool)
    for i, tree in trees.items():
        pose = np.asarray(frames[i][-1])
        if i == index or np.linalg.norm(origin - pose[:3, 3]) < 0.12:
            continue
        targets = np.flatnonzero(~confirmed)
        if not len(targets):
            break
        distance, nn = tree.query(centres[targets], k=3, distance_upper_bound=radius)
        confirmed[targets] |= distance[:, 0] < nearest
        valid = np.isfinite(distance[:, -1])
        ids = targets[valid]
        if not len(ids):
            continue
        delta = tree.data[nn[valid]] - centres[ids, None]
        plane_distance = np.abs(np.einsum("ijk,ik->ij", delta, normals[ids]))
        confirmed[ids] |= (plane_distance < 0.02).all(axis=1)
    return confirmed


def consistent_cells(folder, frames, index, centres, near, normals=None, trees=None):
    """Require depth in a second view at least 12 cm away. A clear sightline
    through a proposed cell vetoes it even when another view supports it.
    Nearer obstacles and missing observations cannot disprove a surface.
    """
    supported = np.zeros(len(centres), dtype=bool)
    conflict = np.zeros(len(centres), dtype=bool)
    origin = np.asarray(frames[index][-1])[:3, 3]
    for i, (w, h, fx, fy, cx, cy, transform) in enumerate(frames):
        if i == index:
            continue
        pose = np.asarray(transform)
        local = (centres - pose[:3, 3]) @ pose[:3, :3]
        z = -local[:, 2]
        ids = np.flatnonzero((z > 0.10) & (z < 6))
        x = np.floor(cx + local[ids, 0] * fx / z[ids]).astype(int)
        y = np.floor(cy - local[ids, 1] * fy / z[ids]).astype(int)
        inside = (x >= 0) & (y >= 0) & (x < w) & (y < h)
        ids = ids[inside]
        if not len(ids):
            continue
        depth = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h, w)
        difference = depth[y[inside], x[inside]] * 0.001 - z[ids]
        conflict[ids] |= difference > 0.055
        if np.linalg.norm(origin - pose[:3, 3]) >= 0.12:
            supported[ids] |= np.abs(difference) < 0.03
            # A thin edge can fall beside the reprojected pixel. For close
            # patches, accept a neighbouring measurement within 2 cm in 3D.
            check = near[ids] & ~supported[ids] & ~conflict[ids]
            if not check.any():
                continue
            targets = ids[check]
            xx, yy = x[inside][check], y[inside][check]
            radius = np.maximum(1, np.minimum(6, np.floor(0.014 * min(fx, fy) / z[targets]).astype(int)))
            for dx, dy in ((0, 1), (0, -1), (1, 0), (-1, 0)):
                u = np.clip(xx + radius * dx, 0, w - 1)
                t = np.clip(yy + radius * dy, 0, h - 1)
                d = depth[t, u] * 0.001
                p = np.column_stack(((u + 0.5 - cx) * d / fx, (cy - t - 0.5) * d / fy, -d))
                supported[targets] |= np.linalg.norm(p - local[targets], axis=1) < 0.02
    if trees and normals is not None:
        todo = np.flatnonzero(~supported & ~conflict)
        supported[todo] = edge_support(frames, index, centres[todo], normals[todo], trees)
    return supported & ~conflict


def patch_views(frames):
    """Use steep sweeps first. Add corroborated oblique floor/ceiling views.

    Preserve the original 12-view pass and its separate edge sample limit.
    Extra views are capped at 30 total and 5 megapixels of additional input.
    """
    selected = steep_views(frames)
    remaining = 5 * 1024 * 1024
    for i, (w, h, *_, pose) in enumerate(frames):
        if len(selected) >= 30:
            break
        if i in selected or abs(pose[1][2]) < np.sqrt(.5) or w * h > remaining:
            continue
        selected.append(i)
        remaining -= w * h
    return selected


def retract_edges(folder, frames, support, v, faces, original):
    """Find interior edge overhangs contradicted from two independent viewpoints."""
    origins = np.array([np.asarray(frame[-1])[:3, 3] for frame in frames])
    first = np.full(len(v), -1, int)
    best = np.full(len(v), np.inf)
    target = v.copy()
    agree = np.zeros(len(v), bool)
    independent = np.zeros(len(v), bool)
    samples = {}
    for i, (w, h, fx, fy, cx, cy, transform) in enumerate(frames):
        pose = np.asarray(transform)
        local = (v - origins[i]) @ pose[:3, :3]
        z = -local[:, 2]
        idx = np.flatnonzero((z > .1) & (z < 6))
        x = np.floor(cx + local[idx, 0] * fx / z[idx]).astype(int)
        y = np.floor(cy - local[idx, 1] * fy / z[idx]).astype(int)
        visible = (x >= 0) & (y >= 0) & (x < w) & (y < h)
        idx, x, y = idx[visible], x[visible], y[visible]
        if not len(idx):
            continue
        depth = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h, w)
        delta = depth[y, x] * .001 - z[idx]
        agree[idx] |= np.abs(delta) < .02
        # Limit the 7 x 7 search to 4096 disputed vertices per frame.
        free = np.flatnonzero((delta > .055) & (z[idx] < 2.4))[:4096]
        if not len(free):
            continue
        idx, x, y = idx[free], x[free], y[free]
        if abs(pose[1, 2]) >= np.sqrt(.5):
            continue
        samples[i] = idx, x, y
        # Require a measured edge within three pixels and a centimetre in 3D.
        u, t = np.mgrid[-3:4, -3:4]
        u = np.clip(x[:, None] + u.ravel(), 0, w - 1)
        t = np.clip(y[:, None] + t.ravel(), 0, h - 1)
        d = depth[t, u] * .001
        p = np.stack([(u + .5 - cx) * d / fx, (cy - t - .5) * d / fy, -d], axis=-1)
        distance = np.linalg.norm(p - local[idx, None], axis=-1)
        distance[d <= .10] = np.inf
        nn = np.argmin(distance, axis=1)
        dist = distance[np.arange(len(idx)), nn]
        good = dist < .01
        seen = first[idx] >= 0
        baseline = np.linalg.norm(origins[first[idx]] - origins[i], axis=1)
        independent[idx] |= good & seen & (baseline >= .12)
        first[idx[good & ~seen]] = i
        better = good & (dist < best[idx])
        best[idx[better]] = dist[better]
        target[idx[better]] = p[better, nn[better]] @ pose[:3, :3].T + origins[i]
    ids = np.flatnonzero(independent & ~agree)
    if len(ids) < 3:
        return v, {}
    boundary = boundary_vertices(faces, len(v))
    ids = np.setdiff1d(ids, boundary)
    # Reject isolated evidence. Only displace supported clusters.
    distance = cKDTree(v[ids]).query(v[ids], k=3, distance_upper_bound=.055)[0]
    ids = ids[np.isfinite(distance[:, -1])]
    if not len(ids):
        return v, {}
    moved = guarded_shift(v, faces, support, ids, target[ids] - v[ids], original, 22)
    if moved is v:
        return v, {}
    # Reserve at most 4096 source cells around the newly exposed edges.
    windows = {}
    remaining = 4096
    for i, (idx, x, y) in samples.items():
        mask = np.isin(idx, ids)
        if not remaining or not mask.any():
            continue
        w, h = frames[i][:2]
        cells = np.zeros(((h + 7) // 8, (w + 7) // 8), bool)
        cells[y[mask] // 8, x[mask] // 8] = True
        # Include a three-cell margin to recover background across parallax.
        y, x = np.nonzero(maximum_filter(cells, size=7))
        ok = (y * 8 < h - 1) & (x * 8 < w - 1)
        windows[i] = y[ok][:remaining] * 8, x[ok][:remaining] * 8
        remaining -= len(windows[i][0])
    return moved, windows


def window_extrema(depth, y, x, step):
    """Filter just the selected cells, reflecting at the edge like scipy.ndimage."""
    # The full image pass uses a forward (step + 1) square. Preserve its
    # boundary values for deciding whether a partial cell needs subdivision.
    def indices(start, size):
        i = (start[:, None] + np.arange(step + 1)) % (2 * size)
        return np.minimum(i, 2 * size - 1 - i)

    rows = indices(y, depth.shape[0])
    cols = indices(x, depth.shape[1])
    patch = depth[rows[:, :, None], cols[:, None, :]]
    return patch.min(axis=(1, 2)), patch.max(axis=(1, 2))


def foreground_patches(folder, frames, support, v, faces, max_faces, *, windows=None, seam_test=None, floor_rescan=False):
    """Restore near-field detail from overhead and floor sweeps on the review mesh.

    Only append measured, locally continuous quads. Never synthesize a patch
    across a missing depth sample or transfer a colour from beyond 55 mm.
    """
    # Worst case is four independent vertices for two triangles per cell.
    budget = min(min(65536, max_faces - len(faces)), (750000 - len(v)) // 2)
    extra_v, extra_f = [v], [faces]
    offset = len(v)
    mesh = scene(v, faces)
    patches = o3d.t.geometry.RaycastingScene(nthreads=2)
    used_views = set()
    trees = edge_samples(folder, frames) if budget >= 2 else {}
    views = patch_views(frames) if windows is None else windows
    if seam_test:
        views = steep_views(frames)
    maximum = 1500 if seam_test else PATCH_MAX_MM
    for i in views:
        w, h, fx, fy, cx, cy, transform = frames[i]
        pose = np.asarray(transform, dtype=float)
        if seam_test and pose[1, 2] > -.85:
            continue
        if budget < 2:
            break
        # Identical pose and intrinsics provide no new baseline.
        key = (w, h, fx, fy, cx, cy, pose.tobytes())
        if key in used_views:
            continue
        used_views.add(key)
        depth = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h, w)
        if not np.any((depth > 100) & (depth < maximum)):
            continue
        # Split cells at silhouettes and holes. Examine every enclosed pixel,
        # not just the corners. Keep the projected footprint below 40 mm.
        if windows is None:
            y, x = np.mgrid[: h - 1 : 8, : w - 1 : 8]
        else:
            y, x = windows[i]
        y, x = y.ravel(), x.ravel()
        cells = []
        for step in ((4, 2, 1) if floor_rescan else (8, 4, 2, 1)):
            if not len(x) or (seam_test and step == 1):
                break
            if windows is not None or len(x) * (step + 1) ** 2 <= depth.size * 2:
                lo, hi = window_extrema(depth, y, x, step)
            else:
                opts = {"size": step + 1, "origin": -((step + 1) // 2)}
                lo = minimum_filter(depth, **opts)[y, x]
                hi = maximum_filter(depth, **opts)[y, x]
            near = (lo < maximum) & (hi > 100)
            ok = (
                (lo > 100)
                & (hi < maximum)
                & (hi - lo < 10 + 0.02 * lo)
                & (hi.astype(float) * step <= 40 * min(fx, fy))
                & (x + step < w)
                & (y + step < h)
            )
            cells.append((y[ok] * w + x[ok])[:, None] + np.array([0, step, w * step, (w + 1) * step]))
            if step > 1:
                split = near & ~ok
                x = (x[split, None] + np.array([0, 1, 0, 1]) * (step // 2)).ravel()
                y = (y[split, None] + np.array([0, 0, 1, 1]) * (step // 2)).ravel()
                inside = (x < w - 1) & (y < h - 1)
                x, y = x[inside], y[inside]
        if not cells:
            continue
        # Bound the sort and support lookup even on noisy megapixel inputs.
        pix, q = np.unique(np.vstack(cells)[:65536].ravel(), return_inverse=True)
        q = q.reshape(-1, 4)
        y, x = np.divmod(pix, w)
        z = depth[y, x] * 0.001
        local = np.column_stack([(x + 0.5 - cx) * z / fx, -(y + 0.5 - cy) * z / fy, -z])
        xyz = local @ pose[:3, :3].T + pose[:3, 3]
        confirmed = support.query(xyz, distance_upper_bound=0.055)[0] < 0.055
        q = q[confirmed[q].all(axis=1)]
        if not len(q):
            continue
        # Avoid overlaying an already accurate patch with a duplicate surface.
        directions = (local / z[:, None]) @ pose[:3, :3].T
        rays = np.column_stack((np.broadcast_to(pose[:3, 3], directions.shape), directions))
        tensor = o3d.core.Tensor(rays.astype("f4"))
        hit = mesh.cast_rays(tensor, nthreads=2)["t_hit"].numpy()
        if offset > len(v):
            hit = np.minimum(hit, patches.cast_rays(tensor, nthreads=2)["t_hit"].numpy())
        # An overhang may still hide part of a measured background cell.
        # Only revisit such cells in the bounded edge neighbourhood.
        gap = hit - z > 0.010 if windows is None else np.abs(hit - z) > (0.010 if floor_rescan else 0.055)
        if seam_test:
            gap = hit - z > .055
        q = q[gap[q].any(axis=1)]
        if not len(q):
            continue
        if seam_test:
            q = q[:4096]
            accepted = seam_test(folder, frames, i, xyz[q], trees)
        else:
            near = z[q].max(axis=1) < 1.4
            pts = xyz[q]
            normals = np.cross(pts[:, 1] - pts[:, 0], pts[:, 2] - pts[:, 0])
            normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-10)
            accepted = consistent_cells(folder, frames, i, pts.mean(axis=1), near, normals, trees)
        q = q[accepted][: budget // 2]
        if not len(q):
            continue
        keep, inv = np.unique(q.ravel(), return_inverse=True)
        tris = inv.reshape(-1, 4)[:, [0, 2, 3, 0, 3, 1]].reshape(-1, 3)
        patches.add_triangles(o3d.core.Tensor(xyz[keep].astype("f4")), o3d.core.Tensor(tris.astype("u4")))
        extra_f.append(tris + offset)
        extra_v.append(xyz[keep])
        offset += len(keep)
        budget -= len(tris)
    return np.vstack(extra_v), np.vstack(extra_f)


def exchange_patch_pairs(points, triangles, base_count, visible, limit):
    """Retire only complete old patch pairs unseen on every sampled training ray."""
    needed = (len(triangles) - limit + 1) // 2
    if needed <= 0:
        return points, triangles
    seen = visible[base_count:].reshape(-1, 2).any(axis=1)
    spare = np.flatnonzero(~seen)
    if len(spare) < needed:
        return None
    # Preserve the TSDF and prefer earlier (steep) sweeps.
    keep = np.ones(len(triangles), dtype=bool)
    keep[base_count + 2 * spare[-needed:, None] + np.arange(2)] = False
    used, remap = vertex_indices(len(points), triangles[keep])
    return points[used], remap


def recover_detail(folder, frames, support, v, faces, voxel_m, ids, max_faces):
    """A proposed surface has to beat the original on measured camera rays."""
    if not steep_views(frames) or len(v) > 400000:
        return v, faces, ids
    original = first_hits(folder, frames, v, faces)
    refined = refine_surface(v, faces, support, voxel_m, ids)
    refined_hits = first_hits(folder, frames, refined, faces)
    if not improves(original, refined_hits):
        refined, refined_hits = v, original
    moved = trim_foreground(folder, frames, support, refined, faces, v)
    # Inspect at most the normal 65,536 patch triangles even when a dense
    # TSDF leaves fewer slots. Trade only flat interiors for extra detail.
    candidate_limit = max(max_faces, len(faces) + 65536)
    points, tris = foreground_patches(folder, frames, support, moved, faces, candidate_limit)
    pressure = len(tris) > max_faces
    clipped = not pressure and len(tris) > len(faces) and clipped_overhead(folder, frames)
    if pressure or clipped:
        # Score the exact patch pairs that the old budget would admit.
        # The fallback is the refined surface if that pass was rejected.
        capped = tris[:len(faces) + (max_faces - len(faces)) // 2 * 2]
        used, capped = vertex_indices(len(points), capped)
        limited = points[used]
        baseline = first_hits(folder, frames, limited, capped)
        fallback = refined, faces, ids
        if improves(original, baseline):
            distance, nearest = nearest_support(support, limited.astype("f4"))
            if distance.max() <= 0.055:
                fallback = limited, capped, nearest
            else:
                baseline = refined_hits
        else:
            baseline = refined_hits
        corrected = refine_silhouettes(frames, support, moved, faces, v, interior=not pressure)
        if not pressure and corrected is moved:
            return fallback
        points[:len(v)] = corrected
        if pressure:
            points, tris = fit_patch_budget(points, tris, len(faces), max_faces)
    else:
        baseline = original
        fallback = refined, faces, ids
    visible = np.zeros(len(tris), dtype=bool) if clipped else None
    accepted = first_hits(folder, frames, points, tris, visible=visible)
    if not improves(baseline, accepted):
        return fallback
    distance, nearest = nearest_support(support, points.astype("f4"))
    if distance.max() > 0.055:
        return fallback
    # At the patch limit, compete for unused pairs. Keep the accepted mesh if
    # opening an edge reveals unsupported holes or hurts measured precision.
    limit = min(max_faces, len(faces) + 65536)
    trial_limit = min(max_faces, limit + 512)
    if clipped and len(tris) + 2 <= trial_limit:
        edges, windows = retract_edges(folder, frames, support, points[:len(v)].astype("f4"), faces, v)
        if windows:
            trial = points.copy()
            trial[:len(v)] = edges
            trial, triangles = foreground_patches(folder, frames, support, trial, tris, trial_limit, windows=windows)
            if len(triangles) <= len(tris):
                return points, tris, nearest
            if len(triangles) > limit:
                exchanged = exchange_patch_pairs(trial, triangles, len(faces), visible, limit)
                if exchanged is None:
                    return points, tris, nearest
                trial, triangles = exchanged
            if improves(accepted, first_hits(folder, frames, trial, triangles)):
                distance, colors = nearest_support(support, trial.astype("f4"))
                if distance.max() <= 0.055:
                    return trial, triangles, colors
    return points, tris, nearest
