"""Training-only optical support for unreliable proxy walls in the replayed game room."""

import hashlib
import io
import json

import numpy as np
import torch

from field import split


def training_points(path, frames):
    """Bind the landmarks to the exact initial left-eye training split, never the holdout."""
    if path.suffix != ".npy" or path.stat().st_size > 1_250_000:
        raise ValueError("Expected a bounded training point array")
    raw = path.read_bytes()
    metadata = json.loads(path.with_suffix(".json").read_text())
    digest = hashlib.sha256(raw).hexdigest()
    if metadata["sha256"] != digest:
        raise ValueError("Training points changed after triangulation")
    train, *_ = split(frames)
    selected = [frames[i] for i in train if frames[i]["eye"] == 0]
    indices = [f["index"] for f in selected]
    images = [{"source": f["source"], "sha256": f["sha256"]} for f in selected]
    if (
        len(indices) != 48
        or metadata["eye"] != "left"
        or metadata["indices"] != indices
        or metadata["images"] != images
    ):
        raise ValueError("Landmarks must match only the initial 48 left-eye training images")
    if not raw.startswith(b"\x93NUMPY"):
        raise ValueError("Expected a single NumPy array")
    xyz = np.load(io.BytesIO(raw), allow_pickle=False)
    if (
        xyz.ndim != 2
        or xyz.shape[1] != 3
        or not 300 < len(xyz) < 50000
        or xyz.dtype.kind != "f"
        or not np.isfinite(xyz).all()
    ):
        raise ValueError("Expected finite floating-point XYZ landmarks")
    return xyz, digest, indices


def condition(out, root, frames, width, proof, center, radius, path, envelope=False):
    """Project initial-train multiview landmarks with bounded, occlusion-limited support."""
    raw, digest, indices = training_points(path, frames)
    points = raw[(np.abs(raw - center) < radius - 0.05).all(1)]
    if len(points) <= 300:
        raise ValueError("Insufficient landmarks inside the registered domain")
    stats = {
        "input_points": len(raw),
        "in_bounds": len(points),
        "sha256": digest,
        "train_left_indices": indices,
        "sparse_supported_rays": 0,
        "optical_tether_rays": 0,
        "measured_plane_rays": 0,
        "method": "SIFT triangulation from initial training left images only, projected into each camera. Six-pixel disk, foreground z-buffer, 0.65 m occlusion gate. Preserve strong plane priors unless limited by the optional envelope.",
    }
    if envelope:
        ref = json.loads((root / "bounds/floor-reference.json").read_text())
        stats.update(envelope_inset_m=0.037, limited_priors=0)
    all_targets = []
    dy, dx = np.indices((13, 13)) - 6
    keep = dx * dx + dy * dy <= 36
    dx, dy = dx[keep], dy[keep]
    if len(frames) != len(out):
        raise ValueError("Camera and prior counts differ")
    for frame, array in zip(frames, out.cpu().numpy()):
        T = np.asarray(frame["T"])
        fx, fy, cx, cy, w, h = frame["K"]
        height = round(h * width / w)
        local = (points - T[:3, 3]) @ T[:3, :3]
        local = local[local[:, 2] < -0.16]
        u = ((cx + fx * local[:, 0] / -local[:, 2]) * (width / w)).astype(np.int64)
        v = ((cy - fy * local[:, 1] / -local[:, 2]) * (height / h)).astype(np.int64)
        xx = u[:, None] + dx
        yy = v[:, None] + dy
        ok = (xx >= 0) & (yy >= 0) & (xx < width) & (yy < height)
        rr, cc = np.nonzero(ok)
        pixel = xx[rr, cc] + yy[rr, cc] * width
        dep = np.linalg.norm(local, axis=1)[rr]
        default, conf = array.T
        valid = (default[pixel] == 0) | (dep <= default[pixel] + 0.65)
        pixel = pixel[valid]
        dep = dep[valid]
        # Favor the nearest image sample center, breaking ties using the frontmost depth.
        d2 = dx[cc[valid]] ** 2 + dy[cc[valid]] ** 2
        nearest = np.full(len(conf), np.inf)
        np.minimum.at(nearest, pixel, d2)
        keep = d2 == nearest[pixel]
        projected = np.full(len(conf), np.inf)
        np.minimum.at(projected, pixel[keep], dep[keep])
        hits = np.isfinite(projected)
        # 1 and .60 denote measured surfaces with/without supporting triangles.
        plane = (conf > 0.95) | np.isclose(conf, 0.60)
        hits &= ~plane
        trust = np.where(plane, conf, conf * 0.13)
        prior = np.where(hits, projected, default)
        trust[hits] = 0.86
        photo = (~plane & ~hits).astype(np.float32)
        channels = [prior, trust, photo]
        if envelope:
            limit = envelope_limit(frame, width, ref)
            stats["limited_priors"] += int(((prior > limit) & (trust > 0)).sum())
            channels[0] = np.minimum(prior, limit)
            channels.extend([limit, prior])
        result = np.stack(channels, axis=1).astype("f")
        assert np.isfinite(result).all()
        all_targets.append(result)
        stats["sparse_supported_rays"] += int(hits.sum())
        stats["optical_tether_rays"] += int(photo.sum())
        stats["measured_plane_rays"] += int(plane.sum())
    proof["training_landmarks"] = stats
    return torch.as_tensor(np.stack(all_targets), device=out.device), proof


def envelope_limit(frame, width, ref, inset=0.037):
    """First forward exit from a simple, possibly concave stage polygon and its two measured horizontal planes."""
    T = np.asarray(frame["T"], np.float64)
    fx, fy, cx, cy, w, h = frame["K"]
    height = round(h * width / w)
    yy, xx = np.indices((height, width), dtype=np.float64)
    local = np.stack(
        [
            ((xx + 0.5) * w / width - cx) / fx,
            (cy - (yy + 0.5) * h / height) / fy,
            -np.ones_like(xx),
        ],
        -1,
    )
    ray = local.reshape(-1, 3) @ T[:3, :3].T
    ray /= np.linalg.norm(ray, axis=1, keepdims=True)
    origin = T[:3, 3]
    poly = np.asarray(ref["floor"]["xz"], np.float64)
    y0, y1 = [ref[k]["elevationM"] for k in ("floor", "ceiling")]
    x, y, z = origin
    if (
        not y0 < y < y1
        or poly.ndim != 2
        or poly.shape[1] != 2
        or len(poly) < 3
        or not np.isfinite(poly).all()
    ):
        raise ValueError("Invalid camera height or floor boundary")
    u, v, w = ray.T
    enter = np.where(v > 0, y1 - y, y0 - y)
    hit = np.divide(enter, v, out=np.full_like(v, np.inf), where=np.abs(v) > 1e-9)
    limit = hit.copy()
    within = False
    for a, b in zip(poly, np.roll(poly, -1, axis=0)):
        dx, dz = b - a
        length = np.hypot(dx, dz)
        if length < 1e-8:
            continue
        if ((a[1] > z) != (b[1] > z)) and x < (z - a[1]) * dx / dz + a[0]:
            within = not within
        rx, rz = a[0] - x, a[1] - z
        det = u * dz - w * dx
        den = np.where(np.abs(det) > 1e-9, det, 1.0)
        t = (rx * dz - rz * dx) / den
        frac = (rx * w - rz * u) / den
        ok = (np.abs(det) > 1e-9) & (frac >= -1e-8) & (frac <= 1 + 1e-8) & (t > 0) & (t < hit)
        hit[ok] = t[ok]
        # Bias the learned surface slightly inward to offset discrete integration error.
        limit[ok] = t[ok] - inset / np.maximum(np.abs(det[ok]) / length, 0.20)
    if not within:
        raise ValueError("Envelope prior requires each camera to lie inside the floor perimeter")
    if not np.isfinite(limit).all() or limit.min() <= 0.13:
        raise ValueError("Envelope reaches the near plane")
    return limit.astype("f")
