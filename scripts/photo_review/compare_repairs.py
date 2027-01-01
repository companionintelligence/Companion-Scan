"""Measure coverage on the original cameras and original review regions.

    python scripts/photo_review/compare_repairs.py BEFORE AFTER mesh-check-photos.json fixed.json

BEFORE and AFTER are the export directories containing each scene's scan.glb.
The comparison uses the simulated perspective cameras, independent of matching,
WebGL, lighting and any viewer background. It measures missing triangle support
along those rays, not depth accuracy or the correctness of hidden surfaces.
"""
import argparse
import json
from pathlib import Path

import numpy as np

if __package__:
    from .audit_mesh import CAMERAS, CATALOG, WIDTH, HEIGHT, project, read_shell
else:
    from audit_mesh import CAMERAS, CATALOG, WIDTH, HEIGHT, project, read_shell


COLS, ROWS = 512, 256
STRIDE = COLS + 1
MAX_JUMP = .12
MAX_RELATIVE = .06


def require(ok, message):
    if not ok:
        raise ValueError(message)


def check_support(vertices, original, triangles, corners):
    # A flat patch at an arbitrary depth could otherwise hide a gap. Each
    # added face must touch the measured side and each depth must be one of
    # the supported samples from its own cut half-cell.
    supported = np.bincount(original.ravel(), minlength=len(vertices)) > 0
    require(supported[triangles].any(axis=1).all(), 'Patch has no original support')
    radii = np.linalg.norm(vertices.astype(float), axis=1)
    offsets = np.abs(radii[triangles][:, :, None]-radii[corners][:, None, :])
    errors = np.where(supported[corners][:, None, :], offsets, np.inf).min(axis=2)
    require((errors <= 1e-4).all(), 'Patch depth is unsupported in its original half-cell')
    return float(errors.max())


def check_patches(vertices, uv, original, triangles):
    """Independently check that each patch lies in one originally absent half-cell."""
    if not len(triangles):
        return dict(maxJumpM=0., maxRelativeJump=0., maxSourceErrorM=0., repairedHalfCells=0)
    ids = np.unique(triangles)
    xyz = vertices[ids].astype(float)
    unit = xyz / np.linalg.norm(xyz, axis=1, keepdims=True)
    yaw, pitch = ((uv[ids].astype(float)-.5)*[2*np.pi, np.pi]).T
    rays = np.column_stack((np.cos(pitch)*np.sin(yaw), np.sin(pitch), -np.cos(pitch)*np.cos(yaw)))
    # A short edge interpolated on a chord deviates slightly from the
    # spherical projection. Tolerate far less than one grid interval.
    limit = np.where(np.abs(pitch) > np.radians(80), .0003, .00014)
    require((np.linalg.norm(unit-rays, axis=1) <= limit).all(), 'Patch moved off its mapped ray')
    lengths = np.linalg.norm(vertices[triangles].astype(float), axis=2)
    jump, nearest = np.ptp(lengths, axis=1), lengths.min(axis=1)
    require((jump <= np.minimum(MAX_JUMP, nearest*MAX_RELATIVE)+1e-4).all(), 'Patch spans a depth jump')

    # In this shell the two half-cells are [a,c,b] and [c,d,b].
    # Work in angular grid coordinates to reject bridges over other cells,
    # including faces that cross the panorama seam or cover an existing face.
    tex = uv[triangles].astype(float)*[COLS, -ROWS]+[0, ROWS]
    cell = np.floor(tex.mean(axis=1)).astype(int)
    require(((cell >= 0) & (cell < [COLS, ROWS])).all(), 'Outside grid')
    require(((cell[:, 1] > 0) & (cell[:, 1] < ROWS-1)).all(), 'Repair at a grid pole')
    local = tex - cell[:, None]
    require(((local >= -.002) & (local <= 1.002)).all(), 'Patch spans multiple grid cells')
    total = local.sum(axis=2)
    second = total.mean(axis=1) > 1
    require(np.where(second, total.min(axis=1) >= .998, total.max(axis=1) <= 1.002).all(),
            'Patch crosses the cut diagonal')
    a, b = (local[:, 1]-local[:, 0]).T
    c, d = (local[:, 2]-local[:, 0]).T
    area2 = b*c-a*d
    require((area2 > 0).all(), 'Degenerate or reversed patch')
    # Both windings start with the left vertex. The second half starts on
    # the following row. Key by top-left index and which half was cut.
    original_second = original[:, 1] == original[:, 0]+1
    kept = (original[:, 0].astype(int)-original_second*STRIDE)*2 + original_second
    base = cell[:, 1]*STRIDE+cell[:, 0]
    keys = base*2 + second
    require(not np.isin(keys, kept).any(), 'Patch overlays original triangles')
    require((np.bincount(keys, weights=area2) <= 1.002).all(), 'Excess area inside a cut triangle')
    corners = base[:, None] + np.where(second[:, None], [STRIDE, STRIDE+1, 1], [0, STRIDE, 1])
    return dict(maxJumpM=float(jump.max()), maxRelativeJump=float((jump/nearest).max()),
                maxSourceErrorM=check_support(vertices, original, triangles, corners),
                repairedHalfCells=len(np.unique(keys)))


def validate(before, after, restored=False):
    xyz0, faces0, sha0, uv0 = before
    xyz, faces, sha, uv = after
    require(len(xyz0) == STRIDE*(ROWS+1), 'Use the original unmodified grid as the baseline')
    for name, old, new in [('positions', xyz0, xyz), ('UVs', uv0, uv), ('indices', faces0, faces)]:
        require(old.tobytes() == new[:len(old)].tobytes(), f'Original {name} changed')
        if restored:
            require(len(new) == len(old), f'Extra {name} after undo')
    added = faces[len(faces0):]
    require(len(np.unique(added[added >= len(xyz0)])) == len(xyz)-len(xyz0), 'Unreferenced repair vertices')
    return dict(beforeSha256=sha0, afterSha256=sha, originalVertices=len(xyz0),
                originalTriangles=len(faces0), addedVertices=len(xyz)-len(xyz0), addedTriangles=len(added),
                **check_patches(xyz, uv, faces0, added))


def metrics(pixels, before, after, healed, regressed):
    require(pixels > 0 and before - healed + regressed == after, 'Invalid coverage counts')
    return dict(pixels=pixels, beforeMissing=before, afterMissing=after, healed=healed, regressed=regressed,
                beforePct=round(100*before/pixels, 6), afterPct=round(100*after/pixels, 6),
                reductionPct=round(100*(before-after)/before, 6) if before else None)


def count(before, after):
    return metrics(before.size, int(before.sum()), int(after.sum()),
                   int((before & ~after).sum()), int((~before & after).sum()))


def combine(parts):
    return metrics(*(sum(row[key] for row in parts)
                     for key in ('pixels', 'beforeMissing', 'afterMissing', 'healed', 'regressed')))


def measure(before, after, yaw, issue, frame, width, height):
    heading, hfov = CAMERAS[frame]
    focal = width/2 / np.tan(np.radians(hfov/2))
    params = (yaw + heading, width, height, focal)
    missing = project(before[0], before[1], *params)[0] < 0
    # Project the complete second mesh independently so losses are
    # observable even if an earlier validation step changes.
    updated = project(after[0], after[1], *params)[0] < 0
    full = dict(frame=frame, heading=heading, hfov=hfov, **count(missing, updated))
    if frame != issue['frame']:
        return full, None
    frozen, = (m for m in issue['measurements'] if m['width'] == width and m['height'] == height)
    box = np.asarray(issue['box'])
    require(box.shape == (4,) and ((0 <= box) & (box <= 1)).all(), 'Invalid region')
    bounds = np.floor(box*[width, height, width, height]+.5).astype(int).tolist()
    require(frozen['pixelBox'] == bounds, 'Review box changed')
    x, y, u, v = bounds
    patch = count(missing[y:v, x:u], updated[y:v, x:u])
    require(patch['beforeMissing'] == frozen['gapPixels'] and patch['pixels'] == frozen['regionPixels'],
            'Original coverage does not match the review')
    return full, dict(width=width, height=height, pixelBox=bounds, **patch)


def compare_scene(scene, issue, before_root, after_root, top, restored):
    name = scene['name']
    before = read_shell(before_root/name/'scan.glb', scene, with_uv=True)
    require(before[2] == issue['glbSha256'], f'Wrong original scan for {name}')
    require(issue['sceneYaw'] == scene['yaw'] and
            CAMERAS[issue['frame']] == (issue['heading'], issue['hfov']), f'Camera changed for {name}')
    after = read_shell(after_root/name/'scan.glb', scene, with_uv=True)
    geometry = validate(before, after, restored)
    views = []
    region = None
    for frame in CAMERAS:
        full, patch = measure(before, after, scene['yaw'], issue, frame, 640, 480)
        views.append(full)
        if patch:
            region = patch
    row = dict(scene=name, title=scene['title'], frame=issue['frame'], box=issue['box'], region=region,
               full=combine(views), views=views, geometry=geometry)
    if top:
        _, row['region960'] = measure(before, after, scene['yaw'], issue, issue['frame'], WIDTH, HEIGHT)
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('before', type=Path)
    parser.add_argument('after', type=Path)
    parser.add_argument('baseline', type=Path, help='Original audit_mesh.py --photos report')
    parser.add_argument('output', type=Path)
    parser.add_argument('--restored', action='store_true', help='Require exact original geometry after undo')
    args = parser.parse_args()
    catalog = {s['name']: s for s in json.loads(CATALOG.read_text())}
    fixed = json.loads(args.baseline.read_text())
    issues = fixed['scenes']
    require(len(issues) == len(catalog) and {s['scene'] for s in issues} == set(catalog),
            'Expected one original region per environment')
    require(len(issues) >= 3 and fixed['top'] == issues[:3], 'Expected three fixed priority regions')
    scenes = []
    for i, issue in enumerate(issues):
        scene = catalog[issue['scene']]
        row = compare_scene(scene, issue, args.before, args.after, i < 3, args.restored)
        scenes.append(row)
        region = row['region']
        print(scene['name'], 'ROI', region['beforeMissing'], '->', region['afterMissing'],
              'all views', row['full']['beforeMissing'], '->', row['full']['afterMissing'], flush=True)
    report = dict(note='Missing triangle support in fixed original camera rays. Counts include overlapping views. '
                       'Recovery of visible coverage does not establish metric or hidden-surface accuracy.',
                  width=640, height=480, viewCount=len(scenes)*len(CAMERAS),
                  overall=combine([s['full'] for s in scenes]),
                  topThree=combine([s['region'] for s in scenes[:3]]),
                  topThree960=combine([s['region960'] for s in scenes[:3]]),
                  top=scenes[:3], scenes=scenes)
    args.output.write_text(json.dumps(report, indent=2, allow_nan=False)+'\n')
    if not args.restored:
        require(all(s[k]['afterMissing'] < s[k]['beforeMissing'] for s in scenes[:3]
                    for k in ('region', 'region960')), 'A priority region did not improve at both resolutions')
        require(report['overall']['regressed'] == 0 and report['topThree960']['regressed'] == 0,
                'New gaps detected')


if __name__ == '__main__':
    main()
