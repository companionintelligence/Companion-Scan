"""Compare the point layer and the TSDF in the same GLB to a third virtual pass.

Usage: score-fused-depth.py ROOMS HOLDOUT_CLOUDS OUTPUT_JSON [RGBD_FIXTURES [--also-second]]
The optional render-geometry-pairs.mjs root adds a first-hit visibility check.
"""
import hashlib
import json
from pathlib import Path
import sys
import numpy as np
import open3d as o3d
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation


def layers(path):
    # Only for the local test harness' uncompressed glTF Transform output.
    data = path.read_bytes()
    size = int.from_bytes(data[12:16], 'little')
    doc = json.loads(data[20:20+size])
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
    return (read(primitive('Room points')['attributes']['POSITION']),
            read(surface['attributes']['POSITION']), read(surface['indices']).astype(np.uint32))


def first_hit(scene, session):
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


def score(model, holdout, session=None, also_second=False):
    points, vertices, faces = layers(model)
    # The viewer includes a capped sample of the cloud. Check the mesh against
    # the full input that the TSDF worker received, then score the visible layers.
    full = np.fromfile(holdout.with_name('first.f32'), dtype='<f4').reshape(-1,3)
    support = cKDTree(full).query(vertices)[0]
    if support.max() > .05501:
        raise ValueError('A vertex is unsupported')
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


if __name__ == '__main__':
    if len(sys.argv) not in (4, 5) and not (len(sys.argv) == 6 and sys.argv[5] == '--also-second'):
        sys.exit(__doc__)
    rooms, holdouts, output = map(Path, sys.argv[1:4])
    fixtures = Path(sys.argv[4]) if len(sys.argv) >= 5 else None
    results = {path.name: score(path/'room.glb', holdouts/path.name/'holdout.f32',
                                fixtures/path.name/'holdout' if fixtures else None, len(sys.argv) == 6)
               for path in sorted(rooms.iterdir()) if path.is_dir()}
    output.write_text(json.dumps(results, indent=2))
    print(len(results), "rooms")
