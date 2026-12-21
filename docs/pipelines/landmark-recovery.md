# Landmark recovery for saved photos

Queue a focused Grounded SAM 2 job with the original prompt and one or two
focus labels. To enable the extra pass on the server, set
`SCAN_MASK_FOCUS_RECOVERY=1`. For a local worker use `--recover-focus`
with `--focus`. Leave BioCLIP off for this pass. The feature is off by
default. See the [server dispatch](../../server/grounded_sam2.ts) and
[worker](../../scripts/grounded_sam2_worker.py).

## Reading the result

Check the photograph before using any extra tag. The
[recovery tests](../../tests/unit/python/test_mask_recovery.py) cover the
crop, registration, mask and capacity guards.

- `confirmation` records the contrast phrase, crop phrase or registered source
  file. A mask from a registered prompt stays photo-only. It cannot add an
  independent 3D vote for its source. See the
  [geometry tests](../../tests/unit/python/test_mask_geometry.py).
- For clipped vegetation or weak rock detections, the worker can inspect one
  smaller region and segment the original photo. A trunk repair combines
  only pixels supported by SAM. Its quality field keeps the lower component
  estimate. A competing stone requires a second registered observation.
- OpenCV with SIFT enables neighboring views. If descriptors fail on similar
  frames, the worker checks optical flow forward and backward. Mask overlap,
  texture and geometry must still agree. The optional SAM feature cache
  belongs to one job, with a 96 MiB limit on retained tensor storage.

## What the evaluation measured

The 44-scene replay used 220 photos and 600 positive landmark checks.
The previous pass matched 549. The additional checks matched 557, covering
three more trunk contours, two fallen logs, two video tree observations and
one rock. No previous hit was lost. These eight checks can cover repeated
views of the same object. The [point scorer](../../scripts/score_hdri_rehearsals.py)
does not measure false positives outside the annotated points or ground-truth
mask quality.

The subsequent optimization replayed frozen model responses. Full photos
with no eligible slot can still receive in-place repairs. A whole SAM batch
can be skipped only when no proposal can pass the existing gates. All 220
photos retained identical mask bytes, scores and review flags in this replay.

| Follow-up work | Before | After |
| --- | ---: | ---: |
| Contrast detector calls | 30 | 21 |
| Terrain detector calls | 24 | 24 |
| SAM batches | 89 | 61 |

An alternating-order CPU replay on 12 scenes took 9.397 and 8.974 CPU
seconds respectively. That test excluded model execution. Measure end-to-end
latency on the deployment worker before turning the feature on broadly.

## Replay a saved job through the real server

The [Mossy Forest replay](../../tests/support/replay-focused-masks.mjs) uses the
five original JPEGs from the simulator review. Unpack the review archive first.
Use a local worker interpreter with the pinned Grounding DINO and SAM 2 models
already cached. Run from the repository root with Node 26.

```sh
GROUNDED_SAM2_PYTHON=/absolute/path/to/python \
  node tests/support/replay-focused-masks.mjs /path/to/review/assets
```

The script checks the five input hashes before uploading them to a disposable
local server. It finalizes the walk and submits a focused mask job through the
authenticated job queue. It checks for trunk and rock evidence, preserved photo
order and refusal of anonymous reads. These views have no measured poses, so
the server must produce zero located objects. The reported time starts when
the test queues the job and includes worker startup. It cannot be compared
directly with warm inference timings.
