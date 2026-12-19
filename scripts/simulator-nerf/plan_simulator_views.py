"""Request extra *discrete* stereo views for a weakly textured indoor map.

Usage: python plan_simulator_views.py CAPTURE_DIRECTORY > requested-poses.json
Only measured STAGE bounds are read. Output is [[xyz, xyzw], ...] in OpenXR
coordinates. These are simulator teleport targets. Use measured poses for
reconstruction. Wait for tracking and both images to settle at every stop.
"""

import argparse
from dataclasses import dataclass
from itertools import combinations
import json
import math
from pathlib import Path

import numpy as np

from supplement_path import (
    RADIUS, _Mesh, _box_corners, _floor_distances, _numeric, _orientation, _rotation, _triangles, matrix,
)


__all__ = ["matrix", "path", "plan"]


@dataclass(eq=False)
class Box:
    lo: np.ndarray
    hi: np.ndarray

    def aim(self, height=.5):
        return self.lo + (self.hi-self.lo) * [.5, height, .5]


def _frame(outline, spaces):
    # Work in a horizontal frame parallel to the longest wall. Keep STAGE
    # axes for already rectified maps with a few degrees of boundary noise.
    edges = np.roll(outline, -1, axis=0)-outline
    x, z = edges[np.argmax(np.linalg.norm(edges, axis=1))]
    angle = math.remainder(math.atan2(z, x), math.pi/2)
    if abs(angle) < math.radians(2):
        angle = 0
    c, s = math.cos(angle), math.sin(angle)
    axes = np.array([[c, 0, -s], [0, 1, 0], [s, 0, c]])
    footprint = np.insert(outline, 1, 0., axis=1) @ axes
    span = np.ptp(footprint, axis=0)
    if min(span[0], span[2]) < 1 or max(span) > 100:
        raise ValueError("Expected an indoor floor outline in metres")
    center = (footprint.min(axis=0)+footprint.max(axis=0))/2
    narrow = max(span)/min(span[0], span[2]) >= 1.65
    if narrow:
        if span[0] > span[2]:
            axes = axes[:, [2, 1, 0]]
    else:
        # Aim local +Z towards a window, or the free-standing unit on
        # the opposite wall from the main shelving if no window is tagged.
        ends = [s for s in spaces if s.get("label") == "WINDOW_FRAME"]
        if not ends:
            ends = [s for s in spaces if s.get("label") == "OTHER" and "box3" in s]
        if not ends:
            raise ValueError("No end-wall landmark for opposing views")
        offsets = np.array([_numeric(s.get("origin"), (3,), "end-wall anchor") for s in ends]) @ axes - center
        side = max(offsets, key=lambda p: max(abs(p[0]), abs(p[2])))
        if abs(side[0]) > abs(side[2]):
            axes = axes[:, [2, 1, 0]]
            side = side[[2, 1, 0]]
        if side[2] < 0:
            axes[:, 2] *= -1
    return axes, narrow


def _anchors(corners, axes):
    boxes, furniture, lamps, units = [], [], [], []
    # Rotate the original corners to avoid inflating previously aligned boxes.
    for item, vertices in corners:
        label = item.get("label")
        local = vertices @ axes
        box = Box(local.min(axis=0), local.max(axis=0))
        boxes.append(box)
        if label == "STORAGE":
            furniture.append(box)
        elif label == "LAMP":
            lamps.append(box)
        elif label in ("OTHER", "TABLE", "DESK", "COUCH"):
            units.append(box)
    if not 2 <= len(furniture) <= 128:
        raise ValueError("Expected 2–128 storage anchors for a supplemental survey")
    furniture.sort(key=lambda box: tuple(box.aim()))
    return furniture, lamps, units, boxes


def _cluster(furniture):
    def gap(pair):
        a, b = pair
        distances = np.maximum(0, np.maximum(a.lo-b.hi, b.lo-a.hi))
        return np.linalg.norm(distances[[0, 2]])
    return min(combinations(furniture, 2), key=gap)


def _aisle(foot, base, furniture, art):
    """Four lateral passes. Start wide for context, then resolve individual fronts."""
    front, back = sorted(_cluster(furniture), key=lambda b: b.aim()[2])
    pair = (front.aim(.85)+back.aim(.85))/2
    end = foot[:, 2].max()
    nearby = [b for b in furniture if abs(b.aim()[2]-end) < 1]
    opposite = min(nearby, key=lambda b: b.aim()[0]).aim(.85) if nearby else pair
    pictures = [p for p in art if abs(p[2]-end) < 1]
    wall = np.mean(pictures, axis=0) if pictures else opposite
    targets = [.60*pair+.24*opposite+.16*wall, .85*pair+.15*opposite,
               .65*back.aim(.85)+.35*front.aim(.85), .72*front.aim(.85)+.28*back.aim(.85)]
    left = foot[:, 0].min()+.64
    right = min(foot[:, 0].max()-.75, front.lo[0]-.20)
    lip = min(front.lo[2], back.lo[2])
    for leg, (setback, height) in enumerate([(1.70, 1.47), (1.06, 1.13), (.64, 1.70), (.25, 1.33)]):
        limit = right if leg < 3 else min(right, front.lo[0]-.46)
        for t in np.linspace(0, 1, 10):
            f = t if leg % 2 == 0 else 1-t
            x = left+(limit-left)*f
            z = lip-setback+.13*math.sin(math.pi*f)
            y = base+height+.06*math.cos(math.pi*f)
            target = targets[leg].copy()
            if leg == 3:
                target[1] += max(0, f-.56)*.3
            yield np.array([x, y, z]), target


def _bay(foot, base, furniture):
    """Sweep across the narrower arm of a concave room, facing a tall landmark."""
    # For an L outline the inner corner marks where the two arms meet.
    poly = foot[:, [0, 2]]
    edge = np.roll(poly, -1, axis=0)-poly
    prev = np.roll(edge, 1, axis=0)
    turn = prev[:, 0]*edge[:, 1]-prev[:, 1]*edge[:, 0]
    area = np.sum(poly[:, 0]*edge[:, 1]-poly[:, 1]*edge[:, 0])
    corners = np.flatnonzero(turn*np.sign(area) < -.05)
    if len(corners) != 1:
        return None
    inner = foot[corners[0]]
    tallest = max(furniture, key=lambda box: box.hi[1]-box.lo[1])
    target = tallest.aim()
    # The narrow arm fits between the inset corner and its opposite wall.
    # Sweep perpendicular to the longest dimension of the floor.
    along = max((0, 2), key=lambda i: np.ptp(foot[:, i]))
    across = 2-along
    outside = foot[:, across].min() if target[across] < inner[across] else foot[:, across].max()
    sign = np.sign(inner[along]-target[along])
    lo, hi = sorted((outside, inner[across]))
    if hi-lo < 1.6 or not sign:
        raise ValueError("Insufficient space in recessed arm")
    views = []
    for n, (distance, level) in enumerate([(1.15, 1.32), (1.5, 1.63), (1.9, 1.38), (2.35, 1.57)]):
        lane = np.linspace(lo+.38, hi-.38, 8)
        for x in lane[::-1] if n % 2 else lane:
            head = target.copy()
            head[across] = x
            head[along] += sign*distance
            head[1] = base+level
            views.append((head, target))
    return views


def _perimeter(foot, base, furniture, lamps, units, art):
    """Two cross-room and two oblique views of the shelving and wall landmarks."""
    rear = min(furniture, key=lambda b: b.lo[2])
    shelf = min((b for b in furniture if b is not rear), key=lambda b: b.lo[0])
    others = units + [b for b in furniture if b not in (rear, shelf)]
    if not others:
        raise ValueError("Missing third furniture anchor for opposing passes")
    unit = max(others, key=lambda b: b.hi[2])
    lamp = min(lamps, key=lambda b: np.linalg.norm(b.aim()-rear.aim())) if lamps else rear
    paint = min(art, key=lambda p: p[0]) if art else shelf.aim(.85)
    east, left = foot[:, 0].max()-.56, shelf.hi[0]+.56
    near, mid = unit.lo[2]-.55, lamp.hi[2]+.52

    def blend(a, b, t):
        return (1-t)*a+t*b

    for leg in range(4):
        for t in np.linspace(0, 1, 11):
            f = math.sin(math.pi*t)
            if leg == 0:
                x, z = blend(left, east, t), near-.29*f
                y = 1.49+.15*f-.16*t
                target = blend(lamp.aim(.85), rear.aim(.61), .47+.40*t)
            elif leg == 1:
                x, z = east-.19-.31*f, blend(rear.hi[2]+.55, near+.46, t)
                y = 1.48+.09*t
                target = blend(lamp.aim(.85), paint, .30+.66*t)
            elif leg == 2:
                x, z = east-.47+.46*f, blend(near+.61, rear.hi[2]+.49, t)
                y = 1.70-.33*t
                target = blend(paint, shelf.aim(.54), .38+.62*t)
            else:
                x, z = blend(east-.03, left, t), mid+.09*math.cos(2*math.pi*t)
                y = 1.19+.37*t
                target = blend(shelf.aim(.54), unit.aim(.6), .37+.60*t)
            yield np.array([x, base+y, z]), target


def _check(poses, outline, boxes, axes, base, height, mesh):
    heads = np.array([p for p, _ in poses])
    # Bound interpolation work even when an anchor has a corrupt position.
    horizontal = heads[:, [0, 2]]
    if (not np.isfinite(heads).all() or (horizontal < outline.min(axis=0)).any()
            or (horizontal > outline.max(axis=0)).any()):
        raise ValueError("Views cross a measured room boundary")
    distances = np.linalg.norm(heads[:, None]-heads[None, :], axis=2)
    np.fill_diagonal(distances, np.inf)
    if distances.min() <= .1:
        raise ValueError("Insufficient stereo viewpoint separation")
    # Also guard the straight chords between stops. Every point is at
    # most 1 cm from a sample, so increase the head radius by that error.
    radius = RADIUS+.01
    sweep = np.vstack([np.linspace(a, b, 1+math.ceil(np.linalg.norm(a-b)/.02))
                       for a, b in zip(heads, heads[1:])])
    inside, wall = _floor_distances(outline, sweep[:, [0, 2]])
    if (not inside.all() or wall.min() <= radius or sweep[:, 1].min() <= base+radius
            or sweep[:, 1].max() >= base+height-radius):
        raise ValueError("Views cross a measured room boundary")
    local = sweep @ axes
    for box in boxes:
        delta = np.maximum(0, np.maximum(box.lo-local, local-box.hi))
        if np.linalg.norm(delta, axis=1).min() <= radius:
            raise ValueError("Views intersect a measured box")
    if any(mesh._near(p, radius) for p in sweep):
        raise ValueError("Views intersect the measured mesh")
    for i, (_, q) in enumerate(poses):
        if not mesh.clear(heads[i], _rotation(q)):
            raise ValueError(f"Unsupported stereo frustum at stop {i}")


def plan(reference, spaces, triangles):
    """Select a survey from measured geometry or fail without returning a partial route."""
    floor = reference.get("floor") if isinstance(reference, dict) else None
    if not isinstance(floor, dict) or not isinstance(floor.get("xz"), list) or not 3 <= len(floor["xz"]) <= 4096:
        raise ValueError("Invalid floor reference")
    outline = _numeric(floor["xz"], (len(floor["xz"]), 2), "floor outline")
    base, height = _numeric([floor.get("elevationM"), reference.get("heightM")], (2,), "vertical bounds")
    corners = list(_box_corners(spaces))
    for item in spaces:
        if "box3" in item or item.get("label") in ("WALL_ART", "WINDOW_FRAME"):
            if item.get("locateResult", 0) != 0 or item.get("box3Result", 0) != 0:
                raise ValueError("Invalid measured anchor")
    axes, narrow = _frame(outline, spaces)
    furniture, _, _, _ = _anchors(corners, axes)
    footprint = np.insert(outline, 1, 0., axis=1)
    local = footprint @ axes
    center = (local.max(axis=0)+local.min(axis=0))/2
    if narrow:
        # Put the tightest pair at the positive end and to the right.
        a, b = _cluster(furniture)
        offset = (a.aim()+b.aim())/2-center
        for k in (0, 2):
            if offset[k] < 0:
                axes[:, k] *= -1
    else:
        # Place the side unit on the left, even in mirrored layouts.
        if max(furniture, key=lambda b: b.aim()[2]).aim()[0] > center[0]:
            axes[:, 0] *= -1
    furniture, lamps, units, boxes = _anchors(corners, axes)
    art = [_numeric(item.get("origin"), (3,), "wall art") @ axes
           for item in spaces if item.get("label") == "WALL_ART"]
    views = _bay(footprint @ axes, base, furniture) or (_aisle(footprint @ axes, base, furniture, art) if narrow else
             _perimeter(footprint @ axes, base, furniture, lamps, units, art))
    poses = []
    for head, target in views:
        # Oblique passes can meet an earlier lane at nearly the same height.
        # Offset the later stop vertically before aiming it at the same target.
        if poses:
            previous = np.array([p for p, _ in poses])
            nearest = previous[np.argmin(np.linalg.norm(previous-axes @ head, axis=1))]
            if np.linalg.norm(nearest-axes @ head) <= .10:
                head[1] += .12 if head[1] >= nearest[1] else -.12
        direction = axes @ (target-head)
        distance = np.linalg.norm(direction[[0, 2]])
        if distance < 1e-6 or not np.isfinite(direction).all():
            raise ValueError("Degenerate camera target")
        pitch = math.degrees(math.atan2(direction[1], distance))
        q = np.asarray(_orientation(direction[[0, 2]], pitch))
        if poses and np.dot(q, poses[-1][1]) < 0:
            q = -q
        poses.append([(axes @ head).tolist(), q.tolist()])
    _check(poses, outline, boxes, axes, base, height, _Mesh(triangles))
    return poses


def path(room):
    """Simulator harness entry point. Never read prior tracks, images or test poses."""
    bounds = Path(room) / "bounds"

    def read(name):
        file = bounds / name
        if file.is_symlink() or not file.is_file() or file.stat().st_size > 8*1024**2:
            raise ValueError(f"Expected a bounded regular file for {name}")
        return json.loads(file.read_text())

    reference = read("floor-reference.json")
    anchors = read("spaces.json")
    spaces = anchors.get("spaces") if isinstance(anchors, dict) else None
    if not isinstance(spaces, list) or not all(isinstance(s, dict) for s in spaces):
        raise ValueError("Missing room anchors")
    return plan(reference, spaces, _triangles(bounds, spaces))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture_directory", type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(path(args.capture_directory), allow_nan=False))
    except (OSError, ValueError) as error:
        parser.error(str(error))
