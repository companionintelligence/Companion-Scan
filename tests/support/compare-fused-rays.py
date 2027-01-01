"""Guard every measured ray in both horizontal simulator rings.

Run with the Open3D worker Python. Pass the before and after fused directories,
the RGB-D fixtures and an output JSON path. Complements compare-depth-coverage.mjs
for the rendered depth maps. No aggregate gain can cancel a lost hit.
"""
import argparse
import json
from pathlib import Path
import runpy

import numpy as np
import open3d as o3d

scorer = runpy.run_path(str(Path(__file__).with_name('score-fused-depth.py')))
ROOMS = ('Bedroom', 'Corridor', 'Furniture-filledRoom', 'GameRoom', 'High-ceilingRoom',
         'L-shapeRoom', 'LivingRoom', 'Office', 'TrapezoidalRoom')


def compare(before, after, reference):
    if not before.shape == after.shape == reference.shape or not reference.size:
        raise ValueError('Missing or mismatched reference rays')
    seen, kept = np.isfinite(before), np.isfinite(after)
    old_error, new_error = np.abs(before - reference), np.abs(after - reference)
    bad, now_bad = seen & (old_error > .10), kept & (new_error > .10)
    good, now_good = seen & (old_error <= .05), kept & (new_error <= .05)
    return dict(measured=reference.size, beforeHits=int(seen.sum()), afterHits=int(kept.sum()),
                lost=int((seen & ~kept).sum()), gained=int((kept & ~seen).sum()),
                beforeOver10cm=int(bad.sum()), afterOver10cm=int(now_bad.sum()),
                fixed=int((bad & kept & ~now_bad).sum()), newErrors=int((now_bad & ~bad).sum()),
                beforeClose=int(good.sum()), afterClose=int(now_good.sum()),
                lostClose=int((good & ~now_good).sum()))


def scene(path):
    _, vertices, faces = scorer['layers'](path / 'room.glb')
    mesh = o3d.t.geometry.RaycastingScene(nthreads=2)
    mesh.add_triangles(o3d.core.Tensor(vertices), o3d.core.Tensor(faces))
    return mesh


def check_room(before, after, fixtures):
    original, candidate = scene(before), scene(after)
    views = []
    for ring in ('holdout', 'second'):
        def check(index, rays, reference, baseline):
            current = candidate.cast_rays(o3d.core.Tensor(rays), nthreads=2)['t_hit'].numpy()
            views.append(dict(view=f'{ring}-{index}', **compare(baseline, current, reference)))
        scorer['first_hit'](original, fixtures / ring, on_view=check)
    if len(views) != 36:
        raise ValueError(f'{fixtures.name} has a view with no measured samples')
    return views


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('before', 'after', 'fixtures', 'output'):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    results = {key: check_room(args.before / key, args.after / key, args.fixtures / key) for key in ROOMS}
    args.output.write_text(json.dumps(results, indent=2) + '\n')
    regressions = [(key, v['view']) for key, views in results.items() for v in views
                   if v['lost'] or v['newErrors'] or v['lostClose']]
    if regressions:
        raise SystemExit(f'Lost hits, newly large errors or lost close hits in {regressions}')
    print(f'Checked {sum(map(len, results.values()))} horizontal views in {len(results)} rooms')


if __name__ == '__main__':
    main()
