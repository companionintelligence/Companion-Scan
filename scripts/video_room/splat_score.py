"""Independent CPU checks of a frozen Brush export against ten unseen cameras.

Render the exported parameters, not the sparse seed or the trainer's previews.
All metrics use uncorrected RGB, including holes. Optional directional scenery
contributes colour behind the room but never opacity or geometry. Cameras
are OpenCV world-to-camera transforms with integer pixel centres. Coordinates,
private filenames and photos do not go into the result.
"""
from dataclasses import dataclass
import hashlib
import math
from pathlib import Path

import cv2
import numpy as np
from scipy.spatial.transform import Rotation

from . import scenery


MAX_SPLATS = 500_000
MAX_EDGE = 512
MAX_WORK = 60_000_000  # projected pixel / Gaussian pairs per view
BATCH = 400_000
DEGREES = {0: 0, 9: 1, 24: 2, 45: 3}


@dataclass
class Model:
    centres: np.ndarray
    axes: np.ndarray
    opacity: np.ndarray
    dc: np.ndarray
    sh: np.ndarray
    degree: int


def _require(ok):
    if not ok:
        raise ValueError('Invalid or unsupported Gaussian splat data.')


def _names(prefix, number):
    return [f'{prefix}_{i}' for i in range(number)]


def _header(f):
    """Only one dense float32 vertex element. Never trust header sizes."""
    fields = []
    count = None
    _require(f.readline(16).strip() == b'ply')
    _require(f.readline(64).split() == [b'format', b'binary_little_endian', b'1.0'])
    while True:
        line = f.readline(1024)
        _require(line.endswith(b'\n') and f.tell() <= 8192)
        tokens = line.decode('ascii').split()
        if tokens == ['end_header']:
            break
        if tokens[:1] == ['comment']:
            continue
        if tokens[:2] == ['element', 'vertex']:
            _require(count is None and len(tokens) == 3 and tokens[2].isdigit())
            count = int(tokens[2])
            _require(0 < count <= MAX_SPLATS)
            continue
        _require(count and len(tokens) == 3 and tokens[0] == 'property' and
                 tokens[1] == 'float' and tokens[2] not in fields)
        fields.append(tokens[2])
    n = sum(name.startswith('f_rest_') for name in fields)
    _require(n in DEGREES)
    required = set(['x', 'y', 'z', 'opacity'] + _names('scale', 3) + _names('rot', 4) +
                   _names('f_dc', 3) + _names('f_rest', n))
    _require(set(fields) in (required, required | {'nx', 'ny', 'nz'}))
    return count, fields, n


def load(ply: Path):
    """Read binary little-endian INRIA 3DGS parameters in any column order."""
    path = Path(ply)
    _require(path.is_file() and not path.is_symlink())
    with path.open('rb') as f:
        count, fields, n = _header(f)
        size = count*len(fields)
        offset = f.tell()
        _require(f.seek(0, 2) == offset + 4*size)
        f.seek(offset)
        raw = np.fromfile(f, dtype='<f4', count=size).reshape(count, len(fields))
        _require(not f.read(1) and np.isfinite(raw).all())

    def cols(names):
        return raw[:, [fields.index(name) for name in names]].astype('float64')

    centres = cols('xyz')
    quat = cols(_names('rot', 4))
    scale = cols(_names('scale', 3))
    # Unbounded parameters can overflow the GPU or produce unstable conics.
    _require(np.max(np.abs(raw)) <= 1.e6 and np.min(scale) >= -100 and np.max(scale) <= 20 and
             np.min(np.linalg.norm(quat, axis=1)) >= .001)
    axes = Rotation.from_quat(quat, scalar_first=True).as_matrix()*np.exp(scale[:, None, :])
    opacity = 1/(1+np.exp(-np.clip(cols(['opacity']).ravel(), -80, 80)))
    dc = .5 + cols(_names('f_dc', 3)) / math.sqrt(4*math.pi)
    # Channel-major coefficients in the file, ordered by harmonic within a channel.
    sh = raw[:, [fields.index(k) for k in _names('f_rest', n)]].reshape(count, 3, n//3)
    return Model(centres, axes, opacity, dc, sh, DEGREES[n])


def _colours(model, indices, rays):
    """Real spherical harmonics in the camera-to-point direction."""
    rgb = model.dc[indices]
    if model.degree:
        x, y, z = (rays/np.linalg.norm(rays, axis=1, keepdims=True)).T
        basis = [-.488602512*y, .488602512*z, -.488602512*x]
        if model.degree >= 2:
            basis.extend([1.092548431*x*y, -1.092548431*y*z, .315391565*(3*z*z-1),
                          -1.092548431*x*z, .546274215*(x*x-y*y)])
        if model.degree == 3:
            basis.extend([-.590043590*y*(3*x*x-y*y), 2.890611443*x*y*z,
                          -.457045799*y*(5*z*z-1), .373176333*z*(5*z*z-3),
                          -.457045799*x*(5*z*z-1), 1.445305721*z*(x*x-y*y),
                          -.590043590*x*(x*x-3*y*y)])
        rgb += np.einsum('ijk,ik->ij', model.sh[indices], np.column_stack(basis))
    return np.maximum(rgb, 0)


def _blend(rgb, transmission, pixels, alpha, colours):
    """Stable grouping preserves front-to-back order even across chunk edges."""
    if not len(pixels):
        return
    order = np.argsort(pixels, kind='stable')
    p, a = pixels[order], alpha[order]
    starts = np.r_[0, np.flatnonzero(np.diff(p))+1]
    occupied = p[starts]
    # Prefix sums in log space avoid underflow. Restart at each pixel.
    sums = np.r_[0., np.cumsum(np.log1p(-a))]
    within = sums[:-1] - np.repeat(sums[starts], np.diff(np.r_[starts, len(p)]))
    previous = transmission[p] * np.exp(within)
    # Match the renderer's early-out. Once opaque, no later batch contributes.
    weights = np.where(previous*(1-a) <= 1.e-4, 0., previous*a)
    rgb[occupied] += np.add.reduceat(weights[:, None]*colours[order], starts, axis=0)
    transmission[occupied] *= np.exp(np.diff(sums[np.r_[starts, len(p)]]))


def _project(model, K, R, t, width, height):
    cam = model.centres@R.T + t
    visible = np.flatnonzero((cam[:, 2] >= .01) & (model.opacity >= 1/255))
    ids = visible[np.argsort(cam[visible, 2], kind='stable')]
    z = cam[ids, 2:3]
    uv = cam[ids, :2]/z
    focal, centre = np.diag(K)[:2], K[:2, 2]
    xy = uv*focal + centre
    # Perspective Jacobian applied to each oriented Gaussian axis. Clamp
    # offscreen derivatives to the same 15% margin used by Brush.
    size = np.array([width, height])
    slope = np.clip(uv, (-.15*size-centre-.5)/focal, (1.15*size-centre-.5)/focal)
    axes = R@model.axes[ids]
    projected = (axes[:, :2] - slope[:, :, None]*axes[:, 2:])*(focal/z)[:, :, None]
    cov = projected@projected.transpose(0, 2, 1) + .3*np.eye(2)
    power = 2*np.log(255*model.opacity[ids, None])
    radius = np.sqrt(power*np.diagonal(cov, axis1=1, axis2=2))
    lo = np.ceil(np.clip(xy-radius, 0, size)).astype(np.int64)
    hi = np.floor(np.clip(xy+radius, -1, size-1)).astype(np.int64)
    spans = hi-lo+1
    areas = np.prod(spans, axis=1)
    keep = areas > 0
    c = cov[keep]
    det = c[:, 0, 0]*c[:, 1, 1] - c[:, 1, 0]**2
    _require(np.all(det > 0))
    conic = np.column_stack((c[:, 1, 1], -2*c[:, 0, 1], c[:, 0, 0]))/(2*det[:, None])
    return ids[keep], xy[keep], conic, lo[keep], spans[keep], areas[keep], c[:, 1, 1]


def _batches(counts, size):
    """Yield consecutive groups with at most one item's spill into the next bin."""
    ends = np.cumsum(counts)
    for batch in np.split(np.arange(len(counts)), np.flatnonzero(np.diff(ends//size))+1):
        if len(batch):
            yield batch


def _repeat(batch, counts):
    """Expand a consecutive batch and return the offset inside each item."""
    lengths = counts[batch]
    indices = np.repeat(batch, lengths)
    return indices, np.arange(len(indices))-np.repeat(np.cumsum(lengths)-lengths, lengths)


def _pixels(xy, conic, lo, spans, areas, variance_y, opacity):
    if areas.sum() <= MAX_WORK:
        for batch in _batches(areas, BATCH):
            i, offset = _repeat(batch, areas)
            yield i, lo[i, 0]+offset%spans[i, 0], lo[i, 1]+offset//spans[i, 0]
        return

    # The bounding boxes of thin, tilted splats can be mostly empty. For each
    # scanline solve A*dx² + B*dy*dx + C*dy² <= log(255*opacity). The residual
    # after completing the square is dy²/(2*variance_y). Pad the roots slightly
    # and keep the original per-pixel alpha test as the final authority.
    heights = spans[:, 1]
    remaining = MAX_WORK - int(heights.sum())
    _require(remaining >= 0)
    cutoff = np.log(255*opacity)
    for group in _batches(heights, 65536):
        i, row = _repeat(group, heights)
        y = lo[i, 1]+row
        dy = y-xy[i, 1]
        a = conic[i, 0]
        mid = xy[i, 0] - conic[i, 1]*dy/(2*a)
        width2 = (cutoff[i] - .5*dy**2/variance_y[i])/a
        radius = np.sqrt(np.maximum(0, width2)) + 1.e-5
        left = lo[i, 0]
        right = left+spans[i, 0]-1
        start = np.clip(np.ceil(mid-radius), left, right+1).astype(np.int64)
        end = np.clip(np.floor(mid+radius), left-1, right).astype(np.int64)
        lengths = np.maximum(0, end-start+1)
        remaining -= int(lengths.sum())
        _require(remaining >= 0)
        for batch in _batches(lengths, BATCH):
            line, offset = _repeat(batch, lengths)
            if len(line):
                yield i[line], start[line]+offset, y[line]



def _camera(K, R, t):
    K, R, t = (np.asarray(a, float) for a in (K, R, t))
    _require(K.shape == R.shape == (3, 3) and t.shape == (3,) and
             all(np.isfinite(a).all() and np.abs(a).max() <= 1.e8 for a in (K, R, t)) and
             np.allclose(K[2], [0, 0, 1]) and K[0, 1] == K[1, 0] == 0 and
             min(K[0, 0], K[1, 1]) > 0 and np.allclose(R@R.T, np.eye(3), atol=1.e-5)
             and np.linalg.det(R) > 0)
    return K, R, t


def render(model, K, R, t, width, height, *, background=None):
    """Return RGB uint8 and accumulated opacity, in OpenCV pixel coordinates."""
    _require(0 < width <= MAX_EDGE and 0 < height <= MAX_EDGE)
    K, R, t = _camera(K, R, t)
    ids, xy, conic, lo, spans, areas, variance_y = _project(model, K, R, t, width, height)
    colours = _colours(model, ids, model.centres[ids] + t@R)
    opacity = model.opacity[ids]
    rgb = np.zeros((width*height, 3))
    transmission = np.ones(width*height)
    for i, x, y in _pixels(xy, conic, lo, spans, areas, variance_y, opacity):
        dx, dy = x-xy[i, 0], y-xy[i, 1]
        sigma = conic[i, 0]*dx**2 + conic[i, 1]*dx*dy + conic[i, 2]*dy**2
        a = np.minimum(.999, opacity[i]*np.exp(-np.maximum(0, sigma)))
        valid = (a >= 1/255) & (sigma >= 0)
        pixels = (y[valid]*width + x[valid]).astype(np.int32)
        _blend(rgb, transmission, pixels, a[valid], colours[i[valid]])
    colour = rgb.reshape(height, width, 3)
    trans = transmission.reshape(height, width)
    if background is not None:
        colour += trans[:, :, None]*scenery.sample(background, K, R, width, height)
    image = np.rint(255*np.clip(colour, 0, 1)).astype('uint8')
    return image, 1-trans


def _geometry(model, seed):
    """Scale-free checks based on the server's trimmed splat/seed gates."""
    xyz = model.centres
    if len(xyz) < 1000:
        return False
    lo, hi = np.quantile(xyz, [.005, .995], axis=0)
    span = np.linalg.norm(hi-lo)
    core = xyz[((xyz >= lo) & (xyz <= hi)).all(1)]
    if span <= 0 or np.linalg.eigvalsh(np.cov(core.T))[0] <= span**2 * 1.e-8:
        return False
    if seed is None:
        return True
    points = np.asarray(seed, float)
    _require(points.ndim == 2 and points.shape[1] == 3 and 3 <= len(points) <= 1_000_000 and
             np.isfinite(points).all() and np.max(abs(points)) <= 1.e8)
    low, high = np.quantile(points, [.005, .995], axis=0)
    diagonal = np.linalg.norm(high-low)
    # The seed extent ratio is deliberately trimmed. The separate outside
    # fraction compares to the raw box expanded by a factor 1.5 about its centre.
    extra = .25*np.ptp(points, axis=0)
    outside = (xyz < points.min(0)-extra) | (xyz > points.max(0)+extra)
    return .1*diagonal <= span <= 2*diagonal and outside.any(1).mean() <= .25


def _ssim(a, b):
    """RGB SSIM using an 11×11 Gaussian window, excluding padded edges."""
    def blur(v):
        return cv2.GaussianBlur(v, (11, 11), 1.5)[5:-5, 5:-5]

    x, y = blur(a), blur(b)
    luminance = (2*x*y+.01**2)/(x*x+y*y+.01**2)
    contrast = (2*(blur(a*b)-x*y)+.03**2)/(blur(a*a)-x*x + blur(b*b)-y*y+.03**2)
    return float(np.clip(np.mean(luminance*contrast), -1, 1))


def _metrics(sample, observed, image, alpha):
    a, b = observed.astype(float)/255, image.astype(float)/255
    psnr = -10*math.log10(max(1.e-12, float(np.mean((a-b)**2))))
    error = np.abs(a-b).mean(2)
    patch, row, col = max((float(block.mean())*100, i, j)
                          for i, strip in enumerate(np.array_split(error, 4))
                          for j, block in enumerate(np.array_split(strip, 4, axis=1)))
    return dict(sample=sample, psnr=psnr, ssim=_ssim(a, b), coverage=float(np.mean(alpha >= .8)),
                row=row, col=col, patchErrorPct=patch)


def _view(view):
    _require(isinstance(view, dict) and {'K', 'R', 't', 'image'} <= view.keys())
    K, R, t = _camera(view['K'], view['R'], view['t'])
    observed = view['image']
    _require(isinstance(observed, np.ndarray) and observed.dtype == np.uint8 and
             observed.ndim == 3 and observed.shape[2] == 3)
    h, w = observed.shape[:2]
    _require(32 <= min(h, w) <= max(h, w) <= 8192)
    if max(w, h) > MAX_EDGE:
        scale = MAX_EDGE/max(w, h)
        width, height = round(scale*w), round(scale*h)
        _require(min(width, height) >= 32)
        observed = cv2.resize(observed, (width, height), interpolation=cv2.INTER_AREA)
        # OpenCV resize maps pixel centres, including the offset at the edge.
        sx, sy = width/w, height/h
        K = np.array([[sx, 0, (sx-1)/2], [0, sy, (sy-1)/2], [0, 0, 1]])@K
    return observed, K, R, t


def score(ply: Path, views, seed=None, *, background=None):
    """Score a fixed ten-view holdout. Missing/failed samples always fail the gate.

    Every successfully scored photo must pass the pilot thresholds. Averages are
    diagnostics on those photos only and can never compensate for missing views.
    The split and training-photo exclusion are enforced by the input stage.
    """
    if len(views) != 10:
        raise ValueError('Expected ten withheld views, including all failed placements.')
    model = load(ply)
    reasons, rows, seen, poses = set(), [], set(), []
    registered = 0
    if not _geometry(model, seed):
        reasons.add('geometry')
    for sample, view in enumerate(views, 1):
        if view is None:
            reasons.add('registration')
            continue
        registered += 1
        try:
            observed, K, R, t = _view(view)
            digest = hashlib.sha256(observed.tobytes()).digest()
            pose = np.column_stack((R, t))
            if digest in seen or any(np.allclose(pose, old, atol=1.e-7, rtol=0) for old in poses):
                reasons.add('duplicate')
                continue
            seen.add(digest)
            poses.append(pose)
            rendered, alpha = render(model, K, R, t, *observed.shape[1::-1], background=background)
            row = _metrics(sample, observed, rendered, alpha)
        except (ValueError, TypeError, cv2.error, FloatingPointError, OverflowError):
            reasons.add('render')
            continue
        rows.append(row)
        for name, limit in (('psnr', 22), ('ssim', .8), ('coverage', .90)):
            if row[name] < limit:
                reasons.add(name)
        if row['patchErrorPct'] > 25:
            reasons.add('patch')

    def average(name):
        return sum(r[name] for r in rows)/len(rows) if rows else None

    worst = None
    if rows:
        peak = max(rows, key=lambda row: row['patchErrorPct'])
        worst = {k: peak[k] for k in ('sample', 'row', 'col', 'patchErrorPct')}
    return dict(passed=not reasons, reasons=sorted(reasons), attempted=10, registered=registered,
                scored=len(rows), psnr=average('psnr'), ssim=average('ssim'), coverage=average('coverage'),
                worst=worst, views=rows, count=len(model.centres), degree=model.degree)
