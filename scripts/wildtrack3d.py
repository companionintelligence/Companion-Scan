"""Bounded, offline GPU adapter for weikaih04/wildtrack3d's released model.

Only administrator-selected code and a pinned checkpoint are loaded. A job
contains JPEGs and a numeric request. Scan maps results to room coordinates.
"""
import hashlib
import io
import json
import math
import os
from pathlib import Path
import sys

import numpy as np
from PIL import Image


MODEL_SHA256 = "5904064cc4e6ed59141e23f59c834a4f8a7a898e4887c3630fe88a5007bd4f91"
MODEL_BYTES = 5_130_359_281
LINGBOT_SHA256 = "3a4512e05445857d1404fc00227285bd8fa4abdd97250dc65f9636aa9cc71325"
LINGBOT_BYTES = 1_284_841_739
# Architecture flags from configs/final/wildtrack3d.env.sh. Do not evaluate
# a shell script or accept model switches from the submitted capture.
ARCH = {
    "DEPTH_BACKEND": "lingbot", "LINGBOT_TRAIN": "1", "LINGBOT_FP32": "0",
    "LINGBOT_TRAIN_FRAMES": "2", "LATENT_ALIGN": "1", "DETECTOR_FUSION": "0",
    "LINGBOT_READOUT": "boxer", "READOUT_LATENTS": "1", "TOKEN_DEPTH": "0",
    "DEPTH_TOKENS": "1", "DEPTH_QUERY": "1", "DEPTH_ANCHOR": "1",
    "MASK_ANCHOR": "all", "MASK_COND": "both", "MEM3D": "points",
}


def verified(path, size, sha256):
    if not path.is_file() or path.stat().st_size != size:
        return False
    with path.open("rb") as stream:
        digest = hashlib.sha256()
        for chunk in iter(lambda: stream.read(8 * 1024**2), b""):
            digest.update(chunk)
        return digest.hexdigest() == sha256


def load_model():
    root, checkpoint = (os.environ.get(k) for k in ("WILDTRACK3D_ROOT", "WILDTRACK3D_CHECKPOINT"))
    if not root or not checkpoint:
        return None
    root, checkpoint = Path(root).resolve(), Path(checkpoint).resolve()
    if not (root / "wilddet3d/tracker.py").is_file() or not checkpoint.is_file():
        return None
    # Upstream reads LingBot architecture from a second checkpoint even
    # in WT3D_MODEL_ONLY mode. Never fetch it during a room job.
    depth = Path(os.environ.get("WILDTRACK3D_LINGBOT", checkpoint.with_name("lingbot.pt"))).resolve()
    if not verified(depth, LINGBOT_BYTES, LINGBOT_SHA256):
        return None
    # from_checkpoint uses torch.load(weights_only=False).
    if not verified(checkpoint, MODEL_BYTES, MODEL_SHA256):
        return None
    os.environ["UNIFIED_LINGBOT_MODEL"] = str(depth)
    sys.path.insert(0, str(root))
    os.environ.update({"UNIFIED_" + k: v for k, v in ARCH.items()})
    os.environ.update(WT3D_WORKSPACE=str(root), HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
    os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
    import torch
    if not torch.cuda.is_available():
        return None
    if torch.cuda.get_device_properties(0).total_memory <= 10 * 1024**3:
        torch.set_autocast_cache_enabled(False)
    from wilddet3d.tracker import WildTrack3D
    # Upstream runs the encoders and heads under CUDA BF16 autocast.
    return WildTrack3D.from_checkpoint(str(checkpoint))


def bounded(path, limit):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > limit:
        raise ValueError("Invalid input")
    return path.read_bytes()


def validate(request):
    frames, clips = request["frames"], request["clips"]
    if request["version"] != 1 or not 1 <= len(frames) <= 192 or not 1 <= len(clips) <= 12:
        raise ValueError("Invalid request size")
    for f in frames:
        fx, fy, cx, cy, w, h = f["K"]
        if not (type(w) is int and type(h) is int and 12 <= w <= 4096 and 12 <= h <= 4096
                and w*h <= 4194304 and 1 <= fx <= 100000 and 1 <= fy <= 100000
                and 0 <= cx <= w and 0 <= cy <= h and math.isfinite(f["timeMs"])):
            raise ValueError("Invalid lens")
    for c in clips:
        ids = c["frames"]
        if not (2 <= len(ids) <= 16 and 1 <= len(c["boxes"]) <= 6
                and all(type(i) is int and 0 <= i < len(frames) for i in ids)):
            raise ValueError("Invalid clip size")
        for i, j in zip(ids, ids[1:]):
            fx, fy, cx, cy, w, h = frames[ids[0]]["K"]
            fx1, fy1, cx1, cy1, w1, h1 = frames[j]["K"]
            if ((w, h) != (w1, h1)
                    or abs(fx1/fx-1) > .02 or abs(fy1/fy-1) > .02
                    or abs(cx1-cx) > w*.01 or abs(cy1-cy) > h*.01
                    or not 0 < frames[j]["timeMs"] - frames[i]["timeMs"] <= 2000):
                raise ValueError("Inconsistent clip")
        for l, t, r, b in c["boxes"]:
            if not (0 <= l < r <= 1 and 0 <= t < b <= 1):
                raise ValueError("Invalid box")


def rectify(image, source, target, resample):
    if source == target:
        return image
    sx, sy = source[0]/target[0], source[1]/target[1]
    dx, dy = source[2]-sx*target[2], source[3]-sy*target[3]
    return image.transform(image.size, Image.Transform.AFFINE, (sx, 0, dx, 0, sy, dy), resample)


def decode(work, i, frame, target):
    data = bounded(work / f"wt-{i:04d}.jpg", 20*1024**2)
    if hashlib.sha256(data).hexdigest() != frame["sha256"]:
        raise ValueError("Changed camera image")
    with Image.open(io.BytesIO(data), formats=["JPEG"]) as im:
        if list(im.size) != frame["K"][4:]:
            raise ValueError("Invalid camera image")
        return np.asarray(rectify(im.convert("RGB"), frame["K"], target, Image.Resampling.BILINEAR))


def run(work, request, model):
    validate(request)
    result = {"version": 1, "clips": []}
    mask_budget = 32*1024*1024
    for clip_i, clip in enumerate(request["clips"]):
        f = request["frames"]
        ids = clip["frames"]
        fx, fy, cx, cy, w, h = f[ids[0]]["K"]
        k = np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1]], np.float32)
        boxes = np.asarray(clip["boxes"], np.float32) * np.asarray([w, h, w, h], np.float32)
        ref = f[ids[0]]["K"]
        frames = [decode(work, i, f[i], ref) for i in ids]
        times = [(f[i]["timeMs"] - f[ids[0]]["timeMs"]) / 1000 for i in ids]
        predictions = model.track(frames, boxes, k, times=times)
        if len(predictions) != len(ids):
            raise ValueError("Incomplete prediction")
        output = []
        for step, p in enumerate(predictions):
            observations = []
            for j in range(len(boxes)):
                score = float(p["score"][j])
                if any(p.get(key) is None for key in ("center", "dims", "R")) or not .55 <= score <= 1:
                    observations.append(None)
                    continue
                values = {key: np.asarray(p[key][j]).reshape(-1).tolist() for key in ("center", "dims", "R")}
                if not all(np.isfinite(vals).all() for vals in values.values()):
                    observations.append(None)
                    continue
                row = dict(score=score, **values)
                if p["masks"] is not None and mask_budget >= (w*h+7)//8:
                    mask = np.asarray(p["masks"][j], bool)
                    if mask.shape == (h, w) and mask.any():
                        # Exclusion masks index the original camera JPEG.
                        target = f[ids[step]]["K"]
                        if target != ref:
                            mask = np.asarray(rectify(Image.fromarray(mask), ref, target, Image.Resampling.NEAREST))
                        data = np.packbits(mask, bitorder="little").tobytes()
                        (work / f"wt-{clip_i}-{step}-{j}.mask").write_bytes(data)
                        mask_budget -= len(data)
                        row["mask"] = True
                observations.append(row)
            output.append(observations)
        result["clips"].append(output)
        del predictions, frames
    (work / "wildtrack-output.json").write_text(json.dumps(result, allow_nan=False))


def main(work):
    request = json.loads(bounded(work / "wildtrack-input.json", 1024**2))
    validate(request)
    model = load_model()
    if model is None:
        return 2
    run(work, request, model)
    return 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]).resolve()))
