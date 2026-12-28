"""Offline CPU comparison on dsolve-room.mjs fixtures. No learned models or real sessions.

For each matcher, dsolve and COLMAP see exactly the same three-view observations.
Only score() sees reference depth. See docs/pipelines/dsolve-benchmark.md.
"""
import argparse
import json
from pathlib import Path
import sys

import cv2
import numpy as np
import pycolmap
import torch
from dsolve import CameraRows, dense

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
import webxr_stereo as scan

SIDES = (0, 2)
STRIDE = 4


def lk(a, b, xy):
    """Pyramidal Lucas-Kanade flow with a forward/backward check."""
    settings = dict(winSize=(15, 15), maxLevel=3, minEigThreshold=1e-4)
    uv, ok, _ = cv2.calcOpticalFlowPyrLK(a, b, xy, None, **settings)
    back, reverse, _ = cv2.calcOpticalFlowPyrLK(b, a, uv, None, **settings)
    keep = ok.ravel().astype(bool) & reverse.ravel().astype(bool)
    keep &= np.linalg.norm(back - xy, axis=1) <= .5
    return uv, keep


def ncc(a, b, xy):
    """Normalized cross correlation on horizontal epipolar lines, 9x9 patches.

    Only the parallel, equal-lens test fixture admits this row search.
    Interpolate the maximum with a parabola and reject competing distant peaks.
    """
    h, w = a.shape
    centres = xy.astype(int)
    uv = xy.copy()
    keep = np.zeros(len(xy), dtype=bool)
    for i, (x, y) in enumerate(centres):
        if min(x, y, w-1-x, h-1-y) < 4:
            continue
        start, stop = max(4, x-64), min(w-5, x+64)
        patch = a[y-4:y+5, x-4:x+5]
        line = b[y-4:y+5, start-4:stop+5]
        corr = cv2.matchTemplate(line, patch, cv2.TM_CCOEFF_NORMED)[0]
        k = int(corr.argmax())
        if k == 0 or k+1 == len(corr) or corr[k] < .8:
            continue
        if max(corr[:max(0, k-2)].max(initial=-1), corr[k+3:].max(initial=-1)) >= corr[k]-.05:
            continue
        left, peak, right = corr[k-1:k+2]
        curvature = 2*peak-left-right
        if curvature > 1e-5:
            uv[i, 0] = start+k+.5*(right-left)/curvature
            keep[i] = True
    return uv, keep


def correspondences(images, xy, matcher, shifts):
    gray = [cv2.cvtColor(image, cv2.COLOR_RGB2GRAY) for image in images]
    h, w = gray[1].shape
    keep = np.ones(len(xy), dtype=bool)
    observations, inverse = [], []
    for i, shift in zip(SIDES, shifts):
        uv, ok = matcher(gray[1], gray[i], xy)
        delta = xy - uv
        keep &= ok & (np.abs(delta[:, 1]) <= .75) & (delta[:, 0]*np.sign(shift) > 1)
        keep &= (uv[:, 0] >= 0) & (uv[:, 0] < w) & (uv[:, 1] >= 0) & (uv[:, 1] < h)
        observations.append(uv)
        inverse.append(delta[:, 0] / shift)
    # fx/Z must agree from both sides. The reference is never used for selection.
    keep &= np.abs(inverse[0]-inverse[1]) <= .05*np.minimum(*inverse)
    return keep, np.stack(observations, axis=1)[keep].astype(float)


def triangulate(frames, xy, uv):
    """COLMAP bearing-vector triangulation and fixed-camera dsolve with no depth prior."""
    k, centre, rotation = frames[1]
    fx, fy, cx, cy = k[0, 0], k[1, 1], k[0, 2], k[1, 2]
    poses = np.stack([np.r_[r.ravel(), pos] for _, pos, r in frames])
    world_to_cam = [np.column_stack((r.T, -r.T @ pos)) for _, pos, r in frames]
    pixels = np.stack((uv[:, 0], xy, uv[:, 1]), axis=1)
    bearings = np.concatenate((pixels, np.ones((*pixels.shape[:2], 1))), axis=2) @ np.linalg.inv(k).T
    bearings /= np.linalg.norm(bearings, axis=2, keepdims=True)
    colmap = np.zeros(len(xy))
    for i, rays in enumerate(bearings):
        point = pycolmap.triangulate_multi_view_point(world_to_cam, rays)
        if point is not None:
            colmap[i] = (point.reshape(3)-centre) @ rotation[:, 2]
    # OpenCV integer centers -> edge-based pixel coordinates in dsolve.
    h, w = 2*cy+1, 2*cx+1
    problem = dense.Inputs(
        world_from_cam=poses, camera_model='PINHOLE',
        cameras=CameraRows(params=np.array([[fx, fy, cx+.5, cy+.5]]), image_size=np.array([[w, h]])),
        camera_of_view=np.zeros(3, np.int64), host_of_pixel=np.ones(len(xy), np.int64),
        edges=np.array([[1, 0], [1, 2]]), pixel_xy=xy.astype(float)+.5,
        depth0=np.full(len(xy), 2.), match_uv=uv.reshape(-1, 2)+.5,
        certainty=np.ones(len(xy)*2))
    result = dense.solve(problem, dense.Options(hold_poses_and_cameras=True, depth_prior=None),
                         device='cpu', statistics=True)
    valid = result.statistics['depth']['count'].numpy().ravel() == 2
    depth = np.zeros(len(xy))
    inv = result.inverse_depth.numpy().ravel()
    np.divide(1., inv, out=depth, where=valid & (inv > 0))
    return colmap, depth, result.summary.termination


def predict(folder, degraded):
    rows, images = scan.load(folder, [0, 1, 2])
    if degraded:
        for i, factor in zip(SIDES, (.8, 1.1)):
            images[i] = cv2.convertScaleAbs(cv2.GaussianBlur(images[i], (5, 5), 1.), alpha=factor)
    frames = [scan.camera(r) for r in rows]
    k, c, rot = frames[1]
    shifts = []
    for i in SIDES:
        lens, other, basis = frames[i]
        delta = rot.T @ (other-c)
        scan.require(np.allclose(lens, k) and np.allclose(basis, rot) and np.allclose(delta[1:], 0),
                     'Expected rectified fixture geometry')
        shifts.append(delta[0])
    scan.require(shifts[0] < 0 < shifts[1], 'Expected left, center and right')
    y, x = np.mgrid[1:images[1].shape[0]:STRIDE, 1:images[1].shape[1]:STRIDE].reshape(2, -1)
    xy = np.column_stack((x, y)).astype(np.float32)
    predictions, status = {}, {}
    for name, precision in [('scan', False), ('precision', True)]:
        try:
            predictions[name] = scan.fuse(rows, images, precision=precision)[2][y, x]
            status[name] = 'ok'
        except scan.NoSupport as error:
            predictions[name] = np.zeros(len(x))
            status[name] = str(error)
    for name, matcher in [('lk', lk), ('ncc', ncc)]:
        mask, uv = correspondences(images, xy, matcher, shifts)
        a, b = np.zeros(len(x)), np.zeros(len(x))
        if mask.any():
            a[mask], b[mask], status[name] = triangulate(frames, xy[mask], uv)
        else:
            status[name] = 'no matches'
        predictions[name+'_colmap'] = a
        predictions[name+'_dsolve'] = b
    return predictions, status, (y, x)


def score(predictions, truth):
    """Separate supported-ray error from recovery on the entire sampled grid."""
    scan.require(np.all(np.isfinite(truth) & (truth > 0)), 'Bad reference')
    masks = {name: np.isfinite(z) & (z > 0) for name, z in predictions.items()}

    def measures(z, mask):
        errors = 1000*np.abs(z[mask] - truth[mask])
        return dict(rays=len(errors), mae_mm=round(float(errors.mean()), 4) if errors.size else None,
                    within_25mm=int((errors <= 25).sum()), over_100mm=int((errors > 100).sum()))

    shared = np.logical_and.reduce(list(masks.values()))
    return dict(sampled=len(truth), supported={k: measures(z, masks[k]) for k, z in predictions.items()},
                shared={k: measures(z, shared) for k, z in predictions.items()})


def cross_baseline(predictions, references):
    """Offline hole filling only. Retain measured support and the scan-level refusal."""
    base, candidate = predictions['scan'], predictions['ncc_dsolve']
    # The same center image is rendered at both baselines, separately for each quality level.
    outputs = {key: [] for key in ['scan_either', 'with_agreement', 'added_only']}
    truth = []
    for start in range(0, len(base), 4):
        for i in [start, start+1]:
            j = i+2
            scan.require(np.array_equal(references[i], references[j]), 'Different center views')
            truth.append(references[i])
            existing = np.where(base[i] > 0, base[i], base[j])
            near, far = candidate[i], candidate[j]
            # Require a confirmed non-planar sweep and agreement to one centimetre.
            agreed = (existing == 0) & (near > 0) & (far > 0) & (np.abs(near-far) <= .01)
            added = np.where(agreed & (existing > 0).any(), far, 0.)
            outputs['scan_either'].append(existing)
            outputs['added_only'].append(added)
            outputs['with_agreement'].append(existing + added)
    result = score({k: np.concatenate(z) for k, z in outputs.items()}, np.concatenate(truth))
    return dict(sampled=result['sampled'], **result['supported'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fixtures', type=Path)
    args = parser.parse_args()
    cv2.setNumThreads(1)
    torch.set_num_threads(1)
    cases, all_predictions, references = [], {}, []
    for view in range(8):
        for cm in (8, 16):
            for degraded in (False, True):
                folder = args.fixtures / f'view-{view}-cm-{cm}'
                predictions, status, grid = predict(folder, degraded)
                truth = np.fromfile(args.fixtures / f'reference-{view}.f32', dtype='<f4').reshape(240, 320)[grid]
                cases.append(dict(heading=view, cm=cm, degraded=degraded, status=status, **score(predictions, truth)))
                references.append(truth)
                for key, z in predictions.items():
                    all_predictions.setdefault(key, []).append(z)
    pooled = score({k: np.concatenate(z) for k, z in all_predictions.items()}, np.concatenate(references))
    recovery = cross_baseline(all_predictions, references)
    print(json.dumps(dict(pooled=pooled, recovery=recovery, cases=cases), indent=2, allow_nan=False))


if __name__ == '__main__':
    main()
