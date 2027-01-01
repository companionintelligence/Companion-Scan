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


def outside_edge(points, observations):
    """Check whether a free ray separates the probe from its local surface.

    A nearby free ray on the *other* side of the probe is not evidence
    against it. Estimate the occupied side from measured endpoints in a
    2 mm Gaussian neighbourhood. Compare the actual 3D closest approach
    of each passing ray, including rays at oblique incidence.
    """
    nearest = np.full(len(points), np.inf)
    occupied = np.zeros_like(points, dtype=float)
    passing = []
    for z, mat, fx, fy, cx, cy in observations:
        delta = points - mat[:3, 3]
        local = delta @ mat[:3, :3]
        d = -local[:, 2]
        x = cx + fx * local[:, 0] / np.maximum(d, .1)
        y = cy - fy * local[:, 1] / np.maximum(d, .1)
        ids = np.flatnonzero((d > .1) & (x >= 0) & (x < z.shape[1]) & (y >= 0) & (y < z.shape[0]))
        if not len(ids):
            continue
        u, v = x[ids].astype(int), y[ids].astype(int)
        ray = np.column_stack(((u + .5 - cx) / fx, (cy - v - .5) / fy, -np.ones(len(u)))) @ mat[:3, :3].T
        depth = z[v, u]
        same = (depth > .1) & (np.abs(depth - d[ids]) < .010)
        i = ids[same]
        offset = ray[same] * depth[same, None] - delta[i]
        r2 = np.sum(offset * offset, axis=1)
        nearest[i] = np.minimum(nearest[i], np.sqrt(r2))
        occupied[i] += offset * np.exp(-.5 * r2 / .002**2)[:, None]
        clear = depth - d[ids] > .055
        j = ids[clear]
        r = ray[clear]
        t = np.sum(r * delta[j], axis=1) / np.sum(r * r, axis=1)
        passing.append((j, t[:, None] * r - delta[j]))

    direction = occupied / np.maximum(np.linalg.norm(occupied, axis=1, keepdims=True), 1e-9)
    outside = np.zeros(len(points), bool)
    for i, offset in passing:
        separation = np.linalg.norm(offset, axis=1)
        between = np.sum(offset * direction[i], axis=1) > .30 * separation
        outside[i] |= between & (separation < nearest[i])
    return outside


def required_by_capture(groups, v, f, retained, pending):
    """Restore the front layer if the next hit would be missing or less accurate.

    Test against the joint cut. A pair of disputed facets must never serve
    as one another's backstop. Only rays crossing the cut need a second cast.
    """
    from open3d_detail import scene

    proposed = scene(*sweep.extend(v, f, retained))
    removed = scene(pending.reshape(-1, 3), np.arange(pending.size // 3).reshape(-1, 3))
    restore = np.zeros(len(pending), bool)
    bounds = sweep.patch_bounds(pending)
    for path, frames in groups:
        for rays, z in sweep.rays(path, frames, bounds=bounds):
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
    # require the passing sightline to be within 40% of the nearest measured distance.
    cut[candidates] = np.isfinite(measured) & (measured > 2.5 * free)
    cut[disputed] &= ~backstop
    # Only consider marginal cells already protected by independent
    # witnesses and a solid backdrop. Never enlarge the disputed band.
    marginal = np.flatnonzero(disputed)
    marginal = marginal[~backstop & ~cut[marginal]]
    if len(marginal):
        cut[marginal] = outside_edge(centres[marginal], observations)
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
