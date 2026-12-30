"""Build and verify one Open3D room GLB per render-geometry-pairs.mjs fixture.

SCAN_TSDF_PYTHON=/path/to/venv/bin/python python3 tests/support/replay-fused-depth.py rgbd fused
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fixtures', type=Path, help='render-geometry-pairs.mjs output')
    parser.add_argument('output', type=Path, help='new directory outside the fixtures')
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
    sessions = [first_pass(room) for room in rooms]
    output.mkdir(mode=0o700, parents=True)
    env = dict(os.environ, ROOM_FIELD_DEVICE='off', SCAN_TSDF_PYTHON=str(python))
    for session, count in sessions:
        out = output / session.parent.name
        out.mkdir(mode=0o700)
        request = dict(filename='sample.glb', sessionDir=str(session))
        (out / 'input.json').write_text(json.dumps(request))
        start = time.monotonic()
        subprocess.run(['node', 'scripts/reconstruct-room.mjs', str(out)],
                       cwd=ROOT, env=env, check=True, timeout=300)
        result = verify(out, count)
        print(json.dumps(dict(result, seconds=round(time.monotonic()-start, 2))), flush=True)
    print(f'Verified {len(rooms)} rooms')


if __name__ == '__main__':
    main()
