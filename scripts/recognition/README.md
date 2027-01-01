# Scan recognition replay

This is a private model evaluation. The normal panorama simulation remains a deterministic replay of the reviewed objects. This separate path measures detector recall. The release app still uses NanoDet. Only the debuggable Android package ending in `.modestest` reads the local ONNX evaluation pack. It has no download or production upload path for these weights. See the [YOLOE documentation](https://docs.ultralytics.com/models/yoloe/) and [Ultralytics licensing](https://www.ultralytics.com/license) before considering distribution.

## Recognition with permissively licensed checkpoints

The local evaluation uses four pinned checkpoints and no Ultralytics, MobileCLIP or ONNX runtime. The desktop path exercises Scan through Compass with the same 15 simulated environments. Android and Quest release inference are unchanged.

| Profile | Candidate tags | Detected out of 55 | Compass within 25 cm |
| --- | ---: | ---: | ---: |
| Previous hybrid, original reference | 344 | 54 | 49 |
| Four-model replay, original reference | 162 | 55 | 54 |
| Automatic filtering, corrected reference | 140 | 55 | 55 |
| After a separate visual review, corrected reference | 139 | 55 | 55 |

The [replay](run-permissive.sh) measures the automatic path. Grounding DINO and SAM 2 process ten views per environment. OWLv2 checks each primary frame. SigLIP 2 checks tight and wider crops against the same [competing descriptions](confusions.json) in every scene. [Mask checks](refine.py) remove nested and aggregate tags. Independent support matters when a plausible crop is a small part of a different object. SigLIP logits are uncalibrated. No scene IDs or approved object IDs select predictions.

### Visual review and precision

The [107 decisions](extra-reviews.csv) were made against full scenes, detail crops and the original EXRs. Count a distinct visible instance once. A repeated tag for a group, section or previously counted item is a duplicate, even if the first label was wrong. An incorrect class or unsupported object is a false positive. Picture frames count as wall art and museum penguin figures count as penguin exhibits. Sixteen judgments are tentative. This is a single visual review, with all thresholds evaluated on the development set.

The [post-replay check](audit_extras.py) is the first use of these decisions. It requires the 55 reference pairings to survive and checks the extras by Scan object ID, scene, label, mask and placement. Of 107 extras, 84 represent distinct additional objects, five repeat objects and 18 were graded false. The automatic path kept 84 real extras, zero duplicates and one disputed window. That is 139 accepted tags out of 140 overall, compared with 139 of 162. The separate reviewed export withheld the disputed tag. Only the 55 original objects have positional ground truth within this simulated mesh. Marker transport checks apply to every tag.

### Garden reference change

The [reviewed correction](../review-simulation-anchors.mjs) uses the original EXR and the packed depth mesh, independent of detector outputs. The previous reference at (315, 323) falls on foliage. The rounded center of four annotated roof corners is (450, 284). The correction preserves the observation ID, Thing ID, label and silhouette, recomputes the ray, position and projected coordinates, and records the old pixel in the manifest. Scan and Compass pin the same revised manifest. The [placement algorithm](curate.py) separately centers on the largest connected visible patch and finds a valid depth ray at (448, 289). The Compass error is 15.6 cm. The original algorithm still missed the corrected point by 2.46 m. Against the original reference the new run remains at 54 of 55. The distance tolerance and box scoring are unchanged.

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

Open `review.html` for the 55 reference placements and `extras.html` for the 107 verdicts. The check requires 55 matched boxes, 55 matched Compass placements, at most 140 tags, all 84 accepted extras, zero duplicates, at most one false positive and 15 GLBs with no validation errors. A change to the pre-filter proposal identities requires an updated visual review. The audit fails on a stale review. Keep the generated `replay/` data private. The two self-contained HTML pages need no live account.

### Model terms

The pinned recognition checkpoints list Apache 2.0 terms in the publishers' documentation. See [Grounding DINO Tiny](https://huggingface.co/IDEA-Research/grounding-dino-tiny), [SAM 2.1 Hiera Tiny](https://github.com/facebookresearch/sam2#license), [OWLv2 Base patch16 ensemble](https://huggingface.co/google/owlv2-base-patch16-ensemble) and [SigLIP 2 Base patch16 224](https://huggingface.co/google/siglip2-base-patch16-224). [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0) permits commercial use subject to its conditions. For distribution, retain the license and applicable notices, mark modifications and review all packaged dependencies. No weights are included in the source change.

The [Poly Haven assets](https://polyhaven.com/license) are CC0. The simulation reuses estimated depth grids. Upstream [Depth Anything V2](https://github.com/DepthAnything/Depth-Anything-V2#license) lists Small as Apache 2.0 and its larger variants as noncommercial. Confirm terms for the exact [indoor](https://huggingface.co/depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf) and [outdoor](https://huggingface.co/depth-anything/Depth-Anything-V2-Metric-Outdoor-Small-hf) Small conversions before redistributing those weights. Scan's own [PolyForm Noncommercial license](../../LICENSE) is separate. This evaluation grants no additional rights to distribute the application.

## Measurement

* Render ten perspective JPEGs for each of 15 panoramic rooms at one optical center. Start with the scored 90° × 960 × 720 frame. Add yaw offsets, a wide view and six tilted crops. The input is a fixed vocabulary shared across scenes. No reviewed boxes, rays, positions, object IDs, class lists per room or Compass projections enter inference.
* Reproject masks to the first camera using the measured view transforms. Associate same-label masks at 0.42 IoU, with one vote per viewpoint. Retain clusters at 0.20 peak confidence with at least two views, or a single at 0.45. The single-frame baseline uses 0.20. With `--anchor`, retain the full-frame silhouette when available and treat isolated primary detections like the baseline. With `--limit`, suppress competing masks above 0.65 IoU and cap the review queue. Mask IoU in replay metadata measures agreement with constituent masks. It is independent of the box IoU used for scoring.
* Snap the mask centroid inside the foreground and intersect a valid depth triangle. Retry neighboring pixels at mesh cuts. Discard missing hits. Independently check the ray against Scan's mesh geometry and validate node translation, observation, sidecar, ID and label. SHA-256 covers the row-major 960 × 720 binary mask as bytes 0 or 1.
* Exercise the private Scan server, automated confirmation, Place GLB, disposable PostgreSQL-compatible PGlite Memory store and a simulated Compass spatial grant. Capture the actual Three.js marker ID, sprite, name and position. Check revocation. A grant token is never exported.
* Score one-to-one by class and box IoU ≥ 0.50, then separately with a Euclidean distance limit of 0.25 m and 0.50 m. Only glasshouse/greenhouse and dining table/table are aliases. The matching maximizes cardinality before overlap. No ID can earn duplicate credit. A detection without a marker receipt is an offline estimate. Missing markers fail the end-to-end check.
* The pack is a development set of 55 reviewed anchors. The 107 extra judgments apply only to the four-model proposal set. The pack cannot establish held-out precision, metric tracking accuracy, real parallax or device latency. Grounding DINO and SAM 2 also contributed to the original reviewed annotations.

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

## Optional checks on the same 15 environments

Set `SCAN_BLENDER_TEST_BIN` to an installed Blender 5 executable before running `replay.sh` to verify each tagged GLB through the [Blender worker](../../docs/pipelines/blender-exchange.md) before Memory reads it. Keep output private. Run [check-layouts.sh](check-layouts.md) on the resulting replay directory to exercise proposals and revocation in a disposable database.

See [photo review](../../docs/pipelines/photo-review.md) for the calibrated 45-view camera check, editable correction proposals and independent GLB coverage verification after replay.
