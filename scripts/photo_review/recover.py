"""Recover a relative pinhole camera from a render and an independent photo.

OpenCV coordinates, +Z forward. R and t send render camera points into
photo camera coordinates. Rotation-only results supply no position or scale.
"""
import cv2
import numpy as np


FEATURES = 1600
MIN_FIT, MIN_CHECK = 18, 5
INLIER_PX, CHECK_PX = 2.5, 1.5


def _unresolved(reason):
    return dict(mode='unresolved', reason=reason, rotation=None, translation=None,
                inliers=0, heldOut=0, errorPx=None)


def _features(image):
    sift = cv2.SIFT_create(nfeatures=FEATURES, contrastThreshold=.018)
    keys, desc = sift.detectAndCompute(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), None)
    if desc is None or len(keys) < MIN_FIT + MIN_CHECK:
        return None
    return np.array([k.pt for k in keys[:FEATURES]]), desc[:FEATURES]


def _pairs(render, photo):
    a, b = _features(render), _features(photo)
    if a is None or b is None:
        return None
    matcher = cv2.BFMatcher()
    matches = [m for m, n in matcher.knnMatch(a[1], b[1], k=2)
               if m.distance < .78 * n.distance]
    if not matches:
        return None
    reverse = matcher.knnMatch(b[1][[m.trainIdx for m in matches]], a[1], k=2)
    # A SIFT point can have several orientations. One 4-pixel cell in
    # either image gets one vote, including across the fit/check split.
    cells = [set(), set()]
    pairs = []
    for m, (r, other) in sorted(zip(matches, reverse), key=lambda pair: pair[0].distance):
        if r.trainIdx != m.queryIdx or r.distance >= .78 * other.distance:
            continue
        p, q = a[0][m.queryIdx], b[0][m.trainIdx]
        i, j = tuple(p // 4), tuple(q // 4)
        if i in cells[0] or j in cells[1]:
            continue
        cells[0].add(i)
        cells[1].add(j)
        pairs.append([p, q])
    if len(pairs) < MIN_FIT + MIN_CHECK:
        return None
    return np.random.default_rng(901).permutation(np.array(pairs))


def _rays(pixels, K):
    return np.column_stack((pixels, np.ones(len(pixels)))) @ np.linalg.inv(K).T


def _rotation(source, target):
    # Wahba's problem with a proper rotation, never a reflection.
    u, _, vt = np.linalg.svd(target.T @ source)
    if np.linalg.det(u @ vt) < 0:
        u[:, -1] *= -1
    return u @ vt


def _errors(points, pixels, K):
    xy = points @ K.T
    valid = xy[:, 2] > 1e-8
    error = np.full(len(xy), np.inf)
    error[valid] = np.linalg.norm(xy[valid, :2] / xy[valid, 2:] - pixels[valid], axis=1)
    return error


def _orientation(fit, K):
    a = _rays(fit[:, 0], K)
    b = _rays(fit[:, 1], K)
    a /= np.linalg.norm(a, axis=1, keepdims=True)
    b /= np.linalg.norm(b, axis=1, keepdims=True)
    rng = np.random.default_rng(15)
    best = np.zeros(len(a), bool)
    for _ in range(64):
        ids = rng.choice(len(a), 3, replace=False)
        R = _rotation(a[ids], b[ids])
        support = _errors(a @ R.T, fit[:, 1], K) <= INLIER_PX
        if support.sum() > best.sum():
            best = support
            if best.sum() >= .95 * len(a):
                break
    if best.sum() < MIN_FIT:
        return None
    return _rotation(a[best], b[best])


def _spread(matches, area, minimum):
    return all(cv2.contourArea(cv2.convexHull(np.float32(matches[:, j]))) >= minimum * area
               for j in (0, 1))


def _verify(pairs, points, n, K, area, R, t=None):
    projected = points @ R.T
    if t is not None:
        projected += t
    errors = _errors(projected, pairs[:, 1], K)
    support = errors <= INLIER_PX
    training, test = support[:n], support[n:]
    # Evaluate all held-out pairs, including outliers. None are fed back
    # into the solver, even after a successful check.
    median = float(np.median(errors[n:]))
    if (training.sum() < MIN_FIT or training.mean() < .60 or
            test.sum() < MIN_CHECK or test.mean() < .65 or median > CHECK_PX or
            not _spread(pairs[:n][training], area, .06) or
            not _spread(pairs[n:][test], area, .01)):
        return None
    return dict(mode='pose' if t is not None else 'rotation',
                reason=('Depth-supported pose. Check the scale of the source model.'
                        if t is not None else 'Orientation only. No reliable translation.'),
                rotation=R.tolist(), translation=None if t is None else t.tolist(),
                inliers=int(training.sum()), heldOut=int(test.sum()), errorPx=median)


def _pose(pairs, n, K, area, depth):
    xy = np.rint(pairs[:, 0]).astype(int)
    z = depth[xy[:, 1].clip(0, depth.shape[0]-1), xy[:, 0].clip(0, depth.shape[1]-1)]
    valid = np.isfinite(z) & (z > .01) & (z <= 1000)
    if valid[:n].sum() < MIN_FIT or valid[n:].sum() < MIN_CHECK:
        return None
    n = int(valid[:n].sum())
    pairs, z = pairs[valid], z[valid]
    rays = _rays(pairs[:, 0], K)
    xyz = np.ascontiguousarray(rays * z[:, None])
    target = np.ascontiguousarray(pairs[:n, 1])
    ok, vector, offset, inliers = cv2.solvePnPRansac(
        xyz[:n], target, K, None, iterationsCount=160,
        reprojectionError=INLIER_PX, confidence=.999, flags=cv2.SOLVEPNP_EPNP)
    if not ok or inliers is None or len(inliers) < MIN_FIT:
        return None
    ids = inliers.ravel()
    # A near-planar patch cannot reliably disambiguate a metric pose.
    singular = np.linalg.svd(xyz[ids] - xyz[ids].mean(axis=0), compute_uv=False)
    if singular[2] < .025 * singular[0]:
        return None
    vector, offset = cv2.solvePnPRefineLM(xyz[ids], target[ids], K, None, vector, offset)
    R = cv2.Rodrigues(vector)[0]
    t = offset.reshape(3)
    if not np.all(np.isfinite(t)) or not np.all(np.isfinite(R)):
        return None
    # Require an observable baseline. Dropping translation must hurt
    # reprojection, even allowing the best pure rotation on the fit set.
    a, b = rays[ids], _rays(target[ids], K)
    spin = _rotation(a / np.linalg.norm(a, axis=1, keepdims=True),
                     b / np.linalg.norm(b, axis=1, keepdims=True))
    check = pairs[n:, 1]
    spin_error = _errors(rays[n:] @ spin.T, check, K)
    full_error = _errors(xyz[n:] @ R.T + t, check, K)
    if (np.linalg.norm(t) < .005 * np.median(z[ids]) or
            (full_error + 1.5 < spin_error).mean() < .55):
        return None
    return _verify(pairs, xyz, n, K, area, R, t)


def recover(render, photo, K, depth=None):
    """Compare rectified BGR uint8 views sharing intrinsics and dimensions.

    depth, if supplied, is positive optical-axis Z in metres at render
    pixels. A valid translation is conditional on the supplied depth scale.
    """
    if (render.shape != photo.shape or render.ndim != 3 or render.shape[2] != 3
            or render.dtype != np.uint8 or photo.dtype != np.uint8):
        raise ValueError('Supply matching BGR uint8 images.')
    h, w = render.shape[:2]
    if min(h, w) < 32 or max(h, w) > 4096 or h*w > 8_000_000:
        raise ValueError('Unsupported camera image size.')
    K = np.asarray(K, dtype=np.float64)
    if (K.shape != (3, 3) or not np.isfinite(K).all() or
            K[0, 0] < 1 or K[1, 1] < 1 or not 0 <= K[0, 2] < w or not 0 <= K[1, 2] < h
            or K[0, 1] != 0 or K[1, 0] != 0 or list(K[2]) != [0, 0, 1]):
        raise ValueError('Invalid pinhole calibration.')
    if depth is not None and depth.shape != (h, w):
        raise ValueError('Depth must match the render pixel grid.')
    pairs = _pairs(render, photo)
    if pairs is None:
        return _unresolved('Too few distinct shared features. Check texture and overlap.')
    n = len(pairs) - max(MIN_CHECK, len(pairs)//5)
    R = _orientation(pairs[:n], K)
    rotation = None if R is None else _verify(pairs, _rays(pairs[:, 0], K), n, K, w*h, R)
    if depth is not None:
        try:
            pose = _pose(pairs, n, K, w*h, depth)
        except cv2.error:
            # Degenerate samples can make the numerical PnP step fail.
            # Only an independently validated orientation can still stand.
            pose = None
        if pose is not None:
            return pose
    return rotation or _unresolved('Insufficient distributed agreement on independent matches.')
