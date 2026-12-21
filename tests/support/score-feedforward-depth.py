"""Compare raw, stereo-scaled and two-neighbor-checked indoor feed-forward geometry on WebXR fixtures."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import sys

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'scripts'))
from feedforward_depth import MODEL, REVISION
import webxr_stereo as stereo

spec = importlib.util.spec_from_file_location('sweeps', Path(__file__).with_name('score-webxr-sweeps.py'))
sweeps = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sweeps)


def agrees(xyz, row, depth, tolerance=.025):
    k, pos, rotation = stereo.camera(row)
    p = (xyz - pos) @ rotation
    z = p[:, 2]
    front = z > 0
    uv = (p @ k.T)[:, :2] / np.where(front, z, 1)[:, None]
    x, y = np.rint(uv).T.astype(np.int64)
    valid = front & (x >= 0) & (y >= 0) & (x < depth.shape[1]) & (y < depth.shape[0])
    idx = np.flatnonzero(valid)
    other = depth[y[idx], x[idx]]
    valid[idx] = (other > 0) & (np.abs(other-z[idx]) < tolerance)
    return valid


def scale_from_stereo(predicted, measured):
    """Use only odd sensor rows. The 4-pixel evaluation lattice never enters the fit."""
    pred = predicted[1::2]
    ref = measured[1::2]
    ok = (pred > 0) & (ref > 0) & np.isfinite(pred) & np.isfinite(ref)
    if int(ok.sum()) < 128:
        return None
    return float(np.median(ref[ok] / pred[ok]))


def reconstruct(session, predictions):
    rows = stereo.records(session)
    info = json.loads(stereo.read(predictions/'predictions.json'))
    stereo.require(info['model'] == MODEL and info['revision'] == REVISION, 'Unexpected predictor')
    files = {f['file']: f for f in info['frames']}
    stereo.require(len(files) == len(info['frames']) == 12, 'Expected twelve predictions')
    results = []
    origin = (rows[72]['arRunId'], rows[72]['epoch'])
    centers = (72, 216, 360, 504)
    groups = [[c-12, c, c+12] for c in centers]
    supported, _ = stereo.solve_sweeps(session, groups, precision=True)
    anchors = {s.rows[1]['index']: s.depth for s in supported}
    for center in centers:
        indices = [center-12, center, center+12]
        triplet, _ = stereo.load(session, indices, rows)
        depths = []
        for i, row in zip(indices, triplet):
            name = f'kf-{i:05d}.jpg'
            stereo.require((row['arRunId'], row['epoch']) == origin and row['file'] == name, 'Mixed capture')
            lens = row['intrinsics']
            raw = stereo.read(predictions/(Path(name).stem+'.f32'), limit=32 << 20)
            stereo.require(hashlib.sha256(raw).hexdigest() == files[name]['depthSha256'] and
                           hashlib.sha256(stereo.read(session/name)).hexdigest() == files[name]['imageSha256'],
                           'Stale prediction or source')
            depth = np.frombuffer(raw, '<f4').reshape(lens['height'], lens['width'])
            stereo.require(np.isfinite(depth).all() and (depth >= 0).all() and (depth <= 20).all(), 'Invalid depth')
            depths.append(depth)
        # Freeze geometry and colors before any scoring reference is opened.
        k, pos, rotation = stereo.camera(triplet[1])
        y, x = np.nonzero(depths[1][::4, ::4] > 0)
        y, x = 4*y, 4*x
        rays = np.column_stack([x, y, np.ones_like(x)]) @ np.linalg.inv(k).T
        xyz = (rays * depths[1][y, x, None]) @ rotation.T + pos
        retain = agrees(xyz, triplet[0], depths[0]) & agrees(xyz, triplet[2], depths[2])
        with Image.open(session/rows[center]['file']) as image:
            rgb = np.asarray(image.convert('RGB'))[y, x]
        factor = scale_from_stereo(depths[1], anchors[center]) if center in anchors else None
        results.append((center, xyz, rgb, retain, factor, pos))
    return rows, results


def evaluate(fixture, predictions, out):
    rows, results = reconstruct(fixture/'session', predictions)
    refs = {i: sweeps.read_reference(fixture, rows[i], i == 72) for i, *_ in results}
    total = len(np.unique(np.concatenate([sweeps.cells(p[np.isfinite(p[..., 0])]) for p in refs.values()])))
    out.mkdir()
    report = {}
    for mode in ('raw', 'twoNeighbors', 'stereoScaled'):
        xyz, rgb, slices, n = [], [], [], 0
        for i, points, colors, agree, factor, pos in results:
            if mode == 'stereoScaled':
                if factor is None:
                    points, colors = points[:0], colors[:0]
                else:
                    points = pos + (points - pos) * factor
            if mode == 'twoNeighbors':
                points, colors = points[agree], colors[agree]
            xyz.append(points)
            rgb.append(colors)
            slices.append(dict(indices=[i-12, i, i+12], offset=n, count=len(points)))
            if mode == 'stereoScaled':
                slices[-1]['stereoScale'] = factor
            n += len(points)
        meta = dict(method=MODEL, experimental=True, measured=False, revision=REVISION, filter=mode, scale='predicted', sweeps=slices)
        points = np.concatenate(xyz)
        if not len(points):
            report[mode] = dict(points=0, scored=0, covered=0, coverage=0, over10cm=0, total=total)
            continue
        (out/(mode+'.glb')).write_bytes(stereo.glb(points, np.concatenate(rgb), meta,
                                                      name='Experimental feed-forward depth / '+mode))
        report[mode] = dict(sweeps.score(points, meta, refs, rows, total), total=total)
        report[mode]['sweeps'] = slices
    (out/'score.json').write_text(json.dumps(report, indent=2, allow_nan=False))
    return report


if __name__ == '__main__':
    cv2.setNumThreads(1)
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('fixture', 'predictions', 'output'):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    print(json.dumps(evaluate(args.fixture, args.predictions, args.output)))
