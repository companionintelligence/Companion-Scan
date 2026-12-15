"""Private RGB-D localization. Cache only registered reference features in a single-session worker."""
import argparse
import base64
from dataclasses import dataclass
import hashlib
import io
import json
from pathlib import Path
import re
import sys

import cv2
import numpy as np
from PIL import Image
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from mask_geometry import pose, records, samples

cv2.setNumThreads(2)
MAX_VIEWS = 16
MAX_POOL = 32
GRID = 8


def features(raw):
    with Image.open(io.BytesIO(raw)) as im:
        if im.format != 'JPEG' or im.width * im.height > 8_000_000 or im.getexif().get(274, 1) != 1:
            raise ValueError('Expected an upright JPEG')
        gray = np.array(im.convert("L"))
    kp, desc = cv2.SIFT_create(nfeatures=1600).detectAndCompute(gray, None)
    if desc is None:
        return gray.shape, None, None
    # RootSIFT. Use pixel centres consistently with mask_geometry and the PINHOLE calibration.
    desc = np.sqrt(desc / np.maximum(1., desc.sum(axis=1, keepdims=True)))
    return gray.shape, np.array([k.pt for k in kp]) + 0.5, desc


def diverse_indices(rows):
    """Use complementary centres and optical axes, including the ends of the capture."""
    if len(rows) <= MAX_POOL:
        return list(range(len(rows)))
    vectors = []
    for _, row, _ in rows:
        pos, rotation = pose(row['pose'])
        vectors.append(np.r_[pos, rotation.apply([0., 0., -1.])])
    vectors = np.asarray(vectors)
    chosen = [0, len(rows)-1]
    nearest = np.sum((vectors-vectors[0])**2, axis=1)
    nearest[0] = -1
    while len(chosen) < MAX_POOL:
        nearest = np.minimum(nearest, np.sum((vectors-vectors[chosen[-1]])**2, axis=1))
        nearest[chosen[-1]] = -1
        chosen.append(int(np.argmax(nearest)))
    return sorted(chosen)


def digest(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 16 << 20:
        raise ValueError('Invalid reference')
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def inventory(folder):
    """Recheck content, including same-size replacements with preserved mtimes."""
    rows = records(folder)
    usable = [(name, row, fingerprint) for name, (row, fingerprint) in sorted(rows.items())
              if re.fullmatch(r'kf-[0-9]{5}\.jpg', name) and row.get('depth') and row.get('pose')]
    epochs = {(row.get('arRunId'), row.get('epoch', 0)) for row, _ in rows.values()}
    if len(epochs) != 1 or len(usable) < 2:
        raise ValueError('Need two registered RGB-D views from one tracking epoch')
    fingerprint = hashlib.sha256()
    for name in sorted(rows):
        fingerprint.update(rows[name][1].encode())
    selected = []
    for i in diverse_indices(usable):
        name, row, _ = usable[i]
        depth = row['depth']['file']
        if depth not in (name[:-4]+'.depth', name[:-4]+'.sensor-depth.png'):
            raise ValueError('Invalid depth reference')
        sha, depth_sha = digest(folder/name), digest(folder/depth)
        if row.get('imageSha256', sha) != sha or row.get('depthSha256', depth_sha) != depth_sha:
            raise ValueError('Changed reference')
        fingerprint.update((sha + depth_sha).encode())
        selected.append((name, row, sha, depth_sha))
    return selected, fingerprint.hexdigest()


@dataclass
class Reference:
    views: list
    hashes: set
    fingerprint: str


def reference(folder, prior=None):
    selected, fingerprint = inventory(folder)
    if prior and prior.fingerprint == fingerprint:
        return prior
    views, hashes = [], set()
    for name, row, sha, depth_sha in selected:
        if sha in hashes:
            continue
        hashes.add(sha)
        raw = (folder/name).read_bytes()
        if hashlib.sha256(raw).hexdigest() != sha:
            raise ValueError('Changed keyframe')
        (h, w), xy, desc = features(raw)
        if desc is None:
            continue
        frame = dict(file=name, width=w, height=h, sha256=sha)
        px, xyz, _, density = samples(folder, frame, row)
        if frame['depthSha256'] != depth_sha:
            raise ValueError('Changed depth')
        if len(px) < 50:
            continue
        centres = np.column_stack((px % w, px // w)) + 0.5
        distance, index = cKDTree(centres).query(xy)
        valid = distance <= min(3., 0.85/np.sqrt(density))
        if valid.sum() >= 50:
            views.append((desc[valid], xyz[index[valid]]))
    if len(views) < 2:
        raise ValueError('Insufficient reference features')
    return Reference(views, hashes, fingerprint)


def complementary(scores, counts, limit=MAX_VIEWS):
    """Greedily cover the query grid, then use the strongest remaining views for cross-checks."""
    remaining = [i for i, count in enumerate(counts) if count]
    chosen = []
    best = np.zeros(scores.shape[1])
    while remaining and len(chosen) < limit:
        gain = np.maximum(scores-best, 0).sum(axis=1)
        index = max(remaining, key=lambda i: (gain[i], counts[i]))
        best = np.maximum(scores[index], best)
        chosen.append(index)
        remaining.remove(index)
    return sorted(chosen)


def solve(candidates, xy, K, w, h):
    # Repeated observations of the same feature cannot vote more than once.
    seen2, seen3, obj, img = set(), set(), [], []
    for _, idx, pt in sorted(candidates, key=lambda item: item[0]):
        pixel, cell = tuple(xy[idx].astype(int)), tuple(np.rint(pt*500).astype(int))
        if pixel in seen2 or cell in seen3:
            continue
        seen2.add(pixel)
        seen3.add(cell)
        obj.append(pt)
        img.append(xy[idx])
    if len(obj) < 12:
        return None
    X, uv = np.array(obj), np.array(img)
    ok, r, t, inliers = cv2.solvePnPRansac(X, uv, K, None, iterationsCount=1200,
                                         reprojectionError=4., confidence=.999, flags=cv2.SOLVEPNP_EPNP)
    if not ok or inliers is None or len(inliers) < 10:
        return None
    X, uv = X[inliers[:, 0]], uv[inliers[:, 0]]
    if cv2.contourArea(cv2.convexHull(uv.astype('f'))) < .04*w*h:
        return None
    r, t = cv2.solvePnPRefineLM(X, uv, K, None, r, t)
    R = cv2.Rodrigues(r)[0]
    if np.any((X @ R.T + t.ravel())[:, 2] <= 0):
        return None
    error = cv2.projectPoints(X, r, t, K, None)[0].reshape(-1, 2) - uv
    centre = -R.T @ t.ravel()
    q = Rotation.from_matrix(R.T @ np.diag([1., -1., -1.])).as_quat()
    return dict(position=dict(zip('xyz', centre)), rotation=dict(zip('xyzw', q)), inliers=len(X),
                matches=len(obj), reprojectionErrorPx=float(np.sqrt(np.mean(np.sum(error**2, axis=1)))))


def localize(frame, ref):
    raw = base64.b64decode(frame['image']['base64'], validate=True)
    if hashlib.sha256(raw).hexdigest() in ref.hashes:
        return None
    (h, w), xy, desc = features(raw)
    k = frame['intrinsics']
    if (h, w) != (k['height'], k['width']) or desc is None:
        return None
    K = np.array([[k['fx'], 0, k['cx']], [0, k['fy'], k['cy']], [0, 0, 1]], dtype=float)
    bins = np.clip((xy * GRID / [w, h]).astype(int), 0, GRID-1)
    cells = bins[:, 1]*GRID + bins[:, 0]
    scores = np.zeros((len(ref.views), GRID*GRID))
    matched = []
    matcher = cv2.BFMatcher(cv2.NORM_L2)
    for index, (train, points) in enumerate(ref.views):
        matches = []
        for a, b in matcher.knnMatch(desc, train, k=2):
            if a.distance < .77*b.distance:
                matches.append((a.distance, a.queryIdx, points[a.trainIdx]))
                cell = cells[a.queryIdx]
                scores[index, cell] = max(scores[index, cell], 1-a.distance/b.distance)
        matched.append(matches)
    chosen = complementary(scores, list(map(len, matched)))
    result = solve([match for i in chosen for match in matched[i]], xy, K, w, h)
    if result is None:
        return None
    # A repeated texture can produce two strong but distant hypotheses. Independent PnP from
    # individual keyframes lets the server refuse that case before publishing a tracking transform.
    checks = []
    for matches in matched:
        if len(matches) >= 50:
            check = solve(matches, xy, K, w, h)
            if check is not None:
                checks.append(check)
    result.update(selectedViews=len(chosen), checks=checks)
    return result


def answer(folder, data, prior):
    if not 2 <= len(data['frames']) <= 3:
        raise ValueError("Expected two or three queries")
    ref = reference(folder, prior)
    results = [localize(f, ref) for f in data['frames']]
    if inventory(folder)[1] != ref.fingerprint:
        raise ValueError("Reference changed during query")
    print(json.dumps(dict(fingerprint=ref.fingerprint, views=len(ref.views), reused=ref is prior,
                          results=results), allow_nan=False), flush=True)
    return ref


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--session', type=Path, required=True)
    parser.add_argument('--serve', action='store_true')
    args = parser.parse_args()
    if args.serve:
        cached = None
        # Exactly one reference in memory. A closed pipe ends the worker even on parent death.
        while line := sys.stdin.buffer.readline():
            cached = answer(args.session, json.loads(line), cached)
            del line
    else:
        answer(args.session, json.load(sys.stdin), None)
