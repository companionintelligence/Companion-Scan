"""Recover visible surfaces from tracked points and keyframes, entirely locally.

A component is an independently movable *candidate*, not an object identity.
Input poses are world to OpenCV camera. World coordinates already use glTF
axes. Without a scale reference they have no metric interpretation.
"""
from dataclasses import dataclass
import json
from pathlib import Path
import struct

import cv2
import numpy as np
from scipy.spatial import cKDTree, Delaunay, QhullError
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components


# Shared with the local editor/import contract. No dynamic resolution or LOD
# setting may increase a GLB beyond these limits.
MAX_NODES = 128
MAX_TRIANGLES = 40_000
MAX_TEXTURE = 2048
# Plane distances and edge limits use fractions of the robust scene diagonal.
PLANE_TOLERANCE = 0.0085


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def _glb(parts, atlas, view):
    """Flat top-level nodes, one shared atlas. Positions relative to each pivot."""
    nodes, meshes, accessors, views = [], [], [], []
    data = bytearray()

    def append(raw, target=None):
        view = dict(buffer=0, byteOffset=len(data), byteLength=len(raw))
        if target:
            view['target'] = target
        views.append(view)
        data.extend(raw)
        data.extend(bytes(-len(data) % 4))
        return len(views) - 1

    def attribute(values, width):
        array = np.ascontiguousarray(values, dtype='<f4').reshape(-1, width)
        require(np.isfinite(array).all(), 'Unrepresentable mesh coordinates')
        info = dict(bufferView=append(array.tobytes(), 34962), byteOffset=0,
                    componentType=5126, count=len(array), type='VEC' + str(width))
        if width == 3:
            info.update(min=array.min(axis=0).tolist(), max=array.max(axis=0).tolist())
        accessors.append(info)
        return len(accessors) - 1

    counts = dict(surface=0, component=0)
    for kind, xyz, uv in parts:
        counts[kind] += 1
        name = f'{kind.title()} {counts[kind]}'
        xyz = xyz.reshape(-1, 3)
        pivot = (xyz.min(axis=0) + xyz.max(axis=0)) / 2
        # The base of the bounds stays in place when an editor changes yaw or size.
        pivot[1] = xyz[:, 1].min()
        attrs = dict(POSITION=attribute(xyz - pivot, 3), TEXCOORD_0=attribute(uv, 2))
        nodes.append(dict(name=name, mesh=len(meshes), translation=pivot.tolist(),
                          extras=dict(kind=kind, id=f'{kind}-{counts[kind]}',
                                      editable=kind == 'component')))
        meshes.append(dict(primitives=[dict(attributes=attrs, material=0, mode=4)]))

    ok, png = cv2.imencode('.png', atlas, [cv2.IMWRITE_PNG_COMPRESSION, 4])
    require(ok, 'Could not encode surface texture')
    image = dict(bufferView=append(png.tobytes()), mimeType='image/png')
    material = dict(doubleSided=True, extensions={'KHR_materials_unlit': {}},
                    pbrMetallicRoughness=dict(baseColorTexture=dict(index=0),
                                              metallicFactor=0, roughnessFactor=1))
    scene = dict(nodes=list(range(len(nodes))),
                 extras=dict(schema='companion.video-room.v1', measured=False, view=view))
    document = dict(
        asset=dict(generator='Companion Scan', version='2.0'), scene=0, scenes=[scene],
        nodes=nodes, meshes=meshes, materials=[material], extensionsUsed=['KHR_materials_unlit'],
        textures=[dict(sampler=0, source=0)],
        samplers=[dict(magFilter=9729, minFilter=9729, wrapS=33071, wrapT=33071)],
        images=[image], buffers=[dict(byteLength=len(data))], bufferViews=views, accessors=accessors,
    )
    header = json.dumps(document, allow_nan=False, separators=(',', ':')).encode('ascii')
    header += b' ' * (-len(header) % 4)
    size = 28 + len(header) + len(data)
    return (struct.pack('<4sIII4s', b'glTF', 2, size, len(header), b'JSON') + header +
            struct.pack('<I4s', len(data), b'BIN\0') + data)


@dataclass
class _View:
    index: int
    size: tuple[int, int]
    K: np.ndarray
    dist: np.ndarray
    R: np.ndarray
    t: np.ndarray
    observed: np.ndarray

    @property
    def eye(self):
        return -self.R.T @ self.t

    def project(self, xyz):
        uv = cv2.projectPoints(xyz, self.R, self.t, self.K, self.dist)[0].reshape(-1, 2)
        return uv, xyz @ self.R[2] + self.t[2]


def _tracked(solution, count):
    """Check observations, not just a claimed aggregate solver confidence."""
    points = np.ascontiguousarray(solution['points'], dtype=float)
    require(points.ndim == 2 and points.shape[1] == 3 and 12 <= len(points) <= 500_000
            and np.isfinite(points).all(), 'Invalid or insufficient scene points')
    cameras = solution['cameras']
    require(2 <= len(cameras) <= 256, 'Expected two or more solved cameras')
    views = []
    seen = set()
    anchor_ray = np.zeros_like(points)
    supported = np.zeros(len(points), bool)
    for cam in cameras:
        index = int(cam['index'])
        w, h = int(cam['width']), int(cam['height'])
        require(0 <= index < count and index not in seen and min(w, h) >= 16 and w*h <= 16_000_000,
                'Invalid camera image reference')
        seen.add(index)
        view = _View(index, (w, h), *(np.asarray(cam[key], dtype=float)
                                      for key in ('K', 'dist', 'R', 't')), np.zeros(len(points), bool))
        require(view.R.shape == view.K.shape == (3, 3) and view.t.shape == (3,)
                and view.dist.shape == (5,) and np.isfinite(view.dist).all()
                and np.isfinite(view.t).all() and np.isfinite(view.K).all()
                and np.allclose(view.R.T @ view.R, np.eye(3), atol=1e-4)
                and np.linalg.det(view.R) > 0 and min(view.K[0, 0], view.K[1, 1]) > 0,
                'Invalid calibration')
        ids = np.asarray(cam['ids'])
        obs = np.asarray(cam['uv'], dtype=float)
        require(ids.ndim == 1, 'Invalid track indices')
        if not len(ids):
            continue
        require(ids.ndim == 1 and ids.dtype.kind in 'iu' and ids.min() >= 0 and ids.max() < len(points)
                and obs.shape == (len(ids), 2), 'Invalid tracks')
        xyz = points[ids]
        uv, depth = view.project(xyz)
        inside = (depth > 0) & (uv >= 0).all(1) & (uv < [w-1, h-1]).all(1)
        ids = np.unique(ids[inside & (np.linalg.norm(uv - obs, axis=1) <= 3.0)])
        if len(ids) < 3:
            continue
        view.observed[ids] = True
        ray = points[ids] - view.eye
        ray /= np.linalg.norm(ray, axis=1, keepdims=True)
        first = anchor_ray[ids]
        # Require actual triangulation. Repeated views from a rotating phone do not determine depth.
        supported[ids] |= np.linalg.norm(np.cross(first, ray), axis=1) > np.sin(np.deg2rad(0.5))
        fresh = ~(first != 0).any(1)
        anchor_ray[ids[fresh]] = ray[fresh]
        views.append(view)
    ids = np.flatnonzero(supported)
    # Fit planes and classify components using the original tracks. Densifying
    # a textured region must not displace the baseline at the editor vertex cap.
    added = solution.get('metrics', {}).get('dense_points', 0)
    require(type(added) is int and 0 <= added <= len(points), 'Invalid dense track count')
    baseline = len(points) - added
    extra = ids[ids >= baseline]
    ids = ids[ids < baseline]
    require(len(ids) >= 12, 'Insufficient multiview tracks or camera baseline')
    lo, hi = np.percentile(points[ids], [2, 98], axis=0)
    scale = np.linalg.norm(hi - lo)
    require(np.isfinite(scale) and scale > 0, 'Degenerate scene extent')
    ids = ids[((points[ids] >= lo-scale*0.25) & (points[ids] <= hi+scale*0.25)).all(1)]
    # Keep the best-supported track per voxel. Bound triangulation and the number of draw vertices.
    votes = np.sum([v.observed[ids] for v in views], axis=0)
    ids = ids[np.argsort(-votes, kind='stable')]
    _, representatives = np.unique(np.rint((points[ids] - lo) / (0.004*scale)), axis=0, return_index=True)
    ids = ids[np.sort(representatives)]
    if len(ids) > MAX_TRIANGLES//2:
        ids = np.random.default_rng(0).choice(ids, MAX_TRIANGLES//2, replace=False)
    require(len(ids) >= 12, 'Not enough distinct supported tracks')
    split = len(ids)
    if len(extra):
        extra = extra[((points[extra] >= lo-scale*.25) & (points[extra] <= hi+scale*.25)).all(1)]
        extra = extra[cKDTree(points[ids]).query(points[extra])[0] > scale*.003]
        _, keep = np.unique(np.rint((points[extra] - lo) / (.004*scale)), axis=0, return_index=True)
        # Reserve a bounded pool of additional observed vertices for infill.
        keep = keep[np.linspace(0, len(keep)-1, min(10000, len(keep)), dtype=int)]
        ids = np.concatenate((ids, extra[keep]))
    for view in views:
        view.observed = view.observed[ids]
    views = [v for v in views if v.observed.sum() >= 3]
    require(len(views) >= 2, 'Too few mutually supported cameras')
    return points[ids], views, scale, split


@dataclass
class _Patch:
    kind: str
    faces: np.ndarray
    coords: np.ndarray
    parent: int | None = None


def _neighbours(xyz):
    return cKDTree(xyz).query(xyz, k=min(8, len(xyz)))


def _connected(size, edges):
    graph = coo_matrix((np.ones(len(edges), bool), edges.T), shape=(size, size))
    return connected_components(graph, directed=False)[1]


def _axes(xyz):
    centre = xyz.mean(0)
    basis = np.linalg.svd(xyz - centre, full_matrices=False)[2]
    return centre, basis


def _planes(xyz):
    """Robustly separate broad supports before meshing nearby, smaller objects."""
    rng = np.random.default_rng(7)
    left = np.arange(len(xyz))
    minimum = max(20, int(len(xyz)*0.009))
    axes = []
    for _ in range(12):
        if len(left) < minimum:
            break
        subset = xyz[left]
        _, reps = np.unique(np.rint(subset/0.018), axis=0, return_index=True)
        if len(reps) < 20:
            break
        sample = subset[rng.choice(reps, min(2400, len(reps)), replace=False)]
        # Include short-range seeds as well as triples spanning the room.
        nearby = cKDTree(sample).query(sample[:128], k=12)[1]
        triplets = np.vstack((rng.integers(0, len(sample), (512, 3)), nearby[:, [0, 6, 11]]))
        a, b, c = sample[triplets].transpose(1, 0, 2)
        normals = np.cross(b - a, c - a)
        normals /= np.maximum(1e-12, np.linalg.norm(normals, axis=1, keepdims=True))
        for direction in axes:
            origin = sample[rng.integers(0, len(sample), 72)]
            a = np.vstack((a, origin))
            normals = np.vstack((normals, np.broadcast_to(direction, origin.shape)))
        errors = np.abs(sample @ normals.T - np.sum(a * normals, axis=1))
        scores = (errors < PLANE_TOLERANCE).sum(0) * (np.linalg.norm(normals, axis=1) > 0.99)
        # Prefer coherent parallel and perpendicular planes without forcing a
        # Manhattan room or assigning every tilted object to a wall.
        weight = np.ones(len(normals))
        for direction in axes[:2]:
            dot = np.abs(normals @ direction)
            angle = np.minimum(dot, np.sqrt(np.maximum(0, 1-dot**2)))
            weight *= 0.45 + 0.55*np.exp(-np.square(angle/0.085))
        winner = np.argmax(scores * weight)
        inliers = np.abs((subset - a[winner]) @ normals[winner]) < PLANE_TOLERANCE
        if scores[winner] < 12 or inliers.sum() < minimum:
            break
        for _ in range(2):
            centre, basis = _axes(subset[inliers])
            inliers = np.abs((subset - centre) @ basis[2]) < PLANE_TOLERANCE
            if inliers.sum() < minimum:
                break
        if inliers.sum() < minimum:
            break
        if np.ptp((subset[inliers] - centre) @ basis[1]) < 0.03:
            break
        # A small planar cabinet front is not a room wall. Prefer broad peripheral planes.
        if not axes or (len(axes) == 1 and abs(axes[0] @ basis[2]) < 0.15):
            axes.append(basis[2])
            if len(axes) == 2:
                up = np.cross(*axes)
                axes.append(up/np.linalg.norm(up))
        side = (xyz - centre) @ basis[2]
        peripheral = min((side > 0.015).mean(), (side < -0.015).mean()) < 0.14
        yield left[inliers], peripheral
        left = left[~inliers]


def _triangulate(xyz, ids, peripheral, plane):
    """One chart per connected support. Never close the back with a convex hull."""
    local = xyz[ids]
    centre, axes = _axes(local)
    planar = (local - centre) @ axes[:2].T
    if np.ptp(planar[:, 1]) < 0.003:
        return
    try:
        faces = Delaunay(planar).simplices
    except QhullError:
        return
    distances, _ = _neighbours(local)
    spacing = distances[:, 5]
    # Local alpha shape. Long edges bridging disconnected islands and thin
    # triangles running along a silhouette are not evidence of surfaces.
    p, q, r = local[faces].transpose(1, 0, 2)
    ab, ac, bc = q-p, r-p, r-q
    a, b, c = (np.linalg.norm(edge, axis=1) for edge in (ab, ac, bc))
    longest = np.maximum(np.maximum(a, b), c)
    area2 = np.linalg.norm(np.cross(ab, ac), axis=1)
    radius = (a*b*c) / np.maximum(2*area2, 1e-12)
    local_step = np.median(spacing[faces], axis=1)
    normal = np.abs(np.cross(ab, ac) @ axes[2])
    good = ((longest <= (0.17 if plane else 0.085)) &
            (radius <= local_step * (2.5 if plane else 1.8)) &
            (normal >= 0.29 * area2) & (area2 > np.where(longest > 0.055, 0.19, 0.04)*longest**2))
    faces = faces[good]
    if not len(faces):
        return
    labels = _connected(len(ids), faces[:, [[0, 1], [1, 2]]].reshape(-1, 2))[faces[:, 0]]
    groups, counts = np.unique(labels, return_counts=True)
    for label in groups[counts >= 5]:
        triangles = faces[labels == label]
        coords = planar[triangles]
        size = np.ptp(coords.reshape(-1, 2), axis=0)
        kind = 'surface' if peripheral and size.max() >= 0.32 and size.min() >= 0.08 else 'component'
        yield _Patch(kind, ids[triangles], coords)


def _patches(points, scale):
    xyz = (points - points.mean(0)) / scale
    remaining = np.ones(len(xyz), bool)
    for ids, peripheral in _planes(xyz):
        patches = list(_triangulate(xyz, ids, peripheral, True))
        for patch in patches:
            remaining[patch.faces] = False
            yield patch
    # Mesh residual clusters in their own tangent planes. Connected furniture
    # remains a proposal, not a semantic label or a completed, unseen back.
    ids = np.flatnonzero(remaining)
    if len(ids) < 7:
        return
    local = xyz[ids]
    dist, nn = _neighbours(local)
    rows, cols = np.where(dist[:, 1:] < np.minimum(0.075, 2.35*dist[:, 3:4]))
    labels = _connected(len(ids), np.column_stack((rows, nn[rows, cols+1])))
    groups, counts = np.unique(labels, return_counts=True)
    for group in groups[counts >= 7]:
        yield from _triangulate(xyz, ids[labels == group], False, False)


def _nearest(image, uv):
    h, w = image.shape[:2]
    x, y = np.rint(uv).astype(np.int32).T
    return image[y.clip(0, h-1), x.clip(0, w-1)]


def _cross(p, q):
    return p[:, 0]*q[:, 1] - p[:, 1]*q[:, 0]


def _probes(xyz):
    return np.array([[1/3]*3, [0.6, 0.2, 0.2], [0.2, 0.6, 0.2], [0.2, 0.2, 0.6]]) @ xyz


def _depth_evidence(view, points, faces):
    # Conservative coarse depth test: use the farthest vertex as the occluder.
    # A triangle cannot mask itself or another surface that crosses it.
    uv, z = view.project(points)
    valid = (z > 0) & (uv >= 0).all(1) & (uv < np.array(view.size) - 1).all(1)
    visible = valid[faces].all(1)
    res = min(1.0, 480/max(view.size))
    depth = np.full(tuple(np.ceil(np.array(view.size[::-1])*res).astype(int)), np.inf, np.float32)
    owner = np.full(depth.shape, -1, np.int32)
    indices = np.flatnonzero(visible)
    if len(indices):
        far = z[faces[indices]].max(1)
        polygons = np.rint(uv[faces[indices]]*(16*res)).astype(np.int32)
        for i in np.argsort(far)[::-1]:
            cv2.fillConvexPoly(owner, polygons[i], int(indices[i]), shift=4)
        depth[owner >= 0] = z[faces].max(1)[owner[owner >= 0]]
    # A tracked point seen *behind* a proposed triangle disproves that triangle.
    # Count only interior hits with depth separation, not noisy silhouette touches.
    observed = np.flatnonzero(valid & view.observed)
    deep = observed[z[observed] > 1.06*_nearest(depth, uv[observed]*res)]
    blocked = _nearest(owner, uv[deep]*res)
    a, b, c = uv[faces[blocked]].transpose(1, 0, 2)
    x, y, q = b-a, c-a, uv[deep]-a
    det = _cross(x, y)
    sign = np.sign(det)
    e, g = _cross(q, y)*sign, _cross(x, q)*sign
    inside = np.minimum(np.minimum(e, g), np.abs(det)-e-g) > 0.06*np.abs(det)
    conflicts = np.bincount(blocked[inside], minlength=len(faces))
    return depth, res, visible, np.maximum(z[faces].mean(1), 1e-12), conflicts


def _visibility(view, points, faces, probes, normals, image, photo=None):
    depth, res, visible, distance, conflicts = _depth_evidence(view, points, faces)
    # Use probes inside the triangle rather than testing the same three
    # feature pixels the solver has already matched.
    xy, d = view.project(probes.reshape(-1, 3))
    xy = np.clip(np.nan_to_num(xy), 0, np.array(view.size)-1)
    occluded = d > 1.02 * _nearest(depth, xy*res)
    visible &= occluded.reshape(len(faces), -1).sum(1) <= 1
    eye = view.eye - probes[:, 0]
    facing = np.abs(np.sum(normals * eye, axis=1)) / np.maximum(1e-12, np.linalg.norm(eye, axis=1))
    tracks = view.observed[faces].sum(1)
    visible &= facing > 0.10
    # Prefer larger projections, with a modest bias for well observed views.
    size = min(view.K[0, 0], view.K[1, 1]) / distance
    quality = np.where(visible, size * np.sqrt(facing) * (1+0.10*tracks), 0)
    if photo is not None:
        from .photo_detail import local_detail
        quality *= local_detail(image, xy)
    samples = _nearest(cv2.GaussianBlur(image, (5, 5), 1.2), xy)
    return quality, samples.reshape(len(faces), -1), depth, res, conflicts


def _photometry(points, views, frames, faces, photo=None):
    xyz = points[faces]
    probes = _probes(xyz)
    normals = np.cross(xyz[:, 1] - xyz[:, 0], xyz[:, 2] - xyz[:, 0])
    normals /= np.linalg.norm(normals, axis=1, keepdims=True)
    # Limit decoded source images. Keep a spread through the capture, not just
    # the sharpest adjacent views of the same part of the room.
    budget = max(2, min(32, 96_000_000 // max(w*h for w, h in (v.size for v in views))))
    views = [views[i] for i in np.linspace(0, len(views)-1, min(budget, len(views)), dtype=int)]
    textures, scores, samples, conflicts = [], [], [], []
    primary = views[len(views)//2]
    for view in views:
        path = Path(frames[view.index])
        require(not path.is_symlink() and path.is_file() and path.stat().st_size <= 32*1024**2,
                'Missing or oversized keyframe')
        raw = np.fromfile(path, dtype=np.uint8)
        require(len(raw) > 0, 'Empty keyframe')
        try:
            image = cv2.imdecode(raw, cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
        except cv2.error as exc:
            raise ValueError('Could not read the calibrated keyframe') from exc
        require(image is not None and image.shape[:2] == view.size[::-1], 'Keyframe does not match calibration')
        quality, sample, depth, res, blocked = _visibility(view, points, faces, probes, normals, image, photo)
        conflicts.append(blocked)
        # Prefer a canonical front view for shared detail.
        quality *= 1 + (.15 if photo is not None else 1.7) * (view is primary)
        scores.append(quality)
        samples.append(sample)
        textures.append((view, image, depth, res))
    scores = np.asarray(scores)
    samples = np.asarray(samples, np.float32)
    if photo is not None:
        from .photo_detail import balance_views
        photo['source_views'] = len(textures)
        photo['exposure_adjusted_views'] = balance_views(textures, samples, scores)
    # A hidden surface can be in frame but behind a passer-by or another object.
    # Reject disagreements before packing any of the corresponding pixels.
    # Sorting avoids an all-NaN statistic for faces the cameras cannot support.
    samples[scores == 0] = 999
    order = np.sort(samples, axis=0)
    count = (scores > 0).sum(0)
    col = np.arange(len(faces))
    mid = (order[count//2, col] + order[np.maximum(count-1, 0)//2, col])/2
    error = np.abs(samples - mid).mean(-1)
    scores[error > 32] = 0
    scores *= np.maximum(0, 1-error/100)
    impossible = np.sum(np.asarray(conflicts) > 0, axis=0) >= max(2, len(views)//6)
    scores[:, impossible] = 0
    return textures, scores


def _charts(patches, scores, scale):
    """Discard unsupported islands and size charts by observed projected detail."""
    offset = 0
    charts = []
    for patch in patches:
        ids = np.arange(offset, offset + len(patch.faces))
        offset += len(ids)
        keep = (scores[:, ids] > 0).sum(0) >= 2
        if keep.sum() < 4:
            continue
        # Recheck connectivity after occlusion cuts. Do not keep isolated shards.
        edges = patch.faces[keep][:, [[0, 1], [1, 2]]].reshape(-1, 2)
        _, inverse = np.unique(edges.reshape(-1), return_inverse=True)
        # Two edges per triangle, starting at its first vertex.
        labels = _connected(inverse.max()+1, inverse.reshape(-1, 2))[inverse.reshape(-1, 4)[:, 0]]
        keep[keep] = np.bincount(labels)[labels] >= 3
        if keep.sum() < 4:
            continue
        uv = patch.coords[keep].copy()
        uv -= uv.min(axis=(0, 1))
        if np.ptp(uv, axis=(0, 1))[1] < np.ptp(uv, axis=(0, 1))[0]:
            uv = uv[..., ::-1]
        detail = float(np.median(scores[:, ids[keep]].max(0))) * scale
        charts.append((_Patch(patch.kind, patch.faces[keep], uv*detail), ids[keep]))
    require(charts, 'No consistently visible surfaces in multiple views')
    charts.sort(key=lambda pair: -len(pair[1]))
    return charts[:MAX_NODES]


def _infill(points, scale, faces, charts, scores, textures, reference=None):
    """Recover small openings at chart boundaries using a second triangulation.

    This is a proposal in a calibrated image, never a screen-space patch. Keep
    the actual world vertices, preserve the parent pivot and check multiple views.
    """
    dense = reference is not None
    if not dense:
        reference = len(textures)//2
    view = textures[reference][0]
    uv, z = view.project(points)
    valid = (z > 0) & (uv >= 0).all(1) & (uv < np.array(view.size)-1).all(1)
    width, height = view.size
    occupied = np.zeros((height, width), np.uint8)
    owner = np.full(len(points), -1, int)
    for i, (patch, _) in enumerate(charts):
        owner[patch.faces] = i if patch.parent is None else patch.parent
        draw = patch.faces[valid[patch.faces].all(1)]
        for poly in np.rint(uv[draw]*16).astype(np.int32):
            cv2.fillConvexPoly(occupied, poly, 1, shift=4)
    indices = np.flatnonzero(valid & view.observed if dense else valid)
    if len(indices) < 6:
        return faces, scores
    try:
        tri = indices[Delaunay(uv[indices]).simplices]
    except QhullError:
        return faces, scores
    groups = np.sort(owner[tri])
    same = (groups[:, 1] == groups[:, 2]) & (groups[:, 1] >= 0)
    same &= (groups[:, 0] < 0) | (groups[:, 0] == groups[:, 1])
    gaps = ~_nearest(occupied, uv[tri].mean(1)).astype(bool)
    a, b, c = (points[tri]/scale).transpose(1, 0, 2)
    area = np.linalg.norm(np.cross(b-a, c-a), axis=1)
    length = np.sqrt(np.maximum.reduce([np.sum(edge**2, axis=1) for edge in (a-b, a-c, b-c)]))
    depth = z[tri]
    ok = (same & gaps & (length < 0.12) & (area > 0.15*length**2) &
          (np.ptp(depth, axis=1) < 0.18*depth.min(1)))
    tri, group = tri[ok], groups[ok, 1]
    tri = tri[:MAX_TRIANGLES-len(faces)]
    group = group[:len(tri)]
    if not len(tri):
        return faces, scores
    xyz = points[tri]
    probes = _probes(xyz)
    weights = []
    colors = []
    conflicts = np.zeros(len(tri), int)
    for camera, image, depth, res in textures:
        # A different diagonal must not bypass the original ray check.
        conflicts += _depth_evidence(camera, points, tri)[-1] > 0
        xy, d = camera.project(probes.reshape(-1, 3))
        inside = (d > 0) & (xy >= 0).all(1) & (xy < np.array(camera.size)-1).all(1)
        xy = np.clip(np.nan_to_num(xy), 0, np.array(camera.size)-1)
        ok = inside & (d <= _nearest(depth, xy*res)*1.02)
        weight = ok.reshape(len(tri), -1).all(1)
        weights.append(weight)
        sample = _nearest(cv2.GaussianBlur(image, (5, 5), 1.2), xy).reshape(len(tri), -1)
        colors.append(sample)
    diff = np.abs(np.asarray(colors, np.float32) - colors[reference]).mean(-1)
    confident = np.asarray(weights) & (diff < 22)
    keep = (confident.sum(0) >= min(3, len(textures))) & confident[reference]
    keep &= conflicts < 2
    offset = len(faces)
    for parent in np.unique(group[keep]):
        ids = np.flatnonzero((group == parent) & keep)
        if len(ids) < 2:
            continue
        # Distant gaps need separate texture crops so that a second camera
        # does not consume most of the atlas with empty space.
        if dense:
            tiles = np.floor(uv[tri[ids]].mean(1)/160)
            _, inverse = np.unique(tiles, axis=0, return_inverse=True)
            groups = [ids[inverse == k] for k in np.unique(inverse)]
        else:
            groups = [ids]
        for local in groups:
            coords = uv[tri[local]].copy()
            coords -= coords.min(axis=(0, 1))
            charts.append((_Patch(charts[parent][0].kind, tri[local], coords, int(parent)), local+offset))
    return np.concatenate([faces, tri]), np.column_stack([scores, np.where(confident, 100-diff, 0)])


def _pack(charts):
    # Shelf pack tightly cropped charts. Allow a gutter for linear filtering.
    extents = np.array([p.coords.max(axis=(0, 1)) for p, _ in charts])
    order = np.argsort(-extents[:, 1])
    side = 256
    while side < MAX_TEXTURE and (extents.prod(axis=1).sum() > 0.5*side*side or extents.max() > side):
        side *= 2
    density = min(1.25, (side-10) / extents.max())
    while density > 1e-8:
        origins = np.empty_like(extents)
        x = y = row = 0
        dims = np.ceil(extents*density).astype(int) + 9
        for i in order:
            w, h = dims[i]
            if x + w > side:
                y += row
                x = row = 0
            origins[i] = (x+4, y+4)
            row = max(row, h)
            x += w
        if y + row <= side:
            return side, [(p, ids, p.coords*density + origin)
                          for (p, ids), origin in zip(charts, origins)]
        density *= 0.9
    raise ValueError('Could not pack texture atlas')


def _paint(textures, scores, order, face_ids, xyz, fuse=False, photo=None):
    """Use the sharpest supported source, rejecting occlusion per texel."""
    out = np.zeros((len(order), len(xyz), 3), np.int16)
    trusted = np.zeros(out.shape[:2], bool)
    for rank, selection in enumerate(order):
        cams = selection[face_ids]
        for cam in np.unique(cams):
            indices = np.flatnonzero(cams == cam)
            indices = indices[scores[cam, face_ids[indices]] > 0]
            if not len(indices):
                continue
            view, image, depth, res = textures[cam]
            uv, z = view.project(xyz[indices])
            trusted[rank, indices] = z <= _nearest(depth, uv*res)*1.02
            if photo is not None:
                # Every bilinear tap must be inside the image and clear of a
                # foreground discontinuity. Reject nonfinite projections.
                safe = (z > 0) & (uv >= 0).all(1) & (uv < np.array(view.size)-1).all(1)
                top_left = np.floor(np.where(safe[:, None], uv, 0))
                for offset in ((0, 0), (1, 0), (0, 1), (1, 1)):
                    safe &= z <= _nearest(depth, (top_left + offset)*res)*1.02
                trusted[rank, indices] &= safe
            # OpenCV remap has a 32767-pixel per-dimension limit.
            for start in range(0, len(indices), 30000):
                block = slice(start, start+30000)
                out[rank, indices[block]] = cv2.remap(
                    image, uv[block, None, :].astype(np.float32), None, cv2.INTER_LINEAR)[:, 0]
    if photo is not None:
        from .photo_detail import blend_supported
        return blend_supported(out, trusted, photo)
    rgb = np.zeros_like(out[0], dtype=np.uint8)
    covered = np.zeros(len(xyz), bool)
    for i in range(len(order)):
        for j in range(i+1, len(order)):
            support = trusted[i] & trusted[j] & (np.abs(out[i]-out[j]).mean(1) < 65)
            use = support & ~covered
            if fuse:
                # The sharper view has twice the weight. Both samples must
                # pass depth and color agreement before either contributes.
                rgb[use] = (2*out[i, use] + out[j, use] + 1)//3
            else:
                rgb[use] = out[i, use]
            covered |= support
    return rgb, covered


def _bake(points, faces, charts, textures, scores, fuse=False, photo=None):
    side, packed = _pack(charts)
    index = np.full((side, side), -1, np.int32)
    corners = np.zeros((len(faces), 3, 2))
    parts = []
    for patch, ids, coords in packed:
        corners[ids] = coords
        for face, polygon in zip(ids, np.rint(coords*32).astype(np.int32)):
            cv2.fillConvexPoly(index, polygon, int(face), shift=5)
        uv = (coords + 0.5) / side
        if patch.parent is None:
            parts.append((patch.kind, points[patch.faces], uv))
        else:
            kind, vertices, original = parts[patch.parent]
            parts[patch.parent] = (kind, np.vstack((vertices, points[patch.faces])), np.vstack((original, uv)))
    atlas = np.zeros((*index.shape, 3), np.uint8)
    missing = np.ones(index.shape, np.uint8)
    ys, xs = np.nonzero(index >= 0)
    require(len(xs) >= 64, 'Too little supported texture')
    # Perspective-correct projection: interpolate in world space and project each
    # texel. No unmasked rectangular camera frames enter the atlas.
    candidates = 6 if photo is not None else 3
    order = np.argsort(-scores, axis=0, kind='stable')[:candidates]
    for start in range(0, len(xs), 100000):
        x, y = xs[start:start+100000], ys[start:start+100000]
        ids = index[y, x]
        a, b, c = corners[ids].transpose(1, 0, 2)
        u, v = b-a, c-a
        t = np.column_stack((x, y)) - a
        det = _cross(u, v)
        s, r = _cross(t, v)/det, _cross(u, t)/det
        weights = np.maximum(np.column_stack((1-s-r, s, r)), 0)
        weights /= weights.sum(1, keepdims=True)
        xyz = np.einsum('ni,nij->nj', weights, points[faces[ids]])
        colors, valid = _paint(textures, scores, order, ids, xyz, fuse, photo)
        atlas[y, x] = colors
        missing[y[valid], x[valid]] = 0
    require((missing == 0).sum() >= len(xs)*0.60, 'Inconsistent keyframe appearance')
    # Pad only from supported texels, never from camera pixels beyond the mesh.
    distance, labels = cv2.distanceTransformWithLabels(missing, cv2.DIST_L2, 5,
                                                       labelType=cv2.DIST_LABEL_PIXEL)
    pad = (distance <= 3.5) & (missing != 0)
    atlas[pad] = atlas[missing == 0][labels[pad] - 1]
    return parts, atlas


def build_scene(solution: dict, frames: list[Path], output: Path, *, photo_detail=False) -> dict:
    """Build a private, nonmetric GLB from the solve_frames result and its input frames."""
    points, views, scale, split = _tracked(solution, len(frames))
    patches = list(_patches(points[:split], scale))
    require(patches, 'No supported surface triangles')
    faces = np.concatenate([patch.faces for patch in patches])
    require(len(faces) <= MAX_TRIANGLES, 'Too many candidate triangles')
    photo = dict(corroborated_texels=0, unconfirmed_texels=0) if photo_detail else None
    textures, scores = _photometry(points, views, frames, faces, photo)
    charts = _charts(patches, scores, scale)
    dense = 'dense_points' in solution.get('metrics', {})
    if dense:
        n = len(textures)
        for i in np.linspace(1, n-2, min(6, n-2), dtype=int):
            if len(faces) >= MAX_TRIANGLES:
                break
            faces, scores = _infill(points, scale, faces, charts, scores, textures, reference=i)
    else:
        faces, scores = _infill(points, scale, faces, charts, scores, textures)
    if photo_detail:
        # The normal dense pass skips both ends. Check these different
        # sightlines for small openings with three agreeing views.
        n = len(textures)
        before = len(charts)
        if n >= 3:
            for i in (0, n-1):
                if len(faces) < MAX_TRIANGLES:
                    faces, scores = _infill(points, scale, faces, charts, scores, textures, reference=i)
        photo['additional_proposal_triangles'] = sum(len(ids) for _, ids in charts[before:])
        photo['inferred_triangles'] = sum(len(ids) for p, ids in charts if p.parent is not None)
    parts, atlas = _bake(points, faces, charts, textures, scores, fuse=dense, photo=photo)
    primary = textures[len(textures)//2][0]
    _, depth = primary.project(points[primary.observed])
    w, h = primary.size
    view = dict(eye=primary.eye.tolist(), up=(-primary.R[1]).tolist(),
                target=(primary.eye + np.median(depth)*primary.R[2]).tolist(),
                fov=float(np.degrees(2*np.arctan(h/(2*primary.K[1, 1])))), aspect=w/h)
    raw = _glb(parts, atlas, view)
    with Path(output).open('xb') as target:
        target.write(raw)
    used = np.concatenate([chart.faces for chart, _ in charts])
    surfaces = sum(kind == 'surface' for kind, *_ in parts)
    return dict(triangles=len(used), surfaces=surfaces, components=len(parts)-surfaces,
                points_used=len(np.unique(used)), **({'appearance': photo} if photo_detail else {}),
                atlas_size=len(atlas), bytes=len(raw), measured=False)
