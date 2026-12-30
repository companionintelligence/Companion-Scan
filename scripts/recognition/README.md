# Scan recognition replay

This is a private model evaluation. The normal panorama simulation remains a deterministic replay of the reviewed objects. This separate path measures detector recall. The release app still uses NanoDet. Only the debuggable Android package ending in `.modestest` reads the local ONNX evaluation pack. It has no download or production upload path for these weights. See the [YOLOE documentation](https://docs.ultralytics.com/models/yoloe/) and [Ultralytics licensing](https://www.ultralytics.com/license) before considering distribution.

## Recognition with permissively licensed checkpoints

The local evaluation uses four pinned checkpoints and no Ultralytics, MobileCLIP or ONNX runtime. The desktop path exercises Scan through Compass with the same 15 simulated environments. Android and Quest release inference are unchanged.

| Profile | Candidate tags | Detected out of 55 | Compass within 25 cm |
| --- | ---: | ---: | ---: |
| Previous hybrid | 344 | 54 | 49 |
| Four-model replay | 162 | 55 | 54 |

Grounding DINO and SAM 2 process 150 views. OWLv2 checks each primary frame. SigLIP 2 compares two crops per proposal against one shared vocabulary. Keep repeated detections with independent support. Use the crop margin to resolve ambiguous building categories. For placement, prefer surfaces with overlapping masks, avoid foreground occluders on structures and raycast against the estimated depth mesh. The exported tag records the evidence and initial identity. The 107 surplus tags are ungraded. See **Measurement** below for the limits of this development set.

All 49 previous matches survive. Three tables, a stool and a glasshouse now pass. The suburban garden house remains 2.118 m from its reference. Eight tree masks cover the reference pixel and zero house masks cover it. The selected roof pixel has four house votes. The closest valid depth hit on any house mask supported by at least two views is 0.273 m away. This diagnostic runs only after scoring. Keep the reviewed reference and the 0.25 m threshold fixed pending independent review.

### Run the four-model check

Use Node 24, Chromium for Playwright and compatible checkouts with their npm dependencies installed. Work in a new private directory outside the repositories. The initial dependency and model staging steps need network access. The runner checks all four weight digests and uses local models. It records per-scene placements and renders the review page after a successful replay.

```sh
export B=/absolute/path/to/Companion-Scan/scripts/recognition
export MEMORY_SOURCE=/absolute/path/to/CI-Memory
export COMPASS_SOURCE=/absolute/path/to/Companion-Compass
mkdir recognition-run && cd recognition-run
uv venv --python 3.12
. .venv/bin/activate
uv pip install -r "$B/requirements-permissive.txt"
npm install --no-save --no-audit --ignore-scripts gltf-validator@2.0.0-dev.3.10
python "$B/model_pins.py" --fetch
python "$B/test_recognition.py"
bash "$B/run-permissive.sh"
```

Open `review.html`. The check requires 55 matched boxes, at least 54 matched Compass placements, at most 165 proposals and 15 GLBs with no validation errors. Inspect `replay/results.json`, `replay/markers.json`, `replay/validation.json` and `replay/misses.json`. The browser review is self-contained. Keep the raw evaluation directory private.

### Model terms

The pinned recognition checkpoints list Apache 2.0 terms in the publishers' documentation. See [Grounding DINO Tiny](https://huggingface.co/IDEA-Research/grounding-dino-tiny), [SAM 2.1 Hiera Tiny](https://github.com/facebookresearch/sam2#license), [OWLv2 Base patch16 ensemble](https://huggingface.co/google/owlv2-base-patch16-ensemble) and [SigLIP 2 Base patch16 224](https://huggingface.co/google/siglip2-base-patch16-224). [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0) permits commercial use subject to its conditions. For distribution, retain the license and applicable notices, mark modifications and review all packaged dependencies. No weights are included in the source change.

The [Poly Haven assets](https://polyhaven.com/license) are CC0. The simulation reuses estimated depth grids. Upstream [Depth Anything V2](https://github.com/DepthAnything/Depth-Anything-V2#license) lists Small as Apache 2.0 and its larger variants as noncommercial. Confirm terms for the exact [indoor](https://huggingface.co/depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf) and [outdoor](https://huggingface.co/depth-anything/Depth-Anything-V2-Metric-Outdoor-Small-hf) Small conversions before redistributing those weights. Scan's own [PolyForm Noncommercial license](../../LICENSE) is separate. This evaluation grants no additional rights to distribute the application.

## Measurement

* Render ten perspective JPEGs for each of 15 panoramic rooms at one optical center. Start with the scored 90° × 960 × 720 frame. Add yaw offsets, a wide view and six tilted crops. The input is a fixed vocabulary shared across scenes. No reviewed boxes, rays, positions, object IDs, class lists per room or Compass projections enter inference.
* Reproject masks to the first camera using the measured view transforms. Associate same-label masks at 0.42 IoU, with one vote per viewpoint. Retain clusters at 0.20 peak confidence with at least two views, or a single at 0.45. The single-frame baseline uses 0.20. With `--anchor`, retain the full-frame silhouette when available and treat isolated primary detections like the baseline. With `--limit`, suppress competing masks above 0.65 IoU and cap the review queue. Mask IoU in replay metadata measures agreement with constituent masks. It is independent of the box IoU used for scoring.
* Snap the mask centroid inside the foreground and intersect a valid depth triangle. Retry neighboring pixels at mesh cuts. Discard missing hits. Independently check the ray against Scan's mesh geometry and validate node translation, observation, sidecar, ID and label. SHA-256 covers the row-major 960 × 720 binary mask as bytes 0 or 1.
* Exercise the private Scan server, automated confirmation, Place GLB, disposable PostgreSQL-compatible PGlite Memory store and a simulated Compass spatial grant. Capture the actual Three.js marker ID, sprite, name and position. Check revocation. A grant token is never exported.
* Score one-to-one by class and box IoU ≥ 0.50, then separately with a Euclidean distance limit of 0.25 m and 0.50 m. Only glasshouse/greenhouse and dining table/table are aliases. The matching maximizes cardinality before overlap. No ID can earn duplicate credit. A detection without a marker receipt is an offline estimate. Missing markers fail the end-to-end check.
* The pack is a development set of 55 reviewed objects. Additional objects are ungraded. It cannot establish precision, generalization, metric tracking accuracy, real parallax or device latency. Grounding DINO and SAM 2 also contributed to the original reviewed annotations.

## Reproduce the earlier YOLOE evaluation

Use compatible Scan, Memory and Compass checkouts with npm dependencies and Playwright Chromium installed. Use Node 24 and Python 3.12. Work outside all source trees. Set the paths below to absolute directories. Use a fresh directory per capture.

```sh
export SCAN_SOURCE=/path/to/Companion-Scan
export MEMORY_SOURCE=/path/to/CI-Memory
export COMPASS_SOURCE=/path/to/Companion-Compass
export B="$SCAN_SOURCE/scripts/recognition"
export SCAN_RECOGNITION_DIR=/path/to/private-evaluation
mkdir -p "$SCAN_RECOGNITION_DIR" && cd "$SCAN_RECOGNITION_DIR"
uv venv --python 3.12
. .venv/bin/activate
uv pip install -r "$B/requirements.txt"
python "$B/test_recognition.py"
python "$B/views.py" frames
```

Stage the assets listed in `assets.sha256` from [Ultralytics v8.4.0](https://github.com/ultralytics/assets/releases/tag/v8.4.0) locally. The export script checks the weight digests. Use the fixed vocabulary in `labels.json` for both the export and the installed model.

```sh
python "$B/export.py" yoloe-11s-seg.pt yoloe-26s-seg.pt yoloe-26n-seg.pt
python "$B/detect.py" yoloe-11s-seg.onnx yoloe-26s-seg.onnx yoloe-26n-seg.onnx
python "$B/fuse.py" desktop.json yoloe-11s-seg
python "$B/score.py" desktop.json
```

Build and install the [side-by-side Android QA app](../../docs/testing/ANDROID_SCAN_MODES.md) with `-PscanModesTest`. Only use an authorized test device. The script restarts that QA app and changes its evaluation pack. Raw image inference and mask decoding run inside the app. Multi-view fusion, ray checks, Scan GLB generation, Memory and Compass run on the test host. The normal shutter path uses a stricter threshold of 0.45, a mask interior point and no Gemma suggestion while this profile is active.

```sh
export ANDROID_SERIAL=emulator-5584
export SCAN_RECOGNITION_MODEL="$PWD/yoloe-11s-seg.onnx"
bash "$B/android.sh"
mobile="android-$(shasum -a 256 "$SCAN_RECOGNITION_MODEL" | cut -c1-12)"
python "$B/fuse.py" android-single.json "$mobile" --single
python "$B/fuse.py" android.json "$mobile"
python "$B/score.py" android-single.json android.json
bash "$B/replay.sh" android.json phone --min-placed 30 --max-tags 240
```

To return to NanoDet, stop the QA app, remove its two evaluation files and restart it. Never remove the app's other files.

```sh
app=com.companionintelligence.scan.modestest
adb shell am force-stop "$app"
adb shell run-as "$app" rm -f no_backup/detector.onnx no_backup/labels.json
adb shell am start -W -n "$app"/com.companionintelligence.scan.MainActivity
```

The heavier comparison expects the DINO and SAM revisions in `model_pins.py` to be locally cached. Use the same ten images and a reduced 40-category vocabulary. The optional offline combination keeps the full-frame geometry. For weak labels below 0.55 it accepts a mobile alternative only at ≥ 0.50 confidence, three distinct views and ≥ 0.75 box IoU. These are development heuristics. Scores from different model families are uncalibrated. The changes file and GLB tag keep the original label and supporting evidence.

```sh
PYTORCH_ENABLE_MPS_FALLBACK=1 python "$B/grounded.py" general
python "$B/fuse.py" full.json grounded-general --anchor --limit 24
python "$B/hybrid.py" full.json android.json hybrid.json
bash "$B/replay.sh" hybrid.json combined --min-placed 49 --max-tags 350
python "$B/review.py" review.html --run "Android" phone android.json --run "Combined" combined hybrid.json
```

Use a new output directory for each replay. To validate the binary glTF files, install `gltf-validator@2.0.0-dev.3.10` in the evaluation directory and run `NODE_PATH="$PWD/node_modules" node "$B/validate.cjs" combined`. The release regression thresholds above describe this model and pack. Unset recognition variables when running the existing reviewed-fixture regressions. No private weights are fetched in CI.
