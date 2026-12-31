"""Check the actual baked triangles in cameras excluded from reconstruction.

Self-consistency on a walk is not a measurement of real size or an assessment
of invisible areas. Never embed check photographs or camera poses in a report.
"""
import json
from pathlib import Path
import struct

import cv2
import numpy as np

from .frames import _read


def _locate(solution, train, reference, near):
    """Locate a withheld frame without contributing any points to the model."""
    for index in near[:3]:
        cam = solution['cameras'][index]
        anchor = cv2.imread(str(train[index]), cv2.IMREAD_GRAYSCALE)
        check = cv2.resize(reference, anchor.shape[::-1], interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(check, cv2.COLOR_BGR2GRAY)
        indices = np.linspace(0, len(cam['ids'])-1, min(900, len(cam['ids'])), dtype=int)
        uv = np.ascontiguousarray(cam['uv'][indices], np.float32).reshape(-1, 1, 2)
        xyz = solution['points'][cam['ids'][indices]]
        moved, forward, error = cv2.calcOpticalFlowPyrLK(anchor, gray, uv, None)
        back, reverse, _ = cv2.calcOpticalFlowPyrLK(gray, anchor, moved, None)
        valid = ((forward*reverse > 0) & (error < 25) &
                 (np.linalg.norm(uv-back, axis=2) < 1.25)).ravel()
        if valid.sum() < 25:
            continue
        success, r, t, good = cv2.solvePnPRansac(
            xyz[valid], moved[valid], cam['K'], cam['dist'], iterationsCount=250,
            reprojectionError=3., confidence=.999)
        if not success or len(good) < max(24, .5*valid.sum()):
            continue
        good = good.ravel()
        observed = moved[valid][good]
        if cv2.contourArea(cv2.convexHull(observed)) < .08 * gray.size:
            continue
        points = xyz[valid][good]
        r, t = cv2.solvePnPRefineLM(points, observed, cam['K'], cam['dist'], r, t)
        if np.any(points @ cv2.Rodrigues(r)[0][2] + t.ravel()[2] <= 0):
            continue
        projected = cv2.projectPoints(points, r, t, cam['K'], cam['dist'])[0]
        residual = np.linalg.norm(projected-observed, axis=2)
        if not np.isfinite(residual).all() or np.median(residual) > 1.75:
            continue
        return check, dict(R=cv2.Rodrigues(r)[0], t=t.ravel(), K=cam['K'], dist=cam['dist']), len(good)
    return None


def geometry(path: Path):
    """Read back the local writer's output, including pivots and baked UVs."""
    payload = path.read_bytes()
    size = struct.unpack_from('<I', payload, 12)[0]
    doc = json.loads(payload[20:20+size])
    data = memoryview(payload)[28+size:]
    extras = doc['scenes'][0]['extras']
    if extras['schema'] != 'companion.video-room.v1' or extras['measured'] is not False:
        raise ValueError('Invalid proposal metadata.')

    def view(i):
        entry = doc['bufferViews'][i]
        start = entry['byteOffset']
        return data[start:start+entry['byteLength']]

    def attr(index, width):
        raw = np.frombuffer(view(doc['accessors'][index]['bufferView']), '<f4')
        return raw.reshape(-1, 3, width)

    image = cv2.imdecode(np.frombuffer(view(doc['images'][0]['bufferView']), np.uint8),
                         cv2.IMREAD_COLOR)
    xyz, uv, ids, names = [], [], [], []
    for i, node in enumerate(doc['nodes']):
        attributes = doc['meshes'][node['mesh']]['primitives'][0]['attributes']
        points = attr(attributes['POSITION'], 3)+node['translation']
        xyz.append(points)
        uv.append(attr(attributes['TEXCOORD_0'], 2))
        ids.append(np.full(len(points), i))
        names.append(node['extras']['id'])
    return np.concatenate(xyz), np.concatenate(uv), np.concatenate(ids), names, image


def render(mesh, cam, w, h, long_edge=360):
    """Perspective-correct UV interpolation and per-pixel depth on the CPU."""
    xyz, uv, ids, names, image = mesh
    scale = long_edge/max(w, h)
    width, height = round(w*scale), round(h*scale)
    xyz = xyz@cam['R'].T + cam['t']
    xy = (xyz@cam['K'].T)[..., :2] / np.maximum(1e-7, xyz[..., 2:]) * scale
    lo, hi = xy.min(1), xy.max(1)
    keep = np.flatnonzero((xyz[..., 2].min(1) > 1e-6) & (lo[:,0] < width) &
                         (lo[:,1] < height) & (hi[:,0] >= 0) & (hi[:,1] >= 0))
    depth = np.full(height*width, np.inf)
    texture = np.zeros((depth.size, 2), np.float32)
    owner = np.full(depth.size, -1)
    # Subdivide large screen bounds to keep raster allocations bounded.
    starts = np.maximum(0, np.ceil(lo[keep])).astype(int)
    ends = np.minimum([width-1, height-1], np.floor(hi[keep])).astype(int)
    sizes = np.maximum(0, ends-starts+1)
    areas = np.prod(sizes, axis=1)
    if areas.sum() > 35_000_000:
        raise ValueError('View contains excessive overlap.')
    for batch in np.split(np.arange(len(keep)), np.flatnonzero(np.diff(np.cumsum(areas)//300_000))+1):
        if not areas[batch].sum():
            continue
        tri = np.repeat(batch, areas[batch])
        offset = np.arange(len(tri))-np.repeat(np.cumsum(areas[batch])-areas[batch], areas[batch])
        x = starts[tri,0]+offset%sizes[tri,0]
        y = starts[tri,1]+offset//sizes[tri,0]
        idx = keep[tri]
        a, b, c = (p.T for p in xy[idx].transpose(1,0,2))
        u, v = b-a, c-a
        det = u[0]*v[1]-u[1]*v[0]
        dx, dy = x-a[0], y-a[1]
        inv = np.divide(1., det, where=np.abs(det)>1.e-7, out=np.full(len(idx),np.nan))
        t = (dx*v[1]-dy*v[0])*inv
        s = (u[0]*dy-u[1]*dx)*inv
        ok = (t>=0)&(s>=0)&(s+t<=1)
        pixels = (x+y*width)[ok]
        idx = idx[ok]
        weights = np.column_stack((1-t[ok]-s[ok],t[ok],s[ok]))/xyz[idx,:,2]
        z = 1./weights.sum(1)
        closer = z < depth[pixels]
        np.minimum.at(depth, pixels, z)
        winner = closer & (z == depth[pixels])
        p = pixels[winner]
        ids_win = idx[winner]
        owner[p] = ids[ids_win]
        texture[p] = np.einsum('ni,nij->nj',weights[winner]*z[winner,None],uv[ids_win])
    coords = texture.reshape(height,width,2)
    coords[...,0] = coords[...,0]*image.shape[1]-.5
    coords[...,1] = coords[...,1]*image.shape[0]-.5
    rgb = cv2.remap(image, coords, None, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    rgb[owner.reshape(height,width)<0] = 0
    return rgb, owner.reshape(height,width)


def check_views(solution, walk, glb):
    mesh = geometry(glb)
    views, diagnostics = [], {}
    for path, near in walk.checks:
        fit = _locate(solution, walk.frames, _read(path), near)
        if fit is None:
            continue
        observed, camera, inliers = fit
        actual = cv2.undistort(observed, camera['K'], camera['dist'])
        predicted, owner = render(mesh, camera, actual.shape[1], actual.shape[0])
        visible = owner >= 0
        if visible.sum() < 150:
            continue
        reference = cv2.resize(actual, predicted.shape[1::-1], interpolation=cv2.INTER_AREA)
        error = cv2.absdiff(predicted, reference).mean(2)
        views.append(dict(inliers=inliers, coverage=round(float(visible.mean()),4),
                          mean_rgb_error=round(float(error[visible].mean()),2)))
        for i in np.unique(owner[visible]):
            mask = owner==i
            if mask.sum() >= 80:
                diagnostics.setdefault(mesh[3][i], []).append(float(error[mask].sum())/owner.size)
    ranked = sorted([(sum(v), k) for k,v in diagnostics.items() if len(v)>=2],reverse=True)
    return dict(attempted=len(walk.checks), registered=len(views), views=views,
                inspect_first=[name for _,name in ranked[:3]])
