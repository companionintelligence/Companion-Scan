# Does the camera follow the room when tracking drops?

[Spatial replay](spatial-replay.md) · [Conversational rescans](conversational-rescan.md) · [Research plan](pose-depth-and-ask.md) · [Replay tests](../../tests/unit/node/continuous_walk.test.ts)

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

## Compare the same wall request on two scanner builds

Serve the older checkout and the candidate with Vite on separate loopback ports. Run the [paired HUD replay](../../tests/support/replay-guided-walk.mjs) in the candidate checkout with local Playwright Chromium installed.

~~~sh
node tests/support/replay-guided-walk.mjs "$ROOMS" "$WORK/walks" "$WORK/guided" \
  https://127.0.0.1:25873 https://127.0.0.1:25872
~~~

The replay chooses one wall inset per room that projects near the middle of a saved image. It feeds both builds the same simulated planes, first pose and subsequent photo acknowledgement. Check the frame index, hash, target, completion flag and reticle visibility in `result.json` and the paired screenshots in each room. The photo number shown by the guide is the saved index plus one. Black regions in the RGB image have no source texture.

All nine selected cases advanced after one projection in the original build. In the candidate all nine kept the marker and requested another view. This measures the first cue only. The [mock HUD check](../../tests/mock-rescan-patches.spec.ts) follows a second angle and a registered depth sample. The [patch tests](../../tests/unit/node/rescan_patches.test.ts) exercise foreground edges, intervening walls and tracking changes. Two projected views still leave depth unverified.

## What happens if the person follows the cue?

Use the same candidate Vite server and a separate output folder for each experiment. The [follow-up replay](../../tests/support/guided-confirmation.mjs) re-renders the chosen frame and requires its SHA-256 to match the archived JPEG. It compares available later camera positions in the same tracking epoch against a new virtual branch. On that branch the camera turns 90° away from the target and then moves 45 cm sideways while facing the same inset. Both new images come from the same room mesh and archived textures. The phone guide and WebXR panel read the same scripted acknowledgements.

~~~sh
for mode in confirm registered
do
  node tests/support/replay-guided-walk.mjs "$ROOMS" "$WORK/walks" "$WORK/$mode" \
    "--$mode" https://127.0.0.1:25872
done
~~~

The RGB trial supplies no depth. In the registered trial only the returning image carries simulated camera-Z in millimetres. The depth buffer uses the same lens, frame and pixel grid as the image, with untextured or invalid samples omitted. Each trial writes a sibling JSON report with the per-room results. Each room folder holds the exact RGB files, poses and HUD screenshots. Compare `cue.png`, `wrong.png` and `side.png`.

For scoring alone, check the 5 × 5 neighbourhood around the projected target. Record texture holes, foreground occlusion, more distant geometry and missing depth separately. Count a view as supported when at least 20 samples have texture and lie within 10 cm of the target camera depth. The [scoring test](../../tests/unit/node/continuous_walk.test.ts) checks the categories. Neither trial establishes real sensor precision or independent reconstruction coverage.

On the December 21 paths, none of the nine selected views had a qualifying later partner before the epoch changed. Trapezoidal Room had no later posed frames in that epoch. The wrong direction advanced zero requests. All nine directed RGB pairs reached the two-view step and left depth unverified.

| Same simulated return images and depth | Original coarse grid | Focused check |
| --- | --- | --- |
| Bedroom, Furniture-filled Room | 2 confirmed | 2 confirmed |
| Corridor, Living Room, Office | 3 pending | 3 confirmed |
| Game Room, High-ceiling Room, L-shape Room, Trapezoidal Room | 4 pending | 4 pending |

The coarse grid could confuse an angled wall with a foreground edge. The guide now keeps 25 extra registered samples (50 bytes) locally for the pinned inset. It compares each sample with the expected depth where its own ray meets the mapped plane. All 25 must agree within 2.5 cm or 1% of the expected depth, whichever is greater. A hole, a conflicting sample, a different pin or a missing depth acknowledgement prevents this confirmation. All four pending cases had foreground geometry at all 25 return pixels.

### Opposite side follow-up

The registered replay fixes a second camera position before inspecting the first return. It mirrors the first 45 cm displacement about the original camera and aims at the same wall inset. Only pending requests receive this extra image and its own registered depth. The guide stays open across both attempts. These are simulated poses. The replay does not establish that someone can safely move between them.

In the report, `guidedDone` and `sideInspection` still describe the first attempt. A null `followUp` means the first return already confirmed the patch. Otherwise compare `followUp.done`, `followUp.pinned` and `followUp.inspection` against the first return. Each retry saves `opposite.png` (scanner HUD), `opposite.jpg` (render), `opposite.u16le` (camera-Z in millimetres) and `opposite.json` (pose, lens and image hash).

All four opposite returns stayed pending on December 21. In Game Room and L-shape Room the foreground still obscured all 25 pixels. High-ceiling Room and Trapezoidal Room had 25 pixels within the scoring window, but they failed the stricter plane test. The simulated surface in High-ceiling Room was 7–8 cm closer than predicted. Trapezoidal Room had residuals as large as 3.5 cm. Neither counts as new confirmation.

After two failed views from separate angles the HUD now offers “Try another angle or skip.” It keeps the marker on the original inset. Game Room, High-ceiling Room and L-shape Room showed “View blocked twice” and set `repeatedBlock`. In High-ceiling Room all 25 rays returned a surface closer than the plane by more than the larger of 5 cm and 2% of depth. Trapezoidal Room showed “Depth unclear” and left that flag unset. Read the retry title, detail and flag in `followUp`. A valid later depth acknowledgement can still confirm the spot.

## Recovery after two blocked returns

Run the [recovery replay](../../tests/support/guided-confirmation.mjs) with the same saved inputs, using a fresh destination. The loopback Vite URL must point to the candidate checkout.

~~~sh
node tests/support/replay-guided-walk.mjs "$ROOMS" "$WORK/walks" "$WORK/recovered" --recover "$NEW_LOCAL_VITE"
node --test tests/unit/node/rescan_patches.test.ts
~~~

The first and opposite returns use the original poses. The guide then receives the tracked door and window polygons, including any that arrived after the pin. The operator can retry a previously photographed position if clear, or pan both ways and press Skip. The [guide tests](../../tests/unit/node/rescan_patches.test.ts) keep the original pin pending until that choice. A new spot on a wall requires a fresh registered photo and all 25 focused depth samples. A grid used for planning cannot confirm that spot. A separately selected point never upgrades the skipped one.

On December 21 the nine rooms retained the five original confirmations with no advances from the nine wrong turns. The recovery pass made these changes.

| Room | Original pin | After the additional action |
|---|---|---|
| Trapezoidal | Depth unclear | A new photo taken from the first position confirmed the original pin. |
| High-ceiling | Inside the door frame | After Skip, a different spot on the same wall had depth support. |
| L-shape | Inside a window frame | After Skip, a spot on a different wall had depth support. |
| Game | Shelving in front of the wall | No clear alternative wall spot in the recent views. Check the room map. |

This yields six original confirmations, two distinct alternate spots and one room without a depth-confirmed wall spot. Inspect the new target key, original point, outcome and image in `recovery` and `recovery.png`. In the abstention case `offer.png` shows the map check. All photos, depth and acknowledgements in this exercise are simulated. A verified spot says nothing about the rest of the wall.

### A high corner after the map check

The [paired replay](../../tests/support/replay-guided-walk.mjs) can extend the same registered branch with one upward view. Run the candidate harness against both loopback builds. Use fresh output directories for the first two commands. The third reads the candidate's recorded frames and writes a sibling `after-conversation.json`.

~~~sh
node tests/support/replay-guided-walk.mjs "$ROOMS" "$WORK/walks" "$WORK/before" --recover-upper "$OLD_LOCAL_VITE"
node tests/support/replay-guided-walk.mjs "$ROOMS" "$WORK/walks" "$WORK/after" --recover-upper "$NEW_LOCAL_VITE"
node tests/support/replay-guided-walk.mjs "$ROOMS" "$WORK/walks" "$WORK/after" --conversation "$NEW_LOCAL_VITE"
node --test tests/unit/node/rescan_patches.test.ts tests/unit/node/rescan_conversation.test.ts
~~~

The [follow-up](../../tests/support/guided-confirmation.mjs) keeps `recovery` unchanged. Only a pending map check with no marker gets `upperRecovery`. Keep the last pan's camera position and heading, tilt to 30° above horizontal, and record one image. This planning image must leave the request pending. After Skip, a newly suggested strip needs its own photo with all 25 registered depth samples agreeing with the plane. Compare `upper.png`, `upper-offer.png` and, when present, `upper-recovery.png`. The [patch tests](../../tests/unit/node/rescan_patches.test.ts) reject a broken strip, a stale photo, another pin's depth and a single invalid focused ray.

In the December 28 development replay against `a9fd7763`, both builds retained six original confirmations and two alternate spots on the original camera sequence. Only Game Room received the extra tilt. The earlier build left the request unresolved. The candidate guided a fresh photo (78) of a different wall and all 25 samples agreed. Shelving still blocked the original spot. Neither build advanced on any of the nine wrong turns. Game Room informed development of this retry. This exercise uses synthetic images and depth and does not measure performance in unseen rooms.

The optional conversation check uses local text commands on the mounted camera guide. It points at the centre of the first registered return before saving it, asks for a rescan, checks progress before and after looking away, checks the returning photo, and stops guidance. In nine rooms it retained the pin through all nine wrong turns. Five first returns had depth support and four stayed pending, matching the first-return step of the paired replay. This check covers neither speech recognition nor a physical device.
