"""Run a private, resumable queue on one extracted Scan phone export."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory


HERE = Path(__file__).resolve().parent
CLI = HERE.parent/'video-room.py'
MB = 1024**2
MAX_ID = 2**53-1
MODES = {'responsive-unconfigured', 'absolute-ready', 'absolute-notready',
         'absolute-notapplied', 'native-metric', 'webxr-metric'}


def require(ok):
    if not ok:
        raise ValueError('Invalid archive or worker result.')


def direct(path):
    return not path.is_symlink() and not getattr(path, 'is_junction', lambda: False)()


def root(path):
    path = path.absolute()
    require(all(direct(p) for p in (*path.parents, path)))
    return path.resolve()


def children(directory, limit):
    require(direct(directory) and directory.is_dir())
    names = set()
    for child in directory.iterdir():
        require(direct(child) and len(names) < limit)
        names.add(child.name)
    return names


def read(path, cap):
    require(direct(path) and path.is_file() and 0 < path.stat().st_size <= cap)
    with path.open('rb') as f:
        data = f.read(cap+1)
    require(0 < len(data) <= cap)
    return data


def write(path, data):
    with path.open('xb') as f:
        f.write(data)


def encode(obj):
    return (json.dumps(obj, sort_keys=True, allow_nan=False)+'\n').encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs))
    return obj


def finite(value):
    return type(value) in (float, int) and math.isfinite(value)


def validate_pose(row):
    require(type(row) is dict and not row.keys()-{'file', 'position', 'rotation', 'timestamp', 'scaleMode', 'lens'})
    require(finite(row['timestamp']))
    for field, length in [('position', 3), ('rotation', 4)]:
        vector = row[field]
        require(type(vector) is list and len(vector) == length and all(map(finite, vector)))
    require(math.hypot(*row['rotation']) > 1e-9)
    if 'scaleMode' in row:
        mode = row['scaleMode']
        if mode not in MODES:
            require(re.fullmatch(r'responsive-originY:[0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?', mode))
            require(0 < float(mode.split(':')[1]) < math.inf)
    if 'lens' in row:
        lens = row['lens']
        require(type(lens) is dict and not lens.keys()-{'width','height','fx','fy','cx','cy','fovYDeg'})
        require(all(type(lens[k]) is int and 0 < lens[k] <= MAX_ID for k in ('width', 'height')))
        require(all(map(finite, lens.values())))
        if lens.keys() & {'fx','fy','cx','cy'}:
            require(lens['fx'] > 0 and lens['fy'] > 0 and
                    0 <= lens['cx'] <= lens['width'] and 0 <= lens['cy'] <= lens['height'])
        else:
            require(0 < lens['fovYDeg'] < 180)


def inventory(source, stage):
    """Freeze only listed images, without giving user paths to the solver."""
    folders = children(source, 1024)
    jobs, total, signature = [], 0, hashlib.sha256()
    for walk in sorted(folders):
        require(re.fullmatch(r'walk-[1-9][0-9]{0,15}', walk) and int(walk[5:]) <= MAX_ID)
        rooms = children(source/walk, 1024)
        require(rooms)
        for room in sorted(rooms):
            match = re.fullmatch(r'room-([1-9][0-9]{0,15})-epoch-(0|[1-9][0-9]{0,15})', room)
            require(match and max(map(int, match.groups())) <= MAX_ID)
            directory = source/walk/room
            entries = children(directory, 1025)
            data = read(directory/'poses.json', 4*MB)
            signature.update(encode([walk, room, digest(data)]))
            doc = json.loads(data, object_pairs_hook=unique)
            require(type(doc) is dict and doc.keys() == {'version', 'frames'} and
                    type(doc['version']) is int and doc['version'] == 1)
            rows = doc['frames']
            require(type(rows) is list and 0 < len(rows) <= 10000)
            parts = {}
            previous = -1
            for i, row in enumerate(rows):
                validate_pose(row)
                part = f'part-{i//480+1}'
                item = re.fullmatch(part+r'/frame-([0-9]{6,16})\.jpg', row['file'])
                require(item)
                index = int(item[1])
                require(previous < index <= MAX_ID and item[1] == f'{index:06}')
                previous = index
                parts.setdefault(part, []).append(f'frame-{index:06}.jpg')
            require(entries == {'poses.json', *parts})
            for part, files in parts.items():
                require(len(jobs) < 1024 and children(directory/part, 480) == set(files))
                job = f'{walk}-{room}-{part}'
                jobs.append(job)
                (stage/job).mkdir(mode=0o700)
                for name in files:
                    photo = read(directory/part/name, min(32*MB, 64*MB-total))
                    require(photo.startswith(b'\xff\xd8\xff') and photo.endswith(b'\xff\xd9'))
                    total += len(photo)
                    signature.update(encode([job, name, digest(photo)]))
                    write(stage/job/name, photo)
    require(jobs)
    return jobs, signature.hexdigest()


def pipeline():
    files = [CLI, HERE/'requirements.txt', *sorted(HERE.glob('*.py'))]
    return digest(encode([(p.name, digest(read(p, 4*MB))) for p in files
                          if not p.name.startswith('test_')]))


def receipt(folder, job, queue):
    model = read(folder/'room.glb', 18*MB)
    report = read(folder/'review.json', 2*MB)
    info = json.loads(report, object_pairs_hook=unique)
    require(model[:4] == b'glTF' and int.from_bytes(model[8:12], 'little') == len(model) and
            info['schema'] == 'companion.video-room.report.v1' and info['measured'] is False and
            info['geometry']['bytes'] == len(model))
    return encode(dict(queue=digest(queue), job=job, model=digest(model), review=digest(report)))


def process(stage, job, target, queue, flags):
    folder = target/job
    if folder.exists() or folder.is_symlink():
        require(children(folder, 3) == {'room.glb','review.json','receipt.json'})
        require(read(folder/'receipt.json', 4096) == receipt(folder, job, queue))
        return 'verified'
    # The output is published only after both files and the receipt exist.
    # A stopped process can leave a private sibling staging directory.
    with TemporaryDirectory(prefix='.scan-result-', dir=target.parent) as scratch:
        result = Path(scratch)/'output'
        run = subprocess.run([sys.executable, str(CLI), '--frames', *flags, str(stage/job), str(result)],
                             cwd=HERE.parent, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL)
        if run.returncode:
            return 'failed'
        require(children(result, 2) == {'room.glb', 'review.json'})
        write(result/'receipt.json', receipt(result, job, queue))
        require(not folder.exists() and direct(folder))
        result.rename(folder)
    return 'finished'


ERRORS = (ValueError, OSError, TypeError, KeyError, OverflowError, RecursionError)


def run(args):
    source, target = root(args.source), root(args.output)
    require(source.is_dir() and target.parent.is_dir() and source != target and
            source not in target.parents and target not in source.parents)
    require(target.is_dir() if args.resume else not target.exists())
    flags = ['--max-frames', str(args.max_frames)]
    if args.dense:
        flags.append('--dense')
    if args.photo_detail:
        flags.append('--photo-detail')
    with TemporaryDirectory(prefix='.scan-capture-', dir=target.parent) as scratch:
        stage = Path(scratch)
        jobs, fingerprint = inventory(source, stage)
        queue = encode(dict(version=1, archive=fingerprint, pipeline=pipeline(), flags=flags, jobs=jobs))
        if args.resume:
            require(children(target, 1025) <= {'queue.json', *jobs})
            require(read(target/'queue.json', MB) == queue)
        else:
            target.mkdir(mode=0o700)
            write(target/'queue.json', queue)
        failed = False
        for i, job in enumerate(jobs, 1):
            try:
                status = process(stage, job, target, queue, flags)
            except ERRORS:
                status = 'blocked'
            failed |= status in ('failed', 'blocked')
            print(f'{i}/{len(jobs)} {job} {status}', flush=True)
    return int(failed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='Root of one extracted phone archive')
    parser.add_argument('output', type=Path, help='Private queue directory')
    parser.add_argument('--resume', action='store_true')
    parser.add_argument('--dense', action='store_true')
    parser.add_argument('--photo-detail', action='store_true')
    parser.add_argument('--max-frames', type=int, default=32)
    args = parser.parse_args()
    if not 8 <= args.max_frames <= 96:
        parser.error('Use 8 to 96 training views.')
    if os.name == 'posix':
        os.umask(0o077)
    try:
        return run(args)
    except ERRORS:
        parser.error('Check the extracted walk and output. Resume needs the same input, options and pipeline.')


if __name__ == '__main__':
    sys.exit(main())
