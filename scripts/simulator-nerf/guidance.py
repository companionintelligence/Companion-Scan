"""Reproject immutable native triangle and measured plane priors into each calibrated camera."""

import ctypes
import hashlib
import json
from functools import lru_cache
from pathlib import Path

import numpy as np
import torch

from geometry_check import inside


def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def load(root):
    folder = root / "bounds"
    spaces = json.loads((folder / "spaces.json").read_text())["spaces"]
    (mesh,) = [s for s in spaces if s.get("label") == "GLOBAL_MESH" and s.get("meshFile")]
    file = folder / mesh["meshFile"]
    assert not file.is_symlink() and file.resolve().parent == folder.resolve()
    assert (
        0 < mesh["vertices"] < 5000000
        and 0 < mesh["indices"] <= 30000000
        and mesh["indices"] % 3 == 0
    )
    assert file.stat().st_size == 12 * mesh["vertices"] + 4 * mesh["indices"]
    v = np.fromfile(file, dtype="<f4", count=3 * mesh["vertices"]).reshape(-1, 3)
    faces = np.fromfile(file, dtype="<u4", offset=v.size * 4).reshape(-1, 3)
    assert np.isfinite(v).all() and faces.max() < len(v)
    q = np.array(mesh["rotation"])
    assert abs(np.linalg.norm(q) - 1) < 0.001
    q = q / np.linalg.norm(q)
    u = q[:3]
    v = v + 2 * np.cross(u, np.cross(u, v) + q[3] * v) + np.asarray(mesh["origin"])
    assert np.isfinite(v).all() and np.abs(v).max() < 500
    ref = folder / "floor-reference.json"
    planes = json.loads(ref.read_text())
    assert "Simulator" in planes["source"]
    return (
        v,
        faces,
        planes,
        {
            "mesh_sha256": sha(file),
            "spaces_sha256": sha(folder / "spaces.json"),
            "reference_sha256": sha(ref),
            "triangles": len(faces),
            "vertices": len(v),
        },
    )


def domain(root, detail=False, *, margin=None):
    _, _, ref, _ = load(root)
    # Use only measured stage boundaries for the field domain. Keep margins for registration noise.
    vertices = np.concatenate([np.asarray(ref[k]["worldXYZ"]) for k in ["floor", "ceiling"]])
    pad = [3.8, 0.65, 3.8] if detail else [0.6, 0.38, 0.38]
    if margin is not None:
        if detail or not 0.55 <= margin <= 10:
            raise ValueError("Joint horizontal margin must be between 0.55 and 10 metres")
        pad = [margin, 0.65, margin]
    lo = vertices.min(0) - pad
    hi = vertices.max(0) + pad
    lo = np.minimum(lo, vertices.min(0) - 0.55)
    hi = np.maximum(hi, vertices.max(0) + 0.55)
    return 0.5 * (hi + lo), 0.5 * (hi - lo)


def zmap(tris, k, w):
    fx, fy, cx, cy, sx, sy = k
    h = round(w * sy / sx)
    assert 0 < w <= 8192 and 0 < h <= 8192 and max(fx, fy, cx, cy) < 1e5
    assert tris.dtype == np.float32 and tris.flags.c_contiguous and tris.shape[1:] == (3, 3)
    z = np.full((h, w), np.inf, dtype="f")
    rasterizer()(
        w,
        h,
        ctypes.c_float(fx * w / sx),
        ctypes.c_float(fy * h / sy),
        ctypes.c_float(cx * w / sx),
        ctypes.c_float(cy * h / sy),
        len(tris),
        ctypes.c_void_p(tris.ctypes.data),
        ctypes.c_void_p(z.ctypes.data),
    )
    return z


@lru_cache(maxsize=1)
def rasterizer():
    fn = ctypes.CDLL(str(Path(__file__).with_name("raster.so").resolve())).raster
    fn.restype = None
    return fn


def priors(
    root,
    data,
    width,
    rays,
    center,
    radius,
    detail=False,
    *,
    joint=False,
    landmarks=None,
    envelope=False,
):
    if (detail and joint) or (landmarks and not joint) or (envelope and not landmarks):
        raise ValueError("Envelope requires joint training with training-only landmarks")
    tolerance = 0.20 if landmarks else 0.12
    v, f, planes, proof = load(root)
    stats = np.zeros(6, np.int64)
    # Window glass and open doors are photometrically ambiguous. Detail masks them;
    # joint training reduces trust when the aperture lies in front of a hit.
    portals = []
    for item in json.loads((root / "bounds/spaces.json").read_text())["spaces"]:
        if (
            not (detail or joint)
            or item.get("label") not in ("DOOR_FRAME", "WINDOW_FRAME")
            or not item.get("box2")
        ):
            continue
        q = np.array(item["rotation"])
        q = q / np.linalg.norm(q)
        u = q[:3]
        rotation = np.eye(3) + 2 * np.cross(u, np.cross(u, np.eye(3)) + q[3] * np.eye(3))
        portals.append((np.array(item["origin"], dtype="f"), rotation.astype("f"), item["box2"]))
    gated = 0
    results = []
    for i, cam in enumerate(data):
        T = np.asarray(cam["T"])
        V = (v - T[:3, 3]) @ T[:3, :3] * np.array([1, -1, -1])
        z = zmap(np.ascontiguousarray(V[f], np.float32), cam["K"], width)
        h, w = z.shape
        # Convert camera Z to distance along normalized rays. Mask abrupt depth edges and near clipping.
        r = rays[i].cpu().numpy()
        d = r[:, 3:]
        o = T[:3, 3].astype("f")
        assert np.all(np.abs(o - center) < radius - 0.05)
        t = z.ravel() / np.maximum(0.01, -np.sum(d * T[:3, 2].astype("f"), axis=1))
        native = np.isfinite(t)
        confidence = np.where(native, 0.14 if detail else 0.80, 0).astype("f")
        for plane, key in enumerate(("floor", "ceiling")):
            ref = planes[key]
            dy = d[:, 1]
            dep = (ref["elevationM"] - o[1]) / np.where(np.abs(dy) > 0.04, dy, 1e-5)
            possible = (dep > 0.1) & (dep < t + tolerance) & (np.abs(dy) > 0.04)
            idx = np.flatnonzero(possible)
            xz = (o + dep[idx, None] * d[idx])[:, [0, 2]]
            idx = idx[inside(xz, np.array(ref["xz"]))]
            agrees = np.abs(dep[idx] - t[idx]) < tolerance
            # Never overwrite a closer, occluding surface. Only promote a plane if it agrees or fills a hole.
            adopt = agrees | (~native[idx])
            idx = idx[adopt]
            agrees = agrees[adopt]
            t[idx] = dep[idx]
            confidence[idx] = np.where(agrees, 1.0, 0.60) * np.clip(np.abs(dy[idx]) * 4, 0.4, 1)
            stats[1 + plane] += len(idx)
        valid = np.isfinite(t) & (t > 0.13) & (t < 60)
        t = np.where(valid, t, 0.0)
        valid &= np.all(np.abs(o + t[:, None] * d - center) < radius - 0.02, axis=1)
        depth = t.reshape(h, w)
        edge = np.zeros_like(depth, dtype=bool)
        for axis in (0, 1):
            for k in (-1, 1):
                edge |= np.abs(depth - np.roll(depth, k, axis=axis)) > 0.05 + 0.04 * depth
        for origin, R, box in portals:
            x, y, w, h = box
            delta = o - origin
            denom = np.sum(d * R[2], axis=1)
            dep = -np.dot(delta, R[2]) / np.where(np.abs(denom) > 1e-5, denom, 0.00001)
            candidate = np.flatnonzero((dep > 0.10) & (dep < t + 0.2) & valid)
            hits = (delta + dep[candidate, None] * d[candidate]) @ R[:2].T
            inside_box = np.all(
                (hits >= [x - 0.12, y - 0.12]) & (hits <= [x + w + 0.12, y + h + 0.12]), axis=1
            )
            keep = candidate[inside_box]
            gated += int(np.count_nonzero(confidence[keep]))
            confidence[keep] *= 0.70 if joint else 0.0
        confidence[~valid | edge.ravel()] = 0
        stats[0] += len(t)
        stats[3] += native.sum()
        stats[4] += edge.sum()
        stats[5] += (confidence > 0).sum()
        results.append(np.stack([t, confidence], 1))
    proof.update(
        dict(
            zip(
                [
                    "rays",
                    "floor_support",
                    "ceiling_support",
                    "mesh_hits",
                    "edge_masked",
                    "confident",
                ],
                map(int, stats),
            )
        )
    )
    proof.update(apertures=len(portals), aperture_gated=gated)
    proof.update(
        method="Native triangle first intersections with stage plane support and depth-edge masking. Supervision only. Rendering and point extraction use learned opacity."
    )
    targets = torch.as_tensor(np.stack(results), dtype=torch.float32, device=rays.device)
    if joint:
        proof["plane_tolerance_m"] = tolerance
    if landmarks:
        from game_support import condition

        return condition(targets, root, data, width, proof, center, radius, landmarks, envelope)
    return targets, proof
