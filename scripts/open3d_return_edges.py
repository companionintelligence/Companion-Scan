"""Cover narrow, locally measured silhouettes missed by a coarse return sweep."""

import numpy as np
import open3d as o3d
import open3d_detail as detail
from open3d_ceiling import clear_sightlines
from scipy.ndimage import maximum_filter
from scipy.spatial import cKDTree


def _edge_candidates(mesh, folder, i, frame, *, limit=1.8, margin=1):
    w, h, fx, fy, cx, cy, transform = frame
    pose = np.asarray(transform)
    d = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h, w) * 0.001
    edge = (maximum_filter(d, 3) - d > 0.06) & (d > 0.12) & (d < limit)
    if not edge.any():
        return
    y, x = np.where((maximum_filter(edge, 2 * margin + 1)) & (d > 0.1) & (d < limit))
    if not 0 < len(y) <= 65536:
        return
    directions = (
        np.column_stack(((x + 0.5 - cx) / fx, (cy - y - 0.5) / fy, -np.ones(len(y)))) @ pose[:3, :3].T
    )
    rays = np.column_stack((np.broadcast_to(pose[:3, 3], directions.shape), directions))
    hit = mesh.cast_rays(o3d.core.Tensor(rays.astype("f4")), nthreads=1)["t_hit"].numpy()
    residual = np.zeros_like(d, bool)
    residual[y, x] = hit - d[y, x] > 0.055
    mask = edge & maximum_filter(residual, 2 * margin + 1)
    y, x = np.nonzero(mask[1:-1, 1:-1])
    if not 0 < len(y) <= 16384:
        return
    u = x[:, None] + [1, 0, 2, 1, 1]
    t = y[:, None] + [1, 1, 1, 0, 2]
    z = d[t, u]
    local = np.stack(((u + 0.5 - cx) * z / fx, (cy - t - 0.5) * z / fy, -z), axis=-1)
    pts = local @ pose[:3, :3].T + pose[:3, 3]
    vectors = pts[:, 1:] - pts[:, :1]
    lengths = np.linalg.norm(vectors, axis=2)
    keep = (np.minimum(lengths[:, ::2], lengths[:, 1::2]) < 0.02).all(axis=1)
    axes = np.where((lengths[:, ::2] < lengths[:, 1::2])[:, :, None], -vectors[:, ::2], vectors[:, 1::2])
    normal = np.cross(axes[:, 0], axes[:, 1])
    scale = np.linalg.norm(normal, axis=1)
    keep &= scale > 1.0e-9
    return pts[keep, 0], axes[keep], normal[keep] / scale[keep, None]


def edge_batch(mesh, folder, frames, primary, original, followup, supplement, *, limit=1.8, margin=1):
    trees = detail.edge_samples(folder, frames)
    for i, frame in enumerate(frames):
        proposal = _edge_candidates(mesh, folder, i, frame, limit=limit, margin=margin)
        if proposal is None:
            continue
        centre, axes, normals = proposal
        ok = detail.edge_support(frames, i, centre, normals, trees, nearest=0.055, radius=0.16)
        if ok.any():
            ok[ok] = clear_sightlines(primary, original, centre[ok])
        if ok.any():
            ok[ok] = clear_sightlines(followup, supplement, centre[ok])
        if ok.any():
            yield centre[ok], axes[ok]


def return_edges(
    vertices,
    faces,
    arc_folder,
    arc_frames,
    primary_folder,
    primary_frames,
    followup_folder,
    followup_frames,
    conflicts,
    observed,
    limit=16384,
    *,
    radius=0.70,
    gate=0.012,
    region=0.10,
):
    """Restore bounded edge pixels near multi-view conflicts, respecting both budgets.

    conflicts and observed contain first-hit-disagreement points in world coordinates.
    Suppress even corroborated proposals if any other camera sees through the centre.
    """
    budget = min(limit // 2, (750000 - len(vertices)) // 4, (500000 - len(faces)) // 2)
    if budget <= 0 or not len(conflicts) or not len(observed):
        return vertices, faces
    focus = cKDTree(conflicts)
    samples = cKDTree(observed)
    mesh = detail.scene(vertices, faces)
    groups = [(followup_folder, followup_frames), (arc_folder, arc_frames)]
    pieces = []
    for folder, frames in groups:
        for centre, axes in edge_batch(
            mesh, folder, frames, primary_folder, primary_frames, followup_folder, followup_frames
        ):
            if budget <= 0:
                break
            keep = (focus.query(centre)[0] < region) & (samples.query(centre)[0] < gate)
            if keep.any():
                keep[keep] = clear_sightlines(arc_folder, arc_frames, centre[keep])
            if not keep.any():
                continue
            delta = radius * np.array([[-1, -1], [-1, 1], [1, 1], [1, -1]])
            corners = centre[keep][:budget, None] + delta @ axes[keep][:budget]
            pieces.append(corners)
            budget -= len(corners)
    if not pieces:
        return vertices, faces
    extra = np.vstack(pieces)
    pairs = np.arange(len(extra))[:, None] * 4 + [0, 1, 2, 0, 2, 3]
    return np.vstack((vertices, extra.reshape(-1, 3))), np.vstack(
        (faces, pairs.reshape(-1, 3) + len(vertices))
    )
