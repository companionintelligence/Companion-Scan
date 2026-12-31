"""Local pose and seed exchange with a COLMAP PINHOLE text model.

No triangulation, scale recovery, feature tracks or writes to the input session.
"""
import argparse
import io
import json
import math
from pathlib import Path
import re
import struct
import tempfile

import numpy as np
from PIL import Image
from scipy.spatial.transform import Rotation

AXES = np.diag([1., -1., -1.])
MAX_IMAGES = 2048
MAX_PHOTO_BYTES = 16 << 20
MAX_POINTS = 1_000_000
FIELDS = ('width', 'height', 'fx', 'fy', 'cx', 'cy')


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def read(path, limit=16 << 20):
    require(not path.is_symlink() and path.is_file() and path.stat().st_size <= limit,
            f'Missing, linked or oversized file {path.name}')
    return path.read_bytes()


def directory(path):
    require(not path.is_symlink() and path.is_dir(), 'Expected a local folder')
    return path


def lens(values):
    w, h, fx, fy, cx, cy = values
    require(type(w) is int and type(h) is int and min(w, h) > 0 and w*h <= 16_000_000
            and all(type(v) in (int, float) and math.isfinite(v) for v in values)
            and 0 < fx < 100*w and 0 < fy < 100*h and 0 <= cx <= w and 0 <= cy <= h,
            'Invalid PINHOLE calibration')
    return dict(zip(FIELDS, values))


def photograph(source, destination, camera):
    raw = read(source, MAX_PHOTO_BYTES)
    with Image.open(io.BytesIO(raw)) as image:
        require(image.size == (camera['width'], camera['height']) and image.getexif().get(274, 1) == 1
                and image.format in ('JPEG', 'PNG') and getattr(image, 'n_frames', 1) == 1,
                'Expected a single upright calibrated image')
        image.load()
        with destination.open('xb') as f:
            if image.format == 'JPEG':
                f.write(raw)
            else:
                image.convert('RGB').save(f, format='JPEG', quality=95, subsampling=0)
            require(f.tell() <= MAX_PHOTO_BYTES, 'Converted photo exceeds the keyframe size limit')
        return image.format


def rotation(q):
    require(np.isfinite(q).all() and abs(np.linalg.norm(q)-1) < 1e-5, 'Invalid unit quaternion')
    return Rotation.from_quat(q).as_matrix()


def pose_from_ar(pose):
    q = [pose['rotation'][k] for k in 'xyzw']
    xyz = np.array([pose['position'][k] for k in 'xyz'])
    r = AXES @ rotation(q).T
    return np.column_stack([r, -r @ xyz])


def checked_matrix(data):
    m = np.asarray(data, dtype=float)
    require(m.shape == (3, 4) and np.isfinite(m).all(), 'Invalid world-to-camera matrix')
    r = m[:, :3]
    require(np.allclose(r.T @ r, np.eye(3), atol=1e-6) and np.linalg.det(r) > 0, 'Invalid rotation')
    return m


def source_frames(session):
    solved = session/'colmap.poses.json'
    if solved.exists() or solved.is_symlink():
        poses = json.loads(read(solved))
        cameras = [poses['camera'], *poses.get('otherCameras', [])]
        for frame in poses['frames']:
            slot = frame.get('cameraIndex', 0 if len(cameras) == 1 else None)
            require(type(slot) is int and 0 <= slot < len(cameras), 'Ambiguous lens')
            yield frame['file'], cameras[slot], checked_matrix(frame['cameraToWorld'])
        return
    origin = None
    for text in read(session/'keyframes.jsonl').splitlines():
        if not text.strip():
            continue
        row = json.loads(text)
        run = (row['arRunId'], row['epoch'], row['scaleMode'])
        if origin is None:
            origin = run
        require(run == origin and run[0] and type(run[1]) is int and run[1] >= 0
                and run[2] == 'webxr-metric', 'Mixed or uncalibrated tracking frame')
        require(row['intrinsics'].get('perFrame') is True and type(row['index']) is int
                and row['file'] == f"kf-{row['index']:05d}.jpg", 'Missing per-frame calibration')
        yield row['file'], row['intrinsics'], checked_matrix(pose_from_ar(row['pose']))


def lines(path, limit=16 << 20):
    return (line.strip() for line in read(path, limit).decode().splitlines()
            if not line.lstrip().startswith('#'))


def seeds(path):
    seen = set()
    for line in lines(path, 96 << 20):
        fields = line.split()
        if not fields:
            continue
        require(len(fields) >= 8 and len(fields) % 2 == 0 and len(seen) < MAX_POINTS, 'Invalid seed row')
        index = int(fields[0])
        xyz = list(map(float, fields[1:4]))
        rgb = list(map(int, fields[4:7]))
        require(index >= 0 and index not in seen and all(abs(v) < 1e30 for v in xyz)
                and all(0 <= v <= 255 for v in rgb), 'Invalid or duplicate seed')
        require(math.isfinite(float(fields[7])) and all(int(v) >= 0 for v in fields[8:]),
                'Invalid seed track')
        seen.add(index)
        yield index, xyz, rgb


def write_seeds(source, target, ply=None):
    count = 0
    with target.open('x') as f:
        if source is not None:
            for index, xyz, rgb in seeds(source):
                print(index, *xyz, *rgb, 0, file=f)
                count += 1
    if ply and count:
        header = (f'ply\nformat binary_little_endian 1.0\nelement vertex {count}\n'
                  'property float x\nproperty float y\nproperty float z\n'
                  'property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n')
        with ply.open('xb') as f:
            f.write(header.encode('ascii'))
            for _, xyz, rgb in seeds(target):
                f.write(struct.pack('<fffBBB', *xyz, *rgb))
    return count


def export_model(session, out):
    model = out/'sparse'/'0'
    model.mkdir(parents=True)
    (out/'images').mkdir()
    cameras, images, seen = {}, [], set()
    with (model/'images.txt').open('x') as stream:
        for i, (name, calibration, m) in enumerate(source_frames(session), 1):
            require(i <= MAX_IMAGES and re.fullmatch(r'kf-[0-9]{5,16}\.jpg', name)
                    and name not in seen, 'Invalid or duplicate session image')
            seen.add(name)
            values = tuple(calibration[k] for k in FIELDS)
            camera = lens(values)
            slot = cameras.setdefault(values, len(cameras)+1)
            photograph(session/name, out/'images'/name, camera)
            x, y, z, w = Rotation.from_matrix(m[:, :3]).as_quat().tolist()
            print(i, w, x, y, z, *m[:, 3].tolist(), slot, name, file=stream)
            print(file=stream)
            images.append(dict(imageId=i, cameraId=slot, file=name))
    require(images, 'No images')
    with (model/'cameras.txt').open('x') as f:
        for values, slot in cameras.items():
            print(slot, 'PINHOLE', *values, file=f)
    seed = session/'interchange.seeds.txt'
    count = write_seeds(seed if seed.exists() or seed.is_symlink() else None, model/'points3D.txt')
    return images, count


def import_model(dataset, out):
    model = directory(directory(dataset/'sparse')/'0')
    photos = directory(dataset/'images')
    cameras, frames, images = {}, [], []
    for line in lines(model/'cameras.txt'):
        if not line:
            continue
        ident, kind, w, h, *params = line.split()
        cid = int(ident)
        require(kind == 'PINHOLE' and cid >= 0 and cid not in cameras and len(cameras) < MAX_IMAGES,
                'Expected unique PINHOLE cameras')
        cameras[cid] = lens((int(w), int(h), *map(float, params)))
    ids, names, slots = set(), set(), {}
    rows = lines(model/'images.txt', 64 << 20)
    for line in rows:
        if not line:
            continue
        fields = line.split()
        observations = next(rows, None)
        require(len(fields) == 10 and observations is not None and len(ids) < MAX_IMAGES,
                'Expected two lines per COLMAP image')
        # COLMAP always writes a second line. A missing separator must not
        # silently consume the following camera record, even when tracks are discarded.
        obs = observations.split()
        require(len(obs) % 3 == 0 and all(math.isfinite(float(obs[j]))
                and math.isfinite(float(obs[j+1])) and int(obs[j+2]) >= -1
                for j in range(0, len(obs), 3)), 'Invalid observations')
        iid, cid, name = int(fields[0]), int(fields[8]), fields[9]
        require(iid >= 0 and iid not in ids and cid in cameras and name.lower() not in names
                and re.fullmatch(r'[A-Za-z0-9_-][A-Za-z0-9_.-]{0,150}\.(jpe?g|png)', name, re.I),
                'Invalid image path, camera or repeated image')
        ids.add(iid)
        names.add(name.lower())
        r = rotation(list(map(float, [*fields[2:5], fields[1]])))
        m = checked_matrix(np.column_stack([r, list(map(float, fields[5:8]))]))
        file = f'kf-{len(images):05d}.jpg'
        fmt = photograph(photos/name, out/file, cameras[cid])
        frames.append(dict(file=file, cameraIndex=slots.setdefault(cid, len(slots)), cameraToWorld=m.tolist()))
        images.append(dict(imageId=iid, cameraId=cid, source=name, file=file, transcoded=fmt != 'JPEG'))
    require(images, 'No images')
    lenses = [cameras[c] for c in slots]
    poses = dict(tool='colmap', camera=lenses[0], otherCameras=lenses[1:], frames=frames)
    (out/'colmap.poses.json').write_text(json.dumps(poses, allow_nan=False))
    count = write_seeds(model/'points3D.txt', out/'interchange.seeds.txt', out/'colmap.point-cloud.ply')
    return images, count


def exchange(mode, source, output):
    require(not output.exists() and not output.is_symlink(), 'Choose a new output directory')
    directory(source)
    require(not output.resolve().is_relative_to(source.resolve()), 'Keep output outside the source')
    action = {'import': import_model, 'export': export_model}[mode]
    with tempfile.TemporaryDirectory(dir=output.parent) as staging:
        folder = Path(staging)/'result'
        folder.mkdir()
        images, count = action(source, folder)
        result = dict(version=1, direction=mode, images=images, seeds=count,
                      tracksPreserved=False, scale='unverified', measured=False)
        (folder/'interchange.json').write_text(json.dumps(result, indent=2))
        # Straight to the free name, with no empty folder to hold it: Windows never renames a folder onto another.
        # A file or a filled folder that took the name since the check above stops the rename, and stays.
        folder.rename(output)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('direction', choices=['import', 'export'])
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    print(json.dumps(exchange(args.direction, args.source, args.output)))
