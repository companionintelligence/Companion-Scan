# Choosing a mask model

In the editor, select a scan with photos. Open **World → Advanced queue → Object masks**.
Choose a model, set the photo limit and minimum score, then queue the job. Start with four
photos to check the vocabulary. Move to eight or sixteen for more views. A lower score
allows more candidates, including possible mistakes. A score of 70% does not establish
70% accuracy. See the [editor tests](../../tests/mock-editor-inventory.spec.ts).

For missed objects, select a Grounded SAM 2 list and leave **Run a focused pass**
on. The [presets](../../src/shared/mask-presets.ts) pick one or two names. You
can replace them or turn off the extra work for speed. The worker keeps the
wide results first, then checks those names separately if there is space
within the 12-mask limit. It discards overlapping copies. Queueing the job
starts both steps on the selected server. Live capture and automatic save jobs
keep their existing behavior. See the [15-scene replay](../testing/field-focus.md).

[Dense-frame tests](../../tests/unit/python/test_scan_tag_models.py) cover the
12-mask limit. With focus enabled, the worker keeps the strongest detection for each
category already represented on a full shortlist. It favors centered objects and
requested names when ranking the remaining repeats. It can skip an extra query
when the first requested name fills the last slot.

Two boxes in the wide pass can produce nearly identical masks. For example, a
rock may also be labeled as a stump. The worker keeps the weaker detection
in photo review when the stronger mask has predicted IoU of at least 0.60
and the masks overlap by at least 0.85 IoU. For repeated labels the overlap
threshold is 0.60. Held masks cannot suppress another tag. The
[overlap tests](../../tests/unit/python/test_scan_tag_models.py) cover
competing names, nested parts and preservation of the original mask pixels.

If a slot is still free, the worker can try up to three missing categories together
at a smaller scale. A frame with only small fragments skips this extra work.
The [retry tests](../../tests/unit/python/test_scan_tag_models.py) keep the pass
available for larger regions and long, thin shapes. For small objects, take a closer photo.
A hint at 80% of the requested threshold can trigger the search. Only a new detection
meeting the full threshold and matching the original box with at least 0.70 IoU can
qualify. At most one extra mask survives, with SAM predicted IoU of at least 0.60.
A recovered mask that reaches two edges of the frame stays in photo review.
The [photo reviewer](../../tests/mock-editor-inventory.spec.ts) identifies this second
pass so it cannot be mistaken for a separate camera view.

API clients can add `"focusLabels": "tree trunk, rock"` to a multi-name prompt
containing those names. Omit the field for a single pass. For close-ups of
plants or animals, see [local species suggestions](inat-species.md).

| Task | Selection | Server engine |
| --- | --- | --- |
| Name objects such as a desk lamp | Grounded SAM 2, with a short prompt | `grounded-sam2` |
| Check indoor tags across overlapping depth photos | Indoor cross-check | `room-crosscheck` |
| Fast survey of everyday objects | RF-DETR-Seg Nano, 312 px | `rf-detr-seg-nano` |
| First pass for room objects | RF-DETR-Seg Small, 384 px | `rf-detr-seg-small` |
| Compare more detail at a higher compute budget | RF-DETR-Seg Medium, 432 px, or Large, 504 px | `rf-detr-seg-medium`, `rf-detr-seg-large` |
| Separate objects and surfaces in one image | EoMT Small, 640 px, with a panoptic label map | `eomt-small-coco` |
| Common objects on a CPU | [LibreYOLO26 Seg](#libreyolo26), 640 px | `libreyolo26-seg` |
| Use a trusted instance segmentation export | Local ONNX exports | `yolo26-seg`, `yolo11-seg`, `yolov8-seg` |
| Check for animals | [MegaDetector + SAM 2](scan-tags.md#animal-sightings) | `megadetector-sam2` |

[RF-DETR](https://github.com/roboflow/rf-detr) supports overlapping instances.
[EoMT](https://huggingface.co/tue-mps/coco_panoptic_eomt_small_640_2x) assigns a segment to each
labelled pixel. When the photo hits the 12-mask budget, objects have priority. To focus
on geometry, choose **Room surfaces** for floor, wall and ceiling, or name one surface.
**Room objects** fills a short editable list of indoor COCO classes. Clear the filter to
restore all classes, including animals. The [worker tests](../../tests/unit/python/test_scan_tag_models.py)
check the label lookup, overlap, surface handling and revision manifest.

Choose **Review latest masks** in the completed job. Select a photo and a mask, then
toggle the overlay to check the edges. The [reviewer](../../src/viewer/frame-mask-review.ts)
verifies the source frame and scan. Surface labels and detections without registered depth
stay available in photos. They do not create 3D object tags. [Depth tests](../../tests/unit/server/scan_tags.test.ts)
cover the remaining pose and registration checks. Save the JSON or tagged GLB before comparing
runs. A new successful room pass replaces the latest room masks for that session.

## Survey a garden, forest or work area

Choose **Grounded SAM 2**. Start with a wide view of the bed, trail, kitchen,
desk or workshop. Choose a close-up list for leaves, mushrooms, ingredients
or PC parts when the photos are close enough to show them. Edit the names to
fit the subject. Switching lists preserves each draft while the panel is open.
Reset restores the selected [starting list](../../src/shared/mask-presets.ts).
The list changes the prompt. Select the relevant scan yourself. Save separate
results before comparing jobs on the same session.

Optional BioCLIP ranks supported crops locally. Select a mask in **Review latest
masks** to see suggestions or a request for a better view. The [ranker](../../tests/unit/python/test_bioclip_field.py)
abstains on invalid scores, a nonpositive winner or a cosine gap below 0.01.
This is a heuristic. Verify each name independently. Never use these labels
to decide what to eat. The [editor checks](../../tests/mock-editor-inventory.spec.ts)
cover changed photos, unconfirmed names and separate export filters.

## Check room tags across views

Choose **Indoor cross-check** for a slower review of a static room. Capture each item from
several positions at least 5 cm apart, with depth enabled. The server compares RF-DETR Small
with Grounded SAM 2 using a fixed room prompt on the same photos. The two passes share one
deadline. Each frame keeps up to 12 masks. Strong objects outside the prompt can still qualify.

A 3D candidate needs two different photos with overlapping measured depth, plus agreement
between models or enough consistent detections across views. Open **Review latest masks**
to inspect the retained photo evidence. Objects seen only once may be missed. The
[geometry tests](../../tests/unit/python/test_mask_geometry.py) cover repeated photos,
overlapping candidates and strong unprompted objects. The [queue test](../../tests/unit/server/grounded_sam2.test.ts)
uses seven photos without depth to check that no positions are invented.

## Install on a Scan server

Use the [targeted installer](../../tests/unit/node/mask_setup.test.ts) once per desired engine.
Normal jobs only load local weights. The [capability probe](../../tests/unit/server/capabilities.test.ts)
checks the scan-tags interpreter and the three files for each COCO model or two files per ONNX export. **Needs setup**
indicates a missing prerequisite. Workers verify the individual file hashes before loading.
Use the full `npm run setup:scan-tags` for the optional BioCLIP and IFC components.

```sh
npm run setup:mask-engine -- rf-detr-seg-small
npm run setup:mask-engine -- eomt-small-coco
npm run setup:mask-engine -- room-crosscheck
npm run --silent bench:masks -- /path/to/session rf-detr-seg-small eomt-small-coco
```

The [benchmark](../../tests/unit/node/mask_benchmark.test.ts) copies at most 16 evenly sampled photos
into a private temporary folder. It runs one fresh worker per model, reports whole-job time
and median per-frame time in milliseconds and removes those copies. The median includes
image decode and mask encoding but excludes model loading and the 3D solve. Mask count is
a workload measure. For labelled data, use the [seven-photo desk scorer](../../scripts/score_mask_instances.py)
to check boxes separately. Map COCO `tv` to the desk reference's `monitor` on a copy before scoring.

### LibreYOLO26

[LibreYOLO26](https://github.com/LibreYOLO/libreyolo26) is an Apache-2.0 model family with
the 80 COCO classes. It is separate from Ultralytics' YOLO26, which uses the `yolo26-seg` slot
below. Scan uses it for masks and, with `INFERENCE_MODE=libreyolo26`, to recognize objects
during a scan.

```sh
npm run setup:mask-engine -- libreyolo26-seg   # object masks
npm run setup:libreyolo26                      # recognition during a scan
```

LibreYOLO publishes PyTorch weights only. Setup downloads one checkpoint from a pinned commit,
checks its SHA-256, exports it to ONNX and keeps the weights' LICENSE and NOTICE beside the graph.
The export needs [uv](https://docs.astral.sh/uv/) and about 1 GB for PyTorch in
`.runtime/libreyolo26-export`, which you can delete afterwards. The
[installer tests](../../tests/unit/python/test_libreyolo26_export.py) cover the pins, a changed
download and a failed export. Setup installs the medium model. For a smaller one, run
`npm run setup:libreyolo26 -- s` (or `n`), with `--masks` for the mask model. To replace a model,
move its folder aside first.

- The score of a mask combines the class score with the model's own estimate of how well the
  mask fits, as LibreYOLO does it. The [decoder tests](../../tests/unit/python/test_yolo_masks.py)
  cover the score, repeated boxes and refused graphs.
- Recognition leaves people out and gives no description, so describing an object still needs
  `INFERENCE_MODE=ollama`. See the [detector tests](../../tests/unit/server/libreyolo26.test.ts).
- It knows the COCO classes only. On the [sample photos](../../tests/fixtures/simulation) it
  called a garden wall a train and a wall lantern a clock. Use Grounded SAM 2 for anything else.
- The weights are Apache-2.0. Their training data includes
  [Objects365](https://www.objects365.org/), which its authors offer for academic use. Check that
  this suits your use before you deploy it commercially.
- To use a model you trained yourself, export it with LibreYOLO and stage it with
  `scripts/yolo_masks.py libreyolo26-seg <model.onnx> <sha256>`.

### Local YOLO segmentation

Use a self-contained, trusted [ONNX export](https://docs.ultralytics.com/integrations/onnx/)
with permission for the intended use. Check the [model licence](https://www.ultralytics.com/license)
and dataset separately. Setup installs the CPU runtime. Supply the export and
its expected SHA-256 from a trusted source. No graph comes with Scan.

```sh
npm run setup:mask-engine -- yolo26-seg
.runtime/scan-tags/bin/python scripts/yolo_masks.py yolo26-seg /path/to/model.onnx "$EXPECTED_SHA256"
npm run --silent bench:masks -- /path/to/session yolo26-seg
```

For an export without embedded names, append `--labels /path/to/classes.json`
to the Python command. Use an ordered JSON array such as `["fern","tree trunk"]`
matching class IDs from zero. Select a matching slot for each model family.
The operator verifies the family and class order. The [installer](../../scripts/yolo_masks.py)
checks task metadata when present, runs a dry inference, and refuses to overwrite
a slot. To change models when idle, move the entire old folder out of
`.runtime/scan-tags/weights/` and retain it for rollback. The mask JSON records
graph and ordered vocabulary hashes. A file probe alone cannot verify either.

- Use single-image FP32 NCHW, three channels and fixed spatial dimensions. Supply
  two FP32 outputs, prototypes `[1,M,H,W]` and either raw `[1,4+C+M,N]`
  or final `[1,K,6+M]` rows. C is class count and M is mask channels. The
  [decoder tests](../../tests/unit/python/test_yolo_masks.py) cover both layouts,
  class-aware suppression on raw rows, center padding, conflicting silhouettes
  and changed manifests. Graphs with only boxes cannot supply masks.
- Leave the editor filter empty for all classes or enter up to 16 exact class
  names. When competing labels share at least 85% mask intersection over union,
  both stay in photo review. No default scan job or [pool worker](../../server/compute/masks.ts)
  selects a YOLO export. Jobs run on the selected server.
- `SCAN_YOLO_DEVICE` accepts `auto`, `cpu` or `cuda`. Auto prefers the CUDA
  execution provider when installed. Explicit CUDA requires that provider to
  initialize. The reported provider is the session priority, not a per-operation
  device trace. On GPU hosts install a compatible [ONNX Runtime GPU package](https://onnxruntime.ai/docs/get-started/with-python.html)
  instead of the CPU wheel and supply the other dependencies in
  [requirements](../../scripts/requirements-yolo-onnx.txt). Skip the CPU setup
  step. Optional BioCLIP runs on CPU for these exports.
- To repeat the [authenticated queue tests](../../tests/unit/server/grounded_sam2.test.ts),
  stage the COCO segmentation exports and set `SCAN_YOLO_TEST_FRAMES` to
  the seven desk JPEGs before running `node --test tests/unit/server/grounded_sam2.test.ts`.

### Accelerator selection

Use a [PyTorch build](https://pytorch.org/get-started/previous-versions/) that supports the target.
For a fresh environment, select a compatible wheel with [uv](https://docs.astral.sh/uv/guides/integration/pytorch/)
before the setup command. A device pin cannot add missing hardware support to an existing wheel.
`SCAN_TAGS_PYTHON` selects a custom interpreter for RF-DETR and EoMT.
`GROUNDED_SAM2_PYTHON` selects the separate SAM environment.

| Worker target | Operator setting |
| --- | --- |
| Automatic | `auto` tries CUDA or HIP, then Apple MPS, Intel XPU and CPU |
| NVIDIA CUDA | `cuda` or `cuda:1` for the second visible GPU |
| AMD ROCm | `rocm` or `rocm:1` checks for a HIP build and uses the PyTorch CUDA namespace |
| Apple silicon | `mps` uses Metal with CPU fallback permitted for unsupported operators |
| Intel GPU | `xpu` or `xpu:1` |
| CPU | `cpu` |

Set `SCAN_TAGS_DEVICE` for RF-DETR and EoMT. If unset they inherit `GROUNDED_SAM2_DEVICE`,
which defaults to `auto`. [Resolver tests](../../tests/unit/python/test_torch_device.py) cover
explicit device errors and visibility. [Server tests](../../tests/unit/server/grounded_sam2.test.ts)
check that clients cannot supply device pins or arbitrary checkpoints. To repeat the authenticated
test with all five fixed-category checkpoints installed, point `SCAN_MASK_TEST_FRAMES` at the
[desk JPEGs](grounded-sam2.md) and run `node --test tests/unit/server/grounded_sam2.test.ts`.

## Interactive masks in the hosted browser

Run `npm run setup:slimsam` before `npm run build` to stage the two
[SlimSAM](https://huggingface.co/Xenova/slimsam-77-uniform) graphs on the same origin.
The first **Try local mask** downloads about 40 MB of model data plus the browser runtime.
Tap a new point or use the arrow keys and Enter. The worker reuses the photo embedding
until the preview closes. This preview leaves saved evidence unchanged. A WebGPU failure
retries locally with WASM. No photo is uploaded for this action. Native bundles omit the worker
and still have the server job controls. See the [graph tests](../../tests/unit/node/slimsam.test.ts),
[packaging tests](../../tests/unit/node/native_build.test.ts) and [optional browser exercise](../../tests/mock-editor-inventory.spec.ts)
with `SCAN_SLIMSAM_TEST=1`.

For live capture hints on paired clients, enable [NanoDet previews](../operations/HUB_POOL.md).
The [two-pass matcher](../../tests/unit/node/preview-tracker.test.ts) uses the confidence association
idea from [ByteTrack](https://github.com/FoundationVision/ByteTrack). A lower-scoring box can
continue a strong match for one frame. The scanner clears matches across session, tracking or camera
discontinuities. This adaptation uses overlap between adjacent photos, without motion prediction
or persistent object IDs. Saved 3D identity still depends on the scan geometry.
