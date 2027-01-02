"""Find where a generated object stands in the scan, and how big it is, from masks and measured depth.

A generator returns a whole object with no size and no place. This turns it about the vertical, moves it and scales it
evenly until it covers the masks and meets the depth of the frames that saw it. The mesh itself never changes. The fit
is refused when the frames don't support it, and the object then keeps its unknown scale.

The method follows section 4.6 of the ReconViaGen-Agent report (arXiv 2612.48539). The code is our own and needs no model.
"""
import argparse
import json
from pathlib import Path

import numpy as np
from scipy.optimize import minimize
from scipy.spatial import cKDTree

from _exit_with_parent import exit_with_parent
from mask_geometry import lens, pose
from object_mesh import evidence

MIN_IOU = 0.6
MAX_SURFACE_M = 0.03
# Two frames from one spot say no more about the hidden side than one does.
MIN_BASELINE_M = 0.10
# Farther than this is as wrong as it gets, and looking farther is slow.
FAR_M = 0.2
CELLS = 40
SAMPLES = 16000


def robust(error, slack, width):
    """Free within the slack, then bounded, so that a few bad samples can't decide the fit."""
    u = np.maximum(0, error - slack) / width
    return u*u / (1 + u*u)


def sample_surface(vertices, faces, count=SAMPLES):
    a, b, c = (vertices[faces[:, i]] for i in range(3))
    area = np.linalg.norm(np.cross(b-a, c-a), axis=1)
    if not np.isfinite(area).all() or area.sum() <= 0:
        raise ValueError("Object has no surface")
    rng = np.random.default_rng(42)
    pick = rng.choice(len(faces), count, p=area/area.sum())
    u, v = rng.random((2, count, 1))
    flip = u + v > 1
    u, v = np.where(flip, 1-u, u), np.where(flip, 1-v, v)
    return a[pick] + u*(b-a)[pick] + v*(c-a)[pick]


class View:
    """A coarse grid around one mask: what the mask covers, and the nearest measured depth in each cell."""

    def __init__(self, mask, grid, row):
        pixels, points, z, density = grid
        height, width = mask.shape
        self.pos, self.rot = pose(row["pose"])
        phone = row["depth"].get("registration") == "color-frame"
        self.lens = lens(row["depth"]["intrinsics"] if phone else row["intrinsics"], width, height)
        self.size = width, height
        y, x = np.nonzero(mask)
        left, top, right, bottom = x.min(), y.min(), x.max()+1, y.max()+1
        # A cell holds at least one depth sample where the sensor saw anything.
        self.cell = cell = max(1, max(right-left, bottom-top)/CELLS, 1.5/np.sqrt(density))
        self.origin = np.array([left - (right-left), top - (bottom-top)], dtype=float)
        self.shape = tuple(int(np.ceil(3*n/cell)) + 1 for n in (bottom-top, right-left))
        area = np.bincount(self.cells(x+.5, y+.5), minlength=np.prod(self.shape))
        # A drawn object fills every cell it touches, so a thin leg in the mask has to count as well.
        self.mask = area >= .15*cell*cell
        if not self.mask.any():
            raise ValueError("Object is too small in this frame")
        inside = mask.ravel()[pixels]
        depths = z[inside]
        error = np.abs(depths - np.median(depths))
        keep = error <= min(0.65, max(0.06, 3.5*np.median(error)))
        self.points = points[inside][keep]
        self.depth = np.full(np.prod(self.shape), np.inf)
        u, v = pixels % width + .5, pixels // width + .5
        near = self.near(u, v)
        np.minimum.at(self.depth, self.cells(u[near], v[near]), z[near])

    def near(self, x, y):
        h, w = self.shape
        return ((x >= self.origin[0]) & (y >= self.origin[1]) &
                (x < self.origin[0] + w*self.cell) & (y < self.origin[1] + h*self.cell))

    def cells(self, x, y):
        h, w = self.shape
        # A point far outside the window still counts against the fit, at its edge.
        col = np.clip(((x-self.origin[0])/self.cell).astype(int), 0, w-1)
        line = np.clip(((y-self.origin[1])/self.cell).astype(int), 0, h-1)
        return line*w + col

    def compare(self, points):
        """Overlap with the mask, depth errors where both have depth, and the points this camera would see."""
        camera = self.rot.inv().apply(points - self.pos)
        z = -camera[:, 2]
        fx, fy, cx, cy = self.lens
        front = z > .1
        x = cx + fx*camera[:, 0]/np.where(front, z, 1)
        y = cy - fy*camera[:, 1]/np.where(front, z, 1)
        seen = np.flatnonzero(front & (x >= 0) & (x < self.size[0]) & (y >= 0) & (y < self.size[1]))
        if not len(seen):
            return 0., np.ones(1), points[:0]
        at = self.cells(x[seen], y[seen])
        drawn = np.full(len(self.mask), np.inf)
        np.minimum.at(drawn, at, z[seen])
        # Something measured in front of the object hides it. That says nothing about the fit.
        hidden = ~self.mask & np.isfinite(drawn) & (self.depth < drawn - .05)
        cover = np.isfinite(drawn) & ~hidden
        iou = (cover & self.mask).sum() / (cover | self.mask).sum()
        both = cover & self.mask & np.isfinite(self.depth)
        visible = seen[(z[seen] <= drawn[at] + .02) & ~hidden[at]]
        error = np.abs(drawn[both] - self.depth[both])
        return iou, error if len(error) else np.ones(1), points[visible]


def place(samples, turn, scale, center):
    c, s = np.cos(turn), np.sin(turn)
    return scale * samples @ np.array([[c, 0, -s], [0, 1, 0], [s, 0, c]]) + center


def trimmed(distance):
    """Mean of the best nine tenths: a few stray samples don't decide it."""
    kept = np.sort(distance)[:max(1, int(.9*len(distance)))]
    return float(kept.mean())


def nearest(tree, points, far):
    return np.minimum(tree.query(points, distance_upper_bound=far)[0], far)


class Fit:
    def __init__(self, samples, views):
        self.samples, self.views = samples, views
        self.tree = cKDTree(samples)
        measured = np.concatenate([v.points for v in views])
        self.measured = measured[np.linspace(0, len(measured)-1, min(1500, len(measured))).astype(int)]
        self.seen = cKDTree(measured)
        low, high = np.percentile(measured, [1, 99], axis=0)
        self.center, self.size = (low+high)/2, high-low

    def measure(self, x, views=None):
        turn, scale, center = x[0], np.exp(x[1]), x[2:]
        points = place(self.samples, turn, scale, center)
        rows = [v.compare(points) for v in views or self.views]
        visible = np.concatenate([r[2] for r in rows])
        visible = visible[::max(1, len(visible)//1500)]
        away = nearest(self.seen, visible, FAR_M) if len(visible) else np.full(1, FAR_M)
        # The measured points go to the object's own frame, where one search tree serves every placement.
        local = place(self.measured - center, -turn, 1/scale, 0)
        return points, rows, away, scale*nearest(self.tree, local, FAR_M/scale)

    def loss(self, x):
        points, rows, away, missed = self.measure(x)
        outside = np.maximum(0, np.abs(points[::8]-self.center) - (.575*self.size+.03))
        return (1 - np.mean([r[0] for r in rows]) + .3*np.mean([robust(r[1], .02, .05).mean() for r in rows])
                + robust(away, .01, .02).mean() + robust(missed, .01, .02).mean()
                + robust(np.linalg.norm(outside, axis=1), 0, .05).mean())

    def score(self, x, views=None):
        _, rows, away, missed = self.measure(x, views)
        return float(np.mean([r[0] for r in rows])), (trimmed(away)+trimmed(missed))/2


def rate(score):
    return 1 - score[0] + score[1]/.05


def turned(a, b):
    return abs((a-b+np.pi) % (2*np.pi) - np.pi)


def fit(vertices, faces, views):
    """The best supported placement. `check` frames take no part in the fit when there are three or more."""
    low, high = vertices.min(axis=0), vertices.max(axis=0)
    middle, extent = (low+high)/2, high-low
    if not np.isfinite(extent).all() or extent.min() < 0 or extent[1] <= 0 or extent.max() > 1000:
        raise ValueError("Unsupported object size")
    samples = sample_surface(vertices-middle, faces)
    positions = np.array([v.pos for v in views])
    if len(views) < 2 or np.linalg.norm(positions-positions[0], axis=1).max() < MIN_BASELINE_M:
        return dict(accepted=False, reason="one-side")
    check = views[2:3]
    problem = Fit(samples, views[:2]+views[3:])

    starts = []
    for turn in np.arange(12)*np.pi/6:
        ratio = problem.size / np.maximum(1e-6, np.ptp(place(samples, turn, 1, 0), axis=0))
        # Depth shows the near side only, so the height is the safest of the three and the median is the next.
        for scale in {float(ratio[1]), float(np.median(ratio))}:
            x = np.array([turn, np.log(scale), *problem.center])
            starts.append((problem.loss(x), x))
    starts.sort(key=lambda s: s[0])
    chosen = []
    for _, x in starts:
        # Keep looking at opposite sides: the near side can match almost as well back to front.
        if len(chosen) < 4 and all(turned(x[0], y[0]) > np.pi/4 for y in chosen):
            chosen.append(x)
    step = max(.03, .15*float(problem.size.max()))

    def refine(x, spread, tries):
        simplex = np.vstack([x, x+np.diag([.3, .15, step, step, step])*spread])
        x = minimize(problem.loss, x, method="Nelder-Mead",
                     options=dict(initial_simplex=simplex, maxfev=tries, xatol=1e-3, fatol=1e-4)).x
        return rate(problem.score(x)), x

    _, x = min((refine(x, 1, 140) for x in chosen), key=lambda f: f[0])
    found = [refine(x, .3, 160)]
    # Turn the answer on the spot. The near side often matches as well with the hidden side somewhere else.
    for turn in np.arange(1, 8)*np.pi/4:
        found.append(refine(x + [turn, 0, 0, 0, 0], .3, 60))
    found.sort(key=lambda f: f[0])
    best, x = found[0]
    iou, surface = problem.score(x)
    if check:
        other = problem.score(x, check)
        iou, surface = min(iou, other[0]), max(surface, other[1])
    turn, scale = float(x[0]), float(np.exp(x[1]))
    result = dict(accepted=bool(iou >= MIN_IOU and surface <= MAX_SURFACE_M), views=len(views), checkedOnUnseenView=bool(check),
                  maskIoU=round(iou, 3), surfaceErrorM=round(surface, 4))
    if not result["accepted"]:
        return dict(result, reason="poor-fit")
    shape = cKDTree(place(samples, turn, scale, x[2:]))
    # A round table looks the same from every side. Only another shape in the same place leaves a doubt.
    result["facingUncertain"] = any(
        value < best+.15 and turned(y[0], turn) > np.pi/4 and
        trimmed(shape.query(place(samples[::16], y[0], np.exp(y[1]), y[2:]))[0]) > .01 for value, y in found[1:])
    c, s = np.cos(turn)*scale, np.sin(turn)*scale
    linear = np.array([[c, 0, s], [0, scale, 0], [-s, 0, c]])
    matrix = np.eye(4)
    matrix[:3, :3], matrix[:3, 3] = linear, x[2:] - linear @ middle
    return dict(result, scale=scale, turnDeg=round(float(np.degrees(turn) % 360), 1),
                sizeM=[round(float(n), 3) for n in extent*scale], matrix=matrix.T.ravel().tolist())


if __name__ == "__main__":
    exit_with_parent("object-placement")
    parser = argparse.ArgumentParser()
    parser.add_argument("--session", required=True, type=Path)
    parser.add_argument("--views", required=True, type=json.loads)
    parser.add_argument("--mesh", required=True, type=Path)
    args = parser.parse_args()
    shape = np.fromfile(args.mesh/"vertices", dtype="<f4").reshape(-1, 3).astype(float)
    triangles = np.fromfile(args.mesh/"faces", dtype="<u4").reshape(-1, 3)
    frames = []
    for view in args.views:
        _, mask, grid, row = evidence(args.session, view)
        frames.append(View(mask, grid, row))
    (args.mesh/"placement.json").write_text(json.dumps(fit(shape, triangles, frames), allow_nan=False))
