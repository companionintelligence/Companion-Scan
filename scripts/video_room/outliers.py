"""Conservative training-only cleanup for extreme unsupported Gaussian tails."""
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory

import numpy as np
from scipy.spatial import cKDTree

from . import panes, splat_score, worker


def _blocked(model, sigma, span, camera, frame, rays, depth):
    """Conservative opacity at the candidate centres, using indoor splats alone."""
    rotation, centre, focal, principal = camera
    K = np.diag([*focal, 1.])
    K[:2, 2] = principal-.5
    ids, xy, conic, *_ = splat_score._project(
        model, K, rotation, -rotation@centre, frame['w'], frame['h'])
    # No circular evidence from other oversized splats. Limit contributions
    # to nearby centres in the image. Omitting a tail can only retain a row.
    depths = (model.centres[ids]-centre) @ rotation[2]
    small = sigma[ids] < .1*span
    result = np.zeros(len(depth), dtype=bool)
    for i, pixel in enumerate(rays-.5):
        use = small & (depths < .5*depth[i]) & (np.max(np.abs(xy-pixel), axis=1) <= 64)
        dx, dy = (pixel-xy[use]).T
        a, b, c = conic[use].T
        power = a*dx**2 + b*dx*dy + c*dy**2
        alpha = np.minimum(.999, model.opacity[ids[use]]*np.exp(-np.maximum(0, power)))
        result[i] = np.prod(1-alpha[(alpha >= 1/255) & (power >= 0)]) <= .05
    return result


def _unsupported(model, train, seed):
    # An unobserved centre can still paint a large stripe in a new view.
    # Keep ordinary offscreen splats and any near the reconstructed cloud.
    low, high = np.quantile(seed, [.005, .995], axis=0)
    span = np.linalg.norm(high-low)
    sigma = np.linalg.norm(model.axes, axis=1).max(axis=1)
    candidates = np.flatnonzero(sigma > span)
    if not len(candidates):
        return candidates
    distances, _ = cKDTree(seed).query(model.centres[candidates])
    candidates = candidates[distances > span]
    if not len(candidates):
        return candidates
    doc = json.loads(worker.read(train/'transforms.json', worker.MB), object_pairs_hook=worker.unique)
    frames = doc.get('frames') if isinstance(doc, dict) else None
    if not isinstance(frames, list) or not 8 <= len(frames) <= 96:
        raise ValueError('Invalid training cameras.')
    seen = np.zeros(len(candidates), dtype=bool)
    keep = np.zeros_like(seen)
    shifted = np.zeros_like(seen)
    first = np.zeros((len(candidates), 3))
    # Bound additional projection work. If there are many potential rays,
    # retain every in-frame centre as in the off-camera-only path.
    budget = 2048
    for frame in frames:
        camera = panes._camera(frame)
        rotation, centre, focal, principal = camera
        xyz = (model.centres[candidates]-centre) @ rotation.T
        z = xyz[:, 2:]
        pixels = xyz[:, :2]*focal + z*principal
        size = np.array([frame['w'], frame['h']])
        inside = (pixels >= 0) & (pixels <= z*size)
        hit = np.flatnonzero((z[:, 0] > 0) & inside.all(axis=1) & ~keep)
        if not len(hit):
            continue
        first[hit[~seen[hit]]] = centre
        seen[hit] = True
        shifted[hit] |= np.linalg.norm(first[hit]-centre, axis=1) > .01*span
        uv = pixels[hit]/z[hit]
        # Even one clear, near, or ambiguous edge observation vetoes removal.
        protected = (z[hit, 0] <= span) | ((uv < .5) | (uv > size-.5)).any(axis=1)
        keep[hit[protected]] = True
        ids = hit[~protected]
        if len(ids) > budget:
            keep[seen] = True
            budget = 0
            continue
        if len(ids):
            budget -= len(ids)
            hidden = _blocked(model, sigma, span, camera, frame, uv[~protected], z[ids, 0])
            keep[ids[~hidden]] = True
    return candidates[~seen | (shifted & ~keep)]


def _copy_retained(source, target, count, remove):
    """Keep the original field order, comments and exact retained vertex bytes."""
    with source.open('rb') as stream:
        n, fields, _ = splat_score._header(stream)
        offset = stream.tell()
        stream.seek(0)
        header, changed = re.subn(rb'(?m)^element vertex [0-9]+(?=\r?$)',
                                  b'element vertex %d' % (count-len(remove)), stream.read(offset))
        if changed != 1 or n != count:
            raise ValueError('Unexpected training export header.')
        rows = np.fromfile(stream, dtype=f'V{4*len(fields)}', count=n)
        if len(rows) != n or stream.read(1):
            raise ValueError('Unexpected training export length.')
    keep = np.ones(count, dtype=bool)
    keep[remove] = False
    with target.open('xb') as stream:
        stream.write(header)
        rows[keep].tofile(stream)


def filter_unsupported(model_path: Path, train: Path, seed: np.ndarray) -> int:
    """Filter a private staged PLY before hashing or scoring. Never repair a failed solve."""
    model = splat_score.load(model_path)
    if seed is None or not splat_score._geometry(model, seed):
        return 0
    count = len(model.centres)
    remove = _unsupported(model, train, seed)
    if not len(remove):
        return 0
    if len(remove)*1000 > count:
        raise ValueError('Too many unsupported oversized splats. Capture another pass.')
    del model
    with TemporaryDirectory(dir=model_path.parent) as tmp:
        staged = Path(tmp)/'filtered.ply'
        _copy_retained(model_path, staged, count, remove)
        if not splat_score._geometry(splat_score.load(staged), seed):
            raise ValueError('Filtered geometry failed validation.')
        staged.replace(model_path)
    return len(remove)
