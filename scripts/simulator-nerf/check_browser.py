"""Compare sampled browser pixels against the CPU integrator for the same camera."""

import argparse
import json
from pathlib import Path
import portable
import numpy as np
from PIL import Image


def check(root, shot, rooms=None):
    record = json.loads(shot.with_suffix(".json").read_text())
    key = record["room"]
    if not key.replace("-", "").isalnum():
        raise ValueError("Bad room key")
    model = root / ("strong" if record["preset"] == "detail" else "") / key
    if record["preset"] == "joint" and rooms:
        selected = json.loads((rooms / key / "chosen.json").read_text())
        if selected["room"] != key or selected["field"] not in {f"nerf/{key}", f"nerf/alternate/{key}"}:
            raise ValueError("Unexpected field selection")
        model = root / selected["field"].removeprefix("nerf/")
    camera = json.loads((model / "novel-cameras.json").read_text())["frames"][0]
    rendered = np.array(Image.open(shot).convert("RGB"))
    height, width = rendered.shape[:2]
    o, d = portable.camera_rays(camera, width)
    rays = d.reshape(height, width, 3)[::5, ::5, :].reshape(-1, 3)
    field = portable.load_model(model / "field.npz")
    expected = np.concatenate(
        [portable.integrate(field, o, rays[b : b + 512], 160) for b in range(0, len(rays), 512)]
    )
    errors = np.abs(expected.clip(0, 1) * 255 - rendered[::5, ::5, :].reshape(-1, 3))
    return dict(
        **record,
        sample_pixels=len(rays),
        mean_error=float(errors.mean()),
        max_error=float(errors.max()),
        p99=float(np.percentile(errors, 99)),
    )


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("models", type=Path)
    cli.add_argument("screenshots", type=Path)
    cli.add_argument("--rooms", type=Path, help="directory of per-room chosen.json selections")
    args = cli.parse_args()
    rows = [check(args.models, p, args.rooms) for p in sorted(args.screenshots.glob("*.png"))]
    print(json.dumps(rows, indent=2, allow_nan=False))
    if not rows or any(r["mean_error"] > 1 or r["p99"] > 3 for r in rows):
        raise SystemExit(1)
