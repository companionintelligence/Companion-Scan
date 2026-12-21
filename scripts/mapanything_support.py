"""Offline comparison of posed depth and precision stereo on translated WebXR triplets.

All four point clouds are estimates. Nothing is attached as measured depth.
The only inputs are the calibrated session and pinned worker output.
"""
import argparse
import json
from pathlib import Path
import tempfile

import cv2
import numpy as np

import mapanything_worker as model
import webxr_stereo as st
from webxr_stereo import require


def load_inputs(session, predictions):
    raw = st.read(predictions / 'predictions.json', limit=1 << 20)
    manifest = json.loads(raw)
    require(manifest.get('schemaVersion') == 1 and manifest.get('model') == model.MODEL
            and manifest.get('method') == 'mapanything-apache' and manifest.get('mode') == 'posed'
            and manifest.get('revision') == model.REVISION and manifest.get('sourceRevision') == model.SOURCE
            and manifest.get('checkpointSha256') == model.WEIGHTS_SHA
            and manifest.get('measured') is False and manifest.get('experimental') is True
            and manifest.get('groupSize') == 3, 'Expected pinned posed MapAnything triplets')
    frames = manifest['frames']
    require(len(frames) in (6, 9, 12), 'Choose two to four independent triplets')
    indices = [frame['index'] for frame in frames]
    _, verified, tracking = model.read_views(session, indices, 'posed')
    require(tracking['scaleMode'] == 'webxr-metric'
            and all(tracking[k] == manifest[k] for k in ('scaleMode', 'arRunId', 'epoch')),
            'Expected one metric WebXR run and epoch')
    centers = {}
    for j, (frame, source) in enumerate(zip(frames, verified)):
        require(frame['file'] == source['file'] and frame['imageSha256'] == source['imageSha256']
                and frame['captureSha256'] == source['captureSha256'] and 'inputDepthSha256' not in frame,
                'Stale source or invalid conditioning')
        h, w = source['height'], source['width']
        require(max(h, w) <= 960, 'Need identical stereo and source pixel grids at most 960 px across')
        if j % 3 == 1:
            data = st.read(predictions / (Path(source['file']).stem + '.f32'))
            require(model.sha(data) == frame['depthSha256'], 'Stale predicted depth')
            depth = np.frombuffer(data, '<f4').reshape(h, w)
            require(np.isfinite(depth).all() and depth.min() >= 0 and depth.max() <= 20, 'Invalid camera depth')
            centers[frame['index']] = depth
    groups = [indices[i:i+3] for i in range(0, len(indices), 3)]
    return groups, centers, verified, model.sha(raw)


def supported_planes(anchors, prediction, *, fill):
    """Estimate one local inverse-depth plane, never seeding a second fit with its output.

    The learned estimate suggests a shape. A small patch of stereo matches
    estimates its local scale. Accept only when its proposed centre agrees
    with a 2-D plane fitted independently to the stereo matches. Try wider
    windows only for rays without a supported fit in a smaller window.
    """
    require(anchors.shape == prediction.shape and anchors.ndim == 2, 'Mismatched depth grids')
    common = (anchors > 0) & (prediction > 0)
    ratio = np.divide(anchors, prediction, out=np.zeros_like(anchors, dtype=float), where=common)
    padded = np.pad(common.astype('float32'), 1)
    height, width = common.shape
    fitted = np.zeros_like(ratio)
    # Extending the precision cloud requires surrounding support. A dense
    # correction can tolerate one unavailable quadrant on an existing ray.
    windows = (21, 41, 81) if fill else (13, 25, 49, 97)
    tolerance = .02 if fill else .04
    for w in windows:
        def total(v):
            return cv2.boxFilter(v, cv2.CV_64F, (w, w), normalize=False, borderType=cv2.BORDER_CONSTANT)

        count = total(common.astype('float32'))
        denom = np.maximum(count, 1)
        scale = total(ratio) / denom
        deviation = np.sqrt(np.maximum(0., total(ratio*ratio) / denom - scale*scale))
        proposal = scale * prediction
        plane = st.local_consensus(anchors, proposal, window=w)
        if fill:
            valid = (anchors == 0) & (count >= max(36, w*w*.08)) & (scale > .5) & (scale < 2)
        else:
            valid = (count >= max(20, w*w*.02)) & (scale > .35) & (scale < 3)
        valid &= (plane > 0) & (deviation*prediction <= tolerance) & (np.abs(proposal-plane) < tolerance)
        n = w // 2
        quadrants = np.zeros_like(common, dtype='uint8')
        # Take a box starting one pixel beyond both centre axes. A sample
        # on the centre column cannot establish support on the right or left.
        for ox, oy in ((0, 0), (0, n-1), (n-1, 0), (n-1, n-1)):
            area = cv2.boxFilter(padded, -1, (n, n), anchor=(ox, oy),
                                 normalize=False, borderType=cv2.BORDER_CONSTANT)
            x, y = (0 if ox else 2), (0 if oy else 2)
            quadrants += area[y:y+height, x:x+width] >= (5 if fill else 3)
        keep = valid & (quadrants >= (4 if fill else 3)) & (fitted == 0)
        fitted[keep] = plane[keep]
    return fitted


def dense_pair(depth, prediction):
    """Use odd stereo rows for both the global and local fits, keeping the same prediction mask."""
    require(depth.shape == prediction.shape, 'Mismatched depth grids')
    anchors = np.zeros_like(depth)
    anchors[1::2] = depth[1::2]
    ok = (anchors > 0) & (prediction > 0)
    if ok.sum() < 128:
        return None
    factor = float(np.median(anchors[ok] / prediction[ok]))
    baseline = prediction.astype(float) * factor
    local = supported_planes(anchors, prediction, fill=False)
    return baseline, np.where(local > 0, local, baseline), factor


def repair(rows, images, depth, prediction):
    """Additional rays must beat two alternate depths in both side images."""
    candidate = supported_planes(depth, prediction, fill=True)
    valid = st.reprojection_support(rows, images, depth + candidate)
    return np.where(valid, candidate, 0.)


def lift(row, z, image, stride):
    k, pos, rot = st.camera(row)
    y, x = np.nonzero(z[::stride, ::stride] > 0)
    y, x = stride*y, stride*x
    rays = np.column_stack((x, y, np.ones_like(x))) @ np.linalg.inv(k).T
    return (rays * z[y, x, None]) @ rot.T + pos, image[y, x]


def append_unique(base, additions):
    """Keep all existing stereo samples, then one new point per unoccupied centimetre cell."""
    points, rgb, meta = base
    xyz = np.concatenate([points] + [part[0] for part in additions])
    colors = np.concatenate([rgb] + [part[1] for part in additions])
    voxels = np.floor(xyz.astype('<f4').astype(float)/.01).astype('int32')
    keys = np.ascontiguousarray(voxels).view('V12').ravel()
    keep = np.sort(np.unique(keys, return_index=True)[1])
    require(np.array_equal(keep[:len(points)], np.arange(len(points))), 'Stereo cloud lost samples')
    slices = list(meta['sweeps'])
    end = offset = len(points)
    for extra, _, indices in additions:
        end += len(extra)
        stop = int(np.searchsorted(keep, end))
        slices.append(dict(indices=indices, offset=offset, count=stop-offset, estimatedFill=True))
        offset = stop
    return xyz[keep], colors[keep], dict(meta, method='mapanything-stereo-repair', sweeps=slices,
                                          originalPoints=len(points))


def reconstruct(session, predictions, *, stride=4):
    require(type(stride) is int and 1 <= stride <= 16, 'Invalid sampling stride')
    groups, predicted, verified, digest = load_inputs(session, predictions)
    sweeps, rejected = st.solve_sweeps(session, groups, precision=True)
    xyz, colors, meta = st.combine(sweeps, rejected)
    provenance = dict(measured=False, experimental=True, arRunId=meta['arRunId'], epoch=meta['epoch'],
                      scaleMode=meta['scaleMode'], model=model.MODEL, revision=model.REVISION,
                      predictionsSha256=digest)
    base = xyz, colors, dict(meta, **provenance)
    additions, dense, slices = [], [], []
    skipped = list(rejected)
    offset = 0
    for sweep in sweeps:
        row = sweep.rows[1]
        indices = [r['index'] for r in sweep.rows]
        rows, images = st.load(session, indices)
        prediction = predicted[row['index']]
        pair = dense_pair(sweep.depth, prediction)
        if pair is None or not prediction[::stride, ::stride].any():
            skipped.append(dict(indices=indices, reason='Insufficient scale anchors or sampled predictions'))
        else:
            before, after, factor = pair
            initial, rgb = lift(row, before, images[1], stride)
            refined, _ = lift(row, after, images[1], stride)
            require(len(initial) == len(refined), 'Changed prediction mask')
            dense.append((initial, refined, rgb))
            corrected = int((before[::stride, ::stride] != after[::stride, ::stride]).sum())
            slices.append(dict(indices=indices, offset=offset, count=len(rgb), stereoScale=factor, corrected=corrected))
            offset += len(rgb)
        fill = repair(rows, images, sweep.depth, prediction)
        extra, rgb = lift(row, fill, images[1], 1)
        for other in sweeps:
            if other is not sweep and len(extra):
                keep = ~st.in_free_space(extra, other.rows[1], other.depth)
                extra, rgb = extra[keep], rgb[keep]
        additions.append((extra, rgb, indices))
    clouds = {'stereo': {'before': base, 'after': append_unique(base, additions)}}
    if dense:
        original, refined, rgb = (np.concatenate(parts) for parts in zip(*dense))
        info = dict(provenance, sweeps=slices, rejected=skipped, stride=stride)
        clouds['dense'] = dict(before=(original, rgb, dict(info, method='mapanything-stereo-scaled')),
                               after=(refined, rgb, dict(info, method='mapanything-stereo-local')))
    model.confirm_source(session, verified)
    return clouds


def export(session, predictions, output, *, stride=4):
    require(not output.exists() and not output.is_symlink(), 'Output already exists')
    clouds = reconstruct(session, predictions, stride=stride)
    with tempfile.TemporaryDirectory(prefix='.support-', dir=output.parent) as temp:
        root = Path(temp)
        for kind, pair in clouds.items():
            for stage, (xyz, rgb, info) in pair.items():
                glb = st.glb(xyz, rgb, info, name='Experimental estimate / ' + info['method'])
                (root / f'{kind}-{stage}.glb').write_bytes(glb)
        require(not output.exists() and not output.is_symlink(), 'Output already exists')
        root.rename(output)
    return clouds


if __name__ == '__main__':
    cv2.setNumThreads(1)
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('session', 'predictions', 'output'):
        parser.add_argument(name, type=Path)
    parser.add_argument('--stride', default=4, type=int, help='Dense cloud sampling interval in source pixels')
    args = parser.parse_args()
    result = export(args.session, args.predictions, args.output, stride=args.stride)
    print(json.dumps({key: {k: len(v[0]) for k, v in pair.items()} for key, pair in result.items()}))
