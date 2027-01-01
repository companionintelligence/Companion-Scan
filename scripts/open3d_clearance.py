"""Check provisional sweep edges against measured free space before trimming."""

import numpy as np
import open3d_parallax as parallax
import open3d_sweep as sweep


def distances(points, observations):
    """Compare transverse free-ray distance to nearby surface samples, in metres."""
    free = np.full(len(points), np.inf)
    surface = np.full(len(points), np.inf)
    for z, mat, fx, fy, cx, cy in observations:
        h, w = z.shape
        local = (points - mat[:3, 3]) @ mat[:3, :3]
        depth = -local[:, 2]
        x = cx + fx * local[:, 0] / np.maximum(depth, .1)
        y = cy - fy * local[:, 1] / np.maximum(depth, .1)
        i = np.flatnonzero((depth > .1) & (x >= 0) & (x < w) & (y >= 0) & (y < h))
        if not len(i):
            continue
        u, v = x[i].astype(int), y[i].astype(int)
        dz = z[v, u] - depth[i]
        offset = np.hypot((x[i] - u - .5) / fx, (y[i] - v - .5) / fy) * depth[i]
        passing = dz > .055
        free[i[passing]] = np.minimum(free[i[passing]], offset[passing])
        near = (z[v, u] > .1) & (np.abs(dz) < .004)
        surface[i[near]] = np.minimum(surface[i[near]], np.hypot(dz[near], offset[near]))
    return free, surface


def required_by_capture(groups, v, f, retained, pending):
    """Restore the front layer if the next hit would be missing or less accurate.

    Test against the joint cut. A pair of disputed facets must never serve
    as one another's backstop. Only rays crossing the cut need a second cast.
    """
    from open3d_detail import scene

    proposed = scene(*sweep.extend(v, f, retained))
    removed = scene(pending.reshape(-1, 3), np.arange(pending.size // 3).reshape(-1, 3))
    restore = np.zeros(len(pending), bool)
    for path, frames in groups:
        for rays, z in sweep.rays(path, frames):
            hit, ids = sweep.cast(removed, rays)
            i = np.flatnonzero(np.isfinite(hit))
            if not len(i):
                continue
            after, _ = sweep.cast(proposed, rays[i])
            before = hit[i]
            old, new = np.abs(before - z[i]), np.abs(after - z[i])
            worse = (~np.isfinite(after) | ((old <= .05) & (new > .05))
                     | ((old <= .10) & (new > .10)))
            restore[ids[i[(after > before) & worse]]] = True
    return restore


def trim(groups, proposal, start, end, max_faces, support, observations):
    """Leave all pre-sweep geometry and all newer measured additions intact."""
    v, f = proposal
    if not (0 <= start < end <= len(f) and end - start <= 65536) or len(f) >= max_faces:
        return proposal
    if not observations or sum(z.size for z, *_ in observations) > 21000000:
        return proposal
    pieces = v[f[start:end]]
    probes = np.concatenate((pieces, pieces.mean(1, keepdims=True)), axis=1)
    _, through = parallax._votes(probes.reshape(-1, 3), observations)
    uncertain = through.reshape(-1, 4).max(1) >= 2
    if not 0 < uncertain.sum() <= 24576:
        return proposal
    cells = parallax._quarter(parallax._quarter(pieces[uncertain]))
    centres = cells.mean(1)
    _, conflicts = parallax._votes(centres, observations)
    candidates = np.flatnonzero(conflicts >= 2)
    if not 0 < len(candidates) <= 131072:
        return proposal
    free, measured = distances(centres[candidates], observations)
    # Test a wider set than we remove. A marginal edge cannot be the sole
    # background for an adjacent cut. Rays are sampled at both recorded
    # camera origins and halfway towards the centre of the walk.
    disputed = np.zeros(len(cells), bool)
    disputed[candidates] = measured > 1.25 * free
    if not 0 < disputed.sum() <= 32768:
        return proposal
    origins = np.unique([pose[:3, 3] for _, pose, *_ in observations], axis=0)
    mid = origins.mean(0)
    stable = np.vstack((f[:start], f[start:end][~uncertain], f[end:]))
    backstop = parallax.protected_edges(v, stable, cells[disputed], cells[~disputed],
                                        np.vstack((origins, .5 * (origins + mid))))
    cut = np.zeros(len(cells), bool)
    # With no nearby surface evidence the boundary is unknown. Otherwise
    # require the passing sightline to be three times closer to the centre.
    cut[candidates] = np.isfinite(measured) & (measured > 3 * free)
    cut[disputed] &= ~backstop
    if not cut.any():
        return proposal
    cut[cut] = ~required_by_capture(groups, v, stable, cells[~cut], cells[cut])
    if not cut.any():
        return proposal
    # Emit only changed parents. Newly created midpoints still need the
    # same registered colour/depth support as every other return vertex.
    children = np.flatnonzero(np.repeat(cut.reshape(-1, 16).any(1), 16) & ~cut)
    parents = np.flatnonzero(uncertain)[children // 16]
    touched = uncertain.copy()
    touched[uncertain] = cut.reshape(-1, 16).any(1)
    if len(f) - touched.sum() + len(children) > max_faces:
        return proposal
    if len(children):
        ok = parallax.supported_faces(cells[children], support, groups[:2])
        # Keep the whole triangle when a new corner lacks support.
        touched[parents[~ok]] = False
    if not touched.any():
        return proposal

    def remaining():
        return np.vstack((f[:start], f[start:end][~touched], f[end:]))

    # Rounding a midpoint to float32 can open a crack along an otherwise
    # retained edge. Recast the original parents against the actual split
    # mesh, including all unchanged neighbours, before committing the cut.
    restore = required_by_capture(groups, v, remaining(), cells[children[touched[parents]]], pieces[touched])
    touched[touched] = ~restore
    if not touched.any():
        return proposal
    points, faces = sweep.extend(v, remaining(), cells[children[touched[parents]]])
    return (points, faces) if len(points) <= 750000 else proposal
