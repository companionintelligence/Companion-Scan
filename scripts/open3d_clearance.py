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


def _validation_mesh(v, f, retained):
    """Build one temporary depth-check mesh without welding its corners."""
    corners = retained.reshape(-1, 3).astype('f4', copy=False)
    # The transient scene needs only the depth. Preserve float32 geometry
    # and facet order, including the established representative for ±0.
    # Keep the original path for larger buffers. The final mesh still
    # goes through extend(), retaining the same shared vertex ids.
    if len(corners) > 1048576 or np.any((corners == 0) & np.signbit(corners)):
        return sweep.extend(v, f, retained)
    ids = np.arange(len(v), len(v) + len(corners), dtype='u4').reshape(-1, 3)
    return np.vstack((v, corners)), np.vstack((f, ids))


def _probe_batches(eyes, points):
    """Bound temporary storage while checking every position along the walk."""
    for i in range(0, len(eyes), 8):
        origin = eyes[i:i + 8, None, None, :]
        rays = np.empty((len(origin), *points.shape[:2], 6), 'f4')
        rays[..., :3] = origin
        np.subtract(points, origin, out=rays[..., 3:])
        yield rays


def required_by_capture(groups, v, f, retained, pending, *, cut_checks=None, cross_checks=None):
    """Restore the front layer if the next hit would be missing or less accurate.

    Test against the joint cut. A pair of disputed facets must never serve
    as one another's backstop. Only rays crossing the cut need a second cast.
    """
    from open3d_detail import scene

    proposed = scene(*_validation_mesh(v, f, retained))
    removed = scene(pending.reshape(-1, 3), np.arange(pending.size // 3).reshape(-1, 3))
    restore = np.zeros(len(pending), bool)
    bounds = sweep.patch_bounds(pending)
    if cut_checks is not None:
        # In addition to the seven parent probes, require a positive
        # hit inside each actual cut from every tested position.
        interior, eyes = cut_checks
        for rays in _probe_batches(eyes, interior):
            depth, _ = sweep.cast(proposed, rays)
            restore |= ~((depth > 0) & np.isfinite(depth)).all(axis=(0, 2))
        if cross_checks is not None:
            # Wider, variable cuts need lateral probes as well. An
            # any-hit query with a positive near limit is enough here.
            from open3d_detail import RAY_THREADS
            import open3d as o3d

            indexes, points = cross_checks
            if len(points):
                for rays in _probe_batches(eyes, points):
                    hit = proposed.test_occlusions(o3d.core.Tensor.from_numpy(rays),
                                                   tnear=1e-8, nthreads=RAY_THREADS).numpy()
                    restore[indexes] |= ~hit.all(axis=(0, 2))
    for path, frames in groups:
        for rays, z in sweep.rays(path, frames, bounds=bounds, all_views=cut_checks is not None):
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


def trim(groups, proposal, start, end, max_faces, support, observations, *, alternatives=None):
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
    # More permissive *virtual* probes require six separately measured
    # camera locations to see through the foreground. Never relax the
    # actual depth checks, even for these cells.
    strong = conflicts[disputed] >= 6
    consensus = [] if alternatives is not None and strong.any() else None
    backstop = parallax.protected_edges(v, stable, cells[disputed], cells[~disputed],
                                        np.vstack((origins, .5 * (origins + mid))),
                                        consensus=consensus)
    extra = np.zeros_like(backstop)
    if consensus:
        extra = backstop & strong & ~consensus[0]
        backstop = backstop & ~extra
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
    if (cut[disputed] & extra).any():
        # Validate both cuts independently. Let the strict cut seed
        # downstream triangulation to retain the original silhouettes.
        extra_cut = cut.copy()
        cut[disputed] &= ~extra
        extended, kept = _apply(groups, proposal, start, end, max_faces, support, uncertain, cells, extra_cut)
        if extended is not proposal:
            # Keep the pre-split corner witnesses in the same order as
            # remaining(). No appended triangles are eligible for clipping.
            witnessed = through.reshape(-1, 4)[kept, :3] >= 3
            alternatives.append((extended, witnessed))
    if not cut.any():
        return proposal
    return _apply(groups, proposal, start, end, max_faces, support, uncertain, cells, cut)[0]


def _apply(groups, proposal, start, end, max_faces, support, uncertain, cells, cut):
    v, f = proposal
    pieces = v[f[start:end]]
    stable = np.vstack((f[:start], f[start:end][~uncertain], f[end:]))
    cut[cut] = ~required_by_capture(groups, v, stable, cells[~cut], cells[cut])
    if not cut.any():
        return proposal, None
    # Emit only changed parents. Newly created midpoints still need the
    # same registered colour/depth support as every other return vertex.
    children = np.flatnonzero(np.repeat(cut.reshape(-1, 16).any(1), 16) & ~cut)
    parents = np.flatnonzero(uncertain)[children // 16]
    touched = uncertain.copy()
    touched[uncertain] = cut.reshape(-1, 16).any(1)
    if len(f) - touched.sum() + len(children) > max_faces:
        return proposal, None
    if len(children):
        ok = parallax.supported_faces(cells[children], support, groups[:2])
        # Keep the whole triangle when a new corner lacks support.
        touched[parents[~ok]] = False
    if not touched.any():
        return proposal, None

    def remaining():
        return np.vstack((f[:start], f[start:end][~touched], f[end:]))

    # Rounding a midpoint to float32 can open a crack along an otherwise
    # retained edge. Recast the original parents against the actual split
    # mesh, including all unchanged neighbours, before committing the cut.
    restore = required_by_capture(groups, v, remaining(), cells[children[touched[parents]]], pieces[touched])
    touched[touched] = ~restore
    if not touched.any():
        return proposal, None
    points, faces = sweep.extend(v, remaining(), cells[children[touched[parents]]])
    if len(points) > 750000:
        return proposal, None
    # remaining() preserves the order of the untouched sweep parents.
    return (points, faces), ~touched


def transfer_edges(base, extended, repaired, max_faces):
    """Carry only appended measured edges across a provisional mesh exchange."""
    v, f = extended
    points, faces = repaired
    if len(faces) <= len(base[1]) or len(faces) - len(base[1]) + len(f) > max_faces:
        return repaired
    # seal_gaps, revisit and stitch_edges append disjoint vertex blocks.
    # Refuse a future implementation that edits or welds the prefix.
    if (len(v) + len(points) - len(base[0]) > 750000
            or not np.array_equal(points[:len(base[0])], base[0])
            or not np.array_equal(faces[:len(base[1])], base[1])):
        return repaired
    tail = faces[len(base[1]):]
    if tail.min() < len(base[0]) or tail.max() >= len(points):
        return repaired
    return (np.vstack((v, points[len(base[0]):])),
            np.vstack((f, tail - len(base[0]) + len(v))))


def _cut_line(triangles, cut, widths):
    """Clip a fraction along the two crossing edges, keeping winding and the main surface."""
    # Rotate the lone corner to A. If A is kept, the result is one
    # triangle. If it is cut away, the remaining quadrilateral needs two.
    single = cut.sum(1) == 2
    first = np.argmax(cut ^ single[:, None], axis=1)
    idx = np.arange(len(first))
    a, b, c = (triangles[idx, (first + j) % 3] for j in range(3))
    fraction = np.where(single, 1 - widths, widths)[:, None]
    x = a + (b - a) * fraction
    y = a + (c - a) * fraction
    return single, a, b, c, x, y


def _corner_splits(triangles, cut, widths=.25):
    single, a, b, c, x, y = _cut_line(triangles, cut, widths)
    main = np.where(single[:, None, None], np.stack((a, x, y), 1), np.stack((x, b, c), 1))
    parts = np.stack((main, np.stack((x, c, y), 1)), 1).astype('f4')
    use = np.column_stack((np.ones(len(cut), bool), ~single))
    return parts, use


def _interior_views(origins):
    center = origins.mean(0)
    return np.vstack((origins, .5 * (origins + center), center))


def _backed_corners(v, stable, triangles, origins, *, complete=None):
    """Veto exposed edges from the measured walk and its interior."""
    from open3d_detail import scene, RAY_THREADS
    import open3d as o3d

    veto = np.ones(len(triangles), bool)
    path = _interior_views(origins)
    if not len(stable) or not np.isfinite(path).all():
        return ~veto
    mesh = scene(v, stable)
    distance = mesh.compute_distance(o3d.core.Tensor(path.astype('f4')), nthreads=RAY_THREADS).numpy()
    if not (np.isfinite(distance) & (distance > .001)).all():
        return ~veto
    mid = (triangles + np.roll(triangles, -1, axis=1)) * .5
    probes = np.concatenate((triangles, triangles.mean(1, keepdims=True), mid), axis=1)
    unique, reverse = np.unique(probes.reshape(-1, 3), axis=0, return_inverse=True)
    # A whole missing facet vetoes the cut from any direction. Allow at
    # most two partial misses here. Check the cut itself separately.
    missed = parallax._backdrop_misses(mesh, unique, reverse, path, veto_by_face=veto, max_partial=2)
    if complete is not None:
        # Even one partial miss bars further movement. A vetoed parent
        # may have left the active set early, so never count it as clear.
        complete[:] = ~veto & ~missed[reverse.reshape(-1, 7)].any(1)
    return ~veto


def _section(faces, mask):
    """Return the two ends of the median from the cut side to the kept side."""
    front = (faces * mask[..., None]).sum(1) / mask.sum(1)[:, None]
    back = (faces * ~mask[..., None]).sum(1) / (~mask).sum(1)[:, None]
    return front, back - front


def _adaptive_tips(triangles, clearance, observations):
    """Bound median displacement by two thirds of the sampled clearance.

    This is a centreline estimate. In a thin triangle, lateral displacement
    may be larger. Verify both flanks and the actual depth image separately.
    """
    mask = np.isfinite(clearance) & (clearance >= .001)
    ids = np.flatnonzero(mask.any(1) & ~mask.all(1))
    if not 0 < len(ids) <= 8192:
        return ids[:0], mask, np.empty(0)
    selected = mask[ids]
    front, delta = _section(triangles[ids], selected)
    radius = np.where(selected, clearance[ids], np.inf).min(1)
    length = np.linalg.norm(delta, axis=1)
    widths = np.minimum(1 / 3, radius / np.maximum(length, 1e-7) * (2 / 3))
    # Require a second free-space measurement inside the proposed
    # strip, with at least a millimetre to the nearest depth sample.
    free, measured = distances(front + (widths[:, None] * (1 / 3)) * delta, observations)
    ok = (length > 1e-7) & np.isfinite(measured) & (measured > .001) & (measured > 1.25 * free)
    return ids[ok], mask, widths[ok]


def _rim_evidence(points, observations, *, minimum=.001, directional=False):
    """Require independent through views and a closer passing ray than surface."""
    _, through = parallax._votes(points, observations)
    valid = through >= 3
    if valid.any():
        free, surface = distances(points[valid], observations)
        valid[valid] = np.isfinite(surface) & (surface > minimum) & (surface > 1.25 * free)
    if directional and valid.any():
        valid[valid] = outside_edge(points[valid], observations)
    return valid


def _fine_tips(triangles, clearance, observations, previous):
    """Fit small silhouettes only where a ray separates the edge from its support."""
    ids, mask, widths = previous
    selected = np.isfinite(clearance) & (clearance >= .0005)
    selected[ids] = False
    pending = np.flatnonzero(selected.any(1) & ~selected.all(1))
    if not 0 < len(pending) <= 8192:
        return previous
    cut = selected[pending]
    front, delta = _section(triangles[pending], cut)
    length = np.linalg.norm(delta, axis=1)
    radius = np.where(cut, clearance[pending], np.inf).min(1)
    # Limit each median to one local sample radius and a quarter of
    # the parent. The two flanks still go through the full capture veto.
    amount = np.minimum(.25, radius / np.maximum(length, 1e-7))
    probe = front + delta * (amount[:, None] / 3)
    ok = (length > 1e-7) & _rim_evidence(probe, observations, minimum=.0005, directional=True)
    additions = pending[ok]
    if not len(additions):
        return previous
    combined = mask.copy()
    combined[additions] = cut[ok]
    return np.r_[ids, additions], combined, np.r_[widths, amount[ok]]


def _lateral_probes(faces, mask, widths):
    """Probe both flanks and the middle of each adaptive cut."""
    edge, a, b, c, x, y = _cut_line(faces, mask, widths)
    left = np.where(edge[:, None], b, a)
    right = np.where(edge[:, None], c, a)
    return np.stack([((1 - k) * left + k * right) * (1 - t) + ((1 - k) * x + k * y) * t
                     for k in (.2, .5, .8) for t in (.2, .6, .9)], axis=1)


def _extensions(faces, mask, widths, observations):
    """Move at most one more cut width, never beyond the midpoint."""
    widened = np.minimum(2 * widths, .5)
    front, delta = _section(faces, mask)
    probes = front + delta * (.5 * widened[:, None])
    free, measured = distances(probes, observations)
    _, through = parallax._votes(probes, observations)
    # The original tip and its interior already passed. Require fresh
    # spatial evidence at the midpoint of the proposed wider strip.
    valid = ((through >= 3) & np.isfinite(measured) & (measured >= .001)
             & (measured > 1.25 * free) & (widened > widths))
    return valid, widened


def _refine_widths(faces, mask, widths, observations):
    """Choose one bounded proposal per fully backed cut before the joint veto."""
    valid, proposed = _extensions(faces, mask, widths, observations)
    if len(observations) < 3:
        return valid, proposed
    front, delta = _section(faces, mask)
    # If doubling fails, try a shorter step with its own midpoint
    # evidence. Only the originally confirmed cuts can move farther.
    for candidates, limit, factor, fraction, directional in (
        (~valid, .5, 1.5, .5, False),
        (valid.copy(), 2 / 3, 3., 2 / 3, True),
    ):
        ids = np.flatnonzero(candidates)
        if not len(ids):
            continue
        amount = np.minimum(limit, widths[ids] * factor)
        probe = front[ids] + delta[ids] * (amount[:, None] * fraction)
        ok = _rim_evidence(probe, observations, directional=directional)
        proposed[ids[ok]] = amount[ok]
        valid[ids[ok]] = True
    return valid, proposed


def _extend_backed(groups, v, stable, pieces, use, faces, mask, widths, complete,
                   support, observations, origins):
    """Try wider cuts together, keeping the previous split on every veto."""
    candidates = np.flatnonzero(complete)
    if not len(candidates):
        return
    eligible, proposed = _refine_widths(faces[candidates], mask[candidates], widths[candidates], observations)
    ids = candidates[eligible]
    if not len(ids):
        return
    eyes = _interior_views(origins)
    # Bound the additional work independently of the main trimming pass.
    if len(ids) * len(eyes) * 41 > 2_000_000:
        return
    enlarged = proposed[eligible]
    replacement, active = _corner_splits(faces[ids], mask[ids], enlarged)
    valid = np.ones_like(active)
    valid[active] = parallax.supported_faces(replacement[active], support, groups[:2])
    ok = valid.all(1)
    if not ok.any():
        return
    ids = ids[ok]
    enlarged = enlarged[ok]
    trial = pieces.copy()
    trial[ids] = replacement[ok]
    # Sample the whole strip, including the flanks of the original
    # cut. Probing only the new boundary can miss an opening in between.
    front, delta = _section(faces[ids], mask[ids])
    steps = np.linspace(.05, 1., 20)
    probes = front[:, None] + delta[:, None] * (enlarged[:, None, None] * steps[None, :, None])
    checks = np.concatenate((probes,
                             _lateral_probes(faces[ids], mask[ids], widths[ids]),
                             _lateral_probes(faces[ids], mask[ids], enlarged)), axis=1)
    # Keep all three original median tests, even when the new spacing
    # no longer lands on them. The 38 extra probes only need a positive hit.
    prior = np.stack([front + delta * (widths[ids, None] * t) for t in (.60, .72, .90)], axis=1)
    veto = required_by_capture(groups, v, stable, trial[use], faces[ids], cut_checks=(prior, eyes),
                               cross_checks=(np.ones(len(ids), bool), checks))
    pieces[ids[~veto]] = trial[ids[~veto]]


def _background_cells(mesh, view):
    """Return measured pixel centres with two same-surface tangent vectors.

    Work on the farther side of a depth break. A nearer mesh hit may be a
    provisional occluder, so the measured back layer is useful even there.
    """
    from scipy.ndimage import minimum_filter

    depth, pose, fx, fy, cx, cy = view
    nearest = minimum_filter(np.where(depth > .1, depth, np.inf), size=3)
    interior = (depth <= 6.) & (depth > nearest + .055)
    interior[[0, -1], :] = False
    interior[:, [0, -1]] = False
    if np.count_nonzero(interior) > 65536:
        return None
    y, x = np.nonzero(interior)
    if not len(x):
        return np.empty((0, 3, 3))
    origin = pose[:3, 3]
    directions = np.column_stack(((x + .5 - cx) / fx, (cy - y - .5) / fy, -np.ones(len(x)))) @ pose[:3, :3].T
    hit, _ = sweep.cast(mesh, np.column_stack((np.broadcast_to(origin, directions.shape), directions)))
    missing = np.abs(hit - depth[y, x]) > .055
    y, x = y[missing], x[missing]

    def point(u, v):
        z = depth[v, u]
        local = np.column_stack(((u + .5 - cx) * z / fx, (cy - v - .5) * z / fy, -z))
        return local @ pose[:3, :3].T + origin

    p = point(x, y)
    axes = []
    for dx, dy in ((1, 0), (0, 1)):
        forward = point(x + dx, y + dy) - p
        backward = p - point(x - dx, y - dy)
        nearer = np.linalg.norm(forward, axis=1) <= np.linalg.norm(backward, axis=1)
        axes.append(np.where(nearer[:, None], forward, backward))
    u, v = axes
    cross = np.cross(u, v)
    area = np.linalg.norm(cross, axis=1)
    facing = np.abs(np.sum(cross * (p - origin), axis=1))
    valid = ((np.maximum(np.linalg.norm(u, axis=1), np.linalg.norm(v, axis=1)) < .015)
             & (area > 1e-8) & (facing > .4 * area * np.linalg.norm(p - origin, axis=1)))
    return np.stack((p, u, v), axis=1)[valid]


def _background_visibility(mesh, points, observations):
    """Require an existing back-layer witness and preserve foreground occlusions."""
    visible = np.zeros(len(points), bool)
    safe = np.ones(len(points), bool)
    for depth, pose, fx, fy, cx, cy in observations:
        origin = pose[:3, 3]
        local = (points - origin) @ pose[:3, :3]
        d = -local[:, 2]
        x = cx + local[:, 0] * fx / np.maximum(d, .1)
        y = cy - local[:, 1] * fy / np.maximum(d, .1)
        k = np.flatnonzero((x >= 0) & (y >= 0) & (d > .1) & (x < depth.shape[1]) & (y < depth.shape[0]))
        if not len(k):
            continue
        measured = depth[y[k].astype(int), x[k].astype(int)]
        directions = points[k] - origin
        hit, _ = sweep.cast(mesh, np.column_stack((np.broadcast_to(origin, directions.shape), directions)))
        matches = np.abs(measured - hit * d[k]) <= .055
        visible[k] |= (np.abs(measured - d[k]) < .015) & matches
        safe[k] &= ~((measured > .1) & (measured < d[k] - .055) & ~matches)
    return safe, visible


def _recover_background(groups, proposal, max_faces, support, observations):
    """Add only independently observed subpixel fragments before testing a cut."""
    import open3d as o3d
    from open3d_detail import scene, RAY_THREADS
    from open3d_occlusion import _clip_supported

    v, f = proposal
    budget = min(8192, max_faces - len(f))
    if (not groups or budget < 2 or not 4 <= len(observations) <= 96
            or sum(z.size for z, *_ in observations) > 21000000):
        return proposal
    mesh = scene(v, f)
    samples, count = [], 0
    for view in observations:
        cells = _background_cells(mesh, view)
        if cells is None or count + len(cells) > 65536:
            return proposal
        if len(cells):
            samples.append(cells)
            count += len(cells)
    if not samples:
        return proposal
    cells = np.concatenate(samples)
    centres = cells[:, 0]
    agree, through = parallax._votes(centres, observations)
    distance = mesh.compute_distance(o3d.core.Tensor(centres.astype('f4')), nthreads=RAY_THREADS).numpy()
    # Avoid coplanar duplicates and free-floating islands far from the mesh.
    cells = cells[(agree >= 4) & (through == 0) & (distance > .005) & (distance < .025)]
    if not 0 < len(cells) <= 8192:
        return proposal
    safe, visible = _background_visibility(mesh, cells[:, 0], observations)
    cells = cells[safe & visible]
    if not len(cells):
        return proposal
    p, u, w = cells.transpose(1, 0, 2)
    offsets = np.stack((u + w, u - w, -u - w, -u + w), axis=1)
    # Cover the central half pixel, checking an additional perimeter
    # beyond it so a grazing foreground edge also vetoes the fragment.
    perimeter = p[:, None] + .32 * offsets
    safe, _ = _background_visibility(mesh, perimeter.reshape(-1, 3), observations)
    keep = safe.reshape(-1, 4).all(1)
    if not keep.any() or 2 * keep.sum() > budget:
        return proposal
    corners = p[keep, None] + .25 * offsets[keep]
    triangles = corners[:, [[0, 1, 2], [0, 2, 3]]].reshape(-1, 3, 3).astype('f4')
    patches = _clip_supported(mesh, triangles, groups, support, p[keep], extension=True)
    if patches is None or not len(patches) or len(v) + 3 * len(patches) > 750000:
        return proposal
    return sweep.extend(v, f, patches)


def _inset_edges(groups, proposal, start, witnessed, support, observations, origins):
    """Recheck retained sweep edges whose midpoints project into open space."""
    # This pass must run the captured-depth guard. Never accept a cut
    # solely on virtual probes when no original input is available.
    if not groups:
        return proposal
    v, f = proposal
    # Require an independent through vote at an endpoint before probing
    # along an edge. Only untouched sweep parents are in this index range.
    parent, apex = np.where(np.roll(witnessed, 1, axis=1) | np.roll(witnessed, 2, axis=1))
    if not 0 < len(parent) <= 32768:
        return proposal
    a, b, c = (v[f[start + parent, (apex + j) % 3]] for j in range(3))
    # Resolve the midpoint first. Sample the two ends and both flanks
    # only for edges where at least three different camera positions
    # have already seen through the centre.
    mid = _rim_evidence((b.astype(float) + c) / 2, observations, minimum=.0005)
    candidates = np.flatnonzero(mid)
    if not 0 < len(candidates) <= 8192:
        return proposal
    ends = b[candidates]
    t = np.array([0., .2, .8, 1.])
    probes = ends[:, None] + (c[candidates] - ends)[:, None] * t[None, :, None]
    votes = _rim_evidence(probes.reshape(-1, 3), observations, minimum=.0005).reshape(-1, 4).sum(1)
    # Two additional witnesses along the rim, one proposal per face.
    # Stable order makes ties deterministic.
    matches = np.flatnonzero(votes >= 2)
    if not len(matches):
        return proposal
    ranked = candidates[matches[np.argsort(-votes[matches], kind='stable')]]
    chosen = ranked[np.unique(parent[ranked], return_index=True)[1]]
    if len(chosen) > 2048:
        return proposal
    edge = np.stack((b[chosen], c[chosen]), axis=1)
    tip = a[chosen]
    # Keep the opposite vertex and winding in every candidate.
    inset = edge + (tip[:, None] - edge) / 8
    ok = _rim_evidence((edge.mean(1) + inset.mean(1)) * .5, observations, minimum=.0005)
    if len(observations) >= 3 and not ok.all():
        # The midpoint can hit a different depth pixel at a subpixel
        # boundary. Require both the centre of the wider strip and its
        # new rim to be independently clear before trying it. Keep the
        # short inset whenever available, never retry a vetoed cut.
        candidates = np.flatnonzero(~ok)
        deeper = edge[candidates] + (tip[candidates, None] - edge[candidates]) / 4
        clear = _rim_evidence(inset[candidates].mean(1), observations, minimum=.0005)
        if clear.any():
            clear[clear] = _rim_evidence(deeper[clear].mean(1), observations,
                                         minimum=.0005, directional=True)
            inset[candidates[clear]] = deeper[clear]
            ok[candidates[clear]] = True
    trial = np.stack((tip, inset[:, 0], inset[:, 1]), axis=1)
    if not ok.any():
        return proposal
    ids = start + parent[chosen]
    eyes = _interior_views(origins)
    if ok.sum() * len(eyes) * 20 > 2_000_000:
        return proposal
    stable = np.ones(len(f), bool)
    stable[ids[ok]] = False
    ok[ok] = _backed_corners(v, f[stable], v[f[ids[ok]]], origins)
    if ok.any():
        ok[ok] = parallax.supported_faces(trial[ok], support, groups[:2])
    if not ok.any() or len(v) + 3 * ok.sum() > 750000:
        return proposal
    # Probe the entire strip on both sides of its midpoint and near the tips.
    ids, trial, edge, inset = (part[ok] for part in (ids, trial, edge, inset))
    probes = np.stack([((1 - u) * edge[:, 0] + u * edge[:, 1]) * (1 - t)
                       + ((1 - u) * inset[:, 0] + u * inset[:, 1]) * t
                       for u in (.05, .25, .5, .75, .95) for t in (.05, .3, .65, .95)], axis=1)
    stable[:] = True
    stable[ids] = False
    veto = required_by_capture(groups, v, f[stable], trial, v[f[ids]], cut_checks=(probes, eyes))
    if veto.all():
        return proposal
    points, faces = sweep.fit(trial[~veto])
    output = f.copy()
    output[ids[~veto]] = len(v) + faces
    return np.vstack((v, points)), output


def trim_corners(groups, proposal, start, witnessed, max_faces, support, observations, *, fallback=None):
    """Check protruding corners on sweep parents whose centres were retained."""
    v, f = proposal
    end = start + len(witnessed)
    if not (0 <= start < end <= len(f) and end - start <= 65536 and len(f) < max_faces):
        return proposal
    if not 4 <= len(observations) <= 96 or sum(z.size for z, *_ in observations) > 21000000:
        return proposal
    origins = np.unique([pose[:3, 3] for _, pose, *_ in observations], axis=0)
    if len(origins) < 4:
        return proposal
    triangles = v[f[start:end]]
    if witnessed.shape != (len(triangles), 3) or not witnessed.any():
        return proposal
    free, measured = distances(triangles[witnessed], observations)
    # Exclude the entire disputed band from the backdrop, even neighbours
    # lacking enough evidence to move. Require two depth tests for a cut.
    disputed = witnessed.copy()
    disputed[witnessed] = measured > 1.25 * free
    keep = np.ones(len(f), bool)
    keep[start:end] = ~disputed.any(1)
    clearance = np.zeros(witnessed.shape, dtype=float)
    clearance[witnessed] = measured
    clearance[~disputed] = 0
    corners = disputed.copy()
    corners[witnessed] &= np.isfinite(measured) & (measured > .00175)
    ids = np.flatnonzero(corners.any(1) & ~corners.all(1))
    if len(ids) > 8192:
        return proposal
    # Recheck the interior of the region to remove, 60% of the way
    # towards the cut line. Leave any unsupported silhouette intact.
    if len(ids):
        ridge, delta = _section(triangles[ids], corners[ids])
        free, measured = distances(ridge + delta * .15, observations)
        clear = np.isfinite(measured) & (measured > .001) & (measured > free * 1.25)
        ids = ids[clear]
    if len(ids) > 4096:
        return proposal
    # A tip can have local support even if the fixed quarter cut
    # failed its clearance test. Keep both sets disjoint and validate their union once.
    clearance[ids] = 0
    extra, tips, adaptive = _adaptive_tips(triangles, clearance, observations)
    # A fine correction must never displace an accepted coarser
    # proposal merely by consuming its face or vertex allowance.
    if len(ids) + len(extra) < 4096:
        fine, refined, amounts = _fine_tips(triangles, clearance, observations, (extra, tips, adaptive))
        count = len(ids) + len(fine)
        singles = (corners[ids].sum(1) == 1).sum() + (refined[fine].sum(1) == 1).sum()
        if count <= 4096 and len(f) + singles <= max_faces and len(v) + 5 * count <= 750000:
            extra, tips, adaptive = fine, refined, amounts
    if len(ids) + len(extra) > 4096:
        extra, adaptive = extra[:0], adaptive[:0]
    if not len(ids) and not len(extra):
        return proposal
    variable = np.r_[np.zeros(len(ids), bool), np.ones(len(extra), bool)]
    widths = np.r_[np.full(len(ids), .25), adaptive]
    ids = np.r_[ids, extra]
    corners[extra] = tips[extra]
    complete = np.zeros(len(ids), bool)
    backed = _backed_corners(v, f[keep], triangles[ids], origins, complete=complete)
    complete = complete[backed]
    ids, widths, variable = ids[backed], widths[backed], variable[backed]
    # At most one net new face and five unique vertices per cut. Never
    # spend the reserved budget for the existing fixed-width corrections.
    if variable.any() and (len(f) + (corners[ids].sum(1) == 1).sum() > max_faces
                           or len(v) + 5 * len(ids) > 750000):
        complete = complete[~variable]
        ids, widths = ids[~variable], widths[~variable]
        variable = np.zeros(len(ids), bool)
    if not len(ids):
        return proposal
    ridge, delta = _section(triangles[ids], corners[ids])
    inside = np.stack([ridge + delta * (widths[:, None] * t) for t in (.60, .72, .90)], axis=1)
    pieces, use = _corner_splits(triangles[ids], corners[ids], widths)
    if len(f) - len(ids) + use.sum() > max_faces:
        return proposal
    supported = np.ones_like(use)
    supported[use] = parallax.supported_faces(pieces[use], support, groups[:2])
    ok = supported.all(1)
    if not ok.any():
        return proposal
    keep[:] = True
    keep[start + ids[ok]] = False
    check = ok & variable
    lateral = _lateral_probes(triangles[ids[check]], corners[ids[check]], widths[check])
    restore = required_by_capture(groups, v, f[keep], pieces[use & ok[:, None]], triangles[ids[ok]],
                                  cut_checks=(inside[ok], _interior_views(origins)),
                                  cross_checks=(variable[ok], lateral))
    keep[start + ids[ok]] = restore
    ok[ok] = ~restore
    if not ok.any():
        return proposal
    pieces, use = pieces[ok], use[ok]
    _extend_backed(groups, v, f[keep], pieces, use, triangles[ids[ok]], corners[ids[ok]],
                   widths[ok], complete[ok], support, observations, origins)
    result = sweep.extend(v, f[keep], pieces[use])
    if len(result[0]) > 750000:
        return proposal
    # sweep.extend appends the accepted corner splits. Only the retained
    # parents in the original contiguous span are eligible for a rim cut.
    retained = witnessed[keep[start:end]]
    filled = _recover_background(groups, result, max_faces, support, observations)
    if fallback is not None and filled is not result:
        # Keep the original rim check available if the joint candidate
        # fails validation. Do not raycast both surfaces on the happy path.
        from functools import partial
        fallback.append(partial(_inset_edges, groups, result, start, retained, support, observations, origins))
    return _inset_edges(groups, filled, start, retained, support, observations, origins)
