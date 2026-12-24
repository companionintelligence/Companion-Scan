# Compare a saved walk with MapAnything

Use the [experimental worker](../../scripts/mapanything_worker.py) for a private second reconstruction of overlapping views. Check [the input and output contract tests](../../tests/unit/python/test_mapanything_worker.py) before running a full walk. The output is an estimated point cloud aligned to the supplied poses. A room dimension or statement about where an object moved still needs independent measurements.

## Install once on the authorized worker

Use the [Apache model](https://huggingface.co/facebook/map-anything-apache) and [pinned model implementation](https://github.com/facebookresearch/map-anything/tree/b9e220cd778b8559e8a868a553bc6890e684ae94). The [default weights](https://huggingface.co/facebook/map-anything) have different terms. The worker checks exact SHA-256 hashes of both the configuration and the 4.91 GB safetensors file. It instantiates DINOv2 from the installed MapAnything package without a Torch Hub download. Keep weights and outputs outside the repository.

Set `WORK` to a fresh private folder. These commands use Python 3.12 and the CPU or Apple GPU environment. For a CUDA worker, install compatible PyTorch and TorchVision wheels for that host.

```sh
uv venv --python 3.12 "$WORK/env"
PY="$WORK/env/bin/python"
uv pip install --python "$PY" \
  'torch==2.8.0' 'torchvision==0.23.0' 'numpy==2.3.5' 'scipy==1.18.1' \
  'safetensors==0.8.0' 'accelerate==1.16.0' 'uniception==0.1.7' \
  'mapanything @ git+https://github.com/facebookresearch/map-anything.git@b9e220cd778b8559e8a868a553bc6890e684ae94'
mkdir "$WORK/weights"
REV=00f9c245bbcb60522d1ed7f9e9d88462c6e3f38a
for file in config.json model.safetensors
do
  curl -fL "https://huggingface.co/facebook/map-anything-apache/resolve/$REV/$file" \
    -o "$WORK/weights/$file" || exit 1
done
"$PY" -m unittest discover -s tests/unit/python -p test_mapanything_worker.py -v
```

## Enable the optional server download

Leave this off unless the Scan server can run the worker locally. Install the Python dependencies and weights above on that host. Use absolute paths visible to the service account and set these environment variables before starting the server.

```sh
export SCAN_MAPANYTHING=1
export SCAN_MAPANYTHING_PYTHON="$WORK/env/bin/python"
export SCAN_MAPANYTHING_WEIGHTS="$WORK/weights"
export SCAN_MAPANYTHING_DEVICE=cpu
```

The default device is `cpu`. Choose `mps` on a supported Mac or `cuda` for a compatible NVIDIA setup. The [server adapter](../../server/room/mapanything.ts) runs the worker offline with a ten-minute deadline. It selects 3–12 overlapping calibrated views from one metric tracking run and epoch. A stationary panorama cannot supply this translation.

1. Open the saved scan in [Explore](../../explore.html). Select **Add MapAnything estimate** and then **Build room** or **Rebuild room**. A server must advertise support. The checkbox starts off and the choice is scoped to that scan during the page visit.
2. Wait for the room build to complete. If the estimate passes verification, choose **View estimate** to orbit the isolated photo cloud. Choose **More formats → MapAnything · GLB** to save a separate point cloud. Use the measured room for dimensions.
3. If the option is missing, check the latest room job for `Optional point estimate unavailable`, verify the paths and try the selected-image command below. A failed optional estimate can still leave a usable measured room.

Explore always sends an explicit choice, including when the capability request fails. API clients can set a boolean `payload.mapAnything` on a `room-reconstruct` request. An omitted choice preserves the server default for existing clients. Disabling an estimate for a rebuild skips prediction. It does not delete an existing verified estimate from the session. Explore offers an estimate only with the most recent successful room build. See the [browser regression tests](../../tests/mock-explore-room-model.spec.ts).

The [server and download tests](../../tests/unit/server/mapanything.test.ts) cover view selection, scan ownership, source checks and the link from a completed job. The private `GET /scans/:filename/estimate.glb` route requires the signed-in account that recorded the walk. It rechecks the source images and calibration before serving the GLB. The server discards temporary depth and hint arrays. Unset `SCAN_MAPANYTHING` and restart to disable both new estimates and downloads. This leaves already stored estimates in their sessions.

## Run on selected images

Set `SESSION` to a saved keyframe directory. Supply an explicit list of 2–16 increasing indices from one metric tracking run and epoch. Each lens must be calibrated per frame. In the [simulator sweep fixture](../../tests/support/webxr-stereo-fixture.mjs), four headings yield four triplets. Keep headings with no visual overlap in separate groups. The worker requires at least 25 mm of translation in each group. Withhold check views before choosing inputs.

```sh
HF_HUB_OFFLINE=1 PYTORCH_ENABLE_MPS_FALLBACK=1 "$PY" scripts/mapanything_worker.py \
  "$SESSION" "$WORK/candidate" --device mps --weights "$WORK/weights" \
  --mode posed --group-size 3 --indices 60,72,84,204,216,228,348,360,372,492,504,516
```

The model can receive images only (`rgb`), images plus camera calibration (`calibrated`), calibration and poses (`posed`), or those plus measured depth (`rgbd`). Even in the image-only experiment the worker uses source calibration to restore the original pixel grid and original poses to place the predicted points in Scan coordinates. The RGB-D mode uses [measured depth registration](../../scripts/mask_geometry.py) and requires usable samples in each group. Keep evaluation references outside the session and never feed them into the model.

## Inspect a candidate

Open `cloud.glb` in a viewer that supports colored points. The worker saves this, `predictions.json` and two original-resolution arrays per selected JPEG in a new directory. Each `.f32` contains little-endian float32 forward camera depth in predicted metres. The matching `.conf.f32` stores a model score with no probability interpretation. Zero marks invalid, masked or cropped pixels. Nearest-sample warping uses the actual preprocessing transform so the output cannot interpolate through an invalid region. The manifest includes the source lens, OpenCV camera-to-world transform, checkpoint revision, hashes and timing after model load. The [test suite](../../tests/unit/python/test_mapanything_worker.py) covers crop boundaries, invalid predictions, calibration, withheld images, separate sweeps, changing source records and refusal to replace prior results.

Compare the same camera rays against independent reference depth and record missing regions, large depth errors and coverage per room. The cloud samples predicted points from each view and can include repeated surfaces. It is suitable for inspection. Do not publish it as sensor depth, let it modify a measured floor plan, or automatically replace an approved solve. Keep predictions under the same access and retention rules as the original images.

## Surface hints for a second look

The [surface routine](../../scripts/mapanything_geometry.py) uses the same camera-Z estimate and calibrated source rays. It compares four direct neighbors, then estimates a camera-facing normal from opposite horizontal and vertical 3D samples where the surface is continuous. Inside a fully continuous 7 × 7 patch an inverse-depth plane fit reduces banding from repeated source samples. A visible step may be an object boundary, an occlusion or a bad depth estimate. Use it to suggest another view. An edge alone never identifies an object or confirms a measurement. This path requires no MoGe weights.

For each input, read `kf-NNNNN.hints.bin` as a source-height × source-width × 4 array of signed bytes in row-major order. Divide the first three components by 127 to recover the normal in OpenCV camera axes. Rotate by the 3 × 3 basis of `cameraToWorldCV` for the scan frame. Interpret the fourth component using the versioned `surfaceHints.status` table.

| Code | Meaning | Normal |
|---|---|---|
| 0 | Estimated locally continuous surface | Camera-facing XYZ |
| 1 | Depth discontinuity beyond the larger of 25 mm and 4% of local depth | Unavailable |
| 2 | Missing neighbor, image margin or unstable normal | Unavailable |
| 3 | Invalid centre depth | Unavailable |

The predictions manifest includes `hintsSha256` and counts per frame. GLB node extras carry the counts and format. Detailed hint files stay in the private worker output directory. The [normal and edge tests](../../tests/unit/python/test_mapanything_worker.py) exercise an oblique plane, missing pixels, a discontinuity and an invalid lens.

## Compare two models on identical simulator rays

Use one subdirectory per room, named identically in each input root. The fixture root contains the four-sweep [simulator output](../../tests/support/webxr-stereo-fixture.mjs) for each room. The other roots contain the [baseline predictions](../../scripts/feedforward_depth.py) and MapAnything predictions made from those same twelve photos. Reserve the simulator reference depths for scoring. The comparison refuses RGB-D predictions.

```sh
"$PY" tests/support/paired-feedforward-rays.py \
  "$WORK/sweeps" "$WORK/baseline" "$WORK/mapped" "$WORK/paired.json" \
  --error-maps "$WORK/error-maps.json"
```

For 640 × 480 references, the optional `--error-maps` file preserves each scored ray's location. Look up the room name, frame position, mode and model in that order. Decode the base64 string into a 160 × 120 row-major array of unsigned bytes. Each cell at `(x, y)` corresponds to the source pixel at `(4x, 4y)`. A zero means the reference or either estimate was unavailable. Codes 1, 2 and 3 mean below 25 mm, 25–100 mm inclusive and above 100 mm respectively. Omit the flag for other resolutions.

The [paired evaluator](../../tests/support/paired-feedforward-rays.py) uses the [depth evaluator](../../tests/support/score-feedforward-depth.py) to validate the saved inputs and fit scale from odd stereo rows. It scores the four centre views on a separate four-pixel grid, once at raw scale and again after stereo scaling. A view without a usable scale contributes only to the raw result. Read `totals`, `rooms` and each room’s `frames` in the new JSON file. For each mode, divide `under25mm` or `over10cm` by `matched` to compare Euclidean error on the same valid rays. A zero denominator means there is no comparison. Also report each model's `eligible` count before intersection so missing predictions stay visible. These fractions measure ray accuracy. Use the separate depth evaluator for coverage of unique surface cells. The [pairing tests](../../tests/unit/python/test_paired_feedforward_rays.py) cover missing and reordered pixels, unsupported views and strict threshold boundaries.

## Repair local scale and inspect stereo gaps offline

The [support solver](../../scripts/mapanything_support.py) takes the saved session and the separate `posed` predictions from the selected-image command. It runs locally on CPU without another model call. It writes comparison files in a new directory. These estimates stay separate from the saved scan, server job, floor plan and sensor depth.

Use **two to four translated WebXR triplets** in a single metric run and tracking epoch, with `--group-size 3` on the prediction step. Each centre image needs a view on either side with matching dimensions. The [stereo tests](../../tests/unit/python/test_webxr_stereo.py) cover the sideways baseline, flat pans and rejected views. At least two sweeps must pass. The solver rejects either image dimension above **960 pixels** so that the stereo and prediction pixels correspond exactly. It also refuses RGB-D, unposed and mixed-session inputs. Keep the larger originals for review if you need to prepare a second calibrated set at lower resolution.

```sh
"$PY" scripts/mapanything_support.py "$SESSION" "$WORK/candidate" "$WORK/support"
"$PY" -m unittest discover -s tests/unit/python -p test_mapanything_support.py -v
```

- Open `dense-before.glb` and `dense-after.glb` together to inspect local scale. Both clouds sample the same valid centre rays every four pixels by default. The first scales each model view by its median stereo ratio. The second tries progressively wider local inverse-depth planes, requiring low disagreement with the locally scaled prediction and support in at least three quadrants. Both fits use odd stereo rows. Unsupported corrections fall back to the first estimate. A view needs at least 128 scale correspondences and a sampled prediction. Without any such views, only the stereo files are produced.
- Open `stereo-before.glb` and `stereo-after.glb` to inspect conservative gap filling. The second file retains all original points and appends estimates in unoccupied 1 cm cells. A fill needs surrounding support in four quadrants, a consistent local prediction, agreement between both side photos that beats alternate depths and no free-space conflict with other sweeps. No inferred fill seeds another fit. The [support tests](../../tests/unit/python/test_mapanything_support.py) check that flat imagery, masked predictions, model steps and stale source files cannot supply false support.

For replay, generate both pairs for every fixture **before** opening the independent simulator references. Keep the default sampling stride for this comparison. Use the same room directory names under `sweeps`, `mapped` and `coverage`.

```sh
mkdir "$WORK/coverage"
for fixture in "$WORK"/sweeps/*
do
  name=$(basename "$fixture")
  "$PY" scripts/mapanything_support.py "$fixture/session" \
    "$WORK/mapped/$name" "$WORK/coverage/$name" || exit 1
done
"$PY" tests/support/score-mapanything-support.py "$WORK/sweeps" "$WORK/mapped" "$WORK/coverage"
```

The [comparison](../../tests/support/score-mapanything-support.py) reopens the four frozen GLBs per room. It checks both dense projections against the original prediction mask in raster order and verifies that the repaired stereo cloud retains every baseline point. The [tests](../../tests/unit/python/test_mapanything_support.py) reject reordered and duplicated rays. Read `summary.json` for aggregate scores and each room's `score.json` for its counts. Each reference cell is 2 cm wide and counts once when a sample lands within 25 mm of its reference. `meanRoomCoverage` gives rooms equal weight. `coverage` weights them by reference cell count. Compare errors within each pair because the stereo and dense outputs sample different rays.

For each room and comparison, inspect `accepted` for the centre indices used and `rejected` for each missing view and its reason. The [ledger regression](../../tests/unit/python/test_mapanything_support.py) requires every requested triplet to appear once as accepted or rejected. A repaired file must also identify its added slice for every accepted triplet. The coverage denominator includes all four reference views, even when one cannot support a stereo scale. Comparisons on these development fixtures do not establish performance in unseen rooms.
