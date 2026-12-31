# Walk modes on Android and Quest 3 / 3S

Choose **Settings → Scan mode** on Android before starting a walk. The app reopens to isolate the next walk. An unpaired Android app defaults to Local. A paired app defaults to Server unless a mode has been saved. On the native Quest wrist panel, choose **Settings → Scan mode → Change** before starting. Quest retains its Server default. Settings are per installation.

| Mode | Object identification | What Stop saves |
| --- | --- | --- |
| Local | Bundled NanoDet plus optional Gemma suggestions | On-device GLB. A saved server address does not enable walk uploads. |
| Hybrid | On-device identification, with a paired server for processing | A local map plus the normal server workflow. Android sends the scan and consented keyframes. Quest sends approved keyframes and any approved room geometry. |
| Server | Existing server workflow. Quest keeps its live detection overlay. | The paired server receives the scan under the existing account and consent rules. |

Use Server for Quest guest scans. A shared room needs a server. The separate Quest raw YUV recorder remains opt-in. Local applies to the walk, not to unrelated account operations, manual file sharing, or a requested model download. Selecting Hybrid or Server does not publish old local maps.

See the [Android routing tests](../../tests/unit/node/android_modes.test.ts), [wrist panel tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/PanelStatusTest.kt) and [pinch privacy checks](../../meta/app/src/test/java/com/companionintelligence/scan/quest/identify/IdentifyFlowTest.kt).

## What a tag means

- The Android bridge analyzes a camera image in memory and passes normalized boxes to Scan's existing resolver. A missing AR hit or a fixed-distance fallback does not become a local 3D tag. The native phone's GLB is available under saved models.
- On Quest move sideways to get a second view, or use available measured geometry. Stop writes a wireframe GLB to the app's external files directory under `local-maps/`, and so does a pause, when the headset comes off or you leave the app. The GLB contains right-handed, Y-up coordinates in metres, the stable estimated boxes of the whole walk and the last room outline read, when there is one. The live view shows the last 12 boxes seen. The live confidence gate is 0.65. With neither geometry nor resolved tags, the panel says why it saved no map. Raw images are not embedded. A tracking reset starts a new file, because positions before and after it cannot be compared. Withdraw and an account change save nothing more of the walk they end. A file that a reset wrote before stays. **Settings → Local maps → Delete maps** deletes the files. See the [walk map tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/WalkMapTest.kt).
- A local stage is relative to the walk. To compare objects globally, the published Place needs a reviewed world alignment. The integration test uses synthetic origins. The test does not measure GPS accuracy, headset drift, or cross-visit relocalization.
- The optional **Gemma 4** download is about 2.48 GB. Allow 4 GB of free space. It is stored outside backups after the pinned size and SHA-256 match. It comes from Hugging Face. Download it on Wi-Fi before going offline. The phone asks first on a connection that may cost money. The headset cannot tell. An interrupted download is cleared at the next start ([tests](../../meta/app/src/test/java/com/companionintelligence/local/LocalNamesTest.kt)). Remove it in the same settings. On Quest pinch an object with identification enabled. On Android take a manual photo for a suggestion on its highest scoring eligible crop. Person checks can miss people. Suggestions are unreviewed and do not replace the detector label. If the runtime or GPU is unavailable, keep scanning with NanoDet.

The [native GLB tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/LocalMapTest.kt) and [Android replay](../../scripts/native/test-android-modes.mjs) cover serialization and the packaged detector. The device checks below cover the optional GPU model and physical tracking.

## Reproduce the checks

Use the repository's normal Node, Python, JDK 21 and Android SDK setup. Install root and mobile dependencies. These debug commands add the `.modestest` suffix and keep the regular installations separate.

```sh
(cd meta && ./gradlew -PscanModesTest :app:testDebugUnitTest :app:assembleDebug)
(cd mobile && npm run build:web && npx cap sync android &&
  cd android && ./gradlew -PscanModesTest :app:testDebugUnitTest :app:assembleDebug)
node --test tests/unit/node/android_modes.test.ts
```

Run the Android app in an isolated QA emulator. Set `ANDROID_SERIAL` to its ADB serial. Choose Local and wait for Home. The first test uses actual on-device inference on one rectilinear image per panorama. It reports candidates, including empty views. The second uses the simulator's reviewed observations to test positioning and saving independently. Open **Try a simulated room** and wait for the object list before starting the second test. Only the final share chooser is replaced. The real cache files come back through the debug package.

```sh
npm run test:android:modes
work=$(mktemp -d)
SCAN_ANDROID_EXPORTS="$work/exports" npm run test:android:modes
```

For the browser-only equivalent, run `npm run test:simulation -- --out "$work/exports"` in a fresh scratch directory. Both paths supply the next check with a GLB and sidecar per environment.

With the Scanned Places versions of Memory and Compass checked out, set `MEMORY` and `COMPASS` to their absolute paths. Start in the Scan repository. Use a fresh feed directory for each run. Only simulated grants are accepted and neither grant tokens nor focus references are written. These checks use a disposable database and a loopback Scan server.

```sh
mkdir "$work/feeds"
export SCAN_COMPASS_FEEDS="$work/feeds"
SCAN_SOURCE="$PWD" SCAN_FIXTURES="$work/exports" bash "$MEMORY/scripts/scanned-places/check.sh"
(cd "$COMPASS" && npm run test:simulation)
```

The chain checks original observation IDs, published Thing IDs, labels, location, grants and revocation. A Thing ID comes from the exported Place, so the Compass replay joins by observation ID and checks marker positions against independent reference coordinates.

## Physical sign-off

Use the [Quest field checklist](FIRST_RUN_QUEST_3.md) on each device. Keep the regular app installed. Verify a saved account cannot receive Local walk data during capture, after Stop or after relaunch and reconnect. Reopen the private GLB and check the room outline, manual corrections and at least one object from two viewpoints. Take the headset off during another Local walk, put it back on, and check that the panel names the map it saved. Repeat Hybrid with and without room permission and verify both the local file and server receipt. In Server verify consent, interrupted upload recovery, and publication to Memory before comparing Compass markers. Exercise camera denial, tracking loss, an interrupted model download, thermal limits and running without Gemma. A simulated camera or wrist panel cannot sign off these checks.
