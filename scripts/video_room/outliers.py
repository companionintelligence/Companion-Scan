"""Conservative training-only cleanup for extreme off-camera Gaussian tails."""
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory

import numpy as np
from scipy.spatial import cKDTree

from . import panes, splat_score, worker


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
    for frame in frames:
        rotation, centre, focal, principal = panes._camera(frame)
        xyz = (model.centres[candidates]-centre) @ rotation.T
        z = xyz[:, 2:]
        # Corrected pixel edges. Retain even a centre exactly on the border
        # of a single training image, irrespective of occlusion or colour.
        pixels = xyz[:, :2]*focal + z*principal
        inside = (pixels >= 0) & (pixels <= z*[frame['w'], frame['h']])
        candidates = candidates[~((z[:, 0] > 0) & inside.all(axis=1))]
    return candidates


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
