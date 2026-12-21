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
