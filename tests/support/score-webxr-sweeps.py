"""Compare one and several stereo sweeps against visible simulator mesh samples."""
import argparse
import json
from pathlib import Path
import sys

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
import webxr_stereo as stereo


def cells(points):
    # A reference surface sample occupies a 2 cm cell in world coordinates.
    keys = np.floor(points/.02).astype('int32')
    return np.ascontiguousarray(keys).view('V12').ravel()


def read_reference(folder, row, first):
    path = 'reference.f32' if first else f"reference-{row['index']}.f32"
    k, pos, rot = stereo.camera(row)
    h, w = (row['intrinsics'][key] for key in ('height', 'width'))
    d = np.frombuffer(stereo.read(folder/path), '<f4').reshape(h, w)
    y, x = np.nonzero((d > 0) & np.isfinite(d))
    rays = np.column_stack([x, y, np.ones_like(x)]) @ np.linalg.inv(k).T
    points = np.full((h, w, 3), np.nan)
    points[y, x] = (rays*d[y, x, None]) @ rot.T + pos
    return points


def score(xyz, meta, references, records, total):
    errors, hits = [], []
    for sweep in meta['sweeps']:
        i, start, count = sweep['indices'][1], sweep['offset'], sweep['count']
        if count == 0:
            continue
        # Project the stored float32 samples back to their own centre image.
        k, pos, rot = stereo.camera(records[i])
        points = xyz[start:start+count].astype('<f4')
        camera = (points-pos) @ rot
        uv = (camera @ k.T)[:, :2] / camera[:, 2, None]
        stereo.require(np.max(np.abs(uv-np.rint(uv))) < .01, 'Sample no longer on original ray')
        x, y = np.rint(uv).astype(int).T
        h, w = references[i].shape[:2]
        stereo.require((camera[:, 2] > 0).all() and ((x >= 0) & (x < w) & (y >= 0) & (y < h)).all(),
                       'Sample outside reference camera')
        target = references[i][y, x]
        err = np.linalg.norm(target-points, axis=1)
        errors.append(err[np.isfinite(err)])
        hits.append(cells(target[err < .025]))
    error = np.concatenate(errors)
    stereo.require(error.size > 0 and total > 0, 'No scorable points')
    reached = len(np.unique(np.concatenate(hits)))
    return dict(points=len(xyz), scored=len(error), coverage=reached/total, covered=reached,
                under25mm=int((error < .025).sum()),
                medianEuclideanMm=1000*float(np.median(error)), over10cm=int((error > .1).sum()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fixture', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--precision', action='store_true', help='Apply two-scale fitting and silhouette checks')
    args = parser.parse_args()
    cv2.setNumThreads(1)
    session = args.fixture/'session'
    records = stereo.records(session)
    groups = [[144*s+i for i in (60, 72, 84)] for s in range(4)]
    sweeps, rejected = stereo.solve_sweeps(session, groups, precision=args.precision)
    # Apply identical point sampling to both. Freeze the two estimates before
    # loading any reference depth. Include all four views in the denominator.
    clouds = {'before': stereo.combine(sweeps[:1], []), 'after': stereo.combine(sweeps, rejected)}
    references = {i: read_reference(args.fixture, records[i], s == 0)
                  for s, (_, i, _) in enumerate(groups)}
    total = len(np.unique(np.concatenate([cells(p[np.isfinite(p[..., 0])]) for p in references.values()])))
    report = dict(reference=total)
    args.output.mkdir()
    for name, (xyz, rgb, meta) in clouds.items():
        report[name] = score(xyz, meta, references, records, total)
        report[name]['provenance'] = meta
        (args.output/(name+'.glb')).write_bytes(stereo.glb(xyz, rgb, meta))
    (args.output/'score.json').write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(report))


if __name__ == '__main__':
    main()
