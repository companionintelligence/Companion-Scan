"""Reconstruct measured foreground where a newly fitted layer is too far away."""

import numpy as np
from scipy.ndimage import maximum_filter
from scipy.spatial import cKDTree, Delaunay, QhullError

import open3d_detail as detail
import open3d_sweep as sweep


def _samples(mesh, layer, prefix, observations):
    """One pixel of context around observed foreground residuals, with no extrapolation."""
    nearby = cKDTree(layer.mean(axis=1))
    count = 0
    points, seeds, eyes = [], [], []
    for depth, pose, fx, fy, cx, cy in observations:
        y, x = np.nonzero((depth > .1) & (depth < 3.8))
        origin = pose[:3, 3]
        pixels = np.column_stack(((x + .5 - cx) / fx, (cy - y - .5) / fy, -np.ones(len(x))))
        direction = pixels @ pose[:3, :3].T
        xyz = origin + direction * depth[y, x, None]
        valid = xyz[:, 1] > origin[1] + .1
        if not valid.any():
            continue
        visible = direction[valid]
        rays = np.column_stack((np.broadcast_to(origin, visible.shape), visible))
        hit, ids = sweep.cast(mesh, rays)
        behind = (ids >= prefix) & np.isfinite(hit) & (hit - depth[y[valid], x[valid]] > .055)
        selected = np.flatnonzero(valid)[behind]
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
    return np.vstack(points), np.concatenate(seeds), np.vstack(eyes)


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


def refine(groups, proposal, prefix, max_faces, support, observations):
    """Append supported facets. Preserve the original proposal on any budget failure."""
    from open3d_parallax import _votes, supported_tiles

    v, f = proposal
    budget = min(65536, max_faces - len(f))
    if (budget <= 0 or not 0 <= prefix < len(f) or len(f) - prefix > 250000
            or not groups or not observations or sum(obs[0].size for obs in observations) > 21000000):
        return proposal
    mesh = detail.scene(v, f)
    samples = _samples(mesh, v[f[prefix:]], prefix, observations)
    if samples is None:
        return proposal
    patches = _connect(*samples)
    if patches is None or len(patches) > 65536:
        return proposal
    # A majority of agreeing cameras is only a proposal. A direct measured
    # ray that sees through the new face vetoes it in the recast below.
    votes, through = _votes(patches.mean(1), observations)
    patches = patches[(through < votes) & (through <= 6)]
    if not len(patches):
        return proposal
    patches = supported_tiles(patches, support, groups[:2])
    if not len(patches):
        return proposal
    checks = sweep.affected_rays(mesh, patches, groups)
    if checks is None:
        return proposal
    patches = sweep.clip_return_patches(patches, checks, samples[0], subdivide=False)
    if not 0 < len(patches) <= budget:
        return proposal
    vertices, faces = sweep.extend(v, f, patches)
    if len(vertices) > 750000 or len(faces) > max_faces:
        return proposal
    return vertices, faces
