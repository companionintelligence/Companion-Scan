"""Independent synthetic controls run from a Scan checkout, using the benchmark's unchanged matcher settings.
Pass the generated fixture root. Only the camera metadata is reused. No room images are read.
"""

import json
from pathlib import Path
import runpy
import sys
import tempfile

import cv2
import numpy as np
import torch

if len(sys.argv) != 2:
    sys.exit("Usage: benchmark-stereo-controls.py FIXTURE_DIRECTORY")
bench = runpy.run_path(str(Path(__file__).with_name("benchmark-dsolve.py")))
scan = bench["scan"]
cv2.setNumThreads(1)
torch.set_num_threads(1)
y, x = np.indices((240, 320))
u, v = x.astype("float32"), y.astype("float32")


def surface(seed, periodic=False):
    rng = np.random.default_rng(seed)
    tile = rng.integers(0, 256, (240, 12 if periodic else 448, 3), dtype=np.uint8)
    if periodic:
        tile = np.tile(tile, (1, 38, 1))
    return cv2.GaussianBlur(tile, (3, 3), 0.65)


def render(scene, seed, shift):
    # All distances in metres. Synthetic views have a handrail, support posts and a sign.
    # Each image is rendered independently by intersecting camera rays with two layers.
    near = 1.35 + v * 0.001
    far = 3.4 - v * 0.002
    if scene == "blank":
        return np.full((240, 320, 3), 127, np.uint8), far
    if scene == "unrelated":
        return surface(seed + int(shift * 100))[:, 64:384], None
    a, b = u + shift * 240 / near, u + shift * 240 / far
    mask = ((v >= 92) & (v < 105)) | (((a + 8) % 46 < 5) & (v >= 92))
    mask |= (a >= 80) & (a < 162) & (v >= 34) & (v < 97)
    if scene == "wall":
        mask[:] = False
    periodic = scene == "repeating"
    front = cv2.remap(surface(seed, periodic), a + 64, v, cv2.INTER_CUBIC)
    back = cv2.remap(surface(seed + 1000, periodic), b + 64, v, cv2.INTER_CUBIC)
    if scene == "dim":
        front = (front.astype(float) * 0.15).astype(np.uint8)
        back = (back.astype(float) * 0.15).astype(np.uint8)
    return np.where(mask[:, :, None], front, back), np.where(mask, near, far)


def evaluate(scene, seed, cm, output):
    template = Path(sys.argv[1]) / f"view-0-cm-{cm}" / "keyframes.jsonl"
    raw = template.read_text()
    (output / "keyframes.jsonl").write_text(raw)
    rows = [json.loads(line) for line in raw.splitlines()]
    for i, row in enumerate(rows):
        image, depth = render(scene, seed, (i - 1) * cm / 100)
        assert cv2.imwrite(str(output / row["file"]), image, [cv2.IMWRITE_JPEG_QUALITY, 95])
        if i == 1:
            target = depth
    predicted, status, grid = bench["predict"](output, False)
    # In addition to the common sampled grid, test every pixel retained by
    # the extra quality checks used when building a multi-sweep preview.
    calibrated, images = scan.load(output, [0, 1, 2])
    checked = {}
    for name, precision in [("scan", False), ("precision", True)]:
        try:
            sweep, _ = scan._checked_sweep(calibrated, images, precision=precision)
        except scan.NoSupport as reason:
            checked[name] = dict(rays=0, over_100mm=0, refusal=str(reason))
            continue
        mask = sweep.depth > 0
        count = int(mask.sum())
        errors = count if target is None else int((abs(sweep.depth[mask] - target[mask]) > 0.1).sum())
        checked[name] = dict(rays=count, over_100mm=errors)
    if target is None:
        # Pairs from different scenes have no ground truth correspondences. Count all returned estimates.
        stats = {k: int((np.isfinite(z) & (z > 0)).sum()) for k, z in predicted.items()}
        return dict(status=status, checked=checked, spurious=stats)
    return dict(status=status, checked=checked, **bench["score"](predicted, target[grid]))


cases = []
with tempfile.TemporaryDirectory() as tmp:
    for scene in ["wall", "rail", "dim", "repeating", "blank", "unrelated"]:
        for seed in [412, 613, 911]:
            for cm in [8, 16]:
                case = evaluate(scene, seed, cm, Path(tmp))
                cases.append(dict(scene=scene, seed=seed, cm=cm, **case))
        print(scene, file=sys.stderr)
print(json.dumps(cases, indent=2, allow_nan=False))
