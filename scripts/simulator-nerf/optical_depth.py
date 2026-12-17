"""Export optical or learned surface camera-Z depth in millimetres from a verified model and its left-eye poses."""

import argparse
import hashlib
import io
import json
from pathlib import Path

import numpy as np
import torch

from field import Field, joint_checkpoint, rays, tensor
from points import peak_depth


def field_digest(folder, state):
    """Ensure the portable model named by the depth archive matches the rendered checkpoint."""
    raw = (folder / "field.npz").read_bytes()
    with np.load(io.BytesIO(raw), allow_pickle=False) as data:
        if set(data.files) != set(state) or any(
            not np.array_equal(data[key], value.numpy()) for key, value in state.items()
        ):
            raise ValueError("Portable weights and checkpoint differ")
    return hashlib.sha256(raw).hexdigest()


def camera_depth(weights, z, directions, forward):
    distance, _, keep = peak_depth(weights, z)
    # Fuse_depth expects axial depth, not Euclidean range.
    depth = distance * (directions * forward).sum(1)
    return torch.where(keep, depth * 1000.0, 0.0).round()


@torch.no_grad()
def extract(folder, surface=False):
    torch.set_num_threads(2)
    torch.set_float32_matmul_precision("high")
    state = torch.load(folder / "field.pt", weights_only=True, map_location="cpu")
    digest = field_digest(folder, state["state"])
    if surface and not joint_checkpoint(state):
        raise ValueError("Surface export requires a joint field")
    net = Field(state["center"], state["radius"], state["res"], joint=surface).cuda()
    net.load_state_dict(state["state"])
    net.eval()
    metrics = json.loads((folder / "metrics.json").read_text())
    frames = [f for f in metrics["manifest"] if f["eye"] == 0]
    if [f["index"] for f in frames] != list(range(72)):
        raise ValueError("Expected all 72 ordered left-eye cameras")
    out = []
    width = 336
    for cam in frames:
        forward = -tensor(cam["T"])[:3, 2]
        values = []
        for rs in rays(cam, width).split(4096):
            # Geometric occupancy can use a different depth than optical termination.
            _, weights, z = net(rs, 224, False, surface=surface)
            values.append(camera_depth(weights, z, rs[:, 3:], forward))
        out.append(torch.cat(values).cpu().numpy().reshape(-1, width))
    maps = np.stack(out)
    if maps.shape != (72, 352, 336) or not 0 <= maps.min() <= maps.max() < 65536:
        raise ValueError("Unexpected depth dimensions or range")
    np.savez_compressed(
        folder / ("surface-depths.npz" if surface else "depths.npz"),
        depth_mm=maps.astype(np.uint16),
        field_sha256=np.array(digest),
        **({"channel": np.array("surface")} if surface else {}),
    )
    print(
        "surface" if surface else "optical",
        maps.shape,
        "pixels retained",
        float((maps > 0).mean()),
        "max mm",
        maps.max(),
    )


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("folder", type=Path)
    cli.add_argument("--surface", action="store_true", help="Use learned geometric occupancy")
    args = cli.parse_args()
    if not torch.cuda.is_available():
        raise SystemExit("Optical depth rendering requires CUDA")
    extract(args.folder, args.surface)
