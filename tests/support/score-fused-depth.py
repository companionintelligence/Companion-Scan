"""Compare the point layer and the TSDF in the same GLB to a third virtual pass.

Usage: score-fused-depth.py ROOMS HOLDOUT_CLOUDS OUTPUT_JSON [RGBD_FIXTURES [--also-second] [--supplemental PATH]]
The optional render-geometry-pairs.mjs root adds a first-hit visibility check.
"""
import argparse
import hashlib
import json
from pathlib import Path
import runpy
import numpy as np
import open3d as o3d
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation


def layers(path, *, with_colors=False):
    # Only for the local test harness' uncompressed glTF Transform output.
    data = path.read_bytes()
    size = int.from_bytes(data[12:16], 'little')
    doc = json.loads(data[20:20+size])
    # Standalone scoring and compare-fused-rays.py both read the GLB here.
    # A checkpoint has renderable triangles, but is not a completed solve.
    if 'depthFallback' in doc.get('extras', {}).get('roomReconstruction', {}):
        raise ValueError(f'{path}: incomplete depth refinement. Cannot score a preview.')

    def read(index):
        a = doc['accessors'][index]
        b = doc['bufferViews'][a['bufferView']]
        length = {'VEC3': 3, 'SCALAR': 1}[a['type']]
        dt = {5126: '<f4', 5125: '<u4', 5123: '<u2'}[a['componentType']]
        start = size + 28 + b.get('byteOffset', 0) + a.get('byteOffset', 0)
        if b.get('byteStride', 0) not in (0, length*np.dtype(dt).itemsize):
            raise ValueError('Expected separate arrays')
        return np.frombuffer(data, dt, a['count']*length, start).reshape(-1,3).copy()
    def primitive(name):
        scene = next(s for s in doc['scenes'] if s['name'] == name)
        i = doc['nodes'][scene['nodes'][0]]['mesh']
        return doc['meshes'][i]['primitives'][0]
    surface = primitive('Fused depth')
    result = (read(primitive('Room points')['attributes']['POSITION']),
            read(surface['attributes']['POSITION']), read(surface['indices']).astype(np.uint32))
    return (*result, read(surface['attributes']['COLOR_0'])) if with_colors else result


def first_hit(scene, session, *, on_view=None):
    """Compare the frontmost triangle along each measured ray with camera Z."""
    rows = (session / 'keyframes.jsonl').read_text().splitlines()
    # The second camera ring was kept out of TSDF parameter selection.
    # For the tilt experiment use only its original 18 horizontal views.
    if session.name == 'second' and len(rows) in (42, 48):
        rows = rows[:18]
    if len(rows) != 18 or session.name not in {'holdout', 'second'}:
        raise ValueError(f'{session}: expected 18 held-out views')
    measured = hits = within = over = 0
    for index, line in enumerate(rows):
        row = json.loads(line)
        d = row['depth']
        if (row['arRunId'] != f'virtual-{session.parent.name}-{session.name}' or row['index'] != index
                or d['file'] != f'kf-{index:05d}.depth' or d['registration'] != 'color-frame'
                or d['type'] != 'uint16le' or d['unit'] != 'millimetre' or d['encoding'] != 'raw'):
            raise ValueError(f'{session}: unexpected held-out frame {index}')
        raw = (session / d['file']).read_bytes()
        if hashlib.sha256(raw).hexdigest() != row['depthSha256']:
            raise ValueError(f'{session}: depth hash mismatch at frame {index}')
        stride = 4
        z = np.frombuffer(raw, '<u2').reshape(d['height'], d['width'])[::stride, ::stride]
        # Match the registered-depth holdout range in score-geometry-pairs.mjs.
        v, u = np.nonzero((z >= 100) & (z <= 6000))
        if not len(u):
            continue
        lens, pose = d['intrinsics'], row['pose']
        # No Euclidean normalization. Keeping camera Z at -1 makes Open3D's
        # ray parameter equal to axial depth, including at the image edges.
        camera = np.column_stack(((stride * u + .5 - lens['cx']) / lens['fx'],
                                  (lens['cy'] - stride * v - .5) / lens['fy'], -np.ones(len(u))))
        rotation = Rotation.from_quat([pose['rotation'][k] for k in 'xyzw'])
        rays = np.empty((len(u), 6), dtype=np.float32)
        rays[:, :3] = [pose['position'][k] for k in 'xyz']
        rays[:, 3:] = rotation.apply(camera)
        t = scene.cast_rays(o3d.core.Tensor(rays), nthreads=2)['t_hit'].numpy()
        if on_view is not None:
            # Compare a candidate on these exact rays, including its misses.
            on_view(index, rays, z[v, u] * .001, t)
        hit = np.isfinite(t)
        error = np.abs(t[hit] - z[v, u][hit] * .001)
        measured += len(u)
        hits += len(error)
        within += int((error <= .05).sum())
        over += int((error > .10).sum())
    if not measured:
        raise ValueError(f'{session}: no in-range measured pixels')
    return dict(measured=measured, hits=hits, coverage=hits / measured,
                within5cm=within, over10cm=over)


def accepted_returns(folder, room, output):
    """Use the replay harness' verified bytes, never held-out or rejected views."""
    replay = runpy.run_path(str(Path(__file__).with_name('replay-fused-depth.py')))
    session, count = replay['first_pass'](room)
    fused = replay['verify'](output, count)['fusedDepth']
    overhead = replay['supplemental_files'](folder, session)
    replay['supplemental_summary'](fused, len(overhead) - 1)
    groups = {}
    for name in ('floor', 'sweep', 'parallax'):
        path = folder / name
        flag = {name: True}
        files = replay['supplemental_files'](path, session, **flag) if path.exists() or path.is_symlink() else {}
        offered = len(files) - 1 if files else 0
        if replay['supplemental_summary'](fused, offered, **flag)['accepted']:
            groups[name] = files
    if not groups:
        if 'uncolored' in fused:
            raise ValueError('No accepted depth returns for uncolored vertices')
        return None
    return groups, fused.get('uncolored')


def check_support(vertices, distances, colors=None, returns=None):
    """Verify neutral vertices against the union of accepted registered depth returns."""
    if returns is None:
        if distances.max() > .05501:
            raise ValueError('A vertex is unsupported')
        return
    groups, count = returns
    # Match the worker's strict color cutoff before applying the scorer's
    # existing small float32 tolerance to geometric support.
    missing = distances > .055
    if (type(count) is not int or count != int(missing.sum()) or colors is None
            or colors.shape != vertices.shape or not (colors[missing] == .5).all()):
        raise ValueError('Unexpected uncolored vertices')
    remaining = vertices[missing]
    for name, files in groups.items():
        if name not in ('floor', 'sweep', 'parallax'):
            raise ValueError('Invalid depth return group')
        remaining = unsupported(remaining, files, name)
    if len(remaining):
        raise ValueError('A supplemental vertex is unsupported')


def unsupported(remaining, files, name):
    """Discard supported vertices incrementally to bound the depth search index."""
    for i, (w, h, fx, fy, cx, cy, transform) in enumerate(json.loads(files['frames.json'])):
        pose = np.asarray(transform)
        if name == 'parallax' and not -.85 <= pose[1, 2] < -.70:
            raise ValueError('Expected upward parallax depth')
        if name == 'sweep' and pose[1, 2] > -.85:
            raise ValueError('Expected upward supplemental depth')
        if name == 'floor' and pose[1, 2] < .70:
            raise ValueError('Expected downward supplemental depth')
        if not len(remaining):
            continue
        depth = np.frombuffer(files[f'{i}.u16'], '<u2').reshape(h, w)
        y, x = np.nonzero((depth > 100) & (depth <= 6000))
        z = depth[y, x] * .001
        camera = np.column_stack(((x+.5-cx)*z/fx, (cy-y-.5)*z/fy, -z))
        measured = camera @ pose[:3, :3].T + pose[:3, 3]
        nearest = cKDTree(measured).query(remaining, distance_upper_bound=.056)[0]
        remaining = remaining[nearest > .05501]
    return remaining


def score(model, holdout, session=None, also_second=False, supplemental=None):
    returns = accepted_returns(supplemental, session.parent, model.parent) if supplemental is not None else None
    points, vertices, faces, *colors = layers(model, with_colors=returns is not None)
    # The viewer includes a capped sample of the cloud. Check the mesh against
    # the full input that the TSDF worker received, then score the visible layers.
    full = np.fromfile(holdout.with_name('first.f32'), dtype='<f4').reshape(-1,3)
    support = cKDTree(full).query(vertices)[0]
    check_support(vertices, support, colors[0] if colors else None, returns)
    scene = o3d.t.geometry.RaycastingScene(nthreads=2)
    scene.add_triangles(o3d.core.Tensor(vertices), o3d.core.Tensor(faces))
    samples = np.fromfile(holdout, dtype='<f4').reshape(-1, 3)
    before = cKDTree(points).query(samples)[0]
    after = scene.compute_distance(o3d.core.Tensor(samples), nthreads=2).numpy()
    def quality(dist):
        return dict(medianMm=round(1000*float(np.median(dist)), 3),
                    within5cm=int((dist <= .05).sum()), over10cm=int((dist > .10).sum()))
    result = dict(samples=len(samples), points=len(points), triangles=len(faces),
                  raw=quality(before), fused=quality(after), together=quality(np.minimum(before, after)))
    if session is not None:
        result['firstHit'] = first_hit(scene, session)
        if also_second:
            result['secondRing'] = first_hit(scene, session.parent / 'second')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('rooms', type=Path)
    parser.add_argument('holdouts', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('fixtures', type=Path, nargs='?')
    parser.add_argument('--also-second', action='store_true')
    parser.add_argument('--supplemental', type=Path, help='Directory of validated supplemental simulator inputs')
    args = parser.parse_args()
    if not args.fixtures and (args.also_second or args.supplemental):
        parser.error('--also-second and --supplemental require RGBD_FIXTURES')
    rooms = [path for path in sorted(args.rooms.iterdir()) if path.is_dir()]
    extras = {}
    if args.supplemental is not None:
        if not args.supplemental.is_dir() or args.supplemental.is_symlink():
            parser.error('Invalid supplemental root')
        names = {room.name for room in rooms}
        for path in args.supplemental.iterdir():
            if path.is_symlink() or not path.is_dir() or path.name not in names:
                parser.error('Expected supplemental directories matching the input rooms')
            extras[path.name] = path
    results = {path.name: score(path/'room.glb', args.holdouts/path.name/'holdout.f32',
                                args.fixtures/path.name/'holdout' if args.fixtures else None,
                                args.also_second, extras.get(path.name)) for path in rooms}
    args.output.write_text(json.dumps(results, indent=2))
    print(len(results), "rooms")


if __name__ == '__main__':
    main()
