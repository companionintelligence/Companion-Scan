"""Group visible triangles from locally reviewed image masks. No model downloads."""
import hashlib
import json
import struct

import cv2
import numpy as np

from .frames import _read
from .quality import render
from .scene import _glb, require, MAX_NODES, MAX_TRIANGLES, MAX_TEXTURE


FIXED = {'Upper cabinets', 'Lower cabinets', 'Countertop', 'Island', 'Sink',
         'Dishwasher', 'Range', 'Oven', 'Microwave', 'Refrigerator'}
PORTABLE = {'Toaster oven', 'Pan', 'Chair', 'Stool', 'Table', 'Sofa', 'Lamp', 'Other furniture'}
PORTABLE.update({'Blender', 'Coffee maker', 'Plate', 'Bowl', 'Basket', 'Bin', 'Kettle'})
MAX_BYTES = 18 * 1024 * 1024
EDGE = 960


def _read_file(path, limit):
    require(not path.is_symlink() and path.is_file() and path.stat().st_size <= limit,
            'Choose a regular local file within the size limit.')
    with path.open('rb') as stream:
        data = stream.read(limit+1)
    require(0 < len(data) <= limit, 'Invalid file size.')
    return data


def _digest(raw):
    return hashlib.sha256(raw).hexdigest()


def _unpack(raw):
    magic, version, size, length, kind = struct.unpack_from('<4sIII4s', raw)
    require((magic, version, size, kind) == (b'glTF', 2, len(raw), b'JSON') and
            size <= MAX_BYTES and size % 4 == length % 4 == 0 and length <= 524288,
            'Expected a video-room GLB.')
    doc = json.loads(raw[20:20+length])
    data = memoryview(raw)[28+length:]
    require(struct.unpack_from('<I4s', raw, 20+length) == (len(data), b'BIN\0') and
            doc['buffers'] == [{'byteLength': len(data)}], 'Missing embedded geometry.')
    return doc, data


def load(raw):
    """Read the bounded, nonindexed output of the local writer. Never resolve URIs."""
    doc, data = _unpack(raw)
    nodes = doc['nodes']
    count = len(nodes)
    scene, = doc['scenes']
    extra = scene['extras']
    require(0 < count <= MAX_NODES and doc['asset'] == dict(generator='Companion Scan', version='2.0')
            and doc['scene'] == 0 and scene['nodes'] == list(range(count))
            and extra['schema'] == 'companion.video-room.v1' and extra['measured'] is False
            and len(doc['meshes']) == count and len(doc['bufferViews']) == count*2+1
            and len(doc['accessors']) == count*2
            and doc['images'] == [dict(bufferView=2*count, mimeType='image/png')],
            'Expected a local video-room v1 proposal.')
    cursor = 0

    def attribute(i, n, width):
        nonlocal cursor
        info = doc['accessors'][i]
        size = n*width*4
        require(info['bufferView'] == i and info['componentType'] == 5126 and info['count'] == n
                and info['byteOffset'] == 0 and info['type'] == f'VEC{width}'
                and doc['bufferViews'][i] == dict(buffer=0, byteOffset=cursor, byteLength=size, target=34962)
                and cursor+size <= len(data), 'Invalid mesh attribute.')
        cursor += size
        return np.frombuffer(data[cursor-size:cursor], '<f4').reshape(-1, 3, width)

    points, texels, names, source = [], [], [], []
    total = 0
    for i, node in enumerate(nodes):
        kind = node['extras']['kind']
        name = node['extras']['id']
        require(type(name) is str, 'Expected a node identifier.')
        prefix, suffix = name.split('-')
        require(kind in ('surface', 'component') and prefix == kind and suffix.isdigit()
                and 0 < int(suffix) < 1000 and name not in names
                and node['extras']['editable'] is (kind == 'component')
                and set(node) == {'name', 'mesh', 'translation', 'extras'} and node['mesh'] == i
                and doc['meshes'][i] == dict(primitives=[dict(material=0, mode=4, attributes={
                    'POSITION': i*2, 'TEXCOORD_0': i*2+1})]), 'Invalid node.')
        n = doc['accessors'][2*i]['count']
        require(type(n) is int and n > 0 and n % 3 == 0 and total+n <= 3*MAX_TRIANGLES,
                'Invalid triangle count.')
        total += n
        pivot = np.asarray(node['translation'], dtype=float)
        require(pivot.shape == (3,), 'Invalid pivot.')
        points.append(attribute(2*i, n, 3)+pivot)
        texels.append(attribute(2*i+1, n, 2))
        names.append(name)
        source.append(np.full(n//3, i))
    xyz, uv = np.concatenate(points), np.concatenate(texels)
    require(np.all(np.abs(xyz) < 5000) and np.all((uv >= 0) & (uv <= 1)), 'Invalid mesh values.')
    image = doc['bufferViews'][-1]
    length = image['byteLength']
    require(type(length) is int and 57 <= length <= 14*1024**2
            and image == dict(buffer=0, byteOffset=cursor, byteLength=length)
            and len(data) == cursor+length+(-length % 4), 'Invalid texture size.')
    png = bytes(data[cursor:cursor+length])
    require(png[:16] == b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR'
            and all(0 < n <= MAX_TEXTURE for n in struct.unpack_from('>II', png, 16))
            and png[24:29] == bytes([8, 2, 0, 0, 0]), 'Expected a bounded RGB texture.')
    pos = 33
    while png[pos+4:pos+8] == b'IDAT':
        pos += 12+struct.unpack_from('>I', png, pos)[0]
    require(pos > 33 and png[pos:] == b'\x00\x00\x00\x00IEND\xaeB\x60\x82',
            'Unexpected data in the texture.')
    atlas = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_COLOR)
    require(atlas is not None, 'Unreadable texture.')
    return (xyz, uv, np.concatenate(source), names, atlas), extra['view'], png


def camera(view):
    require(isinstance(view, dict) and set(view) == {'eye', 'up', 'target', 'aspect', 'fov'} and
            1 <= view['fov'] <= 175 and .05 <= view['aspect'] <= 20, 'Invalid camera.')
    eye, up, target = np.asarray([view[k] for k in ('eye', 'up', 'target')], float)
    z = target-eye
    require(eye.shape == (3,) and np.max(np.abs([eye, target])) <= 10000 and
            np.linalg.norm(z) > 1e-6 and abs(np.linalg.norm(up)-1) < .001,
            'Invalid reference axes.')
    z /= np.linalg.norm(z)
    require(abs(z @ up) < .001, 'Invalid reference direction.')
    x = np.cross(z, up)
    x /= np.linalg.norm(x)
    rotation = np.stack([x, np.cross(z, x), z])
    aspect = view['aspect']
    h, w = round(EDGE/max(1, aspect)), round(EDGE*min(1, aspect))
    f = h/2/np.tan(np.radians(view['fov']/2))
    return dict(R=rotation, t=-rotation @ eye, K=np.array([[f, 0, w/2], [0, f, h/2], [0, 0, 1]])), (w, h)


def raster(mesh, pose, size):
    return render((mesh[0], mesh[1], np.arange(len(mesh[0])), None, mesh[-1]), pose, *size, EDGE)


def anchors(mesh, pose, rasterized):
    """Lift SIFT keypoints to the nearest textured triangle, never across a hole."""
    rgb, owner = rasterized
    mask = cv2.erode((owner >= 0).astype(np.uint8), np.ones((5, 5), np.uint8))
    gray = cv2.cvtColor(rgb, cv2.COLOR_BGR2GRAY)
    kp, des = cv2.SIFT_create(nfeatures=5000, contrastThreshold=.012).detectAndCompute(gray, mask)
    require(len(kp) >= 20, 'Not enough texture for registration.')
    xy = np.array([p.pt for p in kp])
    idx = owner[tuple(np.rint(xy).astype(int).T[::-1])]
    rays = np.c_[xy, np.ones(len(xy))] @ np.linalg.inv(pose['K']).T @ pose['R']
    eye = -pose['R'].T @ pose['t']
    a, b, c = mesh[0][idx].transpose(1, 0, 2)
    normal = np.cross(b-a, c-a)
    denom = (rays*normal).sum(1)
    depth = np.divide(((a-eye)*normal).sum(1), denom, out=np.zeros(len(xy)), where=np.abs(denom)>1e-10)
    ok = (depth > 0) & (idx >= 0)
    return eye+rays[ok]*depth[ok, None], des[ok]


def locate(reference, image, intrinsics):
    xyz, desc = reference
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    kp, des = cv2.SIFT_create(nfeatures=5000, contrastThreshold=.012).detectAndCompute(gray, None)
    if len(kp) < 20 or len(xyz) < 20:
        return None
    pairs = cv2.BFMatcher().knnMatch(desc, des, k=2)
    good = sorted((a for a, b in pairs if a.distance < .78*b.distance), key=lambda a: a.distance)
    unique = {}
    for match in good:
        unique.setdefault(match.trainIdx, match.queryIdx)
    if len(unique) < 20:
        return None
    points = xyz[list(unique.values())]
    hits = np.asarray([kp[i].pt for i in unique])
    success, r, t, ids = cv2.solvePnPRansac(points, hits, intrinsics, None, iterationsCount=1500,
                                            confidence=.999, reprojectionError=4.)
    if not success or len(ids) < max(20, .35*len(points)):
        return None
    xyz, uv = points[ids.ravel()], hits[ids.ravel()]
    if cv2.contourArea(cv2.convexHull(uv.astype(np.float32))) < .055*gray.size:
        return None
    r, t = cv2.solvePnPRefineLM(xyz, uv, intrinsics, None, r, t)
    R = cv2.Rodrigues(r)[0]
    residual = np.linalg.norm(cv2.projectPoints(xyz, r, t, intrinsics, None)[0][:, 0]-uv, axis=1)
    if not np.all(xyz @ R[2]+t[2] > 0) or not np.median(residual) < 2:
        return None
    return dict(R=R, t=t.ravel(), K=intrinsics), len(ids)


def read_seeds(doc, files):
    """One reviewed mask per item and frame, with explicit image identity."""
    parts = doc['parts']
    require(doc['schema'] == 'companion.room-seeds.v1' and isinstance(parts, list)
            and 0 < len(parts) <= 32, 'Expected one to 32 local item masks.')
    views = {}
    for index, part in enumerate(parts):
        label = part['label']
        require(label in FIXED | PORTABLE and type(part['editable']) is bool
                and (not part['editable'] or label in PORTABLE),
                'Only portable items can be proposed as editable.')
        require(isinstance(part['masks'], list) and 2 <= len(part['masks']) <= 16,
                'Outline each item in two to sixteen different keyframes.')
        for mask in part['masks']:
            frame, digest = mask['frame'], mask['sha256']
            require(type(frame) is int and 0 <= frame < len(files), 'Frame outside the source sequence.')
            old, items = views.setdefault(frame, (digest, {}))
            require(len(views) <= 16 and type(digest) is str and old == digest
                    and len(digest) == 64 and all(c in '0123456789abcdef' for c in digest)
                    and index not in items, 'Invalid or duplicate keyframe mask.')
            paths = mask['outlines']
            require(isinstance(paths, list) and 0 < len(paths) <= 16, 'Invalid outline count.')
            polygons = []
            for path in paths:
                require(isinstance(path, list) and 3 <= len(path) <= 256, 'Invalid polygon length.')
                coords = np.asarray(path)
                require(coords.dtype.kind in 'fiu' and coords.shape == (len(path), 2)
                        and np.all((coords >= 0) & (coords <= 1)),
                        'Use normalized coordinates from 0 to 1.')
                polygons.append(coords)
            items[index] = polygons
    require(len({digest for digest, _ in views.values()}) == len(views),
            'Repeating the same image cannot confirm a label.')
    return parts, views


def projected_votes(owner, masks, count):
    """One vote per face per camera. Overlaps and unobserved triangles abstain."""
    h, w = owner.shape
    labels = np.zeros((h, w), np.int16)
    for index, polygons in masks.items():
        area = np.zeros_like(labels, np.uint8)
        for vertices in polygons:
            coords = np.rint(vertices * [w-1, h-1]).astype(np.int32)
            cv2.fillPoly(area, [coords], 1)
        inside = area > 0
        labels[inside] = np.where(labels[inside] == 0, index+1, -1)
    valid = owner >= 0
    ids = owner[valid]
    sizes = np.bincount(ids, minlength=count)
    result = np.zeros(count, dtype=np.int16)
    evidence = labels[valid]
    for idx in masks:
        hits = np.bincount(ids[evidence == idx+1], minlength=count)
        result[(hits >= 3) & (hits >= .65*sizes)] = idx+1
    return result


def consensus(xyz, poses, votes):
    """Require disjoint camera rays and no contradictory visible label."""
    best = np.max(votes, axis=0)
    conflict = ((votes > 0) & (votes != best)).any(axis=0)
    points = xyz.mean(1)
    rays = []
    for pose in poses:
        ray = points + pose['R'].T @ pose['t']
        rays.append(ray / np.maximum(1.e-12, np.linalg.norm(ray, axis=1, keepdims=True)))
    supported = np.zeros(len(xyz), dtype=bool)
    for i, first in enumerate(rays):
        for j in range(i):
            supported |= ((votes[i] > 0) & (votes[j] == votes[i])
                          & ((first*rays[j]).sum(1) < np.cos(np.radians(1.))))
    return np.where(supported & ~conflict, best, 0)


class TooManyParts(ValueError):
    """The proposed partition does not fit the editor's node budget."""


def group(mesh, parts, votes, poses):
    """Partition triangles, preserving all unassigned geometry and original locks."""
    xyz, uv, source, names, _ = mesh
    labels = consensus(xyz, poses, votes)
    entries, info = [], []
    counts = dict(surface=0, component=0)
    locked = {i for i, key in enumerate(names) if key.startswith('surface-')}
    protected = locked.copy()
    assigned = 0
    for i, part in enumerate(parts):
        code = i+1
        ids = np.flatnonzero(labels == code)
        if len(ids) < 3:
            labels[ids] = 0
            continue
        sources = np.unique(source[ids])
        # A mixed selection keeps the most restrictive status. Never turn
        # an original wall or a reviewed built-in into a movable piece.
        editable = part['label'] in PORTABLE and part['editable'] and locked.isdisjoint(sources)
        kind = 'component' if editable else 'surface'
        if not editable:
            protected.update(sources)
        entries.append((kind, xyz[ids], uv[ids]))
        counts[kind] += 1
        assigned += len(ids)
        info.append(dict(key=f'part-{code}', id=f'{kind}-{counts[kind]}', label=part['label'],
                         editable=editable, triangles=len(ids),
                         views=int((votes[:, ids] == code).any(1).sum()),
                         sourceIds=[names[k] for k in sources]))
    require(info, 'No items confirmed by multiple views. Review the outlines and camera overlap.')
    for i in range(len(names)):
        ids = np.flatnonzero((source == i) & (labels == 0))
        if len(ids):
            entries.append(('surface' if i in protected else 'component', xyz[ids], uv[ids]))
    if len(entries) > MAX_NODES:
        raise TooManyParts('Too many parts. Reduce the number of outlines.')
    return entries, info, dict(registeredViews=len(poses), labeledTriangles=assigned,
                               unassignedTriangles=len(xyz)-assigned)


def segment(raw, files, seeds):
    mesh, view, _ = load(raw)
    pose, size = camera(view)
    parts, views = read_seeds(seeds, files)
    reference = anchors(mesh, pose, raster(mesh, pose, size))
    votes, poses = [], []
    for frame, (digest, masks) in sorted(views.items()):
        path = files[frame]
        require(_digest(_read_file(path, 32*1024**2)) == digest,
                'The reviewed masks belong to different photos.')
        image = _read(path)
        require(abs(image.shape[1]/image.shape[0] / view['aspect']-1) < .01,
                'Wrong photo aspect. Use the original keyframes.')
        fit = locate(reference, cv2.resize(image, size, interpolation=cv2.INTER_AREA), pose['K'])
        if fit is None:
            continue
        poses.append(fit[0])
        owner = raster(mesh, fit[0], size)[1]
        votes.append(projected_votes(owner, masks, len(mesh[0])))
    require(len(poses) >= 2, 'Could not register two different camera views.')
    entries, info, diagnostics = group(mesh, parts, np.asarray(votes), poses)
    output = _glb(entries, mesh[-1], view)
    require(len(output) <= MAX_BYTES, 'Room too large for the editor.')
    diagnostics.update(reviewedViews=len(views), unconfirmedItems=len(parts)-len(info))
    report = dict(schema='companion.room-segments.v1', measured=False, modelSha256=_digest(output),
                  segments=info, diagnostics=diagnostics)
    return output, report
