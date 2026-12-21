# Rehearse the web scanner

Use three independent checks. Repeat the same user action first with controlled evidence, then with the real browser engine, then with a vendor recording or virtual runtime. Save the query, input type, available sensors, tracking state, action and saved artifact with each result. A screenshot alone cannot confirm a saved position.

From the repo root use the Node version in [package.json](../package.json), run `npm ci`, then `npx playwright install chromium webkit`. Run these commands separately. Each uses a temporary API and a fresh browser context.

| Command | What it checks | What to inspect |
| --- | --- | --- |
| `npm run test:companion:sim` | [Chromium and WebKit stories](testing/ASK_SIMULATION.md), camera UI, offline commands, evidence and editor actions | Open `test-results/companion-sim/review.html`. Verify a follow-up refers to the same subject and a removed object cannot be highlighted. |
| `npm run test:webxr:sim` | [Immersive controls](../tests/mock-webxr-ask.spec.ts), [room sweep](../tests/mock-webxr-room-sweep.spec.ts), [unsupported XR](../tests/mock-webxr-session-failure.spec.ts), [headset editor](../tests/mock-xr-world.spec.ts) | Inspect `test-results/webxr-sim`. Test a pinch and a controller, then switch views. Only the visible panel should respond. |
| `npm run test:xr8:sim` | [Bundled XR8 plus a virtual video camera](../tests/support/rehearse-xr8.mjs). The test blocks external origins, including the Desktop bridge. | Inspect `test-results/xr8-sim`. Desktop viewer mode should offer imports. The phone profile must receive video and open and dismiss Ask through Guide. |

## WebXR

For an interactive check, enable [Meta’s Immersive Web Emulator](https://chromewebstore.google.com/detail/immersive-web-emulator/cgffilbpcibhmcfbgggfhfolhkfbhmik?hl=en) on the local test origin and reload `/?ar=webxr&xrscene=on&onboarding=0`. Use an isolated browser with fake media. Select an AR-capable profile and a scene. Leave the extension off for automated testing. The [injected runtime](../src/test/webxr-emulation.ts) uses IWER and a Quest 3 input model for repeatability. Running two XR providers in one tab makes the result ambiguous.

With the extension off, use `/?ar=webxr&mock=webxr&mockscene=room&xrscene=on&onboarding=0` on a disposable development origin to repeat the synthetic room. Remove `mockscene=room` to test missing geometry. Compare three cases from the [Android XR checks](../tests/mock-android-xr-ask.spec.ts) with missing camera APIs, absent cameras and simulated video. Confirm plane geometry survives export without implying that camera images were saved. Preserve permission errors and distinguish them from missing hardware.

### Check camera access and Ask

Try **Ask → Check before saving → Send** during a walk. The reply comes from the current Finish assessment and leaves the camera running. Check the photo count, tracking changes and any sightings without depth. No question goes to the Hub. **Guide rescan** opens the guide. A change of tracking frame within this walk cancels pending answers and keeps the question for review. A different walk clears the draft. [Browser checks](../tests/mock-rescan-guide.spec.ts) cover both changes.

Use the [Quest timeout check](../tests/mock-webxr-camera-timeout.spec.ts) to simulate a stalled browser permission prompt with previous consent to send photos. The headset camera has ten seconds to acquire the stream and start playback. Finish remains available. A late grant must release its stream. Saving preserves earlier work. A path with no other evidence gets **Save preview**. When the browser supplies surfaces or tags, it can still save room data. Test [camera recovery](../tests/unit/node/wp-car-webxr-session.test.ts) separately from a permanently missing camera.

### Disposable PICO guest

On macOS with PICO Emulator 6.3, `pico-cli`, `adb` and `jq`, use a dedicated AVD. Configure `hw.camera.back=virtualscene`, `hw.camera.front=emulated` and `hw.audioInput=no`. Close other PICO emulator sessions. Choose a new output folder.

```sh
mkdir -p test-results
bash scripts/pico-guest-ask.sh "$DISPOSABLE_AVD" "test-results/pico-$(date +%s)"
```

The [runner](../scripts/pico-guest-ask.sh) starts a read-only guest and checks its process, serial and AVD against the private ADB listener. It grants the browser camera and hand tracking inside that guest. It verifies that microphone and eye tracking stay off. The [rehearsal](../tests/support/rehearse-pico-guest.mjs) handles site prompts separately, tries Ask and all three practice steps, and stops at Finish. Check `before.txt`, `after.txt` and `result.json`. Camera permission alone cannot supply WebXR images. When the guest delivers stereo poses without color, surfaces or mesh, report the path preview separately from camera capture.

## 8th Wall Desktop

1. Install [Desktop](https://8thwall.org/downloads). Start it with Node 26.13 or newer on the path. If Desktop cannot find it, launch Desktop with `SCAN_PREVIEW_NODE` set to the absolute path of that Node executable. On macOS, for example, run `SCAN_PREVIEW_NODE="$(command -v node)" "/Applications/8th Wall.app/Contents/MacOS/8th Wall"` from the configured shell.
2. Open [scripts/8thwall](../scripts/8thwall) as a [non-Studio project](https://8thwall.org/docs/getting-started/non-studio-projects#ar-simulator--device-connect). The dependency-free launcher avoids installing the repository under Desktop’s bundled Node. It starts the actual Scan client from the checkout. To diagnose start-up manually use `npm run serve -- --port 8888` or `PORT=8888 npm run serve` at the repo root.
3. Pick **World Tracking → Lounge**. Use recorded playback and leave Live View and Connect Device off. Start with photos, let tracking settle, then try **Ask → Check my tags → Send**. Choose a name, check Find, and try Guide rescan. Use Finish, enter a name and save. Compare the Things list to the live review before closing Desktop.
4. Replay in a different order. Change the recording to **City Park** and repeat. Record whether the tracker gained or lost position. A stationary camera or repeated loop can leave coverage unchanged. Check that an unavailable room plane stays unavailable.

The [preview server](../scripts/serve-8thwall.mjs) binds to localhost and installs the pinned development bridge only on the scanner entry page. It starts a [temporary API with simulated inference](../tests/unit/server/server_core_harness.ts). Its labels are test data. The API deletes its temporary data when it stops. Use a fresh profile to avoid local browser data from an earlier run. The non-Studio simulator supplies recorded motion and video. It does not require a [Studio world scene](https://8thwall.org/docs/studio/guides/xr/world).

### Replay a panorama crop

With an approved 4:3 test image and FFmpeg, make a four-second virtual camera clip. A moving crop tests image acquisition and tracking transitions. It contains no translational parallax and cannot validate metric reconstruction.

```sh
ffmpeg -loop 1 -i "$PHOTO" -vf "scale=960:720,crop=640:480:158+100*sin(t*1.5):118+40*sin(t*2),fps=24,format=yuv420p" -t 4 -f yuv4mpegpipe walk.y4m
npm run test:xr8:sim -- --video "$PWD/walk.y4m"
```

This path uses Chromium’s virtual camera. The test removes only the rear-facing constraint on the virtual stream. With a supplied clip it also requires normal tracking and a captured JPEG. Check `phone.json` for tracking resets during replay. A looping crop can trigger many resets even when the tracker briefly reports normal. The count varies with frame delivery. Camera-free shell tests use the separate scripted provider in [start-scan.ts](../tests/support/start-scan.ts).

After a tracking reset, tapping **Guide rescan** should check the current view and clear the previous highlight. Switching walks must block the old tap. The [reset regression](../tests/mock-rescan-guide.spec.ts) drives both transitions before the panel can refresh, so it also exercises this path when the video happens to stay stable.

The steady run without `--video` checks local readiness and Guide. Each run creates a directory under `test-results/xr8-sim`. An explicit `--out` must name a new directory so a failed run cannot inherit an earlier export. The desktop control has previous consent and no live camera. The mobile profile has synthetic video and no consent. Neither should start a 3D photo session. The moving clip saves a scan through a separate request to the temporary API. Check `replay.glb`, `saved.png` and `phone.json`. The runner checks the listed file, packed positions and the number of **Place it** rows for tags without depth. A mesh can be a marker or a helper plane. Read point and path counts separately.

### Check translation with a replayed simulator room

For a positive parallax control, point `REPLAY` at the output of [Meta scene replay](../scripts/meta-scene-replay.mjs). The room directory needs the calibrated keyframes, hashes in `expected.json` and mesh in `room.json`. The [renderer](../tests/support/xr8-parallax.mjs) checks source images and reports minimum image coverage on stderr. Choose a view with good coverage. Missing pixels in the virtual video can look like edges to the tracker.

```sh
set -o pipefail
node tests/support/xr8-parallax.mjs "$REPLAY/GameRoom" 14 |   ffmpeg -v error -f rawvideo -pix_fmt rgb24 -s 640x480 -r 24 -i pipe:0     -pix_fmt yuv420p -f yuv4mpegpipe lateral.y4m
npm run test:xr8:sim -- --upright --lateral --video "$PWD/lateral.y4m"
```

The camera travels 56 cm from side to side at constant height over a six-second loop. Only the video reaches the camera stream. `--upright` adds a fixed device orientation and gravity at 8° below horizontal. It omits translational acceleration. The tracker receives no simulator poses, depths or points. Use this flag only with matching video.

`--lateral` checks the saved GLB for a nonempty point cloud, one tracking segment, at least three path vertices and nonzero lateral span. In `phone.json`, `saved.crossAxisRmsOverSpan` measures the RMS distance from the expected horizontal line through the mean Y and Z, divided by the observed X span. Zero is ideal. Compare repeated runs with the same input. This diagnostic depends on frame timing and cannot establish metric scale or surface accuracy. A plausible path alone cannot prove depth from a moving crop.

The [scanner](../tests/unit/node/engine_config.test.ts) requests [XR8 world points](https://8thwall.org/docs/api/engine/xrcontroller/configure) and rejects empty slots. [Guidance](../tests/unit/node/rescan_guide.test.ts) should ask for another angle if the current segment has no map. Verify [client actions](../tests/unit/node/scene_client.test.ts) still allow skipping that step. Record photo-only labels separately from mapped points. Inference remains simulated throughout this test.

### Check a loss and recovery

Test the same translation with 54 black frames inserted after four seconds, simulating a 2.25-second obstruction. Keep the two checks separate. An uninterrupted pass still requires `--lateral` on the original video.

```sh
set -o pipefail
node tests/support/xr8-parallax.mjs "$REPLAY/GameRoom" 14 --blackout | \
  ffmpeg -v error -f rawvideo -pix_fmt rgb24 -s 640x480 -r 24 -i pipe:0 \
    -pix_fmt yuv420p -f yuv4mpegpipe recovery.y4m
npm run test:xr8:sim -- --upright --recovery --video "$PWD/recovery.y4m"
```

The [recovery check](../tests/support/rehearse-xr8.mjs) requires a path before the loss and new points and horizontal movement in a recovered tracking epoch. Inspect `segments.json` for each line's sample count, epoch and lateral error. Missing single-pose epochs have no drawable line. A reset on a strict lateral run leaves `segmented.glb` for investigation and fails the continuity check. A recovery pass says nothing about whether the two origins align.

The [GLB tests](../tests/unit/node/glb_provenance.test.ts) verify separate camera lines with `extras.frameEpoch` and the unnormalized `_FRAME_EPOCH` vertex attribute on mixed clouds. One-epoch clouds carry the epoch on the node. A viewer ignoring the attribute may overlay unaligned points. [Distance checks](../tests/unit/node/wp-09b-closure.test.ts) exclude the jump between origins.

### Check calibrated WebXR depth separately

The [offline estimator](../scripts/webxr_stereo.py) reads a saved WebXR session and writes a separate coloured GLB point cloud for inspection. Give it three ordered keyframe indices from a short sideways sweep in a static scene. Choose a centre view and another view about 14 cm either side. The [stereo tests](../tests/unit/python/test_webxr_stereo.py) cover two known depths and a rotated camera, image swaps, a flat crop, missing calibration and tracking changes. They run with the [CPU solver dependencies](../scripts/requirements-vps-cpu.txt).

```sh
python3 -I -B -m unittest discover -s tests/unit/python -p test_webxr_stereo.py
python3 -I -B scripts/webxr_stereo.py "$SESSION" estimate.glb 60 72 84
```

Use only keyframes with an explicit `webxr-metric` scale, per-image lens, run ID and tracking epoch. The [capture code](../src/capture/keyframes.ts) records those fields when available. A panorama, companion video stream or XR8 session cannot establish that calibration. The [scale regression](../tests/unit/python/test_webxr_stereo.py) deliberately enlarges both baselines by 5% and checks that the estimated depths also increase by 5%. Independent measurements are still needed to verify scale.

The [local consensus tests](../tests/unit/python/test_webxr_stereo.py) cover low contrast, blank strips, tilted planes, collinear features and occlusions. Each accepted pixel has reciprocal matches in both other views. The estimator fits a small plane to nearby high-contrast matches in inverse depth and checks agreement with the pixel's own stereo estimate. Blank patches and depth boundaries can still have gaps. Keep these estimates separate from sensor depth.

To compare a single stereo pair with three-view agreement, render a separate triplet and a scoring reference for each simulator room. Use a fresh output directory and the same replay data as above.

```sh
set -eu
mkdir "$OUT"
for room in Bedroom Corridor Furniture-filledRoom GameRoom High-ceilingRoom L-shapeRoom LivingRoom Office TrapezoidalRoom
do
  view=0
  case "$room" in Furniture-filledRoom|L-shapeRoom) view=3 ;; esac
  node tests/support/webxr-stereo-fixture.mjs "$REPLAY/$room" "$view" "$OUT/$room"
  python3 -I -B tests/support/score-webxr-stereo.py "$OUT/$room" "$OUT/$room/score"
done
```

For flat controls, try view 0 in Furniture-filled Room and L-shape Room or view 14 in Game Room. A single plane cannot establish room depth. Reframe before retrying.

The [fixture](../tests/support/webxr-stereo-fixture.mjs) uses frames 60, 72 and 84 on the same virtual trajectory. Only its JPEGs and simulated WebXR metadata enter the solve. The [scorer](../tests/support/score-webxr-stereo.py) reads the renderer's mesh depth **after** reconstruction. Compare the fraction of reference pixels covered, median and 90th-percentile optical-axis errors, and the count over 10 cm. In the depth PNGs black means missing. Each cloud covers just the supported part of one view. This measures consistency with the rendering mesh. A glass wall in that mesh can obscure real furniture. Browser pose drift, live camera accuracy, physical dimensions and full-room coverage need separate checks.

Repeat the [same benchmark](../tests/support/score-webxr-stereo.py) on the return visit with view 0 in every room. Keep any rejected triplets in the report with the rejection reason. Include them as zero coverage and leave their depth errors undefined.

### Combine sweeps within one WebXR scan

For a static room, repeat a short sideways sweep at two to four locations without restarting tracking. Pass the frame indices of each sweep in order. The [sweep tests](../tests/unit/python/test_webxr_stereo.py) require disjoint triplets in a single session, run and epoch. They check that identical views add no duplicate points and that occluded samples can survive a change of viewpoint.

```sh
python3 -I -B scripts/webxr_stereo.py "$SESSION" room.glb 60 72 84 \
  --add 204 216 228 --add 348 360 372 --add 492 504 516
```

The [estimator](../scripts/webxr_stereo.py) rejects a change of tracking frame or invalid calibration. It reports any sweeps dropped for insufficient depth support and requires at least two accepted sweeps. Faint detail at distance and points in front of another camera's clear surface are filtered. Each occupied 1 cm voxel keeps an original point and colour. The GLB node's `extras` identify the run, epoch, source triplets, point offsets and counts, and rejected sweeps. These are estimates. Recorded poses can still drift within an epoch.

The [sparse-patch tests](../tests/unit/python/test_webxr_stereo.py) cover isolated peaks, image borders, narrow streaks, holes, slopes and depth steps. Before combining views, a sample needs depth on at least 41 of its 9 × 9 neighbouring rays, including itself. Their root mean square depth difference from the sample must be at most 5 cm. The GLB records these exclusions as `unsupportedPatch` for each accepted sweep. Thin objects or steep edges can lose coverage. Inspect the original photos for missing detail.

The [reprojection tests](../tests/unit/python/test_webxr_stereo.py) compare the two side photos at the estimated position and at alternatives 10 cm nearer and farther along each centre ray. At least 25 pixels in a 7 × 7 patch must project into both photos for all three comparisons. The side views must agree more closely at the estimated depth and remain consistent with the centre photo. The estimator drops ambiguous samples and records their count as `ambiguousDepth` per accepted sweep. It never substitutes one of the alternatives. Exposure changes and repeating textures can still hide real surfaces or produce false matches.

Near a silhouette, matches on the foreground can pull nearby background points forward. Add `--precision` to a multi-sweep command or the sweep scorer below to check those edges. The [precision tests](../tests/unit/python/test_webxr_stereo.py) cover a local fallback for a failed 25 × 25 plane fit. A 13 × 13 patch may use faint texture if both reciprocal stereo estimates agree to within 1% at its seed rays. The centre still needs a match on both baselines. A 10 cm change in the new depth estimate must move the predicted correspondence by at least 0.75 pixels on the shorter baseline. A successful wide estimate takes precedence. All points still pass the signal, patch and reprojection checks. The extra points can recover detail at the cost of higher typical error.

The [silhouette tests](../tests/unit/python/test_webxr_stereo.py) require five verified neighbours in each 3 × 7 strip immediately left and right of a sample. Strips centred four pixels away check both sides on each axis, including above and below horizontal edges. If every ray in the 7 × 7 reprojection patch has geometric support, the same check can use strips two pixels away on both axes. A gap in texture can then leave a valid centre sample intact. The GLB records `precision: true` and counts dropped samples as `oneSided`. This can remove valid points on thin objects. Compare coverage and error on the same views before choosing a mode.

The [edge regression tests](../tests/unit/python/test_webxr_stereo.py) also compare the two depth estimates as pixel disparities on the shorter baseline. At an incomplete surface with missing support six pixels away, the solver drops a match only when the two estimates differ by at least half a pixel at the centre and the surrounding 7 × 7 patch has at least that much root mean square disagreement. The same rule covers isolated groups with fewer than five surviving samples that needed the shorter strip check. Removed samples count toward `oneSided`. These checks apply only to `--precision`.

The [precision regression tests](../tests/unit/python/test_webxr_stereo.py) also cover faint texture and voxel selection. With `--precision`, a fully supported 7 × 7 patch can use the horizontal contrast in its 15 × 15 footprint. Only gradients with supported samples on both sides contribute to this wider check. The centre still needs its own stereo matches and reprojection evidence. If several accepted points land in one 1 cm voxel, the solver prefers a fully supported patch with the smallest mean squared depth difference from its 7 × 7 neighbourhood. Ties and groups with no complete patch preserve capture order. The solver keeps the original colour and position. This can favour flatter surfaces, so check steep faces and fine details as well as the total cell count.

For a simulator comparison, create one new synthetic run with four camera positions in the same replay frame. Use `3,4,5,6` in Furniture-filled Room and L-shape Room and `0,1,2,3` elsewhere. Keep separate visits and rooms in separate runs.

```sh
node tests/support/webxr-stereo-fixture.mjs "$REPLAY/GameRoom" 0,1,2,3 "$OUT/game"
python3 -I -B tests/support/score-webxr-sweeps.py "$OUT/game" "$OUT/game/comparison"
```

The [sweep scorer](../tests/support/score-webxr-sweeps.py) compares the first accepted triplet with all accepted triplets under the same sampling and signal rules. It freezes both estimates before reading reference depth. A 2 cm cell on the reference surface counts as reached when an exported point lands within 2.5 cm of the reference on its original camera ray. Coverage uses the union of reference cells visible in the four centre images, including rejected views. This differs from per-image pixel coverage. Error is the full 3D distance on that ray. Check the error distribution alongside gains in coverage.

## What counts as parity

| Task | Repeatable check | Remaining validation |
| --- | --- | --- |
| Review, Find and Guide | [Force a confident label with unknown position](../tests/mock-rescan-guide.spec.ts). Review must flag it, Find must say depth is unknown, and List must show the matching tag. [Unit coverage](../tests/unit/node/rescan_guide.test.ts) also checks fresh sightings. | Camera projection and marker alignment in a moving room. |
| Quest and PICO | Compare [Quest host renders](../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt), the [PICO browser handoff](../tests/mock-pico-webxr.spec.ts) and IWER. Keep native runtime pose and scene queries as separate checks. | Finger contact, controller latency, passthrough, sleep and resume. |
| Android XR and Aura | Use a [virtual XR headset or glasses](https://developer.android.com/develop/xr/jetpack-xr-sdk/run/create-avds/xr-headsets-glasses) with cameras off. Pair pose results with the [browser capability matrix](targets/xreal-aura.md#repeatable-ask-checks-without-glasses). | Actual glasses versus puck camera, calibration and runtime permissions. |
| Apple mobile, tablet and spatial browser | Run WebKit scenarios and [iPhone Simulator editor smoke](../scripts/ios-sim-smoke.mjs) on macOS. Inspect media layout, VoiceOver labels and dialog reach in the [visionOS simulator](https://developer.apple.com/documentation/safari-developer-tools/inspecting-visionos) when available. | Use [ARKit recordings](https://developer.apple.com/documentation/arkit/recording-and-replaying-ar-session-data) for captured motion and depth where supported. Validate LiDAR and real permissions separately. |
| Save, edit and undo | Inspect [preview Finish](../tests/mock-webxr-ask.spec.ts), [saved room](../tests/mock-android-xr-ask.spec.ts) and [editor patches](../tests/mock-xr-world.spec.ts). Check tag counts, exported meshes and rollback after a refused patch. | A mock API cannot establish production Hub answers, reconstruction throughput or cross-device registration. |

For model quality use the [paired HDRI benchmarks](testing/ASK_SIMULATION.md) separately. Compare the same images and prompts in both execution orders, score markers inside masks and report misses, false positives and latency separately. A hit on a marked point does not establish mask precision.
