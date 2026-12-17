"""Render a saved tri-plane radiance field with NumPy and Pillow. No PyTorch, GPU, network or source images required."""

import argparse
import json
import os
import time
from pathlib import Path

for key in ("VECLIB_MAXIMUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "OMP_NUM_THREADS"):
    os.environ.setdefault(key, "1")
import numpy as np
from PIL import Image


def load_model(path):
    with np.load(path, allow_pickle=False) as model:
        return {key: model[key].astype(np.float32) for key in model}


def camera_rays(cam, width):
    w, h = cam["w"], cam["h"]
    height = round(h * width / w)
    y, x = np.mgrid[0:height, 0:width].astype(np.float32)
    T = np.array(cam["transform_matrix"], np.float32)
    assert T.shape == (4, 4) and np.allclose(T[:3, :3].T @ T[:3, :3], np.eye(3), atol=1e-3)
    local = np.stack(
        [
            ((x + 0.5) * w / width - cam["cx"]) / cam["fl_x"],
            (cam["cy"] - (y + 0.5) * h / height) / cam["fl_y"],
            -np.ones_like(x),
        ],
        -1,
    )
    world = local.reshape(-1, 3) @ T[:3, :3].T
    return T[:3, 3], world / np.linalg.norm(world, axis=-1, keepdims=True)


def sample(plane, x, y):
    scale = (plane.shape[1] - 1) * 0.5
    px = np.clip((x + 1) * scale, 0, 2 * scale)
    py = np.clip((y + 1) * scale, 0, 2 * scale)
    i = np.minimum(px.astype(np.int32), plane.shape[1] - 2)
    j = np.minimum(py.astype(np.int32), plane.shape[1] - 2)
    a = (px - i).astype(np.float32)[:, None]
    b = (py - j).astype(np.float32)[:, None]
    r = plane.transpose(1, 2, 0)
    return (r[j, i] * (1 - a) + r[j, i + 1] * a) * (1 - b) + (
        r[j + 1, i] * (1 - a) + r[j + 1, i + 1] * a
    ) * b


def sigmoid(x):
    return 1 / (1 + np.exp(-np.clip(x, -60, 60)))


def integrate(m, o, d, n):
    radius = m["radius"]
    center = m["center"]
    if not np.all(abs(o - center) < radius):
        raise ValueError("Camera outside field bounds")
    bound = (center - o + np.where(d >= 0, radius, -radius)) / np.where(abs(d) > 1e-7, d, 1e-7)
    dt = np.maximum(bound.min(1, keepdims=True) - 0.12, 0.05) / n
    z = 0.12 + dt * (np.arange(n, dtype=np.float32) + 0.5)[None, :]
    q = (o + d[:, None, :] * z[..., None] - center) / radius
    x, y, w = q.reshape(-1, 3).T
    h = np.concatenate(
        [
            sample(m["coarse"][i], a, b) + 0.4 * sample(m["planes"][i], a, b)
            for i, (a, b) in enumerate(((x, y), (y, w), (x, w)))
        ],
        1,
    )
    h = h @ m["body.0.weight"].T + m["body.0.bias"]
    h = h * sigmoid(h)
    h = (h @ m["body.2.weight"].T + m["body.2.bias"]).reshape(len(d), n, 16)
    density = np.logaddexp(0, h[..., 0] - 2)
    features = h[..., 1:] * (1 + 0.2 * np.tanh(d @ m["reflect.weight"].T)[:, None, :])
    head = m["color.0.weight"]
    rgb = sigmoid(features.reshape(-1, 15) @ head[:, :15].T + head[:, 15]).reshape(len(d), n, 3)
    tau = density * dt
    t = np.exp(-np.cumsum(tau, axis=1))
    weight = (1 - np.exp(-tau)) * np.concatenate([np.ones_like(t[:, :1]), t[:, :-1]], 1)
    return (weight[..., None] * rgb).sum(1) + t[:, -1:] * sigmoid(m["bg"])


def render(model, cam, width=168, samples=88, batch=512):
    o, d = camera_rays(cam, width)
    out = np.concatenate(
        [integrate(model, o, d[a : a + batch], samples) for a in range(0, len(d), batch)]
    )
    assert np.isfinite(out).all()
    return Image.fromarray((out.clip(0, 1).reshape(-1, width, 3) * 255 + 0.5).astype(np.uint8))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("room", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--cameras", type=Path)
    p.add_argument("--view", type=int, default=0)
    p.add_argument("--width", type=int, default=168)
    p.add_argument("--samples", type=int, default=88)
    args = p.parse_args()
    camera = json.loads((args.cameras or args.room / "novel-cameras.json").read_text())["frames"][
        args.view
    ]
    start = time.monotonic()
    pic = render(load_model(args.room / "field.npz"), camera, args.width, args.samples)
    pic.save(args.output)
    print(pic.size, round(time.monotonic() - start, 2), "s")
