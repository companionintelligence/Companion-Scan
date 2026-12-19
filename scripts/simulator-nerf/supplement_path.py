"""Plan supplemental views or the full stereo trajectory for the desktop Meta XR Simulator capture harness.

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


def _numeric(value, shape, name):
    a = np.asarray(value)
    if a.shape != shape or a.dtype.kind not in 'iuf' or not np.isfinite(a).all():
        raise ValueError(f"Invalid {name}")
    return a.astype(float)


def _rotation(q):
    x, y, z, w = np.array(q) / np.linalg.norm(q)
    return np.array([
        [1 - 2*y*y - 2*z*z, 2*x*y - 2*z*w, 2*x*z + 2*y*w],
        [2*x*y + 2*z*w, 1 - 2*x*x - 2*z*z, 2*y*z - 2*x*w],
        [2*x*z - 2*y*w, 2*y*z + 2*x*w, 1 - 2*x*x - 2*y*y],
    ])


def matrix(eye):
    """Convert OpenXR xyz, xyzw to an OpenGL camera-to-world matrix."""
    eye = _numeric(eye, (7,), "eye pose")
    if not np.isclose(np.linalg.norm(eye[3:]), 1, atol=.001):
        raise ValueError("Expected unit eye rotation")
    m = np.eye(4)
    m[:3, :3] = _rotation(eye[3:])
    m[:3, 3] = eye[:3]
    return m.tolist()


def _floor_distances(outline, grid):
    x, z = grid.T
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
    return inside, edge


def _grid(outline):
    xs, zs = [np.linspace(min(axis), max(axis), 71) for axis in outline.T]
    x, z = [axis.ravel() for axis in np.meshgrid(xs, zs)]
    grid = np.array([x, z]).T
    inside, edge = _floor_distances(outline, grid)
    if not inside.any():
        raise ValueError("Empty floor boundary")
    score = edge - .08 * np.linalg.norm(grid-outline.mean(axis=0), axis=1)
    center = grid[np.argmax(np.where(inside, score, -np.inf))]
    return grid, inside, edge, center


def _box_corners(spaces):
    if not isinstance(spaces, list) or len(spaces) > 4096:
        raise ValueError("Invalid spaces list")
    for item in spaces:
        if not isinstance(item, dict):
            raise ValueError("Invalid spatial anchor")
        if "box3" not in item:
            continue
        raw = _numeric(item["box3"], (6,), "box")
        rotation = _numeric(item.get("rotation"), (4,), "box orientation")
        origin = _numeric(item.get("origin"), (3,), "box origin")
        if (raw[3:] < 0).any() or not np.isclose(np.linalg.norm(rotation), 1, atol=.001):
            raise ValueError("Invalid box size or rotation")
        corners = np.indices((2, 2, 2)).reshape(3, -1).T * raw[3:] + raw[:3]
        yield item, corners @ _rotation(rotation).T + origin


def _bounds(spaces):
    for _, loc in _box_corners(spaces):
        yield loc.min(axis=0), loc.max(axis=0)


def _orientation(delta, pitch):
    yaw = math.atan2(-delta[0], -delta[1])
    tilt = math.radians(pitch)
    sy, cy = math.sin(yaw/2), math.cos(yaw/2)
    st, ct = math.sin(tilt/2), math.cos(tilt/2)
    return [cy*st, sy*ct, -sy*st, cy*ct]


def _clearance(grid, edge, boxes, y, padding):
    """Distance to the outline or nearest box intersecting this camera height."""
    clear = edge.copy()
    for lo, hi in boxes:
        if y > hi[1] + padding or y < lo[1] - padding:
            continue
        delta = np.maximum(0, np.maximum(lo[[0, 2]] - grid, grid - hi[[0, 2]]))
        clear = np.minimum(clear, np.linalg.norm(delta, axis=1))
    return clear


def _arc(grid, inside, edge, center, boxes, base, height):
    """Twelve overlapping views near a medium-sized object, or a short lateral pass."""
    y = base + min(1.44, height - .45)
    clear = _clearance(grid, edge, boxes, y, .20)
    valid = inside & (clear > .17)
    if not valid.any():
        raise ValueError("No unobstructed arc positions")
    best = math.inf
    target = None
    for lo, hi in boxes:
        c = (lo + hi) / 2
        size = max(hi - lo)
        if not .15 < c[1] - base < 1.8 or size > 2.9 or size < .22:
            continue
        goal = c[[0, 2]]
        distance = np.linalg.norm(grid - goal, axis=1)
        eligible = valid & (distance > max(.79, size * .85)) & (distance < 2.6)
        for index in np.flatnonzero(eligible)[::9]:
            delta = grid[index] - goal
            radius = np.linalg.norm(delta)
            # Bound the entire arc's displacement from its midpoint.
            margin = clear[index] - .27 * radius
            pitch = math.degrees(math.atan2(c[1] - y, radius))
            if margin < .10 or pitch < -42:
                continue
            score = (abs(radius - max(1.3, 1.32 * size)) + .4 * abs(pitch + 18) / 25
                     - .24 * min(margin, 1) - .18 * min(1.15, size))
            if score < best:
                best, target = score, c
                bearing = math.atan2(delta[1], delta[0])
                angles = np.linspace(bearing - .26, bearing + .26, 12)
                locations = goal + radius * np.column_stack((np.cos(angles), np.sin(angles)))
                look, tilt = goal, pitch
    if target is None:
        # A sweep in empty space is not evidence of an object track.
        index = np.argmax(np.where(valid, clear, -np.inf))
        mid = grid[index]
        delta = mid - center
        if np.linalg.norm(delta) < 1:
            delta = np.array([1., 0.])
        width = min(.22, clear[index] - .10)
        locations = mid + np.linspace(-width, width, 12)[:, None] * np.array([delta[1], -delta[0]]) / np.linalg.norm(delta)
        look, tilt = mid - delta, -17
    poses = [[[float(p[0]), float(y), float(p[1])], _orientation(look - p, tilt)] for p in locations]
    return poses, None if target is None else target.tolist()


def _detail(grid, inside, edge, center, boxes, base, height):
    """Simulated high wall and ceiling survey, or a low orbit around furniture."""
    tall = height > 5
    poses = []
    for i in range(16):
        ceiling = tall and i >= 12
        if tall:
            y = base + height * (.75 if ceiling else .68 if i % 2 == 0 else .57)
            angle = math.radians(i * (90 if ceiling else 30))
        else:
            y = base + min(height * .48, .73 + .12 * (i % 3))
            angle = math.radians(i * 22.5)
        direction = np.array([math.cos(angle), math.sin(angle)])
        clear = _clearance(grid, edge, boxes, y, .12)
        usable = inside & (clear > .18)
        if not usable.any():
            usable = inside & (clear > 0)
        if not usable.any():
            raise ValueError("No unobstructed detail positions")
        if tall:
            # End the wall pass with the first bearing from the opposite side of
            # the centre. This covers the seam before tilting toward the ceiling.
            if i == 11:
                direction = np.array([1., 0.])
            offset = 1.26 if i % 3 != 2 else -1.26
            target = center + np.array([direction[1], -direction[0]]) * offset
            index = np.argmin(np.where(usable, np.linalg.norm(grid - target, axis=1), np.inf))
            pitch = 57 if ceiling else 12 if i % 3 == 1 else 0
        else:
            forward = (grid - center) @ direction
            side = np.abs((grid - center) @ np.array([-direction[1], direction[0]]))
            score = .8 * forward - .42 * side + .7 * np.minimum(clear, .65)
            if poses:
                previous = np.array([p for p, _ in poses])[:, [0, 2]]
                gap = np.linalg.norm(grid[:, None, :] - previous[None, :, :], axis=2).min(axis=1)
                score += 2.8 * np.minimum(gap, .9)
            index = np.argmax(np.where(usable, score, -np.inf))
            delta = center - grid[index]
            direction = -direction if np.linalg.norm(delta) < .20 else delta
            pitch = (-4, 4, -10, 10)[i % 4]
        x, z = grid[index]
        poses.append([[float(x), float(y), float(z)], _orientation(direction, pitch)])
    return poses


def plan(prior, reference, spaces, *, full=False):
    """Return the 16 supplemental views, or all 116 requested poses for a fresh simulator run."""
    if not isinstance(full, bool):
        raise ValueError("Choose full=True or omit it for the 16-view supplement")
    if not isinstance(prior, list) or len(prior) != 72:
        raise ValueError("Expected 72 original poses")
    for pose in prior:
        if not isinstance(pose, (tuple, list)) or len(pose) != 2:
            raise ValueError("Invalid prior pose")
        position, quaternion = pose
        _numeric(position, (3,), "prior position")
        if not np.isclose(np.linalg.norm(_numeric(quaternion, (4,), "prior rotation")), 1, atol=.001):
            raise ValueError("Expected unit prior rotation")
    floor = reference.get("floor") if isinstance(reference, dict) else None
    if not isinstance(floor, dict) or not isinstance(floor.get("xz"), list):
        raise ValueError("Invalid floor reference")
    base, h = _numeric([floor.get("elevationM"), reference.get("heightM")], (2,), "floor or height").tolist()
    if not 3 <= len(floor["xz"]) <= 4096:
        raise ValueError("Invalid outline length")
    outline = _numeric(floor["xz"], (len(floor["xz"]), 2), "floor outline")
    top = min(4, h - .45)
    if top <= 1.12:
        raise ValueError("Insufficient clearance for the supplemental views")
    grid, inside, edge, center = _grid(outline)
    boxes = list(_bounds(spaces))
    furniture = [
        (lo, hi) for lo, hi in boxes
        if .22 < hi[1] - base < min(top-.25, 1.7) and np.prod((hi-lo)[[0, 2]]) > .16
    ]
    furniture.sort(key=lambda pair: -np.prod((pair[1]-pair[0])[[0, 2]]))
    extra, details = [], []
    for ring, height, count, offset in (("overhead", top, 12, 12), ("waist", 1.12, 4, 45)):
        y = base + height
        clearance = _clearance(grid, edge, boxes, y, .3)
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
    report = dict(
        source="Desktop Meta XR Simulator. Twelve overhead views and four shallow waist-height views. Synthetic only.",
        originalPoseCount=len(prior), newPoseCount=len(extra), heightM=h, newPositions=details,
    )
    if not full:
        return extra, report
    arc, target = _arc(grid, inside, edge, center, boxes, base, h)
    detail = _detail(grid, inside, edge, center, boxes, base, h)
    report = dict(source="Desktop Meta XR Simulator. Full synthetic trajectory.",
                  originalPoseCount=len(prior), newPoseCount=len(extra) + len(arc) + len(detail),
                  heightM=h, texturePass=report)
    report["arc"] = {"target": target, "first": len(prior) + len(extra), "count": len(arc)}
    report["detail"] = {"first": report["arc"]["first"] + len(arc), "count": len(detail),
                        "mode": "high walls and ceiling" if h > 5 else "low orbit"}
    poses = list(prior) + extra + arc + detail
    report["requestedPoseCount"] = len(poses)
    return poses, report


def _triangles(bounds, spaces):
    """Read the one native XR_FB_triangle_mesh anchor in the current STAGE frame."""
    matches = [item for item in spaces if item.get("label") == "GLOBAL_MESH"]
    if len(matches) != 1:
        raise ValueError("Expected one native global mesh")
    mesh = matches[0]
    if mesh.get("meshResult") != 0 or mesh.get("locateResult") != 0:
        raise ValueError("No valid mesh in the current reference frame")
    count, indices = mesh.get("vertices"), mesh.get("indices")
    if (type(count) is not int or not 3 <= count < 500000 or
            type(indices) is not int or not 3 <= indices <= 1500000 or indices % 3):
        raise ValueError("Invalid mesh size")
    name = mesh.get("meshFile")
    if not isinstance(name, str) or not name or Path(name).name != name:
        raise ValueError("Invalid mesh filename")
    file = bounds / name
    length = 12*count + 4*indices
    if file.is_symlink() or not file.is_file() or file.stat().st_size != length:
        raise ValueError("Invalid mesh file")
    with file.open('rb') as stream:
        raw = stream.read(length+1)
    if len(raw) != length:
        raise ValueError("Mesh changed during read")
    points = np.frombuffer(raw, '<f4', 3*count).reshape(-1, 3)
    faces = np.frombuffer(raw, '<u4', indices, 12*count).reshape(-1, 3)
    if faces.max() >= count or not np.isfinite(points).all() or np.abs(points).max() >= 1000:
        raise ValueError("Invalid mesh vertex or index")
    origin = _numeric(mesh.get("origin"), (3,), "mesh origin")
    orientation = _numeric(mesh.get("rotation"), (4,), "mesh orientation")
    if not np.isclose(np.linalg.norm(orientation), 1, atol=.001):
        raise ValueError("Invalid mesh rotation")
    return (points @ _rotation(orientation).T + origin)[faces]


# The simulator's 60 mm stereo baseline lies entirely inside this sphere.
# A 180 mm radius leaves at least 150 mm of space around each lens.
HALF_IPD = .03
RADIUS = .18


class _Mesh:
    def __init__(self, faces):
        self.faces = faces
        self.lo, self.hi = faces.min(axis=1), faces.max(axis=1)
        self.minimum, self.maximum = self.lo.min(axis=0), self.hi.max(axis=0)
        a, b, c = faces.transpose(1, 0, 2)
        self.u, self.v = b-a, c-a
        self.normal = np.cross(self.u, self.v)

    def _near(self, head, radius=RADIUS):
        # An axis ray can miss a slanted surface right next to a camera.
        # Test the closest point on the face and on each of its edges.
        possible = ((self.lo <= head + radius) & (self.hi >= head - radius)).all(axis=1)
        tri = self.faces[possible]
        if not len(tri):
            return False
        edges = np.roll(tri, -1, axis=1) - tri
        delta = head - tri
        t = (edges*delta).sum(axis=2) / np.maximum(1e-20, (edges*edges).sum(axis=2))
        nearest = delta - np.clip(t, 0, 1)[:, :, None] * edges
        if ((nearest*nearest).sum(axis=2) < radius**2).any():
            return True
        normal = np.cross(edges[:, 0], edges[:, 1])
        inside = (np.cross(edges, delta) * normal[:, None]).sum(axis=2) >= 0
        offset = (delta[:, 0] * normal).sum(axis=1)
        return (inside.all(axis=1) & (offset**2 < radius**2 * (normal*normal).sum(axis=1))).any()

    def _enclosed(self, eye):
        # Intersect the three axis lines with native triangles using barycentric
        # coordinates in the other two axes. Test both sides regardless of winding.
        overlaps = (self.lo <= eye) & (self.hi >= eye)
        for k in range(3):
            i, j = (k+1) % 3, (k+2) % 3
            hit = overlaps[:, i] & overlaps[:, j]
            a, u, v = self.faces[hit, 0], self.u[hit], self.v[hit]
            det = u[:, i]*v[:, j] - u[:, j]*v[:, i]
            usable = np.abs(det) > 1e-12
            det = np.where(usable, det, 1)
            x, y = eye[i]-a[:, i], eye[j]-a[:, j]
            p = (x*v[:, j] - y*v[:, i]) / det
            q = (y*u[:, i] - x*u[:, j]) / det
            keep = usable & (p >= -1e-9) & (q >= -1e-9) & (p+q <= 1+1e-9)
            depth = (a[:, k] + p*u[:, k] + q*v[:, k])[keep]
            if not ((depth < eye[k]).any() and (depth > eye[k]).any()):
                return False
            if k == 1:
                # Reject enclosed pockets such as the interior of unlabelled
                # furniture. Require a clear path to floor or ceiling.
                below, above = depth[depth < eye[k]].max(), depth[depth > eye[k]].min()
                if below > self.minimum[1]+.2 and above < self.maximum[1]-.2:
                    return False
        return True

    def _corners(self, eye, directions):
        # A wall may cover a cardinal ray but leave holes near the edge
        # of the image. Probe four diagonals inside both camera frusta.
        delta = eye - self.faces[:, 0]
        depth = (delta*self.normal).sum(axis=1)
        u, v = np.cross(self.v, delta), np.cross(delta, self.u)
        for ray in directions:
            det = np.einsum("ij,j->i", self.normal, -ray)
            usable = np.abs(det) > 1e-12
            det = np.where(usable, det, 1)
            p = np.einsum("ij,j->i", u, ray) / det
            q = np.einsum("ij,j->i", v, ray) / det
            if not (usable & (depth/det > 0) & (p >= -1e-9) & (q >= -1e-9) & (p+q <= 1+1e-9)).any():
                return False
        return True

    def clear(self, head, rotation):
        if (head < self.minimum+RADIUS).any() or (head > self.maximum-RADIUS).any():
            return False
        if self._near(head):
            return False
        offset = rotation[:, 0] * HALF_IPD
        directions = np.array([[x, y, -1] for x in (-.75, .75) for y in (-.75, .75)]) @ rotation.T
        return all(self._enclosed(eye) and self._corners(eye, directions)
                   for eye in (head-offset, head+offset))


def _guard(poses, reference, spaces, triangles, arc):
    """Keep camera height, bearing and order. Move only unsupported stereo positions."""
    outline = np.asarray(reference["floor"]["xz"], dtype=float)
    grid, inside, edge, _ = _grid(outline)
    boxes = list(_bounds(spaces))
    mesh = _Mesh(triangles)
    # Nominal poses include the prior survey. Check its head positions
    # against the current outline and boxes as well as the native mesh.
    heads = np.asarray([pos for pos, _ in poses], dtype=float)
    valid, margin = _floor_distances(outline, heads[:, [0, 2]])
    valid &= margin >= RADIUS
    for lo, hi in boxes:
        delta = np.maximum(0, np.maximum(lo-heads, heads-hi))
        valid &= np.linalg.norm(delta, axis=1) >= RADIUS
    result, changes = [], []
    for i, (position, q) in enumerate(poses):
        head = heads[i]
        rotation = _rotation(q)
        if valid[i] and mesh.clear(head, rotation):
            result.append([position, q])
            continue
        if arc["first"] <= i < arc["first"] + arc["count"]:
            raise ValueError(f"Object arc crosses the mesh at pose {i}. Select another arc.")
        clearance = _clearance(grid, edge, boxes, head[1], RADIUS)
        options = grid[inside & (clearance >= RADIUS)]
        distance = np.linalg.norm(options-head[[0, 2]], axis=1)
        for j in np.argsort(distance, kind='stable'):
            candidate = np.array([options[j, 0], head[1], options[j, 1]])
            if mesh.clear(candidate, rotation):
                result.append([candidate.tolist(), q])
                changes.append(dict(index=i, original=position, chosen=candidate.tolist(),
                                    displacementM=round(float(distance[j]), 6)))
                break
        else:
            raise ValueError(f"No mesh-supported stereo viewpoint at pose {i}")
    return result, dict(baselineM=2*HALF_IPD, headRadiusM=RADIUS, adjustments=changes)


def path(room, *, full=False, guard=False):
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
    poses, summary = plan(prior, reference, spaces, full=full)
    if guard:
        if not full:
            raise ValueError("Use full=True for a mesh-checked route")
        poses, summary["meshGuard"] = _guard(
            poses, reference, spaces, _triangles(bounds, spaces), summary["arc"]
        )
    trajectory = room / "trajectory.json"
    if trajectory.exists() and json.loads(trajectory.read_text()) != poses:
        raise ValueError("Start a fresh supplemental run. Existing poses differ.")
    if full:
        arc_file = room / "arc.json"
        if arc_file.exists() and json.loads(arc_file.read_text()) != summary["arc"]:
            raise ValueError("Start a fresh simulator run. Existing arc differs.")
        arc_file.write_text(json.dumps(summary["arc"], indent=2) + "\n")
    (room / "replay.json").write_text(json.dumps(summary, indent=2) + "\n")
    return poses


def full_path(room):
    """Drop-in path(room) for a complete new simulator capture, including 72 replayed poses."""
    return path(room, full=True)


def mesh_path(room):
    """Full route with native mesh checks on the synthetic stereo rig."""
    return path(room, full=True, guard=True)
