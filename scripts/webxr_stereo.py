"""Offline three-view WebXR point cloud from saved calibrated keyframes.

A sidecar for inspection. Never feed estimated depths back as measured depth.
Requires numpy, scipy, opencv-python-headless and Pillow.
"""
import argparse
import io
import json
from pathlib import Path
import struct

import cv2
import numpy as np
from PIL import Image
from scipy.spatial.transform import Rotation


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def read(path, limit=16 << 20):
    require(path.is_file() and not path.is_symlink(), 'Expected a regular local file')
    with path.open('rb') as f:
        raw = f.read(limit + 1)
    require(0 < len(raw) <= limit, 'Unexpected input size')
    return raw


def vector(record, keys):
    values = [record[k] for k in keys]
    require(all(type(x) in (int, float) and np.isfinite(x) for x in values), 'Expected finite calibration')
    return np.array(values, dtype=float)


def camera(row):
    intr = row['intrinsics']
    w, h = intr['width'], intr['height']
    require(type(w) is type(h) is int and min(w, h) >= 192 and max(w, h) <= 4096 and w*h <= 8_000_000, 'Invalid dimensions')
    fx, fy, cx, cy = vector(intr, ('fx', 'fy', 'cx', 'cy'))
    require(intr.get('perFrame') is True and .2*w < fx < 5*w and .2*h < fy < 5*h
            and abs(fx/fy - 1) <= .02 and 0 < cx < w and 0 < cy < h, 'Missing per-frame lens')
    pose = row['pose']
    q = vector(pose['rotation'], 'xyzw')
    pos = vector(pose['position'], 'xyz')
    require(abs(np.linalg.norm(q) - 1) < .001 and np.linalg.norm(pos) < 1e4, 'Invalid pose')
    # From OpenCV right, down, forward to WebXR right, up, back.
    orientation = Rotation.from_quat(q).as_matrix() @ np.diag([1., -1., -1.])
    # OpenCV indexes pixel centres at integers. WebXR measures from pixel edges.
    return np.array([[fx, 0., cx-.5], [0., fy, cy-.5], [0., 0., 1.]]), pos, orientation


def load(folder, indices):
    require(len(indices) == 3 and sorted(set(indices)) == list(indices), 'Choose three ordered frames')
    rows = {}
    for line in read(folder / 'keyframes.jsonl', 32 << 20).splitlines():
        row = json.loads(line)
        i = row['index']
        require(type(i) is int and 0 <= i < 2**53 and i not in rows, 'Invalid frame index')
        rows[i] = row
    require(all(i in rows for i in indices), 'No record for a requested frame')
    selected = [rows[i] for i in indices]
    ref = selected[1]
    run, epoch = ref.get('arRunId'), ref['epoch']
    require(isinstance(run, str) and run and type(epoch) is int and epoch >= 0, 'Missing tracking frame')
    images = []
    for row in selected:
        require(row.get('scaleMode') == 'webxr-metric' and row.get('arRunId') == run
                and type(row.get('epoch')) is int and row['epoch'] == epoch and not row.get('poseUnavailable'),
                'Expected one metric WebXR tracking frame')
        camera(row)
        lens = row['intrinsics']
        dims = (lens['width'], lens['height'])
        require(row['file'] == f"kf-{row['index']:05d}.jpg", 'Unexpected file name')
        data = read(folder / row['file'])
        with Image.open(io.BytesIO(data)) as img:
            require(img.format == 'JPEG' and img.size == dims and img.getexif().get(274, 1) == 1,
                    'Photo does not match lens')
            # Cap disparity memory for high-resolution browser uploads.
            if max(dims) > 960:
                w, h = (round(d*960/max(dims)) for d in dims)
                img = img.resize((w, h), Image.Resampling.LANCZOS)
                for key, ratio in [('fx', w/dims[0]), ('cx', w/dims[0]), ('fy', h/dims[1]), ('cy', h/dims[1])]:
                    lens[key] *= ratio
                lens.update(width=w, height=h)
                camera(row)
            images.append(np.asarray(img.convert('RGB')))
    return selected, images


def stereo(anchor, mate, a, b):
    """One signed baseline. Reproject both estimates into the original anchor pixels."""
    require(a.shape == b.shape, 'Mismatched dimensions')
    h, w = a.shape[:2]
    k, pos, rot = camera(anchor)
    lens, other, basis = camera(mate)
    shift = rot.T @ (other - pos)
    r, t = basis.T @ rot, basis.T @ (pos - other)
    require(.04 <= abs(shift[0]) <= .5 and np.linalg.norm(shift[1:]) < .25*abs(shift[0])
            and np.trace(r) > 2.95, 'Need a short, mostly sideways step')
    left, right, p, q, _, _, _ = cv2.stereoRectify(
        k, None, lens, None, (w, h), r, t, flags=cv2.CALIB_ZERO_DISPARITY, alpha=0)
    require(0 < p[0, 0] < 2*k[0, 0], 'Insufficient overlap')
    sign = np.sign(-q[0, 3])

    def rectify(pic, intr, transform, proj):
        maps = cv2.initUndistortRectifyMap(intr, None, transform, proj, (w, h), cv2.CV_32FC1)
        gray = cv2.remap(cv2.cvtColor(pic, cv2.COLOR_RGB2GRAY), *maps, cv2.INTER_LINEAR)
        return gray if sign > 0 else cv2.flip(gray, 1)

    u, v = rectify(a, k, left, p), rectify(b, lens, right, q)
    n = min(192, w // 64 * 16)
    matcher = cv2.StereoSGBM_create(0, n, 5, P1=200, P2=800, uniquenessRatio=12,
                                    speckleWindowSize=70, speckleRange=2, disp12MaxDiff=1,
                                    mode=cv2.STEREO_SGBM_MODE_SGBM_3WAY)

    # SGBM otherwise drops an entire search width at each image edge.
    # Padding allows a shorter match there, but accept only real pixels.
    def match(first, second):
        a = cv2.copyMakeBorder(first, 0, 0, n, 0, cv2.BORDER_CONSTANT)
        b = cv2.copyMakeBorder(second, 0, 0, n, 0, cv2.BORDER_CONSTANT)
        return matcher.compute(a, b)[:, n:] / 16.

    d = match(u, v)
    reverse = cv2.flip(match(cv2.flip(v, 1), cv2.flip(u, 1)), 1)
    y, x = np.indices(d.shape)
    dest = np.clip(np.rint(x - d).astype(int), 0, w-1)
    # A horizontal shelf edge has contrast, but no way to distinguish
    # horizontal matches along the edge. Require detail across columns.
    gx = cv2.Sobel(u, cv2.CV_32F, 1, 0, ksize=1, scale=.5)
    gy = cv2.Sobel(u, cv2.CV_32F, 0, 1, ksize=1, scale=.5)
    textured = cv2.boxFilter(gx*gx - .01*gy*gy, -1, (7, 7)) > 0
    contrast = cv2.dilate(u, np.ones((5, 5), 'uint8')) - cv2.erode(u, np.ones((5, 5), 'uint8'))
    valid = ((d >= 3) & (d < n - 1) & textured & (contrast >= 10) & (u > 5) & (dest >= 3) & (x < w-3)
             & (np.abs(d - reverse[y, dest]) <= .75)
             & (np.abs(u.astype(float) - v[y, dest]) < 16))
    # Subpixel horizontal alignment. Fuse gradients over a small patch,
    # keep the reciprocal disparity if there is little horizontal texture.
    right_f = v.astype('float32')
    grad = cv2.Sobel(right_f, cv2.CV_32F, 1, 0, ksize=1, scale=.5)
    start = d
    line = y.astype('float32')
    for _ in range(2):
        sample = (x - d).astype('float32')
        err = cv2.remap(right_f, sample, line, cv2.INTER_LINEAR) - u
        dx = cv2.remap(grad, sample, line, cv2.INTER_LINEAR) * valid
        energy = cv2.boxFilter(dx*dx, -1, (7, 7))
        offset = cv2.boxFilter(dx*err, -1, (7, 7)) / np.maximum(energy, 5)
        d = np.clip(d+offset, start-.5, start+.5)
    # Pull rectified disparity back to each original ray. Depth along the
    # rotated ray differs from the original axial depth by its Z component.
    ray = np.stack([x, y, np.ones_like(x)], axis=-1) @ (left @ np.linalg.inv(k)).T
    xy = ray @ p[:, :3].T
    uv = (xy[:, :, :2] / xy[:, :, 2:]).astype('float32')
    if sign < 0:
        uv[:, :, 0] = w-1-uv[:, :, 0]
    disparity = cv2.remap(np.where(valid, d, 0).astype('float32'), uv, None, cv2.INTER_NEAREST)
    depth = abs(q[0, 3]) / (np.maximum(disparity, 1) * ray[:, :, 2])
    return np.where((disparity > 0) & (depth > .25) & (depth < 10), depth, 0)


def fuse(rows, images):
    k, pos, rot = camera(rows[1])
    offsets = [(camera(row)[1] - pos) @ rot[:, 0] for row in (rows[0], rows[2])]
    require(offsets[0]*offsets[1] < 0, 'Need a view on either side of the centre')
    a, b = (stereo(rows[1], rows[i], images[1], images[i]) for i in (0, 2))
    both = (a > 0) & (b > 0) & (np.abs(a-b) <= .035*np.minimum(a, b))
    z = .5*(a[both]+b[both])
    require(z.size >= max(256, .005*both.size), 'Insufficient stereo support')
    # A moving crop or a single tilted plane can match in both directions.
    # On a plane, inverse depth is affine in image coordinates. Trim isolated
    # mismatches before asking for depth variation beyond a single plane.
    y, x = np.nonzero(both)
    pixels = np.column_stack([x, y, np.ones_like(x)])
    keep = np.ones(len(z), dtype=bool)
    for _ in range(2):
        plane = np.linalg.lstsq(pixels[keep], 1/z[keep], rcond=None)[0]
        error = np.abs(z*(pixels @ plane) - 1)
        keep = error <= np.percentile(error, 90)
    require(np.percentile(error, 90) > .02, 'Cannot distinguish a flat pan from depth')
    rays = pixels @ np.linalg.inv(k).T
    points = (rays * z[:, None]) @ rot.T + pos
    return points, images[1][both], np.where(both, .5*(a+b), 0), a


def glb(points, rgb):
    """An unlit, coloured POINTS primitive in the WebXR world frame."""
    xyz = points.astype('<f4')
    n = len(xyz)
    binary = xyz.tobytes() + np.column_stack([rgb, np.full(n, 255, dtype='uint8')]).tobytes()
    scene = {
        'asset': {'version': '2.0'}, 'scene': 0, 'scenes': [{'nodes': [0]}],
        'nodes': [{'mesh': 0, 'name': 'WebXR stereo estimate'}],
        'meshes': [{'primitives': [{'mode': 0, 'attributes': {'POSITION': 0, 'COLOR_0': 1}}]}],
        'buffers': [{'byteLength': len(binary)}],
        'bufferViews': [{'buffer': 0, 'byteLength': n*12}, {'buffer': 0, 'byteOffset': n*12, 'byteLength': n*4}],
        'accessors': [{'bufferView': 0, 'componentType': 5126, 'count': n, 'type': 'VEC3',
                       'min': xyz.min(axis=0).tolist(), 'max': xyz.max(axis=0).tolist()},
                      {'bufferView': 1, 'componentType': 5121, 'count': n, 'type': 'VEC4', 'normalized': True}]
    }
    header = json.dumps(scene).encode()
    header += b' ' * (-len(header) % 4)
    return (struct.pack('<4sIII4s', b'glTF', 2, 28+len(header)+len(binary), len(header), b'JSON')
            + header + struct.pack('<I4s', len(binary), b'BIN\0') + binary)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('session', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('indices', type=int, nargs=3)
    args = parser.parse_args()
    cv2.setNumThreads(1)
    rows, images = load(args.session, args.indices)
    points, rgb, depth, _ = fuse(rows, images)
    data = glb(points, rgb)
    with args.output.open('xb') as f:
        f.write(data)
    print(json.dumps(dict(points=len(points), fraction=len(points)/depth.size, indices=args.indices)))


if __name__ == '__main__':
    main()
