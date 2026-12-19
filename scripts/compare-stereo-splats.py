"""Check tracked OpenXR splat centres against withheld stereo observations.

Uses SGBM in both directions and scores only textured, mutually consistent
disparities. The right camera must be independent of pose solve and training.
This is a visible-centre depth proxy, not an alpha-composited depth render.
"""
from pathlib import Path
import argparse
import hashlib
import json
import cv2
import numpy as np


def centres(filename):
    with filename.open('rb') as f:
        lines = []
        while len(lines) < 256:
            line = f.readline(256).decode('ascii').strip()
            if not line or line == 'end_header':
                break
            lines.append(line)
        if line != 'end_header' or lines[:2] != ['ply', 'format binary_little_endian 1.0']:
            raise ValueError('Expected uncompressed binary Brush PLY')
        props = [row.split() for row in lines if row.startswith('property ')]
        if any(len(p) != 3 or p[1] != 'float' for p in props):
            raise ValueError('Expected float vertex attributes')
        n, = [int(row.split()[2]) for row in lines if row.startswith('element vertex ')]
        if not (0 < n <= 2_000_000 and 4 <= len(props) <= 72):
            raise ValueError('Unexpected cloud dimensions')
        data = np.fromfile(f, '<f4', n*len(props)).reshape(n, len(props))
        names = [p[2] for p in props]
        if not np.isfinite(data).all() or f.read(1):
            raise ValueError('Invalid vertices')
        return data[data[:, names.index('opacity')] >= -1.3863][:, [names.index(c) for c in 'xyz']]


def stereo(root, index):
    cams = []
    for suffix, folder in [('', 'frames'), ('-right', 'right')]:
        frame = json.loads((root/f'transforms{suffix}.json').read_text())['frames'][index]
        name = f'{folder}/kf-{index:04d}.jpg'
        raw = (root/name).read_bytes()
        if frame['file_path'] != name or frame['sha256'] != hashlib.sha256(raw).hexdigest():
            raise ValueError('Mismatched stereo pair')
        image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_GRAYSCALE)
        cams.append((frame, np.array(frame['transform_matrix']), image))
    (left, mat, a), (right, other, b) = cams
    delta = np.linalg.solve(mat, other)
    baseline = delta[0, 3]
    delta[0, 3] = 0
    if not (.04 <= baseline <= .09 and np.allclose(delta, np.eye(4), atol=.0001)
            and a.shape == b.shape and all(abs(left[k]-right[k]) < .01 for k in ['fl_x', 'fl_y', 'cy'])):
        raise ValueError('Expected rectified stereo')
    # The two eye frusta have different optical centres.
    y, x = np.indices(a.shape, np.float32)
    b = cv2.remap(b, x + right['cx']-left['cx'], y, cv2.INTER_LINEAR)
    def match(l, r):
        matcher = cv2.StereoSGBM_create(0, 96, 5, P1=200, P2=800, uniquenessRatio=12,
                                        speckleWindowSize=60, speckleRange=2, disp12MaxDiff=1)
        return matcher.compute(l, r) / 16.
    disp = match(a, b)
    reverse = match(b[:, ::-1], a[:, ::-1])[:, ::-1]
    rev = reverse[y.astype(int), np.maximum(0, np.rint(x-disp).astype(int)).clip(max=a.shape[1]-1)]
    valid = (disp >= 4) & (disp < 93) & (np.abs(rev-disp) <= .75)
    valid &= (cv2.dilate(a, np.ones((5,5),np.uint8))-cv2.erode(a, np.ones((5,5),np.uint8))) >= 14
    return left, mat, np.where(valid, baseline * left['fl_x'] / np.maximum(1, disp), np.nan)


def compare(root, models):
    clouds = [centres(path) for path in models]
    errors = [[] for _ in clouds]
    eligible = 0
    for i in [0, 8]:
        cam, pose, ref = stereo(root, i)
        observed = np.isfinite(ref)
        eligible += int(observed.sum())
        depths = []
        for xyz in clouds:
            v = (xyz-pose[:3,3]) @ pose[:3,:3]
            v = v[(v[:,2] < -.25) & (v[:,2] > -8)]
            x = np.rint(cam['cx']-cam['fl_x']*v[:,0]/v[:,2]).astype(int)
            y = np.rint(cam['cy']+cam['fl_y']*v[:,1]/v[:,2]).astype(int)
            valid = (x>=0)&(y>=0)&(x<ref.shape[1])&(y<ref.shape[0])
            z = np.full(ref.shape, np.inf, np.float32)
            np.minimum.at(z, (y[valid], x[valid]), -v[valid,2])
            z = cv2.erode(z, np.ones((5,5),np.uint8))
            observed &= np.isfinite(z)
            depths.append(z)
        for out, z in zip(errors, depths):
            out.extend(np.abs((z[observed]-ref[observed])/ref[observed]))
    return dict(eligible=eligible, common=len(errors[0]), medianAbsoluteRelativeError=[
        round(float(np.median(e)),5) if len(e) >= 500 else None for e in errors])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('sim', type=Path)
    parser.add_argument('models', nargs='+', type=Path)
    args = parser.parse_args()
    cv2.setNumThreads(1)
    print(json.dumps(compare(args.sim, args.models)))
