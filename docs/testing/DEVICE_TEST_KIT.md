# Device test kit

Use [Check the scanner controls](SCAN_CONTROLS.md) for a short pass after preflight, including the phone map, keyboard focus, wrist controls and saved-room comparison.

Start here before any phone, tablet, headset or Mac test. Run the preflight first, on the box that serves the app or from a dev machine.

```bash
npm run device:preflight                                     # on the box
TAILSCALE_HOSTNAME=<box>.<tailnet>.ts.net API_URL=http://<box>.<tailnet>.ts.net:8000 npm run device:preflight   # from another machine
```

From another machine, `API_URL` sends the direct API check to the box. The box's port 8000 answers another machine only when the box sets `LISTEN_HOST` (for example `0.0.0.0`; see `.env.example`), since the API listens on `127.0.0.1` by default (`tests/unit/server/listen_host_server.test.ts`); otherwise run the preflight on the box. Without `API_URL`, the check asks this machine's own API, and when nothing answers there it warns instead of failing, as long as the check through the box's proxy passed.

It checks the Tailscale host, the HTTPS certificate Vite serves, the HTTPS origin, the Vite proxy into the API, the CORS answer the two phone shells' origins (`capacitor://localhost` and `https://localhost`) get through that proxy, the mobile shell bundle's host, the Android APK, the iOS manifest and permission keys, and the iOS Swift syntax. It exits non-zero on a real failure and prints the phone URLs. On the box the certificate row reads the files Vite reads. From another machine, when the Tailscale CLI there names a machine other than the host, it judges the certificate the box's Vite port hands out instead; without the CLI it reads the files where it runs. Either way a certificate that ends within 30 days is a warning, and an expired one is a failure that prints the `tailscale cert <host>` command to run on the box, from its repo root; a certificate that does not name the host, such as Vite's self-signed one, is a warning (`tests/unit/node/wp-tailscale-cert.test.ts`). It names the host from `TAILSCALE_HOSTNAME`, then `VITE_HOSTNAME`, then the Tailscale CLI, the way the server and `npm run qr` do.

Two things it does not check:

- The CORS lines cover the two phone shells' origins, and not the desktop app's three Tauri origins. Each is the API server's own answer, since Vite answers no CORS of its own (`tests/unit/node/wp-vite-cors.test.ts`).
- It opens no WebSocket, so a server that refuses the page's origin on `/events` or `/rtc-signal` (403) shows only on a device, as an editor or scanner with no live updates.

The server admits `https://<TAILSCALE_HOSTNAME>` on any port, `ALLOWED_ORIGIN_PREFIX`, `APP_BASE_URL` and the native apps' own origins. It admits localhost and LAN pages only when it runs with `ALLOW_DEV_ORIGINS=1` (`server/origin.ts`), which a phone test never needs: open the page on the tailnet host, and check that the `[server] Hostname:` line at server startup names that host.

Each feature is listed below with what was checked on the dev box and what only a device run can show.

## Surfaces

| Surface | Entry point | Checked on the dev box | You run on a device |
| --- | --- | --- | --- |
| iPhone Safari, web scanner | `scanner.html?world=default` | Page answers 200 over Tailscale HTTPS; API through the proxy; the server's CORS answer, through the proxy, for the two phone shells' origins. Pins now map through the camera canvas (unit-tested) | 8th Wall tracking, camera, motion permission, pin alignment at the top and bottom of the frame, capture, keyframe streaming |
| iOS Capacitor shell | `mobile/ios` | `cap sync ios` works (the `CapApp-SPM` manifest is tracked). Permission keys present. `ScanARPlugin.swift` is in the Xcode target and `ScanBridgeViewController` registers it. The Mobile Build workflow's iOS Simulator job compiled this tree (commit `81e437c`, the tree `main` merged as `e897380`, run 45260987425, 2026-11-23; [targets/README.md](../targets/README.md#builds-of-the-merged-tree)). On 2026-11-25 `9872ccb` was built on a Mac for the Simulator, where it started, and development-signed for a device ([targets/README.md](../targets/README.md#builds-of-9872ccb-2026-11-25)) | Build and run in Xcode on a Mac. In the Web Inspector read `Capacitor.Plugins.ScanAR.capabilities()`: `supported` should be true. The page then chooses the native runtime when it loads (its status line reads "ARKit ready" before AR starts, which says only that it was chosen). A native start shows `[native-ar] trackingStatus:` lines in the console and no `the native session did not start` warning; that warning means it fell back to the 8th Wall path. Neither has run on a phone (see "AR in the shells") |
| Android Chrome, WebXR | `webxr.html` | Page answers 200 | An ARCore-backed `immersive-ar` session, tracking and capture |
| Android Capacitor shell | `mobile/android` | `MainActivity` registers `ScanARPlugin`, and ARCore is declared once (`arcoreVersion` in `mobile/android/variables.gradle`). The debug APK built from this tree, locally and in the Mobile Build workflow (commit `81e437c`, run 45260987425, 2026-11-23). On 2026-11-25 the debug APKs of `9872ccb` installed and started on an Android 16 emulator, which has no ARCore and no camera pose | Install on an ARCore-capable phone with Google Play Services for AR installed. Read `Capacitor.Plugins.ScanAR.capabilities()` in the WebView console (Chrome's `chrome://inspect`, on the debug build): `supported` is true only when ARCore is installed, and `reason` says why not. The page then chooses the native runtime when it loads (its status line reads "ARCore ready" before AR starts, which says only that it was chosen), or the 8th Wall path when `supported` is false. A native start shows `[native-ar] trackingStatus:` lines in the console and no `the native session did not start` warning; that warning means it fell back to the 8th Wall path (see "AR in the shells") |
| Native Quest | [Scan for Quest](../../meta/README.md) | [Wrist UI fixtures](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) | Check the [passthrough camera, wrist input, speech and saved result](FIRST_RUN_QUEST_3.md). |
| Quest Browser, scan | `webxr.html` | Page answers 200 | An `immersive-ar` scan with keyframes |
| Quest headset, edit | `xr-world.html?world=<slug>` | Ten Playwright tests on the iwer Quest 3 emulator: enter VR, select, relabel, move, saved as patches; hands-only rename, drag, undo and Done from the card; the trigger on the card; a refused save reverts and says why in the headset; a bare link opens where the newest scan is; no immersive-vr says so; after two walks, markers and boxes show what a person set on either, and nothing they deleted | Enter VR on a real Quest. Select, move and relabel a Thing, with controllers and with hands. Reload the desktop catalogue and check the change |
| Desktop catalogue | `viewer.html` (Things tab) | One Playwright test on a mocked world: search, label and scan filters, relabel, clear | Your own multi-scan place: search, filter, relabel and clear across real rooms |
| Whole-Place glTF | queue an `export-world` job (the editor's Publish step, or Export world in the Advanced queue), then `GET /worlds/<slug>/export.glb` | 14 server unit tests. The Khronos glTF validator reports 0 issues on samples and on live exports | Open the file in a glTF viewer and check each scan lands where it was scanned |

The whole-Place file holds every scan's geometry, so `GET /worlds/<slug>/export.glb` follows the same viewer rule as `GET /worlds/<slug>/frames/<scanId>`. With strict world auth on (sign-in on, `WORLD_STRICT_AUTH=1` or `SCAN_REQUIRE_AUTH=1`) it needs a viewer's world token, sent as `?token=` or `Authorization: Bearer`. An install that is open by design serves it without one.

## AR in the shells

- Both shells register one AR plugin, `ScanAR` (`ScanARPlugin.swift` on iOS, `ScanARPlugin.java` and `ScanARRenderer.java` on Android; ADR 0009). The iOS app also registers `ScanKeychain` (`ScanKeychainPlugin.swift`), which keeps its sign-in and runs no AR, and the Android app `ScanKeystore` (`ScanKeystorePlugin.java`), which keeps its Companion Portal sign-in and runs no AR either. When the page loads the scanner asks it `ScanAR.capabilities()`, and when that reports `supported` the page chooses the native runtime, ARKit on iOS and ARCore on Android (`src/main.ts`, `src/ar/native.ts`), and writes "ARKit ready" or "ARCore ready" to the status line: that says the native runtime was chosen, not that its session started, which happens when you choose **Scan a room**. When it does not (a phone without ARKit, or an Android phone without Google Play Services for AR installed: the plugin asks Google Play for nothing, and `reason` says what is missing) the scanner starts on 8th Wall (`public/xr.js`), and on WebXR if that engine is missing. `?ar=webxr` and `?ar=8thwall` force a web runtime. When a native session was supported and still fails to start, the same canvas goes to 8th Wall, then WebXR, and the console says `[native-ar] the native session did not start; using the web runtime:` and why.
- Test `ScanDelivery` separately from tracking. For a new signed-in Quick capture, choose **Send in background**, reopen the same account and use **Check delivery**. Confirm a single private receipt. Record whether the OS actually resumed work while locked. A queued job alone does not verify delivery. See the [iOS](../pipelines/ios-field-delivery.md) and [Android](../pipelines/android-field-delivery.md) checks.
- `ScanAR` is more than a pose. It hands the page camera frames (`captureFrame`) and exact hit tests (`hitTest`), keeps an ARKit world map of a named Place on an iPhone (`saveWorldMap`; the map stays on the phone, ADR 0010), and has one origin anchor on Android (`setOriginAnchor` and `getOriginAnchor`) that the page never calls. A [Galaxy Z Fold7 run](../targets/android-arcore.md#status) covered scanning, alignment and saving. Check the individual plugin calls, fallback, permission refusals and lifecycle again on the build under test.
- Follow [Checklist D for iOS](DEVICE_TESTING.md#checklist-d--native-arkit-scan-ios-shell) and [Checklist E for Android](DEVICE_TESTING.md#checklist-e--native-arcore-scan-android-app). Record the native tracking messages and any fallback reason.
- The `ArSession` plugin is in the tree and registered by neither shell. `src/ar/native-provider.ts` is its provider, nothing in `src/` imports it (only its tests do), the iOS target does not compile `ArSessionPlugin.swift`, and `ArSessionPlugin.java` compiles into the Android app and is never put on the bridge. Whether both native designs stay is the owner's decision (open: it is listed in the pull request that merged this). So `Capacitor.Plugins.ArSession` is undefined in a shell, and a check that expects it fails by design.
- What the unregistered plugin would do, for the owner's decision. iOS (`ArSessionPlugin.swift`): `isSupported`, `start` and `stop`; `start` runs an ARKit world-tracking session and pushes `pose` and `state` events, with no camera feed, no frames and no hit test. Android (`ArSessionPlugin.java`): `isSupported` (ARCore availability), `start` (asks Google Play to install or update ARCore if needed, then creates and resumes a session) and `stop`; it runs no frame loop, so it sends `state` events and no pose, and no camera frames. This plugin is unregistered, so none of this runs.

## What to run on each device

### Phone, web scanner
1. `npm run device:preflight`. Every line should PASS.
2. `npm run qr -- "/smoke.html?debug=remote"` and scan it with the phone. Every smoke row should PASS before any AR test.
3. Walk one room. Watch a tag pin at the top and bottom of the frame and compare it with the object. Record the offset in pixels.

### iPhone, native shell (needs a Mac and Xcode)
1. `cd mobile && npm run build:web && npx cap sync ios`. To start the app on this box, put `VITE_API_BASE=https://<host>:5173` before `npm run build:web` (see "Building the shells").
2. Open `mobile/ios/App/App.xcodeproj` in Xcode. Set your signing team. Build and run on the phone.
3. On a fresh install choose **Type the address** and **Connect** with your HTTPS origin. On a paired device check **Settings → Your server** and **Account** first. [Phone setup](../../mobile/README.md#first-walk)
4. Select the test Place on Home and choose **Scan a room**. Check camera access, actual ARKit tracking and the final save using [the iOS run steps](../targets/ios.md#run). Record any fallback and review [the saved room](SCAN_CONTROLS.md#verify-the-saved-room).

### Android, native shell
1. `cd mobile && npm run build:web && npx cap sync android && (cd android && ./gradlew assembleDebug)`. To start the app on this box, put `VITE_API_BASE=https://<host>:5173` before `npm run build:web` (see "Building the shells").
2. Install `mobile/android/app/build/outputs/apk/debug/app-debug.apk` on an ARCore-capable phone.
3. Check the server as for iOS. Pick the test Place on Home and choose **Scan a room**. [Home tests](../../tests/mock-footprint-home.spec.ts)
4. Inspect `Capacitor.Plugins.ScanAR.capabilities()` in the debug WebView. Record `supported` and `reason`. Check for `[native-ar] trackingStatus:` and any fallback warning. Verify an actual frame, save and reopen using [the Android guide](../targets/android-arcore.md#test).
5. Then run [Checklist E](DEVICE_TESTING.md#checklist-e--native-arcore-scan-android-app) in DEVICE_TESTING.md, the Android app's own checklist.
6. On Home open **Quick capture**, tap **Voice** and allow the microphone. Speak, tap **Stop voice** and play the note back. Not run on a device yet: the [permission test](../../tests/unit/node/mobile_shell_config.test.ts) only checks that the app holds what the WebView needs for it.

### Quest headset, edit a place
1. Open `https://<host>:5173/xr-world.html?world=<slug>` in the Quest browser and press Enter VR.
2. Point a controller at a marker and pull the trigger: it should highlight. Push the thumbstick up or down: the label should cycle. Hold the grip and move: the marker should follow.
3. With hands only: pinch a marker, press Rename on the card, hold a pinch on the marker and drag it, press Undo, then Exit VR. Check that the card is readable and not in the way.
4. Reload the desktop catalogue for that place. The relabel and the move should be there.

### AMD, Apple and Intel machines: which GPU backend the workers get
Run this in a Python with torch installed:

```bash
python3 scripts/gpu_backend_report.py --out gpu-report.json
```

It prints one line (`ok`, `downgraded`, `failed` or `no-torch`) and writes the full report. Send the JSON file back. To ask for one backend, add `--device xpu` or `--device mps`. A request the machine cannot meet is reported as `downgraded`, with the reason.

## Building the shells

`VITE_API_BASE` is optional. A build that sets it starts the app on that Scan server, and the build refuses a value that is not an `https` origin with a root path (`mobile/scripts/check-api-base.mjs`). A build that leaves it unset asks for the server on first run, which is how release builds are made. Either way, an address saved in the app overrides the build's (`src/shared/api-base.ts`), so a phone that was used against another server keeps pointing there until its server setting changes. For a test against this box, use the Vite origin, which proxies the API.

```bash
cd mobile
VITE_API_BASE=https://<host>:5173 npm run build:web   # or without the variable, and set the server in the app
npx cap sync ios        # then open ios/App/App.xcodeproj on a Mac
npx cap sync android && (cd android && ./gradlew assembleDebug)
```

The preflight's "shell bundle host" line looks for this box's address inside `mobile/www`. A bundle built without `VITE_API_BASE` holds none, so the line says it was built for another host. That WARN is expected for such a bundle, which asks for its server on first run.

`cap sync ios` takes the Swift Package Manager path only when `ios/App/CapApp-SPM` exists. That folder holds the
generated `Package.swift`, and it is tracked so a fresh clone can sync. Without it, a fresh clone fails at `pod install`.

## Android emulator

The emulator is the quickest way to see the Android shell run. It has no ARCore and no
camera pose, so it proves the shell boots, not that AR works.

```bash
sdkmanager "emulator" "platform-tools" "platforms;android-36" "build-tools;36.0.0" \
  "system-images;android-36;google_apis;x86_64"
avdmanager create avd -n ci-android36 -k "system-images;android-36;google_apis;x86_64" -d pixel_6
emulator -avd ci-android36 -no-window -no-audio -no-snapshot -gpu swiftshader_indirect
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
adb shell monkey -p com.companionintelligence.scan -c android.intent.category.LAUNCHER 1
```

- The device name is whatever `avdmanager list device` shows. On the SDK that recipe was run with, it was `pixel_6`, not `pixel_7`.
- The emulator needs read and write access to `/dev/kvm` on Linux. An Apple Silicon Mac runs arm64 images instead (`system-images;android-36.1;google_apis_playstore;arm64-v8a`), with no `/dev/kvm`.
- Record any location prompts separately. Confirm the selected Place before capture. [Home tests](../../tests/mock-footprint-home.spec.ts)

## Recording a run

- Record the device model, OS, build, runtime, room type and lighting using the [release record](../change-evidence.md). Omit private host names, tokens and personal identifiers.
- `docs/testing/DEVICE_TESTING.md` has the per-device checklists. `docs/testing/HOUSE_VALIDATION.md` is the whole-house protocol.
- `docs/audits/2026-11-13-goal-readiness.md` is the gap analysis this kit was built from. It is a dated record from before the work was merged, so gaps it lists as open (the whole-Place export, headset editing, the catalogue) have since been built.

## Checks to repeat on a candidate

- Run each native and fallback path separately. Compare only with [the specific device records](../operations/AR_DEVICE_SUPPORT.md#native-app-evidence). A prior sign-in, install or splat solve cannot verify a room walk.
- Record the [capture, Ask and save checks](SCAN_CONTROLS.md) separately for phone, native Quest and browser sessions.
- AMD ROCm, Apple MPS and Intel XPU hardware runs. Only fake-torch tests cover them; use the GPU report on each machine.
- The catalogue on real multi-scan places. The Playwright test uses mocked data.
- Consumers of the whole-Place file other than the Khronos validator.

## Decisions still open

- **Record that the whole-Place export is built.** The `export-world` job writes `<slug>.world.glb`, and `GET /worlds/<slug>/export.glb` serves it. Four factory design docs still list a merged per-place GLB as an owner decision deferred to a later wave: `docs/factory/07-scan-identity/0003-node-level-glb-provenance.md` and `0004-pipeline-preserves-provenance.md`, and `docs/factory/08-places-and-things/README.md` and `0005-world-as-derived-view.md`. No ADR records that it was built, so nothing in the repository records the decision to build it.
- **Uncalibrated scans in cross-scan matching.** GPS-placed scans are matched in the Place frame as well. Choose whether they should be excluded until calibrated.
