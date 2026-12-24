"""Repeat the TUM Freiburg 1 Desk test. Reads a local archive. No network access is required."""
import argparse
from collections import Counter
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SEQUENCE = "rgbd_dataset_freiburg1_desk"
SHA256 = "e983d6830916e66dc4a46a71368046b149b283de87769690e7aa4e0b9483530c"
ALTERNATIVE = "monitor, computer keyboard, computer mouse, office chair, bottle, coffee mug, tabletop, potted plant"
# A few unambiguous interior pixels, selected in the original 640x480 photos. No inferred boundaries.
PROBES = [(0, "monitor", 163, 167), (0, "mouse", 129, 327), (0, "keyboard", 75, 416),
          (1, "cup", 414, 193), (1, "keyboard", 550, 169), (3, "chair", 75, 390),
          (3, "mouse", 388, 44), (6, "keyboard", 584, 51)]


def frames(archive, out):
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != SHA256:
            raise ValueError("Expected the original TUM Freiburg 1 Desk archive. See docs/pipelines/grounded-sam2.md")
    out.mkdir(parents=True, exist_ok=False)
    with tarfile.open(archive) as data:
        def rows(kind):
            lines = data.extractfile(f"{SEQUENCE}/{kind}.txt").read().decode().splitlines()
            return [(float(s.split()[0]), s.split()[1]) for s in lines if s and not s.startswith("#")]

        rgb, depth = rows("rgb"), rows("depth")
        reads, timing = {}, []
        for index, row in enumerate(range(30, 600, 90)):
            t, color = rgb[row]
            td, distance = min(depth, key=lambda v: abs(v[0] - t))
            name = f"kf-{index:05d}"
            timing.append(dict(file=name + ".jpg", rgb=color, depth=distance, deltaMs=round((td-t)*1000, 2)))
            reads[color] = out / (name + ".jpg")
            reads[distance] = out / (name + ".depth.png")
        for file, path in sorted(reads.items(), key=lambda v: data.getmember(f"{SEQUENCE}/{v[0]}").offset):
            buf = data.extractfile(f"{SEQUENCE}/{file}").read()
            if path.suffix == ".jpg":
                Image.open(io.BytesIO(buf)).convert("RGB").save(path, quality=95)
            else:
                path.write_bytes(buf)
    return timing


def prepare_tag_test(archive, folder, timing):
    """Build the companion HTTP fixture with recorded poses and a coloured, strided point cloud."""
    from scipy.spatial.transform import Rotation

    with tarfile.open(archive) as data:
        poses = np.loadtxt(data.extractfile(f"{SEQUENCE}/groundtruth.txt"))
    dest = folder.parent / "sess-desk"
    dest.mkdir()
    rows, points = [], []
    # TUM ground truth is Z-up. Scan is Y-up with the camera looking along -Z.
    basis = Rotation.from_euler("x", -90, degrees=True)
    optical = Rotation.from_euler("x", 180, degrees=True)
    lens = dict(width=640, height=480, fx=517.3, fy=516.5, cx=318.6, cy=255.3)
    for sample in timing:
        name = sample["file"]
        seconds = float(Path(sample["rgb"]).stem)
        p = poses[np.argmin(abs(poses[:, 0] - seconds))]
        if abs(p[0]-seconds) > 0.01 or abs(sample["deltaMs"]) > 16:
            raise ValueError("Missing synchronized ground truth or depth")
        rotation, origin = basis * Rotation.from_quat(p[4:]) * optical, basis.apply(p[1:4])
        pose = dict(position=dict(zip("xyz", origin.tolist())), rotation=dict(zip("xyzw", rotation.as_quat().tolist())))
        values = np.asarray(Image.open(folder / name.replace(".jpg", ".depth.png")))
        mm = np.rint(values/5).astype("<u2")
        depth = dict(width=640, height=480, registration="color-frame", unit="millimetre",
                     intrinsics=lens, encoding="raw", type="uint16le", file=name.replace(".jpg", ".depth"))
        (dest / depth["file"]).write_bytes(mm.tobytes())
        (dest / name).write_bytes((folder / name).read_bytes())
        rows.append(json.dumps(dict(file=name, pose=pose, intrinsics=lens, epoch=0, depth=depth)))
        y, x = np.nonzero(mm[::4, ::4])
        x, y = x*4, y*4
        z = mm[y, x]/1000
        xyz = np.column_stack(((x+0.5-lens["cx"])*z/lens["fx"], (lens["cy"]-y-0.5)*z/lens["fy"], -z))
        rgb = np.asarray(Image.open(folder / name))[y, x]
        points.append(np.column_stack((rotation.apply(xyz) + origin, rgb)))
    (dest / "keyframes.jsonl").write_text("\n".join(rows)+"\n")
    cloud = np.concatenate(points)
    cloud[:, :3].astype("<f4").tofile(folder.parent / "positions")
    cloud[:, 3:].astype("u1").tofile(folder.parent / "colors")


def measure(result, folder, probes=()):
    counts, hits, depth_cover, detail = Counter(), [], [], []
    for index, frame in enumerate(result["frames"]):
        file = frame["file"]
        assert frame["sha256"] == hashlib.sha256((folder / file).read_bytes()).hexdigest()
        dep = np.asarray(Image.open(folder / file.replace(".jpg", ".depth.png")))
        for i, item in enumerate(frame["instances"]):
            if item["label"] not in result["labels"]:
                raise ValueError("Unexpected prompt fragment")
            counts[item["label"]] += 1
            mask = np.asarray(Image.open(io.BytesIO(base64.b64decode(item["maskPng"]))))
            assert mask.dtype == bool and mask.shape == dep.shape == (480, 640)
            y, x = mask.nonzero()
            assert item["areaPx"] == x.size
            assert item["bboxPx"] == [x.min(), y.min(), x.max(), y.max()]
            assert item["centroidPx"] == [round(float(x.mean()), 2), round(float(y.mean()), 2)]
            assert bool(item["review"]) == (x.size >= mask.size * 0.9)
            depth = dep[mask]
            valid = depth[depth > 0]
            depth_cover.append(len(valid)/x.size)
            detail.append(dict(frame=index, instance=i, label=item["label"], depthCoverage=round(depth_cover[-1], 4),
                               medianDepthM=round(float(np.median(valid))/5000, 3) if len(valid) else None))
            for p in probes:
                if p[0] == index and p[1] == item["label"] and mask[p[3], p[2]] and p not in hits:
                    hits.append(p)
    return dict(counts=counts, masks=sum(counts.values()), nearFullFrame=sum(bool(i["review"]) for f in result["frames"]
                for i in f["instances"]), validDepthOverHalf=sum(c > .5 for c in depth_cover),
                medianDepthCoverage=round(float(np.median(depth_cover)), 4) if depth_cover else None,
                selectedPixelsCovered=hits, missed=[p for p in probes if p not in hits], measurements=detail)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("archive", type=Path)
    cli.add_argument("output", type=Path, help="A new directory for the seven RGB-D samples and test results")
    cli.add_argument("--prepare-tags", action="store_true", help="Prepare the scan tag fixture and RGB-D replay timing without running inference")
    args = cli.parse_args()
    out = args.output.resolve()
    folder = out / "frames"
    timing = frames(args.archive, folder)
    source = dict(dataset=SEQUENCE, sha256=SHA256, timing=timing)
    if args.prepare_tags:
        prepare_tag_test(args.archive, folder, timing)
        with (out / "timing.json").open("x") as replay:
            replay.write(json.dumps(source, indent=2) + "\n")
        return
    primary = out / "server.json"
    env = dict(os.environ, GROUNDED_SAM2_TEST_FRAMES=str(folder), GROUNDED_SAM2_TEST_RESULT=str(primary),
               GROUNDED_SAM2_PYTHON=sys.executable)
    subprocess.run(["node", "--test", "tests/unit/server/grounded_sam2.test.ts"], env=env, cwd=ROOT, check=True)
    alternate = out / "alternate.json"
    selection = [value for item in timing for value in ["--frame", item["file"]]]
    subprocess.run([sys.executable, "scripts/grounded_sam2_worker.py", "--session-dir", str(folder),
                    "--out", str(alternate), "--prompt", ALTERNATIVE, "--threshold", "0.3", *selection],
                   env=dict(env, OMP_NUM_THREADS="4"), cwd=ROOT, check=True)
    report = dict(**source,
                  server=measure(json.loads(primary.read_text()), folder, PROBES),
                  alternate=measure(json.loads(alternate.read_text()), folder))
    (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    for name in ["server", "alternate"]:
        print(name, {key: value for key, value in report[name].items() if key != "measurements"})


if __name__ == "__main__":
    main()
