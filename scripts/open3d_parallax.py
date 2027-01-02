"""Use oblique depth to recover returns beyond occlusion boundaries."""

from concurrent.futures import ThreadPoolExecutor

import numpy as np
import open3d as o3d
import open3d_detail as detail
from scipy.spatial import cKDTree


def _tile_scene(faces):
    return detail.scene(faces.reshape(-1, 3), np.arange(faces.size // 3).reshape(-1, 3))


def independent_tiles(tiles, origin, earlier, *, prefix=None):
    """Keep tiles with at least one probe clear of both earlier layers."""
    if not len(tiles) or not len(earlier):
        return tiles
    probes = np.concatenate((tiles, tiles.mean(1, keepdims=True)), axis=1).reshape(-1, 3)
    rays = np.column_stack((np.broadcast_to(origin, probes.shape), probes - origin))
    packed = o3d.core.Tensor.from_numpy(rays.astype('f4'))

    def clear(mesh, *, check_corners=False):
        result = mesh.cast_rays(packed, nthreads=1)
        visible = result['t_hit'].numpy() > 1.01
        if check_corners:
            # A ray exactly on a vertex can round differently under a
            # different BVH partition. Retry the entire view against the
            # original single scene on any near-corner blocker. The margin
            # only controls retries, never the depth or acceptance cutoff.
            u, v = result['primitive_uvs'].numpy().T
            if np.any(~visible & (np.maximum(np.maximum(u, v), 1 - u - v) >= .999)):
                return None
        return visible

    if prefix is None:
        visible = clear(_tile_scene(earlier))
    else:
        mesh, size = prefix
        visible = clear(mesh, check_corners=size < len(earlier))
        if visible is not None and size < len(earlier):
            tail = clear(_tile_scene(earlier[size:]), check_corners=True)
            visible = None if tail is None else visible & tail
        if visible is None:
            visible = clear(_tile_scene(earlier))
    return tiles[visible.reshape(-1, 5).any(1)]


def _votes(centres, observations):
    """Count agreeing depth observations and lines of sight through a tile."""
    # The largest trim passes span many cameras and hundreds of
    # thousands of samples. Each point has an independent vote count.
    # Partition the point buffer, preserving every camera and pixel test.
    if detail.RAY_THREADS > 1 and len(centres) >= 131072 and len(observations) >= 8:
        chunks = np.array_split(centres, detail.RAY_THREADS)
        with ThreadPoolExecutor(max_workers=detail.RAY_THREADS) as pool:
            totals = list(pool.map(lambda part: _count_votes(part, observations), chunks))
        return tuple(np.concatenate(counts) for counts in zip(*totals))
    return _count_votes(centres, observations)


def _count_votes(centres, observations):
    support = np.zeros(len(centres), dtype=np.int32)
    through = np.zeros(len(centres), dtype=np.int32)
    # Adjacent frames at the same camera position are not independent
    # evidence of parallax. Count a centimetre cell once per tile.
    groups = {}
    for row in observations:
        origin = tuple(np.rint(row[1][:3, 3] * 100))
        groups.setdefault(origin, []).append(row)
    for group in groups.values():
        agreements = np.zeros(len(centres), bool)
        contradictions = np.zeros(len(centres), bool)
        for z, mat, fx, fy, cx, cy in group:
            h, w = z.shape
            local = (centres - mat[:3, 3]) @ mat[:3, :3]
            depth = -local[:, 2]
            scale = np.maximum(depth, 0.1)
            x = cx + fx * local[:, 0] / scale
            y = cy - fy * local[:, 1] / scale
            inside = np.flatnonzero((depth > 0.1) & (x >= 0) & (x < w) & (y >= 0) & (y < h))
            if not len(inside):
                continue
            measured = z[y[inside].astype(int), x[inside].astype(int)]
            delta = measured - depth[inside]
            valid = measured > 0.1
            agreements[inside] |= valid & (np.abs(delta) < 0.015)
            contradictions[inside] |= valid & (delta > 0.055)
        through += contradictions
        support += agreements & ~contradictions
    return support, through


def _accepted(tiles, origin, front, observations):
    """Require more views to fill a hole than to refine a measured return."""
    direction = tiles.mean(1) - origin
    distance = np.linalg.norm(direction, axis=1)
    edges = tiles[:, 1:3] - tiles[:, :1]
    normal = np.cross(edges[:, 0], edges[:, 1])
    area = np.linalg.norm(normal, axis=1)
    length = np.linalg.norm(edges, axis=2).max(1)
    # Limit uncertain silhouettes to a 25 mm span and reject depth differences
    # smaller than the original free-space margin.
    eligible = (length <= 0.025) & (area > 1e-10) & ((front - 1) * distance > 0.055)
    if not eligible.any():
        return tiles[:0]
    idx = np.flatnonzero(eligible)
    support, through = _votes(tiles[idx].mean(1), observations)
    # Rays at grazing incidence need an additional witness. Where there is no
    # existing backstop, only tolerate disagreements under a stronger quorum.
    facing = np.abs((normal[idx] * direction[idx]).sum(axis=1))
    grazing = facing < 0.4 * area[idx] * distance[idx]
    quorum = (support >= 6 + grazing) & ((through == 0) | (support >= 10))
    accept = (through <= 3) & ((np.isfinite(front[idx]) & (support >= 1)) | quorum)
    return tiles[idx[accept]]


def observations_for(groups):
    observations = []
    for path, frames in groups:
        for i, (w, h, fx, fy, cx, cy, transform) in enumerate(frames):
            mat = np.asarray(transform)
            if mat[1, 2] > -0.35:
                continue
            z = np.fromfile(path / f"{i}.u16", "<u2").reshape(h, w) * 0.001
            observations.append((z, mat, fx, fy, cx, cy))
    return observations


def _near_layer(tree, points):
    """Exact 35 cm centroid test, sharing queries within a conservative cell."""
    radius = .35
    if len(points) < 256:
        return np.isfinite(tree.query(points, distance_upper_bound=radius)[0])
    # Distance to the nearest centroid changes by at most the distance
    # moved. Every point in a 30 mm cube lies within 26 mm of its centre.
    # Include a 1 mm rounding margin and recheck the whole ambiguous band.
    cells = np.floor(points.astype(float, copy=False) / .03).astype(np.int64)
    offset = cells.min(axis=0)
    local = cells - offset
    shape = local.max(axis=0) + 1
    if int(shape[0]) * int(shape[1]) * int(shape[2]) > np.iinfo(np.intp).max:
        return np.isfinite(tree.query(points, distance_upper_bound=radius)[0])
    key = np.ravel_multi_index(local.T, shape)
    _, first, inverse = np.unique(key, return_index=True, return_inverse=True)
    centres = (cells[first] + .5) * .03
    distance = tree.query(centres, distance_upper_bound=radius + .027)[0][inverse]
    near = distance < radius
    uncertain = np.abs(distance - radius) <= .027
    if uncertain.any():
        near[uncertain] = np.isfinite(tree.query(points[uncertain], distance_upper_bound=radius)[0])
    return near


def depth_tiles(observations, mesh, prefix, pieces, budget):
    """Use measured depth from the unresolved neighbourhood."""
    import open3d_sweep as sweep

    tree = cKDTree(pieces.mean(axis=1))
    extra = np.empty((0, 3, 3), dtype="f4")
    conflict = np.zeros(len(pieces), bool)
    through_rays = []
    ray_count = 0
    cached = None
    previous_lens = None
    for z, mat, fx, fy, cx, cy in observations:
        h, w = z.shape
        origin = mat[:3, 3]
        # Reuse a single pixel grid for consecutive identical calibrations.
        # Compute corners and oblique witnesses in float64, but pack rays
        # directly into Open3D's float32 buffer instead of copying twice.
        lens = (h, w, fx, fy, cx, cy)
        if lens != previous_lens:
            grid = np.empty((h, w, 3))
            grid[:, :, 0] = (np.arange(w) + .5 - cx) / fx
            grid[:, :, 1] = ((cy - np.arange(h) - .5) / fy)[:, None]
            grid[:, :, 2] = -1.
            rays = np.empty((h, w, 6), dtype='f4')
            previous_lens = lens
        direction = grid @ mat[:3, :3].T
        rays[:, :, :3] = origin
        rays[:, :, 3:] = direction
        depth, ids = sweep.cast(mesh, rays)
        through = (ids >= prefix) & (z - depth > 0.055)
        if through.any():
            ray_count += int(through.sum())
            if ray_count > 65536:
                return None
            conflict[ids[through] - prefix] = True
            vectors = direction[through]
            through_rays.append(np.column_stack((np.broadcast_to(origin, vectors.shape), vectors, depth[through])))
        pts = direction
        pts *= z[:, :, None]
        pts += origin
        residual = (z > 0.1) & (z < 3.8) & (depth - z > 0.055) & (pts[:, :, 1] > origin[1] + 0.1)
        if not residual.any():
            continue
        if residual.sum() > 150000:
            return None
        residual[residual] = _near_layer(tree, pts[residual])
        if not residual.any():
            continue
        tiles = sweep.quad(z, pts, residual, 16, border=0.003).astype("f4")
        if not len(tiles):
            continue
        if len(tiles) > 65536:
            return None
        centres = tiles.mean(1)
        check = np.column_stack((np.broadcast_to(origin, centres.shape), centres - origin))
        front, _ = sweep.cast(mesh, check)
        local = front > 1.01
        local[local] = _near_layer(tree, centres[local])
        candidates = _accepted(tiles[local], origin, front[local], observations)
        # extra is append-only. Keep a single tree over its immutable
        # prefix and rebuild only the tail until it reaches 8192 faces.
        # All five probes must check both layers at the original cutoff.
        if not len(candidates):
            continue
        if len(extra) - (cached[1] if cached else 0) >= 8192:
            cached = _tile_scene(extra), len(extra)
        additions = independent_tiles(candidates, origin, extra, prefix=cached)
        if not len(additions):
            continue
        new = sweep.triangles(additions)
        norm = np.cross(new[:, 1] - new[:, 0], new[:, 2] - new[:, 0])
        new = new[np.linalg.norm(norm, axis=1) > 1e-10]
        if len(extra) + len(new) > budget:
            return None
        extra = np.vstack((extra, new))
    return extra, conflict, through_rays


def _backdrop_misses(mesh, points, reverse, path, *, veto_by_face=None, max_partial=4):
    """Group nearby probes and cast bounded batches across clear origins."""
    # np.unique sorts origins by XYZ. Visit
    # opposite ends of that ordering together to discover exposed edges
    # early. This is a permutation, including the final mean viewpoint.
    i = np.arange(len(path))
    path = path[np.where(i % 2, len(path) - 1 - i // 2, i // 2)]
    order = cKDTree(points).indices
    active = order
    missed = np.zeros(len(points), bool)
    faces = reverse.reshape(-1, 7)
    # Cap the temporary ray buffer at 12 MiB. Each query still covers the
    # final, possibly partial batch and all seven probes of every live face.
    batch = min(8, 524288 // len(points))
    if veto_by_face is not None:
        # Count distinct directions, never the number of failed probes.
        # A single view losing the entire facet is always a veto.
        # Allow only isolated partial misses in the second mask.
        counts = np.zeros(len(faces), np.int32)
        # One bit per viewpoint. An OR counts each eye at most once
        # even for a shared edge. An AND detects a complete hole.
        failed = np.zeros(len(points), np.uint8)
        probes = np.ascontiguousarray(faces.T, dtype=np.int32)
        popcount = np.unpackbits(np.arange(256, dtype='u1')[:, None], axis=1).sum(axis=1, dtype='u1')
        limit = min(max_partial, (len(path) - 1) // 32)
    for start in range(0, len(path), batch):
        eyes = path[start:start + batch, None, :]
        rays = np.empty((len(eyes), len(active), 6), dtype='f4')
        rays[:, :, :3] = eyes
        np.subtract(points[active], eyes, out=rays[:, :, 3:])
        packed = o3d.core.Tensor.from_numpy(rays)
        backed = mesh.test_occlusions(packed, nthreads=detail.RAY_THREADS).numpy()
        if veto_by_face is not None:
            bits = np.packbits(~backed, axis=0)[0]
            missed[active] |= bits != 0
            failed.fill(0)
            failed[active] = bits
            masks = failed[probes]
            counts += popcount[np.bitwise_or.reduce(masks, axis=0)]
            counts[np.bitwise_and.reduce(masks, axis=0) != 0] = limit + 1
            live = counts <= limit
        else:
            missed[active] |= ~backed.all(0)
            live = ~missed[faces].any(axis=1)
        if start + batch < len(path):
            # A shared probe stays active until all incident facets are protected.
            if not live.any():
                break
            used = np.zeros(len(points), bool)
            used[faces[live]] = True
            active = order[used[order]]
    if veto_by_face is not None:
        veto_by_face[:] = counts > limit
    return missed


def protected_edges(v, f, disputed, fixed, origins, *, consensus=None):
    """Return a keep mask. Only directly contradicted facets may be retired.

    Test the proposed replacement as a whole, excluding all disputed facets
    so they cannot act as one another's backstop. Preserve a 5 mm band at
    unsupported edges. These samples bound the check to the measured walk,
    so independent views are still needed to verify coverage.

    The return value always uses the strict mask. For a sufficiently
    sampled walk the optional list also receives a partial-miss mask.
    Both masks include the border around every unsupported facet.
    """
    origins = np.unique(np.asarray(origins, dtype=float), axis=0)
    keep = np.ones(len(disputed), bool)
    if len(origins) < 2 or not np.isfinite(origins).all():
        return keep
    fixed = fixed.reshape(-1, 3)
    if not len(f) and not len(fixed):
        return keep
    faces = np.arange(fixed.size // 3, dtype="u4").reshape(-1, 3) + len(v)
    mesh = detail.scene(np.vstack((v, fixed)), np.vstack((f, faces)))
    middle = (disputed + np.roll(disputed, 1, axis=1)) * 0.5
    probes = np.concatenate((disputed, middle, disputed.mean(1, keepdims=True)), axis=1)
    # Subdivision shares vertices and edge midpoints. Shoot a single
    # ray per identical probe, then propagate each miss to all its facets.
    unique, reverse = np.unique(probes.reshape(-1, 3), axis=0, return_inverse=True)
    protected = np.zeros(len(unique), bool)
    path = np.vstack((origins, origins.mean(0)))
    # A backstop needs any positive hit, not its depth or triangle id.
    # A camera on a triangle can have a zero-distance first hit, which
    # must still veto the cut. Retain the original query near the mesh
    # and for small batches where the distance check would dominate.
    clear = np.zeros(len(path), bool)
    if len(unique) >= 1024:
        distance = mesh.compute_distance(o3d.core.Tensor(path.astype('f4')), nthreads=2).numpy()
        clear = np.isfinite(distance) & (distance > .001)
    # Group only origins already known to be clear of the mesh. Preserve
    # the explicit positive-depth check if any eye is near a surface.
    if clear.all() and len(path) >= 8 and len(unique) <= 262144:
        if consensus is not None and len(path) >= 65:
            sparse = np.ones(len(disputed), bool)
            hits = _backdrop_misses(mesh, unique, reverse, path, veto_by_face=sparse)
            strict = hits[reverse].reshape(-1, 7).any(axis=1)
            # Keep both guards independent. A strong clearance witness
            # cannot open a path for a weaker neighbouring cell.
            consensus.append(_border(disputed, sparse))
            return _border(disputed, strict)
        protected = _backdrop_misses(mesh, unique, reverse, path)
    else:
        for origin, any_hit in zip(path, clear):
            active = np.flatnonzero(~protected)
            if not len(active):
                return keep
            points = unique[active]
            rays = np.empty((len(points), 6), dtype="f4")
            rays[:, :3] = origin
            rays[:, 3:] = points - origin
            packed = o3d.core.Tensor.from_numpy(rays)
            if any_hit:
                backed = mesh.test_occlusions(packed, nthreads=detail.RAY_THREADS).numpy()
            else:
                hit = mesh.cast_rays(packed, nthreads=detail.RAY_THREADS)["t_hit"].numpy()
                backed = np.isfinite(hit) & (hit > 0)
            protected[active] |= ~backed
    return _border(disputed, protected[reverse].reshape(-1, 7).any(axis=1))


def _border(disputed, protected):
    if protected.any():
        tree = cKDTree(disputed[protected].reshape(-1, 3))
        distance = tree.query(disputed.reshape(-1, 3), distance_upper_bound=0.005)[0]
        protected |= np.isfinite(distance.reshape(-1, 3)).any(axis=1)
    return protected


def _quarter(triangles):
    mid = (triangles + np.roll(triangles, -1, axis=1)) * 0.5
    corners = np.stack((triangles, mid, np.roll(mid, 1, axis=1)), axis=2)
    return np.concatenate((corners, mid[:, None]), axis=1).reshape(-1, 3, 3)


def retire(v, f, pieces, extra, conflict, origins, parallax, through_rays, budget):
    """Partition only directly contradicted faces, then require subpixel agreement."""
    from open3d_sweep import _measurement_clearance, cast

    size = len(pieces) + 15 * int(conflict.sum())
    if not conflict.any() or size > 65536 or size + len(extra) > budget or not len(through_rays):
        return pieces
    # A conflict elsewhere on the same face does not justify retiring it all.
    cells = _quarter(_quarter(pieces[conflict]))
    mesh = detail.scene(cells.reshape(-1, 3), np.arange(cells.size // 3).reshape(-1, 3))
    packed = np.vstack(through_rays)
    hit, ids = cast(mesh, packed[:, :6])
    direct = np.zeros(len(cells), bool)
    direct[ids[np.abs(hit - packed[:, 6]) < 0.001]] = True
    if not direct.any():
        return pieces
    fixed = np.vstack((pieces[~conflict], cells[~direct]))
    pending = cells[direct]
    keep = protected_edges(v, f, pending, np.vstack((fixed, extra)), origins)
    # Cut only where a measured line crosses near a subfacet probe. Wider
    # disagreement is ambiguous at a discontinuity in the depth image.
    probes = np.concatenate((pending, pending.mean(axis=1, keepdims=True)), axis=1)
    clearance, _ = _measurement_clearance(probes.reshape(-1, 3), [parallax])
    keep |= clearance.reshape(-1, 4).min(axis=1) >= 0.15
    if keep.all():
        return pieces
    # Keep untouched parents intact rather than tessellating the entire edge.
    drop = np.zeros(len(cells), bool)
    drop[direct] = ~keep
    touched = drop.reshape(-1, 16).any(1)
    affected = conflict.copy()
    affected[conflict] = touched
    return np.vstack((pieces[~affected], cells[np.repeat(touched, 16) & ~drop]))


def supported_faces(extra, support, returns):
    """Require new corners to lie near RGB samples or registered return depth.

    A primary or steep follow-up view can suggest a tile with no registered
    colour. Keep it only when each uncoloured vertex is actually measured
    again in a sweep. Project to one depth pixel rather than materializing a
    second point cloud. A missed projection rejects the tile conservatively.
    """
    from open3d_sweep import fit

    points, faces = fit(extra)
    seen = support.query(points, distance_upper_bound=.055)[0] < .055
    for path, frames in returns:
        for i, (w, h, fx, fy, cx, cy, transform) in enumerate(frames):
            pending = np.flatnonzero(~seen)
            if not len(pending):
                return np.ones(len(extra), bool)
            pose = np.asarray(transform)
            local = (points[pending] - pose[:3, 3]) @ pose[:3, :3]
            d = -local[:, 2]
            u = cx + fx * local[:, 0] / np.maximum(d, .1)
            v = cy - fy * local[:, 1] / np.maximum(d, .1)
            valid = (d > .1) & (u >= 0) & (u < w) & (v >= 0) & (v < h)
            if not valid.any():
                continue
            x, y = u[valid].astype(int), v[valid].astype(int)
            z = np.fromfile(path / f"{i}.u16", "<u2").reshape(h, w)[y, x] * .001
            camera = np.column_stack(((x + .5 - cx) * z / fx, (cy - y - .5) * z / fy, -z))
            seen[pending[valid]] = (z > .1) & (np.linalg.norm(camera - local[valid], axis=1) < .055)
    return seen[faces].all(1)


def supported_tiles(extra, support, returns):
    return extra[supported_faces(extra, support, returns)]


def refine(groups, original, proposal, max_faces, support):
    """Return the mesh, end of the provisional sweep and its shared depth observations."""
    from open3d_sweep import extend

    v, f = original
    av, af = proposal
    pieces = av[af[len(f):]]
    budget = min(160000, max_faces - len(af))
    if (not 0 < len(pieces) <= 65536 or budget <= 0
            or sum(a * b for _, rows in groups for a, b, *_, m in rows if m[1][2] <= -.35) > 21000000):
        return None
    observations = observations_for(groups)
    candidate = depth_tiles(observations, detail.scene(av, af), len(f), pieces, budget)
    if candidate is None:
        return None
    extra, conflict, through_rays = candidate
    if not len(extra):
        return None
    extra = supported_tiles(extra, support, groups[:2])
    if not len(extra):
        return None
    origins = [np.array(row[6])[:3, 3] for _, rows in groups[:2] for row in rows]
    revised = retire(v, f, pieces, extra, conflict, origins, groups[0], through_rays, max_faces - len(f))
    points, faces = extend(v, f, np.vstack((revised, extra)))
    if len(points) > 750000:
        return None
    return (points, faces), len(f) + len(revised), observations
