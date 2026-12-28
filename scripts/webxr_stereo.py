"""Offline three-view WebXR point cloud from saved calibrated keyframes.

A sidecar for inspection. Never feed estimated depths back as measured depth.
Requires numpy, scipy, opencv-python-headless and Pillow.
"""
import argparse
import io
import json
from pathlib import Path
import struct
from typing import NamedTuple, Optional

import cv2
import numpy as np
from PIL import Image
from scipy.spatial.transform import Rotation


class NoSupport(ValueError):
    """A calibrated sweep that cannot establish depth."""


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def read(path, limit=16 << 20):
    require(path.is_file() and not path.is_symlink(), 'Expected a regular local file')
    with path.open('rb') as f:
        raw = f.read(limit + 1)
    require(0 < len(raw) <= limit, 'Unexpected input size')
    return raw


def vector(record, keys):
    values = [record[k] for k in keys]
    require(all(type(x) in (int, float) and np.isfinite(x) for x in values), 'Expected finite calibration')
    return np.array(values, dtype=float)


def camera(row):
    intr = row['intrinsics']
    w, h = intr['width'], intr['height']
    require(type(w) is type(h) is int and min(w, h) >= 192 and max(w, h) <= 4096 and w*h <= 8_000_000, 'Invalid dimensions')
    fx, fy, cx, cy = vector(intr, ('fx', 'fy', 'cx', 'cy'))
    require(intr.get('perFrame') is True and .2*w < fx < 5*w and .2*h < fy < 5*h
            and abs(fx/fy - 1) <= .02 and 0 < cx < w and 0 < cy < h, 'Missing per-frame lens')
    pose = row['pose']
    q = vector(pose['rotation'], 'xyzw')
    pos = vector(pose['position'], 'xyz')
    require(abs(np.linalg.norm(q) - 1) < .001 and np.linalg.norm(pos) < 1e4, 'Invalid pose')
    # From OpenCV right, down, forward to WebXR right, up, back.
    orientation = Rotation.from_quat(q).as_matrix() @ np.diag([1., -1., -1.])
    # OpenCV indexes pixel centres at integers. WebXR measures from pixel edges.
    return np.array([[fx, 0., cx-.5], [0., fy, cy-.5], [0., 0., 1.]]), pos, orientation


def records(folder):
    rows = {}
    for line in read(folder / 'keyframes.jsonl', 32 << 20).splitlines():
        row = json.loads(line)
        i = row['index']
        require(type(i) is int and 0 <= i < 2**53 and i not in rows, 'Invalid frame index')
        rows[i] = row
    return rows


def load(folder, indices, rows=None):
    require(len(indices) == 3 and sorted(set(indices)) == list(indices), 'Choose three ordered frames')
    if rows is None:
        rows = records(folder)
    require(all(i in rows for i in indices), 'No record for a requested frame')
    selected = [rows[i] for i in indices]
    ref = selected[1]
    run, epoch = ref.get('arRunId'), ref['epoch']
    require(isinstance(run, str) and run and type(epoch) is int and epoch >= 0, 'Missing tracking frame')
    images = []
    for row in selected:
        require(row.get('scaleMode') == 'webxr-metric' and row.get('arRunId') == run
                and type(row.get('epoch')) is int and row['epoch'] == epoch and not row.get('poseUnavailable'),
                'Expected one metric WebXR tracking frame')
        camera(row)
        lens = row['intrinsics']
        dims = (lens['width'], lens['height'])
        require(row['file'] == f"kf-{row['index']:05d}.jpg", 'Unexpected file name')
        data = read(folder / row['file'])
        with Image.open(io.BytesIO(data)) as img:
            require(img.format == 'JPEG' and img.size == dims and img.getexif().get(274, 1) == 1,
                    'Photo does not match lens')
            # Cap disparity memory for high-resolution browser uploads.
            if max(dims) > 960:
                w, h = (round(d*960/max(dims)) for d in dims)
                img = img.resize((w, h), Image.Resampling.LANCZOS)
                for key, ratio in [('fx', w/dims[0]), ('cx', w/dims[0]), ('fy', h/dims[1]), ('cy', h/dims[1])]:
                    lens[key] *= ratio
                lens.update(width=w, height=h)
                camera(row)
            images.append(np.asarray(img.convert('RGB')))
    return selected, images


def repeating_detail(rectified, search):
    """Detect a distant copy of the dominant texture along the disparity search."""
    # Sample at most 64 rows. Compare horizontal gradients so that a constant
    # background and a common exposure offset cannot manufacture a peak.
    sample = rectified[::(len(rectified)+63)//64]
    gx = cv2.Sobel(sample, cv2.CV_32F, 1, 0, ksize=1, scale=.5)
    # Equal overlap for every shift. A peak has to return after a real dip:
    # a broad, smooth edge correlates with its neighbours but does not repeat.
    scores = cv2.matchTemplate(gx, gx[:, :-search], cv2.TM_CCORR_NORMED)[0]
    return bool(np.any((scores[4:] >= .8) & (np.minimum.accumulate(scores)[4:] < .55)))


def stereo(anchor, mate, a, b):
    """One signed baseline. Return strong seeds and all candidates in the anchor image."""
    require(a.shape == b.shape, 'Mismatched dimensions')
    h, w = a.shape[:2]
    k, pos, rot = camera(anchor)
    lens, other, basis = camera(mate)
    shift = rot.T @ (other - pos)
    r, t = basis.T @ rot, basis.T @ (pos - other)
    require(.04 <= abs(shift[0]) <= .5 and np.linalg.norm(shift[1:]) < .25*abs(shift[0])
            and np.trace(r) > 2.95, 'Need a short, mostly sideways step')
    left, right, p, q, _, _, _ = cv2.stereoRectify(
        k, None, lens, None, (w, h), r, t, flags=cv2.CALIB_ZERO_DISPARITY, alpha=0)
    require(0 < p[0, 0] < 2*k[0, 0], 'Insufficient overlap')
    sign = np.sign(-q[0, 3])

    def rectify(pic, intr, transform, proj):
        maps = cv2.initUndistortRectifyMap(intr, None, transform, proj, (w, h), cv2.CV_32FC1)
        gray = cv2.remap(cv2.cvtColor(pic, cv2.COLOR_RGB2GRAY), *maps, cv2.INTER_LINEAR)
        return gray if sign > 0 else cv2.flip(gray, 1)

    u, v = rectify(a, k, left, p), rectify(b, lens, right, q)
    n = min(192, w // 64 * 16)
    # A reciprocal search and even both baselines can lock onto the same
    # wrong repetition. Refuse the sweep before any plane-recovery path.
    if repeating_detail(u, n):
        raise NoSupport('Repeating horizontal detail makes stereo depth ambiguous')
    matcher = cv2.StereoSGBM_create(0, n, 5, P1=200, P2=800, uniquenessRatio=12,
                                    speckleWindowSize=70, speckleRange=2, disp12MaxDiff=1,
                                    mode=cv2.STEREO_SGBM_MODE_SGBM_3WAY)

    # SGBM otherwise drops an entire search width at each image edge.
    # Padding allows a shorter match there, but accept only real pixels.
    def match(first, second):
        a = cv2.copyMakeBorder(first, 0, 0, n, 0, cv2.BORDER_CONSTANT)
        b = cv2.copyMakeBorder(second, 0, 0, n, 0, cv2.BORDER_CONSTANT)
        return matcher.compute(a, b)[:, n:] / 16.

    d = match(u, v)
    reverse = cv2.flip(match(cv2.flip(v, 1), cv2.flip(u, 1)), 1)
    y, x = np.indices(d.shape)
    dest = np.clip(np.rint(x - d).astype(int), 0, w-1)
    # A horizontal shelf edge has contrast, but no way to distinguish
    # horizontal matches along the edge. Require detail across columns.
    gx = cv2.Sobel(u, cv2.CV_32F, 1, 0, ksize=1, scale=.5)
    gy = cv2.Sobel(u, cv2.CV_32F, 0, 1, ksize=1, scale=.5)
    textured = cv2.boxFilter(gx*gx - .01*gy*gy, -1, (7, 7)) > 0
    contrast = cv2.dilate(u, np.ones((5, 5), 'uint8')) - cv2.erode(u, np.ones((5, 5), 'uint8'))
    valid = ((d >= 3) & (d < n - 1) & textured & (contrast >= 2) & (u > 5) & (dest >= 3) & (x < w-3)
             & (np.abs(d - reverse[y, dest]) <= .75)
             & (np.abs(u.astype(float) - v[y, dest]) < 16))
    strong = valid & (contrast >= 10)
    # Subpixel horizontal alignment. Fuse gradients over a small patch,
    # keep the reciprocal disparity if there is little horizontal texture.
    right_f = v.astype('float32')
    grad = cv2.Sobel(right_f, cv2.CV_32F, 1, 0, ksize=1, scale=.5)
    start = d
    line = y.astype('float32')
    for _ in range(2):
        sample = (x - d).astype('float32')
        err = cv2.remap(right_f, sample, line, cv2.INTER_LINEAR) - u
        dx = cv2.remap(grad, sample, line, cv2.INTER_LINEAR) * strong
        energy = cv2.boxFilter(dx*dx, -1, (7, 7))
        offset = cv2.boxFilter(dx*err, -1, (7, 7)) / np.maximum(energy, 5)
        d = np.clip(d+offset, start-.5, start+.5)
    # Pull rectified disparity back to each original ray. Depth along the
    # rotated ray differs from the original axial depth by its Z component.
    ray = np.stack([x, y, np.ones_like(x)], axis=-1) @ (left @ np.linalg.inv(k)).T
    xy = ray @ p[:, :3].T
    uv = (xy[:, :, :2] / xy[:, :, 2:]).astype('float32')
    if sign < 0:
        uv[:, :, 0] = w-1-uv[:, :, 0]
    disparity = cv2.remap(np.where(valid, d, 0).astype('float32'), uv, None, cv2.INTER_NEAREST)
    depth = abs(q[0, 3]) / (np.maximum(disparity, 1) * ray[:, :, 2])
    pair = np.where((disparity > 0) & (depth > .25) & (depth < 10), depth, 0)
    seeds = cv2.remap(strong.astype('uint8'), uv, None, cv2.INTER_NEAREST)
    return seeds*pair, pair


def local_consensus(seeds, candidates, *, window=25):
    """Check weak stereo against a local plane fit from reliable matches.

    On a plane, inverse depth is affine in the anchor image. Compute its
    least squares fit at every pixel using box sums of the same sufficient
    statistics. A candidate always needs direct support on both baselines.
    """
    y, x = np.indices(seeds.shape, dtype='float64')
    support = seeds > 0

    def total(v):
        # Don't count reflected copies of edge samples as extra matches.
        return cv2.boxFilter(np.where(support, v, 0.), -1, (window, window),
                             normalize=False, borderType=cv2.BORDER_CONSTANT)

    count = total(1.)
    divisor = np.maximum(count, 1)

    def mean(v):
        return total(v)/divisor

    q = 1/np.maximum(seeds, .25)
    mx, my, mq = mean(x), mean(y), mean(q)
    xx, xy, yy = mean(x*x)-mx*mx, mean(x*y)-mx*my, mean(y*y)-my*my
    xq, yq, qq = mean(x*q)-mx*mq, mean(y*q)-my*mq, mean(q*q)-mq*mq
    det = xx*yy-xy*xy
    dx = (yy*xq-xy*yq)/np.maximum(det, .01)
    dy = (xx*yq-xy*xq)/np.maximum(det, .01)
    fit = mq + dx*(x-mx) + dy*(y-my)
    rms = np.sqrt(np.maximum(0, qq-dx*xq-dy*yq))
    # det / trace bounds the smaller variance from below. Reject lines
    # of seeds and noisy patches crossing a depth step. Only keep a plane
    # within 1% of the independent three-view candidate at this pixel.
    accept = ((candidates > 0) & (count >= 18) & (det > .4*(xx+yy))
              & (fit > .1) & (fit < 4) & (rms <= .006*fit)
              & (np.abs(fit*candidates-1) <= .01))
    return np.where(accept, 1/np.maximum(fit, .1), 0)


def agreed(a, b):
    both = (a > 0) & (b > 0) & (np.abs(a-b) <= .035*np.minimum(a, b))
    return np.where(both, .5*(a+b), 0)


def precision_consensus(seeds, left, right, disparity_scale):
    """Recover directly matched rays where a wide plane fit fails."""
    candidates = agreed(left, right)
    wide = local_consensus(seeds, candidates)
    # A large window can straddle two surfaces or have too little contrast.
    # Try half the radius with seeds from both reciprocal stereo pairs.
    # Require agreement within 1% for these seeds even on faint texture.
    stable = np.where(np.abs(left-right) <= .01*candidates, candidates, 0.)
    narrow = local_consensus(stable, candidates, window=13)
    # For weaker fits a 10 cm axial change should shift disparity by
    # at least the 0.75 px reciprocal tolerance on the shorter baseline.
    resolvable = .10*disparity_scale >= .75*narrow*(narrow+.10)
    narrow = np.where(resolvable, narrow, 0.)
    return np.where(wide > 0, wide, narrow)


def fuse(rows, images, *, precision=False):
    return fuse_with_disagreement(rows, images, precision=precision)[:4]


def fuse_with_disagreement(rows, images, *, precision=False):
    return _match(rows, images, precision=precision)[:5]


def _match(rows, images, *, precision, defer_plane=False):
    k, pos, rot = camera(rows[1])
    offsets = [(camera(row)[1] - pos) @ rot[:, 0] for row in (rows[0], rows[2])]
    require(offsets[0]*offsets[1] < 0, 'Need a view on either side of the centre')
    (a, ca), (b, cb) = (stereo(rows[1], rows[i], images[1], images[i]) for i in (0, 2))
    seeds = agreed(a, b)
    minimum = max(256, .005*seeds.size)
    if np.count_nonzero(seeds) < minimum:
        raise NoSupport('Insufficient stereo support')
    # A moving crop or a single tilted plane can match in both directions.
    # On a plane, inverse depth is affine in image coordinates. Trim isolated
    # mismatches before asking for depth variation beyond a single plane.
    y, x = np.nonzero(seeds)
    z = seeds[y, x]
    pixels = np.column_stack([x, y, np.ones_like(x)])
    keep = np.ones(len(z), dtype=bool)
    for _ in range(2):
        plane = np.linalg.lstsq(pixels[keep], 1/z[keep], rcond=None)[0]
        error = np.abs(z*(pixels @ plane) - 1)
        keep = error <= np.percentile(error, 90)
    dominant = plane if np.percentile(error, 90) <= .02 else None
    if dominant is not None and not defer_plane:
        raise NoSupport('Cannot distinguish a flat pan from depth')
    if precision:
        depth = precision_consensus(seeds, ca, cb, k[0, 0]*min(map(abs, offsets)))
    else:
        depth = local_consensus(seeds, agreed(ca, cb))
    y, x = np.nonzero(depth)
    z = depth[y, x]
    if z.size < minimum:
        raise NoSupport('Insufficient local stereo support')
    pixels = np.column_stack([x, y, np.ones_like(x)])
    rays = pixels @ np.linalg.inv(k).T
    points = (rays * z[:, None]) @ rot.T + pos
    disagreement = None
    if precision:
        # Compare both side estimates as disparities on the same (shorter)
        # baseline. Missing estimates cannot contribute to local support.
        scale = k[0, 0]*min(map(abs, offsets))
        disagreement = np.zeros_like(depth, dtype='float32')
        disagreement[y, x] = scale*np.abs(1/ca[y, x] - 1/cb[y, x])
    return points, images[1][y, x], depth, a, disagreement, dominant


def in_free_space(points, row, depth):
    """Reject foreground contradictions. A point behind a surface may be occluded."""
    lens, pos, rot = camera(row)
    xyz = (points-pos) @ rot
    z = xyz[:, 2]
    uv = np.rint((xyz @ lens.T)[:, :2]/np.maximum(z[:, None], .25)).astype(int)
    h, w = depth.shape
    x, y = uv.T
    seen = (z > .25) & (x > 0) & (x < w-1) & (y > 0) & (y < h-1)
    # Require a full 3x3 patch farther away. Gaps (= 0), edges and
    # projections outside the other camera cannot contradict this sample.
    nearest = cv2.erode(depth, np.ones((3, 3), 'uint8'))[y[seen], x[seen]]
    conflicts = np.zeros(len(z), dtype=bool)
    conflicts[seen] = z[seen] + np.maximum(.05, .025*nearest) < nearest
    return conflicts


def complete_patch(surface):
    """All 49 estimated depths around the candidate passed the geometry test."""
    return cv2.erode(surface.astype('uint8'), np.ones((7, 7), 'uint8'),
                     borderType=cv2.BORDER_CONSTANT, borderValue=0) > 0


def distinguishable(rows, image, depth, *, surface=None):
    """Screen faint, faraway matches before adding them to another view.

    A 10 cm increase in axial depth changes disparity by approximately
    fx * baseline * .10 / (z * (z + .10)) px for a lateral sweep. Require
    a visible change on the shorter baseline using local horizontal RMS
    contrast. This is a signal heuristic, not an accuracy guarantee.
    """
    k, pos, rot = camera(rows[1])
    baseline = min(abs((camera(rows[i])[1]-pos) @ rot[:, 0]) for i in (0, 2))
    gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY)
    dx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=1, scale=.5)
    energy = dx*dx
    rms = np.sqrt(cv2.boxFilter(energy, -1, (9, 9)))
    if surface is not None:
        # A faint patch can be part of a fully matched surface. The union
        # of its 7x7 local checks, each 9x9, spans 15x15. Keep the same RMS
        # threshold over that footprint. Both horizontal gradient samples
        # must be supported, and the entire inner patch must be intact.
        strip = cv2.erode(surface.astype('uint8'), np.ones((1, 3), 'uint8'),
                          borderType=cv2.BORDER_CONSTANT, borderValue=0)
        wide = cv2.boxFilter(energy * strip, -1, (15, 15), borderType=cv2.BORDER_CONSTANT)
        rms = np.where(complete_patch(surface), np.maximum(rms, np.sqrt(wide)), rms)
    return (depth > 0) & (.10*k[0, 0]*baseline*rms >= .75*depth*(depth+.10))


def patch_sums(depth, width):
    """Squared depth changes around the centre, excluding absent samples."""
    valid = (depth > 0) & np.isfinite(depth)
    z = np.where(valid, depth, 0.)

    def total(v):
        return cv2.boxFilter(v, cv2.CV_64F, (width, width), normalize=False, borderType=cv2.BORDER_CONSTANT)

    count = total(valid.astype('float64'))
    # Sum (neighbour - centre)^2 over supported rays. An isolated
    # candidate or a patch straddling an occlusion can have very high
    # horizontal contrast even when its depth is poorly constrained.
    squared = total(z*z) - 2*z*total(z) + count*z*z
    return valid, count, squared


def patch_error(depth, surface):
    """Only rank fully supported patches. A gap can hide a depth step."""
    _, count, squared = patch_sums(depth, 7)
    error = np.maximum(0., squared)/np.maximum(1, count)
    return np.where(complete_patch(surface), error, np.inf)


def supported_patch(depth):
    """Require a local surface around each stereo sample, without closing gaps."""
    valid, count, squared = patch_sums(depth, 9)
    return valid & (count >= 41) & (squared <= count*.05**2)


def reprojection_support(rows, images, depth):
    """Check whether the two side views agree better here than 10 cm along the ray either way."""
    k, pos, rot = camera(rows[1])
    h, w = depth.shape
    y, x = np.indices(depth.shape, dtype='float32')
    x = (x-k[0, 2])/k[0, 0]
    y = (y-k[1, 2])/k[1, 1]
    # A fixed displacement in 3D corresponds to a smaller axial depth
    # change towards the edges of the camera.
    delta = .10/np.sqrt(1+x*x+y*y)
    valid = (depth > 0) & np.isfinite(depth)
    gray = [cv2.cvtColor(img, cv2.COLOR_RGB2GRAY).astype('float32') for img in images]
    cameras = []
    for i in (0, 2):
        intr, origin, basis = camera(rows[i])
        R = intr @ basis.T @ rot
        t = intr @ basis.T @ (pos-origin)
        cameras.append((gray[i], R, t))

    costs = []
    for index, z in enumerate((depth, depth-delta, depth+delta)):
        sides = []
        for pic, R, t in cameras:
            u, v, d = ((a*x+b*y+c)*z+offset for (a, b, c), offset in zip(R, t))
            valid &= (d > 0) & (u >= 0) & (u < d*(w-1)) & (v >= 0) & (v < d*(h-1))
            div = np.where(d > 0, d, 1)
            sides.append(cv2.remap(pic, (u/div).astype('float32'), (v/div).astype('float32'),
                                   cv2.INTER_LINEAR))
        costs.append(np.abs(sides[0]-sides[1]))
        if index == 0:
            # Both sides might see the same background behind an occluder.
            middle = np.abs(sides[0]-gray[1]) + np.abs(sides[1]-gray[1])

    def total(v):
        return cv2.boxFilter(v, -1, (7, 7), normalize=False, borderType=cv2.BORDER_CONSTANT)

    # Compare exactly the same directly observed pixels in every hypothesis.
    # Require both a real margin in grey levels and a relative improvement
    # over competing depths. Do not replace an ambiguous value with a guess.
    count = total(valid.astype('float32'))
    here, near, far = (total(np.where(valid, cost, 0.)) for cost in costs)
    # Opposite views can share JPEG block alignment while the centre
    # does not. Allow three grey levels of compression noise per side
    # even if the side views happen to agree exactly.
    anchor = total(np.where(valid, middle, 0.))
    return (valid & (count >= 25) & (np.minimum(near, far) > 1.25*here + .25*count)
            & (anchor < 3*here + 6*count))


def lateral_support(valid, *, distance=2):
    """Exclude one-sided matches near occluding edges in a sideways sweep."""
    # A 7x7 patch can pass on the strength of just its foreground half.
    # Require five independently supported rays in each 3x7 side strip.
    # The nearest strips are centred two pixels either side. Zero padding avoids
    # reflected support at image boundaries. Never fill a rejected centre.
    padded = np.pad(valid.astype('uint8'), ((0, 0), (distance, distance)))
    count = cv2.boxFilter(padded, -1, (3, 7), normalize=False, borderType=cv2.BORDER_CONSTANT)
    return valid & (count[:, :-2*distance] >= 5) & (count[:, 2*distance:] >= 5)


def silhouette_support(valid, surface=None, disagreement=None):
    """Keep bilateral matches on both axes, including near horizontal edges."""
    # All strips use the same verified mask. Cascading the filters would
    # erode whole surfaces, including pixels that have direct support.
    near = lateral_support(valid)
    outer = lateral_support(valid, distance=4) & lateral_support(valid.T, distance=4).T
    if surface is None:
        return near & outer
    # A texture gap can break the outer strips on an otherwise solid surface.
    # Only shorten the outer checks when the entire 7x7 reprojection patch
    # has geometrically supported stereo depths. The centre and both pairs
    # of nearby strips must still pass the photometric checks.
    complete = complete_patch(surface)
    keep = near & (outer | (complete & lateral_support(valid.T).T))
    if disagreement is None:
        return keep
    # A subpixel fit can lock onto the wrong side of an occlusion. Require
    # disagreement of at least half a pixel both here and in the RMS over
    # the supported patch. Only act on weakly supported silhouette rays.
    def count(values):
        return cv2.boxFilter(values.astype('float32'), -1, (7, 7),
                             normalize=False, borderType=cv2.BORDER_CONSTANT)

    conflict = ((disagreement >= .5)
                & (count(np.where(surface, disagreement**2, 0.)) >= .5**2*count(surface)))
    island = ~outer & (count(keep) < 5)
    outside = lateral_support(valid, distance=6) & lateral_support(valid.T, distance=6).T
    return keep & ~(conflict & (island | (~complete & ~outside)))


class Sweep(NamedTuple):
    rows: list
    points: np.ndarray
    rgb: np.ndarray
    depth: np.ndarray
    weak: int
    unsupported: int
    ambiguous: int
    one_sided: Optional[int]
    error: Optional[np.ndarray]
    # Keep only for opt-in repair, never as an accepted depth map.
    reciprocal: Optional[np.ndarray] = None


def combine(sweeps, rejected):
    """Merge accepted sweeps in one calibrated frame. Keep original samples only."""
    ref = sweeps[0].rows[1]
    parts, ledger, errors = [], [], []
    for sweep in sweeps:
        rows, points, rgb = sweep.rows, sweep.points, sweep.rgb
        anchor = rows[1]
        require((anchor['arRunId'], anchor['epoch']) == (ref['arRunId'], ref['epoch']),
                'Sweeps must share a tracking frame')
        conflicts = np.zeros(len(points), dtype=bool)
        for other in sweeps:
            if other.rows is not rows:
                conflicts |= in_free_space(points, other.rows[1], other.depth)
        raw = len(points)+sweep.weak+sweep.unsupported+sweep.ambiguous+(sweep.one_sided or 0)
        ledger.append(dict(indices=[r['index'] for r in rows], raw=raw,
                           lowSignal=sweep.weak, unsupportedPatch=sweep.unsupported,
                           ambiguousDepth=sweep.ambiguous, conflicts=int(conflicts.sum())))
        if sweep.one_sided is not None:
            ledger[-1]['oneSided'] = sweep.one_sided
            errors.append(sweep.error[~conflicts])
        parts.append((points[~conflicts], rgb[~conflicts]))
    xyz, colours = (np.concatenate(v) for v in zip(*parts))
    require(len(xyz), 'No consistent samples across sweeps')
    # Deduplicate in GLB precision. Sorting the original indices preserves
    # contiguous ranges for each source and its exact colour, without
    # averaging different physical surfaces into an unsupported point.
    voxels = np.floor(xyz.astype('<f4').astype(float)/.01).astype('int32')
    keys = np.ascontiguousarray(voxels).view('V12').ravel()
    if errors:
        # Prefer the candidate closest to its local surface. Stable ties
        # retain the original sweep and raster order. Never blend colours.
        order = np.argsort(np.concatenate(errors), kind='stable')
        kept = np.sort(order[np.unique(keys[order], return_index=True)[1]])
    else:
        kept = np.sort(np.unique(keys, return_index=True)[1])
    end = offset = 0
    for item, (points, _) in zip(ledger, parts):
        end += len(points)
        stop = int(np.searchsorted(kept, end))
        item.update(offset=offset, count=stop-offset, duplicates=len(points)-(stop-offset))
        offset = stop
    provenance = dict(method='webxr-stereo-estimate', arRunId=ref['arRunId'], epoch=ref['epoch'],
                      scaleMode=ref['scaleMode'], voxelSizeM=.01, sweeps=ledger, rejected=rejected)
    if 'oneSided' in ledger[0]:
        provenance['precision'] = True
    return xyz[kept], colours[kept], provenance


def _checked_sweep(rows, images, *, precision, defer_plane=False, keep_candidates=False):
    xyz, rgb, depth, _, disagreement, dominant = _match(
        rows, images, precision=precision, defer_plane=defer_plane)
    surface = supported_patch(depth)
    signal = distinguishable(rows, images[1], depth, surface=surface if precision else None)
    supported = signal & surface
    verified = supported & reprojection_support(rows, images, depth)
    keep = silhouette_support(verified, surface, disagreement) if precision else verified
    samples = keep[depth > 0]
    count = int(samples.sum())
    if count < max(256, .005*depth.size):
        raise NoSupport('Insufficient multi-view surface support')
    strong, solid = int(signal.sum()), int(supported.sum())
    clear = int(verified.sum()) if precision else count
    # Rank before filtering, so the support cannot improve merely by
    # removing inconsistent neighbours from a candidate's patch.
    error = patch_error(depth, surface)[keep] if precision else None
    return Sweep(rows, xyz[samples], rgb[samples], np.where(keep, depth, 0),
                 len(xyz)-strong, strong-solid, solid-clear,
                 clear-count if precision else None, error, depth if keep_candidates else None), dominant


def _plane_stats(points):
    """Normal and three RMS spreads in metres, thinnest first."""
    eig, vectors = np.linalg.eigh(np.cov(points.T))
    return points.mean(axis=0), vectors[:, 0], np.sqrt(np.maximum(0., eig))


def _confirmed_patch(points, patch):
    """Check the same extended plane in a second, independently accepted sweep.

    The two sets of rays need not see the exact same pixels. Fit the donor
    patch separately before fitting the union, so a large target cannot
    outvote an incompatible, line-like or thick donor patch.
    """
    origin, n, rms = _plane_stats(points)
    # Prefer a tight inlier band to exclude clutter. A small normal error
    # can move an entire distant patch outside it. In that case the broader
    # search must still pass the same angular, thickness and joint checks.
    gap = np.abs((patch-origin) @ n)
    overlap = patch[gap < .02]
    if len(overlap) < 512:
        overlap = patch[gap < .05]
    if len(overlap) < 512 or rms[0] > .012 or rms[1] < .05:
        return None
    _, m, other = _plane_stats(overlap)
    cosine = abs(float(n @ m))
    # Uniform clutter sliced at +/-20 mm already has an RMS of 11.55 mm
    # along this axis. Require a thinner surface before testing the union.
    if cosine < np.cos(np.radians(8)) or other[0] > .009 or other[1] < .05:
        return None
    # Equal numbers from both views, sampled deterministically across each raster.
    count = min(2048, len(points), len(overlap))
    sample = np.concatenate([a[np.linspace(0, len(a)-1, count, dtype=int)] for a in (points, overlap)])
    _, _, joint = _plane_stats(sample)
    if joint[0] <= .012:
        return dict(kind='shared-plane', support=len(overlap), rmsM=float(joint[0]),
                    angleDeg=float(np.degrees(np.arccos(min(1., cosine)))))


def recover_sweep(rows, images, accepted, *, keep_candidates=False):
    """Reconsider a dominant-plane rejection, never relaxing per-ray precision filters.

    A camera pan can imitate a planar homography. Require independently
    established tracking geometry plus either a separate, coherent relief
    feature or an extended plane seen in another original heading. Never
    pass a newly recovered view into this function as a witness.
    """
    require(len(rows) == 3, 'Need three frames per sweep')
    require(len(accepted) >= 2, 'Need two independent original sweeps')
    centre = rows[1]
    indices = set()
    for triplet in [rows] + [other.rows for other in accepted]:
        require(len(triplet) == 3, 'Need three frames per sweep')
        for record in triplet:
            require(record['index'] not in indices and record['arRunId'] == centre['arRunId']
                    and record['epoch'] == centre['epoch'], 'Need distinct views in one tracking frame')
            indices.add(record['index'])
    sweep, plane = _checked_sweep(rows, images, precision=True, defer_plane=True,
                                  keep_candidates=keep_candidates)
    if plane is None:
        raise NoSupport('Not a dominant-plane rejection')
    k, pos, rot = camera(centre)
    scale = k[0, 0]*min(abs((camera(rows[i])[1]-pos) @ rot[:, 0]) for i in (0, 2))
    # Convert the original inverse-depth fit into a world plane.
    normal = rot @ k.T @ plane
    distance = ((sweep.points-pos) @ normal - 1) / np.linalg.norm(normal)
    planar = sweep.points[np.abs(distance) < .025]
    if len(planar) < max(512, .7*len(distance)):
        raise NoSupport('Unstable dominant plane')
    y, x = np.nonzero(sweep.depth)
    disparity = scale / sweep.depth[y, x]
    residual = disparity - scale*(plane[0]*x + plane[1]*y + plane[2])
    for sign in (-1, 1):
        # A thin border strip or scattered mismatches cannot serve as a
        # second surface. Require distinct depth on actual stereo rays.
        mask = np.zeros(sweep.depth.shape, 'uint8')
        mask[y, x] = (sign*distance > .05) & (sign*residual < -1.5)
        core = cv2.erode(mask, np.ones((5, 5), 'uint8'), borderType=cv2.BORDER_CONSTANT, borderValue=0)
        stats = cv2.connectedComponentsWithStats(core)[2][1:]
        area = int(np.max(stats[:, -1], initial=0))
        if area >= max(256, .001*mask.size):
            return sweep, dict(kind='secondary-surface', support=area)
    # A uniform image shift alone is insufficient, even next to a wall.
    lo, hi = np.percentile(disparity, [10, 90])
    if hi-lo >= 2.:
        for other in accepted:
            row = other.rows[1]
            _, origin, basis = camera(row)
            if np.linalg.norm(pos-origin) < .20 or rot[:, 2] @ basis[:, 2] > np.cos(np.radians(15)):
                continue
            proof = _confirmed_patch(planar, other.points)
            if proof is not None:
                return sweep, dict(proof, witness=row['index'])
    raise NoSupport('No independent support for dominant plane')


def solve_sweeps(folder, groups, *, precision=False, keep_candidates=False):
    """Only disjoint triplets of a single saved session, AR run and tracking epoch."""
    require(2 <= len(groups) <= 4, 'Choose two to four sweeps')
    indices = [i for group in groups for i in group]
    require(indices == sorted(set(indices)), 'Choose ordered, disjoint sweeps')
    catalogue = records(folder)
    sweeps, rejected = [], []
    frame = None
    for group in groups:
        rows, images = load(folder, group, catalogue)
        anchor = rows[1]
        current = (anchor['arRunId'], anchor['epoch'])
        require(frame is None or frame == current, 'Sweeps must share a tracking frame')
        frame = current
        try:
            sweep, _ = _checked_sweep(rows, images, precision=precision, keep_candidates=keep_candidates)
        except NoSupport as error:
            rejected.append(dict(indices=group, reason=str(error)))
            continue
        sweeps.append(sweep)
    if len(sweeps) < 2:
        raise NoSupport('Need two supported sweeps')
    return sweeps, rejected


def sweep_cloud(folder, groups, *, precision=False):
    return combine(*solve_sweeps(folder, groups, precision=precision))


def glb(points, rgb, provenance=None, *, name='WebXR stereo estimate'):
    """An unlit, coloured POINTS primitive in the WebXR world frame."""
    xyz = points.astype('<f4')
    n = len(xyz)
    binary = xyz.tobytes() + np.column_stack([rgb, np.full(n, 255, dtype='uint8')]).tobytes()
    scene = {
        'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}],
        'nodes': [{'mesh': 0, 'name': name}],
        'meshes': [{'primitives': [{'mode': 0, 'attributes': {'POSITION': 0, 'COLOR_0': 1}}]}],
        'buffers': [{'byteLength': len(binary)}],
        'bufferViews': [{'buffer': 0, 'byteLength': n*12}, {'buffer': 0, 'byteOffset': n*12, 'byteLength': n*4}],
        'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': n, 'type': 'VEC3',
                       'min': xyz.min(axis=0).tolist(), 'max': xyz.max(axis=0).tolist()},
                      {'bufferView': 1, 'componentType': 5121, 'count': n, 'type': 'VEC4', 'normalized': True}]
    }
    if provenance is not None:
        scene['nodes'][0]['extras'] = provenance
    header = json.dumps(scene).encode()
    header += b' ' * (-len(header) % 4)
    return (struct.pack('<4sIII4s', b'glTF', 2, 28+len(header)+len(binary), len(header), b'JSON')
            + header + struct.pack('<I4s', len(binary), b'BIN\0') + binary)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('session', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('indices', type=int, nargs=3)
    parser.add_argument('--add', action='append', type=int, nargs=3,
                        help='Another ordered triplet in the same run and epoch (up to three)')
    parser.add_argument('--precision', action='store_true',
                        help='With --add, retry narrow plane fits and verify both axes near silhouettes')
    args = parser.parse_args()
    if args.precision and not args.add:
        parser.error('--precision requires --add')
    cv2.setNumThreads(1)
    if args.add:
        points, rgb, provenance = sweep_cloud(args.session, [args.indices, *args.add], precision=args.precision)
        data = glb(points, rgb, provenance)
        report = dict(points=len(points), sweeps=provenance['sweeps'], rejected=provenance['rejected'])
    else:
        rows, images = load(args.session, args.indices)
        points, rgb, depth, _ = fuse(rows, images)
        data = glb(points, rgb)
        report = dict(points=len(points), fraction=len(points)/depth.size, indices=args.indices)
    with args.output.open('xb') as f:
        f.write(data)
    print(json.dumps(report))


if __name__ == '__main__':
    main()
