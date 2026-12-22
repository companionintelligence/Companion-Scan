# Does the camera follow the room when tracking drops?

[Spatial replay](spatial-replay.md) · [Research plan](pose-depth-and-ask.md) · [Replay tests](../../tests/unit/node/continuous_walk.test.ts)

This offline exercise hides the camera pose during two parts of a ten-second turn. The scan retains the photographs. Each estimator predicts where the camera was, then a separate process compares those predictions to the virtual camera. The results measure interpolation from retained anchors. The estimates have no authority to close a rescan task, place a tag or register two scans.

## Reproduce the nine-room comparison

Use the saved Meta XR Simulator inputs from [the spatial replay](spatial-replay.md#inspect-the-replay). Use a new output folder. FFmpeg with libx264 is optional. Omit `--video` for still frames and scores only.

~~~sh
node --test tests/unit/node/continuous_walk.test.ts
mkdir "$WORK/walks" || exit 1
for folder in "$ROOMS"/*/sess-meta-posed
do
  room=$(basename "$(dirname "$folder")")
  node tests/support/render-continuous-walk.mjs "$ROOMS/$room" "$WORK/walks/$room" --video || exit 1
done
node tests/support/continuous-walk.mjs estimate "$WORK/walks" || exit 1
node tests/support/continuous-walk.mjs score "$WORK/walks" || exit 1
~~~

The [renderer](../../tests/support/render-continuous-walk.mjs) follows the first complete horizontal ring with a closed curve. It samples an eight-second walking loop followed by a stationary turn. It checks the left-eye photos against their hashes and reprojects them through the simulator mesh. Visible gaps in the source coverage remain dark. The camera has 480 × 360 pixels and a 350 px focal length. Its pose maps local axes right, up and back into metres. All 240 time slots use a 24 Hz clock.

- Give the estimator only `session/`. Each JSONL row names a JPEG and supplies an index, timestamp in milliseconds, run, epoch, calibration and hash. Each row contains a pose or `poseUnavailable`. The five missing images have neither rows nor files. The optional `walk.mp4` preview holds the previous frame during this interval.
- Keep `truth.json` and `motion.json` with the scorer. The first stores the virtual poses and fault labels. The second compares consecutive positions and view directions in the sparse source path and the complete virtual trajectory before tracking faults.
- The [CPU estimators](../../tests/support/continuous-walk.mjs) authenticate image bytes and use only anchor motion and timestamps to predict missing poses. They save separate JSONL files outside the session. The scoring pass checks frame IDs, run, epoch and timestamp, rejects duplicate estimates and writes `summary.json`. Read `recovered` as the number of predictions. Use `within25mm` over all eligible poses for the success rate. Empty error distributions are null.

| Frame indices inclusive | Condition | Expected result per room |
|---|---|---|
| 24–29 and 81–104 | Images survive, poses hidden | Score 6 short and 24 long gap positions and rotations |
| 121–125 | No images | No estimates |
| 157–163 | Tracking origin rotates and moves at frame 160 | No join between epochs |
| 208–215 | Rotation at a fixed position | No claim of recovered translation |

## December 21 development replay

The 712 archived left-eye images yielded 2,115 rendered photos over nine rooms. In Corridor, median camera spacing went from 1.064 m in the archive to 3.27 cm on the virtual path. Median direction change went from 60° to 2.03°. These are new synthetic samples of an existing scene. They provide no independent surface observations.

All three estimators used the same two retained endpoints per gap. Linear interpolates position and uses spherical interpolation for orientation. Smooth adds endpoint velocities from neighbouring anchors. Pace can bow that curve outward to preserve the expected travel distance when four retained speeds agree within 2%. It caps the adjustment at 5% of the expected distance.

| Room | Linear p95 position error (mm) | Smooth (mm) | Pace (mm) |
|---|---:|---:|---:|
| Bedroom | 111 | 2.3 | 2.3 |
| Corridor | 105 | 12.1 | 4.6 |
| Furniture-filled Room | 83 | 9.8 | 3.7 |
| Game Room | 111 | 2.3 | 2.3 |
| High-ceiling Room | 111 | 2.3 | 2.3 |
| L-shape Room | 117 | 13.4 | 5.1 |
| Living Room | 111 | 2.3 | 2.3 |
| Office | 151 | 49.7 | 21.6 |
| Trapezoidal Room | 86 | 10.0 | 3.8 |

Linear placed 75 of 270 withheld cameras within 25 mm. Smooth placed 259 and pace placed 270. Each abstained at all 180 control slots. The identical angular schedule across rooms gave 2.69° p95 rotation error for linear and 0.32° for both curves.

**Limits.** Office informed the pace experiment. Five [independent synthetic paths](../../tests/unit/node/continuous_walk.test.ts) used a different clock and integrated turn rates. Pace cut the p95 position error on two turns from 18.4 to 3.2 mm and from 26.8 to 8.2 mm. It left three large errors unchanged. An S-bend reached 26.7 mm, varying speed reached 28.7 mm and a hidden slowdown reached 42.2 mm. A smooth path can look convincing when a person stopped during a dropout. Require independent image evidence before trusting a new pose in an actual room.
