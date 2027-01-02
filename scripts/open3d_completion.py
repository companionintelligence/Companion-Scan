"""Finish near-field surfaces without discarding any previous measured patch."""

import numpy as np
import open3d as o3d

import open3d_detail as detail
from open3d_budget import compact_flats
from open3d_ceiling import clear_sightlines, corroborated_tiles, prepare_ceiling, repair_ceiling
from open3d_floor import repair_floor
from open3d_rescan import rescan_depth_patch
from open3d_silhouette import split_cells


def footprints(depth, x, y, frame, support):
    """Follow the closer neighbour on each axis. Never span a discontinuity."""
    w, h, fx, fy, cx, cy, transform = frame
    pose = np.asarray(transform)
    u = np.clip(x[:, None] + [0, -1, 1, 0, 0], 0, w - 1)
    t = np.clip(y[:, None] + [0, 0, 0, -1, 1], 0, h - 1)
    d = depth[t, u]
    p = np.stack([(u + .5 - cx) * d / fx, (cy - t - .5) * d / fy, -d], axis=-1)
    p = p @ pose[:3, :3].T + pose[:3, 3]
    forward = p[:, [2, 4]] - p[:, :1]
    backward = p[:, :1] - p[:, [1, 3]]
    a = np.linalg.norm(forward, axis=2)
    b = np.linalg.norm(backward, axis=2)
    axes = np.where((a < b)[:, :, None], forward, backward)
    normal = np.cross(axes[:, 0], axes[:, 1])
    area = np.linalg.norm(normal, axis=1)
    ok = (area > 1e-10) & (np.minimum(a, b).max(axis=1) < .012)
    ok &= support.query(p[:, 0])[0] < .055
    return p[ok, 0], axes[ok], normal[ok] / area[ok, None]


def missing_pixels(folder, frames, support, v, faces):
    """Resolve thin silhouettes left behind a coarse depth grid."""
    mesh = detail.scene(v, faces)
    extra = o3d.t.geometry.RaycastingScene(nthreads=2)
    trees = detail.edge_samples(folder, frames)
    patches = []
    remaining = 4096
    processed = set()
    for i in detail.steep_views(frames):
        w, h, fx, fy, cx, cy, transform = frames[i]
        pose = np.asarray(transform, dtype=float)
        key = (w, h, fx, fy, cx, cy, pose.tobytes())
        if pose[1, 2] > -.85 or key in processed:
            continue
        processed.add(key)
        depth = np.fromfile(folder / f"{i}.u16", dtype="<u2").reshape(h, w) * .001
        step = int(np.ceil(np.sqrt(w * h / 200000)))
        sample = depth[::step, ::step]
        y, x = np.where((sample > .1) & (sample < detail.PATCH_MAX_MM * .001))
        if not len(y):
            continue
        x, y = x * step, y * step
        direction = np.column_stack(((x + .5 - cx) / fx, (cy - y - .5) / fy, -np.ones(len(x))))
        direction = direction @ pose[:3, :3].T
        rays = np.column_stack((np.broadcast_to(pose[:3, 3], direction.shape), direction))
        hit = mesh.cast_rays(o3d.core.Tensor(rays.astype("f4")), nthreads=2)["t_hit"].numpy()
        if patches:
            hit = np.minimum(hit, extra.cast_rays(o3d.core.Tensor(rays.astype("f4")), nthreads=2)["t_hit"].numpy())
        gaps = np.flatnonzero(hit - depth[y, x] > .055)
        if not len(gaps):
            continue
        gaps = gaps[::(len(gaps) + 16383) // 16384]
        centre, axes, normals = footprints(depth, x[gaps], y[gaps], frames[i], support)
        if not len(centre):
            continue
        ok = detail.consistent_cells(folder, frames, i, centre, np.ones(len(centre), bool), normals, trees)
        # One measured pixel, with its centre at (x + .5, y + .5).
        offsets = .5 * np.array([[-1, -1], [1, -1], [-1, 1], [1, 1]])
        corners = centre[ok, None] + offsets @ axes[ok]
        keep = support.query(corners)[0].max(axis=1) < .055
        selected = corners[keep][:remaining]
        if len(selected):
            pairs = np.arange(len(selected))[:, None] * 4 + [0, 2, 3, 0, 3, 1]
            extra.add_triangles(o3d.core.Tensor(selected.reshape(-1, 3).astype("f4")),
                                o3d.core.Tensor(pairs.reshape(-1, 3).astype("u4")))
            patches.append(selected)
            remaining -= len(selected)
            if not remaining:
                break
    if not patches:
        return None
    points = np.vstack(patches)
    pairs = np.arange(len(points))[:, None] * 4 + [0, 2, 3, 0, 3, 1]
    return points.reshape(-1, 3), pairs.reshape(-1, 3)


def fit_completion(points, faces, base_count, max_faces, *, already_bounded=False):
    """Exchange flat interiors for detail. Fall back if a safe exchange cannot fit."""
    limit = max_faces if already_bounded else min(max_faces, base_count + 65536)
    base = compact_flats(points, faces[:base_count], len(faces) - limit)
    if len(base) + len(faces) - base_count > limit:
        return None
    combined = np.vstack([base, faces[base_count:]])
    used, indices = np.unique(combined.ravel(), return_inverse=True)
    if len(used) > 750000:
        return None
    return points[used].astype("f4"), indices.reshape(-1, 3)


def valid_gain(folder, frames, source, faces, points, triangles, *, allow_equal=False,
               preserve_samples=False, scenes=None, saved_before=None, save_after=None):
    baseline, proposed = [], []
    old, new = [], []
    if saved_before is None:
        before = detail.first_hits(folder, frames, source, faces, coverage=baseline,
                                   **({'mesh': scenes[0]} if scenes else {}),
                                   **({'masks': old} if preserve_samples else {}))
    else:
        before, baseline, old = saved_before
    after = detail.first_hits(folder, frames, points, triangles, coverage=proposed,
                              **({'mesh': scenes[1]} if scenes else {}),
                              **({'masks': new} if preserve_samples else {}))
    if save_after is not None:
        save_after.append((after, proposed, new))
    if preserve_samples and (len(old) != len(new) or any(
            a.shape != b.shape or (a & ~b).any() for a, b in zip(old, new))):
        return False
    return (len(baseline) == len(proposed)
            and all(new >= old for old, new in zip(baseline, proposed))
            and (detail.improves(before, after) or (allow_equal and before == after)))


def _valid_groups(groups, before, after, *, preserve_samples=False, saved_before=None, save_after=None):
    # A pair of immutable meshes can serve all camera groups. Keep
    # first-hit checks per group and release both scenes before editing.
    scenes = (None if saved_before else detail.scene(*before)), detail.scene(*after)
    return all(valid_gain(path, views, *before, *after, allow_equal=i > 0,
                          preserve_samples=preserve_samples, scenes=scenes,
                          saved_before=saved_before[i] if saved_before else None, save_after=save_after)
               for i, (path, views) in enumerate(groups))


def refine_return(groups, original, proposal, max_faces, support):
    """Accept only a validated parallax mesh, then try to repair its silhouettes."""
    from open3d_parallax import refine
    from open3d_occlusion import refine as foreground, revisit, seal_gaps, stitch_edges
    from open3d_clearance import trim

    fitted = refine(groups, original, proposal, max_faces, support)
    if fitted is None:
        return None
    surface, end, observations = fitted

    # Both alternatives use the same immutable surface and camera groups.
    # Retain its totals, per-view coverage and pixel masks for this call only,
    # never a scene or the measurements of a rejected alternative.
    measured = []
    if not _valid_groups(groups, proposal, surface, preserve_samples=True, save_after=measured):
        return None

    # Only provisional sweep faces may be cut. Preserve the accepted
    # foreground and trim as a separate fallback before filling gaps.
    start = len(original[1])
    pending, residuals = [], []
    filled = foreground(groups, surface, start, max_faces, support, observations,
                        pending=pending, residuals=residuals)
    alternatives = []
    trimmed = trim(groups, filled, start, end, max_faces, support, observations,
                   alternatives=alternatives if residuals else None)
    for previous, candidate in ((filled, trimmed), (surface, filled)):
        if candidate is previous:
            continue
        accepted = [] if pending or residuals else None
        if not _valid_groups(groups, surface, candidate, preserve_samples=True,
                             saved_before=measured, save_after=accepted):
            continue
        if pending:
            sealed = seal_gaps(groups, candidate, max_faces, support, observations, pending[0])
            sealed_checks = []
            if sealed is not candidate and _valid_groups(
                    groups, candidate, sealed, preserve_samples=True,
                    saved_before=accepted, save_after=sealed_checks):
                candidate, accepted = sealed, sealed_checks
        if residuals:
            repaired = revisit(groups, candidate, start, max_faces, support, observations, residuals)
            repaired_checks = []
            if repaired is not candidate and _valid_groups(
                    groups, candidate, repaired, preserve_samples=True, saved_before=accepted,
                    save_after=repaired_checks):
                # A measured edge can disappear from an oblique angle
                # even if its own pixel already has an accurate first hit.
                stitched = stitch_edges(groups, repaired, start, max_faces, support, observations)
                final_checks = [] if alternatives else None
                if stitched is not repaired and _valid_groups(
                        groups, repaired, stitched, preserve_samples=True, saved_before=repaired_checks,
                        save_after=final_checks):
                    # A changed foreground can move edge samples even
                    # away from the cut. Preserve the accepted edge blocks
                    # and require another improvement over the stitched mesh.
                    if alternatives and previous is filled:
                        return _finish_edges(groups, trimmed, alternatives[0], stitched, final_checks,
                                             start, max_faces, support, observations)
                    return stitched
                return repaired
        return candidate
    return surface


def _finish_edges(groups, trimmed, alternate, stitched, checks, start, max_faces, support, observations):
    """Keep the last accepted surface if either independent refinement fails."""
    from open3d_clearance import transfer_edges, trim_corners

    extended, witnessed = alternate
    refined = transfer_edges(trimmed, extended, stitched, max_faces)
    accepted = []
    if refined is stitched or not _valid_groups(
            groups, stitched, refined, preserve_samples=True, saved_before=checks, save_after=accepted):
        return stitched
    fallback = []
    candidate = trim_corners(groups, refined, start, witnessed, max_faces, support, observations,
                             fallback=fallback)
    if candidate is not refined and _valid_groups(
            groups, refined, candidate, preserve_samples=True, saved_before=accepted):
        return candidate
    if fallback:
        original = fallback[0]()
        if _valid_groups(groups, refined, original, preserve_samples=True, saved_before=accepted):
            return original
    return refined


def add_followup(folder, frames, support, base, followup, fixed, accepted, exchange=None):
    """Keep the first fusion intact unless independent depth improves both sets."""
    source, faces, _ = fixed
    path = folder / "followup"

    def verified(root, views, i, tiles, trees):
        ok = corroborated_tiles(root, views, i, tiles, trees)
        if ok.any():
            ok[ok] = clear_sightlines(folder, frames, tiles[ok].mean(axis=1))
        return ok

    points, triangles = detail.foreground_patches(
        path, followup, support, source, faces, len(faces) + 8192, seam_test=verified)
    if len(triangles) == len(faces):
        return fixed
    requested = len(triangles)
    # Trade only planar interior triangles. Keep the same total face cap.
    fit = fit_completion(points, triangles, base, len(faces), already_bounded=True)
    if fit is None:
        return fixed
    points, triangles = fit
    distance, ids = detail.nearest_support(support, points)
    if distance.max() > .055:
        return fixed
    for root, views in ((folder, frames), (path, followup)):
        if not valid_gain(root, views, source, faces, points, triangles):
            return fixed
    if exchange is not None:
        exchange.append(base - (requested - len(triangles)))
    if accepted is not None:
        accepted.append(len(followup))
    return points, triangles, ids


def complete_detail(folder, frames, support, v, faces, colors, base_count, max_faces,
                    *, followup=(), accepted=None, floor=(), sweep=(), parallax=(), guide=None, metadata=None):
    """Test the assembled, quantized mesh against the currently accepted result."""
    fallback = v, faces, colors
    # A prior budget contraction may have reordered the base. Leave it alone.
    if not base_count < len(faces) < max_faces - 1 or not detail.clipped_overhead(folder, frames):
        return fallback
    if guide is None:
        guide = {}
    source = v.astype("f4", copy=False)
    points, triangles, preserved = repair_floor(folder, frames, support, source, faces, base_count, max_faces, guide)
    if preserved is not None:
        base_count = preserved
    # Only the original prefix can be compacted. Track where new ceiling detail begins.
    prefix_detail = len(triangles) - base_count
    # Both passes sample the same upward views. Share the triangulation,
    # but re-evaluate every visibility and clearance test on the new mesh.
    ceiling = prepare_ceiling(folder, frames, support)
    points, triangles = repair_ceiling(folder, frames, support, points, triangles, prepared=ceiling)
    pixels = missing_pixels(folder, frames, support, points, triangles)
    if pixels is not None:
        extra, pairs = pixels
        triangles = np.vstack((triangles, pairs + len(points)))
        points = np.vstack((points, extra))
    if triangles is faces:
        return fallback
    points, triangles = detail.foreground_patches(
        folder, frames, support, points, triangles, len(triangles) + 2048, seam_test=corroborated_tiles
    )
    # Inspect the same unmodified surface from both passes. A coarse seam
    # must not obscure missing pixels before they can be tested.
    fine, cells = split_cells(folder, frames, support, points, triangles)
    seams, stitched = repair_ceiling(folder, frames, support, points, triangles, detail_pass=True, prepared=ceiling)
    del ceiling
    if len(stitched) <= len(triangles):
        seams, stitched = points, triangles
    if len(cells) > len(triangles):
        stitched = np.vstack((stitched, cells[len(triangles):] + (len(seams) - len(points))))
        seams = np.vstack((seams, fine[len(points):]))
    # The lower-detail proposal is still usable if fitting, colour support
    # or measured coverage rejects the additional edge cells.
    proposals = [(points, triangles)]
    if stitched is not triangles:
        proposals.insert(0, (seams, stitched))
    for proposed_points, proposed_faces in proposals:
        fit = fit_completion(proposed_points, proposed_faces, base_count, max_faces)
        if fit is None:
            continue
        points, triangles = fit
        distance, ids = detail.nearest_support(support, points)
        if distance.max() > .055 or not valid_gain(folder, frames, source, faces, points, triangles):
            continue
        fixed = points, triangles, ids
        # fit_completion compacts only the original TSDF prefix.
        retained = base_count - (len(proposed_faces) - len(triangles))
        break
    else:
        return fallback
    overhead = ()
    if followup:
        exchange = []
        fixed = add_followup(folder, frames, support, retained, followup, fixed, accepted, exchange)
        if exchange:
            retained = exchange[0]
            overhead = followup
    groups = [(folder, frames)]
    if overhead:
        groups.append((folder / 'followup', overhead))
    if floor and 'target' in guide:
        exchange = []
        fixed = add_floor(folder, frames, support, retained, floor, guide['target'], fixed,
                          metadata, overhead, exchange=exchange)
        if exchange:
            retained = exchange[0]
            groups.append((folder / 'floor', floor))
    if overhead and sweep:
        from open3d_sweep import measured_return
        proposal = measured_return(groups, sweep, fixed, retained + prefix_detail, max_faces)
        if proposal is not None:
            points, triangles = proposal
            if _valid_groups([(folder / 'sweep', sweep), *groups], fixed[:2], proposal):
                if parallax:
                    checks = [(folder / 'parallax', parallax), (folder / 'sweep', sweep), *groups]
                    updated = refine_return(checks, fixed[:2], proposal, max_faces, support)
                    if updated is not None:
                        points, triangles = updated
                        if metadata is not None:
                            metadata.update(parallaxFrames=len(parallax))
                distance, ids = detail.nearest_support(support, points)
                missing = distance > .055
                ids[missing] = support.n
                if metadata is not None:
                    metadata.update(sweepFrames=len(sweep), uncolored=int(missing.sum()))
                return points, triangles, ids
    return fixed


def add_floor(folder, frames, support, base, floor, target, fixed, metadata, overhead=(), *, exchange=None):
    """Fit a separately measured floor return without moving the accepted surface."""
    source, faces, _ = fixed
    path = folder / 'floor'
    p, t = rescan_depth_patch(path, floor, target, support, source, faces,
                              len(faces) + 8192, folder, frames)
    if len(t) == len(faces):
        return fixed
    fit = fit_completion(p, t, base, len(faces), already_bounded=True)
    if fit is None:
        return fixed
    requested = len(t)
    p, t = fit
    if not valid_gain(folder, frames, source, faces, p, t):
        return fixed
    if not valid_gain(path, floor, source, faces, p, t):
        return fixed
    # A second budget exchange may have touched the earlier overhead surface.
    if overhead and not valid_gain(folder / 'followup', overhead, source, faces, p, t, allow_equal=True):
        return fixed
    distance, ids = detail.nearest_support(support, p)
    # All added vertices were checked against registered depth in the new
    # views. Do not borrow a distant colour for a depth-only observation.
    missing = distance > .055
    ids[missing] = support.n
    if metadata is not None:
        metadata.update(floorFrames=len(floor), uncolored=int(missing.sum()))
    if exchange is not None:
        exchange.append(base - (requested - len(t)))
    return p, t, ids
