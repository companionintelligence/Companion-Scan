"""Offline reference-map diagnostic for rectified Meta simulator captures.

Run after meta-scene-replay.mjs. The right eye diagnoses timing only. Never feed
a return visit or a device session to this tool. Keep the original pair for QA.
"""
import argparse
import hashlib
import io
import json
import math
from pathlib import Path
import shutil

import cv2
import numpy as np
from PIL import Image
from scipy.spatial.transform import Rotation


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read(file, maximum=16 << 20):
    require(not file.is_symlink() and file.is_file(), 'Missing or linked input')
    with file.open('rb') as f:
        data = f.read(maximum+1)
    require(0 < len(data) <= maximum, 'Unexpected input size')
    return data


def photo(file, camera):
    data = read(file)
    require(hashlib.sha256(data).hexdigest() == camera['sha256'], 'Changed camera image')
    return data


def features(data, camera):
    with Image.open(io.BytesIO(data)) as im:
        require(im.format == 'JPEG' and im.size == (camera['w'], camera['h'])
                and im.width*im.height <= 8000000, 'Invalid camera input')
    image = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_GRAYSCALE | cv2.IMREAD_IGNORE_ORIENTATION)
    require(image is not None, 'Undecodable camera image')
    keys, desc = cv2.ORB_create(nfeatures=1300, fastThreshold=10).detectAndCompute(image, None)
    return np.array([k.pt for k in keys]), desc


def support(left, right, camera, mate, baseline):
    """Horizontal disparity and vertical residual in the left camera's pixels."""
    if left[1] is None or right[1] is None or len(right[1]) < 2:
        return 0
    pairs = cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(left[1], right[1], k=2)
    selected = [(a.queryIdx, a.trainIdx) for a, b in pairs if a.distance < .73*b.distance]
    if not selected:
        return 0
    i, j = np.array(selected).T
    uv = left[0][i]
    f = np.array([camera['fx'], camera['fy']])
    xy = (right[0][j]-[mate['cx'], mate['cy']])*f/[mate['fx'], mate['fy']]
    dx, dy = (uv-[camera['cx'], camera['cy']]-xy).T
    ok = (np.abs(dy) < 2) & (dx > f[0]*baseline/12.) & (dx < f[0]*baseline/.15)
    # A patch with many nearly coincident corners gets only a single vote.
    return len(np.unique((uv[ok]/7).astype(int), axis=0))


def pairing(scores):
    """Only repair consecutive strong offsets bounded by clear timing evidence.

    For a lagging sequence the *next* left image belongs at this pose.
    Do not infer an image at the gap or duplicate one at the transition.
    """
    def stable(i):
        back, same, ahead = scores[i]
        return same >= 16 and same > 4*max(back, ahead)

    def delayed(i):
        back, same, ahead = scores[i]
        return back >= 16 and back > 6*max(same, ahead)

    require(not any(a >= 16 and a > 6*max(b, c) for b, c, a in scores),
            'Opposite stereo timing. Recapture with a longer hold.')
    slots = list(range(len(scores)))
    i = 1
    while i < len(scores):
        if not delayed(i):
            i += 1
            continue
        start = i
        while i < len(scores) and delayed(i):
            i += 1
        # A long sustained lag has an unmatched first image, then a clean
        # transition back to current images. Conflicting neighbours need review.
        require(i-start >= 3 and max(scores[start-1]) < 16 and
                i+1 < len(scores) and stable(i) and stable(i+1),
                'Unresolved stereo timing. Recapture with a longer hold.')
        slots[start-1:i] = [*range(start, i), None]
    return slots


def audit(capture, replay):
    info = json.loads(read(replay/'replay.json'))
    require(info['simulated'] is True and info['trainingEye'] == 'left'
            and info['source'] == 'Meta XR Simulator' and info['name'] == capture.name
            and info['heldOutEye'] == 'right', 'Expected the original simulator replay')
    refs = json.loads(read(replay/'expected.json'))['reference']
    posed = replay/'sess-meta-posed'
    require(not posed.is_symlink() and not (capture/'right').is_symlink(), 'Linked input directory')
    rows = list(map(json.loads, read(posed/'keyframes.jsonl', 4 << 20).splitlines()))
    require(3 <= len(rows) <= 2000 and len(rows) == len(refs) == info['poses'], 'Incomplete replay')
    prior = -1
    signatures = set()
    baselines = []
    for i, (pair, row) in enumerate(zip(refs, rows)):
        a, b = pair['left'], pair['right']
        require(a['eye'] == 'left' and b['eye'] == 'right' and
                isinstance(a['xrPoseSampleTimeNs'], int) and isinstance(b['xrPoseSampleTimeNs'], int) and
                a['session'] == b['session'] == refs[0]['left']['session'] and
                row['epoch'] == 0 and row.get('arRunId') is None and
                prior < a['xrPoseSampleTimeNs'] <= b['xrPoseSampleTimeNs'],
                'Expected a single ordered left-then-right capture')
        prior = b['xrPoseSampleTimeNs']
        require(row['file'] == f'kf-{i:05d}.jpg' and row['index'] == i
                and b['file'] == f'right/kf-{i:04d}.jpg', 'Unexpected frame name')
        require([row['pose']['position'][k] for k in 'xyz'] == a['position']
                and [row['pose']['rotation'][k] for k in 'xyzw'] == a['rotation'],
                'Pose differs from camera manifest')
        for cam in (a, b):
            require(cam['sha256'] not in signatures, 'Duplicate frame')
            signatures.add(cam['sha256'])
            require(all(math.isfinite(cam[k]) and cam[k] > 0 for k in ('fx','fy','w','h'))
                    and all(math.isfinite(cam[k]) for k in ('cx','cy')), 'Invalid lens')
        require(all(a[k] == refs[0]['left'][k] == row['intrinsics'][k] for k in ('fx','fy','cx','cy'))
                and (a['w'],a['h']) == (row['intrinsics']['width'],row['intrinsics']['height']),
                'Inconsistent left calibration')
        orient = Rotation.from_quat(a['rotation'])
        delta = orient.inv().apply(np.subtract(b['position'], a['position']))
        require(.04 <= delta[0] <= .09 and np.linalg.norm(delta[1:]) < .001 and
                (orient.inv()*Rotation.from_quat(b['rotation'])).magnitude() < .001,
                'Non-rectified camera pair')
        baselines.append(delta[0])
    scores = []
    window = {}
    for i, r in enumerate(rows):
        left = refs[i]['left']
        ldesc = features(photo(posed/r['file'], left), left)
        counts = []
        for j in (i-1, i, i+1):
            if not 0 <= j < len(refs):
                counts.append(0)
                continue
            right = refs[j]['right']
            if j not in window:
                window[j] = features(photo(capture/right['file'], right), right)
            counts.append(support(ldesc, window[j], left, right, baselines[j]))
        window.pop(i-1, None)
        scores.append(counts)
    return info, rows, refs, scores


def derive(replay, output, info, rows, refs, report):
    """Produce only a derived localization reference. No training or holdout split."""
    poses = report['leftImageAtPose']
    require(any(j != i for i, j in enumerate(poses)), 'No supported correction')
    require(len(rows) == len(poses) == len(refs) and poses == pairing(report['previousCurrentNext']),
            'Timing report differs from source')
    output.mkdir(mode=0o700)
    try:
        posed = output/'sess-meta-posed'
        posed.mkdir(mode=0o700)
        corrected = []
        for i,j in enumerate(poses):
            if j is None:
                continue
            data = photo(replay/'sess-meta-posed'/rows[j]['file'], refs[j]['left'])
            filename = f'kf-{len(corrected):05d}.jpg'
            (posed/filename).write_bytes(data)
            corrected.append(dict(rows[i], index=len(corrected), file=filename, bytes=len(data),
                                  sourceImageIndex=j, sourcePoseIndex=i,
                                  sourceImageTimestamp=rows[j]['timestamp']))
        (posed/'keyframes.jsonl').write_text(''.join(json.dumps(r)+'\n' for r in corrected))
        (output/'room.json').write_bytes(read(replay/'room.json', 4 << 20))
        (output/'replay.json').write_text(json.dumps(dict(simulated=True, source=info['source'],
            name=info['name'], trainingEye='left', poses=len(corrected), heldOutEye=None,
            purpose='localization-reference-only', timingAudit='stereo-timing.json'), indent=2))
        (output/'stereo-timing.json').write_text(json.dumps(report, indent=2))
    except BaseException:
        shutil.rmtree(output)
        raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('capture', type=Path)
    parser.add_argument('replay', type=Path)
    parser.add_argument('--write-reference', type=Path, help='New directory, only for a confirmed lag')
    args = parser.parse_args()
    cv2.setNumThreads(1)
    meta, items, cameras, evidence = audit(args.capture, args.replay)
    slots = pairing(evidence)
    result = dict(room=meta['name'], leftImageAtPose=slots, previousCurrentNext=evidence,
                  shifted=sum(j is not None and j != i for i, j in enumerate(slots)),
                  missing=slots.count(None))
    if args.write_reference:
        derive(args.replay, args.write_reference, meta, items, cameras, result)
    print(json.dumps(result))
