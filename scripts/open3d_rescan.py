"""Bounded supplemental seam pass for registered depth-only guided rescans."""
from itertools import chain

import numpy as np
from scipy.spatial import cKDTree
import open3d_detail as detail


def rescan_depth_patch(folder, frames, target, support, points, faces, max_faces, original_folder, original):
    """Return additional measured faces, vetoing new errors on first-capture rays."""
    if not original or not 2 <= len(frames) <= 4 or len(faces) >= max_faces:
        return points, faces
    target = np.asarray(target)
    if target.shape != (3,) or not np.isfinite(target).all():
        return points, faces
    max_faces = min(max_faces, len(faces) + (750000 - len(points)) // 2)
    if max_faces - len(faces) < 2:
        return points, faces
    windows = {}
    additional = []
    for i, (w, h, fx, fy, cx, cy, pose) in enumerate(frames):
        pose = np.asarray(pose)
        if (w < 4 or h < 4 or w*h > 1048576 or min(fx, fy) <= 0 or
                not np.isfinite([fx, fy, cx, cy]).all() or pose.shape != (4, 4) or not np.isfinite(pose).all()):
            return points, faces
        depth = np.fromfile(folder / f"{i}.u16", dtype="<u2", count=w*h+1)
        if len(depth) != w*h:
            return points, faces
        depth = depth.reshape(h, w)
        # One sample per 4x4 cell at the centre. Also register each top-left corner.
        for offset in (0, 2):
            y, x = np.mgrid[offset:h:4, offset:w:4]
            z = depth[y, x] * .001
            xyz = np.stack(((x+.5-cx)*z/fx, (cy-y-.5)*z/fy, -z), axis=-1)
            xyz = xyz @ pose[:3, :3].T + pose[:3, 3]
            near = (np.linalg.norm(xyz-target, axis=-1) < .25) & (z > .1)
            if offset:
                windows[i] = y[near] - 2, x[near] - 2
            else:
                additional.append(xyz[near])
    if not 0 < sum(len(y) for y, x in windows.values()) <= 16384:
        return points, faces
    tree = cKDTree(np.vstack([support.data, *additional]))
    proposed, all_faces = detail.foreground_patches(
        folder, frames, tree, points, faces, min(max_faces, len(faces)+4096),
        windows=windows, floor_rescan=True,
    )
    added = all_faces[len(faces):] - len(points)
    if not len(added):
        return points, faces
    extra = proposed[len(points):]
    # Oblique observations resolve the sides of low objects at grazing
    # angles. Use individual measured pixels only above the floor band.
    remaining = min(4096, max_faces-len(all_faces))
    for i, (w, h, fx, fy, cx, cy, pose) in enumerate(frames):
        pose = np.asarray(pose)
        if not .5 <= pose[1, 2] <= .95 or remaining < 2:
            continue
        depth = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h, w)
        y, x = np.mgrid[:h, :w]
        z = depth * .001
        xyz = np.stack(((x+.5-cx)*z/fx, (cy-y-.5)*z/fy, -z), axis=-1)
        xyz = xyz @ pose[:3, :3].T + pose[:3, 3]
        near = (np.linalg.norm(xyz-target, axis=-1) < .18) & (xyz[:, :, 1] > target[1]+.060)
        y, x = np.nonzero(near[:-1, :-1] & (z[:-1, :-1] > .1))
        if not 0 < len(y) <= 16384:
            continue
        cells = xyz[y[:, None]+[0, 0, 1, 1], x[:, None]+[0, 1, 0, 1]]
        continuous = np.linalg.norm(cells-cells[:, :1], axis=2).max(axis=1) < .018
        continuous &= np.ptp(cells[:, :, 1], axis=1) > .0005
        cells = cells[continuous & (tree.query(cells)[0].max(axis=1) < .055)]
        if not len(cells):
            continue
        good = detail.consistent_cells(folder, frames, i, cells.mean(axis=1), np.zeros(len(cells), bool))
        cells = cells[good][:remaining//2]
        pairs = np.arange(len(cells))[:, None]*4 + [0, 2, 3, 0, 3, 1]
        added = np.vstack([added, pairs.reshape(-1, 3)+len(extra)])
        extra = np.vstack([extra, cells.reshape(-1, 3)])
        remaining -= 2*len(cells)
    # Keep occluded patches unless their projected face would be the new
    # first hit on an original measured ray, with >55 mm depth disagreement.
    original_mesh = detail.scene(points, faces)
    inputs = []
    for tensor, z in chain(detail.measured_rays(original_folder, original), detail.measured_rays(folder, frames)):
        rays = tensor.numpy()
        d = rays[:, 3:]
        offset = target - rays[:, :3]
        scale = (offset*d).sum(axis=1) / (d*d).sum(axis=1)
        near = (scale > 0) & (np.linalg.norm(offset-d*scale[:, None], axis=1) < .35)
        if near.any():
            t = detail.o3d.core.Tensor(rays[near])
            hit = original_mesh.cast_rays(t, nthreads=2)['t_hit'].numpy()
            inputs.append((t, z[near], hit))
    for _ in range(10):
        if not len(added):
            break
        patch = detail.scene(extra, added)
        keep = np.ones(len(added), dtype=bool)
        for t, z, old in inputs:
            result = patch.cast_rays(t, nthreads=2)
            hit = result['t_hit'].numpy()
            bad = (hit < old) & (np.abs(hit-z) > .055)
            keep[result['primitive_ids'].numpy()[bad]] = False
        if keep.all():
            used, indices = np.unique(extra[added.ravel()], axis=0, return_inverse=True)
            return np.vstack([points, used]), np.vstack([faces, indices.reshape(-1, 3)+len(points)])
        added = added[keep]
    return points, faces
