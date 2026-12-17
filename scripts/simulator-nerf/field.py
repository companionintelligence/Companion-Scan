"""Pose-supervised, compact tri-plane radiance field for synthetic OpenXR eye pairs. No network or vendor extensions."""

import argparse
import hashlib
import json
import math
import time
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from torch import nn
from torch.nn import functional as F


def tensor(a, device="cuda"):
    return torch.as_tensor(a, device=device, dtype=torch.float32)


def frames(root):
    data = []
    for side, fn in enumerate(["transforms.json", "transforms-right.json"]):
        if side and not (root / fn).is_file():
            continue
        doc = json.loads((root / fn).read_text())
        for idx, fr in enumerate(doc["frames"]):
            entry = {**doc, **fr}
            name = fr["file_path"]
            path = (root / name).resolve()
            assert (
                not (root / name).is_symlink()
                and root.resolve() in path.parents
                and path.suffix.lower() in (".jpg", ".jpeg", ".png")
            )
            if fr.get("sha256"):
                assert hashlib.sha256(path.read_bytes()).hexdigest() == fr["sha256"]
            T = np.array(entry["transform_matrix"], float)
            assert (
                T.shape == (4, 4)
                and np.isfinite(T).all()
                and np.allclose(T[:3, :3].T @ T[:3, :3], np.eye(3), atol=1e-3)
                and np.linalg.det(T[:3, :3]) > 0.999
            )
            K = [float(entry[k]) for k in ["fl_x", "fl_y", "cx", "cy", "w", "h"]]
            assert np.isfinite(K).all() and min(K) > 0
            data.append({"T": T.tolist(), "K": K, "source": name, "index": idx, "eye": side})
    if (root / "transforms-right.json").exists():
        eyes = [[f for f in data if f["eye"] == k] for k in range(2)]
        assert len(eyes[0]) == len(eyes[1])
        for a, b in zip(*eyes):
            assert Path(a["source"]).name == Path(b["source"]).name
            assert 0.001 < np.linalg.norm(np.array(a["T"])[:3, 3] - np.array(b["T"])[:3, 3]) < 0.2
    return data


def split(data):
    # One group includes both eyes. Hold out every seventh time step, joining exact pose repeats.
    left = [x for x in data if x["eye"] == 0]
    assert len(left) == 72 and len(data) == 144, (
        "The simulator evaluation requires 56 original and 16 extra stereo poses"
    )
    idx = np.arange(56)[3::7]
    hold = {int(x) for x in idx}
    tr = np.array([x["T"] for x in data])
    while True:
        test = np.array([e["index"] in hold for e in data])
        duplicate = [
            i
            for i, t in enumerate(tr)
            if not test[i] and np.min(np.linalg.norm(tr[test] - t, axis=(1, 2))) < 1e-4
        ]
        if not duplicate:
            break
        hold.update(data[i]["index"] for i in duplicate)
    assert test.sum() and (~test).sum() >= 6, "insufficient independent training views"
    available = np.array([e["index"] < 56 for e in data])
    assert test.sum() == 16
    tr_xyz = tr[~test & available, :3, 3]
    span = np.ptp(tr_xyz, axis=0)
    assert np.linalg.norm(span) > 0.2, "rotation-only sequence"
    center = (tr_xyz.max(0) + tr_xyz.min(0)) / 2
    radius = np.maximum(span * 0.5 + [2.5, 1.7, 2.5], [3.5, 2.0, 3.5])
    return np.where(~test & available)[0].tolist(), np.where(test)[0].tolist(), center, radius, span


def size_for(k, width):
    return width, round(width * k[5] / k[4])


def rays(fr, width, device="cuda"):
    fx, fy, cx, cy, w, h = fr["K"]
    w2, h2 = size_for(fr["K"], width)
    y, x = torch.meshgrid(
        torch.arange(h2, device=device), torch.arange(w2, device=device), indexing="ij"
    )
    dirs = torch.stack(
        [((x + 0.5) * w / w2 - cx) / fx, (cy - (y + 0.5) * h / h2) / fy, -torch.ones_like(x)], -1
    ).reshape(-1, 3)
    t = tensor(fr["T"], device)
    dirs = F.normalize(dirs @ t[:3, :3].T, dim=-1)
    return torch.cat([t[:3, 3].expand_as(dirs), dirs], 1)


def dataset(data, root, width):
    rgb = []
    r = []
    manifest = []
    for fr in data:
        path = root / fr["source"]
        with Image.open(path) as im:
            assert tuple(im.size) == tuple(fr["K"][4:]), (im.size, fr["K"])
            rgb.append(
                np.asarray(
                    im.convert("RGB").resize(size_for(fr["K"], width), Image.Resampling.LANCZOS)
                ).reshape(-1, 3)
            )
        r.append(rays(fr, width))
        manifest.append({**fr, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})
    return torch.stack(r), tensor(np.stack(rgb)) / 255.0, manifest


def joint_loss(loss, weights, occupancy, z, guide, target_width, proximity):
    """Couple optical and geometric termination without forcing transparency to be solid."""
    # Targets with an envelope carry the *unclamped* optical prior in column 4.
    optical_prior = (
        torch.exp(-0.5 * ((z - guide[:, 4:5]) / target_width).square())
        if guide.shape[1] == 5
        else proximity
    )
    loss = loss + 0.025 * ((1 - (weights * optical_prior).sum(1)) * guide[:, 1]).mean()
    if guide.shape[1] == 2:
        return loss
    # Away from reliable anchors, use a confident optical peak as a detached
    # geometric target. This term must not backpropagate into optical weights.
    optical = weights.detach()
    peak = optical.argmax(1)
    ix = torch.arange(z.shape[1], device=z.device)
    patch = optical * ((ix[None, :] - peak[:, None]).abs() <= 3)
    quality = patch.sum(1)
    depth = (patch * z).sum(1) / quality.clamp(min=1e-6)
    if guide.shape[1] == 5:
        limit = guide[:, 3]
        depth = torch.minimum(depth, limit)
        before = torch.sigmoid((limit[:, None] + 0.025 - z) / 0.013)
        boundary = 1 - (occupancy * before).sum(1)
        loss = loss + 0.47 * boundary.mean()
    near = torch.exp(-0.5 * ((z - depth[:, None]) / (target_width + 0.015)).square())
    align = 1 - (near * occupancy).sum(1)
    return loss + 0.84 * (align * guide[:, 2] * quality.square()).mean()


def joint_checkpoint(state):
    """Detect a dedicated surface head even in the original, untagged lab checkpoints."""
    head = state["state"]["color.0.weight"]
    locked = head.shape == (3, 16) and torch.count_nonzero(head[:, 14]).item() == 0
    if "surface_channel" in state and (state["surface_channel"] != 15 or not locked):
        raise ValueError("Joint checkpoint has an inconsistent surface channel")
    return locked


def backward_loss(net, loss):
    loss.backward()
    if net.joint:
        # Clear the gradient on the active device, after the module was moved to CUDA.
        net.color[0].weight.grad[:, 14].zero_()


class Field(nn.Module):
    def __init__(self, center, radius, res, channels=8, *, joint=False, device="cuda"):
        super().__init__()
        self.joint = joint
        self.register_buffer("center", tensor(center, device))
        self.register_buffer("radius", tensor(radius, device))
        self.planes = nn.Parameter(torch.randn(3, channels, res, res, device=device) * 0.05)
        self.coarse = nn.Parameter(
            torch.randn(3, channels, res // 4, res // 4, device=device) * 0.05
        )
        self.body = nn.Sequential(nn.Linear(channels * 3, 32), nn.SiLU(), nn.Linear(32, 16))
        self.color = nn.Sequential(nn.Linear(16, 3, bias=False))
        self.reflect = nn.Linear(3, 15, bias=False)
        self.bg = nn.Parameter(torch.zeros(3))

        if joint:
            # The surface channel is h[...,15], corresponding to RGB feature
            # index 14. Keep the existing NPZ and WebGL architecture intact.
            with torch.no_grad():
                self.color[0].weight[:, 14].zero_()

    def forward(self, rs, n, training, guide=None, *, surface=False):
        o, d = rs[:, :3], rs[:, 3:]
        # Exit the shared axis-aligned box from inside. Depth is metric along the normalized camera ray.
        exit_t = (
            (self.center - o + torch.where(d >= 0, self.radius, -self.radius))
            / torch.where(d.abs() > 1e-7, d, torch.ones_like(d) * 1e-7)
        ).amin(1, keepdim=True)
        near = 0.12
        dt = (exit_t - near).clamp(min=0.05) / n
        z = (
            near
            + (
                torch.arange(n, device=rs.device)[None, :]
                + (torch.rand(len(rs), n, device=rs.device) if training else 0.5)
            )
            * dt
        )
        # Auxiliary positions train the shared density head. They never enter the rendering quadrature.
        if guide is not None:
            if guide.shape[1] not in ((2, 3, 5) if self.joint else (2,)):
                raise ValueError("Invalid depth supervision channels")
            dep, trust = guide[:, :2].unbind(1)
            jitter = torch.rand_like(dep) * 0.02 - 0.01
            near_z = dep[:, None] + torch.stack(
                [jitter - 0.14, jitter - 0.06, jitter, jitter + 0.025, jitter + 0.14], 1
            )
            locations = torch.cat([z, near_z], 1)
        else:
            locations = z
        q = (o[:, None, :] + d[:, None, :] * locations[..., None] - self.center) / self.radius
        x, y, w = q.unbind(-1)
        uv = (
            torch.stack([x, y, y, w, x, w], 0)
            .reshape(3, 2, len(rs), locations.shape[1])
            .permute(0, 2, 3, 1)
        )
        f = F.grid_sample(self.coarse, uv, align_corners=True, padding_mode="border")
        f = f + F.grid_sample(self.planes, uv, align_corners=True, padding_mode="border") * 0.4
        f = f.permute(2, 3, 0, 1).reshape(len(rs), locations.shape[1], -1)
        h = self.body(f)
        density = F.softplus(h[:, :n, 0] - 2.0) if self.joint else F.softplus(h[..., 0] - 2.0)
        geometry = (
            F.softplus(h[..., 15] - 2.0)
            if self.joint and (guide is not None or surface)
            else density
        )
        # Geometry and opacity are independent of viewing direction. Direction affects only radiance.
        if guide is not None:
            occ = 1.0 - torch.exp(-geometry[:, n:] * 0.04)
            shell = (
                1.0
                - 0.5 * (occ[:, 2] + occ[:, 3])
                + 0.45 * (occ[:, 0] + occ[:, 1])
                + 0.12 * occ[:, 4]
            )
            density = density[:, :n]
        diffuse = h[:, :n, 1:]
        directed = diffuse * (1 + 0.2 * torch.tanh(self.reflect(d))[:, None, :])
        rgb = torch.sigmoid(
            self.color(torch.cat([directed, torch.ones_like(directed[:, :, :1])], dim=2))
        )
        tau = density * dt
        T = torch.exp(-torch.cumsum(tau, dim=1))
        alpha = 1.0 - torch.exp(-tau)
        weights = alpha * torch.cat([torch.ones_like(T[:, :1]), T[:, :-1]], 1)
        color = (weights[:, :, None] * rgb).sum(1) + T[:, -1:] * torch.sigmoid(self.bg)
        occupancy = weights
        if self.joint and (guide is not None or surface):
            opacity = geometry[:, :n] * dt
            transmission = torch.exp(-torch.cumsum(opacity, 1))
            occupancy = (1 - torch.exp(-opacity)) * torch.cat(
                [torch.ones_like(transmission[:, :1]), transmission[:, :-1]], 1
            )
        if surface:
            return color, occupancy, z
        if guide is not None:
            target_width = 0.025 + dt * 0.38
            proximity = torch.exp(-0.5 * ((z - dep[:, None]) / target_width).square())
            missed = 1.0 - (occupancy * proximity).sum(1)
            surface_loss = ((0.45 * shell + missed) * trust).mean()
            if self.joint:
                surface_loss = joint_loss(
                    surface_loss, weights, occupancy, z, guide, target_width, proximity
                )
            return color, weights, z, surface_loss
        return color, weights, z


@torch.no_grad()
def predict(net, rs, n):
    return torch.cat([net(chunk, n, False)[0] for chunk in rs.split(4096)])


def image(x, width):
    return Image.fromarray(
        (x.reshape(-1, width, 3).clamp(0, 1).cpu().numpy() * 255 + 0.5).astype(np.uint8)
    )


def save_tiles(tiles, ncol, path):
    w, h = tiles[0].size
    out = Image.new("RGB", (ncol * w, ((len(tiles) + ncol - 1) // ncol) * h))
    for i, t in enumerate(tiles):
        out.paste(t, ((i % ncol) * w, (i // ncol) * h))
    out.save(path, quality=94)


def novel_frames(data):
    left = [x for x in data if not x["eye"]]
    T = np.array([x["T"] for x in left])
    picks = []
    for i in range(len(T)):
        a = T[i]
        dst = np.linalg.norm(T[:, :3, 3] - a[:3, 3], axis=1)
        dot = T[:, :3, 2] @ a[:3, 2]
        for j in np.where((dst > 0.10) & (dst < 2.0) & (dot > 0.48))[0]:
            if j <= i:
                continue
            mid = (a + T[j]) * 0.5
            u, _, v = np.linalg.svd(mid[:3, :3])
            mid[:3, :3] = u @ v
            if (
                np.linalg.det(mid[:3, :3]) < 0
                or np.min(np.linalg.norm(mid - T, axis=(1, 2))) < 0.02
            ):
                continue
            picks.append((abs(dst[j] - 0.45) + 1 - dot[j], i, int(j), mid))
    assert picks, "no suitable interpolated views"
    out = []
    used = set()
    # Four different headings near eye level. A high ceiling must not dominate every promotional preview.
    for theta in (0, math.pi / 2, math.pi, -math.pi / 2):
        target = np.array([math.sin(theta), 0.0, math.cos(theta)])
        pool = [item for item in picks if item[1] not in used and item[2] not in used]
        if not pool:
            break
        _, i, j, mid = min(
            pool,
            key=lambda item: item[0] + 2 * (1 - item[3][:3, 2] @ target) + 2 * abs(item[3][1, 2]),
        )
        out.append({"T": mid.tolist(), "K": left[i]["K"], "between": [i, j]})
        used.update([i, j])
    return out


@torch.no_grad()
def evaluation(net, R, Y, held, baseline, args, out, name="heldout.jpg"):
    results = []
    tiles = []
    for i in held:
        pred = predict(net, R[i], 224)
        target = Y[i]
        mse = float((pred - target).square().mean())
        flat = float((baseline - target).square().mean())
        results.append(
            {
                "index": i,
                "mse": mse,
                "psnr_db": -10 * math.log10(max(mse, 1e-12)),
                "baseline_mse": flat,
            }
        )
        if len(tiles) < 8:
            tiles.extend([image(target, args.width), image(pred, args.width)])
    save_tiles(tiles, 2, out / name)
    return {
        "views": results,
        "psnr_db": -10 * math.log10(np.mean([r["mse"] for r in results])),
        "baseline_psnr_db": -10 * math.log10(np.mean([r["baseline_mse"] for r in results])),
    }


def fit(args, *, joint=False):
    out = args.output
    out.mkdir(parents=True, exist_ok=True)
    data = frames(args.input)
    train, held, center, radius, span = split(data)
    from guidance import domain, priors

    detail = not joint and args.detail
    margin = getattr(args, "margin", 1.7) if joint else None
    center, radius = domain(args.input, detail, margin=margin)
    assert len(train) == 96 and len(held) == 16
    print("begin", len(data), "views", len(held), "held", span.round(3), flush=True)
    R, Y, manifest = dataset(data, args.input, args.width)
    extended = [i for i in range(len(data)) if i not in held]
    assert len(extended) == 128 and len({f["sha256"] for f in manifest}) == len(manifest)
    assert {manifest[i]["index"] for i in extended}.isdisjoint({manifest[i]["index"] for i in held})
    G, proof = priors(
        args.input,
        manifest,
        args.width,
        R,
        center,
        radius,
        detail,
        joint=joint,
        landmarks=getattr(args, "landmarks", None),
        envelope=getattr(args, "envelope", False),
    )
    print("guidance", proof, flush=True)
    proof.update(center=center.tolist(), radius=radius.tolist())
    (out / "guidance.json").write_text(json.dumps(proof, indent=2) + "\n")
    net = Field(center, radius, args.res, joint=joint).cuda()
    opt = torch.optim.Adam(
        [
            {"params": [net.planes, net.coarse], "lr": 0.035},
            {
                "params": [
                    p for p in net.parameters() if p is not net.planes and p is not net.coarse
                ],
                "lr": 0.005,
            },
        ],
        fused=True,
    )
    t0 = time.monotonic()
    hx = None
    hx2 = None
    for epoch, (indices, steps, rate) in enumerate(
        [
            (train, args.steps, 1.0),
            (extended, args.extended, 0.45),
            (list(range(len(data))), args.refit, 0.28),
        ]
    ):
        ids = torch.tensor(indices, device="cuda")
        for i in range(steps):
            if i % 20 == 0:
                mul = rate * (0.15 + 0.85 * math.cos(i / steps * math.pi * 0.5) ** 2)
                for g, lr in zip(opt.param_groups, [0.035, 0.005]):
                    g["lr"] = mul * lr
            row = ids[torch.randint(len(indices), (args.batch,), device="cuda")]
            col = torch.randint(Y.shape[1], (args.batch,), device="cuda")
            pred, w, z, surface = net(R[row, col], args.samples, True, G[row, col])
            mse = (pred - Y[row, col]).square().mean()
            mean = (z * w).sum(1, keepdim=True) / (w.sum(1, keepdim=True) + 1e-4)
            spread = (w * (z - mean.detach()).abs()).sum(1).mean()
            # Establish density first, then relax the proxy surfaces to preserve image detail.
            dial = (
                0.065 + 0.935 * math.cos(min(1.0, i / (0.75 * steps)) * math.pi / 2) ** 2
                if epoch == 0
                else 0.055
            )
            if not detail:
                dial = 1.0
            loss = (
                mse
                + 0.002 * spread
                + 0.0003 * (1.0 - w.sum(1)).mean()
                + args.guidance * dial * surface
            )
            opt.zero_grad(set_to_none=True)
            backward_loss(net, loss)
            opt.step()
            if i in (0, 49, 249, steps - 1) or (i + 1) % 500 == 0:
                err = float(mse.detach())
                assert math.isfinite(err)
                print(
                    "stage",
                    epoch,
                    "step",
                    i + 1,
                    "ray MSE",
                    round(err, 6),
                    "surface",
                    round(float(surface.detach()), 5),
                    "time",
                    round(time.monotonic() - t0, 2),
                    flush=True,
                )
        if epoch == 0:
            hx = evaluation(net, R, Y, held, Y[ids].mean((0, 1)), args, out)
            print("heldout", hx["psnr_db"], "flat", hx["baseline_psnr_db"], flush=True)
        if epoch == 1:
            hx2 = evaluation(
                net, R, Y, held, Y[ids].mean((0, 1)), args, out, "heldout-extended.jpg"
            )
            print("heldout-extended", hx2["psnr_db"], flush=True)
    assert hx and hx2
    # Evaluate every camera after the all-frame refinement. The pre-refit holdout is the generalization estimate.
    err = []
    for i in range(len(data)):
        pred = predict(net, R[i], args.samples)
        err.append(float((pred - Y[i]).square().mean()))
    score = -10 * math.log10(np.mean(err))
    novel = novel_frames([x for x in data if x["index"] < 56])
    model = {
        "res": args.res,
        "center": center.tolist(),
        "radius": radius.tolist(),
        "novel": novel,
        "state": {
            k: v.detach().cpu().half() if k in ("planes", "coarse") else v.detach().cpu()
            for k, v in net.state_dict().items()
        },
    }
    if joint:
        model["surface_channel"] = 15
    torch.save(model, out / "field.pt")
    net.load_state_dict(model["state"])
    previews = [
        image(predict(net, rays(x, args.preview), args.samples * 2), args.preview) for x in novel
    ]
    save_tiles(previews, 2, out / "novel.jpg")
    stats = {
        "kind": "Joint surface and appearance NeRF with a shared tri-plane feature grid and one multiscale decoder."
        if joint
        else "Wider aperture-masked geometry supervision with decaying depth regularization."
        if detail
        else "Geometry-supervised OpenXR synthetic tri-plane NeRF",
        "guidance": proof,
        "manifest": manifest,
        "count": len(data),
        "heldout_pre_refit": hx,
        "heldout_extended": hx2,
        "extended_train_indices": extended,
        "all_fit_psnr_db": score,
        "baseline_m": span.tolist(),
        "novel": novel,
        "train_indices": train,
        "eval_indices": held,
        "params": sum(p.numel() for p in net.parameters()),
        "size_bytes": (out / "field.pt").stat().st_size,
        "seconds": time.monotonic() - t0,
        "gpu": torch.cuda.get_device_name(0),
        "peak_gpu_mib": torch.cuda.max_memory_allocated() / 2**20,
        "pytorch": str(torch.__version__),
        "args": {k: str(v) if isinstance(v, Path) else v for k, v in vars(args).items()},
    }
    (out / "metrics.json").write_text(json.dumps(stats, indent=2, allow_nan=False) + "\n")
    print("done", round(score, 2), "dB", round(stats["seconds"], 1), "s", flush=True)


@torch.no_grad()
def render(args):
    state = torch.load(args.input / "field.pt", map_location="cpu", weights_only=True)
    net = Field(state["center"], state["radius"], state["res"]).cuda()
    if "coarse" not in state["state"]:
        state["state"]["planes"] = state["state"]["planes"].float() / 0.4
        state["state"]["coarse"] = torch.zeros_like(net.coarse)
    net.load_state_dict(state["state"])
    net.eval()
    views = json.loads(args.cameras.read_text()) if args.cameras else state["novel"]
    args.output.mkdir(parents=True, exist_ok=True)
    for i, v in enumerate(views):
        image(predict(net, rays(v, args.preview), args.samples * 2), args.preview).save(
            args.output / f"view-{i:03}.png"
        )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("task", choices=["fit", "render"])
    p.add_argument("input", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--cameras", type=Path)
    for k, d in [
        ("res", 192),
        ("steps", 1300),
        ("refit", 380),
        ("batch", 2048),
        ("samples", 48),
        ("width", 210),
        ("preview", 336),
        ("seed", 17),
    ]:
        p.add_argument("--" + k, type=int, default=d)
    p.add_argument("--extended", type=int, default=1400)
    p.add_argument("--guidance", type=float, default=0.08)
    p.add_argument(
        "--detail",
        action="store_true",
        help="Use the wider domain, aperture masks and decaying geometry loss",
    )
    args = p.parse_args()
    if not __debug__:
        raise SystemExit("Run with Python assertions enabled")
    if not torch.cuda.is_available():
        raise SystemExit(
            "CUDA is required for training. Use portable.py to render an existing field on CPU."
        )
    torch.set_num_threads(2)
    torch.set_float32_matmul_precision("high")
    torch.manual_seed(args.seed)
    torch.backends.cuda.matmul.allow_tf32 = True
    (fit if args.task == "fit" else render)(args)
