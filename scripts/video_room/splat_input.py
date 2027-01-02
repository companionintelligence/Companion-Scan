"""Build one private Brush dataset and ten separate, untrained camera checks.

The caller owns a temporary working directory. Only its train subdirectory
may be given to the trainer. No source names, phone identifiers or timestamps
are included in the dataset or metrics. The recovered frame has no known scale.
"""
import json
from pathlib import Path
import re

import cv2
import numpy as np

from .frames import _photos, _read, prepare
from .quality import _locate
from .solve import solve_frames
from .splat_retry import make_retry
from .worker import root


_SEED = np.dtype([('xyz', '<f4', 3), ('rgb', 'u1', 3)])
_HEADER = (b'ply\nformat binary_little_endian 1.0\nelement vertex %d\n'
           b'property float x\nproperty float y\nproperty float z\n'
           b'property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n')


def _seed(dataset, solution):
    # Keep only the calibrated multi-view points that passed solve._sparse.
    # Optical flow samples may help pose checks, but can duplicate seed points.
    points = solution['points'][:solution['metrics']['sparse_points']]
    rows = np.empty(len(points), dtype=_SEED)
    rows['xyz'] = points
    rows['rgb'] = solution['colors'][:len(points)]
    if not np.isfinite(rows['xyz']).all():
        raise ValueError('Invalid seed geometry.')
    with (dataset/'sparse_pc.ply').open('xb') as out:
        out.write(_HEADER % len(rows))
        rows.tofile(out)


def read_seed(dataset):
    """Read XYZ from our own fixed-layout dataset for the bounds check."""
    path = Path(dataset)/'sparse_pc.ply'
    if path.is_symlink() or not path.is_file():
        raise ValueError('Missing training seed.')
    with path.open('rb') as stream:
        prefix = stream.read(len(_HEADER)+8)
        match = re.search(rb'element vertex ([1-9][0-9]{0,6})\n', prefix)
        count = int(match[1]) if match else 0
        header = _HEADER % count
        if (not 160 <= count <= 1_000_000 or not prefix.startswith(header) or
                path.stat().st_size != len(header)+_SEED.itemsize*count):
            raise ValueError('Invalid training seed.')
        stream.seek(len(header))
        data = np.fromfile(stream, dtype=_SEED, count=count)
    if len(data) != count or not np.isfinite(data['xyz']).all():
        raise ValueError('Invalid training seed.')
    return data['xyz'].astype(np.float64)


def _projection(camera):
    """Use the same pinhole for both splits, excluding synthetic lens borders."""
    w, h = camera['width'], camera['height']
    k = camera['K'].copy()
    mx, my = cv2.initUndistortRectifyMap(k, camera['dist'], None, k, (w, h), cv2.CV_32FC1)
    valid = (mx >= 0) & (mx <= w-1) & (my >= 0) & (my <= h-1)
    # Crop symmetrically. Keep the center aligned even if one edge rounds
    # differently and reject a calibration requiring an extreme crop.
    for i in range(151):
        x, y = (i*w+999)//1000, (i*h+999)//1000
        if valid[y:h-y, x:w-x].all():
            k[:2, 2] -= [x, y]
            return k, (mx[y:h-y, x:w-x], my[y:h-y, x:w-x])
    raise ValueError('Too much lens distortion for a reliable pinhole image.')


def _transform(camera):
    # solve_frames maps world coordinates to OpenCV cameras, with +Z forward.
    # Brush reads OpenGL camera-to-world. Flip the camera Y and Z axes, never
    # the seed points or world translations.
    r, t = camera['R'], camera['t']
    c2w = np.eye(4)
    c2w[:3, :3] = r.T @ np.diag([1., -1., -1.])
    c2w[:3, 3] = -r.T @ t
    return c2w.tolist()


def _thumb(image):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    return cv2.resize(gray, (96, 72), interpolation=cv2.INTER_AREA)


def _require_opaque(source):
    """The ordinary RGB decoder discards PNG transparency. Refuse such input."""
    for path in _photos(source):
        # Called after prepare has verified size, type and image dimensions.
        # Check the file signature, including PNGs named with a JPEG suffix.
        with path.open('rb') as stream:
            if stream.read(8) != b'\x89PNG\r\n\x1a\n':
                continue
        image = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
        if image is None or (image.ndim == 3 and image.shape[2] == 4 and
                             np.any(image[:, :, 3] != np.iinfo(image.dtype).max)):
            raise ValueError('Use ordinary opaque camera photos without transparent pixels.')


def _dataset(dataset, solution, frames, k, maps):
    dataset.mkdir(mode=0o700)
    (dataset/'images').mkdir(mode=0o700)
    h, w = maps[0].shape
    # Pixel zero is centered at 0 in OpenCV and at 0.5 in Nerfstudio.
    lens = dict(w=w, h=h, fl_x=k[0, 0], fl_y=k[1, 1], cx=k[0, 2]+.5, cy=k[1, 2]+.5)
    rows, thumbs = [], []
    for i, (path, cam) in enumerate(zip(frames, solution['cameras'], strict=True)):
        image = _read(path)
        thumbs.append(_thumb(image))
        corrected = cv2.remap(image, *maps, cv2.INTER_LINEAR)
        name = f'images/{i:04}.png'
        # Brush uses the explicit alpha channel for its opacity loss. Only
        # the lens-corrected rectangle entirely backed by photo samples is
        # marked opaque. No padding or predicted surfaces enter the images.
        opaque = cv2.cvtColor(corrected, cv2.COLOR_BGR2BGRA)
        if not cv2.imwrite(str(dataset/name), opaque, [cv2.IMWRITE_PNG_COMPRESSION, 1]):
            raise ValueError('Could not stage training image.')
        rows.append(dict(file_path=name, transform_matrix=_transform(cam), **lens))
    _seed(dataset, solution)
    document = dict(camera_model='PERSPECTIVE', frames=rows, ply_file_path='sparse_pc.ply', **lens)
    with (dataset/'transforms.json').open('x', encoding='utf-8') as out:
        json.dump(document, out, allow_nan=False)
    return thumbs


def _novel(camera, points, prior, k, shape):
    """Reject a re-exposure at an already measured viewpoint.

    Compare actual projections rather than camera translations in arbitrary
    world units. Where at least 24 landmarks project inside both images,
    reject median displacements below 0.2% of the long edge. This estimates
    novelty only. Projected landmarks can be occluded.
    """
    h, w = shape
    projected = (points @ camera['R'].T + camera['t']) @ k.T
    xy = projected[:, :2] / np.maximum(1e-10, projected[:, 2:])
    visible = (projected[:, 2] > 0) & (xy >= 0).all(1) & (xy < [w, h]).all(1)
    if visible.sum() < 24:
        return False
    xyz, reference = points[visible], xy[visible]
    for other in prior:
        q = (xyz @ other['R'].T + other['t']) @ k.T
        uv = q[:, :2] / np.maximum(1e-10, q[:, 2:])
        joint = (q[:, 2] > 0) & (uv >= 0).all(1) & (uv < [w, h]).all(1)
        if joint.sum() >= 24:
            delta = np.linalg.norm(uv[joint]-reference[joint], axis=1)
            if np.median(delta) < .002 * max(w, h):
                return False
    return True


def _views(solution, walk, thumbs, k, maps, failures):
    """Locate each untouched view independently. Missing poses retain a slot."""
    checks = []
    match = make_retry(solution, walk.frames)
    prior = list(solution['cameras'])
    points = solution['points']
    for sample, (path, _) in enumerate(walk.checks, 1):
        image = _read(path)
        thumb = _thumb(image)
        # A return pass may overlap the beginning or middle of the walk.
        # Choose candidate *training* anchors, never other held-out photos.
        anchors = sorted(range(len(thumbs)), key=lambda i: cv2.absdiff(thumbs[i], thumb).mean())
        # A single training image can yield consistent optical flow at the
        # wrong pose. Prefer independent landmark support across cameras.
        # Choose once, before the novelty check and any rendered comparison.
        try:
            fit = match(image, anchors)
        except (cv2.error, ValueError, np.linalg.LinAlgError):
            fit = None
        if fit is None:
            try:
                fit = _locate(solution, walk.frames, image, anchors)
            except cv2.error:
                fit = None
        if fit is None:
            failures.append(dict(sample=sample, reason='pose'))
            checks.append(None)
            continue
        observed, camera, _ = fit
        if not _novel(camera, points, prior, k, maps[0].shape):
            failures.append(dict(sample=sample, reason='insufficient-new-view'))
            checks.append(None)
            continue
        prior.append(camera)
        corrected = cv2.remap(observed, *maps, cv2.INTER_LINEAR)
        checks.append(dict(image=cv2.cvtColor(corrected, cv2.COLOR_BGR2RGB),
                           K=k.copy(), R=camera['R'], t=camera['t']))
    return checks


def prepare_splat(source: Path, folder: bool, scratch: Path, count=64):
    """Prepare one ordered photo folder or video. Validate phone parts via inventory first."""
    source, scratch = root(Path(source)), root(Path(scratch))
    raw, dataset = scratch/'frames', scratch/'train'
    raw.mkdir(mode=0o700)
    walk = prepare(source, folder, raw, count, check_views=True)
    if folder:
        _require_opaque(source)
    solution = solve_frames(walk.frames, raw)
    lens, maps = _projection(solution['cameras'][0])
    thumbs = _dataset(dataset, solution, walk.frames, lens, maps)
    failures = []
    checks = _views(solution, walk, thumbs, lens, maps, failures)
    metrics = dict(trainingFrames=len(thumbs), heldOutFrames=len(checks),
                   registeredChecks=sum(c is not None for c in checks), failures=failures,
                   split=walk.stats, geometry=solution['metrics'])
    return dataset, checks, metrics
