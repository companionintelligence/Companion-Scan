"""Compare reconstructions to triangulated features. No mesh or model participates in matching."""

from pathlib import Path
import argparse
import hashlib
import json
import struct
import cv2
import numpy as np
from scipy.spatial import cKDTree


def inputs(src):
    config = json.loads((src / "transforms.json").read_text())
    frames = config["frames"]
    poses = np.array([c["transform_matrix"] for c in frames])
    k = np.array([[config["fl_x"], 0, config["cx"]], [0, config["fl_y"], config["cy"]], [0, 0, 1]])
    assert np.isfinite(poses).all() and poses.shape[1:] == (4, 4)
    assert (
        np.linalg.det(k) > 0
        and np.amax(abs(poses[:, :3, :3].transpose(0, 2, 1) @ poses[:, :3, :3] - np.eye(3))) < 1e-4
    )
    return frames, poses, k


def features(src, indices=None):
    frames, T, K = inputs(src)
    if indices is not None:
        frames, T = [frames[i] for i in indices], T[indices]
    R = T[:, :3, :3] @ np.diag([1.0, -1.0, -1.0])
    o = T[:, :3, 3]
    sift = cv2.SIFT_create(nfeatures=1000, contrastThreshold=0.022)
    desc = []
    pix = []
    sha = hashlib.sha256()
    for f in frames:
        p = (src / f["file_path"]).resolve()
        if src.resolve() not in p.parents:
            raise ValueError("frame outside capture")
        raw = p.read_bytes()
        sha.update(hashlib.sha256(raw).digest())
        image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_GRAYSCALE)
        key, d = sift.detectAndCompute(image, None)
        pix.append(np.asarray([x.pt for x in key]) + 0.5)
        desc.append(d)
    # A good baseline and overlap in viewing direction make matching well conditioned.
    pairs = set()
    for i, c in enumerate(o):
        dist = np.linalg.norm(o - c, axis=1)
        dot = R[:, :, 2] @ R[i, :, 2]
        for j in np.argsort(abs(dist - 1.0) + 2 * (1 - dot))[:8]:
            if 0.30 <= dist[j] <= 2.5 and dot[j] > 0.50:
                pairs.add(tuple(sorted((i, int(j)))))
    P = (
        K
        @ R.transpose(0, 2, 1)
        @ np.concatenate([np.broadcast_to(np.eye(3), (len(T), 3, 3)), -o[:, :, None]], axis=2)
    )
    rows = []
    matcher = cv2.BFMatcher(cv2.NORM_L2)

    def good(a, b):
        return [
            (m.queryIdx, m.trainIdx)
            for m, n in matcher.knnMatch(a, b, k=2)
            if m.distance < 0.68 * n.distance
        ]

    for i, j in sorted(pairs):
        a, b = desc[i], desc[j]
        if a is None or b is None or min(len(a), len(b)) < 2:
            continue
        rev = set(good(b, a))
        mutual = [(s, t) for s, t in good(a, b) if (t, s) in rev]
        if not mutual:
            continue
        l, r = np.asarray(mutual).T
        x, y = pix[i][l], pix[j][r]
        raw = cv2.triangulatePoints(P[i], P[j], x.T, y.T).T
        with np.errstate(divide="ignore", invalid="ignore"):
            xyz = raw / raw[:, 3:4]

            def project(c, pix):
                img = xyz @ P[c].T
                return (img[:, 2] > 0.12) & (
                    np.linalg.norm(img[:, :2] / img[:, 2:] - pix, axis=1) < 0.8
                )

            diff = xyz[:, None, :3] - o[[i, j]]
            rays = diff / np.linalg.norm(diff, axis=-1, keepdims=True)
            cosine = (rays[:, 0] * rays[:, 1]).sum(1)
            ok = project(i, x) & project(j, y) & (cosine < np.cos(np.radians(6))) & (cosine > 0)
            rows.extend(xyz[ok, :3])
    if len(rows) < 12:
        raise ValueError("Insufficient triangulation support")
    v = np.array(rows)
    idx = np.unique(np.floor(v / 0.04).astype(int), axis=0, return_index=True)[1]
    return v[idx], dict(
        left_sha256=sha.hexdigest(),
        pairs_tested=len(pairs),
        reprojection_inliers=len(v),
        distinct_features=len(idx),
    )


def points(path):
    buf = path.read_bytes()
    length = struct.unpack_from("<I", buf, 12)[0]
    g = json.loads(buf[20 : 20 + length])
    prim = g["meshes"][0]["primitives"][0]
    acc = g["accessors"][prim["attributes"]["POSITION"]]
    view = g["bufferViews"][acc["bufferView"]]
    assert (
        prim["mode"] == 0
        and acc["componentType"] == 5126
        and acc["type"] == "VEC3"
        and view.get("byteStride", 12) == 12
    )
    offset = 28 + length + view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    return np.frombuffer(buf, dtype="<f4", count=3 * acc["count"], offset=offset).reshape(-1, 3)


def stats(cloud, feature):
    d = cKDTree(cloud).query(feature)[0]
    return dict(
        points=len(cloud),
        median_m=round(float(np.median(d)), 4),
        within_10cm_pct=round(float(100 * np.mean(d <= 0.10)), 2),
        p90_m=round(float(np.percentile(d, 90)), 4),
    )


if __name__ == "__main__":
    cv2.setNumThreads(1)
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("capture", type=Path)
    cli.add_argument("out", type=Path, nargs="?")
    cli.add_argument("--training-out", type=Path)
    cli.add_argument("clouds", type=Path, nargs="*")
    args = cli.parse_args()
    if args.training_out:
        target = args.training_out
        if target.suffix != ".npy" or args.out or args.clouds:
            cli.error("Use capture --training-out sparse_train.npy")
        indices = [j for j in range(56) if j % 7 != 3]
        frames, _, _ = inputs(args.capture)
        if len(frames) != 72:
            cli.error("Expected 72 left images")
        query, info = features(args.capture, indices)
        np.save(target, query, allow_pickle=False)
        images = []
        for j in indices:
            path = frames[j]["file_path"]
            images.append(
                dict(source=path, sha256=hashlib.sha256((args.capture / path).read_bytes()).hexdigest())
            )
        info.update(
            indices=indices,
            images=images,
            eye="left",
            sha256=hashlib.sha256(target.read_bytes()).hexdigest(),
        )
        target.with_suffix(".json").write_text(json.dumps(info, indent=2) + "\n")
        print("Training-only left poses", len(indices), "landmarks", len(query))
        raise SystemExit(0)
    if not args.clouds or not args.out:
        cli.error("Use capture out.json cloud.glb [cloud.glb ...]")
    query, info = features(args.capture)
    info["method"] = (
        "Mutual SIFT matches, ratio < 0.68, triangulated using calibrated left views. Parallax over 6 degrees and reprojection below 0.8 pixels in each view. One feature per occupied 4 cm voxel. Texture-biased consistency check on the input imagery, not an independent measurement or holdout."
    )
    info["clouds"] = [
        dict(sha256=hashlib.sha256(path.read_bytes()).hexdigest(), **stats(points(path), query))
        for path in args.clouds
    ]
    args.out.write_text(json.dumps(info, indent=2) + "\n")
    print(args.capture.name, len(query), [m["within_10cm_pct"] for m in info["clouds"]])
