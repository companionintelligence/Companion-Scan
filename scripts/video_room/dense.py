"""Evidence-gated multi-view patch tracks for the optional local dense pass."""

import cv2
import numpy as np
from scipy.spatial import cKDTree

if __package__:
    from .refine import _motion, _normalize, _reference_grid
    from .solve import _flow_neighbor, _triangulate
    from .stereo import _ncc_patch
else:
    from refine import _motion, _normalize, _reference_grid
    from solve import _flow_neighbor, _triangulate
    from stereo import _ncc_patch


def _samples(gray, observed, frame):
    # Sample across edges and textured interiors, not just the strongest corners.
    # Stagger the grid between frames. OpenCV's remap limits each axis to 32766.
    h, w = gray.shape
    step = max(4, int(np.ceil(np.sqrt((w*h)/26000))))
    y, x = 9+frame*3 % step, 9+frame*7 % step
    uv = np.mgrid[y:h-9:step, x:w-9:step][::-1].reshape(2, -1).T.astype('f')
    return uv[cKDTree(observed).query(uv)[0] >= 3.], step


def _tracks(views, images, points):
    ref = views[1]
    gray = [cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) for image in images]
    uv, step = _samples(gray[1], ref['uv'], ref['index'])
    if not len(uv):
        return
    normalized = [_normalize(im) for im in gray]
    # Depth priors seed search only. Fit independently to each side, require
    # sub-pixel round trips and triangulate from all three measured coordinates.
    grid = _reference_grid(ref, points)
    left, a = _motion(normalized[1], normalized[0], grid, views[0], uv)
    right, b = _motion(normalized[1], normalized[2], grid, views[2], uv)
    if not (a & b).any():
        return
    tracks = [q[a & b] for q in (left, uv, right)]
    xyz, valid = _triangulate(views, tracks)
    # Use the original pixels (not normalized/warped) to verify local texture,
    # agreement between the outer observations and stable center color.
    patches, colors = [], []
    for image, mono, q in zip(images, gray, tracks):
        patch, contrast = _ncc_patch(mono, q)
        patches.append(patch)
        valid &= contrast > 48
        x, y = np.rint(q).astype(int).T
        colors.append(image[y, x, ::-1])
    for j, k in ((0, 1), (1, 2), (0, 2)):
        valid &= (patches[j]*patches[k]).sum(1) > .59
    valid &= np.ptp(colors, axis=0).mean(axis=1) < 58
    idx = np.flatnonzero(valid)
    if len(idx) < 3:
        return
    # A single accidental match cannot create a track in an empty area.
    dist, near = cKDTree(tracks[1][idx]).query(tracks[1][idx], k=3)
    depth = xyz[idx] @ ref['R'][2] + ref['t'][2]
    coherent = ((dist[:, 1:] <= step*2.75) &
                (abs(depth[near[:, 1:]]/depth[:, None]-1) < .045)).any(1)
    idx = idx[coherent]
    if not len(idx):
        return
    return xyz[idx], np.median(colors, axis=0).astype('uint8')[idx], [q[idx] for q in tracks]


def refine_dense(solution, frames):
    """Append independent tracks after flow and stereo, without changing poses."""
    cams = solution['cameras']
    xyz, rgb = [solution['points']], [solution['colors']]
    count = len(xyz[0])
    if not 3 <= len(cams) <= 96 or len(cams) != len(frames) or count > 500_000:
        raise ValueError('Expected a single solved walk within the room track budget')
    if 'dense_points' in solution['metrics']:
        raise ValueError('Dense refinement requires the original solution')
    extra = [[] for _ in cams]
    last = len(cams)-2
    for i in np.linspace(1, last, min(20, last), dtype=int):
        if count == 500_000:
            break
        indices = (_flow_neighbor(cams, xyz[0], i, -1), i, _flow_neighbor(cams, xyz[0], i, 1))
        views = [cams[j] for j in indices]
        h, w = views[1]['height'], views[1]['width']
        if max(h, w) > 1600:
            raise ValueError('Expected working images up to 1600 pixels per side')
        images = [cv2.imread(str(frames[c['index']]), cv2.IMREAD_COLOR |
                             cv2.IMREAD_IGNORE_ORIENTATION) for c in views]
        if any(im is None or im.shape[:2] != (h, w) for im in images):
            raise ValueError('Expected the original working frames')
        rows = _tracks(views, images, xyz[0])
        if rows is None:
            continue
        points, colors, tracks = rows
        chosen = np.linspace(0, len(points)-1, min(len(points), 4500, 500000-count), dtype=int)
        ids = np.arange(count, count+len(chosen))
        for j, q in zip(indices, tracks):
            extra[j].append((ids, q[chosen]))
        xyz.append(points[chosen])
        rgb.append(colors[chosen])
        count += len(ids)
    cameras = [v.copy() for v in cams]
    for cam, rows in zip(cameras, extra):
        for j, key in enumerate(('ids', 'uv')):
            cam[key] = np.concatenate([cam[key]] + [row[j] for row in rows])
    metrics = dict(solution['metrics'], points=count, dense_points=count-len(xyz[0]),
                   observations=sum(len(c['ids']) for c in cameras))
    return dict(points=np.concatenate(xyz), colors=np.concatenate(rgb),
                cameras=cameras, metrics=metrics)
