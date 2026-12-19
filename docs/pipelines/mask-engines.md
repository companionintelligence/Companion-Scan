# Choosing a mask model

In the editor, select a scan with photos. Open **World → Advanced queue → Object masks**.
Choose a model, set the photo limit and minimum score, then queue the job. Start with four
photos to check the vocabulary. Move to eight or sixteen for more views. A lower score
allows more candidates, including possible mistakes. A score of 70% does not establish
70% accuracy. See the [editor tests](../../tests/mock-editor-inventory.spec.ts).

| Task | Selection | Server engine |
| --- | --- | --- |
| Name objects such as a desk lamp | Grounded SAM 2, with a short prompt | `grounded-sam2` |
| Check indoor tags across overlapping depth photos | Indoor cross-check | `room-crosscheck` |
| Fast survey of everyday objects | RF-DETR-Seg Nano, 312 px | `rf-detr-seg-nano` |
| First pass for room objects | RF-DETR-Seg Small, 384 px | `rf-detr-seg-small` |
| Compare more detail at a higher compute budget | RF-DETR-Seg Medium, 432 px, or Large, 504 px | `rf-detr-seg-medium`, `rf-detr-seg-large` |
| Separate objects and surfaces in one image | EoMT Small, 640 px, with a panoptic label map | `eomt-small-coco` |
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
checks the scan-tags interpreter and the three files for each fixed-category model. **Needs setup**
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
