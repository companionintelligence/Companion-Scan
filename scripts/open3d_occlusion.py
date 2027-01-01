"""Reconstruct measured foreground where a newly fitted layer is too far away."""

import numpy as np
from scipy.ndimage import maximum_filter
from scipy.spatial import cKDTree, Delaunay, QhullError

import open3d_detail as detail
import open3d_sweep as sweep


def _samples(mesh, layer, prefix, observations, *, gaps=None):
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
    count = side_count = gap_count = 0
    points, seeds, eyes = [], [], []
    for depth, pose, fx, fy, cx, cy in observations:
        y, x = np.nonzero((depth > .1) & (depth < 3.8))
        origin = pose[:3, 3]
        pixels = np.column_stack(((x + .5 - cx) / fx, (cy - y - .5) / fy, -np.ones(len(x))))
        direction = pixels @ pose[:3, :3].T
        xyz = origin + direction * depth[y, x, None]
        valid = xyz[:, 1] > origin[1] + .1
        for axis in range(3):
            valid &= (xyz[:, axis] >= lower[axis]) & (xyz[:, axis] <= upper[axis])
        if not valid.any():
            continue
        visible = direction[valid]
        rays = np.column_stack((np.broadcast_to(origin, visible.shape), visible))
        hit, ids = sweep.cast(mesh, rays)
        closer = np.isfinite(hit) & (hit - depth[y[valid], x[valid]] > .055)
        behind = (ids >= prefix) & closer
        # A valid measured point can land just beyond the mesh silhouette.
        # Store it separately. It must never seed or displace a primary fit.
        indices = np.flatnonzero(valid)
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
        mask = np.zeros_like(depth, dtype=bool)
        mask[y[selected], x[selected]] = True
        near = maximum_filter(mask, 3)[y, x]
        size = int(near.sum())
        count += size
        if count > 65536:
            return None
        points.append(xyz[near])
        seeds.append(mask[y[near], x[near]])
        eyes.append(np.broadcast_to(origin, (size, 3)))
    if not count:
        return None
    return (np.vstack(points), np.concatenate(seeds), np.vstack(eyes)), adjacent


def _connect(points, seeds, eyes):
    """Triangulate thin overlapping slabs from three directions, keeping local facets only."""
    # Offset the second 20 mm grid so a slab boundary cannot divide all
    # views of the same edge. Require a 14 mm maximum span, a projected
    # normal well away from grazing and at least 0.5 mm² of surface.
    batches = []
    for axis in range(3):
        for offset in (0, .01):
            cells = np.floor((points[:, axis] + offset) / .02)
            order = np.argsort(cells, kind='stable')
            for idx in np.split(order, np.flatnonzero(np.diff(cells[order])) + 1):
                if len(idx) < 4 or not seeds[idx].any():
                    continue
                try:
                    faces = idx[Delaunay(np.delete(points[idx], axis, axis=1)).simplices]
                except QhullError:
                    continue
                faces = faces[seeds[faces].any(axis=1)]
                q = points[faces]
                span = np.linalg.norm(q - np.roll(q, 1, axis=1), axis=2).max(axis=1)
                normal = np.cross(q[:, 1] - q[:, 0], q[:, 2] - q[:, 0])
                area = np.linalg.norm(normal, axis=1)
                keep = (span < .014) & (area > 1e-6) & (np.abs(normal[:, axis]) > .55 * area)
                if keep.any():
                    batches.append(faces[keep])
    if not batches:
        return None
    faces = np.vstack(batches)
    _, first = np.unique(np.sort(faces, axis=1), axis=0, return_index=True)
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
    _, faces = sweep.fit(np.concatenate((original, triangles)))
    _, first = np.unique(np.sort(faces, axis=1), axis=0, return_index=True)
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


def refine(groups, proposal, prefix, max_faces, support, observations, *, pending=None):
    """Append supported facets, falling back one layer at a time."""
    v, f = proposal
    budget = min(65536, max_faces - len(f))
    if (budget <= 0 or not 0 <= prefix < len(f) or len(f) - prefix > 250000
            or not groups or not observations or sum(obs[0].size for obs in observations) > 21000000):
        return proposal
    mesh = detail.scene(v, f)
    gaps = [] if pending is not None else None
    gathered = _samples(mesh, v[f[prefix:]], prefix, observations, gaps=gaps)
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
