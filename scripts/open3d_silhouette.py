"""Recover the observed three-corner side of a split depth cell."""

import numpy as np
import open3d as o3d

import open3d_detail as detail
from open3d_ceiling import clear_sightlines


def _split(depth, pixels, frame, support):
    """Use one diagonal per cell. No corners may come from a different layer."""
    w, h, fx, fy, cx, cy, transform = frame
    pose = np.asarray(transform)
    cells = np.unique((pixels[:, None] - [0, 1, w, w + 1]).ravel())
    cells = cells[(cells >= 0) & (cells < (h - 1) * w) & (cells % w < w - 1)]
    indices, inv = np.unique((cells[:, None] + [0, 1, w, w + 1]).ravel(), return_inverse=True)
    y, x = np.divmod(indices, w)
    z = depth[y, x]
    local = np.column_stack(((x + .5 - cx) * z / fx, (cy - .5 - y) * z / fy, -z))
    pos = local @ pose[:3, :3].T + pose[:3, 3]
    good = (z > .1) & (z < 1.8) & (support.query(pos, distance_upper_bound=.055)[0] < .055)
    choices = inv.reshape(-1, 4)[:, [[0, 2, 3], [0, 3, 1], [0, 2, 1], [1, 2, 3]]]
    ok = good[choices].all(axis=2) & (np.ptp(z[choices], axis=2) < .015)
    prefer = ok[:, :2].sum(axis=1) >= ok[:, 2:].sum(axis=1)
    ok[:, :2] &= prefer[:, None]
    ok[:, 2:] &= ~prefer[:, None]
    return pos[choices[ok]]


def _silhouette(depth, frame, mesh):
    """Only consider near-field pixels where first-hit depth runs long."""
    w, h, fx, fy, cx, cy, transform = frame
    pose = np.asarray(transform)
    stride = int(np.ceil(np.sqrt(w * h / 200000)))
    z = depth[::stride, ::stride]
    y, x = np.where((z > .1) & (z < 1.8))
    if not len(y):
        return np.empty(0, int)
    y, x = y * stride, x * stride
    local = np.column_stack(((x + .5 - cx) / fx, (cy - y - .5) / fy, -np.ones(len(y))))
    direction = local @ pose[:3, :3].T
    rays = np.column_stack((np.broadcast_to(pose[:3, 3], direction.shape), direction))
    hit = mesh.cast_rays(o3d.core.Tensor(rays.astype("f4")), nthreads=1)["t_hit"].numpy()
    return (y * w + x)[hit - depth[y, x] > .055][:8192]


def split_cells(folder, frames, support, v, faces, limit=1024):
    """Preserve the current mesh and append only corroborated measured facets."""
    mesh = detail.scene(v, faces)
    trees = detail.edge_samples(folder, frames)
    candidates, priority = [], []
    seen = set()
    for i in detail.steep_views(frames):
        w, h, *_, transform = frames[i]
        pose = np.asarray(transform)
        key = (*frames[i][:-1], pose.tobytes())
        if pose[1, 2] > -.85 or key in seen:
            continue
        seen.add(key)
        depth = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h, w) * .001
        pixels = _silhouette(depth, frames[i], mesh)
        if not len(pixels):
            continue
        p = _split(depth, pixels, frames[i], support)[:12288]
        if not len(p):
            continue
        centre = p.mean(axis=1)
        normal = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
        area = np.linalg.norm(normal, axis=1)
        normal /= np.maximum(area[:, None], 1e-12)
        supported = detail.edge_support(frames, i, centre, normal, trees, nearest=.055, radius=.14)
        clear = clear_sightlines(folder, frames, centre)
        keep = supported & clear & (area > 1.e-10)
        candidates.append(p[keep])
        priority.append(area[keep] / np.sum((centre[keep] - pose[:3, 3]) ** 2, axis=1))
    if not candidates or not any(len(c) for c in candidates):
        return v, faces
    order = np.argsort(-np.concatenate(priority), kind='stable')[:limit]
    points = np.vstack(candidates)[order]
    xyz, tri = np.unique(points.reshape(-1, 3), axis=0, return_inverse=True)
    return np.vstack((v, xyz)), np.vstack((faces, tri.reshape(-1, 3) + len(v)))
