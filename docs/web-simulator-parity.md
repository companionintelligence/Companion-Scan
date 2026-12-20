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

## What counts as parity

| Task | Repeatable check | Remaining validation |
| --- | --- | --- |
| Review, Find and Guide | [Force a confident label with unknown position](../tests/mock-rescan-guide.spec.ts). Review must flag it, Find must say depth is unknown, and List must show the matching tag. [Unit coverage](../tests/unit/node/rescan_guide.test.ts) also checks fresh sightings. | Camera projection and marker alignment in a moving room. |
| Quest and PICO | Compare [Quest host renders](../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt), the [PICO browser handoff](../tests/mock-pico-webxr.spec.ts) and IWER. Keep native runtime pose and scene queries as separate checks. | Finger contact, controller latency, passthrough, sleep and resume. |
| Android XR and Aura | Use a [virtual XR headset or glasses](https://developer.android.com/develop/xr/jetpack-xr-sdk/run/create-avds/xr-headsets-glasses) with cameras off. Pair pose results with the [browser capability matrix](targets/xreal-aura.md#repeatable-ask-checks-without-glasses). | Actual glasses versus puck camera, calibration and runtime permissions. |
| Apple mobile, tablet and spatial browser | Run WebKit scenarios and [iPhone Simulator editor smoke](../scripts/ios-sim-smoke.mjs) on macOS. Inspect media layout, VoiceOver labels and dialog reach in the [visionOS simulator](https://developer.apple.com/documentation/safari-developer-tools/inspecting-visionos) when available. | Use [ARKit recordings](https://developer.apple.com/documentation/arkit/recording-and-replaying-ar-session-data) for captured motion and depth where supported. Validate LiDAR and real permissions separately. |
| Save, edit and undo | Inspect [preview Finish](../tests/mock-webxr-ask.spec.ts), [saved room](../tests/mock-android-xr-ask.spec.ts) and [editor patches](../tests/mock-xr-world.spec.ts). Check tag counts, exported meshes and rollback after a refused patch. | A mock API cannot establish production Hub answers, reconstruction throughput or cross-device registration. |

For model quality use the [paired HDRI benchmarks](testing/ASK_SIMULATION.md) separately. Compare the same images and prompts in both execution orders, score markers inside masks and report misses, false positives and latency separately. A hit on a marked point does not establish mask precision.
