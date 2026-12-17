"""Render a field checkpoint into synthetic novel images and a metric, colored glTF point set.
Point extraction reads learned density, color and calibrated poses only. Training used measured geometry priors.
"""

import argparse
import json
import struct
import time
from pathlib import Path

import numpy as np
import torch

from field import Field, image, joint_checkpoint, predict, rays


def pack_glb(p, positions, colors):
    # glTF COLOR_0 is linear, while color predictions use the source image's sRGB values.
    linear = np.where(colors <= 0.04045, colors / 12.92, ((colors + 0.055) / 1.055) ** 2.4)
    xyz = np.asarray(positions, dtype="<f4")
    n = len(xyz)
    assert n > 0 and xyz.shape == (n, 3) and np.isfinite(xyz).all() and np.isfinite(linear).all()
    rgba = np.full((n, 4), 255, np.uint8)
    rgba[:, :3] = (np.clip(linear, 0, 1) * 255 + 0.5).astype(np.uint8)
    raw = xyz.tobytes() + rgba.tobytes()
    doc = {
        "asset": {"version": "2.0", "generator": "Companion Scan / synthetic OpenXR NeRF export"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": "Radiance field density peaks"}],
        "meshes": [
            {
                "primitives": [
                    {"mode": 0, "attributes": {"POSITION": 0, "COLOR_0": 1}, "material": 0}
                ],
                "extras": {
                    "source": "learned-density estimate",
                    "frame": "OpenXR STAGE",
                    "units": "metre",
                    "up": "+Y",
                    "forward": "-Z",
                    "forMeasurement": False,
                },
            }
        ],
        "materials": [
            {
                "extensions": {"KHR_materials_unlit": {}},
                "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": 1},
            }
        ],
        "extensionsUsed": ["KHR_materials_unlit"],
        "buffers": [{"byteLength": len(raw)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": xyz.nbytes, "target": 34962},
            {"buffer": 0, "byteOffset": xyz.nbytes, "byteLength": rgba.nbytes, "target": 34962},
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": n,
                "type": "VEC3",
                "min": xyz.min(0).tolist(),
                "max": xyz.max(0).tolist(),
            },
            {
                "bufferView": 1,
                "componentType": 5121,
                "count": n,
                "type": "VEC4",
                "normalized": True,
            },
        ],
    }
    js = json.dumps(doc, separators=(",", ":")).encode("ascii")
    js += b" " * ((-len(js)) % 4)
    p.write_bytes(
        struct.pack("<4sIII4s", b"glTF", 2, 28 + len(js) + len(raw), len(js), b"JSON")
        + js
        + struct.pack("<I4s", len(raw), b"BIN\0")
        + raw
    )
    return doc["accessors"][0]


def merge_hits(hits, voxel):
    # Retain points observed by at least two distinct left-camera samples. A stereo pair alone never counts twice.
    cells = np.floor(hits[:, :3] / voxel).astype(np.int64)
    assert np.max(abs(cells)) < 2**19
    packed = ((cells[:, 0] + 2**19) << 40) | ((cells[:, 1] + 2**19) << 20) | (cells[:, 2] + 2**19)
    order = np.lexsort((hits[:, 6], packed))
    packed = packed[order]
    hits = hits[order]
    starts = np.r_[True, packed[1:] != packed[:-1]]
    i = np.flatnonzero(starts)
    distinct = starts.copy()
    distinct[1:] |= hits[1:, 6] != hits[:-1, 6]
    counts = np.add.reduceat(distinct.astype(np.int32), i)
    total = np.add.reduceat(hits[:, 7], i)
    mean = np.add.reduceat(hits[:, :6] * hits[:, 7:8], i, axis=0) / total[:, None]
    return mean[counts >= 2], counts[counts >= 2]


def peak_depth(weights, z):
    """Depth along each normalized ray. Reject fog, weak peaks and far clipping."""
    best = weights.argmax(1)
    samples = weights.shape[1]
    window = (torch.arange(samples, device=weights.device)[None, :] - best[:, None]).abs() <= 3
    peak = weights * window
    confidence = peak.sum(1)
    depth = (z * peak).sum(1) / confidence.clamp(min=1e-6)
    keep = (confidence > 0.32) & (weights.sum(1) > 0.7) & (depth > 0.18) & (best < samples - 2)
    return depth, confidence, keep


@torch.no_grad()
def export(checkpoint, width, samples, preview, voxel, *, device="cuda"):
    stats = json.loads((checkpoint / "metrics.json").read_text())
    state = torch.load(checkpoint / "field.pt", weights_only=True, map_location="cpu")
    joint = joint_checkpoint(state)
    net = Field(state["center"], state["radius"], state["res"], joint=joint, device=device).to(
        device
    )
    net.load_state_dict(state["state"])
    net.eval()
    start = time.monotonic()
    target = checkpoint / "render"
    target.mkdir(exist_ok=True)
    views = []
    for i, camera in enumerate(state["novel"]):
        rs = rays(camera, preview, device)
        pic = image(predict(net, rs, samples), preview)
        file = f"view-{i:03}.png"
        pic.save(target / file)
        k = camera["K"]
        sx = pic.width / k[4]
        sy = pic.height / k[5]
        views.append(
            {
                "file_path": "render/" + file,
                "transform_matrix": camera["T"],
                "fl_x": sx * k[0],
                "fl_y": sy * k[1],
                "cx": sx * k[2],
                "cy": sy * k[3],
                "w": pic.width,
                "h": pic.height,
                "between": camera["between"],
            }
        )
    (checkpoint / "novel-cameras.json").write_text(json.dumps({"frames": views}, indent=2) + "\n")
    hits = []
    seen = 0
    unique = []
    for cam in stats["manifest"]:
        if cam["eye"] != 0:
            continue
        pos = np.array(cam["T"])[:3, 3]
        if any(np.linalg.norm(pos - prev) < 0.015 for prev in unique):
            continue
        unique.append(pos)
        for r in rays(cam, width, device).split(4096):
            rgb, w, z = net(r, samples, False, surface=joint)
            seen += len(r)
            depth, confidence, keep = peak_depth(w, z)
            xyz = r[:, :3] + depth[:, None] * r[:, 3:]
            values = torch.cat(
                [
                    xyz,
                    rgb,
                    torch.full_like(confidence[:, None], len(unique) - 1),
                    confidence[:, None],
                ],
                1,
            )
            hits.append(values[keep])
    samples_kept = torch.cat(hits, 0).cpu().numpy()
    assert len(samples_kept) > 0
    points, support = merge_hits(samples_kept, voxel)
    if len(points) > 260000:
        idx = np.argsort(-support, kind="stable")[:260000]
        points = points[idx]
        support = support[idx]
    pos = pack_glb(checkpoint / "field-points.glb", points[:, :3], points[:, 3:6])
    proof = {
        "method": "shared field learned surface channel opacity peak, multiple left origins per voxel"
        if joint
        else "weighted neighborhood of peak volume-rendering contribution, multiple left origins per voxel",
        "interpretation": "Learned density estimate in OpenXR STAGE, metres, Y up. No accuracy or survey guarantee.",
        "points": pos["count"],
        "min": pos["min"],
        "max": pos["max"],
        "voxel_m": voxel,
        "origins": len(unique),
        "rays": seen,
        "integrations": samples,
        "ray_width": width,
        "device": device,
        "filtered_hits": len(samples_kept),
        "min_support": int(support.min()),
        "mean_support": float(np.mean(support)),
        "preview_width": preview,
        "preview_count": len(views),
        "elapsed": time.monotonic() - start,
    }
    (checkpoint / "geometry.json").write_text(json.dumps(proof, indent=2) + "\n")
    print(proof, flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("checkpoint", type=Path)
    p.add_argument("--ray-width", type=int, default=156)
    p.add_argument("--samples", type=int, default=176)
    p.add_argument("--preview", type=int, default=840)
    p.add_argument("--voxel", type=float, default=0.04)
    p.add_argument("--cpu", action="store_true", help="Use CPU for a small replay or test")
    a = p.parse_args()
    torch.set_num_threads(2)
    torch.set_float32_matmul_precision("high")
    export(
        a.checkpoint, a.ray_width, a.samples, a.preview, a.voxel, device="cpu" if a.cpu else "cuda"
    )
