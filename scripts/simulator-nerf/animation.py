"""Render a continuous novel camera orbit from a standalone learned checkpoint, without reading geometry."""

import argparse
import json
import math
import subprocess
from pathlib import Path

import numpy as np
import torch

from field import Field, image, predict, rays


def orbit(meta, count):
    left = [x for x in meta["manifest"] if x["eye"] == 0][:18]
    T = np.asarray([x["T"] for x in left])
    assert len(left) == 18
    # The first 18 poses form a closed stage trajectory. Interpolate using cyclic Catmull-Rom,
    # then restore an orthonormal rotation and add a small vertical bob to avoid reused poses.
    for j in range(count):
        v = (j + 0.5) * len(left) / count
        a = int(v)
        t = v - a
        p, q, r, s = [T[i % len(T)] for i in range(a - 1, a + 3)]
        pose = 0.5 * (
            2 * q
            + (-p + r) * t
            + (2 * p - 5 * q + 4 * r - s) * (t * t)
            + (-p + 3 * q - 3 * r + s) * (t * t * t)
        )
        u, _, vh = np.linalg.svd(pose[:3, :3])
        pose[:3, :3] = u @ vh
        bob = 2 * math.pi * (j + 0.5) / count
        tilt = 0.15 * math.sin(bob)
        ct = math.cos(tilt)
        st = math.sin(tilt)
        pose[:3, :3] = pose[:3, :3] @ np.array([[1, 0, 0], [0, ct, -st], [0, st, ct]])
        pose[1, 3] += 0.055 * math.sin(2 * bob)
        assert (
            np.linalg.det(pose[:3, :3]) > 0.99999
            and np.min(np.linalg.norm(T - pose, axis=(1, 2))) > 1e-5
        )
        yield {"K": left[0]["K"], "T": pose.tolist()}


@torch.no_grad()
def run(checkpoint, width, steps, frames, fps):
    m = json.loads((checkpoint / "metrics.json").read_text())
    state = torch.load(checkpoint / "field.pt", weights_only=True, map_location="cpu")
    net = Field(state["center"], state["radius"], state["res"]).cuda()
    net.load_state_dict(state["state"])
    net.eval()
    cams = list(orbit(m, frames))
    height = round(cams[0]["K"][5] * width / cams[0]["K"][4])
    assert width % 2 == height % 2 == 0
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-pixel_format",
        "rgb24",
        "-video_size",
        f"{width}x{height}",
        "-r",
        str(fps),
        "-i",
        "-",
        "-c:v",
        "libx264",
        "-threads",
        "2",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "16",
        "-movflags",
        "+faststart",
        str(checkpoint / "presentation.mp4"),
    ]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as proc:
        for c in cams:
            pic = image(predict(net, rays(c, width), steps), width)
            proc.stdin.write(pic.tobytes())
        proc.stdin.close()
        assert proc.wait() == 0
    metadata = dict(
        method="Learned NeRF only. Cyclic interpolated stereo-left poses with pitch and height variation.",
        frames=cams,
        samples=steps,
        width=width,
        height=height,
        fps=fps,
    )
    (checkpoint / "playback.json").write_text(json.dumps(metadata, indent=2) + "\n")
    print("animation", width, height, frames, fps, flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("checkpoint", type=Path)
    cli.add_argument("--width", type=int, default=336)
    cli.add_argument("--samples", type=int, default=112)
    cli.add_argument("--frames", type=int, default=144)
    cli.add_argument("--fps", type=int, default=24)
    args = cli.parse_args()
    torch.set_num_threads(2)
    torch.set_float32_matmul_precision("high")
    run(args.checkpoint, args.width, args.samples, args.frames, args.fps)
