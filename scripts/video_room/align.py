"""Register two private video-room proposals in arbitrary reference units, offline."""
import argparse
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import cv2
import numpy as np

from .alignment_model import Proposal, decode, read
from .quality import render


# Fractions of each visit's own robust diagonal. Require agreement both ways.
TOLERANCE = .015
MIN_INLIERS = 18
MIN_REGIONS = 3


@dataclass
class Features:
    points: np.ndarray
    screen: np.ndarray
    parts: np.ndarray
    descriptors: np.ndarray
    diagonal: float


def features(room: Proposal) -> Features:
    """Render the actual triangles, including overlap beyond the saved camera crop."""
    xyz = np.concatenate([p for _, p, _ in room.parts])
    uv = np.concatenate([v for _, _, v in room.parts])
    ids = np.repeat(np.arange(len(room.parts)), [len(p) for _, p, _ in room.parts])
    bounds = np.quantile(xyz.reshape(-1, 3), [.05, .95], axis=0)
    diagonal = float(np.linalg.norm(bounds[1]-bounds[0]))
    if diagonal < 1e-6:
        raise ValueError('Degenerate proposal bounds.')
    forward = room.target - room.eye
    forward /= np.linalg.norm(forward)
    right = np.cross(forward, room.up)
    right /= np.linalg.norm(right)
    rot = np.stack([right, np.cross(forward, right), forward])
    # Widen the shorter dimension especially for portrait walks. Keep a
    # bounded number of pixels, even if the supplied aspect is extreme.
    width, height = 1600, 1440
    focal = 600 / max(1, room.aspect) / np.tan(np.radians(room.fov/2))
    k = np.array([[focal, 0, width/2], [0, focal, height/2], [0, 0, 1]])
    rgb, owners = render((xyz, uv, np.arange(len(xyz)), None, room.atlas),
                         dict(R=rot, t=-rot@room.eye, K=k), width, height, width)
    gray = cv2.cvtColor(rgb, cv2.COLOR_BGR2GRAY)
    valid = cv2.erode((owners >= 0).astype(np.uint8), np.ones((5, 5), np.uint8))
    sift = cv2.SIFT_create(nfeatures=10000, contrastThreshold=.012)
    keys, desc = sift.detectAndCompute(gray, valid)
    if not keys:
        return Features(np.empty((0, 3)), np.empty((0, 2)), np.empty(0, int),
                        np.empty((0, 128), np.float32), diagonal)
    # Intersect the ray through the exact pixel whose z-buffer chose this
    # triangle. A subpixel feature can lie on a different side of a seam.
    pixels = np.rint([key.pt for key in keys]).astype(int)
    face = owners[pixels[:, 1], pixels[:, 0]]
    rays = np.c_[pixels, np.ones(len(pixels))] @ np.linalg.inv(k).T @ rot
    a, b, c = xyz[face].transpose(1, 0, 2)
    normal = np.cross(b-a, c-a)
    denom = (rays*normal).sum(1)
    z = np.divide(((a-room.eye)*normal).sum(1), denom,
                  where=denom != 0, out=np.zeros(len(a)))
    keep = (face >= 0) & (z > 0) & (z < 50000) & (desc.sum(1) > 0)
    points = room.eye + rays[keep]*z[keep, None]
    root = np.sqrt(desc[keep]/desc[keep].sum(1, keepdims=True))
    return Features(points, pixels[keep]/[width, height], ids[face[keep]], root, diagonal)


def _pairs(a, b):
    """Require the nearest neighbor and a distinctive descriptor in both directions."""
    if min(len(a.points), len(b.points)) < 2:
        return np.empty((2, 0), dtype=int)
    match = cv2.BFMatcher(cv2.NORM_L2)
    forward = match.knnMatch(a.descriptors, b.descriptors, k=2)
    reverse = match.knnMatch(b.descriptors, a.descriptors, k=2)
    candidates = []
    for best, other in forward:
        i, j = best.queryIdx, best.trainIdx
        back, alt = reverse[j]
        if back.trainIdx != i or other.distance <= 0 or alt.distance <= 0:
            continue
        ratio = max(best.distance/other.distance, back.distance/alt.distance)
        if ratio < .84:
            candidates.append((ratio, i, j))
    # A corner can have multiple SIFT orientations and scales. Count each
    # neighborhood at most once in either visit, including the holdout.
    used = set()
    keep = []
    for _, i, j in sorted(candidates):
        cells = [(k, *np.rint(x * [1600, 1440] / 12)) for k, x in enumerate((a.screen[i], b.screen[j]))]
        if used.isdisjoint(cells):
            used.update(cells)
            keep.append((i, j))
            if len(keep) == 700:
                break
    return np.asarray(keep, dtype=int).reshape(-1, 2).T


def _fit(x, y):
    """Batched least squares with one positive scale and a proper rotation."""
    u = x-x.mean(-2, keepdims=True)
    v = y-y.mean(-2, keepdims=True)
    left, singular, right = np.linalg.svd(v.swapaxes(-1, -2) @ u)
    sign = np.sign(np.linalg.det(left @ right))
    left[..., 2] *= sign[..., None]
    singular[..., 2] *= sign
    scale = singular.sum(-1)/np.maximum((u*u).sum((-1, -2)), 1e-15)
    linear = scale[..., None, None]*(left @ right)
    shift = y.mean(-2)-(linear @ x.mean(-2)[..., None])[..., 0]
    return linear, shift


def _errors(x, y, linear, shift):
    scale = np.linalg.norm(linear[..., 0], axis=-1)
    delta = x @ linear.swapaxes(-1, -2) + shift[..., None, :] - y
    return np.linalg.norm(delta, axis=-1)/np.clip(scale[..., None], 1e-12, 1)


def _consensus(x, y):
    """Bounded deterministic three-point RANSAC followed by trimmed refits."""
    samples = np.random.default_rng(82).integers(len(x), size=(4096, 3))
    score, best = 0, None
    for batch in np.split(samples, 16):
        unique = (np.diff(np.sort(batch), axis=1) > 0).all(1)
        batch = batch[unique]
        if not len(batch):
            continue
        linear, shift = _fit(x[batch], y[batch])
        d = _errors(x, y, linear, shift)
        votes = np.maximum(0, 1-(d/TOLERANCE)**2).sum(1)
        top = np.argmax(votes)
        if votes[top] > score:
            score, best = votes[top], d[top] < TOLERANCE
    if best is None or best.sum() < 4:
        return None
    for _ in range(6):
        linear, shift = _fit(x[best], y[best])
        updated = _errors(x, y, linear, shift) < TOLERANCE
        if updated.sum() < 4:
            return None
        if np.array_equal(updated, best):
            break
        best = updated
    return linear, shift


def _regions(screen):
    _, counts = np.unique(np.floor(screen*6), axis=0, return_counts=True)
    return int((counts >= 2).sum())


def _spread(points, screen, parts):
    axes = np.linalg.svd((points-points.mean(0))/np.sqrt(len(points)), compute_uv=False)
    area = cv2.contourArea(cv2.convexHull(np.float32(screen)))
    return (area >= .02 and axes[1] >= .02 and axes[2] >= .003 and
            len(np.unique(parts)) >= 2)


def _sensitivity(x, y, screens, linear, shift):
    """Held-in jackknife. Bound pose drift within half a diagonal of overlap."""
    center = x.mean(0)
    worst = 0.
    for screen in screens:
        cells = np.floor(screen*6)
        for cell in np.unique(cells, axis=0):
            keep = (cells != cell).any(1)
            if keep.sum() < 6:
                return float('inf')
            refit, offset = _fit(x[keep], y[keep])
            change = linear-refit
            drift = np.linalg.norm(change @ center+shift-offset)
            # Spectral norm bounds motion in any direction from the center.
            drift += .5*np.linalg.norm(change, ord=2)
            worst = max(worst, drift/min(1., np.linalg.norm(linear[:, 0])))
    return float(worst)


def register(a: Features, b: Features) -> dict:
    """Return a review proposal or an explicit refusal with no suggested transform."""
    i, j = _pairs(a, b)
    report = dict(schema='companion.visit-alignment.v1', measured=False, accepted=False,
                  reason='insufficient-matches', matches=len(i), inliers=0, regions=0,
                  heldOutMatches=0, heldOutInliers=0, medianErrorFraction=None,
                  p90ErrorFraction=None, regionDriftFraction=None, scale=None, movingToReference=None)
    if len(i) < MIN_INLIERS:
        return report
    x, y = a.points[i]/a.diagonal, b.points[j]/b.diagonal
    # Split before generating *any* hypothesis. The final transform is never
    # fitted to the withheld correspondences, even after they pass.
    order = np.random.default_rng(27).permutation(len(i))
    hold = np.zeros(len(i), dtype=bool)
    hold[order[::4]] = True
    report.update(heldOutMatches=int(hold.sum()), reason='weak-consensus')
    model = _consensus(x[~hold], y[~hold])
    if model is None:
        return report
    linear, shift = model
    d = _errors(x, y, linear, shift)
    support = d < TOLERANCE
    count = int(support.sum())
    hits = int((support & hold).sum())
    regions = min(_regions(a.screen[i[support]]), _regions(b.screen[j[support]]))
    report.update(inliers=count, heldOutInliers=hits, regions=regions)
    if count < max(MIN_INLIERS, .15*len(i)) or count-hits < 12:
        return report
    if hits < max(4, .10*hold.sum()):
        return dict(report, reason='failed-holdout')
    train = support & ~hold
    for cloud, src, index in ((x, a, i), (y, b, j)):
        k = index[train]
        if (_regions(src.screen[k]) < MIN_REGIONS or
                not _spread(cloud[train], src.screen[k], src.parts[k]) or
                np.linalg.norm(np.ptp(cloud[hold & support], axis=0)) < .08):
            return dict(report, reason='localized-or-flat')
    # Independently supported, conflicting motion can also explain a repeated
    # pattern or a large moved object. Do not choose between comparable models.
    others = ~support & ~hold
    if others.sum() >= .6*(count-hits):
        alt = _consensus(x[others], y[others])
        if alt and (_errors(x[others], y[others], *alt) < TOLERANCE).sum() >= .6*(count-hits):
            return dict(report, reason='competing-alignment')
    med, p90 = np.quantile(d[support], [.5, .9])
    if med > .009 or p90 > .014:
        return dict(report, reason='high-residual')
    drift = _sensitivity(x[train], y[train], (a.screen[i[train]], b.screen[j[train]]), linear, shift)
    if not np.isfinite(drift) or drift > .04:
        return dict(report, reason='unstable-alignment')
    transform = np.eye(4)
    transform[:3, :3] = linear*(b.diagonal/a.diagonal)
    transform[:3, 3] = shift*b.diagonal
    return dict(report, accepted=True, reason='review-required',
                medianErrorFraction=float(med), p90ErrorFraction=float(p90), regionDriftFraction=drift,
                scale=float(np.linalg.norm(transform[:3, 0])), movingToReference=transform.tolist())


def align(moving: bytes, reference: bytes):
    """No file writes. Bind the private result to the exact input bytes."""
    if moving == reference:
        raise ValueError('Choose two distinct proposals.')
    source, target = decode(moving), decode(reference)
    result = register(features(source), features(target))
    aligned = None
    if result['accepted']:
        aligned = source.transformed(np.array(result['movingToReference']))
    result.update(movingSHA256=hashlib.sha256(moving).hexdigest(),
                  referenceSHA256=hashlib.sha256(reference).hexdigest(),
                  alignedSHA256=hashlib.sha256(aligned).hexdigest() if aligned else None)
    return result, aligned


def run(moving: Path, reference: Path, output: Path):
    if output.exists() or output.is_symlink():
        raise ValueError('Choose an unused destination.')
    result, glb = align(read(moving), read(reference))
    with TemporaryDirectory(dir=output.parent) as work:
        folder = Path(work)
        report = folder/'alignment.json'
        report.write_text(json.dumps(result, allow_nan=False, indent=2)+'\n', encoding='utf-8')
        if glb:
            (folder/'aligned.glb').write_bytes(glb)
        output.mkdir(mode=0o700)
        try:
            if glb:
                (folder/'aligned.glb').rename(output/'aligned.glb')
            report.rename(output/'alignment.json')
        except OSError:
            (output/'aligned.glb').unlink(missing_ok=True)
            output.rmdir()
            raise
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('moving', type=Path)
    parser.add_argument('reference', type=Path)
    parser.add_argument('output', type=Path, help='New private local directory')
    args = parser.parse_args()
    if os.name == 'posix':
        os.umask(0o077)
    cv2.setNumThreads(4)
    try:
        result = run(args.moving, args.reference, args.output)
    except (ValueError, OSError, cv2.error, np.linalg.LinAlgError):
        parser.error('Choose two framed Scan video GLBs and a new private destination.')
    if not result['accepted']:
        print('No reliable alignment. Keep the visits separate. See alignment.json.')
        return 1
    print('Private alignment ready for review. Scale is relative only.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
