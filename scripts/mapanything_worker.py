"""Offline, opt-in MapAnything Apache reconstruction of selected Scan keyframes.

The output is an experimental prediction in the captured tracking frame. Neither
the estimated depths nor the point cloud are measured sensor data.
"""
import argparse
import contextlib
import hashlib
import io
import json
import math
import os
from pathlib import Path
import sys
import tempfile
import time

import cv2
import numpy as np
from PIL import Image

import mask_geometry
import mapanything_geometry as hints
import webxr_stereo as stereo
from webxr_stereo import require

MODEL = "facebook/map-anything-apache"
REVISION = "00f9c245bbcb60522d1ed7f9e9d88462c6e3f38a"
SOURCE = "b9e220cd778b8559e8a868a553bc6890e684ae94"
WEIGHTS_SHA = "fa06c0fdccefc5048e072c85935d5789b1e36b307f3859033c17f9dcb9fd5201"
CONFIG_SHA = "65701d09d99ed37a21d295f0d138978b3d584ab3bccdbcb4a2853da212b676c5"
MODES = ("rgb", "calibrated", "posed", "rgbd")


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def verify_weights(folder):
    config = stereo.read(folder / "config.json", limit=1 << 16)
    require(sha(config) == CONFIG_SHA, "Unexpected MapAnything configuration")
    path = folder / "model.safetensors"
    require(not path.is_symlink() and path.is_file() and path.stat().st_size == 4914062480,
            "Missing or incomplete MapAnything Apache checkpoint")
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(8 << 20), b""):
            digest.update(block)
    require(digest.hexdigest() == WEIGHTS_SHA, "Unexpected MapAnything checkpoint")
    return json.loads(config)


def load_predictor(device, folder):
    """Only local safetensors and the DINO implementation from pinned MapAnything."""
    cfg = verify_weights(folder)
    from unittest.mock import patch
    from accelerate import init_empty_weights
    from mapanything.models import MapAnything
    from mapanything.models.external.dinov2.hub.backbones import dinov2_vitg14
    from mapanything.utils.image import preprocess_inputs
    from safetensors.torch import load_file
    import torch

    def offline_dino(repo, name, *, pretrained, force_reload=False):
        require(repo == "facebookresearch/dinov2" and name == "dinov2_vitg14"
                and not pretrained and not force_reload, "Unexpected auxiliary model")
        return dinov2_vitg14(pretrained=False)

    # UniCeption otherwise contacts Torch Hub to instantiate the backbone, even
    # with pretrained=False. Keep the replacement scoped to model construction
    # in this dedicated process. No local hub cache or remote code is executed.
    cfg["encoder_config"]["torch_hub_pretrained"] = False
    with patch.object(torch.hub, "load", offline_dino), init_empty_weights():
        model = MapAnything(**cfg)

    state = load_file(str(folder / "model.safetensors"))
    # The DPT heads also appear in a Sequential. Safetensors stores one copy.
    # Resolve aliases by identity, then use strict loading for every state key.
    names = list(model.named_parameters(remove_duplicate=False))
    known = {id(p): name for name, p in names if name in state}
    for name, p in names:
        if name not in state and id(p) in known:
            state[name] = state[known[id(p)]]
    model.load_state_dict(state, strict=True, assign=True)
    del state, names
    model.to(device).eval()

    @torch.inference_mode()
    def predict(views, mode):
        # Always preserve the preprocessing camera for the inverse warp, even
        # when the calibrated lens is intentionally withheld from the network.
        batch = preprocess_inputs(views)
        lenses = [v["intrinsics"][0].numpy().copy() for v in batch]
        for v in batch:
            if mode == "rgb":
                del v["intrinsics"]
            if mode in ("posed", "rgbd"):
                v["is_metric_scale"] = torch.tensor([True])
            else:
                del v["camera_poses"]
        result = model.infer(batch, use_amp=False, memory_efficient_inference=True,
                             minibatch_size=1, apply_mask=True, mask_edges=True)
        require(len(result) == len(batch), "Incomplete multi-view result")
        return [(r["depth_z"][0, :, :, 0].cpu().float().numpy(),
                 r["conf"][0].cpu().float().numpy(),
                 r["mask"][0, :, :, 0].cpu().bool().numpy(), k) for r, k in zip(result, lenses)]

    return predict


def read_views(session, indices, mode):
    rows = stereo.records(session)
    require(mode in MODES, "Unknown input mode")
    require(2 <= len(indices) <= 16 and all(type(i) is int and i in rows for i in indices)
            and indices == sorted(set(indices)), "Select 2 to 16 distinct ordered frames")
    ref = rows[indices[0]]
    run, epoch, scale = ref.get("arRunId"), ref.get("epoch"), ref.get("scaleMode")
    require(isinstance(run, str) and run.strip() and len(run) <= 256 and type(epoch) is int and epoch >= 0
            and scale in ("webxr-metric", "native-metric"), "Missing metric tracking frame")

    views, frames = [], []
    pixels = 0
    for i in indices:
        row = rows[i]
        require(row.get("arRunId") == run and type(row.get("epoch")) is int and row["epoch"] == epoch
                and row.get("scaleMode") == scale and not row.get("poseUnavailable"),
                "Mixed or unavailable tracking frame")
        filename = f"kf-{i:05d}.jpg"
        require(row["file"] == filename, "Unexpected frame name")
        k, pos, orientation = stereo.camera(row)
        pose = np.eye(4, dtype=np.float32)
        pose[:3, :3], pose[:3, 3] = orientation, pos
        w, h = row["intrinsics"]["width"], row["intrinsics"]["height"]
        pixels += w*h
        require(pixels <= 48_000_000, "Too many source pixels")
        raw = stereo.read(session / filename)
        frame = dict(index=i, file=filename, imageSha256=sha(raw), width=w, height=h,
                     intrinsics=k.tolist(), cameraToWorldCV=pose.tolist(),
                     captureSha256=sha(json.dumps(row, sort_keys=True, allow_nan=False).encode()))
        require(row.get("imageSha256", frame["imageSha256"]) == frame["imageSha256"], "Stale photo")
        with Image.open(io.BytesIO(raw)) as image:
            require(image.format == "JPEG" and image.size == (w, h) and image.getexif().get(274, 1) == 1,
                    "Source image differs from camera grid")
            view = dict(img=image.convert("RGB"), intrinsics=k.astype(np.float32), camera_poses=pose)
        if mode == "rgbd" and row.get("depth"):
            # Registration and the depth camera's occlusion test are shared
            # with the measured mask path. Keep model output hashes separate.
            source = dict(file=filename, width=w, height=h, sha256=frame["imageSha256"])
            grid, _, depth, _ = mask_geometry.samples(session, source, row)
            if len(grid):
                view["depth_z"] = np.zeros((h, w), dtype=np.float32)
                view["depth_z"].flat[grid] = depth
                frame.update(inputDepthSha256=source["depthSha256"], depthSource=source["depthSource"],
                             measuredSamples=int(len(grid)))
        views.append(view)
        frames.append(frame)
    require(mode != "rgbd" or any("depth_z" in v for v in views), "No registered depth samples")
    centres = np.stack([v["camera_poses"][:3, 3] for v in views])
    baseline = float(np.max(np.linalg.norm(centres[:, None] - centres[None, :], axis=-1)))
    require(baseline >= .025, "Insufficient camera translation")
    return views, frames, dict(arRunId=run, epoch=epoch, scaleMode=scale, baselineM=baseline)


def confirm_source(session, frames):
    """Reject intervening changes to any selected source, even if the file name was reused."""
    rows = stereo.records(session)
    for frame in frames:
        row = rows.get(frame["index"])
        require(sha(json.dumps(row, sort_keys=True, allow_nan=False).encode()) == frame["captureSha256"]
                and sha(stereo.read(session / frame["file"])) == frame["imageSha256"], "Capture changed")
        if "inputDepthSha256" in frame:
            require(sha(stereo.read(session / row["depth"]["file"])) == frame["inputDepthSha256"],
                    "Input depth changed")


def restore(view, prediction):
    """Use actual processed K, not an assumed centred resize. No interpolation through invalid pixels."""
    depth, confidence, mask, lens = prediction
    require(depth.ndim == 2 and mask.shape == confidence.shape == depth.shape
            and depth.size > 0 and lens.shape == (3, 3) and np.isfinite(lens).all()
            and lens[0, 0] > 0 and lens[1, 1] > 0, "Invalid predictor geometry")
    transform = lens.astype(float) @ np.linalg.inv(view["intrinsics"].astype(float))
    require(np.allclose(transform[2], [0, 0, 1]), "Invalid crop transform")
    good = mask.astype(bool) & np.isfinite(depth) & (depth > 0) & (depth <= 20)
    good &= np.isfinite(confidence) & (confidence > 0)
    def warp(field):
        return cv2.warpAffine(np.where(good, field, 0).astype(np.float32), transform[:2],
                              view["img"].size, flags=cv2.INTER_NEAREST | cv2.WARP_INVERSE_MAP,
                              borderMode=cv2.BORDER_CONSTANT, borderValue=0).astype("<f4", copy=False)
    return warp(depth), warp(confidence), transform


def lift(view, depth):
    """Use original calibration and the original pose for every candidate camera-Z ray."""
    stride = max(1, math.ceil(math.sqrt(depth.size / 65_536)))
    y, x = np.nonzero(depth[::stride, ::stride])
    y, x = y * stride, x * stride
    rays = np.column_stack([x, y, np.ones_like(x)]) @ np.linalg.inv(view["intrinsics"].astype(float)).T
    pose = view["camera_poses"]
    points = (rays * depth[y, x, None]) @ pose[:3, :3].T + pose[:3, 3]
    return points, np.asarray(view["img"])[y, x]


def infer(session, output, indices, predict, mode="posed", device="cpu", group_size=None):
    start = time.monotonic()
    require(not output.exists() and not output.is_symlink(), "Output already exists")
    views, frames, tracking = read_views(session, indices, mode)
    # Keep independent sweeps separate. Opposite-facing views have no shared
    # visual features. Never mix frames from different rooms, epochs or runs.
    size = len(views) if group_size is None else group_size
    require(type(size) is int and 2 <= size <= len(views) and len(views) % size == 0,
            "Expected equal groups of at least two views")
    predictions = []
    for i in range(0, len(views), size):
        group = views[i:i+size]
        positions = np.stack([v["camera_poses"][:3, 3] for v in group])
        require(np.max(np.linalg.norm(positions[:, None] - positions[None, :], axis=-1)) >= .025,
                "Insufficient camera translation within group")
        require(mode != "rgbd" or any("depth_z" in v for v in group), "Group lacks depth samples")
        prediction = predict(group, mode)
        require(len(prediction) == size, "Missing predictions")
        predictions.extend(prediction)
    manifest = dict(schemaVersion=1, model=MODEL, revision=REVISION, sourceRevision=SOURCE,
                    checkpointSha256=WEIGHTS_SHA, license="Apache-2.0", device=device, mode=mode,
                    method="mapanything-apache", experimental=True, measured=False,
                    encoding="little-endian float32 camera-Z in predicted metres, zero invalid",
                    confidenceEncoding="little-endian float32 model score, zero invalid",
                    surfaceHints=dict(format=hints.FORMAT, measured=False, semantic=False,
                                      encoding="row-major signed int8 OpenCV normal XYZ x127, then status",
                                      status=["normal", "depth edge", "unknown neighbour", "invalid"]),
                    frames=frames, groupSize=size, **tracking)
    clouds, colors = [], []
    with tempfile.TemporaryDirectory(prefix=".map-", dir=output.parent) as temp:
        directory = Path(temp)
        for view, frame, pred in zip(views, frames, predictions):
            depth, confidence, transform = restore(view, pred)
            pts, rgb = lift(view, depth)
            stem = Path(frame["file"]).stem
            for suffix, digest, array in [(".f32", "depthSha256", depth),
                                          (".conf.f32", "confidenceSha256", confidence)]:
                raw = array.tobytes()
                frame[digest] = sha(raw)
                (directory / (stem + suffix)).write_bytes(raw)
            hint_grid, counts = hints.surface_hints(depth, view["intrinsics"])
            hint_bytes = hint_grid.tobytes()
            (directory / (stem + ".hints.bin")).write_bytes(hint_bytes)
            frame.update(hintsSha256=sha(hint_bytes), hintCounts=counts)
            frame.update(valid=int(np.count_nonzero(depth)), modelSize=list(pred[0].shape[::-1]),
                         sourceToModel=transform.tolist(), points=len(pts))
            clouds.append(pts)
            colors.append(rgb)
        require(sum(bool(len(p)) for p in clouds) >= 2, "No multi-view predictions")
        xyz = np.concatenate(clouds)
        provenance = dict(method=manifest["method"], experimental=True, measured=False,
                          mode=mode, revision=REVISION, indices=indices,
                          surfaceHints=manifest["surfaceHints"],
                          hintCounts=[f["hintCounts"] for f in frames], **tracking)
        payload = stereo.glb(xyz, np.concatenate(colors), provenance, name="Experimental MapAnything estimate")
        (directory / "cloud.glb").write_bytes(payload)
        manifest.update(pointCount=len(xyz), cloudSha256=sha(payload), elapsedMs=round((time.monotonic()-start)*1000))
        (directory / "predictions.json").write_text(json.dumps(manifest, indent=2, allow_nan=False))
        confirm_source(session, frames)
        require(not output.exists() and not output.is_symlink(), "Output already exists")
        directory.rename(output)
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("session", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--weights", type=Path, required=True)
    parser.add_argument("--device", choices=["cpu", "mps", "cuda"], default="cpu")
    parser.add_argument("--mode", choices=MODES, default="posed")
    parser.add_argument("--indices", required=True, help="Ordered indices separated by commas")
    parser.add_argument("--group-size", type=int, help="Infer separate, equally sized sweeps")
    args = parser.parse_args()
    os.environ["HF_HUB_OFFLINE"] = "1"
    cv2.setNumThreads(1)
    indices = [int(n) for n in args.indices.split(",")]
    with contextlib.redirect_stdout(sys.stderr):
        predict = load_predictor(args.device, args.weights)
        result = infer(args.session, args.output, indices, predict, args.mode, args.device, args.group_size)
    print(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    main()
