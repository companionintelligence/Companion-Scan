"""Build and verify one Open3D room GLB per render-geometry-pairs.mjs fixture.

SCAN_TSDF_PYTHON=/path/to/venv/bin/python python3 tests/support/replay-fused-depth.py rgbd fused
Optional --supplemental PATH takes supplemental-overhead.mjs output on POSIX,
including floor and sweep subdirectories and the optional --parallax ring.
"""
import argparse
from contextlib import contextmanager
import hashlib
import json
import math
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
import tempfile
import time


ROOT = Path(__file__).resolve().parents[2]


def first_pass(room):
    # Never feed second-pass or held-out views into reconstruction.
    for name in ('first', 'second', 'holdout'):
        if not (room / name / 'keyframes.jsonl').is_file():
            raise ValueError(f'{room.name}: incomplete {name} pass')
    session = room / 'first'
    frames = (session / 'keyframes.jsonl').read_text().splitlines()
    if len(frames) not in (18, 42, 48):
        raise ValueError(f'{room.name}: expected an 18-, 42- or 48-view first pass')
    for index, line in enumerate(frames):
        frame = json.loads(line)
        if (frame['index'] != index or frame['epoch'] != 0
                or frame['arRunId'] != f'virtual-{room.name}-first'):
            raise ValueError(f'{room.name}: unexpected first-pass frame {index}')
    return session, len(frames)


def verify(out, count):
    summary = json.loads((out / 'summary.json').read_bytes())
    if summary.get('depthFallback'):
        raise ValueError(f'{out.name}: incomplete depth refinement. Retained a preview, not a finished room')
    fused = summary.get('fusedDepth')
    if (not fused or fused['frames'] != count or not 20 <= fused['triangles'] <= 500000
            or fused.get('voxelM') not in (.032, .04) or fused.get('truncationM') != .14):
        raise ValueError(f'{out.name}: expected fusedDepth from {count} frames, got {fused}')
    if (summary['scale'] != 'metric' or summary['poseSource'] != 'capture'
            or summary['cameras'] != count or summary['points'] <= 0):
        raise ValueError(f'{out.name}: expected metric capture and retained points')

    data = (out / 'room.glb').read_bytes()
    magic, version, length, size, chunk = struct.unpack_from('<4sIII4s', data)
    if (magic, version, length, chunk) != (b'glTF', 2, len(data), b'JSON'):
        raise ValueError(f'{out.name}: invalid GLB header')
    doc = json.loads(data[20:20+size])
    scenes = {s['name']: s for s in doc['scenes']}

    def primitive(name):
        node = doc['nodes'][scenes[name]['nodes'][0]]
        return doc['meshes'][node['mesh']]['primitives'][0]

    points = primitive('Room points')
    surface = primitive('Fused depth')
    if (points['mode'] != 0 or surface.get('mode', 4) != 4
            or scenes['Fused depth']['extras']['derived'] != 'open3d-tsdf-v1'
            or doc['accessors'][points['attributes']['POSITION']]['count'] != summary['points']
            or doc['accessors'][surface['indices']]['count'] != 3 * fused['triangles']):
        raise ValueError(f'{out.name}: GLB layers disagree with reconstruction summary')
    return dict(room=out.name, points=summary['points'], fusedDepth=fused,
                sha256=hashlib.sha256(data).hexdigest())


def bounded(path, limit):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= limit:
        raise ValueError(f'Invalid simulator file: {path.name}')
    with path.open('rb') as handle:
        data = handle.read(limit + 1)
    if len(data) != info.st_size:
        raise ValueError(f'Changed simulator file: {path.name}')
    return data


def calibrated(frame, lens, *, parallax=False):
    if not isinstance(frame, list) or len(frame) != 7:
        return False
    w, h, fx, fy, cx, cy, pose = frame
    if not isinstance(pose, list) or len(pose) != 4 or not all(isinstance(row, list) and len(row) == 4 for row in pose):
        return False
    if not all(type(x) in (int, float) and math.isfinite(x) for x in frame[:6] + sum(pose, [])):
        return False
    expected = [800, 600, 480, 480, 400, 300] if parallax else lens
    if (frame[:6] != expected or type(w) is not int or type(h) is not int
            or (not parallax and (w, h) != (480, 360))
            or not w / 4 < fx < 10 * w or not h / 4 < fy < 10 * h or not 0 <= cx <= w or not 0 <= cy <= h
            or pose[3] != [0, 0, 0, 1] or any(abs(row[3]) > 50 for row in pose[:3])):
        return False
    # Require an orthonormal, right-handed rotation, including at grazing angles.
    a, b, c = [row[:3] for row in pose[:3]]
    if any(abs(sum(x*x for x in row) - 1) > 1e-5 for row in (a, b, c)):
        return False
    return all(abs(a[i-2]*b[i-1] - a[i-1]*b[i-2] - c[i]) <= 1e-5 for i in range(3))


def sweep_poses(rows, *, parallax=False):
    """Re-derive the 18 sector poses from the original ring, without evaluating a scene."""
    ring = [[row['pose']['position'][axis] for axis in 'xyz'] for row in rows[:18]]
    if not all(type(v) in (int, float) and math.isfinite(v) and abs(v) <= 50 for p in ring for v in p):
        raise ValueError('Invalid first pass ring')
    centre = [sum(col) / 18 for col in zip(*ring)]
    pitch = math.radians(55 if parallax else 68)
    blend, drop = (.70, .02) if parallax else (.5, .07)
    c, s = math.cos(pitch), math.sin(pitch)
    for i, p in enumerate(ring):
        radius = .86 if parallax else (.68 if i % 2 else .53)
        x, y, z = [mid + radius * (a + (b - a) * blend - mid)
                   for mid, a, b in zip(centre, p, ring[(i+1) % 18])]
        yaw = math.atan2(x-centre[0], z-centre[2])
        u, v = math.cos(yaw), math.sin(yaw)
        yield [[u, v*s, v*c, x], [0, c, -s, y-drop], [-v, u*s, u*c, z]]


def supplemental_files(folder, session, *, floor=False, sweep=False, parallax=False):
    """Validate a single simulated first pass. Never trust paths from metadata."""
    if folder.is_symlink() or not folder.is_dir():
        raise ValueError('Invalid supplemental directory')
    manifest = bounded(session / 'keyframes.jsonl', 4 << 20)
    rows = [json.loads(line) for line in manifest.splitlines()]
    meta = json.loads(bounded(folder / 'provenance.json', 16384))
    poses = bounded(folder / 'frames.json', 32768)
    frames = json.loads(poses)
    if not isinstance(meta, dict) or not isinstance(frames, list):
        raise ValueError('Invalid supplemental records')
    captures = meta.get('captures')
    if (len(rows) != 48 or meta.get('room') != session.parent.name
            or not re.fullmatch('[0-9a-f]{64}', str(meta.get('sourceMeshSha256')))
            or meta.get('firstPassSha256') != hashlib.sha256(manifest).hexdigest()
            or meta.get('framesSha256') != hashlib.sha256(poses).hexdigest()
            or not isinstance(captures, list) or len(captures) != len(frames)
            or sum((floor, sweep, parallax)) > 1 or len(frames) % 2
            or (len(frames) != 18 if sweep or parallax else not 2 <= len(frames) <= 12)):
        raise ValueError('Invalid supplemental provenance or count')
    if floor or sweep or parallax:
        overhead = json.loads(bounded(folder.parent / 'provenance.json', 16384))
        if (not isinstance(overhead, dict) or overhead.get('kind') != 'simulator-overhead-depth-v1'
                or overhead.get('room') != meta['room'] or overhead.get('firstPassSha256') != meta['firstPassSha256']
                or overhead.get('sourceMeshSha256') != meta['sourceMeshSha256']):
            raise ValueError('Mismatched supplemental provenance')
    if sweep or parallax:
        group = 'parallax' if parallax else 'sweep'
        if (meta.get('kind') != f'simulator-{group}-depth-v1' or meta.get('unit') != 'millimetre'
                or meta.get('type') != 'uint16le' or meta.get('anchor') not in (45, 46, 47)
                or meta['anchor'] != overhead.get('anchor')):
            raise ValueError(f'Invalid {group} provenance')
        expected = list(sweep_poses(rows, parallax=parallax))
    elif floor:
        target, indices = meta.get('target'), meta.get('poses')
        if (meta.get('kind') != 'simulator-floor-depth-v1' or len(frames) != 4
                or not isinstance(target, list) or len(target) != 3
                or not all(type(v) in (int, float) and math.isfinite(v) for v in target)
                or not isinstance(indices, list) or len(indices) != 2
                or not all(type(v) is int and 0 <= v < 48 for v in indices) or indices[0] == indices[1]):
            raise ValueError('Invalid floor provenance or count')
    elif (meta.get('kind') != 'simulator-overhead-depth-v1' or meta.get('unit') != 'millimetre'
          or meta.get('type') != 'uint16le' or meta.get('anchor') not in (45, 46, 47)):
        raise ValueError('Invalid overhead provenance')
    lens = [rows[0]['intrinsics'][k] for k in ('width', 'height', 'fx', 'fy', 'cx', 'cy')]
    files = {'frames.json': poses}
    source = -1
    for i, (frame, record) in enumerate(zip(frames, captures)):
        name = f'{i}.u16'
        if not isinstance(record, dict) or record.get('file') != name or not calibrated(frame, lens, parallax=parallax):
            raise ValueError(f'Invalid supplemental camera {i}')
        if sweep or parallax:
            if (type(record.get('sourceIndex')) is not int or record['sourceIndex'] != i
                    or any(abs(a-b) > 1e-8 for row, actual in zip(expected[i], frame[6])
                           for a, b in zip(row, actual))):
                raise ValueError(f'Invalid {group} camera {i}')
        elif not floor:
            index = record.get('sourceIndex')
            if (type(index) is not int or not 0 <= index < 48 or (index != source if i % 2 else index <= source)
                    or record.get('side') != (1 if i % 2 else -1)):
                raise ValueError(f'Invalid supplemental camera {i}')
            source = index
        size = 2 * frame[0] * frame[1]  # Fixed dimensions validated by calibrated().
        depth = bounded(folder / name, size)
        if len(depth) != size or record.get('depthSha256') != hashlib.sha256(depth).hexdigest():
            raise ValueError(f'Invalid supplemental depth {i}')
        files[name] = depth
    return files


# The worker clears its environment and removes its private cwd on return.
# Keep the launcher static. Paths are JSON data, never shell or Python source.
LAUNCHER = """#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
base = Path(__file__).resolve().parent
python, worker = json.loads((base / 'config.json').read_bytes())
cwd = Path.cwd()
if sys.argv[1:] != [worker, 'fuse'] or cwd.parent != base.parent or not cwd.name.startswith('scan-geometry-'):
    raise SystemExit('Unexpected simulator worker invocation')
groups = ('followup', 'floor', 'sweep', 'parallax')
if any(os.path.lexists(g) for g in groups) or len(json.loads(Path('frames.json').read_bytes())) != 48:
    raise SystemExit('Expected an unmodified 48-view worker')
for group in groups:
    if (base / group).is_dir():
        (base / group).rename(group)
# Keep the measurement-only rescan suggestion after the worker cleans its cwd.
# Both directories are private siblings on the same volume.
if (base / 'floor-guide.json').exists():
    os.link(base / 'floor-guide.json', 'floor-guide.json')
os.execv(python, [python, *sys.argv[1:]])
"""


@contextmanager
def replay_python(python, out, files, floor_files=None, session=None, *, sweep_files=None, parallax_files=None):
    if not files and not floor_files and not sweep_files and not parallax_files:
        yield python
        return
    if os.name != 'posix':
        raise ValueError('Supplemental replay needs a POSIX simulator host')
    with tempfile.TemporaryDirectory(prefix='.replay-', dir=out) as temp:
        base = Path(temp)
        for group, payload in (('followup', files), ('floor', floor_files),
                               ('sweep', sweep_files), ('parallax', parallax_files)):
            if not payload:
                continue
            staged = base / group
            staged.mkdir(mode=0o700)
            for name, data in payload.items():
                (staged / name).write_bytes(data)
        worker = ROOT / 'scripts/open3d_geometry.py'
        (base / 'config.json').write_text(json.dumps([str(python), str(worker)]))
        launcher = base / 'worker'
        launcher.write_text(LAUNCHER)
        launcher.chmod(0o700)
        guide = base / 'floor-guide.json'
        if session is not None and files and not floor_files:
            manifest = bounded(session / 'keyframes.jsonl', 4 << 20)
            guide.touch(mode=0o600, exist_ok=False)
        yield launcher
        if any((base / group).exists() for group in ('followup', 'floor', 'sweep', 'parallax')):
            raise ValueError('Supplemental frames were not staged')
        if guide.exists() and guide.stat().st_size:
            suggestion = json.loads(bounded(guide, 4096))
            suggestion['firstPassSha256'] = hashlib.sha256(manifest).hexdigest()
            with (out / 'floor-guide.json').open('x') as handle:
                json.dump(suggestion, handle, allow_nan=False)


def supplemental_summary(fused, offered, *, floor=False, sweep=False, parallax=False):
    group = 'parallax' if parallax else 'sweep' if sweep else 'floor' if floor else 'followup'
    accepted = fused.get(group + 'Frames', 0)
    if (sum((floor, sweep, parallax)) > 1 or type(accepted) is not int or accepted not in (0, offered)
            or ((sweep or parallax) and offered not in (0, 18))):
        raise ValueError('Unexpected accepted supplemental frame count')
    return dict(offered=offered, accepted=accepted)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fixtures', type=Path, help='render-geometry-pairs.mjs output')
    parser.add_argument('output', type=Path, help='new directory outside the fixtures')
    parser.add_argument('--supplemental', type=Path, help='Optional virtual overhead, floor, sweep and parallax exposures by room')
    args = parser.parse_args()
    if not os.environ.get('SCAN_TSDF_PYTHON'):
        parser.error('Set SCAN_TSDF_PYTHON to a Python interpreter with Open3D installed')
    # Resolving the interpreter symlink would bypass the virtual environment.
    python = Path(os.environ['SCAN_TSDF_PYTHON']).expanduser().absolute()
    if not python.is_file() or not os.access(python, os.X_OK):
        parser.error('SCAN_TSDF_PYTHON must point to an executable file')
    fixtures = args.fixtures.resolve()
    output = args.output.absolute()
    if not fixtures.is_dir() or fixtures in output.resolve().parents or output.exists() or output.is_symlink():
        parser.error('Provide an existing fixture directory and a fresh output path outside it')
    rooms = [r for r in sorted(fixtures.iterdir()) if r.is_dir()]
    if not rooms:
        parser.error('No room directories found')
    if args.supplemental is not None:
        names = {room.name for room in rooms}
        if (not args.supplemental.is_dir() or args.supplemental.is_symlink()
                or any(p.is_symlink() or not p.is_dir() or p.name not in names for p in args.supplemental.iterdir())):
            parser.error('Expected supplemental directories matching the input rooms')
    sessions = [first_pass(room) for room in rooms]
    output.mkdir(mode=0o700, parents=True)
    env = dict(os.environ, ROOM_FIELD_DEVICE='off', SCAN_TSDF_PYTHON=str(python))
    for session, count in sessions:
        out = output / session.parent.name
        out.mkdir(mode=0o700)
        request = dict(filename='sample.glb', sessionDir=str(session))
        (out / 'input.json').write_text(json.dumps(request))
        files, floor_files, sweep_files, parallax_files = {}, {}, {}, {}
        if args.supplemental is not None:
            folder = args.supplemental / out.name
            if folder.exists():
                files = supplemental_files(folder, session)
                if os.path.lexists(folder / 'floor'):
                    floor_files = supplemental_files(folder / 'floor', session, floor=True)
                if os.path.lexists(folder / 'sweep'):
                    sweep_files = supplemental_files(folder / 'sweep', session, sweep=True)
                if os.path.lexists(folder / 'parallax'):
                    parallax_files = supplemental_files(folder / 'parallax', session, parallax=True)
        start = time.monotonic()
        with replay_python(python, out, files, floor_files, session, sweep_files=sweep_files,
                           parallax_files=parallax_files) as executable:
            subprocess.run(['node', 'scripts/reconstruct-room.mjs', str(out)], cwd=ROOT,
                           env=dict(env, SCAN_TSDF_PYTHON=str(executable)), check=True, timeout=300)
        result = verify(out, count)
        if args.supplemental is not None:
            result['supplemental'] = supplemental_summary(result['fusedDepth'], len(files) - 1 if files else 0)
            for name, payload in (('floor', floor_files), ('sweep', sweep_files), ('parallax', parallax_files)):
                if payload or name + 'Frames' in result['fusedDepth']:
                    result[name] = supplemental_summary(result['fusedDepth'], len(payload) - 1 if payload else 0,
                                                        **{name: True})
        print(json.dumps(dict(result, seconds=round(time.monotonic()-start, 2))), flush=True)
    print(f'Verified {len(rooms)} rooms')


if __name__ == '__main__':
    main()
