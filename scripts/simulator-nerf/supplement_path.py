"""Plan the texture-only stereo pass for the desktop Meta XR Simulator capture harness.

The harness imports path(room) and matrix(eye). These are requested synthetic viewpoints,
never measurements or substitutes for the poses and images returned by OpenXR.
"""

import json
import math
import os
from pathlib import Path

import numpy as np


# A waist-height lens alone can skim over furniture. Aim across the gap between
# the level wall views and the steep floor views without losing the room horizon.
WAIST_PITCHES = (-16, -22, -18, -20)


def _rotation(q):
    x, y, z, w = np.array(q) / np.linalg.norm(q)
    return np.array([
        [1 - 2*y*y - 2*z*z, 2*x*y - 2*z*w, 2*x*z + 2*y*w],
        [2*x*y + 2*z*w, 1 - 2*x*x - 2*z*z, 2*y*z - 2*x*w],
        [2*x*z - 2*y*w, 2*y*z + 2*x*w, 1 - 2*x*x - 2*y*y],
    ])


def matrix(eye):
    """Convert OpenXR xyz, xyzw to an OpenGL camera-to-world matrix."""
    m = np.eye(4)
    m[:3, :3] = _rotation(eye[3:])
    m[:3, 3] = eye[:3]
    return m.tolist()


def _grid(outline):
    xs, zs = [np.linspace(min(axis), max(axis), 71) for axis in outline.T]
    x, z = [axis.ravel() for axis in np.meshgrid(xs, zs)]
    grid = np.array([x, z]).T
    inside = np.zeros(len(x), bool)
    edge = np.full(len(x), np.inf)
    for a, b in zip(outline, np.roll(outline, -1, axis=0)):
        e = b - a
        if np.linalg.norm(e) < 1e-6:
            continue
        if abs(e[1]) > 1e-9:
            inside ^= ((a[1] > z) != (b[1] > z)) & (x < a[0] + (z-a[1])*e[0]/e[1])
        near = a + np.clip(((grid-a) @ e) / (e @ e), 0, 1)[:, None] * e
        edge = np.minimum(edge, np.linalg.norm(grid-near, axis=1))
    if not inside.any():
        raise ValueError("Empty floor boundary")
    score = edge - .08 * np.linalg.norm(grid-outline.mean(axis=0), axis=1)
    center = grid[np.argmax(np.where(inside, score, -np.inf))]
    return grid, inside, edge, center


def _bounds(spaces):
    for item in spaces:
        if "box3" not in item:
            continue
        raw = np.array(item["box3"])
        corners = np.indices((2, 2, 2)).reshape(3, -1).T * raw[3:] + raw[:3]
        loc = corners @ _rotation(item["rotation"]).T + item["origin"]
        yield loc.min(axis=0), loc.max(axis=0)


def _orientation(delta, pitch):
    yaw = math.atan2(-delta[0], -delta[1])
    tilt = math.radians(pitch)
    sy, cy = math.sin(yaw/2), math.cos(yaw/2)
    st, ct = math.sin(tilt/2), math.cos(tilt/2)
    return [cy*st, sy*ct, -sy*st, cy*ct]


def plan(prior, reference, spaces):
    if len(prior) != 72:
        raise ValueError("Expected 72 original poses")
    base = reference["floor"]["elevationM"]
    h = reference["heightM"]
    top = min(4, h - .45)
    if not np.isfinite(h) or top <= 1.12:
        raise ValueError("Insufficient clearance for the supplemental views")
    grid, inside, edge, center = _grid(np.array(reference["floor"]["xz"]))
    boxes = list(_bounds(spaces))
    furniture = [
        (lo, hi) for lo, hi in boxes
        if .22 < hi[1] - base < min(top-.25, 1.7) and np.prod((hi-lo)[[0, 2]]) > .16
    ]
    furniture.sort(key=lambda pair: -np.prod((pair[1]-pair[0])[[0, 2]]))
    extra, details = [], []
    for ring, height, count, offset in (("overhead", top, 12, 12), ("waist", 1.12, 4, 45)):
        y = base + height
        clearance = edge.copy()
        for lo, hi in boxes:
            if y > hi[1] + .3 or y < lo[1] - .3:
                continue
            delta = np.maximum(0, np.maximum(lo[[0, 2]]-grid, grid-hi[[0, 2]]))
            clearance = np.minimum(clearance, np.linalg.norm(delta, axis=1))
        minimum = min(.42, .55 * clearance[inside].max())
        if minimum <= .15:
            raise ValueError(f"No clear {ring} viewpoints")
        choices = inside & (clearance >= minimum)
        previous = np.array([pos for pos, _ in prior + extra])
        pts = np.insert(grid, 1, y, axis=1)
        separation = np.min(np.linalg.norm(pts[:, None, :] - previous[None, :, :], axis=2), axis=1)
        for i in range(count):
            ang = math.radians(offset + 360*i/count)
            direction = np.array([math.sin(ang), -math.cos(ang)])
            forward = (grid-center) @ direction
            side = np.abs((grid-center) @ np.array([-direction[1], direction[0]]))
            score = .5*forward - .65*side + 2.75*np.minimum(separation, 1.7) + .4*np.minimum(clearance, .85)
            # Keep the original overhead positions and focus every third view on a large box.
            if ring == "overhead" and i % 3 == 2 and furniture:
                lo, hi = furniture[(i//3) % len(furniture)]
                target = (lo+hi)[[0, 2]] / 2
                score = 2.1*np.minimum(separation, 1.8) - 1.9*np.linalg.norm(grid-target-.78*direction, axis=1)
                look = hi[1]
            else:
                target, look = center, base + .62
            idx = int(np.argmax(np.where(choices, score, -np.inf)))
            pos, delta = pts[idx], target-grid[idx]
            if np.linalg.norm(delta) < .05:
                delta = -direction
            if ring == "overhead":
                angle = math.degrees(math.atan2(y-look, np.linalg.norm(delta)))
                pitch = -round(float(np.clip(angle, 55, 80)), 2)
                if i % 3 == 1:
                    pitch = min(-68, pitch)
            else:
                pitch = WAIST_PITCHES[i]
            extra.append([pos.tolist(), _orientation(delta, pitch)])
            details.append(dict(
                index=len(extra)-1, ring=ring, syntheticHeightAboveFloorM=round(float(height), 6),
                pitchDegrees=pitch, minimumOutlineAndBoxClearanceM=round(float(clearance[idx]), 4),
                nearestEarlierHeadM=round(float(separation[idx]), 4),
            ))
            separation = np.minimum(separation, np.linalg.norm(pts-pos, axis=1))
    return extra, dict(
        source="Desktop Meta XR Simulator. Twelve overhead views and four shallow waist-height views. Synthetic only.",
        originalPoseCount=len(prior), newPoseCount=len(extra), heightM=h, newPositions=details,
    )


def path(room):
    """Called after bounds acquisition and before the first new capture in a room."""
    earlier = Path(os.environ["PREVIOUS_SIMULATOR"]) / room.name
    prior = json.loads((earlier / "trajectory.json").read_text())
    recorded = [json.loads(raw)["requested"] for raw in (earlier / "source.jsonl").read_text().splitlines()]
    if prior != recorded:
        raise ValueError("Original poses do not match the capture log")
    bounds = room / "bounds"
    original = earlier / "bounds"
    if sorted((bounds / "scene.csv").read_text().splitlines()) != sorted((original / "scene.csv").read_text().splitlines()):
        raise ValueError("Scene differs from the original capture")
    for name in ("floor.csv", "ceiling.csv"):
        if (bounds / name).read_bytes() != (original / name).read_bytes():
            raise ValueError(f"Mismatched {name}")
    reference = json.loads((bounds / "floor-reference.json").read_text())
    spaces = json.loads((bounds / "spaces.json").read_text())["spaces"]
    poses, summary = plan(prior, reference, spaces)
    trajectory = room / "trajectory.json"
    if trajectory.exists() and json.loads(trajectory.read_text()) != poses:
        raise ValueError("Start a fresh supplemental run. Existing poses differ.")
    (room / "replay.json").write_text(json.dumps(summary, indent=2) + "\n")
    return poses
