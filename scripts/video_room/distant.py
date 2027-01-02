"""Build one bounded distant colour layer from reviewed openings in training photos.

The room still trains against its original calibrated seed. No reference from
the return walk may enter this module. Directions are in the solver's world
frame, not relative to the eventual starting camera.
"""
import math

import cv2
import numpy as np


def _require(ok):
    if not ok:
        raise ValueError('Cannot verify distant scenery. Pick unobstructed panes seen from more positions.')


def _rays(f, x, y):
    local = np.column_stack(((x+.5-f['cx'])/f['fl_x'], (f['cy']-.5-y)/f['fl_y'], -np.ones(len(x))))
    return local @ np.asarray(f['transform_matrix'])[:3, :3].T


def _unit(v):
    length = np.linalg.norm(v)
    _require(length > .01)
    return v / length


def _lens(frames, masks):
    groups = []
    for f, mask in zip(frames, masks):
        step = max(1, max(mask.shape)//170)
        y, x = np.nonzero(mask[::step, ::step])
        if len(x):
            a = _rays(f, x*step, y*step)
            groups.append(a/np.linalg.norm(a, axis=1)[:, None])
    _require(len(groups) >= 3)
    rays = np.concatenate(groups)
    back = -_unit(np.mean(rays, axis=0))
    up = np.mean([np.asarray(f['transform_matrix'])[:3, 1] for f in frames], axis=0)
    right = _unit(np.cross(up, back))
    axes = np.column_stack((right, np.cross(back, right), back))
    points = rays @ axes
    _require(np.all(points[:, 2] < -.35))
    uv = points[:, :2]/(-points[:, 2:])*[1, -1]
    lo, hi = uv.min(axis=0)-.025, uv.max(axis=0)+.025
    sx, sy = hi-lo
    # Leave room in the existing 256 KiB report for hashes and diagnostics.
    focal = min(math.sqrt(44000/(sx*sy)), 512/max(sx, sy), 8192)
    w, h = int(sx*focal), int(sy*focal)
    _require(min(w, h) >= 8)
    return axes, w, h, focal, -lo*focal


def _uv(rays, axes, fx, fy, cx, cy, width, height):
    local = rays @ axes
    z = -local[:, 2]
    u = cx-.5 + fx*local[:, 0]/np.maximum(z, .001)
    v = cy-.5 - fy*local[:, 1]/np.maximum(z, .001)
    valid = (z > 0) & (u >= 0) & (v >= 0) & (u <= width-1) & (v <= height-1)
    return np.flatnonzero(valid), u[valid].astype('f'), v[valid].astype('f')


def _image(train, f):
    im = cv2.imread(str(train/f['file_path']))
    _require(im is not None and im.shape == (f['h'], f['w'], 3))
    return im


def _consensus(train, frames, masks, lens):
    axes, w, h, focal, (cx, cy) = lens
    y, x = np.indices((h, w)).reshape(2, -1)
    rays = np.column_stack(((x+.5-cx)/focal, (cy-.5-y)/focal, -np.ones(len(x)))) @ axes.T
    rays /= np.linalg.norm(rays, axis=1)[:, None]
    colours = np.full((len(frames), h*w, 3), np.nan, dtype='f')
    poses = np.array([f['transform_matrix'] for f in frames])
    origins = poses[:, :3, 3]
    baseline = np.linalg.norm(np.ptp(origins, axis=0))
    _require(baseline > 1e-6)
    for i, (f, m) in enumerate(zip(frames, masks)):
        if not m.any():
            continue
        ids, u, v = _uv(rays, poses[i, :3, :3], f['fl_x'], f['fl_y'],
                        f['cx'], f['cy'], f['w'], f['h'])
        # Require a footprint inside the reviewed opening. Do not sample the frame.
        inner = cv2.erode(m.astype('uint8'), np.ones((3, 3), np.uint8))
        inside = inner[np.rint(v).astype(int), np.rint(u).astype(int)] > 0
        image = _image(train, f)
        # OpenCV requires both output dimensions below 32767.
        for chunk in np.array_split(np.flatnonzero(inside), 2):
            if chunk.size:
                pixels = cv2.remap(image, u[chunk, None], v[chunk, None], cv2.INTER_LINEAR)
                colours[i, ids[chunk]] = pixels[:, 0, ::-1]
    # Median across real photographs, not a spherical extrapolation from a
    # single image. At least three observations must agree, including views
    # separated transverse to the ray. A stationary turn cannot qualify.
    occupied = np.isfinite(colours[:, :, 0]).sum(0) >= 3
    rgb = np.zeros((w*h, 3), dtype='f')
    rgb[occupied] = np.nanmedian(colours[:, occupied], axis=0)
    agree = (np.abs(colours-rgb).max(axis=2) <= 32) & occupied
    first = origins[np.argmax(agree, axis=0)]
    travel = np.zeros(w*h)
    for pos, use in zip(origins, agree):
        ids = np.flatnonzero(use)
        separation = np.cross(pos-first[ids], rays[ids])
        travel[ids] = np.maximum(travel[ids], np.linalg.norm(separation, axis=1))
    valid = (agree.sum(0) >= 3) & (travel >= .06*baseline)
    _require(valid.sum() >= 128)
    rgba = np.zeros((w*h, 4), dtype=np.uint8)
    rgba[valid, :3] = np.rint(rgb[valid])
    rgba[valid, 3] = 255
    return rgba.reshape(h, w, 4)


def separate(train, frames, polygons, rasterize):
    """Label only verified distant pixels transparent for Brush, keeping indoor evidence."""
    masks = [rasterize(f, polygons) for f in frames]
    _require(all(m.mean() < .55 for m in masks))
    lens = _lens(frames, masks)
    axes, w, h, focal, (cx, cy) = lens
    rgba = _consensus(train, frames, masks, lens)
    total = cleared = 0
    for f, mask in zip(frames, masks):
        im = _image(train, f)
        y, x = np.nonzero(mask)
        total += len(x)
        ids, u, v = _uv(_rays(f, x, y), axes, focal, focal, cx, cy, w, h)
        ref = rgba[np.rint(v).astype(int), np.rint(u).astype(int)]
        # Foreground occluders and inconsistent colours stay in the model.
        diff = np.abs(im[y[ids], x[ids], ::-1].astype(float)-ref[:, :3]).max(axis=1)
        remove = ids[(ref[:, 3] > 0) & (diff <= 48)]
        cleared += len(remove)
        out = cv2.cvtColor(im, cv2.COLOR_BGR2BGRA)
        out[y[remove], x[remove]] = 0
        _require(cv2.imwrite(str(train/f['file_path']), out, [cv2.IMWRITE_PNG_COMPRESSION, 1]))
    _require(cleared >= .6*total)
    return dict(axes=axes, rgba=rgba, fx=focal, fy=focal, cx=cx, cy=cy)
