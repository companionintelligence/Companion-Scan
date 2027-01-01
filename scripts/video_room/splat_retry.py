"""Bounded image registration against training landmarks when optical flow fails.

No held-out image can contribute points, update intrinsics or become an anchor.
A second set of landmark matches must confirm a candidate before the existing
new-view and independent render checks see it.
"""
from collections import defaultdict
from functools import lru_cache

import cv2
import numpy as np
from scipy.spatial import cKDTree


FEATURES = 3600
ANCHORS = 8


def _features(gray):
    # The input stage limits training images to 1600 px. Keep an explicit
    # descriptor cap as OpenCV may return extras tied at the cutoff.
    if max(gray.shape) > 1600:
        raise ValueError('Oversized training image.')
    detector = cv2.SIFT_create(nfeatures=FEATURES, contrastThreshold=.02)
    keys, desc = detector.detectAndCompute(gray, None)
    if desc is None or len(keys) < 2:
        return None
    return np.float32([k.pt for k in keys[:FEATURES]]), desc[:FEATURES].copy()


def _associated(features, camera, sparse):
    """Bind descriptors to the solver's observed, triangulated SIFT tracks."""
    if features is None:
        return None
    xy, desc = features
    valid = camera['ids'] < sparse
    ids = camera['ids'][valid]
    if not len(ids):
        return None
    _, near = cKDTree(camera['uv'][valid]).query(xy, distance_upper_bound=1.5)
    # cKDTree returns len(ids) for queries with no neighbour in range.
    return desc, np.append(ids, -1)[near]


def _mutual(target, source):
    """Require the 0.75 ratio in both directions. Ambiguous ties never win."""
    matcher = cv2.BFMatcher()
    desc, tracks = source
    forward = [a for a, b in matcher.knnMatch(target, desc, k=2)
               if tracks[a.trainIdx] >= 0 and a.distance < .75*b.distance]
    if not forward:
        return []
    selected = desc[[m.trainIdx for m in forward]]
    reverse = matcher.knnMatch(selected, target, k=2)
    return [(int(tracks[m.trainIdx]), m.queryIdx)
            for m, (a, b) in zip(forward, reverse, strict=True)
            if a.trainIdx == m.queryIdx and a.distance < .75*b.distance]


def _unique(xy, matches):
    """One vote per landmark and image location, including rotated descriptors."""
    pixels = defaultdict(set)
    landmarks = defaultdict(set)
    owners = defaultdict(set)
    pixels_xy = {}
    for anchor, pairs in enumerate(matches):
        for landmark, index in pairs:
            key = tuple(np.rint(xy[index]).astype(int))
            pixels[key].add(landmark)
            landmarks[landmark].add(key)
            owners[key].add(anchor)
            pixels_xy[key] = xy[index]
    keys = [key for key, ids in pixels.items()
            if len(ids) == 1 and len(landmarks[next(iter(ids))]) == 1]
    return ([next(iter(pixels[k])) for k in keys], np.float32([pixels_xy[k] for k in keys]),
            [owners[k] for k in keys])


def _fit(points, uv, owners, camera):
    # Reserve one fifth of correspondences. The pose solver and the refinement
    # never see these pixels. Keep all original PnP gates on the remainder.
    if len(points) < 31:
        return None
    order = np.random.default_rng(27).permutation(len(points))
    test, train = np.split(order, [len(order)//5])
    lens, dist = camera['K'], camera['dist']
    ok, r, t, kept = cv2.solvePnPRansac(points[train], uv[train], lens, dist,
                                       iterationsCount=500, reprojectionError=3., confidence=.999)
    if not ok or kept is None or len(kept) < max(24, len(train)*.5):
        return None
    fit = train[kept.ravel()]
    r, t = cv2.solvePnPRefineLM(points[fit], uv[fit], lens, dist, r, t)
    rotation = cv2.Rodrigues(r)[0]
    depth = points @ rotation[2] + t.ravel()[2]
    predicted = cv2.projectPoints(points, r, t, lens, dist)[0].reshape(-1, 2)
    error = np.linalg.norm(predicted-uv, axis=1)
    if not np.isfinite(error).all() or np.any(depth[fit] <= 0):
        return None
    good = (error <= 3.) & (depth > 0)
    if good[fit].sum() < max(24, len(train)*.5) or np.median(error[fit]) > 1.75:
        return None
    if good[test].sum() < 6 or np.median(error[test]) > 1.75:
        return None
    fit = fit[good[fit]]
    area = cv2.contourArea(cv2.convexHull(uv[fit]))
    if area < .08 * camera['width']*camera['height']:
        return None
    # Require actual inlier support in at least two separate training images.
    votes = np.bincount([a for i in fit for a in owners[i]])
    if (votes >= 6).sum() < 2:
        return None
    return dict(R=rotation, t=t.ravel(), K=lens, dist=dist), len(fit)


def make_retry(solution, frames):
    """Cache only training descriptors and track ids for this one segment."""
    @lru_cache(maxsize=ANCHORS)
    def source(i):
        gray = cv2.imread(str(frames[i]), cv2.IMREAD_GRAYSCALE)
        if gray is None:
            return None
        return _associated(_features(gray), solution['cameras'][i], solution['metrics']['sparse_points'])

    def retry(image, anchors):
        if len(anchors) < 2:
            return None
        cam = solution['cameras'][anchors[0]]
        observed = cv2.resize(image, (cam['width'], cam['height']), interpolation=cv2.INTER_AREA)
        target = _features(cv2.cvtColor(observed, cv2.COLOR_BGR2GRAY))
        if target is None:
            return None
        xy, descriptors = target
        matches = [_mutual(descriptors, src) for i in anchors[:ANCHORS] if (src := source(i)) is not None]
        ids, uv, owners = _unique(xy, matches)
        pose = _fit(solution['points'][ids], uv, owners, cam)
        if pose is not None:
            return observed, *pose
        return None

    return retry
