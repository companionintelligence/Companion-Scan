"""LingBot-Map streaming reconstruction worker.

Reads a Companion-Scan keyframe session (JPEG sequence + ``keyframes.jsonl``)
and runs the LingBot-Map ``Geometric Context Transformer`` over the frames to
produce three sibling artifacts in the same session directory:

    lingbot-map.point-cloud.ply   binary PLY of merged world points, coloured from the photos
    lingbot-map.poses.json        per-frame intrinsics + camera-to-world poses, and a lens for each size of photo
    lingbot-map.manifest.json     index + run stats (always written)

The script is invoked as a subprocess from the server. Exit codes:

    0   success or skipped-with-reason (manifest still written)
    2   unrecoverable input error (manifest may not exist)
    3   model load / inference error (manifest written with ``error``)

Why the worker writes a manifest even when it fails: the server coordinator
serves ``lingbot-map.manifest.json`` over HTTP and shows ``error`` /
``skippedReason`` in the world-job artifact, so the UI can explain *why* a
reconstruction did not produce a point cloud instead of falling back to a
generic "job failed".

Usage:
    python scripts/lingbot_map_worker.py --session-dir <path> \\
        [--model-path <ckpt>] [--max-frames N] [--keyframe-interval K] \\
        [--device {auto,cpu,cuda,mps}]
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import math
import os
import pickle
import re
import sys
import time
import traceback
from pathlib import Path
from typing import Any, Iterable


KEYFRAME_FILE_RE = re.compile(r"^kf-\d{5}\.jpg$")
# The model rates its own depth, pixel by pixel, as 1 + exp(x): 1 is no confidence at all. Above 1.5 is what upstream's
# viewer draws (demo.py, --conf_threshold).
DEFAULT_CONFIDENCE_THRESHOLD = 1.5


@dataclasses.dataclass
class FrameMeta:
    file: str
    index: int
    timestamp_ms: float | None
    pose: dict[str, Any] | None
    intrinsics: dict[str, Any] | None


def _load_keyframes(session_dir: Path) -> list[FrameMeta]:
    """Read ``keyframes.jsonl`` and return frames in capture order.

    Drops records whose image is missing on disk so a partially-uploaded
    session is still reconstructable up to the last contiguous frame the
    client managed to flush.
    """
    jsonl = session_dir / "keyframes.jsonl"
    if not jsonl.exists():
        raise FileNotFoundError(f"keyframes.jsonl not found in {session_dir}")

    frames: list[FrameMeta] = []
    with jsonl.open("r", encoding="utf-8") as fh:
        for line_no, line in enumerate(fh, start=1):
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError as e:
                print(f"[lingbot-map] skip malformed line {line_no}: {e}", file=sys.stderr)
                continue
            file = rec.get("file")
            if not isinstance(file, str) or not KEYFRAME_FILE_RE.match(file):
                continue
            if not (session_dir / file).exists():
                continue
            frames.append(
                FrameMeta(
                    file=file,
                    index=int(rec.get("index", -1)),
                    timestamp_ms=_float_or_none(rec.get("timestamp")),
                    pose=rec.get("pose") if isinstance(rec.get("pose"), dict) else None,
                    intrinsics=rec.get("intrinsics") if isinstance(rec.get("intrinsics"), dict) else None,
                )
            )
    frames.sort(key=lambda f: f.index if f.index >= 0 else f.file)
    return frames


def _float_or_none(v: Any) -> float | None:
    try:
        return float(v) if v is not None else None
    except (TypeError, ValueError):
        return None


# The keys a degenerate verdict owns. server/lingbot-map/lingbot_map.ts writes them
# after it judges a cloud, and the server side reads them back to refuse or skip that
# cloud (splat_train_dataset.ts, splat_detect.ts, server/wp-a-cloud-verdict.ts).
VERDICT_KEYS = ("quality", "remediation")


def _degenerate_verdict(session_dir: Path) -> dict[str, Any]:
    """The verdict an earlier run left, when that run judged its cloud degenerate.

    Empty when there is none, or when the manifest cannot be read.
    """
    try:
        prior = json.loads((session_dir / "lingbot-map.manifest.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(prior, dict):
        return {}
    quality = prior.get("quality")
    if not isinstance(quality, dict) or quality.get("degenerate") is not True:
        return {}
    return {key: prior[key] for key in VERDICT_KEYS if key in prior}


def _write_manifest(session_dir: Path, payload: dict[str, Any]) -> None:
    """Write the manifest. A skip or an error keeps an earlier degenerate verdict.

    The server refuses or skips a cloud on the strength of its verdict. An ok run
    drops the verdict, because its own cloud replaces the earlier one. A skip or an
    error keeps it, because a run that stops before writing leaves the earlier cloud
    on disk.

    That holds only until the ok path writes. It writes the poses and the point cloud
    before it writes the ok manifest, so an error after those writes, or a partial
    write, replaces the earlier cloud too, and the manifest still keeps the earlier
    verdict. The skip or error keeps its own status and reason. Only when a degenerate
    verdict exists is the payload's remediation dropped, and the verdict's keys merged
    in: quality, and remediation when the verdict has one. With no verdict, the payload
    keeps its remediation, which for a skip is the install hint.
    """
    if payload.get("status") != "ok":
        verdict = _degenerate_verdict(session_dir)
        if verdict:
            payload = {key: value for key, value in payload.items() if key != "remediation"}
            payload.update(verdict)
    (session_dir / "lingbot-map.manifest.json").write_text(
        json.dumps(payload, indent=2), encoding="utf-8"
    )


def _sample_frames(frames: list[FrameMeta], keyframe_interval: int, max_frames: int) -> list[FrameMeta]:
    """The frames the model sees: every ``keyframe_interval``-th, then at most ``max_frames`` of those spread
    evenly over the whole walk, first and last included.

    The rule is ``sampleEvenly`` in src/shared/sample-even.ts, rounding half up as JavaScript's ``Math.round``
    does, so the two pick the same frames. This used to keep the first ``max_frames``, and the cap is 16 on a
    12 GB card (server/lingbot-map/lingbot_map.ts), so a 120-frame walk was reconstructed from its first 8 s and
    a splat trained on those poses covered the same 8 s.
    """
    stepped = frames[::max(1, keyframe_interval)]
    n = len(stepped)
    if max_frames <= 0 or n <= max_frames:
        return list(stepped)
    if max_frames == 1:
        return [stepped[(n - 1) // 2]]
    return [stepped[int((i * (n - 1)) / (max_frames - 1) + 0.5)] for i in range(max_frames)]


def _try_import_torch() -> tuple[Any, str | None]:
    try:
        import torch
        return torch, None
    except Exception as e:
        return None, f"torch import failed: {e}"


def _try_import_lingbot() -> tuple[Any, str | None]:
    """Import the upstream model, against the API it actually ships.

    This used to do `from lingbot_map.models.lingbot_map import LingBotMap` and
    then `LingBotMap.from_pretrained(path)`. Neither exists: measured against
    Robbyant/lingbot-map at 2026-08-30, the package exposes `GCTStream`
    (Geometric Context Transformer) in `models.gct_stream` / `.gct_stream_window`,
    and the checkpoint is a plain torch archive loaded by hand — see the
    upstream `demo.py:load_model`, which this mirrors. `load_and_preprocess_images`
    and `pose_encoding_to_extri_intri` were already correct.

    Windowed vs streaming is upstream's own switch; streaming is the default
    there and is what a walkthrough session is, so that is the default here too.
    """
    try:
        # Windowed by default: the 8 GB fork notes "Only windowed mode is
        # supported now", and streaming mode is what OOMed on this 12 GB card.
        if os.environ.get("LINGBOT_MAP_MODE", "windowed") == "streaming":
            from lingbot_map.models.gct_stream import GCTStream as _GCTStream
        else:
            from lingbot_map.models.gct_stream_window import GCTStream as _GCTStream
        from lingbot_map.utils.load_fn import load_and_preprocess_images
        from lingbot_map.utils.pose_enc import pose_encoding_to_extri_intri

        return (
            {
                "GCTStream": _GCTStream,
                "load_and_preprocess_images": load_and_preprocess_images,
                "pose_encoding_to_extri_intri": pose_encoding_to_extri_intri,
            },
            None,
        )
    except Exception as e:
        return None, f"lingbot_map import failed: {e}"


def _try_import_device_resolver() -> tuple[Any, str | None]:
    """Load the shared resolver, tolerating the copy-one-file deployment.

    The Dockerfile installs this worker with `COPY scripts/lingbot_map_worker.py`
    and `LINGBOT_MAP_SCRIPT` can point anywhere, so `_torch_device.py` has to be
    found as a sibling rather than on an installed package path. Same failure
    style as `_try_import_torch`: a reason string the caller turns into a
    `skipped` manifest, never a traceback.
    """
    try:
        try:
            from _torch_device import resolve_torch_device
        except ImportError:
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            from _torch_device import resolve_torch_device
        return resolve_torch_device, None
    except Exception as e:
        return None, f"_torch_device import failed: {e}"


def _write_ply(path: Path, xyz: Any, rgb: Any) -> int:
    """Write a binary-little-endian PLY of [n, 3] positions and [n, 3] 0..255 colours. Returns the number of vertices."""
    import numpy as np

    vertices = np.empty(len(xyz), dtype=[("xyz", "<f4", 3), ("rgb", "u1", 3)])
    vertices["xyz"] = xyz
    vertices["rgb"] = rgb
    header = [
        "ply",
        "format binary_little_endian 1.0",
        f"element vertex {len(vertices)}",
        "property float x",
        "property float y",
        "property float z",
        "property uchar red",
        "property uchar green",
        "property uchar blue",
        "end_header\n",
    ]
    with path.open("wb") as fh:
        fh.write("\n".join(header).encode("ascii"))
        fh.write(vertices.tobytes())
    return len(vertices)


def run(args: argparse.Namespace) -> int:
    session_dir = Path(args.session_dir).resolve()
    if not session_dir.is_dir():
        print(f"[lingbot-map] session dir not found: {session_dir}", file=sys.stderr)
        return 2

    started = time.time()
    base_manifest: dict[str, Any] = {
        "schemaVersion": 1,
        "tool": "lingbot-map",
        "sessionDir": str(session_dir),
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "params": {
            "modelPath": args.model_path,
            "device": args.device,
            "keyframeInterval": args.keyframe_interval,
            "maxFrames": args.max_frames,
            "confidenceThreshold": args.confidence_threshold,
        },
    }

    try:
        frames = _load_keyframes(session_dir)
    except FileNotFoundError as e:
        _write_manifest(session_dir, {**base_manifest, "status": "error", "error": str(e)})
        print(f"[lingbot-map] {e}", file=sys.stderr)
        return 2

    if not frames:
        _write_manifest(session_dir, {
            **base_manifest,
            "status": "skipped",
            "skippedReason": "no keyframes found",
            "frameCount": 0,
        })
        print("[lingbot-map] no keyframes — nothing to reconstruct", file=sys.stderr)
        return 0

    sampled = _sample_frames(frames, args.keyframe_interval, args.max_frames)
    base_manifest["frameCount"] = len(sampled)
    base_manifest["totalCapturedFrames"] = len(frames)
    # Which frames, so a reader can tell a reconstruction of the whole walk from one of part of it.
    base_manifest["sampling"] = "even"
    base_manifest["sampledFrames"] = [f.file for f in sampled]

    torch, terr = _try_import_torch()
    if torch is None:
        _write_manifest(session_dir, {
            **base_manifest,
            "status": "skipped",
            "skippedReason": terr,
            "remediation": "Install torch + lingbot-map (see README — `LingBot-Map server processing`).",
        })
        print(f"[lingbot-map] {terr}", file=sys.stderr)
        return 0

    mods, lerr = _try_import_lingbot()
    if mods is None:
        _write_manifest(session_dir, {
            **base_manifest,
            "status": "skipped",
            "skippedReason": lerr,
            "remediation": "pip install -e <lingbot-map-checkout> (see README — `LingBot-Map server processing`).",
        })
        print(f"[lingbot-map] {lerr}", file=sys.stderr)
        return 0

    if not args.model_path or not os.path.exists(args.model_path):
        _write_manifest(session_dir, {
            **base_manifest,
            "status": "skipped",
            "skippedReason": f"model checkpoint not found: {args.model_path}",
            "remediation": "Download from huggingface.co/robbyant/lingbot-map and set LINGBOT_MAP_MODEL_PATH.",
        })
        print(f"[lingbot-map] model not found at {args.model_path}", file=sys.stderr)
        return 0

    resolve_torch_device, derr = _try_import_device_resolver()
    if resolve_torch_device is None:
        _write_manifest(session_dir, {
            **base_manifest,
            "status": "skipped",
            "skippedReason": derr,
            "remediation": "Copy scripts/_torch_device.py next to lingbot_map_worker.py (LINGBOT_MAP_SCRIPT's directory).",
        })
        print(f"[lingbot-map] {derr}", file=sys.stderr)
        return 0

    # One resolver, shared with panoptic_worker.py — see scripts/_torch_device.py.
    # `resolvedDevice` stays the bare torch string the UI and fixtures already
    # read; the vendor is reported alongside it because "cuda" alone cannot tell
    # an operator whether a ROCm box actually picked up its GPU.
    dev = resolve_torch_device(torch, args.device)
    device = dev.device
    base_manifest["params"]["resolvedDevice"] = device
    base_manifest["params"]["deviceVendor"] = dev.vendor
    print(f"[lingbot-map] device: {dev.label} — {dev.reason}", file=sys.stderr)

    try:
        GCTStream = mods["GCTStream"]
        load_and_preprocess_images = mods["load_and_preprocess_images"]
        pose_encoding_to_extri_intri = mods["pose_encoding_to_extri_intri"]

        # Same measured cuDNN fault the panoptic worker documents on this box:
        # a forward pass raises CUDNN_STATUS_SUBLIBRARY_VERSION_MISMATCH from the
        # first conv2d, because the installed cuDNN sublibraries disagree with the
        # version this torch wheel was built against. Disabling cuDNN falls back to
        # native CUDA kernels — slower per layer, but it runs, and chasing a matched
        # wheel is not worth it. Harmless where cuDNN is healthy, and a no-op on
        # CPU/MPS which never touch it.
        if dev.wants_cudnn_workaround():
            torch.backends.cudnn.enabled = False

        print(f"[lingbot-map] loading model from {args.model_path} on {device}", file=sys.stderr)
        # Mirrors upstream demo.py:load_model. The checkpoint is a torch archive,
        # not a HF snapshot, so it is constructed then loaded — and with
        # strict=False, because upstream itself tolerates missing/unexpected keys
        # across its three published checkpoints (lingbot-map, -long, -stage1).
        # A whole part without weights is another matter: see _parts_without_weights.
        # Build against whatever the installed package actually exposes.
        #
        # Three published surfaces disagree on names and defaults: upstream's
        # demo.py wants kv_cache_sliding_window / kv_cache_scale_frames at
        # img_size 512 patch 16; the RTX-4060 fork adds window_size; the build
        # installed here takes sliding_window_size / num_frame_for_scale and
        # defaults to img_size 518 patch 14. Passing the wrong spelling is a
        # TypeError, and passing the wrong img_size/patch_size is worse — it
        # fails load_state_dict on the position embeddings. So ask the
        # constructor what it takes and hand it only that, leaving img_size and
        # patch_size at ITS defaults so the checkpoint always fits.
        #
        # The memory values come from ureeey/lingbot-map-rtx4060-8g@eeee84a,
        # which upstream's README points at for limited VRAM: a bounded KV cache
        # and a small scale-frame count cap the activation peak instead of
        # letting it grow with the sequence. Streaming mode OOMed here on an idle
        # 12 GB 4080 at 8 frames even with autocast.
        import inspect as _inspect

        accepted = set(_inspect.signature(GCTStream.__init__).parameters)  # type: ignore[union-attr]
        wanted = {
            'sliding_window_size': int(os.environ.get("LINGBOT_MAP_KV_WINDOW", "48")),
            'kv_cache_sliding_window': int(os.environ.get("LINGBOT_MAP_KV_WINDOW", "48")),
            'num_frame_for_scale': int(os.environ.get("LINGBOT_MAP_SCALE_FRAMES", "2")),
            'kv_cache_scale_frames': int(os.environ.get("LINGBOT_MAP_SCALE_FRAMES", "2")),
            'camera_num_iterations': int(os.environ.get("LINGBOT_MAP_CAMERA_ITERS", "4")),
            'use_sdpa': True,   # FlashInfer is optional upstream; SDPA is the fallback
            # As published: the checkpoint's own config.json and upstream's demo.py
            # both have this on, and the class defaults it to off. It puts the frame
            # number into the attention between frames, and the weights load either
            # way, so leaving it out was never an error, only worse poses.
            'enable_3d_rope': True,
            # The cloud is built from the depth and the cameras, as upstream's viewer
            # does. The point heads used to be switched on here, because the world
            # points they return are the obvious thing to write. But they were
            # dropped after the first training stage: lingbot-map.pt has no weights
            # for them, so what they return is noise, and it was written as
            # `status: ok`.
            'enable_camera': True,
            'enable_depth': True,
            'enable_point': False,
            'enable_local_point': False,
        }
        kwargs = {k: v for k, v in wanted.items() if k in accepted}
        model = GCTStream(**kwargs)  # type: ignore[operator]
        model_img_size = _inspect.signature(GCTStream.__init__).parameters['img_size'].default
        model_patch = _inspect.signature(GCTStream.__init__).parameters['patch_size'].default
        # What this run was made with. An option the installed package does not take is not in the list.
        base_manifest["params"]["imageSize"] = model_img_size
        base_manifest["params"]["modelOptions"] = kwargs
        print(
            f"[lingbot-map] windowed build: img={model_img_size} patch={model_patch} "
            f"opts={sorted(kwargs)}",
            file=sys.stderr,
        )

        # map_location="cpu" + mmap: the fork loads this way so the 4.6 GB archive is
        # not materialised on the GPU (or in RAM) before load_state_dict picks it apart.
        # weights_only: the file is a pickle, which can run code as it is read, and
        # upstream's demo lets it. The published checkpoints hold nothing but tensors.
        try:
            ckpt = torch.load(args.model_path, map_location="cpu", weights_only=True, mmap=True)
        except pickle.UnpicklingError as e:
            # torch's own message tells the reader how to switch this check off.
            raise RuntimeError(
                f"the checkpoint {os.path.basename(args.model_path)} could not be read as weights alone, so it was "
                "not used. Download it again from huggingface.co/robbyant/lingbot-map."
            ) from e
        state_dict = ckpt.get("model", ckpt) if isinstance(ckpt, dict) else ckpt
        missing, unexpected = model.load_state_dict(state_dict, strict=False)
        if missing:
            print(f"[lingbot-map] checkpoint missing {len(missing)} key(s)", file=sys.stderr)
        if unexpected:
            print(f"[lingbot-map] checkpoint has {len(unexpected)} unexpected key(s)", file=sys.stderr)
        base_manifest["weights"] = {"missing": len(missing), "unexpected": len(unexpected)}
        untrained = _parts_without_weights(model.state_dict(), missing)
        if untrained:
            raise RuntimeError(
                f"the checkpoint {os.path.basename(args.model_path)} has no weights for the model's "
                f"{', '.join(untrained)}, so its answers would be noise"
            )
        # Weights stay fp32; mixed precision is applied at the forward pass via
        # autocast below. A blanket `.to(dtype=float16)` was tried first and
        # fails here: this model keeps LayerNorm weights in fp32, so a half input
        # raises "expected scalar type Float but found Half". autocast is the
        # right tool — it halves activation memory (the actual pressure: a
        # 24-frame run OOMed with 11.28 GB allocated on an idle 12 GB card) while
        # leaving the norm layers alone.
        model = model.to(device).eval()
        _hold_positions_in_32_bit(model, torch)
        print(f"[lingbot-map] model on {dev.label}", file=sys.stderr)

        paths = [str(session_dir / f.file) for f in sampled]
        # Match the model's own img_size/patch_size, not our constants: a
        # mismatch here is what makes the position embeddings disagree.
        images = load_and_preprocess_images(
            paths,
            mode="crop",
            image_size=model_img_size,
            patch_size=model_patch,
        )
        pictures = images
        if hasattr(images, "to"):
            images = images.to(device)

        print(f"[lingbot-map] streaming inference over {len(paths)} frames", file=sys.stderr)
        with torch.no_grad():
            if dev.use_autocast_fp16():
                # halves activation memory; norm layers stay fp32 automatically
                with torch.autocast(device_type=device.split(":")[0], dtype=torch.float16):
                    output = model(images)  # type: ignore[operator]
            else:
                if dev.fp16_ok:
                    print(
                        f"[lingbot-map] fp16 autocast is wired for cuda and xpu only; running fp32 on {device}",
                        file=sys.stderr,
                    )
                output = model(images)  # type: ignore[operator]

        # ── Cameras, lens and point cloud from the model output ────────────
        # All of it, or an error that names what is not there. Everything is
        # worked out before the first file is written, so a run that fails here
        # leaves the last run's files as they were.
        answer = {key: _get(output, key) for key in ("pose_enc", "depth", "depth_conf")}
        absent = [key for key, value in answer.items() if value is None]
        if absent:
            raise RuntimeError(f"the model returned no {', '.join(absent)}, so there is no point cloud to build")
        height, width = (int(n) for n in pictures.shape[-2:])
        # The size of the picture the model saw, not a square: a lens decoded for
        # 518 x 518 from a 294-row picture has its focal length 1.8 times too long.
        extri, intri = pose_encoding_to_extri_intri(answer["pose_enc"], (height, width))
        cameras = _array(extri).reshape(len(sampled), 3, 4)
        lenses = _array(intri).reshape(len(sampled), 3, 3)
        if not all(math.isfinite(v) for v in (*cameras.flat, *lenses.flat)):
            raise RuntimeError("the model returned cameras that are not numbers, so there is no point cloud to build")
        placed = [_place_photo(_photo_size(session_dir / f.file), width, height, model_patch) for f in sampled]

        poses_payload = _poses_payload(sampled, cameras, lenses, placed, (width, height))
        xyz, rgb, unsure = _world_points(
            depth=_array(answer["depth"]).reshape(len(sampled), height, width),
            confidence=_array(answer["depth_conf"]).reshape(len(sampled), height, width),
            cameras=cameras,
            lenses=lenses,
            pictures=_array(pictures).reshape(len(sampled), 3, height, width),
            placed=placed,
            threshold=args.confidence_threshold,
        )
        (session_dir / "lingbot-map.poses.json").write_text(
            json.dumps(poses_payload, indent=2, allow_nan=False), encoding="utf-8"
        )
        point_count = _write_ply(session_dir / "lingbot-map.point-cloud.ply", xyz, rgb)

        elapsed_ms = int((time.time() - started) * 1000)
        _write_manifest(session_dir, {
            **base_manifest,
            "status": "ok",
            "pointCount": point_count,
            # Pixels with a depth the model was not sure enough of (params.confidenceThreshold).
            "unsurePoints": unsure,
            "elapsedMs": elapsed_ms,
            "artifacts": {
                "pointCloud": "lingbot-map.point-cloud.ply",
                "poses": "lingbot-map.poses.json",
            },
        })
        print(
            f"[lingbot-map] wrote {point_count} points + {len(poses_payload['frames'])} poses "
            f"in {elapsed_ms}ms",
            file=sys.stderr,
        )
        return 0
    except Exception as e:
        _write_manifest(session_dir, {
            **base_manifest,
            "status": "error",
            "error": f"{type(e).__name__}: {e}",
            "traceback": traceback.format_exc(),
        })
        print(f"[lingbot-map] inference failed: {e}", file=sys.stderr)
        traceback.print_exc()
        return 3


def _get(obj: Any, key: str) -> Any:
    if obj is None:
        return None
    if isinstance(obj, dict):
        return obj.get(key)
    return getattr(obj, key, None)


def _array(tensor: Any) -> Any:
    """A tensor as a numpy array of ordinary floats, whatever device and precision it is in."""
    import numpy as np

    if hasattr(tensor, "detach"):
        tensor = tensor.detach().float().cpu().numpy()
    return np.asarray(tensor)


def _hold_positions_in_32_bit(model: Any, torch: Any) -> None:
    """Halve the 64-bit floating point upstream keeps its 3D positions in (`WanRotaryPosEmbed.freqs`).

    Upstream moves that table to the GPU at the first picture. Apple's GPUs have no 64-bit floating point, so there the
    move ended every run. The attention rounds the table to 32 bits or fewer each time it uses it, so nothing is lost.
    """
    for part in model.modules():
        table = getattr(part, "freqs", None)
        if getattr(table, "dtype", None) == torch.complex128:
            part.freqs = table.to(torch.complex64)


def _parts_without_weights(names: Iterable[str], missing: Iterable[str]) -> list[str]:
    """The parts of the model (`camera_head`, `depth_head`, ...) the checkpoint has no weight for at all.

    strict=False lets that through, and such a part does not fail: it keeps the random numbers it was built with and
    answers like any other. Nothing in the answer says so.
    """
    absent = set(missing)
    parts: dict[str, bool] = {}
    for name in names:
        part = name.split(".", 1)[0]
        parts[part] = parts.get(part, False) or name not in absent
    return sorted(part for part, loaded in parts.items() if not loaded)


@dataclasses.dataclass
class PlacedPhoto:
    """Where a photo is in the picture the model was given."""

    size: tuple[int, int]
    """The photo's own width and height."""
    scale: tuple[float, float]
    """Picture pixels per photo pixel, across and down."""
    rows: tuple[int, int]
    """The rows of the picture that show the photo, first and one past the last."""


def _photo_size(path: Path) -> tuple[int, int]:
    """A photo's width and height, turned as its EXIF orientation says, which is how upstream's loader reads it."""
    from PIL import Image

    with Image.open(path) as img:
        width, height = img.size
        return (height, width) if img.getexif().get(0x0112) in (5, 6, 7, 8) else (width, height)


def _place_photo(size: tuple[int, int], width: int, height: int, patch: int) -> PlacedPhoto:
    """What load_and_preprocess_images(mode="crop") does to a photo of this size, in a batch of width x height pictures.

    It scales the photo to the picture's width and to the nearest whole patch in height, keeps the middle when that is
    taller than wide, and puts white above and below when another photo of the batch is taller.
    """
    w, h = size
    scaled = round(h * (width / w) / patch) * patch
    shown = min(scaled, width)
    top = max(0, (height - shown) // 2)
    return PlacedPhoto(size=size, scale=(width / w, scaled / h), rows=(top, top + shown))


def _walk_lenses(lenses: Any, placed: list[PlacedPhoto]) -> list[dict[str, float]]:
    """A lens for each size of photo in the walk, the commonest size first, in the photos' own pixels.

    The model guesses a lens for each photo, and one phone took them all, so each is the middle guess for its size.
    """
    from statistics import median

    sizes = [p.size for p in placed]
    walk = []
    for size in sorted(dict.fromkeys(sizes), key=sizes.count, reverse=True):
        same = [(lens, p.scale) for lens, p in zip(lenses, placed) if p.size == size]
        walk.append({
            "fx": float(median(lens[0][0] / scale[0] for lens, scale in same)),
            "fy": float(median(lens[1][1] / scale[1] for lens, scale in same)),
            # The model has the lens look through the middle of its picture, and that is the middle of the photo.
            "cx": size[0] / 2,
            "cy": size[1] / 2,
            "width": size[0],
            "height": size[1],
        })
    return walk


def _poses_payload(
    sampled: list[FrameMeta],
    cameras: Any,
    lenses: Any,
    placed: list[PlacedPhoto],
    picture: tuple[int, int],
) -> dict[str, Any]:
    lens, *others = _walk_lenses(lenses, placed)
    return {
        "schemaVersion": 1,
        # As colmap.poses.json has them. The phone held the other way is another lens: its width and height change places.
        "camera": lens,
        **({"otherCameras": others} if others else {}),
        # What each `intrinsicsMatrix` is in the pixels of.
        "imageSize": {"width": picture[0], "height": picture[1]},
        "frames": [
            {
                "index": fm.index,
                "file": fm.file,
                "timestampMs": fm.timestamp_ms,
                "capturePose": fm.pose,
                "captureIntrinsics": fm.intrinsics,
                "cameraToWorld": cameras[i].tolist(),
                "intrinsicsMatrix": lenses[i].tolist(),
            }
            for i, fm in enumerate(sampled)
        ],
    }


def _world_points(
    *,
    depth: Any,
    confidence: Any,
    cameras: Any,
    lenses: Any,
    pictures: Any,
    placed: list[PlacedPhoto],
    threshold: float,
) -> tuple[Any, Any, int]:
    """Every pixel the model is sure enough of, as a point in the world with the photo's colour.

    A pixel's depth is how far it lies in front of the camera, along the axis it looks down. The lens turns that into a
    place in the camera's own axes (right, down, ahead), and the camera-to-world matrix puts it in the world, as
    upstream's depth_to_world_coords_points does.

    Takes [frames, height, width] depth and confidence, [frames, 3, 4] cameras, [frames, 3, 3] lenses and [frames, 3,
    height, width] pictures in 0..1. Returns positions, 0..255 colours, and how many pixels were left out as unsure.
    """
    import numpy as np

    rows, columns = np.mgrid[0:depth.shape[1], 0:depth.shape[2]]
    xyz, rgb, unsure = [], [], 0
    for i, photo in enumerate(placed):
        seen = np.isfinite(depth[i]) & (depth[i] > 0)
        seen[:photo.rows[0]] = False
        seen[photo.rows[1]:] = False
        keep = seen & (confidence[i] > threshold)
        unsure += int(seen.sum() - keep.sum())
        z, lens = depth[i][keep], lenses[i]
        in_camera = np.stack([
            (columns[keep] - lens[0, 2]) / lens[0, 0] * z,
            (rows[keep] - lens[1, 2]) / lens[1, 1] * z,
            z,
        ], axis=1)
        xyz.append(in_camera @ cameras[i][:, :3].T + cameras[i][:, 3])
        rgb.append(np.clip(np.rint(pictures[i][:, keep].T * 255), 0, 255).astype(np.uint8))
    return np.concatenate(xyz), np.concatenate(rgb), unsure


def _exit_with_parent() -> None:
    """Stop this worker when the server that started it is gone (_exit_with_parent.py, deployed beside it)."""
    try:
        try:
            from _exit_with_parent import exit_with_parent
        except ImportError:
            # A sibling, found as _torch_device.py is when this directory is not on sys.path (python -P or -I).
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            from _exit_with_parent import exit_with_parent
    except ImportError:
        print(
            "lingbot-map: _exit_with_parent.py is not beside this worker, so it keeps running if the server is killed",
            file=sys.stderr,
        )
        return
    exit_with_parent("lingbot-map")


def main(argv: list[str] | None = None) -> int:
    _exit_with_parent()
    # Unsupported ops fall back to CPU on Apple MPS instead of aborting the run.
    # Set before torch is imported; a no-op on CUDA, ROCm, XPU and CPU.
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
    p = argparse.ArgumentParser(description="LingBot-Map reconstruction worker for Companion Scan sessions")
    p.add_argument("--session-dir", required=True, help="Path to scans/sessions/<id>/")
    p.add_argument(
        "--model-path",
        default=os.environ.get("LINGBOT_MAP_MODEL_PATH", ""),
        help="LingBot-Map checkpoint path (defaults to $LINGBOT_MAP_MODEL_PATH)",
    )
    # "mps" is new here: auto already picks it on Apple Silicon, but an operator
    # debugging a Mac needs to be able to ask for it (and to be told when it is
    # unavailable) rather than have argparse reject the word. "xpu" is the same
    # for Intel GPUs under torch.xpu.
    p.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda", "mps", "xpu"])
    p.add_argument("--keyframe-interval", type=int, default=1)
    p.add_argument("--max-frames", type=int, default=512)
    p.add_argument(
        "--confidence-threshold",
        type=float,
        default=DEFAULT_CONFIDENCE_THRESHOLD,
        help="Leave out a pixel whose depth the model rates at or below this (its scale starts at 1; default %(default)s)",
    )
    args = p.parse_args(argv)
    return run(args)


if __name__ == "__main__":
    raise SystemExit(main())
