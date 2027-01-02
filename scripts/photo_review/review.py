"""Review at most four selected camera views. No filenames, URLs, scripts or mutable state."""
import base64
import hashlib
import json
import math
import sys

import cv2
import numpy as np

if __package__:
    from .recover import recover
    from .compare import compare
else:
    from recover import recover
    from compare import compare

LIMIT = 20 * 1024 * 1024


def require(condition):
    if not condition:
        raise ValueError("Invalid photo review")


def array(value, size, dtype):
    require(isinstance(value, str) and len(value) == 4 * ((size * np.dtype(dtype).itemsize + 2) // 3))
    data = np.frombuffer(base64.b64decode(value, validate=True), dtype=dtype)
    require(data.size == size)
    return data


def image_url(bgr):
    ok, data = cv2.imencode('.jpg', bgr, [cv2.IMWRITE_JPEG_QUALITY, 92])
    require(ok)
    return 'data:image/jpeg;base64,' + base64.b64encode(data).decode('ascii')


def camera_value(x):
    return type(x) in (float, int) and math.isfinite(x)


def name(value):
    require(isinstance(value, str) and 0 < len(value) <= 160 and value.isprintable())
    return value


def validate_targets(targets):
    """Malformed annotations are invalid even if camera recovery fails."""
    require(isinstance(targets, list) and len(targets) <= 128)
    seen = set()
    for item in targets:
        require(isinstance(item, dict))
        key = name(item['id'])
        require(key not in seen)
        seen.add(key)
        name(item['label'])
        box = item['box']
        require(isinstance(box, list) and len(box) == 4 and all(camera_value(x) and 0 <= x <= 1 for x in box))
        x, y, u, v = box
        require(x < u and y < v)
        depth = item.get('depthM')
        if depth is not None:
            require(camera_value(depth) and 0 < depth <= 1000)


def project_targets(targets, K, rotation, translation, width, height, valid):
    """Map only visible validated source targets. Never infer a new depth."""
    scale = np.array([width, height])
    mapped = []
    for item in targets:
        depth = item.get('depthM')
        if translation is not None and depth is None:
            continue
        x, y, u, v = item['box']
        corners = np.array([[x,y], [x,v], [u,y], [u,v]]) * scale - .5
        rays = np.c_[corners, np.ones(4)] @ np.linalg.inv(K).T
        xyz = rays @ rotation.T
        if translation is not None:
            xyz += translation / depth
        if np.min(xyz[:, 2]) <= .01:
            continue
        pixels = xyz @ K.T
        points = (pixels[:, :2] / pixels[:, 2:] + .5) / scale
        lo, hi = points.min(axis=0), points.max(axis=0)
        mid = np.floor((lo + hi) * scale * .5).astype(int)
        if not (0 <= mid[0] < width and 0 <= mid[1] < height and valid[mid[1], mid[0]]):
            continue
        mapped.append(dict(id=item['id'], label=item['label'], box=np.clip(np.r_[lo, hi], 0, 1).tolist()))
    return mapped


def warp(rgb, coverage, K, camera, depth):
    """CV camera coordinates. Rotate directions only, or z-buffer measured 3D points."""
    h, w = rgb.shape[:2]
    R = np.array(camera['rotation'], dtype=float)
    H = K @ R @ np.linalg.inv(K)
    valid = cv2.warpPerspective(np.ones((h,w), np.uint8), H, (w,h), flags=cv2.INTER_NEAREST) > 0
    if camera['mode'] == 'rotation':
        aligned = cv2.warpPerspective(rgb, H, (w,h))
        covered = cv2.warpPerspective(coverage.astype('uint8'), H, (w,h), flags=cv2.INTER_NEAREST) > 0
        return aligned, valid, covered
    # An inverse homography cannot model translation. Keep the nearest sample on each ray.
    y, x = np.nonzero(coverage & (depth > 0))
    xyz = (np.c_[x,y,np.ones(len(x))] @ np.linalg.inv(K).T) * depth[y,x,None]
    p = (xyz @ R.T + np.asarray(camera['translation'])) @ K.T
    z = p[:,2]
    uv = np.rint(p[:,:2]/np.maximum(.001,z[:,None]))
    keep = (z > .02) & (uv[:,0] >= 0) & (uv[:,0] < w) & (uv[:,1] >= 0) & (uv[:,1] < h)
    uv = uv[keep].astype(int)
    dest = uv[:,1] * w + uv[:,0]
    ix = np.flatnonzero(keep)
    order = np.argsort(z[ix], kind='stable')
    unique, ind = np.unique(dest[order], return_index=True)
    src = ix[order[ind]]
    aligned = np.zeros_like(rgb)
    aligned.reshape(-1,3)[unique] = rgb[y[src],x[src]]
    covered = np.zeros((h,w), np.uint8)
    covered.ravel()[unique] = 1
    # Disocclusions and unobserved pixels have no reliable comparison, even inside the rotated frustum.
    return aligned, covered.astype(bool), covered.astype(bool)


def review(payload):
    require(isinstance(payload, dict) and isinstance(payload.get('views'), list) and 1 <= len(payload['views']) <= 4)
    out, aligned, seen = [], [], set()
    revision = hashlib.sha256()
    for view in payload['views']:
        frame = name(view['frame'])
        require(frame not in seen)
        seen.add(frame)
        w, h = view['width'], view['height']
        require(all(type(x) is int and 80 <= x <= 720 for x in (w,h)) and w*h <= 320000)
        validate_targets(view['targets'])
        require(isinstance(view['lens'], list) and len(view['lens']) == 4 and all(camera_value(v) for v in view['lens']))
        fx, fy, cx, cy = view['lens']
        require(min(fx,fy) >= 20 and max(fx,fy) <= 10000 and 0 <= cx < w and 0 <= cy < h)
        K = np.array([[fx,0,cx],[0,fy,cy],[0,0,1]], dtype=float)
        photo = array(view['photo'],w*h*4,'uint8').reshape(h,w,4)
        render = array(view['render'],w*h*4,'uint8').reshape(h,w,4)
        coverage = render[:,:,3] > 127
        photo, render = [cv2.cvtColor(img,cv2.COLOR_RGBA2BGR) for img in (photo,render)]
        depth = None
        if view.get('depth') is not None:
            depth = array(view['depth'],w*h,'<u2').reshape(h,w).astype('float32') * .001
            depth[~coverage] = 0
        revision.update(json.dumps(view, sort_keys=True, separators=(',',':'), allow_nan=False).encode())
        camera = recover(render, photo, K, depth)
        if camera['mode'] != 'unresolved':
            rectified, valid, coverage = warp(render, coverage, K, camera, depth)
            if (valid & coverage).mean() < .18:
                camera = dict(mode='unresolved', reason='Too little common image area. Capture a closer view.',
                              rotation=None,translation=None,inliers=0,heldOut=0,errorPx=None)
            else:
                render = rectified
                targets = project_targets(view['targets'], K, np.asarray(camera['rotation']),
                                          None if camera['translation'] is None else np.asarray(camera['translation']),
                                          w,h,valid)
                aligned.append(dict(frame=frame,photo=photo,render=render,valid=valid,coverage=coverage,targets=targets))
        out.append(dict(frame=frame,photo=image_url(photo),render=image_url(render),width=w,height=h,camera=camera))
    return dict(revision=revision.hexdigest(),views=out,issues=compare(aligned) if aligned else [])


if __name__ == '__main__':
    cv2.setNumThreads(1)
    try:
        raw = sys.stdin.buffer.read(LIMIT + 1)
        require(len(raw) <= LIMIT)
        result = review(json.loads(raw))
        print(json.dumps(result, allow_nan=False, separators=(',', ':')))
    except (ValueError, KeyError, TypeError, OverflowError, cv2.error, IndexError, RecursionError):
        sys.exit(2)
