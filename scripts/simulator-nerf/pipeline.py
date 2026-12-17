"""Fit one joint appearance/surface field, export a point cloud and render an orbit."""

import argparse
import hashlib
import json
import math
import subprocess
import sys
import time
from pathlib import Path


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    for key, default in [
        ("steps", 5600),
        ("extended", 1520),
        ("refit", 1280),
        ("samples", 112),
        ("res", 448),
        ("width", 336),
        ("preview", 420),
        ("batch", 2048),
        ("seed", 17),
    ]:
        parser.add_argument("--" + key, type=int, default=default)
    parser.add_argument("--guidance", type=float, default=0.015)
    parser.add_argument(
        "--margin",
        type=float,
        default=argparse.SUPPRESS,
        help="Horizontal padding in metres (default 1.7)",
    )
    parser.add_argument(
        "--landmarks",
        type=Path,
        default=argparse.SUPPRESS,
        help="Training-only NPY with sibling JSON from image_check.py",
    )
    parser.add_argument(
        "--envelope",
        action="store_true",
        default=argparse.SUPPRESS,
        help="Constrain the landmark-supervised surface to the recorded boundary",
    )
    args = parser.parse_args(argv)
    if not 0.55 <= getattr(args, "margin", 1.7) <= 10:
        parser.error("Margin must be 0.55–10 m")
    if not math.isfinite(args.guidance) or args.guidance <= 0:
        parser.error("Guidance must be a finite positive number")
    if (
        min(
            args.steps,
            args.extended,
            args.refit,
            args.samples,
            args.width,
            args.preview,
            args.batch,
        )
        < 1
        or args.res < 8
    ):
        parser.error("Invalid training dimensions or step counts")
    default = args.input / "sparse_train.npy"
    if not hasattr(args, "landmarks") and default.exists():
        args.landmarks = default
    if getattr(args, "envelope", False) and not hasattr(args, "landmarks"):
        parser.error("--envelope requires training-only landmarks")
    if hasattr(args, "landmarks") and not (
        args.landmarks.is_file() and args.landmarks.with_suffix(".json").is_file()
    ):
        parser.error("Expected matching training point .npy and .json files")
    return args


def can_reuse_fit(args):
    """Allow interrupted post-processing to resume only for the exact fit and capture."""
    import field
    import guidance

    metrics = args.output / "metrics.json"
    if not metrics.exists():
        if any(
            (args.output / name).exists() for name in ("field.pt", "field.npz", "field-points.glb")
        ):
            raise ValueError("Incomplete fit in output directory. Choose a new directory.")
        return False
    saved = json.loads(metrics.read_text())
    expected = {k: str(v) if isinstance(v, Path) else v for k, v in vars(args).items()}
    if not saved["kind"].startswith("Joint ") or expected != saved["args"]:
        raise ValueError("A different fit already occupies the output directory")
    manifest = field.frames(args.input)
    for frame in manifest:
        frame["sha256"] = hashlib.sha256((args.input / frame["source"]).read_bytes()).hexdigest()
    proof = saved["guidance"]
    _, _, _, hashes = guidance.load(args.input)
    if manifest != saved["manifest"] or any(proof[k] != v for k, v in hashes.items()):
        raise ValueError("Capture changed after fitting")
    if hasattr(args, "landmarks"):
        from game_support import training_points

        _, digest, _ = training_points(args.landmarks, manifest)
        if digest != proof["training_landmarks"]["sha256"]:
            raise ValueError("Training landmarks changed after fitting")
    return True


def main():
    args = parse_args()
    if not __debug__:
        raise SystemExit("Run with Python assertions enabled")
    import torch

    import animation
    import field
    import points

    if not torch.cuda.is_available():
        raise SystemExit("Joint training requires CUDA. Use portable.py for CPU rendering.")
    out = args.output
    start = time.monotonic()
    torch.set_num_threads(2)
    torch.set_float32_matmul_precision("high")
    torch.manual_seed(args.seed)
    torch.backends.cuda.matmul.allow_tf32 = True
    if not can_reuse_fit(args):
        field.fit(args, joint=True)
    torch.cuda.empty_cache()
    points.export(out, 156, 224, 840, 0.04)
    torch.cuda.empty_cache()
    subprocess.run(
        [sys.executable, str(Path(__file__).with_name("weights.py")), str(out)], check=True
    )
    animation.run(out, 336, 112, 144, 24)
    files = [
        "field.pt",
        "field.npz",
        "cuda-reference.png",
        "field-points.glb",
        "metrics.json",
        "geometry.json",
        "guidance.json",
        "heldout.jpg",
        "heldout-extended.jpg",
        "novel.jpg",
        "novel-cameras.json",
        "presentation.mp4",
        "playback.json",
        *[f"render/view-{i:03}.png" for i in range(4)],
    ]
    (out / "SHA256SUMS").write_text(
        "".join(
            f"{hashlib.sha256((out / file).read_bytes()).hexdigest()}  {file}\n" for file in files
        )
    )
    print("complete", out, round(time.monotonic() - start, 1), flush=True)


if __name__ == "__main__":
    main()
