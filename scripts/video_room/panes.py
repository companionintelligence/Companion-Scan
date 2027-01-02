"""Triangulate reviewed window apertures in a solved training coordinate system.

Input pixels use the corrected pinhole image, origin at its top left corner.
The center of pixel (column, row) is (column + .5, row + .5). Masking is a
projection only. It cannot tell whether an object occludes an aperture.
"""
import math
import re

import numpy as np


SCHEMA = 'companion.window-panes.v1'
MAX_PANES = 16
MAX_PIXELS = 16_000_000


def _require(ok, message):
    if not ok:
        raise ValueError(message)


def _number(x):
    return type(x) in (int, float) and abs(x) <= 1e12


def _camera(frame):
    _require(type(frame) is dict and
             {'w', 'h', 'fl_x', 'fl_y', 'cx', 'cy', 'transform_matrix'} <= frame.keys(),
             'Missing corrected training camera.')
    w, h = frame['w'], frame['h']
    _require(type(w) is int and type(h) is int and 0 < w <= 32768 and 0 < h <= 32768
             and w*h <= MAX_PIXELS, 'Invalid training image dimensions.')
    _require(all(_number(frame[k]) for k in ('fl_x', 'fl_y', 'cx', 'cy')) and
             0 < frame['fl_x'] <= 100*w and 0 < frame['fl_y'] <= 100*h and
             0 <= frame['cx'] <= w and 0 <= frame['cy'] <= h, 'Invalid pinhole lens.')
    matrix = frame['transform_matrix']
    _require(type(matrix) is list and len(matrix) == 4 and
             all(type(row) is list and len(row) == 4 and all(map(_number, row)) for row in matrix)
             and matrix[-1] == [0, 0, 0, 1], 'Invalid training pose.')
    m = np.array(matrix, dtype=float)
    # OpenGL camera-to-world to pinhole world-to-camera (+Z forward, +Y down).
    rotation = np.diag([1., -1., -1.]) @ m[:3, :3].T
    _require(np.allclose(rotation @ rotation.T, np.eye(3), atol=1e-5) and
             np.linalg.det(rotation) > 0, 'Invalid training rotation.')
    return rotation, m[:3, 3], np.array([frame['fl_x'], frame['fl_y']]), np.array([frame['cx'], frame['cy']])


def _turns(points):
    edges = np.roll(points, -1, axis=0)-points
    following = np.roll(edges, -1, axis=0)
    return edges[:, 0]*following[:, 1]-edges[:, 1]*following[:, 0]


def _view(frames, view):
    _require(type(view) is dict and view.keys() == {'frame', 'corners'} and
             type(view['frame']) is int and 0 <= view['frame'] < len(frames),
             'Choose a valid zero-based training frame.')
    frame = frames[view['frame']]
    camera = _camera(frame)
    xy = view['corners']
    _require(type(xy) is list and len(xy) == 4 and
             all(type(p) is list and len(p) == 2 and all(map(_number, p)) for p in xy),
             'Mark four corresponding pane corners in order.')
    xy = np.array(xy, dtype=float)
    _require(np.all(xy >= .5) and np.all(xy <= [frame['w']-.5, frame['h']-.5]),
             'Mark corners within the corrected photo.')
    turns = _turns(xy)
    _require((np.all(turns > 4) or np.all(turns < -4)) and
             np.linalg.norm(xy-np.roll(xy, 1, axis=0), axis=1).min() >= 4 and
             64 <= abs(turns.sum())/4 <= .5*frame['w']*frame['h'],
             'Mark a convex aperture covering 64 pixels to half of the photo.')
    return camera, xy, np.sign(turns[0])


def _solve(frames, pane):
    _require(type(pane) is dict and pane.keys() == {'views'} and
             type(pane['views']) is list and len(pane['views']) == 2,
             'Each pane requires exactly two training photos.')
    first, second = pane['views']
    views = [_view(frames, v) for v in (first, second)]
    _require(first['frame'] != second['frame'] and views[0][2] == views[1][2],
             'Use different photos and the same winding for both sets of corners.')
    # Center and normalize by the baseline. Reconstruction units are arbitrary.
    origin = views[0][0][1]
    baseline = np.linalg.norm(views[1][0][1]-origin)
    _require(baseline > 0, 'Move sideways between the two photos.')
    equations, rays = [], []
    for (rotation, center, focal, principal), pixels, _ in views:
        coords = (pixels-principal)/focal
        projection = np.column_stack((rotation, rotation @ ((origin-center)/baseline)))
        equations.append(coords[:, :, None]*projection[2]-projection[:2])
        directions = np.column_stack((coords, np.ones(4))) @ rotation
        rays.append(directions/np.linalg.norm(directions, axis=1)[:, None])
    _require(np.all(np.abs((rays[0]*rays[1]).sum(axis=1)) < math.cos(math.radians(2))),
             'Choose photos with at least two degrees of parallax at every corner.')
    # Per-corner normalized direct linear triangulation in homogeneous coordinates.
    homogeneous = np.linalg.svd(np.concatenate(equations, axis=1))[2][:, -1]
    _require(np.all(np.abs(homogeneous[:, 3]) > 1e-10), 'Unstable corner depth.')
    points = homogeneous[:, :3]/homogeneous[:, 3:]
    middle = points.mean(axis=0)
    _, _, axes = np.linalg.svd(points-middle, full_matrices=False)
    planar = (points-middle) @ axes[:2].T
    lengths = np.linalg.norm(planar-np.roll(planar, 1, axis=0), axis=1)
    turns = _turns(planar)
    _require(lengths.min() > .01*lengths.max() and
             (np.all(turns > 0) or np.all(turns < 0)) and
             np.max(np.abs((points-middle) @ axes[2])) <= .03*lengths.min(),
             'Corners must describe a single flat window pane.')
    fitted = planar @ axes[:2]+middle
    for (rotation, center, focal, principal), pixels, _ in views:
        for sample in (points, fitted):
            cam = (sample+(origin-center)/baseline) @ rotation.T
            _require(np.all(cam[:, 2] > 1e-8), 'Pane must be in front of both cameras.')
            projected = cam[:, :2]/cam[:, 2:]*focal+principal
            _require(np.linalg.norm(projected-pixels, axis=1).max() <= 2,
                     'Corresponding pane corners must agree within two pixels.')
    return fitted*baseline+origin


def triangulate(frames, document):
    """Return a list of four-by-three arrays in the original training world.

    The caller verifies the optional input digest against the actual photo bytes.
    """
    _require(type(frames) is list and 2 <= len(frames) <= 96, 'Invalid training frame count.')
    _require(type(document) is dict and document.keys() in
             ({'schema', 'panes'}, {'schema', 'panes', 'calibration'}) and
             document['schema'] == SCHEMA and type(document['panes']) is list and
             1 <= len(document['panes']) <= MAX_PANES, 'Invalid window pane document.')
    if 'calibration' in document:
        digest = document['calibration']
        _require(type(digest) is str and re.fullmatch('[0-9a-f]{64}', digest),
                 'Invalid training calibration digest.')
    result = []
    try:
        with np.errstate(divide='raise', invalid='raise', over='raise'):
            for pane in document['panes']:
                xyz = _solve(frames, pane)
                tolerance = np.linalg.norm(xyz-xyz.mean(axis=0)) * .001
                for other in result:
                    distances = np.linalg.norm(xyz[:, None]-other[None, :], axis=2)
                    _require(distances.min(axis=1).max() > tolerance, 'Duplicate window pane.')
                result.append(xyz)
    except (np.linalg.LinAlgError, FloatingPointError) as exc:
        raise ValueError('Unstable window triangulation.') from exc
    return result


def _clip(vertices):
    """Clip in camera space before dividing by depth, including straddling edges."""
    near = np.max(np.abs(vertices[:, 2]))*1e-7
    if vertices[:, 2].max() <= near:
        return None
    clipped = []
    previous = vertices[-1]
    for current in vertices:
        inside = current[2] >= near
        if inside != (previous[2] >= near):
            t = (near-previous[2])/(current[2]-previous[2])
            clipped.append(previous+t*(current-previous))
        if inside:
            clipped.append(current)
        previous = current
    return np.asarray(clipped)


def _fill(mask, xy):
    """Intersect each pixel-center scanline with the convex polygon interior."""
    height, width = mask.shape
    y = np.arange(height)+.5
    lo, hi = np.full(height, np.inf), np.full(height, -np.inf)
    for (x0, y0), (x1, y1) in zip(xy, np.roll(xy, -1, axis=0), strict=True):
        if y0 == y1:
            continue
        rows = (y >= min(y0, y1)) & (y <= max(y0, y1))
        x = x0+(x1-x0)*((y[rows]-y0)/(y1-y0))
        lo[rows] = np.minimum(lo[rows], x)
        hi[rows] = np.maximum(hi[rows], x)
    eps = 1e-7  # Keep centers exactly on a frame edge out despite roundoff.
    start = np.floor(lo+.5+eps).clip(0, width).astype(int)
    stop = np.ceil(hi-.5-eps).clip(0, width).astype(int)
    rows = (y > xy[:, 1].min()+eps) & (y < xy[:, 1].max()-eps) & (start < stop)
    for row in np.flatnonzero(rows):
        mask[row, start[row]:stop[row]] = True


def masks(frame, panes):
    """Rasterize the union of calibrated pane interiors in one pinhole view."""
    rotation, center, focal, principal = _camera(frame)
    _require(isinstance(panes, list) and len(panes) <= MAX_PANES, 'Invalid pane list.')
    mask = np.zeros((frame['h'], frame['w']), dtype=bool)
    for pane in panes:
        _require(isinstance(pane, np.ndarray) and pane.shape == (4, 3) and
                 pane.dtype.kind in 'fiu' and np.isfinite(pane).all(), 'Invalid pane coordinates.')
        cam = _clip((pane-center) @ rotation.T)
        if cam is not None:
            _fill(mask, cam[:, :2]/cam[:, 2:]*focal+principal)
    return mask
