"""Experimental local CPU stereo for chronologically ordered calibrated cameras.

The optional pass adds observations after refine_flow. It never supplies evidence
to the initial pose solver. Use only with matching normalized input keyframes.
"""
import cv2
import numpy as np
from scipy.spatial import cKDTree

if __package__:
    from .solve import _center, _triangulate
else:
    from solve import _center, _triangulate


def _disparity(a, b, low, span):
    # Horizontal disparity is positive by construction. Solve the reverse
    # direction on flipped images to use identical search and validity rules.
    block = 5
    matcher = cv2.StereoSGBM_create(
        minDisparity=low, numDisparities=span, blockSize=block,
        P1=8*block**2, P2=36*block**2, disp12MaxDiff=1, preFilterCap=31,
        uniquenessRatio=9, speckleWindowSize=32, speckleRange=2,
        mode=cv2.STEREO_SGBM_MODE_SGBM_3WAY)
    return matcher.compute(a, b).astype('f') / 16


def _pair(a, b, im_a, im_b, points):
    """Rotate two image planes to a common optical axis perpendicular to baseline."""
    delta = _center(b) - _center(a)
    baseline = np.linalg.norm(delta)
    if baseline <= 1.e-9:
        return None
    x = delta / baseline
    y = np.cross(a['R'][2]+b['R'][2], x)
    if np.linalg.norm(y) < 1.e-6:
        return None
    y /= np.linalg.norm(y)
    rect = np.stack((x, y, np.cross(x, y)))
    if min(rect[2] @ cam['R'][2] for cam in (a, b)) < .52:
        return None
    w, h = a['width'], a['height']
    scale = min(1., 1040 / max(w, h))
    w, h = round(w*scale), round(h*scale)
    f = float(a['K'][0, 0]) * .84 * scale
    K = np.array([[f, 0., (w-1)/2], [0., f, (h-1)/2], [0., 0., 1.]])
    ids = np.intersect1d(a['ids'], b['ids'])
    z = (points[ids] - _center(a)) @ rect[2]
    disparities = f * baseline / z[z > 0]
    if len(disparities) < 16:
        return None
    start, stop = np.percentile(disparities, [2, 98])
    low = max(1, int(.58 * start)-3)
    span = min(320, int(np.ceil((1.5 * stop+5-low)/16))*16)
    span = min(span, (w//2-low)//16*16)
    if span < 16:
        return None
    maps, gray = [], []
    for cam, im in ((a, im_a), (b, im_b)):
        m = cv2.initUndistortRectifyMap(cam['K'], cam['dist'], rect @ cam['R'].T,
                                       K, (w, h), cv2.CV_32FC2)[0]
        g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
        g = cv2.GaussianBlur(g, (5, 5), .82)
        maps.append(m)
        gray.append(cv2.remap(g, m, None, cv2.INTER_LINEAR))
    left = _disparity(gray[0], gray[1], low, span)
    right = _disparity(gray[1][:, ::-1], gray[0][:, ::-1], low, span)[:, ::-1]
    return (a, b), rect, K, maps, gray, (left, right), low


def _sample(im, uv):
    return cv2.remap(im, uv.astype('f')[:, None, :], None, cv2.INTER_LINEAR,
                     borderMode=cv2.BORDER_CONSTANT, borderValue=-100)[:, 0]


def _ncc_patch(gray, uv):
    offsets = np.mgrid[-4:5, -4:5].reshape(2, -1).T.astype('f')
    patches = cv2.remap(gray, uv.astype('f')[:, None, :] + offsets, None,
                        cv2.INTER_LINEAR).astype('f')
    patches -= patches.mean(axis=1, keepdims=True)
    norm = np.linalg.norm(patches, axis=1)
    return patches / np.maximum(1., norm[:, None]), norm


def _track(pair, uv, slot):
    cams, rect, K, maps, gray, disparities, low = pair
    cam = cams[slot]
    rev = 1-slot
    xy = cv2.undistortPoints(uv, cam['K'], cam['dist'], R=rect @ cam['R'].T, P=K).reshape(-1, 2)
    d = _sample(disparities[slot], xy)
    moved = xy.copy()
    moved[:, 0] += d*(1 if slot else -1)
    back = _sample(disparities[rev], moved)
    coords = _sample(maps[rev], moved)
    h, w = gray[0].shape
    valid = ((d > low+.25) & (back > low+.25) & (abs(back-d) < .85)
             & (xy >= 6).all(1) & (xy < [w-7, h-7]).all(1)
             & (moved >= 6).all(1) & (moved < [w-7, h-7]).all(1)
             & (coords >= 6).all(1)
             & (coords < [cam['width']-7, cam['height']-7]).all(1))
    if valid.any():
        first, contrast = _ncc_patch(gray[slot], xy[valid])
        second, other = _ncc_patch(gray[rev], moved[valid])
        original = np.flatnonzero(valid)
        score = (first*second).sum(1)
        # Fit a local peak one rectified pixel to each side.
        lo = (first*_ncc_patch(gray[rev], moved[valid]-[1, 0])[0]).sum(1)
        hi = (first*_ncc_patch(gray[rev], moved[valid]+[1, 0])[0]).sum(1)
        curvature = 2*score-lo-hi
        delta = np.clip((hi-lo)*.5 / np.maximum(curvature, .01), -.6, .6)
        refined = moved[valid].copy()
        refined[:, 0] += delta
        coords[original] = _sample(maps[rev], refined)
        valid[original] = ((contrast > 48) & (other > 48) & (score > .59)
                           & (curvature > .025) & (abs(lo-hi) < 2.4*curvature))
    # Subpixel refinement can leave the original image near a grazing ray.
    valid &= (coords > 1).all(1) & (coords < [cam['width']-2, cam['height']-2]).all(1)
    return coords, valid


def refine_stereo(solution, frames):
    """Return independent three-view stereo tracks appended to an accepted solution."""
    cams = solution['cameras']
    extra = [[] for _ in cams]
    xyz, rgb = [solution['points']], [solution['colors']]
    count = len(xyz[0])
    previous, second = -2, None
    # Two rectified pairs are resident at once. Bound search, image size,
    # sampled triples, and new points separately for long clips.
    for i in np.linspace(1, len(cams)-2, min(20, len(cams)-2), dtype=int):
        views = cams[i-1:i+2]
        cam = views[1]
        w, h = cam['width'], cam['height']
        if max(w, h) > 1600:
            raise ValueError('Expected working images up to 1600 pixels per side')
        images = [cv2.imread(str(frames[c['index']]), cv2.IMREAD_COLOR |
                             cv2.IMREAD_IGNORE_ORIENTATION) for c in views]
        if any(im is None or im.shape[:2] != (h,w) for im in images):
            raise ValueError('Expected the original working frames')
        first = second if previous+1 == i else _pair(*views[:2], *images[:2], xyz[0])
        second = _pair(*views[1:], *images[1:], xyz[0])
        previous = i
        if first is None or second is None:
            continue
        step = max(4, int(np.ceil(np.sqrt((w*h)/24000))))
        uv = np.mgrid[9:h-9:step,9:w-9:step][::-1].reshape(2, -1).T.astype('f')
        uv = uv[cKDTree(cam['uv']).query(uv)[0] >= 3.]
        if not len(uv):
            continue
        left, a = _track(first, uv, 1)
        right, b = _track(second, uv, 0)
        if not (a & b).any():
            continue
        tracks = [q[a & b] for q in (left, uv, right)]
        points, valid = _triangulate(views, tracks)
        if not valid.any():
            continue
        idx = np.flatnonzero(valid)
        if len(idx) < 3:
            continue
        dist, near = cKDTree(tracks[1][idx]).query(tracks[1][idx], k=3)
        depth = points[idx] @ cam['R'][2] + cam['t'][2]
        # Isolated agreements often come from the wrong side of an occlusion.
        # Require a neighboring reference pixel at a consistent depth.
        coherent = ((dist[:, 1:] <= step*2.75) &
                    (abs(depth[near[:, 1:]] / depth[:, None] - 1) < .045)).any(1)
        idx = idx[coherent]
        if not len(idx):
            continue
        if len(idx) > 4500:
            idx = idx[np.linspace(0, len(idx)-1, 4500, dtype=int)]
        ids = np.arange(count, count+len(idx))
        samples = []
        for j, (im, q) in enumerate(zip(images, tracks)):
            x, y = np.rint(q[idx]).astype(int).T
            samples.append(im[y, x, ::-1])
            extra[i-1+j].append((ids, q[idx]))
        rgb.append(np.median(samples, axis=0).astype(np.uint8))
        xyz.append(points[idx])
        count += len(ids)
    cameras = [v.copy() for v in cams]
    for cam, rows in zip(cameras, extra):
        for j, key in enumerate(('ids', 'uv')):
            cam[key] = np.concatenate([cam[key]] + [row[j] for row in rows])
    metrics = dict(solution['metrics'], points=count, stereo_points=count-len(xyz[0]),
                   observations=sum(len(c['ids']) for c in cameras))
    return dict(points=np.concatenate(xyz), colors=np.concatenate(rgb),
                cameras=cameras, metrics=metrics)
