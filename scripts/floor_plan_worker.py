#!/usr/bin/env python3
"""Floor-plan extraction worker (stdlib + numpy only).

Reads a LingBot-Map point cloud (binary_little_endian PLY with float x/y/z
first: the layout src/shared/lingbot_map_ply.ts documents, which COLMAP's
seed cloud shares), checks floor and ceiling support across the room,
rasterises the wall band into a 2D occupancy grid, fits dominant wall
segments with a seeded RANSAC, snaps near-rectilinear walls to the dominant
frame, closes a room polygon where possible, and emits a JSON plan, an SVG and,
when asked, the same plan as a DXF for CAD tools.

Everything is deterministic (fixed RNG seed, no timestamps in outputs) so the
driver tests can re-run it and diff. Output is derived, not survey-grade.

Frame and units. A LingBot-Map cloud is in LingBot's own frame: not known to be
metric, and not gravity-aligned. The thresholds below (the 2 cm grid, the
0.4 m / 0.3 m band margins, `--min-wall-m`) are written in metres, and the
surface check needs to know which way is up. So the job driver
(server/floor_plan.ts) fits the cloud to the capture's own AR camera poses
first and passes that similarity as `--transform`, with `--up-axis y` (the AR
session's frame is Y-up) and `--units` saying what one AR unit is worth:

  m            metres: the AR runtime's contract (WebXR, ARCore, ARKit)
  m-estimated  approximate metres: the runtime's own estimate (8th Wall absolute)
  session      the AR session's units, not known to be metres
  cloud        no transform: the point cloud's own units (a direct CLI run)

The field names (`lengthM`, `areaM2`, ...) are kept for every unit; `units` in
the plan says which one they are in, and the SVG's labels say "m" only for the
first two.

The plan view is drawn looking down the up axis, right-handed (the horizontal
pair a, b with a x b = up), so it is not a mirror image of the room.

DXF (--out-dxf): ASCII, R12 (AC1009), written by hand (no library). One drawing
unit is one unit of the plan, and no offset or rotation is applied: DXF X is the
plan JSON's x (to the right in the SVG), DXF Y is the plan JSON's y (up the page
in the SVG; the SVG itself counts y downwards, so it flips), Z is 0. Layers:
WALLS (one LINE per wall), ROOMS (one closed POLYLINE per outline), DIMENSIONS
(the lengths the SVG labels) and NOTES (what the numbers are: not survey-grade,
the units, the axes). $INSUNITS says metres (6) only for `m` and `m-estimated`
and unitless (0) otherwise. R12 itself defines no units variable, so a tool may
skip it; the NOTES text is the statement a person reads. The DXF is optional: it
is written after the JSON and SVG, and one that cannot be written is said on
stderr and fails nothing.

Openings and room names. The job driver may add to the plan JSON `openings` (doors and windows estimated from camera
detections: kind, ends, width, confidence) and a room's `suggestedName`, and then asks for the drawings again with
--from-plan, which reads that JSON, writes no JSON and needs no point cloud. They are drawn with the word "estimate":
openings on the walls (DXF layer OPENINGS), a room name inside its outline. A plan without them draws as before.

Exit codes (server/floor_plan.ts reads them):
  0  plan written (with or without the DXF asked for)
  2  bad input: an unreadable PLY, too few points, or a bad --transform
  3  numpy is not installed for this interpreter: the job is skipped, not failed

Usage:
  floor_plan_worker.py --ply cloud.ply --out-json plan.json --out-svg plan.svg
                       [--out-dxf plan.dxf]
                       [--transform m00,m01,...,m33] [--units m|m-estimated|session|cloud]
                       [--min-wall-m 0.5] [--grid-cell-m 0.02] [--up-axis auto]
  floor_plan_worker.py --from-plan plan.json --out-svg plan.svg [--out-dxf plan.dxf]
"""
import argparse
import contextlib
import json
import math
import os
import sys

try:
    import numpy as np
except ImportError as exc:  # pragma: no cover - environment-dependent
    print(f"floor-plan: numpy is not installed for this interpreter ({exc})", file=sys.stderr)
    sys.exit(3)

DISCLAIMERS = {
    "m": "derived, not survey-grade; metres, from the capture's AR tracking",
    "m-estimated": "derived, not survey-grade; approximate metres, from the AR runtime's scale estimate",
    "session": "derived, not survey-grade; in the AR session's own units, which are not known to be metres",
    "cloud": "derived, not survey-grade; in the point cloud's own units",
}
METRIC_UNITS = ("m", "m-estimated")
RNG_SEED = 12345
# What makes a cell of the grid a wall. The pictures a cloud is made from put a quarter as many points on a wall at twice
# the distance, so one count of points for the whole room loses the walls it was walked away from. Two things that do not
# depend on the distance decide instead, each a quarter of the most there is:
#   - how much of the band's height the cell has points at, of BAND_LEVELS equal parts: a wall fills it, a table top not;
#   - how many points it has beside the fullest cell within NEAR_M: the middle of a wall, and not the blur around it.
BAND_LEVELS = 40
NEAR_M = 0.2
ENOUGH = 0.25
# A line that stays this close to a longer one is that wall again: what is left of its blur, or its other face.
SAME_WALL_M = 0.15
AXES = ("x", "y", "z")
EXIT_BAD_INPUT = 2

# Byte size of each PLY scalar type, by both of its names.
PLY_TYPE_SIZES = {
    "char": 1, "int8": 1, "uchar": 1, "uint8": 1,
    "short": 2, "int16": 2, "ushort": 2, "uint16": 2,
    "int": 4, "int32": 4, "uint": 4, "uint32": 4,
    "float": 4, "float32": 4, "double": 8, "float64": 8,
}


# ── PLY parsing ───────────────────────────────────────────────────────────────

def read_lingbot_ply(path):
    """Parse a binary-LE PLY whose vertex element starts with float x/y/z.

    The stride is the sum of every vertex property's size, so a cloud with
    colour, alpha or normals after x/y/z reads as well as LingBot-Map's own
    xyz + rgb layout.
    """
    with open(path, "rb") as f:
        data = f.read()
    marker = b"end_header\n"
    end = data.find(marker)
    if end < 0:
        raise ValueError("PLY: missing end_header")
    header = data[:end].decode("ascii", "replace").splitlines()
    if not header or header[0].strip() != "ply":
        raise ValueError("PLY: missing magic")
    if not any(l.strip().startswith("format binary_little_endian") for l in header):
        raise ValueError("PLY: only binary_little_endian is supported")
    count = 0
    props = []
    in_vertex = False
    for line in header:
        parts = line.split()
        if not parts:
            continue
        if parts[0] == "element":
            if props and in_vertex:
                # The vertex element must come first: its body starts right after the header.
                break
            in_vertex = len(parts) == 3 and parts[1] == "vertex"
            if in_vertex:
                count = int(parts[2])
            elif count == 0:
                raise ValueError("PLY: the vertex element must be the first element")
        elif parts[0] == "property" and in_vertex:
            if len(parts) != 3 or parts[1] not in PLY_TYPE_SIZES:
                raise ValueError(f"PLY: unsupported vertex property: {line.strip()}")
            props.append((parts[1], parts[2]))
    if [name for _, name in props[:3]] != ["x", "y", "z"] or any(t not in ("float", "float32") for t, _ in props[:3]):
        raise ValueError("PLY: expected float x/y/z as the leading properties")
    stride = sum(PLY_TYPE_SIZES[t] for t, _ in props)
    body = data[end + len(marker):]
    if len(body) < count * stride:
        raise ValueError(f"PLY: truncated body ({len(body)} bytes for {count} vertices)")
    raw = np.frombuffer(body[: count * stride], dtype=np.uint8).reshape(count, stride)
    xyz = raw[:, :12].copy().view("<f4").reshape(count, 3).astype(np.float64)
    finite = np.isfinite(xyz).all(axis=1)
    return xyz[finite]


# ── Geometry helpers ──────────────────────────────────────────────────────────

def pick_up_axis(xyz, requested):
    """The axis named, else a guess: the vertical axis of an indoor scan has the smallest robust span.

    The guess fails on a room narrower than it is tall (a hallway), which is why the job passes the axis.
    """
    if requested in AXES:
        return AXES.index(requested)
    spans = [np.percentile(xyz[:, i], 98) - np.percentile(xyz[:, i], 2) for i in range(3)]
    return int(np.argmin(spans))


def parse_transform(text):
    """A row-major 4x4 from 16 comma-separated numbers, as a (3x3, 3) pair. ValueError if it is not one."""
    parts = [p for p in text.split(",") if p.strip()]
    if len(parts) != 16:
        raise ValueError(f"--transform needs 16 numbers, got {len(parts)}")
    m = np.array([float(p) for p in parts], dtype=np.float64).reshape(4, 4)
    if not np.isfinite(m).all():
        raise ValueError("--transform has a number that is not finite")
    if not np.allclose(m[3], [0.0, 0.0, 0.0, 1.0]):
        raise ValueError("--transform's last row must be 0 0 0 1")
    if not abs(np.linalg.det(m[:3, :3])) > 1e-12:
        raise ValueError("--transform collapses the cloud")
    return m[:3, :3], m[:3, 3]


# The horizontal pair (a, b) for each up axis, with a x b = up, so a plan drawn with a to the right and b up the
# page is the room seen from above, not its mirror image. Each entry: (index, sign) for a, then for b.
PLAN_AXES = {
    0: ((1, 1.0), (2, 1.0)),   # up x: y x z = x
    1: ((0, 1.0), (2, -1.0)),  # up y: x x (-z) = y
    2: ((0, 1.0), (1, 1.0)),   # up z: x x y = z
}


def to_plan(points, up):
    """Points (n x 3) to plan coordinates (n x 2), looking down the up axis."""
    (ia, sa), (ib, sb) = PLAN_AXES[up]
    return np.stack([sa * points[:, ia], sb * points[:, ib]], axis=1)


# A horizontal surface must be present across at least a quarter of the interior, with multiple
# coplanar returns per patch. Each patch votes once, even if a nearby shelf fills it with points.
SURFACE_GRID = 8
SURFACE_TOL = 0.04  # two nominal grid cells either side of a horizontal plane


def supported_height(heights, patches, end, reach):
    """Find a broad horizontal peak near one end of the vertical extent, or decline to measure it."""
    cells = SURFACE_GRID ** 2
    best = (0, 0)
    height = None
    step = SURFACE_TOL / 2
    steps = int(reach / step)
    for shift in range(-steps, steps + 1):
        delta = heights - (end + step * shift)
        near = np.abs(delta) <= SURFACE_TOL
        count = np.bincount(patches[near], minlength=cells)
        # Compare with equal-width slices on both sides. A vertical surface spans those too.
        below = np.bincount(patches[(delta < -SURFACE_TOL) & (delta >= -3 * SURFACE_TOL)], minlength=cells)
        above = np.bincount(patches[(delta > SURFACE_TOL) & (delta <= 3 * SURFACE_TOL)], minlength=cells)
        supported = (count >= 2) & (count > 2 * np.maximum(above, below))
        votes = int(supported.sum())
        if votes < cells * ENOUGH:
            continue
        grid = supported.reshape(SURFACE_GRID, SURFACE_GRID)
        if min(grid.any(axis=0).sum(), grid.any(axis=1).sum()) <= SURFACE_GRID * ENOUGH:
            continue  # a narrow strip, e.g. the top of a wall
        score = (votes, int(count[supported].sum()))
        if score > best:
            best = score
            height = float(np.median(heights[near & supported[patches]]))
    return height


def supported_surfaces(uv, heights, walls, theta, low, high):
    """Require interior support independently of the vertical extent used to select the wall band."""
    # Without a wall to establish a room, even broad horizontal patches may just be shelves or a tabletop.
    if not walls or high - low <= 6 * SURFACE_TOL:
        return None, None
    # Bound the point x segment work on dense clouds without aliasing rows of a depth image.
    if len(uv) > 200000:
        sample = np.random.default_rng(RNG_SEED).choice(len(uv), 200000, replace=False)
        uv, heights = uv[sample], heights[sample]
    aligned = uv @ np.array([[math.cos(theta), -math.sin(theta)], [math.sin(theta), math.cos(theta)]])
    start, stop = np.percentile(aligned, [1, 99], axis=0)
    start += SAME_WALL_M
    stop -= SAME_WALL_M
    if np.any(stop <= start):
        return None, None
    reach = min(SAME_WALL_M, (high - low) / 4)
    inside = ((aligned >= start) & (aligned < stop)).all(axis=1)
    inside &= np.minimum(abs(heights - low), abs(heights - high)) <= reach + 3 * SURFACE_TOL
    uv, aligned, heights = uv[inside], aligned[inside], heights[inside]
    # Remove the wall perimeter and interior partitions, even in a rotated or irregular room.
    interior = np.ones(len(uv), dtype=bool)
    for wall in walls:
        offset = uv - wall["a"]
        along = wall["b"] - wall["a"]
        t = np.clip(offset @ along / max(along @ along, 1e-12), 0, 1)
        interior &= np.sum((offset - t[:, None] * along) ** 2, axis=1) > SAME_WALL_M ** 2
    grid = ((aligned[interior] - start) * SURFACE_GRID / (stop - start)).astype(int)
    patches = grid[:, 0] * SURFACE_GRID + grid[:, 1]
    return tuple(supported_height(heights[interior], patches, end, reach) for end in (low, high))


def occupancy_grid(uv, heights, cell):
    """2cm occupancy grid of the wall band's walls (BAND_LEVELS, NEAR_M), outlier-trimmed at p1/p99."""
    u0, u1 = np.percentile(uv[:, 0], 1), np.percentile(uv[:, 0], 99)
    v0, v1 = np.percentile(uv[:, 1], 1), np.percentile(uv[:, 1], 99)
    # Cap grid dims: widen the cell if the trimmed extent is enormous.
    max_cells = 4096
    span = max(u1 - u0, v1 - v0, cell)
    if span / cell > max_cells:
        cell = span / max_cells
    nu = max(4, int(math.ceil((u1 - u0) / cell)) + 1)
    nv = max(4, int(math.ceil((v1 - v0) / cell)) + 1)
    inside = (uv[:, 0] >= u0) & (uv[:, 0] <= u1) & (uv[:, 1] >= v0) & (uv[:, 1] <= v1)
    pts = uv[inside]
    iu = np.clip(((pts[:, 0] - u0) / cell).astype(np.int64), 0, nu - 1)
    iv = np.clip(((pts[:, 1] - v0) / cell).astype(np.int64), 0, nv - 1)
    cells = iu * nv + iv
    if cells.size == 0:
        return np.zeros((nu, nv), dtype=bool), (u0, v0), cell
    low, high = heights.min(), heights.max()
    level = ((heights[inside] - low) * (BAND_LEVELS / max(high - low, 1e-9))).astype(np.int64)
    filled = np.unique(cells * BAND_LEVELS + np.minimum(level, BAND_LEVELS - 1)) // BAND_LEVELS
    levels = np.bincount(filled, minlength=nu * nv).reshape(nu, nv)
    points = np.bincount(cells, minlength=nu * nv).reshape(nu, nv)
    tall = levels >= max(2, int(round(ENOUGH * np.percentile(levels[levels > 0], 95))))
    return tall & (points >= ENOUGH * largest_near(points, int(round(NEAR_M / cell)))), (u0, v0), cell


def largest_near(grid, reach):
    """For each cell, the largest value within `reach` cells of it along both axes, its own included."""
    for axis in (0, 1):
        rows = np.moveaxis(grid, axis, 0)
        out = rows.copy()
        for k in range(1, min(reach, len(rows) - 1) + 1):
            np.maximum(out[k:], rows[:-k], out=out[k:])
            np.maximum(out[:-k], rows[k:], out=out[:-k])
        grid = np.moveaxis(out, 0, axis)
    return grid


def _shift_or(mask):
    """3x3 dilation via shifted ORs."""
    out = mask.copy()
    out[1:, :] |= mask[:-1, :]
    out[:-1, :] |= mask[1:, :]
    out[:, 1:] |= mask[:, :-1]
    out[:, :-1] |= mask[:, 1:]
    out[1:, 1:] |= mask[:-1, :-1]
    out[:-1, :-1] |= mask[1:, 1:]
    out[1:, :-1] |= mask[:-1, 1:]
    out[:-1, 1:] |= mask[1:, :-1]
    return out


def _neighbor_count(mask):
    m = mask.astype(np.int8)
    n = np.zeros_like(m, dtype=np.int16)
    n[1:, :] += m[:-1, :]
    n[:-1, :] += m[1:, :]
    n[:, 1:] += m[:, :-1]
    n[:, :-1] += m[:, 1:]
    n[1:, 1:] += m[:-1, :-1]
    n[:-1, :-1] += m[1:, 1:]
    n[1:, :-1] += m[:-1, 1:]
    n[:-1, 1:] += m[1:, :-1]
    return n


def morph_cleanup(mask):
    """Binary closing (dilate→erode via neighbor counts) + prune isolated cells."""
    dilated = _shift_or(mask)
    closed = dilated & (_neighbor_count(dilated) >= 5)
    return closed & (_neighbor_count(closed) >= 2)


def extract_walls(cells_m, min_wall_m, tol=0.05, max_walls=32):
    """Greedy RANSAC line fits on occupied-cell centers (meters). Deterministic."""
    rng = np.random.default_rng(RNG_SEED)
    remaining = cells_m
    walls = []
    while len(walls) < max_walls and remaining.shape[0] >= 30:
        best_inliers = None
        for _ in range(400):
            i, j = rng.integers(0, remaining.shape[0], size=2)
            if i == j:
                continue
            p, q = remaining[i], remaining[j]
            d = q - p
            norm = np.hypot(d[0], d[1])
            if norm < min_wall_m * 0.5:
                continue
            d = d / norm
            normal = np.array([-d[1], d[0]])
            dist = np.abs((remaining - p) @ normal)
            inliers = dist < tol
            if best_inliers is None or inliers.sum() > best_inliers.sum():
                best_inliers = inliers
        if best_inliers is None or best_inliers.sum() < 30:
            break
        pts = remaining[best_inliers]
        # PCA refine: direction = principal eigenvector of the inlier scatter.
        center = pts.mean(axis=0)
        cov = np.cov((pts - center).T)
        eigval, eigvec = np.linalg.eigh(cov)
        direction = eigvec[:, np.argmax(eigval)]
        t = (pts - center) @ direction
        order = np.argsort(t)
        t_sorted = t[order]
        # Longest contiguous run: a line fit must not bridge >0.3m gaps.
        gaps = np.where(np.diff(t_sorted) > 0.3)[0]
        starts = np.concatenate(([0], gaps + 1))
        ends = np.concatenate((gaps, [len(t_sorted) - 1]))
        run = np.argmax(t_sorted[ends] - t_sorted[starts])
        t_lo, t_hi = t_sorted[starts[run]], t_sorted[ends[run]]
        length = float(t_hi - t_lo)
        # Consume the run's inliers whether or not the segment qualifies, so a
        # rejected short blob cannot stall the loop.
        run_mask = best_inliers.copy()
        run_mask[best_inliers] = (t >= t_lo - 0.1) & (t <= t_hi + 0.1)
        remaining = remaining[~run_mask]
        if length >= min_wall_m:
            a = center + direction * t_lo
            b = center + direction * t_hi
            walls.append({"a": a, "b": b, "length": length})
    walls.sort(key=lambda w: -w["length"])
    return without_repeats(walls)


def without_repeats(walls):
    """The walls, longest first, less every line that runs along a longer one (SAME_WALL_M)."""
    kept = []
    for wall in walls:
        if not any(max(distance_to(wall["a"], k), distance_to(wall["b"], k)) <= SAME_WALL_M for k in kept):
            kept.append(wall)
    return kept


def distance_to(point, wall):
    """How far a point is from the nearest point of a wall."""
    along = wall["b"] - wall["a"]
    t = float(np.clip((point - wall["a"]) @ along / max(along @ along, 1e-12), 0.0, 1.0))
    return float(np.hypot(*(point - wall["a"] - t * along)))


def snap_rectilinear(walls, snap_deg=7.0):
    """Snap walls within snap_deg of the dominant frame to exact 0/90."""
    if not walls:
        return walls, 0.0
    # Dominant orientation: length-weighted circular mean over angle*4 (mod 90°).
    ang4 = []
    weights = []
    for w in walls:
        d = w["b"] - w["a"]
        ang4.append(4.0 * math.atan2(d[1], d[0]))
        weights.append(w["length"])
    weights = np.array(weights)
    theta0 = math.atan2(
        float(np.sum(weights * np.sin(ang4))),
        float(np.sum(weights * np.cos(ang4))),
    ) / 4.0
    snap_rad = math.radians(snap_deg)
    for w in walls:
        d = w["b"] - w["a"]
        ang = math.atan2(d[1], d[0])
        # Angular distance to the nearest member of the θ0 + k·90° family.
        delta = (ang - theta0) % (math.pi / 2)
        if min(delta, math.pi / 2 - delta) <= snap_rad:
            k = round((ang - theta0) / (math.pi / 2))
            snapped = theta0 + k * (math.pi / 2)
            mid = (w["a"] + w["b"]) / 2
            half = w["length"] / 2
            dir_s = np.array([math.cos(snapped), math.sin(snapped)])
            w["a"] = mid - dir_s * half
            w["b"] = mid + dir_s * half
            w["snapped"] = True
        else:
            w["snapped"] = False
    # Snapping can bring a short, slightly angled duplicate entirely within the longer segment's tolerance.
    return without_repeats(walls), theta0


def convex_hull(points):
    """Andrew monotone chain on an (N,2) array; returns hull vertices CCW."""
    pts = sorted({(round(float(p[0]), 4), round(float(p[1]), 4)) for p in points})
    if len(pts) < 3:
        return [list(p) for p in pts]

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lower, upper = [], []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return [list(p) for p in lower[:-1] + upper[:-1]]


def polygon_area(poly):
    if len(poly) < 3:
        return 0.0
    a = 0.0
    for i in range(len(poly)):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % len(poly)]
        a += x1 * y2 - x2 * y1
    return abs(a) / 2


def polygon_perimeter(poly):
    if len(poly) < 2:
        return 0.0
    return float(sum(
        math.hypot(poly[(i + 1) % len(poly)][0] - poly[i][0],
                   poly[(i + 1) % len(poly)][1] - poly[i][1])
        for i in range(len(poly))
    ))


def supported_outline(polygon, walls):
    """Every side needs observed segments, allowing breaks such as a doorway.

    Project and merge their intervals. Both ends must have support in the outer quarters,
    and at least half the side must be seen. Overlapping segments only count once.
    """
    if len(walls) < 3 or polygon_area(polygon) <= 0:
        return False
    for start, end in zip(polygon, polygon[1:] + polygon[:1]):
        u = np.array(end) - start
        length = float(np.linalg.norm(u))
        if length <= SAME_WALL_M:
            continue  # short corner join between fitted endpoints
        u /= length
        normal = np.array([-u[1], u[0]])
        intervals = []
        for wall in walls:
            a, b = wall["a"] - start, wall["b"] - start
            if max(abs(a @ normal), abs(b @ normal)) > SAME_WALL_M:
                continue
            first, last = sorted((a @ u, b @ u))
            if first < length and last > 0:
                intervals.append((max(0, first), min(length, last)))
        intervals.sort()
        if not intervals or intervals[0][0] > length / 4:
            return False
        covered = right = 0
        for first, last in intervals:
            covered += max(0, last - max(right, first))
            right = max(right, last)
        if right < 3 * length / 4 or covered < length / 2:
            return False
    return True


def close_room(walls, theta0):
    """Rectilinear rectangle from the wall extremes; convex hull fallback."""
    rot = np.array([
        [math.cos(-theta0), -math.sin(-theta0)],
        [math.sin(-theta0), math.cos(-theta0)],
    ])
    along, across = [], []  # offsets of walls parallel to each frame axis
    for w in walls:
        if not w.get("snapped"):
            continue
        a, b = rot @ w["a"], rot @ w["b"]
        d = b - a
        if abs(d[0]) >= abs(d[1]):
            along.append(((a[1] + b[1]) / 2, w["length"]))
        else:
            across.append(((a[0] + b[0]) / 2, w["length"]))

    def extremes(offsets):
        if len(offsets) < 2:
            return None
        vals = [o for o, _ in offsets]
        if max(vals) - min(vals) < 1.0:
            return None
        return min(vals), max(vals)
    ys = extremes(along)
    xs = extremes(across)
    if xs and ys:
        inv = rot.T
        corners = [
            inv @ np.array([xs[0], ys[0]]),
            inv @ np.array([xs[1], ys[0]]),
            inv @ np.array([xs[1], ys[1]]),
            inv @ np.array([xs[0], ys[1]]),
        ]
        poly = [[float(c[0]), float(c[1])] for c in corners]
        # A short interior partition must not close a rectangle that the other walls extend beyond.
        ends = np.array([rot @ w[k] for w in walls for k in ("a", "b")])
        if (np.all(ends >= np.array([xs[0], ys[0]]) - SAME_WALL_M)
                and np.all(ends <= np.array([xs[1], ys[1]]) + SAME_WALL_M)
                and supported_outline(poly, walls)):
            return poly, "rectilinear"
    if len(walls) >= 3:
        hull = convex_hull([w[k] for w in walls for k in ("a", "b")])
        if polygon_area(hull) > 2.0 and supported_outline(hull, walls):
            return hull, "convex-hull"
    return None, None


# ── What both drawings label ──────────────────────────────────────────────────


def simplify_boundary(loop, tolerance):
    """Douglas-Peucker on both arcs between two distant vertices, bounded for noisy clouds."""
    start = np.argmax(np.sum((loop - loop[0]) ** 2, axis=1))
    loop = np.roll(loop, -start, axis=0)
    split = np.argmax(np.sum((loop - loop[0]) ** 2, axis=1))
    stack = [np.vstack([loop[split:], loop[0]]), loop[:split + 1]]
    polygon = []
    while stack:
        if len(stack) + len(polygon) > 64:
            return []
        arc = stack.pop()
        delta = arc[-1] - arc[0]
        normal = np.array([-delta[1], delta[0]]) / np.linalg.norm(delta)
        distances = abs((arc - arc[0]) @ normal)
        i = np.argmax(distances)
        if distances[i] <= tolerance:
            polygon.append(arc[0].tolist())
        else:
            stack.extend((arc[i:], arc[:i+1]))
    return polygon


def dense_boundary(uv):
    """Follow the observed perimeter including returns around alcoves, without a convex fill."""
    cell = .05
    start = uv.min(axis=0) - 4 * cell
    if np.max(uv.max(axis=0) - start) > 50:
        return []
    indices = ((uv - start) / cell).astype(int)
    counts = np.zeros(indices.max(axis=0) + 4, dtype=int)
    np.add.at(counts, tuple(indices.T), 1)
    # Close small sampling holes. An occupied cell alone never establishes a wall.
    mask = _shift_or(_shift_or(counts >= 2))
    for _ in range(2):
        mask &= _neighbor_count(mask) == 8
    boundary = np.argwhere(mask & (_neighbor_count(mask) < 8))
    if len(boundary) > 20000:
        return []
    edges = {}
    for i, j in boundary:
        for (di, dj), a, b in (
            ((0, -1), (i, j), (i+1, j)), ((1, 0), (i+1, j), (i+1, j+1)),
            ((0, 1), (i+1, j+1), (i, j+1)), ((-1, 0), (i, j+1), (i, j)),
        ):
            if not mask[i+di, j+dj]:
                if a in edges:
                    return []  # ambiguous diagonal
                edges[a] = b
    ring = None
    while edges:
        first = next(iter(edges))
        loop = [first]
        while (following := edges.pop(loop[-1])) != first:
            loop.append(following)
        if polygon_area(loop) * cell**2 >= .5:
            if ring is not None:
                return []  # separate components or a substantial void, e.g. a stairwell
            ring = np.array(loop) * cell + start
    return simplify_boundary(ring, .20) if ring is not None else []


def intermediate_slab(uv, heights, floor, ceiling):
    """Refuse to flatten multiple levels. Test broad peaks with standing room either side."""
    if None in (floor, ceiling) or ceiling - floor < 3.6:
        return False
    if len(uv) > 200000:
        ids = np.random.default_rng(RNG_SEED).choice(len(uv), 200000, replace=False)
        uv, heights = uv[ids], heights[ids]
    start, stop = np.percentile(uv, [1, 99], axis=0)
    start += SAME_WALL_M
    stop -= SAME_WALL_M
    inside = ((uv >= start) & (uv < stop)).all(axis=1)
    inside &= (heights > floor + 1.6) & (heights < ceiling - 1.6)
    if inside.sum() < 100:
        return False
    grid = ((uv[inside] - start) * SURFACE_GRID / (stop - start)).astype(int)
    patches = grid[:, 0] * SURFACE_GRID + grid[:, 1]
    h = heights[inside]
    values, counts = np.unique(np.round(h / SURFACE_TOL), return_counts=True)
    for peak in values[counts.argsort()[-5:]]:
        middle = peak * SURFACE_TOL
        if floor + 1.8 <= middle <= ceiling - 1.8 and supported_height(h, patches, middle, .04) is not None:
            return True
    return False


def simple_boundary(poly):
    """Reject any self-intersection created by simplifying a narrow bay."""
    def side(a, b, c):
        return (b[0]-a[0]) * (c[1]-a[1]) - (b[1]-a[1]) * (c[0]-a[0])
    edges = list(zip(poly, poly[1:] + poly[:1]))
    for i, (a, b) in enumerate(edges):
        for c, d in edges[i+2:]:
            if d == a:
                continue
            if any(max(a[k], b[k]) < min(c[k], d[k]) or max(c[k], d[k]) < min(a[k], b[k]) for k in (0, 1)):
                continue
            if side(a, b, c) * side(a, b, d) <= 0 and side(c, d, a) * side(c, d, b) <= 0:
                return False
    return True


def dense_room(uv, heights, floor, ceiling, min_wall):
    """Fallback for nonconvex rooms. Only measured vertical strips can close each side."""
    if None in (floor, ceiling) or ceiling - floor < 1.8:
        return []
    if len(uv) > 250000:
        ids = np.random.default_rng(RNG_SEED).choice(len(uv), 250000, replace=False)
        uv, heights = uv[ids], heights[ids]
    polygon = dense_boundary(uv)
    if len(polygon) < 4 or polygon_area(polygon) < 2 or not simple_boundary(polygon):
        return []
    # Keep floor and ceiling hits out of the support test. Treat a strip as observed only
    # with multiple height bands, including the narrow reveals around floor-to-ceiling windows.
    inside = (heights > floor + .12) & (heights < ceiling - .12)
    uv, heights = uv[inside], heights[inside]
    for a, b in zip(polygon, polygon[1:] + polygon[:1]):
        along = np.subtract(b, a)
        length = np.linalg.norm(along)
        if length < max(.30, min_wall):
            return []
        along /= length
        offset = uv - a
        t = offset @ along
        normal = np.array([-along[1], along[0]])
        near = (t >= 0) & (t <= length) & (abs(offset @ normal) <= SAME_WALL_M)
        strips = max(3, math.ceil(length / .2))
        grid = np.histogram2d(t[near], heights[near], bins=(strips, 40),
                              range=((0, length), (floor, ceiling)))[0]
        visible = (grid > 0).sum(axis=1) >= 3
        ends = max(1, strips // 4)
        if visible.mean() < .75 or not visible[:ends].any() or not visible[-ends:].any():
            return []
        # No long breaks, even where the rest of a side has excellent support.
        if np.diff(np.flatnonzero(np.r_[True, visible, True])).max() > 3:
            return []
    return polygon


def measured_section(uv, heights, floor, ceiling):
    """A thin, bounded sample of real points at a known height for checking edits."""
    if floor is None or ceiling is None:
        return None
    center = floor + min(1.2, (ceiling - floor) / 2)
    samples = uv[abs(heights - center) <= .06]
    if not len(samples):
        return None
    if len(samples) > 4096:
        samples = samples[np.random.default_rng(RNG_SEED).choice(len(samples), 4096, replace=False)]
    return {"height": round(center - floor, 3), "thickness": .12, "points": samples.round(3).tolist()}


def labelled_walls(walls):
    """The walls the SVG and the DXF write a length on: the four longest."""
    return sorted(walls, key=lambda w: -w["lengthM"])[:4]


def dimension_text(wall, units):
    """A wall's length as both drawings write it: "m" only when the units are metres (METRIC_UNITS)."""
    suffix = " m" if units in METRIC_UNITS else ""
    return f'{wall["lengthM"]:.2f}{suffix}'


def label_angle(wall):
    """The rotation of a wall's label as SVG counts it (degrees, clockwise), turned so the text is not upside down."""
    ang = math.degrees(math.atan2(wall["y1"] - wall["y2"], wall["x2"] - wall["x1"]))  # y down, as SVG
    if ang > 90 or ang < -90:
        ang += 180
    return ang


# ── Estimates: openings and room names ────────────────────────────────────────

# The only kinds and names drawn (src/shared/floor_plan_openings.ts). Anything else in a plan is not written out, so the
# drawings hold numbers and this module's fixed words only.
OPENING_KINDS = ("door", "window")
ROOM_NAMES = ("bedroom", "kitchen", "bathroom", "living room", "dining room", "office")
ESTIMATES_NOTE = "Openings and room names are estimates from camera detections, not measured."


def _finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def drawable_openings(openings):
    """Keep observed and camera-estimated openings distinguishable."""
    return [o for o in openings or []
            if isinstance(o, dict) and o.get("kind") in OPENING_KINDS
            and all(_finite(o.get(k)) for k in ("x1", "y1", "x2", "y2"))
            and (_finite(o.get("widthM")) or (_finite(o.get("width")) and _finite(o.get("confidence"))))]


def opening_text(opening, units):
    suffix = " m" if units in METRIC_UNITS else ""
    if _finite(opening.get("widthM")):
        return f'{opening["kind"]} {opening["widthM"]:.2f}{suffix}'
    return f'{opening["kind"]} ~{opening["width"]:.2f}{suffix} (estimate {opening["confidence"] * 100:.0f}%)'


def room_name_text(room):
    """The label of a room's suggested name, or None. Worded as a possibility, never as what the room is."""
    suggested = room.get("suggestedName")
    if not isinstance(suggested, dict) or suggested.get("name") not in ROOM_NAMES:
        return None
    if not _finite(suggested.get("confidence")):
        return None
    return f'possibly {suggested["name"]} (estimate {suggested["confidence"] * 100:.0f}%)'


def room_label_point(room):
    """Where a room's name goes: the mean of its outline's corners."""
    xs = [p[0] for p in room["polygon"]]
    ys = [p[1] for p in room["polygon"]]
    return sum(xs) / len(xs), sum(ys) / len(ys)


def drawing_bounds(walls, rooms, openings=()):
    """Drawing bounds: everything drawable, else a 1-unit placeholder square."""
    xs = [w["x1"] for w in walls] + [w["x2"] for w in walls] + [p[0] for r in rooms for p in r["polygon"]] + \
        [o["x1"] for o in openings] + [o["x2"] for o in openings]
    ys = [w["y1"] for w in walls] + [w["y2"] for w in walls] + [p[1] for r in rooms for p in r["polygon"]] + \
        [o["y1"] for o in openings] + [o["y2"] for o in openings]
    if xs and ys:
        return (min(xs) - 0.3, min(ys) - 0.3), (max(xs) + 0.3, max(ys) + 0.3)
    return (0.0, 0.0), (1.0, 1.0)


# ── SVG rendering ─────────────────────────────────────────────────────────────

def coverage_notes(missing):
    """Fixed labels only, including when redrawing a plan from disk."""
    notes = []
    if isinstance(missing, (tuple, list)):
        if "walls" in missing:
            notes.append("Area unavailable. Walls do not enclose a room.")
        surfaces = " and ".join(name for name in ("floor", "ceiling") if name in missing)
        if surfaces:
            notes.append(f"Height unavailable. Scan more of the {surfaces}.")
    return notes


def render_svg(walls, rooms, bounds, units="cloud", openings=(), missing=()):
    metric = units in METRIC_UNITS
    scale = 100.0  # px per unit of the plan
    pad = 60.0
    (u0, v0), (u1, v1) = bounds
    notes = coverage_notes(missing)
    openings = drawable_openings(openings)
    if any("widthM" not in o for o in openings) or any(room_name_text(room) for room in rooms):
        notes.insert(0, ESTIMATES_NOTE)
    # Keep the fixed disclaimer and coverage notes inside narrow plans, below the scale bar.
    w_px = max(520, (u1 - u0) * scale + 2 * pad)
    h_px = (v1 - v0) * scale + 2 * pad
    footer = h_px
    h_px += 16 * (len(notes) + 1)

    def X(u):
        return (u - u0) * scale + pad

    def Y(v):
        return (v1 - v) * scale + pad  # flip: plan v grows up, SVG y grows down

    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w_px:.0f} {h_px:.0f}" '
        f'font-family="Helvetica, Arial, sans-serif">',
        f'<rect width="{w_px:.0f}" height="{h_px:.0f}" fill="#fbfbf8"/>',
    ]
    # Grid, one line per unit
    gu = math.floor(u0)
    while gu <= math.ceil(u1):
        parts.append(f'<line x1="{X(gu):.1f}" y1="{Y(v0):.1f}" x2="{X(gu):.1f}" y2="{Y(v1):.1f}" '
                     f'stroke="#e2e6e2" stroke-width="1"/>')
        gu += 1
    gv = math.floor(v0)
    while gv <= math.ceil(v1):
        parts.append(f'<line x1="{X(u0):.1f}" y1="{Y(gv):.1f}" x2="{X(u1):.1f}" y2="{Y(gv):.1f}" '
                     f'stroke="#e2e6e2" stroke-width="1"/>')
        gv += 1
    # Rooms: translucent mint fill
    for room in rooms:
        pts = " ".join(f"{X(x):.1f},{Y(y):.1f}" for x, y in room["polygon"])
        parts.append(f'<polygon data-area="{polygon_area(room["polygon"]):.3f}" points="{pts}" fill="#8fe3bd" fill-opacity="0.35" '
                     f'stroke="#2f8f6b" stroke-width="1.5"/>')
    # Walls: dark strokes
    for w in walls:
        parts.append(f'<line x1="{X(w["x1"]):.1f}" y1="{Y(w["y1"]):.1f}" '
                     f'x2="{X(w["x2"]):.1f}" y2="{Y(w["y2"]):.1f}" '
                     f'stroke="#23262b" stroke-width="6" stroke-linecap="round"/>')
    # Dimension labels on the longest walls.
    for w in labelled_walls(walls):
        mx = (X(w["x1"]) + X(w["x2"])) / 2
        my = (Y(w["y1"]) + Y(w["y2"])) / 2
        ang = label_angle(w)
        parts.append(f'<text class="dimension" x="{mx:.1f}" y="{my - 10:.1f}" font-size="15" fill="#37414b" '
                     f'text-anchor="middle" transform="rotate({ang:.1f} {mx:.1f} {my:.1f})">'
                     f'{dimension_text(w, units)}</text>')
    # Openings: the wall stroke is cleared, then a door is drawn dashed and a window as a double line.
    for o in openings:
        ends = f'x1="{X(o["x1"]):.1f}" y1="{Y(o["y1"]):.1f}" x2="{X(o["x2"]):.1f}" y2="{Y(o["y2"]):.1f}"'
        parts.append(f'<line {ends} stroke="#fbfbf8" stroke-width="8"/>')
        if o["kind"] == "door":
            parts.append(f'<line class="opening opening-door" {ends} stroke="#a4561b" stroke-width="4" '
                         f'stroke-dasharray="9 6"/>')
        else:
            parts.append(f'<line class="opening opening-window" {ends} stroke="#2a6fb0" stroke-width="7"/>')
            parts.append(f'<line {ends} stroke="#fbfbf8" stroke-width="2.5"/>')
        mx = (X(o["x1"]) + X(o["x2"])) / 2
        my = (Y(o["y1"]) + Y(o["y2"])) / 2
        ang = label_angle(o)
        parts.append(f'<text class="opening-label" x="{mx:.1f}" y="{my + 20:.1f}" font-size="12" fill="#6b4a2f" '
                     f'text-anchor="middle" transform="rotate({ang:.1f} {mx:.1f} {my:.1f})">'
                     f'{opening_text(o, units)}</text>')
    for room in rooms:
        text = room_name_text(room)
        if text is None:
            continue
        cx, cy = room_label_point(room)
        parts.append(f'<text class="room-name" x="{X(cx):.1f}" y="{Y(cy):.1f}" font-size="14" fill="#1f5c45" '
                     f'text-anchor="middle">{text}</text>')
    for i, note in enumerate(notes):
        kind = "estimates-note" if note == ESTIMATES_NOTE else "coverage-note"
        parts.append(f'<text class="{kind}" x="{w_px - 12:.1f}" y="{footer + i * 16:.1f}" font-size="12" '
                     f'fill="#6b4a2f" text-anchor="end">{note}</text>')
    # Scale bar: one unit of the plan
    sx, sy = pad, footer - 24
    parts.append(f'<line x1="{sx}" y1="{sy}" x2="{sx + scale}" y2="{sy}" stroke="#23262b" stroke-width="3"/>')
    parts.append(f'<line x1="{sx}" y1="{sy - 5}" x2="{sx}" y2="{sy + 5}" stroke="#23262b" stroke-width="2"/>')
    parts.append(f'<line x1="{sx + scale}" y1="{sy - 5}" x2="{sx + scale}" y2="{sy + 5}" stroke="#23262b" stroke-width="2"/>')
    parts.append(f'<text x="{sx + scale / 2:.1f}" y="{sy - 8}" font-size="13" fill="#37414b" text-anchor="middle">'
                 f'{"1 m" if metric else "1 unit"}</text>')
    parts.append(f'<text x="{w_px - 12:.1f}" y="{h_px - 12:.1f}" font-size="11" fill="#55616c" '
                 f'text-anchor="end">{DISCLAIMERS[units]}</text>')
    parts.append("</svg>")
    return "\n".join(parts)


# ── DXF rendering ─────────────────────────────────────────────────────────────

# (name, AutoCAD colour index). Layer 0 is the one every DXF has.
DXF_LAYERS = (("0", 7), ("WALLS", 7), ("ROOMS", 3), ("DIMENSIONS", 5), ("NOTES", 8))
DXF_UNIT_NOTES = {
    "m": "Drawing units: metres (1 drawing unit = 1 m)",
    "m-estimated": "Drawing units: approximate metres (1 drawing unit = about 1 m)",
    "session": "Drawing units: AR session units, not known to be metres",
    "cloud": "Drawing units: point cloud units, not known to be metres",
}
DXF_AXES_NOTE = "Axes: +X right and +Y up the page, as in the SVG, looking down. Not geo-referenced: +Y is not north."
# $INSUNITS: 0 unitless, 6 metres.
DXF_INSUNITS_UNITLESS, DXF_INSUNITS_METRES = 0, 6
# Text sizes in plan units, matching the SVG at its 100 px per unit: a 15 px label, 10 px off its wall.
DXF_LABEL_HEIGHT = 0.15
DXF_LABEL_OFFSET = 0.10
DXF_NOTE_HEIGHT = 0.11
DXF_NOTE_PITCH = 0.2
# Roughly how wide a character of the STANDARD text style is, as a share of its height: for the drawing's extents only.
DXF_CHAR_ASPECT = 0.8


def _dxf_number(value):
    # Adding 0.0 turns a negative zero into zero.
    return f"{round(float(value), 6) + 0.0:.6f}"


def _dxf_point(x, y, first_code=10):
    """The group codes of one point: x at `first_code`, y ten above it, z (always 0) twenty above."""
    return [(first_code, _dxf_number(x)), (first_code + 10, _dxf_number(y)), (first_code + 20, _dxf_number(0.0))]


def _dxf_text(layer, x, y, height, text, rotation=None):
    """A TEXT entity. With a `rotation` it is centred on (x, y); without, it starts there and runs level."""
    pairs = [(0, "TEXT"), (8, layer), *_dxf_point(x, y), (40, _dxf_number(height)), (1, text), (7, "STANDARD")]
    if rotation is not None:
        # 72 = 1 centres the text on the second alignment point.
        pairs += [(50, _dxf_number(rotation)), (72, 1), *_dxf_point(x, y, first_code=11)]
    return pairs


def render_dxf(walls, rooms, bounds, units="cloud", openings=(), missing=()):
    """The plan as an ASCII R12 DXF (see the module docstring for its layers, axes and units).

    `walls`, `rooms`, `bounds` and `openings` are what render_svg takes. Only numbers and this module's fixed text are written,
    so the file is plain ASCII.
    """
    entities = []
    extent = []  # every point something is drawn at, for $EXTMIN and $EXTMAX

    for w in walls:
        entities += [(0, "LINE"), (8, "WALLS"), *_dxf_point(w["x1"], w["y1"]),
                     *_dxf_point(w["x2"], w["y2"], first_code=11)]
        extent += [(w["x1"], w["y1"]), (w["x2"], w["y2"])]

    for room in rooms:
        # R12 has no LWPOLYLINE: a POLYLINE, its VERTEX list and a SEQEND. 66 says vertices follow, 70 = 1 closes it.
        entities += [(0, "POLYLINE"), (8, "ROOMS"), (66, 1), *_dxf_point(0.0, 0.0), (70, 1)]
        for x, y in room["polygon"]:
            entities += [(0, "VERTEX"), (8, "ROOMS"), *_dxf_point(x, y)]
            extent.append((x, y))
        entities += [(0, "SEQEND"), (8, "ROOMS")]

    for w in labelled_walls(walls):
        # DXF counts angles counter-clockwise, SVG clockwise.
        rotation = (-label_angle(w)) % 360.0
        theta = math.radians(rotation)
        x = (w["x1"] + w["x2"]) / 2 - math.sin(theta) * DXF_LABEL_OFFSET
        y = (w["y1"] + w["y2"]) / 2 + math.cos(theta) * DXF_LABEL_OFFSET
        text = dimension_text(w, units)
        entities += _dxf_text("DIMENSIONS", x, y, DXF_LABEL_HEIGHT, text, rotation)
        half = len(text) * DXF_LABEL_HEIGHT * DXF_CHAR_ASPECT / 2
        extent += [(x - half, y - half), (x + half, y + half)]

    openings = drawable_openings(openings)
    for o in openings:
        entities += [(0, "LINE"), (8, "OPENINGS"), *_dxf_point(o["x1"], o["y1"]),
                     *_dxf_point(o["x2"], o["y2"], first_code=11)]
        rotation = (-label_angle(o)) % 360.0
        theta = math.radians(rotation)
        # Below the line, where the wall's own length label is not.
        x = (o["x1"] + o["x2"]) / 2 + math.sin(theta) * 2 * DXF_LABEL_OFFSET
        y = (o["y1"] + o["y2"]) / 2 - math.cos(theta) * 2 * DXF_LABEL_OFFSET
        text = opening_text(o, units)
        entities += _dxf_text("OPENINGS", x, y, DXF_NOTE_HEIGHT, text, rotation)
        half = len(text) * DXF_NOTE_HEIGHT * DXF_CHAR_ASPECT / 2
        extent += [(o["x1"], o["y1"]), (o["x2"], o["y2"]), (x - half, y - half), (x + half, y + half)]

    named = False
    for room in rooms:
        text = room_name_text(room)
        if text is None:
            continue
        named = True
        cx, cy = room_label_point(room)
        entities += _dxf_text("ROOMS", cx, cy, DXF_LABEL_HEIGHT, text, 0.0)
        half = len(text) * DXF_LABEL_HEIGHT * DXF_CHAR_ASPECT / 2
        extent += [(cx - half, cy), (cx + half, cy + DXF_LABEL_HEIGHT)]

    (u0, v0), _ = bounds
    notes = ["Companion Scan floor plan", DISCLAIMERS[units], DXF_UNIT_NOTES[units], DXF_AXES_NOTE]
    if any("widthM" not in o for o in openings) or named:
        notes.append(ESTIMATES_NOTE)
    notes.extend(coverage_notes(missing))
    # The OPENINGS layer is in the table only when something is drawn on it.
    layers = DXF_LAYERS + ((("OPENINGS", 6),) if openings else ())
    for i, note in enumerate(notes):
        y = v0 - DXF_NOTE_PITCH * (i + 1)
        entities += _dxf_text("NOTES", u0, y, DXF_NOTE_HEIGHT, note)
        extent += [(u0, y), (u0 + len(note) * DXF_NOTE_HEIGHT * DXF_CHAR_ASPECT, y + DXF_NOTE_HEIGHT)]

    xs, ys = [p[0] for p in extent], [p[1] for p in extent]
    insunits = DXF_INSUNITS_METRES if units in METRIC_UNITS else DXF_INSUNITS_UNITLESS
    pairs = [
        (0, "SECTION"), (2, "HEADER"),
        (9, "$ACADVER"), (1, "AC1009"),
        (9, "$INSBASE"), *_dxf_point(0.0, 0.0),
        (9, "$EXTMIN"), *_dxf_point(min(xs), min(ys)),
        (9, "$EXTMAX"), *_dxf_point(max(xs), max(ys)),
        (9, "$INSUNITS"), (70, insunits),
        (0, "ENDSEC"),
        (0, "SECTION"), (2, "TABLES"),
        (0, "TABLE"), (2, "LTYPE"), (70, 1),
        (0, "LTYPE"), (2, "CONTINUOUS"), (70, 0), (3, "Solid line"), (72, 65), (73, 0), (40, _dxf_number(0.0)),
        (0, "ENDTAB"),
        (0, "TABLE"), (2, "LAYER"), (70, len(layers)),
    ]
    for name, colour in layers:
        pairs += [(0, "LAYER"), (2, name), (70, 0), (62, colour), (6, "CONTINUOUS")]
    pairs += [
        (0, "ENDTAB"),
        (0, "TABLE"), (2, "STYLE"), (70, 1),
        (0, "STYLE"), (2, "STANDARD"), (70, 0), (40, _dxf_number(0.0)), (41, _dxf_number(1.0)),
        (50, _dxf_number(0.0)), (71, 0), (42, _dxf_number(DXF_LABEL_HEIGHT)), (3, "txt"), (4, ""),
        (0, "ENDTAB"),
        (0, "ENDSEC"),
        (0, "SECTION"), (2, "BLOCKS"), (0, "ENDSEC"),
        (0, "SECTION"), (2, "ENTITIES"),
        *entities,
        (0, "ENDSEC"),
        (0, "EOF"),
    ]
    # A DXF is pairs of lines: the group code, right-aligned in three columns, then its value.
    return "".join(f"{code:>3}\n{value}\n" for code, value in pairs)


def write_dxf(path, walls, rooms, bounds, units, openings=(), missing=()):
    """The plan's DXF at `path`, an extra beside the JSON and SVG.

    One that cannot be written is said on stderr, which server/floor_plan.ts puts in the manifest, and fails nothing.
    No part of a drawing is left behind.
    """
    opened = False
    try:
        dxf = render_dxf(walls, rooms, bounds, units, openings, missing)
        # ASCII, with the newlines as written on every platform.
        with open(path, "w", encoding="ascii", newline="") as f:
            opened = True
            f.write(dxf)
    except (OSError, ValueError) as exc:
        if opened:
            with contextlib.suppress(OSError):
                os.remove(path)
        print(f"floor-plan: DXF not written: {exc}", file=sys.stderr)


# ── Drawing a plan again ──────────────────────────────────────────────────────

def draw_from_plan(plan_path, out_svg, out_dxf):
    """The SVG (and DXF) of a plan JSON this worker wrote, with the openings and room names added to it since."""
    try:
        with open(plan_path, encoding="utf-8") as f:
            plan = json.load(f)
        units = plan["units"] if plan.get("units") in DISCLAIMERS else "cloud"
        walls, rooms = plan["walls"], plan["rooms"]
        openings = drawable_openings(plan.get("openings"))
        bounds = drawing_bounds(walls, rooms, openings)
        missing = plan.get("missingCoverage", ())
        svg = render_svg(walls, rooms, bounds, units, openings, missing)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError, ZeroDivisionError) as exc:
        print(f"floor-plan: cannot draw the plan: {exc!r}", file=sys.stderr)
        sys.exit(EXIT_BAD_INPUT)
    with open(out_svg, "w") as f:
        f.write(svg)
        f.write("\n")
    if out_dxf:
        write_dxf(out_dxf, walls, rooms, bounds, units, openings, missing)


# ── Main ──────────────────────────────────────────────────────────────────────

def _exit_with_parent() -> None:
    """Stop this worker when the server that started it is gone (_exit_with_parent.py, deployed beside it)."""
    try:
        try:
            from _exit_with_parent import exit_with_parent
        except ImportError:
            # It is a sibling of this file, and this directory is not on sys.path under python -P or -I.
            sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
            from _exit_with_parent import exit_with_parent
    except ImportError:
        print(
            "floor-plan: _exit_with_parent.py is not beside this worker, so it keeps running if the server is killed",
            file=sys.stderr,
        )
        return
    exit_with_parent("floor-plan")


def main():
    _exit_with_parent()
    ap = argparse.ArgumentParser(description="Floor-plan extraction from a LingBot-Map point cloud")
    ap.add_argument("--ply", help="binary-LE PLY (float x/y/z first); required without --from-plan")
    ap.add_argument("--out-json", help="required without --from-plan")
    ap.add_argument("--from-plan", default=None, help="draw this plan JSON again instead of reading a point cloud")
    ap.add_argument("--out-svg", required=True)
    ap.add_argument("--out-dxf", default=None, help="also write the plan as an ASCII R12 DXF")
    ap.add_argument("--min-wall-m", type=float, default=0.5)
    ap.add_argument("--grid-cell-m", type=float, default=0.02)
    ap.add_argument("--up-axis", choices=["auto", "x", "y", "z"], default="auto")
    ap.add_argument("--transform", default=None,
                    help="row-major 4x4, 16 comma-separated numbers, applied to every point first")
    ap.add_argument("--units", choices=sorted(DISCLAIMERS), default="cloud",
                    help="what one unit of the (transformed) cloud is worth")
    args = ap.parse_args()
    if args.from_plan is not None:
        draw_from_plan(args.from_plan, args.out_svg, args.out_dxf)
        return
    if args.ply is None or args.out_json is None:
        ap.error("--ply and --out-json are required without --from-plan")

    try:
        xyz = read_lingbot_ply(args.ply)
    except (OSError, ValueError) as exc:
        print(f"floor-plan: cannot read the point cloud: {exc}", file=sys.stderr)
        sys.exit(EXIT_BAD_INPUT)
    if xyz.shape[0] < 100:
        print(f"floor-plan: too few points ({xyz.shape[0]})", file=sys.stderr)
        sys.exit(EXIT_BAD_INPUT)
    if args.transform is not None:
        try:
            rot, trans = parse_transform(args.transform)
        except ValueError as exc:
            print(f"floor-plan: {exc}", file=sys.stderr)
            sys.exit(EXIT_BAD_INPUT)
        xyz = xyz @ rot.T + trans

    up = pick_up_axis(xyz, args.up_axis)
    heights = xyz[:, up]
    # Trimming outliers gives a search band for walls, never evidence of a floor or ceiling.
    low, high = np.percentile(heights, [0.5, 99.5])
    band_lo, band_hi = low + 0.4, high - 0.3
    if band_hi <= band_lo:  # low-ceiling / degenerate scan: use the middle half
        band_lo = low + 0.25 * (high - low)
        band_hi = low + 0.75 * (high - low)
    band = xyz[(heights >= band_lo) & (heights <= band_hi)]

    walls, theta0 = [], 0.0
    walls_out, rooms_out = [], []
    grid_cell = args.grid_cell_m
    if band.shape[0] >= 100:
        occ, origin, grid_cell = occupancy_grid(to_plan(band, up), band[:, up], args.grid_cell_m)
        occ = morph_cleanup(occ)
        cells = np.argwhere(occ)
        if cells.shape[0] >= 30:
            cells_m = cells.astype(np.float64) * grid_cell + np.array(origin) + grid_cell / 2
            # Bound the RANSAC cost on huge (outdoor/degenerate) scans: a 2cm
            # grid keeps a deterministic stride subsample line-accurate.
            fit_cells = cells_m
            if fit_cells.shape[0] > 60000:
                fit_cells = fit_cells[::int(math.ceil(fit_cells.shape[0] / 60000))]
            walls, theta0 = snap_rectilinear(extract_walls(fit_cells, args.min_wall_m))
            for w in walls:
                walls_out.append({
                    "x1": round(float(w["a"][0]), 3),
                    "y1": round(float(w["a"][1]), 3),
                    "x2": round(float(w["b"][0]), 3),
                    "y2": round(float(w["b"][1]), 3),
                    "lengthM": round(w["length"], 3),
                })
            poly, method = close_room(walls, theta0)
            if poly:
                rooms_out.append({
                    "polygon": [[round(x, 3), round(y, 3)] for x, y in poly],
                    "areaM2": round(polygon_area(poly), 2),
                    "method": method,
                })

    uv = to_plan(xyz, up)
    floor_z, ceil_z = supported_surfaces(uv, heights, walls, theta0, low, high)
    levels = intermediate_slab(uv, heights, floor_z, ceil_z)
    if levels:
        rooms_out = []
        ceil_z = None
    elif not rooms_out and len(walls) >= 3:
        contour = dense_room(uv, heights, floor_z, ceil_z, args.min_wall_m)
        if not contour and abs(theta0) > math.radians(5):
            # A diagonal run of raster cells can create a tiny staircase at a real corner.
            # Recheck in the dominant wall frame with exactly the same support thresholds.
            # Ignore sub-degree wobble of the orientation vote on sparse or furnished walls.
            angle = math.radians(round(math.degrees(theta0)))
            c, s = math.cos(angle), math.sin(angle)
            frame = np.array([[c, -s], [s, c]])
            aligned = dense_room(uv @ frame, heights, floor_z, ceil_z, args.min_wall_m)
            if aligned:
                contour = (np.asarray(aligned) @ frame.T).tolist()
        if contour:
            polygon = [[round(x, 3), round(y, 3)] for x, y in contour]
            rooms_out.append({"polygon": polygon, "areaM2": round(polygon_area(polygon), 2),
                              "method": "supported-contour"})
            walls_out = [{"x1": a[0], "y1": a[1], "x2": b[0], "y2": b[1], "lengthM": round(math.dist(a, b), 3)}
                         for a, b in zip(polygon, polygon[1:] + polygon[:1])]
    section = measured_section(uv, heights, floor_z, ceil_z)
    area = round(sum(r["areaM2"] for r in rooms_out), 2) if rooms_out else None
    perimeter = round(sum(polygon_perimeter(r["polygon"]) for r in rooms_out), 2) if rooms_out else None
    missing = [key for key, value in (("floor", floor_z), ("ceiling", ceil_z), ("walls", area)) if value is None]
    plan = {
        "schemaVersion": 1,
        "tool": "floor-plan-worker",
        "disclaimer": DISCLAIMERS[args.units],
        "units": args.units,
        # 'scan': moved into the capture's AR session frame by --transform; 'cloud': LingBot's own frame.
        "frame": "scan" if args.transform is not None else "cloud",
        "upAxis": AXES[up],
        "gridCellM": round(grid_cell, 4),
        "floorZ": round(floor_z, 3) if floor_z is not None else None,
        "ceilingZ": round(ceil_z, 3) if ceil_z is not None else None,
        "ceilingHeightM": round(ceil_z - floor_z, 3) if None not in (floor_z, ceil_z) else None,
        **({"missingCoverage": missing} if missing else {}),
        "areaM2": area,
        "perimeterM": perimeter,
        "wallCount": len(walls_out),
        "walls": walls_out,
        "rooms": rooms_out,
        **({"possibleMultipleLevels": True} if levels else {}),
        **({"section": section} if section else {}),
        "pointCount": int(xyz.shape[0]),
        "bandPointCount": int(band.shape[0]),
        "params": {"minWallM": args.min_wall_m},
    }

    bounds = drawing_bounds(walls_out, rooms_out)
    svg = render_svg(walls_out, rooms_out, bounds, args.units, missing=missing)

    with open(args.out_json, "w") as f:
        json.dump(plan, f, indent=2)
        f.write("\n")
    with open(args.out_svg, "w") as f:
        f.write(svg)
        f.write("\n")
    if args.out_dxf:
        write_dxf(args.out_dxf, walls_out, rooms_out, bounds, args.units, missing=missing)
    print(f"floor-plan: {len(walls_out)} walls, area {area if area is not None else 'unavailable'}, "
          f"height {plan['ceilingHeightM'] or 'unavailable'} (units: {args.units})")


if __name__ == "__main__":
    main()
