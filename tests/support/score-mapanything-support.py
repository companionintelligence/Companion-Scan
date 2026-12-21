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


def summarize(rooms):
    total = sum(r['reference'] for r in rooms.values())
    totals = dict(reference=total)
    for arm in ARMS:
        totals[arm] = dict(matched=sum(r[arm]['matched'] for r in rooms.values()),
                           acceptedSweeps=sum(len(r[arm]['accepted']) for r in rooms.values()),
                           rejectedSweeps=sum(len(r[arm]['rejected']) for r in rooms.values()))
        for stage in ARMS[arm]:
            entries = [r[arm][stage] for r in rooms.values()]
            scores = {k: sum(e[k] for e in entries) for k in ('points', 'scored', 'under25mm', 'over10cm', 'covered')}
            totals[arm][stage] = dict(scores, coverage=scores['covered']/total,
                                      meanRoomCoverage=sum(e['coverage'] for e in entries) / len(entries))
    return dict(schemaVersion=1, measured=False, rooms=rooms, totals=totals)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('fixtures', 'predictions', 'clouds'):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    rooms = {}
    for folder in sorted(args.fixtures.iterdir()):
        if folder.is_dir():
            rooms[folder.name] = evaluate(folder, args.predictions / folder.name, args.clouds / folder.name)
    require(bool(rooms), 'Missing fixtures')
    result = summarize(rooms)
    for room, report in rooms.items():
        with (args.clouds/room/'score.json').open('x') as f:
            f.write(json.dumps(report, indent=2, allow_nan=False)+'\n')
    with (args.clouds/'summary.json').open('x') as f:
        f.write(json.dumps(result, indent=2, allow_nan=False)+'\n')
    print(json.dumps(result['totals']))
