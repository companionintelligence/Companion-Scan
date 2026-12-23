"""Compare four previously frozen GLB estimates against independent simulator references."""
import argparse
import importlib.util
import json
from pathlib import Path
import struct
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
import mapanything_support as support
from webxr_stereo import require

spec = importlib.util.spec_from_file_location('sweeps', Path(__file__).with_name('score-webxr-sweeps.py'))
sweeps = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sweeps)

ARMS = {
    'dense': {'before': 'mapanything-stereo-scaled', 'after': 'mapanything-stereo-local'},
    'stereo': {'before': 'webxr-stereo-estimate', 'after': 'mapanything-stereo-repair'},
}


def read_cloud(path, method, digest):
    data = support.st.read(path, 64 << 20)
    magic, version, size, length, chunk = struct.unpack_from('<4sIII4s', data)
    require(magic == b'glTF' and version == 2 and chunk == b'JSON' and size == len(data), 'Invalid GLB')
    doc = json.loads(data[20:20+length])
    meta = doc['nodes'][0]['extras']
    count = doc['accessors'][0]['count']
    require(meta['method'] == method and meta['measured'] is False and meta['experimental'] is True
            and meta['predictionsSha256'] == digest and meta['revision'] == support.model.REVISION,
            'Wrong model or changed source')
    require(count > 0 and 28 + length + 16*count == size
            and struct.unpack_from('<I4s', data, 20+length) == (16*count, b'BIN\0'), 'Invalid cloud length')
    offset = 0
    for part in meta['sweeps']:
        require(part['offset'] == offset and part['count'] >= 0, 'Invalid slice')
        offset += part['count']
    require(offset == count, 'Incomplete cloud')
    points = np.frombuffer(data, '<f4', 3*count, offset=28+length).reshape(count, 3)
    return points, meta, support.model.sha(data)


def same_rays(initial, corrected, rows, predictions):
    """Dense corrections must score exactly the same pixels in exactly the same order."""
    require(initial[1]['sweeps'] == corrected[1]['sweeps'] and initial[1]['stride'] == corrected[1]['stride'] == 4,
            'Changed dense sampling')
    used = set()
    for item in initial[1]['sweeps']:
        i = item['indices'][1]
        require(i not in used and i in predictions, 'Repeated or foreign sweep')
        used.add(i)
        k, pos, basis = support.st.camera(rows[i])
        y, x = np.nonzero(predictions[i][::4, ::4] > 0)
        expected = np.column_stack((4*x, 4*y))
        for points, _, _ in (initial, corrected):
            start = item['offset']
            q = (points[start:start+item['count']] - pos) @ basis
            require((q[:, 2] > 0).all() and np.isfinite(q).all(), 'Invalid projection')
            uv = (q @ k.T)[:, :2] / q[:, 2:3]
            require(uv.shape == expected.shape and (np.abs(uv-expected) < .01).all(),
                    'Dense camera rays changed')


def headings(meta, groups, *, repaired=False):
    """Account for every requested triplet even if the frame contributed no samples."""
    expected = [tuple(g) for g in groups]
    direct = [tuple(s['indices']) for s in meta['sweeps'] if not s.get('estimatedFill')]
    fills = [tuple(s['indices']) for s in meta['sweeps'] if s.get('estimatedFill')]
    refusals = [tuple(s['indices']) for s in meta['rejected']]
    require(sorted(direct + refusals) == expected and direct == sorted(direct),
            'Missing, repeated or unexpected sweep')
    require(fills == (direct if repaired else []), 'Missing or repeated repair slice')
    require(all(isinstance(s.get('reason'), str) and s['reason'].strip() for s in meta['rejected']),
            'Missing reason for unsupported sweep')
    return dict(accepted=[g[1] for g in direct],
                rejected=[dict(index=s['indices'][1], reason=s['reason']) for s in meta['rejected']])


def evaluate(fixture, predictions, directory):
    groups, predicted, _, digest = support.load_inputs(fixture / 'session', predictions)
    rows = support.st.records(fixture / 'session')
    require([g[1] for g in groups] == [72, 216, 360, 504], 'Expected the four replay headings')
    clouds = {arm: {stage: read_cloud(directory / f'{arm}-{stage}.glb', method, digest)
                    for stage, method in modes.items()} for arm, modes in ARMS.items()}
    ledger = {}
    for arm, pair in clouds.items():
        before = headings(pair['before'][1], groups)
        after = headings(pair['after'][1], groups, repaired=arm == 'stereo')
        require(before == after, 'Changed accepted or rejected headings')
        ledger[arm] = before
    require(set(ledger['dense']['accepted']) <= set(ledger['stereo']['accepted']),
            'Dense estimate on a rejected stereo sweep')
    same_rays(clouds['dense']['before'], clouds['dense']['after'], rows, predicted)
    a, b = clouds['stereo']['before'], clouds['stereo']['after']
    require(np.array_equal(a[0], b[0][:len(a[0])])
            and a[1]['sweeps'] == b[1]['sweeps'][:len(a[1]['sweeps'])], 'Changed original stereo points')
    refs = {i: sweeps.read_reference(fixture, rows[i], i == 72) for _, i, _ in groups}
    total = len(np.unique(np.concatenate([sweeps.cells(t[np.isfinite(t[..., 0])]) for t in refs.values()])))
    report = dict(reference=total, predictionsSha256=digest)
    for arm, pair in clouds.items():
        result = {stage: dict(sweeps.score(points, meta, refs, rows, total), cloudSha256=sha)
                  for stage, (points, meta, sha) in pair.items()}
        result['matched'] = result['before']['scored']
        report[arm] = dict(result, **ledger[arm])
    return report


def recovered_slices(initial, candidate, groups, rows, predictions, arm, *, stereo_baseline=None):
    """Preserve the entire prior arm and only append rays from previously rejected views."""
    xyz, prior, _ = initial
    points, info, _ = candidate
    n = len(xyz)
    old = prior['sweeps']
    require(info['sweeps'][:len(old)] == old and len(points) >= n, 'Changed baseline sweep ledger')
    original = headings(prior, groups, repaired=arm == 'stereo')
    # Plane witnesses come from the original stereo solve. A witness need
    # not have had enough anchors for its own dense prediction. Never use
    # recovered headings as witnesses or count a skipped dense sweep.
    witnesses = original['accepted']
    if arm == 'dense' and stereo_baseline is not None:
        witnesses = headings(stereo_baseline, groups, repaired=True)['accepted']
        require(set(original['accepted']) <= set(witnesses), 'Dense baseline on a rejected stereo sweep')
    if arm == 'dense':
        same_rays(initial, (points[:n], dict(info, sweeps=old), None), rows, predictions)
    else:
        require(np.array_equal(xyz, points[:n]), 'Changed original stereo points')
        voxels = np.floor(points.astype(float)/.01).astype('int32')
        require(len(np.unique(np.ascontiguousarray(voxels).view('V12'))) == len(points), 'Duplicate voxel')
    extra = info['sweeps'][len(old):]
    missing = [item['indices'] for item in prior['rejected']]
    require(sorted([s['indices'] for s in extra + info['rejected']]) == sorted(missing),
            'Missing, repeated or unexpected recovery')
    require(all(isinstance(s.get('reason'), str) and s['reason'].strip() for s in info['rejected']),
            'Missing reason for unsupported recovery')
    evidence = []
    for part in extra:
        i = part['indices'][1]
        proof = part['recovery']
        require(part['count'] > 0 and proof['support'] >= 256, 'Unsupported recovery')
        if proof['kind'] == 'shared-plane':
            require(proof['witness'] in witnesses and proof['support'] >= 512
                    and 0 <= proof['angleDeg'] <= 8 and 0 <= proof['rmsM'] <= .012,
                    'Invalid plane support')
        else:
            require(proof['kind'] == 'secondary-surface', 'Unknown depth support')
        evidence.append(dict(index=i, count=part['count'], **proof))
        k, pos, basis = support.st.camera(rows[i])
        start = part['offset']
        q = (points[start:start+part['count']] - pos) @ basis
        require(np.isfinite(q).all() and (q[:, 2] > 0).all(), 'Invalid recovery rays')
        uv = (q @ k.T)[:, :2] / q[:, 2:3]
        x, y = np.rint(uv).astype(int).T
        h, w = predictions[i].shape
        require(((x >= 0) & (x < w) & (y >= 0) & (y < h)).all()
                and (np.abs(uv - np.rint(uv)) < .01).all()
                and (np.diff(y*w+x) > 0).all(), 'Invalid or repeated recovery rays')
        if arm == 'dense':
            require(((x % 4 == 0) & (y % 4 == 0) & (predictions[i][y, x] > 0)).all(),
                    'Recovered masked model ray')
    recovered = [p['index'] for p in evidence]
    ledger = dict(accepted=sorted(original['accepted'] + recovered),
                  rejected=[dict(index=s['indices'][1], reason=s['reason']) for s in info['rejected']],
                  recovered=recovered, evidence=evidence)
    return ledger, [dict(s, offset=s['offset']-n) for s in extra]


def hybrid_slices(initial, candidate, groups, rows, arm, stereo):
    """Check against the frozen pixel grid and the exported precision cloud."""
    xyz, prior, _ = initial
    points, info, _ = candidate
    n = len(xyz)
    old = prior['sweeps']
    require(len(points) >= n and old == info['sweeps'][:len(old)]
            and all(info.get(k) == v for k, v in prior.items() if k not in ('sweeps', 'method', 'originalPoints')),
            'Changed baseline ledger')
    occupied = {}
    triplets = {g[1]: g for g in groups}

    def pixels(data, part):
        key = part['indices'][1]
        require(key in triplets and list(triplets[key]) == part['indices'], 'Changed camera group')
        return support.pixel_ids(data[part['offset']:part['offset']+part['count']], rows[key])

    accepted = []
    for part in old:
        key = part['indices'][1]
        original = pixels(xyz, part)
        require(np.array_equal(original, pixels(points, part)), 'Changed original camera rays')
        occupied.setdefault(key, []).append(original)
        if not part.get('estimatedFill'):
            accepted.append(key)
    rejected = [s['indices'][1] for s in prior['rejected']]
    require(sorted(accepted + rejected) == sorted(triplets), 'Missing or duplicate original heading')
    extra = info['sweeps'][len(old):]
    for part in extra:
        key = part['indices'][1]
        flag = 'stereoOnly' if arm == 'dense' else 'reciprocalFill'
        require(part.get(flag) is True and key in accepted, 'Invalid additional source')
        ids = pixels(points, part)
        require(not np.isin(ids, np.concatenate(occupied[key])).any()
                and len(np.unique(ids)) == len(ids), 'Repeated camera ray')
        occupied[key].append(ids)
    keys = support.voxel_keys(points)
    require(len(np.unique(keys[n:])) == len(points)-n and not np.isin(keys[n:], keys[:n]).any(),
            'Repeated stereo voxel')
    if arm == 'stereo':
        require(info['originalPoints'] == n and np.array_equal(xyz, points[:n]), 'Changed original stereo data')
        require(sorted(part['indices'][1] for part in extra) == sorted(accepted),
                'Incomplete stereo ledger')
    else:
        # A pre-decimation correction must occupy a cell in the precision
        # cloud. Every added point must be an exact sample from the same
        # camera, never an interpolated extension or model-guided fill.
        moved = np.any(points[:n] != xyz, axis=1)
        require(info['stereoCorrections'] == int(moved.sum()) and info['stereoOnlyPoints'] == len(points)-n
                and np.isin(keys[:n][moved], support.voxel_keys(stereo[0])).all(),
                'Invalid stereo correction')
        def exact(data, part):
            chunk = data[part['offset']:part['offset']+part['count']]
            return np.ascontiguousarray(chunk, dtype='<f4').view('V12').ravel()
        for key in accepted:
            direct = [exact(stereo[0], s) for s in stereo[1]['sweeps']
                      if s['indices'][1] == key and not s.get('estimatedFill')]
            for part in extra:
                if part['indices'][1] == key:
                    require(direct and np.isin(exact(points, part), np.concatenate(direct)).all(),
                            'Added point lacks direct stereo evidence')
    ledger = dict(accepted=sorted(accepted),
                  rejected=[dict(index=s['indices'][1], reason=s['reason']) for s in info['rejected']],
                  recovered=[], evidence=[], stereoCorrections=info.get('stereoCorrections', 0))
    return ledger, [dict(s, offset=s['offset']-n) for s in extra]


def score_additions(score, points, extra):
    # Empty stereo sections are intentional. Recording every heading makes
    # a replay with zero supported holes distinct from a dropped heading.
    require(sum(part['count'] for part in extra) == len(points), 'Missing added samples')
    if len(points):
        return score(points, dict(sweeps=extra))
    return dict(points=0, scored=0, covered=0, coverage=0., under25mm=0, over10cm=0, medianEuclideanMm=None)


def evaluate_recovery(fixture, predictions, directory, previous, *, hybrid=False):
    """Use exact historical after GLBs as baselines. Keep mixed-support metrics separate."""
    groups, predicted, _, digest = support.load_inputs(fixture / 'session', predictions)
    rows = support.st.records(fixture / 'session')
    require([g[1] for g in groups] == [72, 216, 360, 504], 'Expected the four replay headings')
    prior = json.loads(support.st.read(previous/'score.json'))
    require(prior['predictionsSha256'] == digest, 'Prediction manifest changed')
    clouds = {}
    for arm in ('stereo', 'dense'):
        recovered = 'mapanything-recovered-' + ('local' if arm == 'dense' else 'stereo')
        combined = 'mapanything-hybrid' if arm == 'dense' else 'webxr-stereo-bridge'
        name = combined if hybrid else recovered
        initial = read_cloud(directory/f'{arm}-before.glb', recovered if hybrid else ARMS[arm]['after'], digest)
        candidate = read_cloud(directory/f'{arm}-after.glb', name, digest)
        require(initial[2] == prior[arm]['after']['cloudSha256']
                == support.model.sha(support.st.read(previous/f'{arm}-after.glb', 64 << 20)),
                'Not the frozen previous candidate')
        if hybrid:
            ledger, extra = hybrid_slices(initial, candidate, groups, rows, arm,
                                          clouds['stereo'][1] if arm == 'dense' else None)
        else:
            ledger, extra = recovered_slices(initial, candidate, groups, rows, predicted, arm,
                                             stereo_baseline=clouds['stereo'][0][1] if arm == 'dense' else None)
        clouds[arm] = initial, candidate, ledger, extra
    require(set(clouds['dense'][2]['accepted']) <= set(clouds['stereo'][2]['accepted']),
            'Dense estimate on a rejected stereo sweep')
    stereo_proofs = {item['index']: item for item in clouds['stereo'][2]['evidence']}
    for item in clouds['dense'][2]['evidence']:
        require(item == dict(stereo_proofs.get(item['index'], {}), count=item['count']),
                'Recovered model rays without a matching stereo witness')
    refs = {i: sweeps.read_reference(fixture, rows[i], i == 72) for _, i, _ in groups}
    total = len(np.unique(np.concatenate([sweeps.cells(t[np.isfinite(t[..., 0])]) for t in refs.values()])))
    require(total == prior['reference'], 'Reference denominator changed')
    report = dict(reference=total, predictionsSha256=digest)
    for arm, (initial, candidate, ledger, extra) in clouds.items():
        n = len(initial[0])
        def score(points, info):
            return sweeps.score(points, info, refs, rows, total)
        before = dict(score(*initial[:2]), cloudSha256=initial[2])
        require(before == prior[arm]['after'], 'Previous evaluation changed')
        after = dict(score(*candidate[:2]), cloudSha256=candidate[2])
        common = score(candidate[0][:n], initial[1])
        new = score_additions(score, candidate[0][n:], extra)
        require(common['scored'] == before['scored'] and all(
            after[k] == common[k]+new[k] for k in ('scored', 'under25mm', 'over10cm')),
            'Inconsistent matched and newly scored rays')
        report[arm] = dict(before=before, after=after, matched=common['scored'], matchedAfter=common,
                           newRays=new, newCells=after['covered']-common['covered'], **ledger)
    return report


def verify_suite(rooms, prior):
    """A missing hard room must not raise aggregate coverage."""
    require(set(rooms) == set(prior), 'Changed replay rooms')
    for name, report in rooms.items():
        previous = prior[name]
        require(report['predictionsSha256'] == previous['predictionsSha256']
                and report['reference'] == previous['reference']
                and all(report[arm]['before'] == previous[arm]['after'] for arm in ARMS),
                'Changed baseline in previous suite')


def summarize(rooms):
    total = sum(r['reference'] for r in rooms.values())
    totals = dict(reference=total)
    for arm in ARMS:
        totals[arm] = dict(matched=sum(r[arm]['matched'] for r in rooms.values()),
                           acceptedSweeps=sum(len(r[arm]['accepted']) for r in rooms.values()),
                           rejectedSweeps=sum(len(r[arm]['rejected']) for r in rooms.values()))
        stages = list(ARMS[arm])
        if 'matchedAfter' in next(iter(rooms.values()))[arm]:
            stages.extend(['matchedAfter', 'newRays'])
            totals[arm]['recoveredSweeps'] = sum(len(r[arm]['recovered']) for r in rooms.values())
            totals[arm]['newCells'] = sum(r[arm]['newCells'] for r in rooms.values())
            if 'stereoCorrections' in next(iter(rooms.values()))[arm]:
                totals[arm]['stereoCorrections'] = sum(r[arm]['stereoCorrections'] for r in rooms.values())
        for stage in stages:
            entries = [r[arm][stage] for r in rooms.values()]
            scores = {k: sum(e[k] for e in entries) for k in ('points', 'scored', 'under25mm', 'over10cm', 'covered')}
            totals[arm][stage] = dict(scores, coverage=scores['covered']/total,
                                      meanRoomCoverage=sum(e['coverage'] for e in entries) / len(entries))
    return dict(schemaVersion=1, measured=False, rooms=rooms, totals=totals)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('fixtures', 'predictions', 'clouds'):
        parser.add_argument(name, type=Path)
    parser.add_argument('--previous', type=Path, help='Score --recover against a frozen support run')
    parser.add_argument('--hybrid', action='store_true', help='Compare --hybrid against a frozen --recover run')
    args = parser.parse_args()
    if args.hybrid and not args.previous:
        parser.error('--hybrid requires --previous')
    rooms = {}
    for folder in sorted(args.fixtures.iterdir()):
        if folder.is_dir():
            paths = folder, args.predictions / folder.name, args.clouds / folder.name
            rooms[folder.name] = (evaluate_recovery(*paths, args.previous / folder.name, hybrid=args.hybrid)
                                  if args.previous else evaluate(*paths))
    require(bool(rooms), 'Missing fixtures')
    if args.previous:
        verify_suite(rooms, json.loads(support.st.read(args.previous/'summary.json', 16 << 20))['rooms'])
    result = summarize(rooms)
    for room, report in rooms.items():
        with (args.clouds/room/'score.json').open('x') as f:
            f.write(json.dumps(report, indent=2, allow_nan=False)+'\n')
    with (args.clouds/'summary.json').open('x') as f:
        f.write(json.dumps(result, indent=2, allow_nan=False)+'\n')
    print(json.dumps(result['totals']))
