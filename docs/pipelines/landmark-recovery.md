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
- A requested branch or trimmed hedge can receive one extra crop if the
  original mask shows a large tree or broad shrub. The worker intersects
  a visible ridge or hedge front with the original mask and a second SAM
  mask. It needs a separate detector result and a free mask slot.
  `detail:branch` and `detail:hedge` stay photo-only. The `detail` field
  records both model estimates, the parent box, detector box and prompt.
  The reported quality is the lower of the two SAM estimates. The
  accuracy of the intersection remains unmeasured.
  On CUDA the detector releases GPU memory before segmentation. The
  [staging tests](../../tests/unit/python/test_mask_recovery.py) allow
  up to three candidate crops per eligible image ahead of that release.
  A child proposal can disappear after segmentation, or its parent can
  shift across the image centre. Only one matching crop can contribute a
  component after the final capacity check. Budget the extra detector
  work separately from the Apple replay timings below.
- For clipped vegetation or weak rock detections, the worker can inspect one
  smaller region and segment the original photo. A trunk repair combines
  only pixels supported by SAM. Its quality field keeps the lower component
  estimate. A competing stone requires a second registered observation.
  A stump crossing the boundary between two crops can get one centred
  close-up. Changing its label requires a rock in another photo, at
  least 12 matching features, local tracks, strong texture agreement
  and a new SAM outline matching the old one. A registered result stays
  photo-only. Two registered photos can also separate touching tree
  trunks when they agree on both stems. The split preserves the exact
  set of original mask pixels. Check the filenames in `witnesses`.
  The worker skips a close-up when it sees no competing stump or visibly
  incomplete trunk in the crop. This avoids some second detector calls
  but can miss small gaps in otherwise solid trunks.
- In utility rooms the worker can inspect a run of pipes near the middle
  of the frame. Both the detector box and the original SAM outline must
  be elongated. In rocky vegetation it can inspect ground near a broad
  bush. A moss detail requires a detector hit, SAM support and green
  pixels outside other objects except rocks. It stays photo-only. Its
  score describes the original SAM mask. Green texture can include
  leaves, so review it before identifying vegetation.
- A low railing cut by the image edge can trigger a search above it.
  Several rocks between trunks can trigger a closer look at smaller
  stones. Each of these masks needs at least 0.8 predicted SAM IoU.
  At the end of a row of tall trees, a second detector query can find
  a partly visible canopy. Only the largest tall connected component
  left outside all existing objects can become a photo-only tree detail.
  These searches share a budget with pipe and moss recovery. They require
  a requested label, an unused slot and at most one selected crop per
  photo. CUDA can stage up to two crops before the masks determine which
  side to inspect.
- A weak forest path spanning both sides can hide a stump or moss.
  The worker may request one more ground crop and segment it on the
  original image. CUDA can stage both sides for moss. A full frame can
  replace a weak path only when a smaller overlapping path remains.
  Focused and held paths stay untouched. Stump and moss details cannot
  create independent 3D tags.
- A checkout counter may first appear as a shelf or door. The worker can
  revisit an unfocused, weak label even at capacity. It requires display
  case and stool detections, a specific counter prompt and matching SAM
  pixels. A weaker replacement needs a second matching desk description.
  The old label and score remain available under `alternative`.
- For overlapping stools the worker can inspect the original box on
  a native-resolution image tile. It requires a better SAM estimate,
  keeps new pixels inside the original bounds and excludes other seats.
  The original quality estimate stays on the combined mask. The new
  estimate is in `detail.componentIoU`.
- At capacity, the worker can preserve a window and its nested pane
  together when the main mask already covers at least 99.9% of the
  pane. It needs two distinct pane detections. The window keeps the
  exact pixel union and the full nested observation under `pane`. A
  consolidation happens only after a projected pipe passes registration,
  local SAM and duplicate checks. The pipe stays photo-only.
- Overexposure can cause a pond mask to include the surrounding path.
  The worker can equalize grayscale images for feature matching, then
  use a registered prompt on the original colour photograph. A replacement
  must be smaller, have SAM quality of at least 0.85 and agree with the
  registered silhouette at IoU 0.8 or better. It stays photo-only.
- A row of overhead cabinets can obscure the adjacent full-height cupboard
  in a detector crop. The worker can start the crop below the top row. It
  still requires a tall, distinct mask next to the refrigerator in the
  original photo. A `detail:cabinet` result stays in photo review and
  cannot count as a second unit. The [cabinet and contrast
  tests](../../tests/unit/python/test_mask_recovery.py) exercise both the
  pre-segmentation and post-segmentation paths.
- When a small, weak towel detection appears near bathroom fixtures, the
  worker can check for competing interpretations. A closely matched box for
  a scale, bath mat, soap dish or bottle can flag `needs-another-view` if
  the towel lacks corroboration. The original outline is preserved and no
  competing label is added. This reuses the single context query budget.
  Positive searches take priority. A real folded towel may need another shot.
- A path or opening can have a more specific label in other photographs.
  The worker keeps the local outline and the original label under
  `alternative` if two distinct photos support the same interpretation
  without a competing vote. At least one registered view has to shift
  the image centre. Exposure variants alone are insufficient. Check
  `witnesses` for the other filenames. This remains photo-only.
- OpenCV with SIFT enables neighboring views. If descriptors fail on similar
  frames, the worker checks optical flow forward and backward. Mask overlap,
  texture and geometry must still agree. Small shrubs need local tracks
  and close agreement between projected and independently segmented masks.
  A rock or stump in front of a bush keeps its own pixels. For a fallen
  log the detector skips broad proposals that cover the foreground again.
  The optional SAM feature cache belongs to one job, with a 96 MiB limit
  on retained tensor storage.
  For a multi-photo job the dedicated worker disables parallel regions in
  OpenCV, then prepares features and matches up to three independent views
  at once. Setting `OPENCV_FOR_THREADS_NUM` leaves OpenCV thread configuration
  to the host. The worker avoids scheduling views in parallel when OpenCV
  reports multiple threads. Detector calls, SAM calls, file reads and mask
  decisions stay serial.

## Full-frame and registered detail replay

On the 44-scene field deck, a fresh Apple MPS pass matched 590 of 600
positive points, up from 580 on `6695ac50`. Both sides ran from the same
220 JPEGs. The initial masks, scores and review flags agreed exactly.
No previous positive check was lost. Distinct landmark groups rose from
173 to 174 of 176.

| Additional matches | Checks |
| --- | ---: |
| Snowy Forest stump | 3 |
| Mossy Forest detail | 2 |
| Rainforest Trail rock and touching stems | 2 |
| Gym Entrance counter | 2 |
| Pond reflection | 1 |

The nine existing outline checks retained mean IoU 0.8549. Both runs
passed 15 selected negative checks. These small, known samples cannot
establish precision elsewhere. In particular, the pond mask still includes
part of the rim. Four marks labelled crate sit on a cardboard box, and one
window mark sits on a curtain. The scorer still counts all five as misses.
Additional misses cover a pipe, chair, stool, moss and stump.

A second iteration reused the exact initial masks. It reran affected
photos and rescored all 44 scenes. Original-box SAM tiles recovered
the shaded pipe and a stool. Contrast-normalized registration kept the
pond hit and excluded four sample points on the rim that the previous
outline included. The revised pass matched 592 of 600 points, kept all
580 baseline hits, and left eight misses. Separate tile and exposure
probes consistently excluded the café chair mark near its contour.

Detector calls rose from 578 to 586 and follow-up SAM batches from 83
to 94. Initial detection used 521 calls in each run. Heavy concurrent
work on the Mac prevents a useful latency comparison.

## Checking a disputed edge detection

A cropped stump at the edge of a forest photo can be a standing trunk or
a rock. The [terrain check](../../scripts/mask_recovery.py) considers only
a single weak stump outside the requested focus. It preserves reviewed
detections and refuses to replace a confirmed object.

Two different source photos must contradict the same fragment. The
registration needs a change of view, local image agreement and matching
dimensions. Fresh detections on those original images then propose a
replacement. The target photo must independently support that shape under
SAM. For moss, only green pixels shared by all three views and outside
other vegetation survive. The replacement records its witnesses and the
previous label, score and bounds. It consumes the contested slot within the
12-mask limit. A registered mask cannot supply a new independent vote.
See the [positive and refusal cases](../../tests/unit/python/test_terrain_review.py).

The combined replay matched **594 of 600** fixed points across 220 views,
including the downward stump and upward moss checks. It retained all 580
previous hits and found 174 of 176 landmark groups. Fifteen negative
checks remained clear. Mean IoU held at 0.8549 on nine outlines. The run
used 590 detector calls and 100 follow-up SAM batches. Use the
[paired scorer](../../tests/support/compare_field_recovery.py) to compare
the same photos and reference points.

Six checks still failed. Four marks called a cardboard box a crate,
one window mark fell on a curtain and the café chair point sat two pixels
outside the mask. The score keeps the original references. The small
set of known scenes does not measure behavior in new rooms.

### Review the disputed references

Run the [annotation audit](../../tests/support/audit_field_annotations.py)
with the same prepared photos and saved results as the paired scorer.
It verifies the source and view hashes, then scores both proposals on
both runs without writing to the reference deck.

```sh
python tests/support/audit_field_annotations.py "$FIELD" "$BEFORE" "$AFTER" > review.json
python -m unittest discover -s tests/unit/python -p test_field_annotations.py
```

The [proposed annotations](../../tests/fixtures/field-annotation-review.json)
use the box label across all four visible projections and move the window
point onto the pane for all five video frames. Four frames already matched.
These edits add five matches to **both** runs, from 585 to 599 out of 600
on the alternate references. The detector still gained 14. Report the
original 580 to 594 until an independent review approves a new deck.
The chair edge remains unresolved under either set of references.

## Vegetation replay

From `81863b23` to `075c9caa`, matched landmark checks rose from 557 to
570 of 600 across 44 simulator scenes. The [point scorer](../../scripts/score_hdri_rehearsals.py)
counts distinct mask assignments within each photo. Repeated views of one
physical object can each count. These are positive checks and cannot establish
false-positive rates or mask accuracy.

| Scene | Before | After | New matches |
| --- | ---: | ---: | --- |
| Autumn Forest 02 | 19/20 | 20/20 | One fallen log |
| Pathway Morning | 16/22 | 22/22 | Four branch views and two bush views |
| Roof Garden | 11/13 | 13/13 | Two shrub views |
| Snowy Forest Path 01 | 22/23 | 23/23 | One slender trunk |
| Symmetrical Garden 02 | 9/12 | 12/12 | Three hedge views |

The replay kept all 1,870 prior masks including 64 held for review.
Of 15 new masks, 13 covered previously missed points. Two lacked an assigned
point. Among 30 remaining misses, 19 masks missed the marked pixel, ten
labels were absent and one mask covered two marks. Moss, tree stumps and
crates each account for four. Check the reference object and capture another
angle before changing labels or lowering confidence gates.

Both runs started from the same saved initial detections and masks. All
220 JPEG hashes, model revisions, prompts, detector thresholds and the
12-mask limit stayed fixed. Fresh follow-up inference on Apple MPS reproduced
the corresponding cached masks, scores and review flags exactly.

| Recovery work | Before | After |
| --- | ---: | ---: |
| Context detector calls | 21 | 21 |
| Crop detector calls | 24 | 31 |
| SAM batches | 60 | 77 |
| Replay time | 48.1 s | 54.6 s |

Times include local file I/O and replay bookkeeping after loading the
models. Each version ran once under shared load. Initial detection, network
transfer and Hub queue time are excluded. The extra crops cost compute.
Measure whole jobs on the intended pool before enabling this for every scan.

## Audit gains across two recovery runs

To regenerate one side of the comparison, run this command in each checkout
using the same source media, Python environment and accelerator. Point
`$RUN` at a fresh folder outside the repository. The [rehearsal
tests](../../tests/unit/python/test_field_rehearsals.py) check scene-local
feature reuse and separate result snapshots.

~~~sh
python scripts/rehearse_field.py "$MEDIA" "$RUN" --recover-focus --device mps
~~~

The [runner](../../scripts/rehearse_field.py) renders the five views and
runs fresh focused detection, retaining `initial.json` before recovery and
`focus.json` afterward. It skips the broad pass. Both models have to fit
in memory. Compare `focus.json` from one revision with `focus.json` from
another, using either run's input folders as `$FIELD`. A queued CUDA job
uses a different model staging order and needs its own checks.

The [paired scorer](../../tests/support/compare_field_recovery.py) compares two
complete focused passes on the same device backend. Give it the
[prepared deck](../testing/ASK_SIMULATION.md), two roots containing
`<scene>/focus.json` and a new output path. The scorer checks the original
pixels, camera views, model revisions, thresholds and prompts before writing
a CSV and a summary. It leaves the input runs unchanged.

~~~sh
python tests/support/compare_field_recovery.py "$FIELD" "$BEFORE" "$AFTER" "$REPORT"
python -m unittest discover -s tests/unit/python -p test_compare_field_recovery.py
~~~

Count the repeated observations of one marked position in a panorama as
one group. Keep video timepoints separate because their subjects can move.
For this Apple replay, the number of groups matched at least once rose from
170 to 171 out of 176. The branch in Pathway Morning was newly visible to
the detector in four of four eligible views. The other nine gains recovered
additional views of marks already matched somewhere. Five groups remain
unseen, including moss, a tree stump and a crate. These group IDs track
the test annotations. They cannot identify the same physical object across
different panoramas.

## Repeat on a second GPU

A separate RTX 3070 check ran all 220 photos through Grounding DINO and
SAM 2 afresh, with the two models using GPU memory in turn. Both recovery
versions saw the same initial masks for each batch. Scoring ran locally
after inference using the original 600 points. The detector received the
photos and prompts without annotations.

| Backend | All points before → after | Vegetation before → after | Lost hits |
| --- | --- | --- | --- |
| Apple MPS | 557 → 570 | 155 → 168 | 0 |
| NVIDIA CUDA | 530 → 536 | 147 → 153 | 0 |

The 178 vegetation checks cover trees, trunks, branches, fallen logs,
stumps, bushes, shrubs, hedges, flowers, lawn, moss and palms. Four
branch and two shrub improvements repeated on both runs. Across all
categories, 532 checks passed on both after recovery, 38 on Apple only,
four on NVIDIA only and 26 on neither. Never combine these as a single
recall score. Repeating the runs with matched precision, proposal order
and held-out lighting is the next test.

The shared NVIDIA host could not keep both models on the GPU within
the test budget. The staged run peaked at 2,160 MiB of allocated torch
memory. Disk contention, a resumed run and shared proposals make the
timing unsuitable for a speed comparison. The independent pooled
RF-DETR test measures a different model and workload.

## Earlier recovery baseline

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

## Saved-photo validation

Compared with `7c925696`, the 44-scene replay kept all 570 baseline hits
and recovered eight more checks out of 600. Those were two pipes, one moss
detail, a tree, a rail, a rock and two disambiguated shapes. The moss and
tree added previously unseen groups, giving 173 of 176. All 1,885 original
mask outlines survived. The remaining 22 misses include four views annotated
as a crate where the detector reported a box. The scorer still counts those
as misses.

Both sides reused the same first-pass masks for 220 photos and ran the
follow-up models on Apple MPS. Before the worker threading fix, an
alternating-order replay took 49.64 seconds at baseline and 51.63 seconds
with the extra checks. Detector calls rose from 52 to 53 and SAM batches
rose from 77 to 81. An additional replay with the model responses frozen
verified that the threaded worker preserved every mask, score and review
field on all 220 photos.
This is a recovery benchmark on known scenes. It cannot establish production
latency, precision on unmarked objects or generalization to new scenes.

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
