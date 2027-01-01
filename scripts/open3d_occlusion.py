"""Reconstruct measured foreground where a newly fitted layer is too far away."""

from concurrent.futures import ThreadPoolExecutor

import numpy as np
from scipy.ndimage import maximum_filter
from scipy.spatial import cKDTree, Delaunay, QhullError

import open3d_detail as detail
import open3d_sweep as sweep


def _project(pose, lens, y, x):
    fx, fy, cx, cy = lens
    camera = np.column_stack(((x + .5 - cx) / fx, (cy - y - .5) / fy, -np.ones(len(x))))
    return camera @ pose[:3, :3].T


def _samples(mesh, layer, prefix, observations, *, gaps=None, residuals=None):
    """One pixel of context around observed foreground residuals, with no extrapolation."""
    nearby = cKDTree(layer.mean(axis=1))
    # Any seed within 18 cm of a layer centroid must be in this expanded
    # box. Filter the expensive mesh queries only. Keep the original
    # sample grid for the one-pixel neighbourhood at the edge of the box.
    lower, upper = nearby.mins - .18, nearby.maxes + .18
    # A foreground edge can move in front of the older mesh in the next
    # view. Keep such samples separately, so they cannot seed the first
    # fit, crowd out its samples or change its triangulation.
    adjacent = []
    count = side_count = gap_count = residual_count = 0
    points, seeds, eyes = [], [], []
    previous = None
    for frame, (depth, pose, fx, fy, cx, cy) in enumerate(observations):
        origin = pose[:3, 3]
        # Cache one local pinhole grid for dense frames. Stay sparse
        # on large images or sparse depth sensors (12 MiB cache limit).
        z = depth.ravel()
        valid = (z > .1) & (z < 3.8)
        h, w = depth.shape
        dense = z.size <= 524288 and valid.sum() * 2 >= z.size
        if dense:
            lens = h, w, fx, fy, cx, cy
            if lens != previous:
                grid = sweep.pinhole_grid(*lens).reshape(-1, 3)
                previous = lens
            direction = grid @ pose[:3, :3].T
            eligible = valid
        else:
            pixels = np.flatnonzero(valid)
            direction = _project(pose, (fx, fy, cx, cy), *np.divmod(pixels, w))
            z = z[pixels]
            eligible = True
        xyz = origin + direction * z[:, None]
        valid = eligible & (xyz[:, 1] > origin[1] + .1)
        for axis in range(3):
            valid &= (xyz[:, axis] >= lower[axis]) & (xyz[:, axis] <= upper[axis])
        indices = np.flatnonzero(valid)
        if not len(indices):
            continue
        rays = np.empty((len(indices), 6), dtype='f4')
        rays[:, :3] = origin
        rays[:, 3:] = direction[indices]
        hit, ids = sweep.cast(mesh, rays)
        closer = np.isfinite(hit) & (hit - z[indices] > .055)
        behind = (ids >= prefix) & closer
        # Preserve pixel indices only. Once the original fits are complete,
        # a sparse recast separates resolved rays from residual foreground.
        if residuals is not None and residual_count <= 65536:
            ids_near = indices[closer]
            residual_count += len(ids_near)
            if residual_count > 65536:
                residuals.clear()
            elif len(ids_near):
                residuals.append((frame, *np.divmod(ids_near if dense else pixels[ids_near], w)))
        if gaps is not None and gap_count <= 65536:
            missing = indices[np.isposinf(hit)]
            if len(missing):
                d = nearby.query(xyz[missing], distance_upper_bound=.007)[0]
                missing = missing[np.isfinite(d)]
                gap_count += len(missing)
                if gap_count > 65536:
                    gaps.clear()
                elif len(missing):
                    gaps.append((xyz[missing], np.broadcast_to(origin, (len(missing), 3))))
        # Only actual returns close to this layer (one maximum triangle
        # span) can continue an edge. An empty pixel is never a seed.
        if side_count <= 32768:
            side = indices[(ids < prefix) & closer]
            if len(side):
                distance = nearby.query(xyz[side], distance_upper_bound=.014)[0]
                side = side[np.isfinite(distance)]
                side_count += len(side)
                if side_count > 32768:
                    adjacent.clear()
                elif len(side):
                    adjacent.append((xyz[side], np.broadcast_to(origin, (len(side), 3))))
        selected = indices[behind]
        if not len(selected):
            continue
        selected = selected[np.isfinite(nearby.query(xyz[selected], distance_upper_bound=.18)[0])]
        if not len(selected):
            continue
        mask = np.zeros(depth.shape, dtype=bool)
        mask.ravel()[selected if dense else pixels[selected]] = True
        region = maximum_filter(mask, 3).ravel()
        near = np.flatnonzero((region & eligible) if dense else region[pixels])
        size = len(near)
        count += size
        if count > 65536:
            # The camera walk was truncated. Do not revisit a biased
            # prefix if trimming independently produces a valid mesh.
            if residuals is not None:
                residuals.clear()
            return None
        points.append(xyz[near])
        seeds.append(mask.ravel()[near if dense else pixels[near]])
        eyes.append(np.broadcast_to(origin, (size, 3)))
    if not count:
        return None
    return (np.vstack(points), np.concatenate(seeds), np.vstack(eyes)), adjacent


def _first_facets(faces):
    """First row for each unordered triangle, in lexicographic vertex order."""
    # All worker meshes are capped at 750k vertices. Pack three 21-bit
    # indices as a single sortable key, preserving exact winding choices.
    ids = np.sort(faces, axis=1)
    if ids.size and (ids.max() >= 1 << 21 or ids.min() < 0):
        return np.unique(ids, axis=0, return_index=True)[1]
    a, b, c = ids.astype(np.uint64, copy=False).T
    return np.unique((a << 42) | (b << 21) | c, return_index=True)[1]


def _connect(points, seeds, eyes):
    """Triangulate thin overlapping slabs from three directions, keeping local facets only."""
    # Offset the second 20 mm grid so a slab boundary cannot divide all
    # views of the same edge. Require a 14 mm maximum span, a projected
    # normal well away from grazing and at least 0.5 mm² of surface.
    def triangulate(slab):
        axis, offset = slab
        cells = np.floor((points[:, axis] + offset) / .02)
        order = np.argsort(cells, kind='stable')
        # Delaunay triangulation remains local to each slab. Apply the
        # same face tests in one batch per axis and offset so narrow
        # slabs do not each allocate normals and edge lengths.
        candidates = []
        for idx in np.split(order, np.flatnonzero(np.diff(cells[order])) + 1):
            if len(idx) < 4 or not seeds[idx].any():
                continue
            try:
                faces = idx[Delaunay(np.delete(points[idx], axis, axis=1)).simplices]
            except QhullError:
                continue
            candidates.append(faces)
        if not candidates:
            return None
        faces = np.vstack(candidates)
        faces = faces[seeds[faces].any(axis=1)]
        q = points[faces]
        span = np.linalg.norm(q - np.roll(q, 1, axis=1), axis=2).max(axis=1)
        normal = np.cross(q[:, 1] - q[:, 0], q[:, 2] - q[:, 0])
        area = np.linalg.norm(normal, axis=1)
        keep = (span < .014) & (area > 1e-6) & (np.abs(normal[:, axis]) > .55 * area)
        return faces[keep] if keep.any() else None

    slabs = [(axis, offset) for axis in range(3) for offset in (0, .01)]
    # Each slab uses only read-only measurements. Collect in the original
    # order to keep identical face selection and winding across thread caps.
    if detail.RAY_THREADS > 1 and len(points) >= 8192:
        with ThreadPoolExecutor(max_workers=detail.RAY_THREADS) as workers:
            results = list(workers.map(triangulate, slabs))
    else:
        results = list(map(triangulate, slabs))
    batches = [faces for faces in results if faces is not None]
    if not batches:
        return None
    faces = np.vstack(batches)
    first = _first_facets(faces)
    faces = faces[first]
    # Orient each retained triangle toward an eye that saw the discrepancy.
    q = points[faces]
    eye = eyes[faces[np.arange(len(faces)), seeds[faces].argmax(axis=1)]]
    normal = np.cross(q[:, 1] - q[:, 0], q[:, 2] - q[:, 0])
    flip = np.sum(normal * (eye - q[:, 0]), axis=1) < 0
    q[flip] = q[flip, ::-1]
    return q.astype('f4')


def _continuation(samples, adjacent, original):
    """Use the first fit as context. Every new face needs a new measurement."""
    if not adjacent:
        return None
    points, _, eyes = samples
    extra, origins = map(np.vstack, zip(*adjacent))
    if len(extra) + len(points) > 98304:
        return None
    seed = np.arange(len(extra) + len(points)) < len(extra)
    triangles = _connect(np.vstack((extra, points)), seed, np.vstack((origins, eyes)))
    if triangles is None or len(triangles) > 65536:
        return None
    return _novel(triangles, original)


def _novel(triangles, original):
    # A sample can also be part of a first-pass pixel's neighbourhood.
    # De-duplicate by vertex identity, independent of winding.
    if len(original) >= 32768:
        # A duplicate has to share the first corner's X coordinate, even
        # after cyclic permutations. Compare at the precision used by fit.
        # This cheap necessary condition only narrows the exact check below.
        shared = np.isin(original[:, 0, 0].astype('f4'), triangles[:, :, 0].astype('f4'))
        original = original[shared]
    _, faces = sweep.fit(np.concatenate((original, triangles)))
    first = _first_facets(faces)
    return triangles[first[first >= len(original)] - len(original)]


def _gap_patches(samples, adjacent, gaps, original, observations, budget):
    """Join measured silhouette gaps only within an established foreground edge."""
    from open3d_parallax import _votes

    if budget <= 0 or not gaps or not adjacent:
        return None
    points, seed, eyes = samples
    side, origins = map(np.vstack, zip(*adjacent))
    new, views = map(np.vstack, zip(*gaps))
    # Require proximity to a true foreground residual, not just a context
    # pixel. Reject isolated returns and repeated views from one position.
    focus = cKDTree(np.vstack((points[seed], side)))
    nearby = np.isfinite(focus.query(new, distance_upper_bound=.007)[0])
    new, views = new[nearby], views[nearby]
    if not len(new):
        return None
    votes, through = _votes(new, observations)
    accepted = (votes >= 4) & (through <= 3)
    new, views = new[accepted], views[accepted]
    if not 0 < len(new) <= 16384:
        return None
    context = np.vstack((points, side))
    close = np.isfinite(cKDTree(new).query(context, distance_upper_bound=.012)[0])
    if len(new) + close.sum() > 65536:
        return None
    vertices = np.vstack((new, context[close]))
    cameras = np.vstack((views, np.vstack((eyes, origins))[close]))
    faces = _connect(vertices, np.arange(len(vertices)) < len(new), cameras)
    if faces is None or len(faces) > 65536:
        return None
    span = np.linalg.norm(faces - np.roll(faces, 1, axis=1), axis=2).max(1)
    faces = faces[span < .010]
    if not len(faces):
        return None
    faces = _novel(faces, original)
    votes, through = _votes(faces.mean(1), observations)
    faces = faces[(votes >= 6) & (through <= 3)]
    # Spend only the unused face budget. Rank before ray validation so
    # dropping an occluder cannot later expose an unchecked triangle.
    if len(faces) > budget:
        normal = np.cross(faces[:, 1] - faces[:, 0], faces[:, 2] - faces[:, 0])
        faces = faces[np.argsort(-np.linalg.norm(normal, axis=1), kind='stable')[:budget]]
    return faces


def _verified(mesh, patches, groups, observations, support, observed, *, extension=False):
    """Check anchors and calibrated lines of sight for both foreground fits."""
    from open3d_parallax import _votes

    if patches is None or not 0 < len(patches) <= 65536:
        return None
    votes, through = _votes(patches.mean(1), observations)
    quorum = 3 if extension else 1
    patches = patches[(votes >= quorum) & (through < votes) & (through <= 6)]
    if not len(patches):
        return None
    return _clip_supported(mesh, patches, groups, support, observed, extension=extension)


def _clip_supported(mesh, patches, groups, support, observed, *, extension):
    """Enforce registered support and camera vetoes after the view vote."""
    from open3d_parallax import supported_tiles

    patches = supported_tiles(patches, support, groups[:2])
    if not len(patches):
        return None
    # The extensions reach beyond the original occlusion. Probe a small
    # margin for grazing rays, retaining only the unexpanded triangles.
    # Include the actual patches in the query to cover float32 edge cases.
    if extension:
        centre = patches.mean(1, keepdims=True)
        probes = centre + 1.15 * (patches - centre)
        checks = sweep.affected_rays(mesh, np.concatenate((patches, probes)), groups)
    else:
        checks = sweep.affected_rays(mesh, patches, groups)
    if checks is None:
        return None
    if extension:
        patches = sweep.clip_return_patches(patches, checks, observed, subdivide=False, probes=probes)
    # Every original ray that would see an addition still has a veto.
    return sweep.clip_return_patches(patches, checks, observed, subdivide=False)


def refine(groups, proposal, prefix, max_faces, support, observations, *, pending=None, residuals=None):
    """Append supported facets, falling back one layer at a time."""
    v, f = proposal
    budget = min(65536, max_faces - len(f))
    if (budget <= 0 or not 0 <= prefix < len(f) or len(f) - prefix > 250000
            or not groups or not observations or sum(obs[0].size for obs in observations) > 21000000):
        return proposal
    mesh = detail.scene(v, f)
    gaps = [] if pending is not None else None
    gathered = _samples(mesh, v[f[prefix:]], prefix, observations, gaps=gaps, residuals=residuals)
    if gathered is None:
        return proposal
    samples, adjacent = gathered
    patches = _verified(mesh, _connect(*samples), groups, observations, support, samples[0])
    if patches is None or not 0 < len(patches) <= budget:
        return proposal
    initial = sweep.extend(v, f, patches)
    if len(initial[0]) > 750000:
        return proposal
    remaining = budget - len(patches)
    if remaining <= 0 or not adjacent:
        return initial
    extra = _continuation(samples, adjacent, patches)
    if extra is None or not len(extra):
        return initial
    extra = _verified(detail.scene(*initial), extra, groups, observations,
                      support, samples[0], extension=True)
    if extra is None or not 0 < len(extra) <= remaining:
        return initial
    result = sweep.extend(*initial, extra)
    if len(result[0]) > 750000:
        return initial
    # Gap evidence must not change the backdrop for trimming, nor take
    # budget from a previously accepted foreground or edge correction.
    if gaps and remaining > len(extra):
        pending.append((samples, adjacent, gaps, np.vstack((patches, extra)), remaining - len(extra)))
    return result


def seal_gaps(groups, result, max_faces, support, observations, pending):
    """Spend only spare capacity, validating against the actual accepted surface."""
    samples, adjacent, gaps, original, remaining = pending
    budget = min(remaining, max_faces - len(result[1]))
    fill = _gap_patches(samples, adjacent, gaps, original, observations, budget)
    if fill is None or not len(fill):
        return result
    fill = _clip_supported(detail.scene(*result), fill, groups, support, samples[0], extension=True)
    if fill is None or not 0 < len(fill) <= budget:
        return result
    sealed = sweep.extend(*result, fill)
    return sealed if len(sealed[0]) <= 750000 else result


def _revisit_samples(mesh, observations, residuals, nearby):
    """Recast only unresolved camera pixels and collect one pixel of context."""
    count = 0
    batches = []
    offsets = np.indices((3, 3)).reshape(2, 9) - 1
    for frame, y, x in residuals:
        depth, pose, *lens = observations[frame]
        origin = pose[:3, 3]
        direction = _project(pose, lens, y, x)
        hit, _ = sweep.cast(mesh, np.column_stack((np.broadcast_to(origin, direction.shape), direction)))
        use = np.isfinite(hit) & (hit - depth[y, x] > .055)
        if not use.any():
            continue
        y, x = y[use], x[use]
        # Clip the neighbourhood to the image, keeping row-major order.
        h, w = depth.shape
        yy = np.clip(y[:, None] + offsets[0], 0, h - 1)
        xx = np.clip(x[:, None] + offsets[1], 0, w - 1)
        pixels = np.unique(yy * w + xx)
        rows, cols = np.divmod(pixels, w)
        z = depth[rows, cols]
        valid = (z > .1) & (z < 3.8)
        positions = origin + _project(pose, lens, rows[valid], cols[valid]) * z[valid, None]
        seeds = np.isin(pixels[valid], y * w + x)
        count += len(positions)
        if count > 131072:
            return None
        batches.append((positions, seeds, np.broadcast_to(origin, positions.shape)))
    if not batches:
        return None
    xyz = np.vstack([row[0] for row in batches])
    seeds = np.concatenate([row[1] for row in batches])
    eyes = np.vstack([row[2] for row in batches])
    seeds[seeds] = np.isfinite(nearby.query(xyz[seeds], distance_upper_bound=.10)[0])
    if not seeds.any():
        return None
    close = np.isfinite(cKDTree(xyz[seeds]).query(xyz, distance_upper_bound=.015)[0])
    if close.sum() > 98304:
        return None
    return xyz[close], seeds[close], eyes[close]


def revisit(groups, result, prefix, max_faces, support, observations, residuals):
    """Reconcile remaining measured foreground with the final accepted surface."""
    from open3d_parallax import _votes

    v, f = result
    budget = min(max_faces - len(f), 24576)
    if not residuals or budget <= 0 or not 0 <= prefix < len(f) or len(f) - prefix > 250000:
        return result
    mesh = detail.scene(v, f)
    layer = v[f[prefix:]]
    samples = _revisit_samples(mesh, observations, residuals, cKDTree(layer.mean(1)))
    if samples is None:
        return result
    faces = _connect(*samples)
    if faces is None or len(faces) > 98304:
        return result
    span = np.linalg.norm(faces - np.roll(faces, 1, axis=1), axis=2).max(1)
    faces = faces[span < .012]
    if not len(faces):
        return result
    agree, through = _votes(faces.mean(1), observations)
    faces = faces[(agree >= 4) & (through <= 3)]
    if not len(faces):
        return result
    faces = _novel(faces, layer)
    if not 0 < len(faces) <= budget:
        return result
    faces = _clip_supported(mesh, faces, groups, support, samples[0], extension=True)
    if faces is None or not len(faces):
        return result
    updated = sweep.extend(v, f, faces)
    return updated if len(updated[0]) <= 750000 else result


def _depth_maximum(depth):
    """3×3 maximum over finite measured depth, including clipped image edges."""
    # Two separable three-pixel windows on a dense raster. Read neighbours
    # from the previous pass only, so a step cannot spread more than once.
    rows = depth.copy()
    np.maximum(rows[1:], depth[:-1], out=rows[1:])
    np.maximum(rows[:-1], depth[1:], out=rows[:-1])
    peak = rows.copy()
    np.maximum(peak[:, 1:], rows[:, :-1], out=peak[:, 1:])
    np.maximum(peak[:, :-1], rows[:, 1:], out=peak[:, :-1])
    return peak


def _edge_samples(observations, tree):
    """Locate measured foreground edges even when their own camera is already covered."""
    batches = []
    count = 0
    for depth, pose, *lens in observations:
        # Use adjacent measured pixels as evidence of a depth break. Zero
        # represents missing data and cannot serve as a distant surface.
        edge = (depth > .1) & (depth < 2.1) & (_depth_maximum(depth) - depth > .055)
        y, x = np.divmod(np.flatnonzero(edge), depth.shape[1])
        if not len(x):
            continue
        origin = pose[:3, 3]
        points = origin + _project(pose, lens, y, x) * depth[y, x, None]
        points = points[points[:, 1] > origin[1] + .1]
        count += len(points)
        if count > 196608:
            return None
        if len(points):
            batches.append((points, np.broadcast_to(origin, points.shape)))
    if not batches:
        return None
    points, eyes = map(np.vstack, zip(*batches))
    near = np.isfinite(tree.query(points, distance_upper_bound=.014)[0])
    if not 0 < near.sum() <= 131072:
        return None
    return points[near], eyes[near]


def _sightlines(mesh, centres, origins):
    """An existing background must be visible beyond the proposed foreground."""
    # Directions end at each centre, so t=1 is the proposed surface.
    # Use a relative setback (5.5% of range), unlike the 55 mm break
    # between neighbouring depth measurements in the source image.
    # Nearby rays tend to traverse the same parts of the scene. Keep each
    # face in the query and invert the spatial permutation before selection.
    import open3d as o3d

    origins = np.asarray(origins)
    order = cKDTree(centres).indices
    targets = centres[order]
    displaced = np.zeros(len(centres), bool)
    missing = np.zeros(len(centres), int)
    rays = np.empty((4, len(centres), 6), dtype='f4')
    for start in range(0, len(origins), len(rays)):
        eyes = origins[start:start + len(rays), None, :]
        batch = rays[:len(eyes)]
        batch[:, :, :3] = eyes
        np.subtract(targets, eyes, out=batch[:, :, 3:])
        # A hit before 1.05 proves both coverage and absence of a
        # displaced background. Leave a gap to the 1.055 cutoff so all
        # borderline hits and misses get the original nearest-hit test.
        near = mesh.test_occlusions(o3d.core.Tensor.from_numpy(batch), tfar=1.05,
                                    nthreads=detail.RAY_THREADS).numpy()
        if near.all():
            continue
        if near.any():
            hit = np.zeros(near.shape, dtype='f4')
            hit[~near], _ = sweep.cast(mesh, batch[~near])
        else:
            hit, _ = sweep.cast(mesh, batch)
        finite = np.isfinite(hit)
        displaced |= (finite & (hit > 1.055)).any(axis=0)
        missing += (~finite).sum(axis=0)
    keep = np.empty_like(displaced)
    keep[order] = displaced & (missing <= len(origins) // 16)
    return keep


def stitch_edges(groups, result, prefix, max_faces, support, observations):
    """Connect observed edges that become visible from a different angle."""
    import open3d as o3d
    from open3d_parallax import _votes

    v, f = result
    budget = min(max_faces - len(f), 16384)
    if (budget <= 0 or not 0 <= prefix < len(f) or len(f) - prefix > 250000
            or not groups or not observations or sum(z.size for z, *_ in observations) > 21000000):
        return result
    origins = np.unique([pose[:3, 3] for _, pose, *_ in observations], axis=0)
    if not 4 <= len(origins) <= 96:
        return result
    samples = _edge_samples(observations, cKDTree(v[f[prefix:]].mean(1)))
    if samples is None:
        return result
    points, eyes = samples
    votes, through = _votes(points, observations)
    use = (votes >= 3) & (through <= 4)
    points, eyes = points[use], eyes[use]
    if not len(points):
        return result
    mesh = detail.scene(v, f)

    def separation(samples):
        packed = o3d.core.Tensor.from_numpy(np.ascontiguousarray(samples, 'f4'))
        return mesh.compute_distance(packed, nthreads=detail.RAY_THREADS).numpy()

    seeds = separation(points) > .00015
    if not seeds.any():
        return result
    context = np.isfinite(cKDTree(points[seeds]).query(points, distance_upper_bound=.012)[0])
    if context.sum() > 98304:
        return result
    faces = _connect(points[context], seeds[context], eyes[context])
    if faces is None or len(faces) > 98304:
        return result
    centres = faces.mean(1)
    votes, through = _votes(centres, observations)
    keep = (votes >= 4) & (through <= 3)
    if not keep.any():
        return result
    keep[keep] = separation(centres[keep]) > .0002
    if not keep.any():
        return result
    faces = faces[keep][_sightlines(mesh, centres[keep], origins)]
    if not 0 < len(faces) <= budget:
        return result
    faces = _clip_supported(mesh, faces, groups, support, points[seeds], extension=True)
    if faces is None or not len(faces):
        return result
    proposal = sweep.extend(v, f, faces)
    return proposal if len(proposal[0]) <= 750000 else result
