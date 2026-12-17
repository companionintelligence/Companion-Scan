"""Fit the same compact field on calibrated captures of variable size and aspect.

Inputs are bounded RGB rasters, measured optical-axis distances and OpenGL
transforms from the room worker. This script never loads a user checkpoint.
"""
import json
import math
import os
from pathlib import Path
import sys

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent / "simulator-nerf"))
from field import Field, backward_loss, rays, tensor


def load_views(root, device):
    frames = json.loads((root / "views.json").read_text())
    data = []
    limits = []
    for i, frame in enumerate(frames):
        w = frame["K"][4]
        r = rays(frame, w, device)
        col = np.fromfile(root / f"{i}.rgb", np.uint8).reshape(-1, 3)
        z = tensor(np.fromfile(root / f"{i}.z", "<f4"), device)
        # Negative depth marks excluded moving pixels. Zero is still a valid
        # photograph with no measured depth. Never train on a masked color.
        keep = z >= 0
        r, col, z = r[keep], col[keep.cpu().numpy()], z[keep]
        if len(z) == 0:
            continue
        # The z-buffer stores axial depth. Field samples use metric distance
        # along a normalized ray, notably different near wide-angle image edges.
        distance = z / (r[:, 3:] @ -tensor(frame["T"], device)[:3, 2])
        known = (distance > 0.12) & (distance < 32)
        d = torch.where(known, distance, torch.zeros_like(z))
        g = torch.stack([d, known.float(), (~known).float()], 1)
        data.append((r, tensor(col, device) / 255, g))
        limits.append(r[:1, :3])
        if known.any():
            limits.append((r[known, :3] + d[known, None] * r[known, 3:])[::8])
    if not data:
        raise ValueError('No static image samples remain')
    r, y, g = (torch.cat(parts) for parts in zip(*data))
    bounds = torch.cat(limits)
    lo, hi = bounds.amin(0), bounds.amax(0)
    # The domain bounds the numerical search. It adds no faces or measurements.
    radius = (hi - lo) / 2 + (0.8 if g[:, 1].mean() > 0.15 else 3.5)
    return r, y, g, (hi + lo) / 2, radius, len(data)


@torch.no_grad()
def cloud(net, r, root):
    # Extract only concentrated density peaks. Uncertain floaters and
    # transparent rays contribute no color to holes in the measured mesh.
    chunks = []
    stride = max(1, math.ceil(len(r) / 120000))
    for batch in r[::stride].split(2048):
        color, weights, z = net(batch, 80, False, surface=True)
        peak, i = weights.max(1)
        d = z.gather(1, i[:, None])
        close = (weights * ((z - d).abs() < 0.15)).sum(1)
        keep = (peak > 0.10) & (close > 0.55) & (d[:, 0] > 0.25)
        xyz = batch[:, :3] + batch[:, 3:] * d
        linear = torch.where(color <= 0.04045, color / 12.92, ((color + 0.055) / 1.055) ** 2.4)
        chunks.append(torch.cat([xyz, linear], 1)[keep].cpu())
    output = torch.cat(chunks).numpy().astype("<f4")
    if not np.isfinite(output).all():
        raise ValueError("Non-finite field samples")
    output.tofile(root / "cloud.bin")


def train(root, device):
    torch.manual_seed(964)
    r, y, g, center, radius, count = load_views(root, device)
    if count < 8:
        raise ValueError("Not enough views with static pixels")
    net = Field(center, radius, 384, joint=True, device=device).to(device)
    steps = int(os.environ.get("ROOM_FIELD_STEPS", 3600 if device == "cuda" else 1200))
    if not 10 <= steps <= 15000:
        raise ValueError("Invalid step count")
    opt = torch.optim.Adam([
        {"params": [net.planes, net.coarse], "lr": 0.035},
        {"params": [p for p in net.parameters() if p is not net.planes and p is not net.coarse], "lr": 0.005},
    ])
    batch = 2048 if device == "cuda" else 384
    for step in range(steps):
        if step == 4 * steps // 5:
            for group in opt.param_groups:
                group["lr"] *= 0.3
        i = torch.randint(len(r), (batch,), device=device)
        pred, weights, z, surface = net(r[i], 64, True, g[i])
        mean = (z * weights).sum(1, keepdim=True) / (weights.sum(1, keepdim=True) + 1e-4)
        spread = (weights * (z - mean.detach()).abs()).sum(1).mean()
        loss = (pred - y[i]).square().mean() + 0.002 * spread + 0.02 * surface
        opt.zero_grad(set_to_none=True)
        backward_loss(net, loss)
        opt.step()
    state = {k: v.detach().cpu().numpy().astype("<f2" if k in {"planes", "coarse"} else "<f4")
             for k, v in net.state_dict().items()}
    if not all(np.isfinite(a).all() for a in state.values()):
        raise ValueError("Non-finite field parameters")
    np.savez_compressed(root / "field.npz", **state)
    cloud(net, r, root)
    stats = {"views": count, "rays": len(r), "guidedRays": int(g[:, 1].sum()), "steps": steps}
    (root / "fit.json").write_text(json.dumps(stats))


if __name__ == "__main__":
    requested = os.environ.get("ROOM_FIELD_DEVICE", "auto")
    device = "cuda" if requested == "auto" else requested
    if device not in ("cuda", "cpu") or (device == "cuda" and not torch.cuda.is_available()):
        sys.exit(2)
    if sys.argv[1] != "--probe":
        train(Path(sys.argv[1]), device)
