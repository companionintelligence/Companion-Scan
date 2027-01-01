"""Audit exported simulation shells from their original 0.jpg cameras.

Run with the exports directory and a JSON output path. Optionally pass
--photos <summary.json> to verify check-photos.mjs regions. The independent CPU
rasterizer ignores the simulator's decorative background sphere, labels and
floor plane. Only indexed triangles contribute surface coverage. No repair
is applied, and a gap at an occlusion boundary can be intentional.
"""
import argparse
import hashlib
import json
from pathlib import Path
import struct

import cv2
import numpy as np


WIDTH, HEIGHT = 960, 720
# Original heading offsets and horizontal FoVs from recognition/views.py.
CAMERAS = {'0.jpg': (0, 90), '1.jpg': (-16, 80), '2.jpg': (16, 80)}
CATALOG = Path(__file__).resolve().parents[2] / 'public/simulation/environments.json'


def read_shell(path, scene, *, with_uv=False):
    """Read only the indexed, world-space HDRI primitive written by Scan."""
    data = path.read_bytes()
    magic, version, size, length, kind = struct.unpack_from('<4sIII4s', data)
    if (magic, version, size, kind) != (b'glTF', 2, len(data), b'JSON'):
        raise ValueError(f'Invalid GLB: {path}')
    doc = json.loads(data[20:20+length])
    binary = memoryview(data)[28+length:]
    if struct.unpack_from('<I4s', data, 20+length) != (len(binary), b'BIN\0'):
        raise ValueError('Missing binary chunk')
    source = doc['scenes'][doc['scene']]['extras']['simulation']
    for key in ('yaw', 'gridSha256'):
        if source[key] != scene[key]:
            raise ValueError(f'Simulation {key} mismatch')
    if source['environment'] != scene['name']:
        raise ValueError('Wrong environment')
    index, = (i for i, n in enumerate(doc['nodes']) if n.get('extras', {}).get('meshId') == 'simulated-hdri')
    # The simulation writes positions directly in the scan frame. A transformed,
    # instanced or detached primitive would require a different projection.
    seen = set()
    i = index
    while True:
        if i in seen or {'translation', 'rotation', 'matrix', 'scale'}.intersection(doc['nodes'][i]):
            raise ValueError('Expected world-space mesh')
        seen.add(i)
        if i in doc['scenes'][doc['scene']]['nodes']:
            break
        i, = (j for j, n in enumerate(doc['nodes']) if i in n.get('children', []))
    node = doc['nodes'][index]
    primitive, = doc['meshes'][node['mesh']]['primitives']
    if primitive.get('mode', 4) != 4:
        raise ValueError('Expected triangles')

    def accessor(index, typ, component, dtype, channels):
        a = doc['accessors'][index]
        view = doc['bufferViews'][a['bufferView']]
        if (a['type'] != typ or a['componentType'] != component or 'sparse' in a
                or view['buffer'] != 0 or view.get('byteStride', 4*channels) != 4*channels):
            raise ValueError('Unexpected simulation accessor')
        start = view.get('byteOffset', 0)
        end = start + view['byteLength']
        offset = a.get('byteOffset', 0)
        count = a['count'] * channels
        if not (0 <= start < end <= len(binary) and count > 0 and
                0 <= offset <= view['byteLength'] - 4*count):
            raise ValueError('Invalid simulation buffer bounds')
        return np.frombuffer(binary[start:end], dtype, count, offset)

    xyz = accessor(primitive['attributes']['POSITION'], 'VEC3', 5126, '<f4', 3).reshape(-1, 3)
    faces = accessor(primitive['indices'], 'SCALAR', 5125, '<u4', 1).reshape(-1, 3)
    # Repairs can append vertices and triangles. Validate every referenced
    # buffer before indexing it, including the additional texture coordinates.
    uv = accessor(primitive['attributes']['TEXCOORD_0'], 'VEC2', 5126, '<f4', 2).reshape(-1, 2)
    if (len(xyz) < 513*257 or not np.isfinite(xyz).all() or not len(faces)
            or faces.max() >= len(xyz) or not np.all(np.linalg.norm(xyz, axis=1) > 0)
            or len(uv) != len(xyz) or not ((uv >= 0) & (uv <= 1)).all()):
        raise ValueError('Invalid simulation shell')
    result = xyz, faces, hashlib.sha256(data).hexdigest()
    return (*result, uv) if with_uv else result


def project(xyz, faces, yaw, width=WIDTH, height=HEIGHT, focal=WIDTH/2):
    # Same pinhole as recognition/views.py, converting glTF -Z to camera +Z.
    x, y, z = xyz.astype(float).T
    c, s = np.cos(np.radians(yaw)), np.sin(np.radians(yaw))
    depth = x*s - z*c
    uv = np.column_stack((x*c + z*s, -y)) * (focal/np.maximum(depth, 1e-6))[:, None]
    uv += [width/2 - .5, height/2 - .5]
    # On the radial 512x256 shell every adjacent pair differs by < 1 degree.
    # Triangles crossing the camera plane are far outside this 90-degree view.
    ids = np.flatnonzero((depth[faces] > 0).all(axis=1))
    triangles = uv[faces[ids]]
    lo, hi = triangles.min(axis=1), triangles.max(axis=1)
    keep = (lo[:, 0] < width) & (hi[:, 0] >= 0) & (lo[:, 1] < height) & (hi[:, 1] >= 0)
    ids = ids[keep]
    lo = np.maximum(0, np.ceil(lo[keep])).astype(int)
    hi = np.minimum([width-1, height-1], np.floor(hi[keep])).astype(int)
    # Sample pixel centres. The shell is single-valued along rays from origin.
    # The face ID lets us inspect a real adjacent vertex instead of assigning
    # a fictitious depth to a gap.
    image = np.full((height, width), -1, dtype=np.int32)
    for start in range(0, len(ids), 1024):
        batch = slice(start, start+1024)
        w, h = (hi[batch] - lo[batch] + 1).max(axis=0)
        if max(w, h) > 64:
            raise ValueError('Triangle does not match the simulation grid')
        dy, dx = np.mgrid[:h, :w]
        px = lo[batch, 0, None] + dx.ravel()
        py = lo[batch, 1, None] + dy.ravel()
        inside = (px <= hi[batch, 0, None]) & (py <= hi[batch, 1, None])
        tri = uv[faces[ids[batch]]]
        for i in range(3):
            ax, ay = tri[:, i].T[:, :, None]
            bx, by = tri[:, (i+1) % 3].T[:, :, None]
            inside &= (px-ax)*(by-ay) >= (py-ay)*(bx-ax) - 1e-8
        rows, _ = inside.nonzero()
        image[py[inside], px[inside]] = ids[batch][rows]
    return image, uv


def largest(mask, kind, scene, image, uv, xyz, faces, jumps, minimum):
    height, width = image.shape
    n, labels, stats, centres = cv2.connectedComponentsWithStats(mask.astype('uint8'), connectivity=8)
    if n < 2:
        return None
    i = 1 + np.argmax(stats[1:, cv2.CC_STAT_AREA])
    x, y, w, h, pixels = map(int, stats[i])
    if pixels < minimum:
        return None
    patch = labels == i
    if kind == 'coverage':
        patch = cv2.dilate(patch.astype('uint8'), None).astype(bool) & (image >= 0)
    indices = np.unique(image[patch])
    if not len(indices):
        raise ValueError('No adjacent triangle to inspect')
    vertices = np.unique(faces[indices])
    anchor = vertices[np.argmin(np.linalg.norm(uv[vertices]-centres[i], axis=1))]
    yy, xx = np.where(labels == i)
    sample = np.argmin(np.hypot(xx-uv[anchor, 0], yy-uv[anchor, 1]))
    a, b, c = xyz[anchor].astype(float)
    yaw = float(np.degrees(np.arctan2(a, -c)) % 360)
    pitch = float(np.degrees(np.arctan2(b, np.hypot(a, c))))
    return dict(pixel=[int(xx[sample]), int(yy[sample])], scene=scene['name'], title=scene['title'], kind=kind,
                score=round(pixels/(width*height), 8), pixels=pixels,
                box0=[round(v, 6) for v in (x/width, y/height, (x+w)/width, (y+h)/height)],
                point=[round(float(v), 5) for v in xyz[anchor]], vertex=int(anchor),
                yaw=round(yaw, 3), relativeYaw=round((yaw-scene['yaw']+180) % 360 - 180, 3),
                pitch=round(pitch, 3), inspectedTriangles=len(indices),
                maxRangeJumpM=round(float(jumps[indices].max()), 4),
                proposal='rescan-boundary' if kind == 'coverage' else 'inspect-depth-edge')


def audit(path, scene, options):
    xyz, faces, digest = read_shell(path, scene)
    radii = np.linalg.norm(xyz, axis=1)[faces]
    jump = np.ptp(radii, axis=1)
    steep = (jump >= options.jump_m) & (jump >= options.relative_jump * radii.min(axis=1))
    image, uv = project(xyz, faces, scene['yaw'])
    missing = image < 0
    risk = ~missing & steep[image]
    candidates = []
    for mask, kind in ((missing, 'coverage'), (risk, 'depthJump')):
        issue = largest(mask, kind, scene, image, uv, xyz, faces, jump, options.min_pixels)
        if issue:
            candidates.append(issue)
    candidates.sort(key=lambda issue: -issue['pixels'])
    return dict(scene=scene['name'], yaw=scene['yaw'], glbSha256=digest, triangles=len(faces),
                depthJumpTriangles=int(steep.sum()), uncoveredPixels=int(missing.sum()),
                depthJumpPixels=int(risk.sum()), largestByKind=candidates,
                worst=candidates[0] if candidates else None)


def verify_photos(path, scene, issue):
    """Independently sample the original camera, with no estimated pose or warp."""
    xyz, faces, digest = read_shell(path, scene)
    jump = np.ptp(np.linalg.norm(xyz, axis=1)[faces], axis=1)
    heading, hfov = CAMERAS[issue['frame']]
    x, y, u, v = issue['box']
    if not (0 <= x < u <= 1 and 0 <= y < v <= 1):
        raise ValueError('Invalid photo region')
    measurements = []
    for width, height in ((WIDTH, HEIGHT), (640, 480)):
        focal = width/2 / np.tan(np.radians(hfov/2))
        image, uv = project(xyz, faces, scene['yaw']+heading, width, height, focal)
        scale = [width, height, width, height]
        box = np.floor(np.asarray(issue['box'])*scale + .5).astype(int)
        left, top, right, bottom = box
        region = np.zeros_like(image, dtype=bool)
        region[top:bottom, left:right] = True
        mask = region & (image < 0)
        n = int(region.sum())
        count = int(mask.sum())
        measured = dict(width=width, height=height, pixelBox=box.tolist(), gapPixels=count,
                        regionPixels=n, pct=round(100*count/n, 3))
        support = largest(mask, 'coverage', scene, image, uv, xyz, faces, jump, 1)
        if support:
            px, py = support['pixel']
            dx = (px+.5-width/2)/focal
            dy = (height/2-py-.5)/focal
            measured.update(largestPixels=support['pixels'], anchorVertex=support['vertex'],
                            anchorPosition=support['point'], anchorPixel=uv[support['vertex']].round(2).tolist(),
                            gapPixel=support['pixel'], gapRelativeYaw=round(float(heading+np.degrees(np.arctan(dx))), 3),
                            gapPitch=round(float(np.degrees(np.arctan2(dy, np.hypot(dx, 1)))), 3))
        measurements.append(measured)
    return dict(scene=scene['name'], title=scene['title'], frame=issue['frame'], box=issue['box'],
                glbSha256=digest, heading=heading, hfov=hfov, sceneYaw=scene['yaw'],
                score=issue['score'], measurements=measurements)


def photo_report(catalog, args):
    rows = json.loads(args.photos.read_text())
    by_name = {row['name']: row['issues'] for row in rows}
    if len(rows) != len(catalog) or set(by_name) != {s['name'] for s in catalog}:
        raise ValueError('Photo summary must contain each environment once')
    scenes = []
    for s in catalog:
        issues = [i for i in by_name[s['name']] if i['kind'] == 'coverage']
        if issues:
            best = max(issues, key=lambda issue: issue['score'])
            scenes.append(verify_photos(args.exports/s['name']/'scan.glb', s, best))
    scenes.sort(key=lambda item: -item['score'])
    return dict(note='Highest scoring coverage region per scene, independently projected with the true camera. Gap pixels lack triangle support. Anchors are nearby GLB vertices in estimated metres. Angles are degrees right and up from original scene yaw.',
                top=scenes[:3], scenes=scenes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('exports', type=Path)
    parser.add_argument('report', type=Path)
    parser.add_argument('--photos', type=Path, help='Verify coverage boxes from the photo replay summary')
    parser.add_argument('--jump-m', type=float, default=.40, help='Minimum estimated radial change per triangle')
    parser.add_argument('--relative-jump', type=float, default=.20, help='Change as fraction of near radius')
    parser.add_argument('--min-pixels', type=int, default=200, help='Minimum contiguous area for review')
    args = parser.parse_args()
    if not (0 < args.jump_m < np.inf and 0 < args.relative_jump < np.inf and args.min_pixels > 0):
        parser.error('Review thresholds must be positive and finite')
    catalog = json.loads(CATALOG.read_text())
    if args.photos:
        args.report.write_text(json.dumps(photo_report(catalog, args), indent=2, allow_nan=False) + '\n')
        return
    scenes = [audit(args.exports/s['name']/'scan.glb', s, args) for s in catalog]
    ranked = sorted((s['worst'] for s in scenes if s['worst']), key=lambda i: -i['pixels'])
    report = dict(
        camera=dict(frame='0.jpg', width=WIDTH, height=HEIGHT, horizontalFovDeg=90),
        thresholds=dict(jumpM=args.jump_m, relativeJump=args.relative_jump, minPixels=args.min_pixels),
        metric='Largest 8-connected patch per scene, ranked by pixel fraction of the primary view.',
        coordinates='Normalized xyxy box0. Point is an existing GLB vertex on or beside the patch, in estimated metres. Yaw right from -Z, pitch up and relativeYaw from original heading, in degrees.',
        coverage='No triangle at the pixel centre. Counts and jumps for inspection refer to adjacent faces. Occlusion cuts may be intentional. Rescan both sides before filling.',
        depthJump='Retained face with radial change meeting both thresholds. Inspect foreground separation before splitting. Steep surfaces may be valid.',
        top=ranked[:3], scenes=scenes)
    args.report.write_text(json.dumps(report, indent=2, allow_nan=False) + '\n')


if __name__ == '__main__':
    main()
