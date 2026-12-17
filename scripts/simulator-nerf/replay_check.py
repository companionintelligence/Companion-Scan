"""Re-export a point cloud with only the checkpoint and camera matrices available in a temporary directory."""

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check(room, *, cpu=False, samples=224, width=156):
    src = Path(__file__).resolve().parent
    data = json.loads((room / "metrics.json").read_text())
    cameras = [{k: c[k] for k in ("T", "K", "eye")} for c in data["manifest"]]
    initial = digest(room / "field-points.glb")
    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp)
        for f in ["field.py", "points.py"]:
            shutil.copyfile(src / f, d / f)
        shutil.copyfile(room / "field.pt", d / "field.pt")
        (d / "metrics.json").write_text(json.dumps({"manifest": cameras}))
        files = sorted(x.name for x in d.iterdir())
        subprocess.run(
            [
                sys.executable,
                "-B",
                "points.py",
                ".",
                "--samples",
                str(samples),
                "--ray-width",
                str(width),
                "--preview",
                str(min(width, 84)),
                *(["--cpu"] if cpu else []),
            ],
            cwd=d,
            check=True,
            stdout=subprocess.PIPE,
            text=True,
        )
        trial = digest(d / "field-points.glb")
        if initial != trial:
            raise ValueError(f"Detached cloud differs: {initial} vs {trial}")
        n = json.loads((d / "geometry.json").read_text())["points"]
        print(
            json.dumps(
                {
                    "model": room.name,
                    "scratch_inputs": files,
                    "metrics_fields": ["T", "K", "eye"],
                    "pose_count": len(cameras),
                    "device": "cpu" if cpu else "cuda",
                    "vertices": n,
                    "original_sha256": initial,
                    "detached_sha256": trial,
                    "method": "Repeated extraction from checkpoint and pose-only camera manifest. Source photos, native meshes, planes and earlier clouds absent in replay directory. Identical GLB bytes.",
                },
                indent=2,
            )
        )


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Python assertions required")
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("room", type=Path)
    cli.add_argument("--cpu", action="store_true")
    cli.add_argument("--ray-width", type=int, default=156)
    cli.add_argument("--samples", type=int, default=224)
    args = cli.parse_args()
    check(args.room, cpu=args.cpu, samples=args.samples, width=args.ray_width)
