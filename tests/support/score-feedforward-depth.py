"""Compare raw, stereo-scaled and two-neighbor-checked indoor feed-forward geometry on WebXR fixtures."""
import argparse
from copy import deepcopy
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


def predictor(info):
    import mapanything_worker as joint
    import rescan_depth
    model, revision = info.get('model'), info.get('revision')
    if model in rescan_depth.CHECKPOINTS:
        pin = rescan_depth.model_identity(model)
        stereo.require(all(info.get(k) == v and type(info[k]) is type(v) for k, v in pin.items())
                       and all('inputDepthSha256' not in frame for frame in info['frames']),
                       'Unexpected MoGe predictor')
        return dict(model=model, revision=revision, mode=info['mode'],
                    groupSize=1, checkpoint=pin['checkpointSha256'])
    if (model, revision) == (MODEL, REVISION):
        return dict(model=model, revision=revision)
    stereo.require((model, revision) == (joint.MODEL, joint.REVISION)
                   and info.get('sourceRevision') == joint.SOURCE
                   and info.get('checkpointSha256') == joint.WEIGHTS_SHA
                   and info.get('measured') is False and info.get('experimental') is True
                   and info.get('method') == 'mapanything-apache'
                   and info.get('mode') in ('posed', 'calibrated', 'rgb'),
                   'Unexpected predictor')
    # RGB-D hints from these very fixtures could disclose scoring depths.
    return dict(model=model, revision=revision, mode=info['mode'],
                groupSize=info.get('groupSize'), checkpoint=joint.WEIGHTS_SHA)


def reconstruct(session, predictions, *, manifest=None):
    rows = stereo.records(session)
    info = manifest if manifest is not None else json.loads(stereo.read(predictions/'predictions.json'))
    identity = predictor(info)
    files = {f['file']: f for f in info['frames']}
    stereo.require(len(files) == len(info['frames']) == 12, 'Expected twelve predictions')
    centers = (72, 216, 360, 504)
    expected = {f'kf-{c+d:05d}.jpg' for c in centers for d in (-12, 0, 12)}
    stereo.require(files.keys() == expected, 'Wrong prediction indices')
    results = []
    origin = (rows[72]['arRunId'], rows[72]['epoch'])
    groups = [[c-12, c, c+12] for c in centers]
    # Absence of stereo support is expected in a depth comparison.
    # Invalid records and broken tracking contracts must still fail.
    try:
        supported, _ = stereo.solve_sweeps(session, groups, precision=True)
    except stereo.NoSupport:
        supported = []
    anchors = {s.rows[1]['index']: s.depth for s in supported}
    for center in centers:
        indices = [center-12, center, center+12]
        # load validates the photos but may downsample its working lenses.
        # Predictions, references and RGB all stay in original pixels.
        stereo.load(session, indices, {i: deepcopy(rows[i]) for i in indices})
        triplet = [rows[i] for i in indices]
        depths = []
        for i, row in zip(indices, triplet):
            name = f'kf-{i:05d}.jpg'
            stereo.require((row['arRunId'], row['epoch']) == origin and row['file'] == name, 'Mixed capture')
            if 'mode' in identity:
                calibration = hashlib.sha256(json.dumps(row, sort_keys=True, allow_nan=False).encode()).hexdigest()
                stereo.require(files[name].get('captureSha256') == calibration, 'Stale capture calibration')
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
        # A scale fit needs corresponding rays and a disjoint pixel lattice.
        # Never resize predictions into an unverified reference grid.
        anchor = anchors.get(center)
        factor = scale_from_stereo(depths[1], anchor) if (
            anchor is not None and anchor.shape == depths[1].shape) else None
        results.append((center, xyz, rgb, retain, factor, pos))
    return rows, results


def evaluate(fixture, predictions, out):
    manifest = json.loads(stereo.read(predictions/'predictions.json'))
    identity = predictor(manifest)
    rows, results = reconstruct(fixture/'session', predictions, manifest=manifest)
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
        meta = dict(method=identity['model'], experimental=True, measured=False, **identity, filter=mode, scale='predicted', sweeps=slices)
        points = np.concatenate(xyz)
        if not len(points):
            report[mode] = dict(**identity, measured=False, status='skipped', supportedSweeps=0, points=0, scored=0, covered=0, coverage=None,
                                over10cm=None, total=total, sweeps=slices,
                                reason=('No supported same-grid stereo scale' if mode == 'stereoScaled'
                                        else 'No supported camera rays'))
            continue
        (out/(mode+'.glb')).write_bytes(stereo.glb(points, np.concatenate(rgb), meta,
                                                      name='Experimental feed-forward depth / '+mode))
        report[mode] = dict(sweeps.score(points, meta, refs, rows, total), **identity, measured=False,
                            status='scored', supportedSweeps=sum(s['count'] > 0 for s in slices), total=total)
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
