# Commercially usable matching options for Scan

This offline experiment compares depth and pose correction from two OpenCV matchers with the existing [WebXR stereo pipeline](../../scripts/webxr_stereo.py). It adds no model, dependency, upload or new solve mode to the app. The [room generator](../../tests/support/dsolve-room.mjs) and [benchmark](../../tests/support/benchmark-dsolve.py) are the executable references for the results below.

## Run locally

Use Node 26 with the project's locked dependencies, Linux x86-64 and Python 3.12.15. The benchmark imports only the solver from the pinned DMap checkout. All test pictures come from Scan's own [synthetic room](../../tests/unit/server/toy_sfm_scene.ts). Keep the checkout outside the app and model directories.

```sh
WORK=$(mktemp -d)
git clone https://github.com/cvg/dmap.git "$WORK/dmap"
git -C "$WORK/dmap" checkout --detach 0892180871eaa7649a23ee60dcfd4cb47fda86af
uv venv --python 3.12.15 "$WORK/env"
PY="$WORK/env/bin/python"
uv pip install --python "$PY" --only-binary=:all: --torch-backend cpu torch==2.16.0
uv pip install --python "$PY" --only-binary=:all: -r scripts/requirements-vps-cpu.txt pycolmap==4.2.1 triton==3.8.0
uv pip check --python "$PY"
node tests/support/dsolve-room.mjs "$WORK/room"
OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1 \
  PYTHONPATH="$WORK/dmap/dsolve/src" "$PY" -B tests/support/benchmark-dsolve.py "$WORK/room" > "$WORK/score.json"
OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1 \
  PYTHONPATH="$WORK/dmap/dsolve/src" "$PY" -B tests/support/benchmark-dsolve-poses.py "$WORK/room" > "$WORK/poses.json"
```

[OpenCV 4.12](https://opencv.org/license/) provides [pyramidal Lucas–Kanade optical flow](https://github.com/opencv/opencv/blob/4.12.0/modules/video/src/lkpyramid.cpp) (LK) and [normalized cross-correlation](https://github.com/opencv/opencv/blob/4.12.0/modules/imgproc/src/templmatch.cpp) (NCC). Both can be used commercially under their published terms, subject to retaining applicable notices. Neither uses trained weights. [dsolve](https://github.com/cvg/dmap/blob/0892180871eaa7649a23ee60dcfd4cb47fda86af/dsolve/LICENSE) is Apache 2.0, © 2026 ETH Zurich Computer Vision and Geometry Lab, DMap Team and contributors. See [Jiang et al., DMap](https://arxiv.org/abs/2612.35478) and the [third-party inventory](https://github.com/cvg/dmap/blob/0892180871eaa7649a23ee60dcfd4cb47fda86af/THIRD_PARTY.md). The experiment excludes the noncommercial backbones and their matching heads. Distribution of an app or its dependencies requires its own rights review.

## Protocol

Eight headings of one textured room use symmetric 8 cm or 16 cm offsets from the center, with original JPEGs or side images blurred and exposed differently. That gives 32 triplets. The same 4,800 pixels per center image are sampled at stride four. The metric cameras are known. Depth comes from neither a model nor ground truth at solve time. The renderer writes axial depths separately, which the benchmark reads only after prediction.

- Scan runs both consensus modes with their usual refusal logic. A refused triplet contributes zero supported rays to the denominator of all 153,600 samples.
- LK requires forward/backward agreement within 0.5 px. NCC searches the horizontal epipolar line with 9 × 9 patches, tests uniqueness and interpolates the peak. The common filter requires positive signed disparity, vertical error at most 0.75 px and inverse depth agreement within 5% across both sides.
- For each matcher, the same tracks feed COLMAP's three-view bearing triangulation and dsolve's CPU reference implementation. The latter starts at 2 m and holds poses and calibration fixed with the depth prior disabled. These are triangulation comparisons. They do not time full SfM or estimate unknown camera motion.
- The JSON includes every case, refusals and termination codes. The shared column scores only the intersection of all six methods. It deliberately excludes the hardest rejected cases. Small numbers on that column alone can hide lost coverage.

## Results

Observed with OpenCV 4.12.0.88, pycolmap 4.2.1, torch 2.16.0+cpu, dsolve 0.1.0 and Node 26.15.1. Repeated runs reproduced all 32 cases.

| Method | Supported samples | Within 25 mm | Over 100 mm | Mean absolute error on supported samples | Mean on 23,417 shared samples |
|---|---:|---:|---:|---:|---:|
| Scan standard | 26,780 | 26,754 | 0 | 0.74 mm | 0.67 mm |
| Scan precision | 28,620 | 27,625 | 15 | 2.54 mm | 0.67 mm |
| LK + COLMAP | 79,186 | 66,983 | 813 | 13.65 mm | 6.33 mm |
| LK + dsolve | 79,180 | 67,021 | 771 | 13.60 mm | 6.38 mm |
| NCC + COLMAP | 117,243 | 116,115 | 126 | 4.70 mm | 4.59 mm |
| NCC + dsolve | 117,243 | 116,120 | 126 | 4.69 mm | 4.58 mm |

Scan standard accepted 9 triplets and precision accepted 19. Both refused eight possible flat pans. The other methods lack this scene-level test and had access to known calibration and translation. Their higher coverage includes views where Scan deliberately abstained. One LK solve reached its iteration limit. Repeated rays from one room do not support general device accuracy claims.

## Can two baselines safely fill holes?

The `recovery` experiment counts each shared center view once per image treatment, giving 76,800 samples. It keeps Scan standard where available, preferring the 8 cm result, and only considers holes in sweeps with some existing support. Both NCC + dsolve depths must agree within 10 mm to add the farther-baseline estimate.

That recovered 4,430 samples including 4,375 within 25 mm. **Seven additions were wrong by over 100 mm** even though both baselines agreed. Original Scan support had zero such errors. Keep these estimates out of measured geometry. Evaluate additional occlusion and surface-boundary checks on independent rooms and real devices before considering a render-only candidate. The matcher affected these results much more than the choice between the two triangulators.

## Can the same matches correct drift?

The [pose benchmark](../../tests/support/benchmark-dsolve-poses.py) merges the two triplets for each heading into five cameras. It holds the center and rightmost camera fixed, along with the known calibration. The three remaining cameras start with independent Gaussian perturbations per axis (10 mm and 0.6° standard deviation). Eight headings, two image treatments and three seeds give 48 trials per matcher. Each trial provides both solvers the same 587–800 complete tracks, initialized from anchor disparity. Both use a Cauchy loss at 2 px and a 20-iteration limit. Ceres adjusts free 3D landmarks. dsolve adjusts depths on center rays without a depth prior.

Each row reports medians across 48 trials. Position is the root mean square of the three free cameras’ position errors in the anchor frame. Angle is the largest orientation error of those cameras. There is no post-fit scaling or alignment.

| Matcher | Solver | Position | Angle | CPU solver call |
|---|---|---:|---:|---:|
| Both | Before adjustment | 18.021 mm | 1.298° | — |
| LK | COLMAP / Ceres | 0.900 mm | 0.029° | 18 ms |
| LK | dsolve | 0.884 mm | 0.032° | 236 ms |
| NCC | COLMAP / Ceres | 0.150 mm | 0.006° | 15 ms |
| NCC | dsolve | 0.187 mm | 0.008° | 229 ms |

All 192 solver calls converged. dsolve had lower position error in 36/48 LK trials and 3/48 NCC trials. The CPU timings are observations on one host with one thread per solver. They include the public solver calls and exclude file I/O, image matching and model import. Median matching took 366 ms for LK and 488 ms for NCC per five-view group, reused across the three perturbations. GPU timings could differ substantially.

These are constrained tracking corrections. Perfectly rectified views give NCC an advantage, and the two trusted cameras supply scale. This test cannot predict untracked imports, tracking resets, phone or headset latency, or results in another room. Keep the existing solver and test matcher changes on independent calibrated captures before changing production.

## Separate stress tests for the stereo preview

The [controls](../../tests/support/benchmark-stereo-controls.py) reuse only the rig metadata. They render two layers independently for each image from a textured wall, thin posts, a rail and a sign. They also include reduced brightness, repeated patterns, blank images and unrelated views. Three texture seeds and two spacings give six triplets per condition. The repeated condition motivated the guard, so its improvement is a regression check, **not an independent estimate of future performance**.

The script records the sampled grid and separately measures every ray that passes Scan’s additional per-sweep checks before combining sweeps. Run it with the same environment and room directory. To reproduce the earlier behavior, run this script against a checkout with `scripts/webxr_stereo.py` from `8bbf04b3`.

```sh
OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1 \
  PYTHONPATH="$WORK/dmap/dsolve/src" "$PY" -B tests/support/benchmark-stereo-controls.py "$WORK/room" > "$WORK/controls.json"
```

A repeating 12-pixel texture produced matches at the wrong depth in both directions. On the six repeating sweeps, standard retained 59,812 rays, of which 37,180 missed by over 100 mm. Precision retained 49,145 rays with 31,802 such misses. The new check rejects all six in both modes. The 32 original room scores were unchanged. Neither matcher should bypass that check. On the repeating grid, NCC with dsolve still returned 225 errors over 100 mm among 291 estimates.

The guard looks for a strong second peak in horizontal gradient correlation across the rectified image. It samples at most 64 rows and requires a dip below 0.55 followed by a return to at least 0.8 at a shift of four or more pixels within the disparity search. It can decline a real room with extensive tiling and can miss local repetitions. In the nonrepeating thin-rail fixture, standard and precision retained 315 and 118 errors over 100 mm respectively. Keep stereo estimates separate from measurements. See the [stereo tests](../../tests/unit/python/test_webxr_stereo.py) for three different periods and the small repeating region that should leave the rest of a view usable.
