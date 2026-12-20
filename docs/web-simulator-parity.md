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
npm run test:xr8:sim -- --video "$PWD/walk.y4m" --out test-results/xr8-workshop
```

This path uses Chromium’s virtual camera. The test removes only the rear-facing constraint on the virtual stream. With a supplied clip it also requires normal tracking and a captured JPEG. Check `phone.json` for tracking resets during replay. A looping crop can trigger many resets even when the tracker briefly reports normal. The count varies with frame delivery. Camera-free shell tests use the separate scripted provider in [start-scan.ts](../tests/support/start-scan.ts).

After a tracking reset, tapping **Guide rescan** should check the current view and clear the previous highlight. Switching walks must block the old tap. The [reset regression](../tests/mock-rescan-guide.spec.ts) drives both transitions before the panel can refresh, so it also exercises this path when the video happens to stay stable.

## What counts as parity

| Task | Repeatable check | Remaining validation |
| --- | --- | --- |
| Review, Find and Guide | [Force a confident label with unknown position](../tests/mock-rescan-guide.spec.ts). Review must flag it, Find must say depth is unknown, and List must show the matching tag. [Unit coverage](../tests/unit/node/rescan_guide.test.ts) also checks fresh sightings. | Camera projection and marker alignment in a moving room. |
| Quest and PICO | Compare [Quest host renders](../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt), the [PICO browser handoff](../tests/mock-pico-webxr.spec.ts) and IWER. Keep native runtime pose and scene queries as separate checks. | Finger contact, controller latency, passthrough, sleep and resume. |
| Android XR and Aura | Use a [virtual XR headset or glasses](https://developer.android.com/develop/xr/jetpack-xr-sdk/run/create-avds/xr-headsets-glasses) with cameras off. Pair pose results with the [browser capability matrix](targets/xreal-aura.md#repeatable-ask-checks-without-glasses). | Actual glasses versus puck camera, calibration and runtime permissions. |
| Apple mobile, tablet and spatial browser | Run WebKit scenarios and [iPhone Simulator editor smoke](../scripts/ios-sim-smoke.mjs) on macOS. Inspect media layout, VoiceOver labels and dialog reach in the [visionOS simulator](https://developer.apple.com/documentation/safari-developer-tools/inspecting-visionos) when available. | Use [ARKit recordings](https://developer.apple.com/documentation/arkit/recording-and-replaying-ar-session-data) for captured motion and depth where supported. Validate LiDAR and real permissions separately. |
| Save, edit and undo | Inspect [preview Finish](../tests/mock-webxr-ask.spec.ts), [saved room](../tests/mock-android-xr-ask.spec.ts) and [editor patches](../tests/mock-xr-world.spec.ts). Check tag counts, exported meshes and rollback after a refused patch. | A mock API cannot establish production Hub answers, reconstruction throughput or cross-device registration. |

For model quality use the [paired HDRI benchmarks](testing/ASK_SIMULATION.md) separately. Compare the same images and prompts in both execution orders, score markers inside masks and report misses, false positives and latency separately. A hit on a marked point does not establish mask precision.
