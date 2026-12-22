# Grounded SAM 2 for camera frames

Use this job to isolate objects named in a prompt. In the editor, select
a scan with camera frames, open **World → Advanced queue**, choose **Object masks → Grounded SAM 2**, enter names such as `monitor, keyboard, mouse` and click
**Queue Job**. A completed job links to **Download latest masks (.json)**.
See the [editor test](../../tests/mock-editor-inventory.spec.ts) and
[authenticated server test](../../tests/unit/server/grounded_sam2.test.ts).

To look for missed objects, try **Prioritize forward views for furniture**. The editor requests
up to 16 photos for this mask pass. It samples views across the room first,
then fills spare slots with steeper shots. This can miss objects on the floor
or ceiling. Leave it off for an even sample at the chosen limit (eight by default). The option
does not remove any photos from the session. Missing, inconsistent or invalid
camera poses fall back to an even sample at the requested limit.
See the [sampler tests](../../tests/unit/server/grounded_sam2.test.ts) and
[editor queue tests](../../tests/mock-editor-inventory.spec.ts).

To follow up on a saved scan, select **Run a focused pass** and choose one
or two names. With the same prompt and threshold as the previous broad pass,
Scan can process new angles and uncertain results first. A repeat can wait only
when both consecutive photos have strong matches for every focus name, registered
depth and similar camera poses in the same tracking frame. Some repeats stay
in the first group for comparison. See the [scheduling tests](../../tests/unit/python/test_focus_schedule.py).

The [saved job](../../server/grounded_sam2.ts) retains every selected photo.
Its previous result stays available until all photos finish and the server
validates the replacement. The JSON field `focusSchedule.order` lists processing
indices and `drained` lists the repeats processed last. The `frames` array
and 3D grouping stay in capture order. To compare with ordinary processing,
set `SCAN_MASK_FOCUS_PRIORITY=0` on the server. This changes neither the
photo budget nor the automatic room cross-check on save.

### Optional recovery on saved scans

Set `SCAN_MASK_FOCUS_RECOVERY=1` on the Scan server to try a second look on
local Grounded SAM 2 focused jobs without BioCLIP. The Python worker switch
is `--recover-focus` with `--focus`. This is off by default. It adds inference
time and does not affect streaming, pooled inference or automatic cross-checks.
The [recovery stage](../../scripts/mask_recovery.py) checks competing descriptions
for counters, cabinets and landscaping. It can send up to two additional boxes
per photo to SAM. It keeps the requested labels, threshold and 12-mask limit.
In a full frame a stronger large subject can replace a small, weak repeat.
Review holds and focused categories are protected.

If OpenCV with SIFT is available in the worker environment (tested with 4.11),
photos up to 1600 pixels on the long edge can supply up to two more box
prompts from nearby views. The worker requires global registration, local
texture matches and agreement with a fresh SAM mask in the target image.
It does not paint missing pixels or carry a recovered result into another
view. This is most useful for overlapping photos of static scenes with little
parallax. The source detector score belongs to the source view. Repeated
observations of one object are correlated evidence. Registered prompts are
kept as photo evidence and never count as independent 3D votes.

Look for `focusRecovery.registeredPrompts` to check whether registration was
available. An extra mask carries `confirmation` with the alternate prompt or
`registered:<source filename>`. Verify against the photo before accepting an
object. SAM's predicted mask quality does not establish the object's identity.

The [worker](../../scripts/grounded_sam2_worker.py) implements the image path of
[Grounded SAM 2](https://github.com/IDEA-Research/Grounded-SAM-2). It uses
[Scan's detector](../../scripts/grounding_dino_server.py) in-process, then
passes each frame's boxes together to [SAM 2](https://github.com/facebookresearch/sam2).
The prompts identify object classes. The masks can overlap. A monitor seen in
three frames counts as three sightings. With registered metric depth and camera
poses, [3D tagging](scan-tags.md) groups overlapping sightings and adds
candidates to GLB exports. A candidate can still be a duplicate. The job
does no video tracking, collider generation or plant organ identification.
[Panoptic scan](panoptic-scan.md) still handles dense room surfaces.
[Unsplat](unsplat.md) still takes its boxes from measured geometry or splat-detect.

## Setup

Run as the account that runs Scan, at the repository root with Node and
[uv](https://docs.astral.sh/uv/) on PATH.

```sh
npm run setup:grounded-sam2
```

The [installer](../../scripts/setup-grounded-sam2.mjs) creates a Python 3.12
environment in `.runtime/grounded-sam2`, installs the [pinned packages](../../scripts/requirements-grounded-sam2.txt)
and downloads only the configuration, tokenizer and safetensors files for
[Grounding DINO Tiny](https://huggingface.co/IDEA-Research/grounding-dino-tiny/tree/a2bb814dd30d776dcf7e30523b00659f4f141c71)
and [SAM 2.1 Hiera Tiny](https://huggingface.co/facebook/sam2.1-hiera-tiny/tree/de431c4043854a71d8101e17995dfe596bf101a5).
The cache is the server user's Hugging Face cache. Keep `HF_HOME` consistent
between setup and server if overriding it. A job runs offline, without the
Grounding DINO HTTP service.

The pinned SAM 2.1 checkpoint identifies itself as a video model. For still
frames, the worker builds an image configuration from its vision encoder,
prompt encoder and mask decoder. Video tracking settings stay out of the
image model. The worker, field rehearsal and Workshop benchmark use the same
local weights. An incompatible configuration or incomplete image weights
stop the job before inference. See the
[image loader tests](../../tests/unit/python/test_scan_tag_models.py)
(`Sam2ImageLoader`).

The stock container includes the scripts. Provision the environment, uv
and model cache separately in the container or a derived image. For a custom
PyTorch build use `GROUNDED_SAM2_PYTHON` to select the interpreter and run
`scripts/grounded_sam2_worker.py --install` with that interpreter. The
[tool lookup](../../server/exec_probe.ts) reports the interpreter through
`GET /capabilities`. The worker checks the checkpoints at job start.

The [driver](../../server/grounded_sam2.ts) uses `GROUNDED_SAM2_DEVICE=auto`
by default. Set it to `cpu`, `mps`, `cuda`, `cuda:N`, `rocm[:N]` or `xpu[:N]` for a specific
backend. The worker reports the device used. The job occupies the shared
queue while running, with a 900,000 ms default worker budget configurable
through `GROUNDED_SAM2_TIMEOUT_MS`. Missing interpreter, uncached checkpoints
or no usable frames give a skipped result with setup guidance. Runtime errors
fail the job. A failed or skipped run leaves the previous file in place.

## HTTP and output

Send an editor-authorized `POST /worlds/<slug>/jobs` with an existing scan ID.

```json
{
  "type": "grounded-sam2",
  "scanId": "scan-EXAMPLE",
  "payload": { "prompt": "monitor, keyboard, mouse", "maxFrames": 7, "threshold": 0.3 }
}
```

The [request rules](../../server/world/job_request.ts) distinguish jobs by scan,
prompt, model options, frame limit and detection threshold. Payload fields are optional.
See [Choosing a mask model](mask-engines.md) for per-model setup and device selection.

| Field | Default | Accepted values |
| --- | --- | --- |
| `engine` | `grounded-sam2` | Any [catalog ID](../../src/shared/mask-engines.ts). Omit the prompt for all RF-DETR or EoMT classes, or for animal sightings. |
| `bioclip` | false | Boolean. Add tentative labels to supported plant or animal crops. |
| `prompt` | Common room objects | 1–16 phrases, 200 characters total. Use short comma-separated names. |
| `maxFrames` | 8 | Integer from 1 to 16. [Evenly sampled](../../server/panoptic/panoptic_scan.ts) in capture order by default. |
| `preferForward` | false | Boolean for Grounded SAM 2 only. With this option on, job artifact metadata reports `sampling` as `forward` or `even`. |
| `threshold` | 0.30 | Detector score cutoff from 0.1 to 1.0. Lower values tend to admit more false positives. |

Poll `GET /worlds/<slug>/jobs` for the returned job ID. A successful job's
`grounded-sam2-output` artifact points to `GET /sessions/<id>/grounded-sam2.json`
for room models or `GET /sessions/<id>/megadetector-sam2.json` for wildlife.
Each success replaces the latest result in that slot, including a run that finds
zero instances. Save a copy before comparing prompts. The image masks are
private session data. A Place token alone cannot read them on a sign-in
protected server. The prompt is part of the world job, so avoid sensitive text.
The [deletion guard](../../tests/unit/server/scan_job_guard.test.ts) treats
this job as a reader of the session. The masks live inside the session folder.

In schema version 1, `models` records the selected model revisions. A frame carries its
source filename, SHA-256, width, height, processing time and instances.
`maskPng` is a base64-encoded binary PNG at the original resolution.
White pixels belong to the instance. Coordinates start at the upper left.
`bboxPx` is inclusive XYXY, `centroidPx` is the pixel mean and `areaPx` is
the foreground pixel count. Keep `detectorScore` separate from SAM's
`predictedIoU`. Neither measures ground-truth overlap. A mask covering at
least 90% of a frame carries `review: ["near-full-frame"]`. This is a review
heuristic. The server retains the mask.

Grounded SAM 2 keeps up to 12 boxes per frame after same-label overlap suppression
at 0.65 box IoU. Input images must be regular files up to 32 MiB and 40 million
pixels. A result exceeding 32 MiB fails before publication. Use fewer frames or
a narrower prompt in that case. See the [worker](../../scripts/grounded_sam2_worker.py)
and [test for complete prompt labels](../../tests/unit/python/test_grounding_dino_server.py).

## Real capture test on 14 December 2026

The [evaluation script](../../scripts/eval-grounded-sam2.py) uses the
[TUM RGB-D benchmark](https://cvg.cit.tum.de/data/datasets/rgbd-dataset),
Freiburg 1 Desk, by J. Sturm and colleagues, Technical University of Munich,
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). It verifies the
archive SHA-256, uses zero-based RGB rows 30, 120, 210, 300, 390, 480 and 570,
converts the 640 × 480 images to JPEG at quality 95 and pairs each to the
nearest recorded depth PNG, within 16 ms. The [depth format](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/file_formats)
uses zero for missing samples. This first test uses depth only for evaluation. The [3D export test](scan-tags.md#real-scan-test) also uploads it.

The [HTTP test](../../tests/unit/server/grounded_sam2.test.ts) starts an
isolated server, signs in, uploads all seven keyframes, registers the walk,
queues the job and checks the downloaded PNGs. The detector and segmenter
ran locally on an Apple M2 Max with MPS in FP32. Both runs used threshold 0.30.
The second prompt went directly through the same worker with the same JPEGs.

| Run | Masks | Covering ≥90% of frame | More than half of pixels have depth | Median depth coverage |
| --- | ---: | ---: | ---: | ---: |
| Server, short object names | 61 | 3 | 39 | 78.2% |
| Worker, more specific names | 55 | 3 | 33 | 71.4% |

The first prompt used monitor, keyboard, mouse, chair, bottle, cup, desk and
plant. The second used monitor, computer keyboard, computer mouse, office
chair, bottle, coffee mug, tabletop and potted plant. Three frames reached
the 12-mask cap with the first prompt. The first run's class counts were 15
keyboards, 13 monitors, nine mice, nine desks, six chairs, six cups, three
bottles and zero plants. These include repeat sightings and misclassifications.

All eight selected interior pixels landed in a matching mask. All areas,
bounds, centroids and source digests matched independent calculations.
The desk masks in frames 2, 4 and 7 covered 97.9–99.1% of their images,
including objects on the desks, even with predicted IoU above 0.95. Changing
the prompt to tabletop retained the problem. The small pixel check cannot
establish precision, recall or mask IoU. Test on labelled room captures before
using masks for automatic object extraction. See [next model choices](segmentation-models.md).

To repeat with the [original archive](https://webshare.cvg.cit.tum.de/g/rgbd/dataset/freiburg1/rgbd_dataset_freiburg1_desk.tgz),
pass a new output directory. The script saves the seven RGB-D pairs,
`server.json`, `alternate.json` and `report.json` outside the repository.

```sh
.runtime/grounded-sam2/bin/python scripts/eval-grounded-sam2.py ~/Downloads/rgbd_dataset_freiburg1_desk.tgz ~/scan-desk-test
```
