# Pose refinement (`pose-refine`)

Tightens the camera poses a capture already has, with COLMAP on the CPU. It is for sessions streamed with poses
(AR runtimes, headsets). A session with no poses is solved by [`colmap-poses`](colmap-poses.md) instead.

It has been measured on a rendered room and on one recorded phone walk, where the splat came out much better (below).
One walk does not set a threshold, so those below are still adopted. No headset session has been measured.

## What it does

[`server/colmap/pose_refine.ts`](../../server/colmap/pose_refine.ts):

1. Takes one tracking epoch (the one with the most posed frames) and one image size.
2. Extracts SIFT features and matches a pose-gated pair list: capture-order neighbours and revisits
   ([`server/register/pair_list.ts`](../../server/register/pair_list.ts)), not every pair.
3. Writes the recorded poses as a COLMAP input model, then runs `point_triangulator` and `bundle_adjuster` twice.
4. Brings the result back into the capture's own frame and units. The turn is the mean of recorded orientation
   times solved orientation transposed. The size and shift are fitted from the solved camera centres to the recorded
   ones, over the frames the trimmed similarity (`fitWithTrim`) keeps.
5. Applies the gate.

The turn is not taken from the camera centres. On a walk in a straight line they do not fix the roll round it
(`pose_refine.test.ts`, "a straight walk is not rolled round its own line").

Tests: `tests/unit/server/pose_refine.test.ts` (faked COLMAP, synthetic poses with known error),
`tests/unit/server/pose_refine_server.test.ts` (the job on the real server), and
`tests/unit/server/pose_refine_toy.test.ts` (the real binary on a rendered room, `COLMAP_E2E=1`).

## Running it

`splat-train` runs it in-process before the first training of a session with recorded poses (Using the result, below).
The job of its own is request-only: nothing queues it (`tests/unit/server/server_core_requests.test.ts`).

```bash
curl -X POST localhost:8000/worlds/default/jobs \
  -H 'content-type: application/json' \
  -d '{"type":"pose-refine","scanId":"<scan-id>"}'
```

A training uses the result without being asked. To use an accepted result and never make a new one:

```bash
curl -X POST localhost:8000/worlds/default/jobs \
  -H 'content-type: application/json' \
  -d '{"type":"splat-train","scanId":"<scan-id>","payload":{"useRefinedPoses":true}}'
```

## What it writes

Into the session directory. `keyframes.jsonl` is never changed, and `colmap.poses.json` is never written.

| File | Contents |
|---|---|
| `pose-refine.manifest.json` | `status` (did it run), `decision` (`accepted` or `refused`), the reason, the metrics, the thresholds |
| `pose-refine.poses.json` | Accepted runs only: one `pose` per inlier frame, in the shape and frame of a keyframe's `pose`, and the solved lens when it was solved |
| `pose-refine.point-cloud.ply` | Accepted runs only: the triangulated cloud in the capture frame |

A quality refusal clears the previous refinement. A failed or cancelled retry preserves the previously accepted
poses while their input fingerprint still matches. The trainer skips an incomplete or mismatched seed cloud.
See the retry, refusal and damaged-cloud cases in [pose_refine.test.ts](../../tests/unit/server/pose_refine.test.ts).

## The gate

A frame is an **inlier** when its solved camera is within 0.15 m of its recorded position (`INLIER_GATE_M`) and
turned no more than 15 degrees from its recorded orientation. A run is accepted only when all of these hold:

| Check | Value | Refusal |
|---|---|---|
| Triangulated points | at least 100 | `too-few-points` |
| Frames with 15 or more observations | at least 8 | `too-few-frames` |
| Mean reprojection error | at most 2 px | `reprojection-too-high` |
| Solved focal length, when it started from a field of view | within 35% | `focal-implausible` |
| The trimmed similarity fit, and a size above zero | succeeds | `fit-refused` |
| Standard error of the fitted size (`fitUncertainty`) | at most 1% | `size-undetermined` |
| Inliers, as a share of the frames COLMAP could place | at least 90%, and 8 frames | `low-inlier-share` |
| Inliers, as a share of the frames **offered** | at least 80% | `low-inlier-share` |

A camera that stood and panned can have centres too close together, for their noise, to size the model; the run is
then refused (`pose_refine.test.ts`, "standing and panning").

A frame COLMAP triangulated nothing for stays at the pose it was given, so it is counted as not placed, never as an
inlier (`pose_refine.test.ts`, "a frame COLMAP triangulated nothing for is not an inlier").

**What the gate cannot see.** It measures agreement with the recorded poses, not the truth. A solve that moves every
camera a few centimetres the wrong way passes it. On the rendered room this happened with an earlier solver setting
(two-view tracks ignored).

## The lens

| Recorded | Policy | What COLMAP may change |
|---|---|---|
| `fx` and `fy` on every frame (the Quest and iOS apps) | `calibrated` | nothing: a pinhole with both focal lengths |
| the same, `perFrame` on each, 1% to 5% apart (an iPhone refocusing) | `reported` | focal length, from the median; the median principal point is held |
| `fovYDeg` only (the web scanner) | `fov-derived` | focal length |
| nothing, or the runtime's 60 degree placeholder | `unknown` | focal length, from COLMAP's usual guess |

A calibrated session whose frames report an `fx`, `fy` or principal point more than 1% of the focal length from the
median is not held to one lens: the trainer reads each frame's own (`pose_refine.test.ts`, "calibrated frames that
report different lenses are skipped"). It is skipped, unless every frame marks its lens as its own (`perFrame`, the
iOS app) and they are within 5%: then the focal length is solved as above and the refined set carries it
(`pose_refine.test.ts`, "a refocusing phone's lenses that differ a few percent are solved from their median"). Both
bounds are adopted, not measured.

The principal point and lens distortion are never solved: distortion is held at 0 because the splat dataset is a
pinhole. A field of view that was never measured on a device (Aura) falls under `fov-derived`, and the 35% bound is
the only check on it.

## Frames that keep their recorded pose

Frames of another tracking epoch or image size, frames without a full pose, and frames that are not inliers. A
training on refined poses leaves out the other epochs' frames, as any training does, and mixes the rest with the refined
ones, which share the capture frame.

A session is **skipped** when its unit is not a metre (`scaleMode` is 8th Wall responsive scale, or absolute scale
not ready), when it has fewer than 8 posed frames, when a calibrated session's reported lenses disagree, or when
COLMAP is not installed. 8th Wall absolute scale is
refined and recorded as `estimated-metric`. Frames with no `scaleMode` (the Quest app) are recorded as `unstated`
and treated as metres.

## Using the result

`splat-train` reads it, and makes it first when the session has none (`refinedPosesForTraining`,
[`server/splat/auto_poses.ts`](../../server/splat/auto_poses.ts); `pose_refine_server.test.ts`, on the Brush backend).
`payload.useRefinedPoses: false` or `SPLAT_TRAIN_AUTO_POSES=0` trains on the recorded poses. Brush and Spirula take it
(`pose_refine.test.ts`, "both trainers train on the recorded poses unless asked"); SplatKit refines by itself. The trainer's manifest records `refinedPoses: { used, frames, reason? }`, and the job's result says so
in words. If the keyframes changed since the solve, the result is not used and the training runs on the recorded poses
(`pose_refine.test.ts`, "refined poses are not used once the keyframes have changed").

`splat-align`, `panoptic-lift`, `floor-plan` and `place-register` still read the recorded poses.

## Measured on the rendered room

COLMAP 4.1.1 without CUDA, 32 views of 640x480, recorded poses with 2.5 cm of noise per axis and about 0.8 degrees
of yaw noise (`pose_refine_toy.test.ts`): position RMS error went from 4.4 cm to 0.9 cm and orientation RMS error
from 0.88 to 0.23 degrees. At 24 views the walk was too sparse and the run was refused. This is a rendered room with
no blur and no rolling shutter; it says the plumbing is right, not what a real room will do. The first measurement
went through a wrapper script that renamed two options for 4.x; on 2026-12-02 the stage ran Homebrew's 4.1.1 directly,
passing the names that binary lists, and gave the same numbers (`COLMAP_E2E=1`, all three toy tests passed).

## Measured on a recorded walk

One phone walk through several rooms, 264 photos in one tracking run, no phone depth, COLMAP 3.13 on the CPU. The solve took 6 to 9
minutes on four cores. Its answer differs from run to run: 225, 230 and 243 frames came out inside 0.15 m in three
runs, the median move was 4 to 5 cm, and 14 or 15 frames could not be placed, mostly neighbours facing blank walls. With 90%
asked of every frame offered, two of the three were below it; the share is now asked of the frames that were placed.

Brush then trained on each version, at 1920 px, with the same 31 photos kept out of training and scored. To fit the
graphics memory that was free, these splats were capped at 450,000, under half the default.

| Positions | Seed cloud | Steps | PSNR | Detail kept |
|---|---|---|---|---|
| recorded | none | 15,000 | 13.2 dB | 19% |
| refined | none | 15,000 | 12.6 dB | 17% |
| recorded | from the refinement | 15,000 | 19.0 dB | 37% |
| refined, the unplaced frames left out | from the refinement | 15,000 | 20.4 dB | 46% |
| refined, the unplaced frames at their recorded pose | from the refinement | 15,000 | 20.3 dB | 44% |
| refined, the unplaced frames left out | from the refinement | 30,000 | 20.3 dB | 48% |

"Detail kept" is the mean image gradient of the render over that of the photo. What this says:

- Most of the gain is the **seed cloud**, which a training on recorded poses without phone depth does not have. The
  positions add 1.4 dB and about a quarter more detail on top, and nothing without the cloud.
- Leaving out the frames that could not be placed, or trusting the six that moved more than 0.15 m, changed nothing
  measurable. The gate and the mixing stay as they were.
- Twice the steps did not raise the score.

The last setting of that table was then trained at full size, with the unplaced frames at their recorded pose:

| Steps | Most splats | PSNR | Detail kept | Training time |
|---|---|---|---|---|
| 15,000 | 1,000,000 (the defaults) | 20.4 dB | 49% | 6 min |
| 30,000 | 1,000,000 | 20.4 dB | 53% | 12 min |
| 30,000 | 1,500,000 | 20.7 dB | 56% | 14 min |

The longest and largest run kept more detail on all 31 photos, and its 0.3 dB is within two standard errors (0.19 each) of
none. It costs 2.4 times the time and a file half as large again, so the defaults stay. `BRUSH_TRAIN_ITERS` and
`BRUSH_MAX_SPLATS` raise them.

Read it with care: it is one walk and one trainer, each version was trained once, and a held-out photo's refined
pose was solved with that photo, so the refined rows are scored a little kindly. A capture with phone depth already has a
seed ([splat-train.md](splat-train.md), Seeded init), and was not compared.

## Limitations

- A very long session can need more pairs than the pair list allows (`MAX_PAIRS`, 20,000), and is then skipped.
- The editor has no control for the job itself; it is run by a training, or queued through the API.
- It adds minutes of CPU before the first training of a walk.
- The turn of the result is only as good as the recorded orientations on average. An error every frame shares (a
  camera mounted askew of the pose the runtime reports) is carried into the model; the position gate refuses it only
  when it moves cameras past 0.15 m.
- The size is only as good as the recorded camera centres. Its standard error treats their noise as independent
  between frames, so a drifting runtime is under-counted.
- The comparison above is not a test: nothing in the suite trains a splat.
