"""Offline ViPE pose interchange. Never replace original observations or cross a reset."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from zipfile import ZipFile

import numpy as np
from PIL import Image
from scipy.spatial.transform import Rotation

import webxr_stereo as st
from webxr_stereo import require


def digest(data):
    return sha256(data).hexdigest()


def segments(session):
    """Use local contiguous indices for the external solver, retaining the source keys."""
    clips = []
    for line in st.read(session / "keyframes.jsonl", 8 << 20).splitlines():
        row = json.loads(line)
        i = row["index"]
        require(type(i) is int and 0 <= i < 100000000 and row["file"] == f"kf-{i:05d}.jpg"
                and row["scaleMode"] == "webxr-metric" and type(row["epoch"]) is int and row["epoch"] >= 0
                and isinstance(row["arRunId"], str) and row["arRunId"]
                and type(row["timestamp"]) in (int, float) and np.isfinite(row["timestamp"]),
                "Invalid frame identity")
        require((row.get("poseUnavailable") is True and "pose" not in row)
                or ("pose" in row and not row.get("poseUnavailable")), "Ambiguous tracking")
        # Validate the lens even on a frame with no pose. This identity only
        # satisfies the camera validator and never goes into the session.
        identity = dict(position=dict(x=0, y=0, z=0), rotation=dict(x=0, y=0, z=0, w=1))
        st.camera(row if "pose" in row else dict(row, pose=identity))
        if clips:
            prev = clips[-1][-1]
            same = all(prev[k] == row[k] for k in ("epoch", "arRunId", "intrinsics"))
            delta = row["timestamp"] - prev["timestamp"]
            require(i > prev["index"] and (not same or delta > 0), "Unordered frames")
        if not clips or not same or i != prev["index"] + 1 or delta > 100:
            clips.append([])
        clips[-1].append(row)
    require(clips, "Empty walk")
    return clips


def fingerprint(rows):
    return digest(json.dumps(rows, sort_keys=True, allow_nan=False).encode())


def photo(session, row):
    raw = st.read(session / row["file"])
    require(digest(raw) == row["sha256"] and len(raw) == row["bytes"], "Source image changed")
    k = row["intrinsics"]
    with Image.open(BytesIO(raw)) as image:
        require(image.format == 'JPEG' and image.size == (k['width'], k['height'])
                and image.getexif().get(274, 1) == 1, "Wrong size or orientation")
        image.verify()
    return raw


def prepare(session, out):
    clips = segments(session)
    out.mkdir(mode=0o700)
    for number, rows in enumerate(clips):
        directory = out / f"clip-{number:03d}"
        directory.mkdir()
        frames = []
        for j, row in enumerate(rows):
            raw = photo(session, row)
            dest = f"{j:06d}.jpg"
            (directory / dest).write_bytes(raw)
            frames.append({key: row[key] for key in ("index", "timestamp", "epoch", "arRunId", "sha256")})
        manifest = dict(source=fingerprint(rows), frames=frames, intrinsics=rows[0]["intrinsics"])
        directory.with_suffix(".json").write_text(json.dumps(manifest, allow_nan=False))


def read_poses(raw, count):
    """Accept only a bounded data/inds camera-to-world artifact from the solver."""
    with ZipFile(BytesIO(raw)) as z:
        require(sorted(z.namelist()) == ["data.npy", "inds.npy"]
                and all(item.file_size <= 136 * count + 8192 for item in z.infolist()), "Unexpected archive")
    with np.load(BytesIO(raw), allow_pickle=False) as data:
        indices, matrices = data["inds"], data["data"]
    require(indices.dtype.kind in "iu" and indices.ndim == 1 and 3 <= len(indices) <= count
            and matrices.dtype.kind == "f" and matrices.shape == (len(indices), 4, 4)
            and np.all(indices[1:] > indices[:-1]) and min(indices) >= 0 and max(indices) < count,
            "Invalid pose indices")
    r = matrices[:, :3, :3].astype(float)
    require(np.isfinite(matrices).all() and np.allclose(matrices[:, 3], [0, 0, 0, 1], atol=1e-6)
            and np.allclose(r.transpose(0, 2, 1) @ r, np.eye(3), atol=1e-4)
            and np.allclose(np.linalg.det(r), 1, atol=1e-4), "Invalid rigid transform")
    return dict(zip(map(int, indices), matrices.astype(float)))


def recover(rows, matrices):
    """Fit one similarity using retained camera centres and orientations only."""
    known = [j for j in matrices if "pose" in rows[j]]
    require(len(known) >= 3, "Need three retained anchors")
    native = [st.camera(rows[j]) for j in known]
    offsets = Rotation.from_matrix(np.stack([basis @ matrices[j][:3, :3].T
                                             for j, (_, _, basis) in zip(known, native)]))
    world = offsets.mean()
    angular = np.rad2deg((world.inv() * offsets).magnitude())
    observed = np.stack([pos for _, pos, _ in native])
    estimated = world.apply(np.stack([matrices[j][:3, 3] for j in known]))
    x, y = estimated - estimated.mean(axis=0), observed - observed.mean(axis=0)
    require(np.sum(x*x) > 1e-8 and np.linalg.norm(np.ptp(y, axis=0)) >= .10, "Insufficient baseline")
    scale = float(np.sum(x*y) / np.sum(x*x))
    origin = observed.mean(axis=0) - scale * estimated.mean(axis=0)
    errors = np.linalg.norm(estimated * scale + origin - observed, axis=1)
    require(.01 <= scale <= 100 and errors.max() <= .05 and angular.max() <= 3,
            "Inconsistent retained anchors")
    estimates = []
    for left, right in zip(known, known[1:]):
        if right == left + 1 or rows[right]["timestamp"] - rows[left]["timestamp"] > 1100:
            continue
        distance = np.linalg.norm(st.camera(rows[left])[1] - st.camera(rows[right])[1])
        if not .02 <= distance <= 1.5:
            continue
        if any(j not in matrices or "pose" in rows[j] for j in range(left + 1, right)):
            continue
        # A plausible fit outside the gap cannot rule out a transient solver jump.
        times = np.array([rows[j]["timestamp"] for j in range(left, right+1)])
        span = np.stack([matrices[j] for j in range(left, right+1)])
        dt = np.diff(times) / 1000
        speed = scale * np.linalg.norm(np.diff(span[:, :3, 3], axis=0), axis=1) / dt
        angles = Rotation.from_matrix(span[:, :3, :3])
        turn = np.rad2deg((angles[:-1].inv() * angles[1:]).magnitude())
        if (speed > 3).any() or (turn > 240*dt).any() or turn.sum() > 90:
            continue
        for j in range(left + 1, right):
            m = matrices[j]
            p = origin + scale * world.apply(m[:3, 3])
            q = Rotation.from_matrix(world.as_matrix() @ m[:3, :3] @ np.diag([1., -1., -1.])).as_quat()
            item = {k: rows[j][k] for k in ("index", "timestamp", "epoch", "arRunId")}
            item["pose"] = dict(position=dict(zip("xyz", p.tolist())), rotation=dict(zip("xyzw", q.tolist())))
            estimates.append(item)
    return dict(measured=False, estimates=estimates, anchors=len(known), scale=scale,
                maxAnchorErrorM=float(errors.max()), maxAnchorAngleDeg=float(angular.max()))


def import_clip(session, number, source, artifact, expected_sha):
    clips = segments(session)
    require(0 <= number < len(clips), "Unknown clip")
    rows = clips[number]
    require(source == fingerprint(rows), "Reordered or stale clip")
    for row in rows:
        photo(session, row)
    raw = st.read(artifact, 16 << 20)
    # Both hashes come from the same trusted job record. Geometric checks
    # alone can accept a result from a similar path through a different room.
    require(digest(raw) == expected_sha, "Unexpected pose artifact for this job")
    result = recover(rows, read_poses(raw, len(rows)))
    return dict(result, clip=number, source=source, poseSha256=expected_sha, format="vipe-opencv-c2w")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("session", type=Path)
    cli.add_argument("out", type=Path)
    arg = cli.add_subparsers(dest="mode", required=True)
    arg.add_parser("prepare")
    solve = arg.add_parser("import")
    solve.add_argument("clip", type=int)
    solve.add_argument("source", help="source fingerprint saved when the clip was prepared")
    solve.add_argument("poses", type=Path)
    solve.add_argument("expected_sha", help="artifact SHA-256 recorded with the source by the trusted worker")
    args = cli.parse_args()
    if args.mode == "prepare":
        prepare(args.session, args.out)
    else:
        report = import_clip(args.session, args.clip, args.source, args.poses, args.expected_sha)
        with args.out.open("x") as f:
            json.dump(report, f, allow_nan=False)
