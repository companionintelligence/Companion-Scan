"""Optional local flow refinement. Always require a successful solve first."""
import cv2
import numpy as np
from scipy.spatial import cKDTree

if __package__:
    from .solve import _project, _triangulate
else:
    from solve import _project, _triangulate


def _normalize(gray):
    """Suppress local exposure gain and offset while preserving signed gradients."""
    blurred = cv2.GaussianBlur(gray, (5, 5), 1.16).astype('f')
    mu = cv2.blur(blurred, (31, 31))
    var = cv2.blur(blurred**2, (31, 31)) - mu**2
    return np.clip(128 + (blurred-mu)*35 / np.sqrt(100+np.maximum(var, 0)), 0, 255).astype('uint8')


def _reference_grid(cam, xyz):
    # Approximate depth only initializes optical tracking. No grid point becomes
    # geometry unless three observed pixels independently pass triangulation.
    w, h = cam['width'], cam['height']
    gw, gh = (w+9)//10, (h+9)//10
    y, x = np.mgrid[:gh, :gw]
    pixels = np.column_stack(((x.ravel()+.5)*w/gw-.5, (y.ravel()+.5)*h/gh-.5))
    z = xyz[cam['ids']] @ cam['R'][2]+cam['t'][2]
    _, near = cKDTree(cam['uv']).query(pixels, k=5)
    depth = np.median(z[near], axis=1)
    xy = cv2.undistortPoints(pixels, cam['K'], cam['dist']).reshape(-1, 2)
    world = (np.column_stack((xy, np.ones(len(xy)))) * depth[:, None] - cam['t']) @ cam['R']
    return world, pixels, (gh, gw)


def _motion(src, target, grid, view, uv):
    """Align a neighboring image to the center lens with calibrated reprojection."""
    world, pixels, shape = grid
    h, w = src.shape
    projected, z = _project(world, view)
    projected[z <= 0] = -100
    shift = np.clip(projected-pixels, -2*max(w,h), 2*max(w,h))
    field = cv2.resize(shift.reshape(*shape, 2).astype('f'), (w, h))
    field[:, :, 0] += np.arange(w, dtype='f')
    field[:, :, 1] += np.arange(h, dtype='f')[:, None]
    warped = cv2.remap(target, field, None, cv2.INTER_LINEAR)
    kw = dict(winSize=(15, 15), maxLevel=2,
              criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 18, .01))
    moved, found, err = cv2.calcOpticalFlowPyrLK(src, warped, uv, None, **kw)
    back, returned, _ = cv2.calcOpticalFlowPyrLK(warped, src, moved, None, **kw)
    refined = cv2.remap(field, moved[:, None, :], None, cv2.INTER_LINEAR).reshape(-1, 2)
    ok = ((found.ravel() > 0) & (returned.ravel() > 0) & (err.ravel() < 20)
          & (np.linalg.norm(uv-back, axis=1) < .82)
          & (refined > 5).all(1) & (refined < [w-6, h-6]).all(1))
    return refined, ok


def _patches(gray, xy):
    offsets = np.mgrid[-3:4, -3:4].reshape(2, -1).T.astype('f')
    samples = cv2.remap(gray, xy[:, None, :] + offsets[None, :, :], None, cv2.INTER_LINEAR)
    centered = samples - samples.mean(1, keepdims=True)
    return centered / np.maximum(1., np.linalg.norm(centered, axis=1, keepdims=True))


def refine_flow(solution, frames):
    """Return new points and tracks. Keep all approved poses and original observations."""
    cams = solution['cameras']
    extra = [[] for _ in cams]
    xyz = [solution['points']]
    rgb = [solution['colors']]
    count = len(xyz[0])
    for i in np.linspace(1, len(cams)-2, min(20, len(cams)-2), dtype=int):
        views = cams[i-1:i+2]
        ref = views[1]
        if max(ref['width'], ref['height']) > 1600:
            raise ValueError('Prepare frames with a maximum dimension of 1600 for refinement')
        images = [cv2.imread(str(frames[v['index']]), cv2.IMREAD_COLOR |
                             cv2.IMREAD_IGNORE_ORIENTATION) for v in views]
        if any(im is None or im.shape[:2] != (ref['height'], ref['width']) for im in images):
            raise ValueError('Expected the original solved keyframes')
        grays = [cv2.cvtColor(im, cv2.COLOR_BGR2GRAY) for im in images]
        normalized = [_normalize(gray) for gray in grays]
        uv = cv2.goodFeaturesToTrack(normalized[1], 11200, .003, 3, blockSize=5)
        if uv is None:
            continue
        uv = uv.reshape(-1, 2)
        fresh = cKDTree(ref['uv']).query(uv)[0] >= 3.
        uv = uv[fresh & (uv > 4).all(1) & (uv < [ref['width']-5, ref['height']-5]).all(1)]
        if not len(uv):
            continue
        grid = _reference_grid(ref, xyz[0])
        left, a = _motion(normalized[1], normalized[0], grid, views[0], uv)
        right, b = _motion(normalized[1], normalized[2], grid, views[2], uv)
        if not (a & b).any():
            continue
        tracks = [q[a & b] for q in (left, uv, right)]
        points, valid = _triangulate(views, tracks)
        # Independent, original-pixel checks. Reject unreliable KLT matches
        # at occlusion edges, where a depth initialization can be ambiguous.
        patches = [_patches(gray, q) for gray, q in zip(grays, tracks)]
        for j, k in ((0, 1), (1, 2), (0, 2)):
            valid &= (patches[j]*patches[k]).sum(1) > .39
        if not valid.any():
            continue
        ids = np.arange(count, count+valid.sum())
        samples = []
        for j, (im, q) in enumerate(zip(images, tracks)):
            x, y = np.rint(q[valid]).astype(int).T
            samples.append(im[y, x, ::-1])
            extra[i-1+j].append((ids, q[valid]))
        rgb.append(np.median(samples, axis=0).astype(np.uint8))
        xyz.append(points[valid])
        count += len(ids)
    cameras = [v.copy() for v in cams]
    for cam, rows in zip(cameras, extra):
        for j, key in enumerate(('ids', 'uv')):
            cam[key] = np.concatenate([cam[key]] + [row[j] for row in rows])
    added = count-len(xyz[0])
    metrics = dict(solution['metrics'], points=count, refined_points=added,
                   flow_points=solution['metrics']['flow_points']+added,
                   observations=sum(len(c['ids']) for c in cameras))
    return dict(points=np.concatenate(xyz), colors=np.concatenate(rgb),
                cameras=cameras, metrics=metrics)
