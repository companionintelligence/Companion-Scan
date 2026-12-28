"""Five-view CPU pose experiment. Run from the Scan root with benchmark-dsolve.py available."""

import json
import runpy
import sys
import tempfile
from pathlib import Path
from time import perf_counter
import cv2
import numpy as np
import pycolmap as pc
import torch
from dsolve import Camera, CameraRows, dense

bench = runpy.run_path(str(Path(__file__).with_name("benchmark-dsolve.py")))
scan = bench["scan"]
# Anchor center and far right, evaluate the remaining three. Use camera-local coordinates.
shifts = np.array([0.0, 0.16, -0.16, -0.08, 0.08])
K = np.array([[240.0, 0.0, 160.0], [0.0, 240.0, 120.0], [0.0, 0.0, 1.0]])
reference = np.column_stack([shifts, np.zeros((5, 2))])


def tracks(root, view, matcher, degraded):
    # Only images, camera readings and rig dimensions are available for fitting.
    sets = []
    for cm in (16, 8):
        rows, images = scan.load(root / f"view-{view}-cm-{cm}", [0, 1, 2])
        cameras = [scan.camera(row) for row in rows]
        k, c, r = cameras[1]
        lens = k.copy()
        lens[:2, 2] += 0.5
        assert np.allclose(lens, K)
        for i in (0, 2):
            lk, other, orient = cameras[i]
            assert np.allclose(orient, r) and np.allclose(lk, k)
            assert np.allclose(r.T @ (other - c), [(i - 1) * cm / 100, 0.0, 0.0])
            if degraded:
                images[i] = cv2.convertScaleAbs(
                    cv2.GaussianBlur(images[i], (5, 5), 1.0), alpha=(0.8 if i == 0 else 1.1)
                )
        sets.append(images)
    assert np.array_equal(sets[0][1], sets[1][1])
    y, x = np.mgrid[1:240:4, 1:320:4].reshape(2, -1)
    xy = np.column_stack((x, y)).astype(np.float32)
    uv = np.zeros((len(xy), 5, 2))
    uv[:, 0] = xy
    keep = np.ones(len(xy), bool)
    start = perf_counter()
    for idx, images in enumerate(sets):
        shift = (0.16, 0.08)[idx]
        ok, matches = bench["correspondences"](images, xy, matcher, [-shift, shift])
        keep &= ok
        left, right = [(2, 1), (3, 4)][idx]
        uv[ok, left], uv[ok, right] = matches[:, 0], matches[:, 1]
    uv = uv[keep] + 0.5
    # Deterministic subset chosen without looking at any residuals or depth labels.
    if len(uv) > 800:
        uv = uv[np.linspace(0, len(uv) - 1, 800, dtype=int)]
    assert len(uv) > 40
    # Same seed from the known center-to-right anchor disparity, with no reference depth.
    z = 0.16 * K[0, 0] / (uv[:, 0, 0] - uv[:, 1, 0])
    assert np.all(z > 0)
    return uv, z, perf_counter() - start


def initial(seed):
    rng = np.random.default_rng(seed)
    angles = rng.normal(0.0, np.deg2rad(0.6), (5, 3))
    angles[:2] = 0
    r = np.stack([cv2.Rodrigues(v)[0] for v in angles])
    c = reference.copy()
    c[2:] += rng.normal(0.0, 0.01, (3, 3))
    return r, c


def assess(r, c):
    assert np.allclose(r[:2], np.eye(3), atol=1e-7) and np.allclose(c[:2], reference[:2], atol=1e-7)
    deg = np.rad2deg(np.arccos(np.clip((np.trace(r[2:], axis1=1, axis2=2) - 1) / 2, -1.0, 1.0)))
    e = 1000 * np.linalg.norm(c[2:] - reference[2:], axis=1)
    return dict(rmse_mm=np.sqrt(np.mean(e**2)), max_mm=max(e), worst_deg=max(deg))


def solve_dense(r, c, uv, z):
    problem = dense.Inputs(
        world_from_cam=np.column_stack((r.reshape(5, 9), c)),
        camera_model="PINHOLE",
        cameras=CameraRows(
            params=np.array([[240.0, 240.0, 160.0, 120.0]]), image_size=np.array([[320.0, 240.0]])
        ),
        camera_of_view=np.zeros(5, np.int64),
        host_of_pixel=np.zeros(len(z), np.int64),
        edges=np.array([[0, 1], [0, 2], [0, 3], [0, 4]]),
        pixel_xy=uv[:, 0].copy(),
        depth0=z.copy(),
        match_uv=uv[:, 1:].reshape(-1, 2).copy(),
        certainty=np.ones(len(z) * 4),
    )
    opts = dense.Options(
        camera=Camera("PINHOLE", free=()),
        depth_prior=None,
        per_view_norm=False,
        hold_views=(True, True, False, False, False),
    )
    start = perf_counter()
    s = dense.solve(problem, opts, device="cpu")
    duration = perf_counter() - start
    poses = s["pose"].numpy()
    return dict(
        **assess(poses[:, :9].reshape(5, 3, 3), poses[:, 9:]), stop=s.summary.termination, seconds=duration
    )


def fmt(nums):
    return " ".join(format(v, ".17g") for v in nums)


def solve_sparse(r, c, uv, z):
    # Use the native COLMAP reader to create the identical 5-view Ceres problem.
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        (folder / "cameras.txt").write_text("1 PINHOLE 320 240 240 240 160 120\n")
        xyz = (np.c_[uv[:, 0], np.ones(len(z))] @ np.linalg.inv(K).T) * z[:, None]
        with open(folder / "images.txt", "w") as f:
            for i in range(5):
                x, y, zz, w = pc.Rotation3d(r[i].T).quat
                print(i + 1, fmt([w, x, y, zz]), fmt(-r[i].T @ c[i]), 1, f"{i}.jpg", file=f)
                print(" ".join(f"{fmt(v)} {j + 1}" for j, v in enumerate(uv[:, i])), file=f)
        with open(folder / "points3D.txt", "w") as f:
            for j, p in enumerate(xyz):
                print(j + 1, fmt(p), "0 0 0 0", " ".join(f"{i + 1} {j}" for i in range(5)), file=f)
        rec = pc.Reconstruction(tmp)
    assert rec.num_points3D() == len(z) and rec.compute_num_observations() == 5 * len(z)
    config = pc.BundleAdjustmentConfig()
    for i in range(5):
        im = rec.image(i + 1)
        assert np.allclose(im.projection_center(), c[i])
        assert np.allclose(im.cam_from_world().rotation.matrix(), r[i].T)
        assert np.allclose(np.array([p.xy for p in im.points2D]), uv[:, i])
        config.add_image(i + 1)
        if i < 2:
            config.set_constant_rig_from_world_pose(im.frame_id)
    opts = pc.BundleAdjustmentOptions()
    opts.print_summary = False
    opts.refine_focal_length = opts.refine_extra_params = opts.refine_principal_point = False
    opts.ceres.use_gpu = False
    opts.ceres.loss_function_type = pc.LossFunctionType.CAUCHY
    opts.ceres.loss_function_scale = 2.0
    opts.ceres.solver_options.max_num_iterations = 20
    opts.ceres.solver_options.num_threads = 1
    start = perf_counter()
    summary = pc.create_default_bundle_adjuster(opts, config, rec).solve()
    duration = perf_counter() - start
    poses = [rec.image(i + 1).cam_from_world().inverse() for i in range(5)]
    result = assess(np.stack([p.rotation.matrix() for p in poses]), np.stack([p.translation for p in poses]))
    return dict(**result, stop=str(summary.termination_type), seconds=duration)


if __name__ == "__main__":
    cv2.setNumThreads(1)
    torch.set_num_threads(1)
    all_runs = []
    if len(sys.argv) != 2:
        sys.exit("Usage: benchmark-dsolve-poses.py FIXTURE_DIRECTORY")
    for view in range(8):
        for degraded in (False, True):
            for matcher in ("lk", "ncc"):
                uv, z, elapsed = tracks(Path(sys.argv[1]), view, bench[matcher], degraded)
                for seed in (121, 122, 123):
                    r, c = initial(seed + 1000 * view)
                    all_runs.append(
                        dict(
                            view=view,
                            degraded=degraded,
                            matcher=matcher,
                            tracks=len(z),
                            matching_seconds=elapsed,
                            seed=seed + 1000 * view,
                            initial=assess(r, c),
                            colmap=solve_sparse(r, c, uv, z),
                            dsolve=solve_dense(r, c, uv, z),
                        )
                    )
        print("Completed view", view, file=sys.stderr)
    print(json.dumps(all_runs, indent=2, allow_nan=False))
