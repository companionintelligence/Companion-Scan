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


def quadrant_count(common, n, minimum):
    """How many n by n quadrants have enough support, excluding both centre axes?"""
    padded = np.pad(common.astype('float32'), 1)
    height, width = common.shape
    quadrants = np.zeros_like(common, dtype='uint8')
    # Take a box starting one pixel beyond both centre axes. A sample
    # on the centre column cannot establish support on the right or left.
    for ox, oy in ((0, 0), (0, n-1), (n-1, 0), (n-1, n-1)):
        area = cv2.boxFilter(padded, -1, (n, n), anchor=(ox, oy),
                             normalize=False, borderType=cv2.BORDER_CONSTANT)
        x, y = (0 if ox else 2), (0 if oy else 2)
        quadrants += area[y:y+height, x:x+width] >= minimum
    return quadrants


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
        quadrants = quadrant_count(common, w // 2, 5 if fill else 3)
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


def voxel_keys(xyz):
    voxels = np.floor(xyz.astype('<f4').astype(float)/.01).astype('int32')
    return np.ascontiguousarray(voxels).view('V12').ravel()


def append_unique(base, additions):
    """Keep all existing stereo samples, then one new point per unoccupied centimetre cell."""
    points, rgb, meta = base
    xyz = np.concatenate([points] + [part[0] for part in additions])
    colors = np.concatenate([rgb] + [part[1] for part in additions])
    keys = voxel_keys(xyz)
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


def narrow_correction(rows, images, depth, prediction):
    """Fit thin or edge-adjacent patches only when both side photos agree.

    Scale comes from nearby odd-row anchors. A wider 13 px neighbourhood
    must independently support an inverse-depth plane. A valid model
    prediction is necessary but never enough on its own.
    """
    anchors = np.zeros_like(depth)
    anchors[1::2] = depth[1::2]
    ratio = np.divide(anchors, prediction, out=np.zeros_like(anchors, dtype=float),
                      where=(prediction > 0) & (anchors > 0))

    def total(values):
        return cv2.boxFilter(values, -1, (5, 5), normalize=False, borderType=cv2.BORDER_CONSTANT)

    count = total((ratio > 0).astype('float32'))
    scale = total(ratio) / np.maximum(count, 1)
    proposal = prediction*scale
    plane = st.local_consensus(anchors, proposal, window=13)
    keep = (count >= 3) & (scale > .33) & (scale < 3) & (np.abs(plane-proposal) < .02)
    candidate = np.where(keep, plane, 0.)
    return np.where(st.reprojection_support(rows, images, candidate), candidate, 0.)


def _recover(clouds, session, predicted, stride, accepted, rejected, revised, supported=None):
    """Append independently certified views. Existing stereo points always win a voxel."""
    before = clouds['stereo']['after']
    checked = before
    refusals = []
    dense = clouds.get('dense', {}).get('after')
    if dense:
        sections = list(dense[2]['sweeps'])
        offset = len(dense[0])
        colors = [dense[1]]
        skipped = [r for r in dense[2]['rejected'] if r not in rejected]
    for failure in rejected:
        group = failure['indices']
        rows, images = st.load(session, group)
        try:
            sweep, proof = st.recover_sweep(rows, images, accepted, keep_candidates=supported is not None)
        except st.NoSupport as error:
            refusals.append(dict(indices=group, reason=str(error)))
            continue

        def consistent(xyz, rgb):
            for other in accepted:
                if len(xyz):
                    keep = ~st.in_free_space(xyz, other.rows[1], other.depth)
                    xyz, rgb = xyz[keep], rgb[keep]
            return xyz, rgb

        pts, rgb = consistent(sweep.points, sweep.rgb)
        if len(pts) < max(256, .005*sweep.depth.size):
            refusals.append(dict(indices=group, reason='Insufficient conflict-free stereo support'))
            continue
        updated = append_unique(checked, [(pts, rgb, group)])
        section = updated[2]['sweeps'][-1]
        if not section['count']:
            refusals.append(dict(indices=group, reason='No unoccupied stereo cells'))
            continue
        del section['estimatedFill']
        section['recovery'] = proof
        checked = updated
        if supported is not None:
            supported.append(sweep)
        if dense:
            # Never fall back to global scaling on a recovered view.
            # Require a supported local plane and a photometric check.
            anchors = np.zeros_like(sweep.depth)
            anchors[1::2] = sweep.depth[1::2]
            local = supported_planes(anchors, predicted[group[1]], fill=False)
            keep = st.reprojection_support(rows, images, local)
            pts, rgb = consistent(*lift(rows[1], np.where(keep, local, 0.), images[1], stride))
            if len(pts) < 128:
                skipped.append(dict(indices=group, reason='Insufficient verified local model support'))
                continue
            revised.append(pts)
            colors.append(rgb)
            sections.append(dict(indices=group, offset=offset, count=len(pts), recovery=proof))
            offset += len(pts)
    xyz, rgb, meta = checked
    info = dict(meta, originalPoints=len(before[0]), method='mapanything-recovered-stereo', rejected=refusals)
    result = dict(stereo=dict(before=before, after=(xyz, rgb, info)))
    if dense:
        info = dict(dense[2], method='mapanything-recovered-local', sweeps=sections,
                    rejected=skipped+refusals)
        result['dense'] = dict(before=dense, after=(np.concatenate(revised), np.concatenate(colors), info))
    return result


def bridge_depth(sweep, images):
    """Certify holes on a surface without propagating repairs into new seeds.

    Both signed baselines must have a direct reciprocal match at the hole.
    The independent fit may only use the original, fully verified neighbours.
    Bound the correction by the stereo voxel size, check both hypotheses in
    the side images and require support on all sides of the target pixel.
    """
    depth, raw = sweep.depth, sweep.reciprocal
    require(raw is not None and raw.shape == depth.shape, 'Need reciprocal stereo candidates')
    fit = st.local_consensus(depth, raw, window=25)
    holes = (depth == 0) & (fit > 0) & (np.abs(fit - raw) < .01) & st.supported_patch(raw)
    holes &= quadrant_count(depth > 0, 12, 5) == 4
    if not holes.any():
        return np.zeros_like(depth)
    checked = holes & st.reprojection_support(sweep.rows, images, raw)
    fitted = np.where(checked, fit, raw)
    checked &= st.reprojection_support(sweep.rows, images, fitted)
    return np.where(checked, fit, 0.)


def pixel_ids(points, row):
    """Project samples onto their original centre camera, in native pixel order."""
    k, pos, basis = st.camera(row)
    camera = (points - pos) @ basis
    require(np.isfinite(camera).all() and (camera[:, 2] > 0).all(), 'Invalid camera points')
    uv = (camera @ k.T)[:, :2] / camera[:, 2, None]
    x, y = np.rint(uv).astype(int).T
    width, height = (row['intrinsics'][key] for key in ('width', 'height'))
    require((np.abs(uv - np.rint(uv)) < .01).all() and
            ((x >= 0) & (x < width) & (y >= 0) & (y < height)).all(), 'Invalid camera rays')
    return width*y + x


def hybrid_dense(dense, stereo, sweeps, depths):
    """Correct model rays in place and append only explicitly identified stereo samples."""
    points, colors, meta = dense
    xyz = points.copy()
    original = {s['indices'][1]: s for s in meta['sweeps']}
    hits, changed = {}, 0
    for i, part in original.items():
        row = sweeps[i].rows[1]
        start = part['offset']
        sample = xyz[start:start+part['count']]
        ids = pixel_ids(sample, row)
        hits[i] = ids
        # Work on the native camera grid, before the stereo voxel filter
        # trades a verified point for its neighbour in the same cell.
        k, pos, basis = st.camera(row)
        z = depths[i].ravel()[ids]
        keep = (z > 0) & (np.abs(z - (sample-pos) @ basis[:, 2]) >= .01)
        y, x = np.divmod(ids[keep], row['intrinsics']['width'])
        ray = np.column_stack([x, y, np.ones_like(x)]) @ np.linalg.inv(k).T
        sample[keep] = (ray * z[keep, None]) @ basis.T + pos
        changed += int(keep.sum())

    sections = list(meta['sweeps'])
    offset = len(points)
    pts, rgb = [xyz], [colors]
    stereo_xyz, stereo_rgb, evidence = stereo
    unused = ~np.isin(voxel_keys(stereo_xyz), voxel_keys(xyz))
    for section in evidence['sweeps']:
        i = section['indices'][1]
        # Do not turn a refused dense heading into an accepted model view.
        # A prior model-guided fill is not independent stereo evidence.
        if i not in hits or section.get('estimatedFill') or not section['count']:
            continue
        start = section['offset']
        sl = slice(start, start + section['count'])
        ids = pixel_ids(stereo_xyz[sl], sweeps[i].rows[1])
        include = unused[sl] & ~np.isin(ids, hits[i])
        count = int(include.sum())
        if count:
            pts.append(stereo_xyz[sl][include])
            rgb.append(stereo_rgb[sl][include])
            sections.append(dict(indices=section['indices'], offset=offset, count=count, stereoOnly=True))
            offset += count
    return (np.concatenate(pts), np.concatenate(rgb),
            dict(meta, method='mapanything-hybrid', sweeps=sections, stereoCorrections=changed,
                 stereoOnlyPoints=offset-len(points)))


def _hybrid(clouds, session, verified):
    """Preserve both prior estimates. Never use an added point as independent support."""
    before = clouds['stereo']['after']
    additions, depths = [], {}
    sweeps = {s.rows[1]['index']: s for s in verified}
    for i, sweep in sweeps.items():
        ids = [r['index'] for r in sweep.rows]
        rows, images = st.load(session, ids)
        extra = bridge_depth(sweep, images)
        # Previously filled model-guided stereo pixels remain untouched.
        for section in before[2]['sweeps']:
            if section.get('estimatedFill') and section['indices'][1] == i:
                start = section['offset']
                pixels = pixel_ids(before[0][start:start+section['count']], rows[1])
                extra.flat[pixels] = 0
        supported = sweep.depth + extra
        pts, _ = lift(rows[1], supported, images[1], 1)
        bad = np.zeros(len(pts), dtype=bool)
        for j, other in sweeps.items():
            if i != j:
                bad |= st.in_free_space(pts, other.rows[1], other.depth)
        supported[supported > 0] *= ~bad
        depths[i] = supported
        append = np.where(sweep.depth == 0, supported, 0.)
        additions.append((*lift(rows[1], append, images[1], 1), ids))
    xyz, colors, meta = append_unique(before, additions)
    for section in meta['sweeps'][len(before[2]['sweeps']):]:
        del section['estimatedFill']
        section['reciprocalFill'] = True
    after = xyz, colors, dict(meta, method='webxr-stereo-bridge')
    result = dict(stereo=dict(before=before, after=after))
    if 'dense' in clouds:
        dense = clouds['dense']['after']
        result['dense'] = dict(before=dense, after=hybrid_dense(dense, after, sweeps, depths))
    return result


def reconstruct(session, predictions, *, stride=4, recover=False, hybrid=False):
    recover = recover or hybrid
    require(type(stride) is int and 1 <= stride <= 16, 'Invalid sampling stride')
    groups, predicted, verified, digest = load_inputs(session, predictions)
    sweeps, rejected = st.solve_sweeps(session, groups, precision=True, keep_candidates=hybrid)
    xyz, colors, meta = st.combine(sweeps, rejected)
    provenance = dict(measured=False, experimental=True, arRunId=meta['arRunId'], epoch=meta['epoch'],
                      scaleMode=meta['scaleMode'], model=model.MODEL, revision=model.REVISION,
                      predictionsSha256=digest)
    base = xyz, colors, dict(meta, **provenance)
    additions, dense, slices, revised = [], [], [], []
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
            if recover:
                local = narrow_correction(rows, images, sweep.depth, prediction)
                z = np.where((after == before) & (local > 0), local, after)
                revised.append(lift(row, z, images[1], stride)[0])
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
    if recover:
        supported = list(sweeps) if hybrid else None
        clouds = _recover(clouds, session, predicted, stride, sweeps, rejected, revised, supported)
        if hybrid:
            clouds = _hybrid(clouds, session, supported)
    model.confirm_source(session, verified)
    return clouds


def export(session, predictions, output, *, stride=4, recover=False, hybrid=False):
    require(not output.exists() and not output.is_symlink(), 'Output already exists')
    clouds = reconstruct(session, predictions, stride=stride, recover=recover, hybrid=hybrid)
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
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--recover', action='store_true', help='Compare the existing local fits with verified recovery')
    modes.add_argument('--hybrid', action='store_true', help='Compare verified recovery with stereo-guided model repair')
    args = parser.parse_args()
    result = export(args.session, args.predictions, args.output, stride=args.stride, recover=args.recover, hybrid=args.hybrid)
    print(json.dumps({key: {k: len(v[0]) for k, v in pair.items()} for key, pair in result.items()}))
