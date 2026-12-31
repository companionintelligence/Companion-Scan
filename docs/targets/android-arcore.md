# Android app, ARCore

The default Android app runs the scanner and editor in the [Capacitor 8 shell](../../mobile/README.md). It can use ARCore on supported devices. [Runtime checks](../../tests/unit/node/native_ar_runtime_select.test.ts)

| Start locally | Choose where scans go | Try a simulated room |
| --- | --- | --- |
| [![Scan without a server](../images/screens/devices/android-local.png)](../images/screens/devices/android-local.png) | [![Local, Hybrid and Server settings](../images/screens/devices/android-modes.png)](../images/screens/devices/android-modes.png) | [![Bundled suite example in the Android app](../images/screens/devices/android-simulate.png)](../images/screens/devices/android-simulate.png) |

The Android 16 emulator ran the debug APK with the camera off. Compare [phone and tablet controls](../images/screens/devices/README.md#android) and [scan modes](../testing/ANDROID_SCAN_MODES.md), then run the [physical device checks](#test) for tracking and pose accuracy. [Simulation test](../../tests/mock-footprint-simulation.spec.ts)

## What it is

- The shell bundles the web app; there is no remote page. It talks to the person's own Scan
  server, whose https address is set in the app
  ([README.md](../../README.md#the-scan-server-in-the-android-ios-and-desktop-apps)).
- `MainActivity` registers four plugins. `ScanAR` (`ScanARPlugin.java`, with the GL frame loop in
  `ScanARRenderer.java`) runs AR; its web side is `NativeARProvider` (`src/ar/native.ts`), behind
  the same `ARProvider` contract as the web runtimes (ADR 0009). `ScanKeystore`
  (`ScanKeystorePlugin.java`) keeps both sign-ins, the Scan server's and the Portal's, and runs no AR. `ScanExport`
  (`ScanExportPlugin.java`) stages a simulation export or an editor download for the share sheet. `ScanDictation`
  (`ScanDictationPlugin.java`) transcribes one draft on the phone per tap
  (`tests/unit/node/wp-docs-device-claims.test.ts`).
- **Which runtime starts.** When the page loads, the scanner asks `ScanAR.capabilities()`. When it
  reports `supported`, the page chooses the native runtime and the status line reads "ARCore
  ready", which says only that it was chosen; the session starts when AR starts. When it does not,
  the scanner starts on 8th Wall (`public/xr.js`, bundled unmodified), and on WebXR if that engine
  is missing. A native session that was supported and still fails to start hands the same canvas to
  8th Wall, then WebXR. `?ar=webxr` and `?ar=8thwall` keep their web runtimes
  (`src/ar/runtime-select.ts`).
- **Person capture is off while ARCore runs the scan.** ARCore holds the camera, which the person
  clip's own camera stream would need, so the action rail's person button is dimmed from the
  moment the native runtime is chosen, and a tap says why. It comes back if the scan falls back to
  8th Wall (`tests/unit/node/person_clip_camera.test.ts`; Checklist E row 16).
- ARCore can still be checking when the app starts, so the page asks again: at most five times, a
  second apart (`NATIVE_RECHECKS`, `NATIVE_RECHECK_MS`). An ARCore that can't find out (an error, or no
  answer in time) is no longer checking: `reason` says so and the page asks no more. The scanner then starts on 8th Wall,
  and its status line does not name ARCore.
- ARCore is optional (the `com.google.ar.core` meta-data is `optional`), so the app installs on
  phones without it. `supported` is true only when Google Play Services for AR is installed.
  `reason` says what is missing. Since wave 14 the plugin's `start()` can ask Google Play to
  install or update ARCore through ARCore's own flow. `capabilities()` reports `installable` when
  it would. The page never asks: it starts the phone's own AR only when `supported` is true
  (`chooseNativeRuntime` in `src/ar/runtime-select.ts`) and nothing reads `installable`
  (`src/ar/native-bridge.ts`). A phone without ARCore, or with one that needs an update, scans
  with the web runtimes. The 8th Wall status line says what is missing. Not run on a device.
- `ScanAR` hands the page the camera frame as a JPEG with its pose and projection
  (`captureFrame`), exact hit tests (`hitTest`), pose, feature-point and hit-grid events, and
  optional depth from the ARCore depth API. It has one origin anchor (`setOriginAnchor`,
  `getOriginAnchor`) that the page never calls.
- **Planes.** ARCore's plane finding (horizontal and vertical) also feeds the scan's room
  structure. `ScanARRenderer` sends a `planes` event at most once a second, and only after a plane
  was added or changed (`ScanARPlanes`): every tracked plane that no other plane has taken over,
  with an `arplane-<n>` id, its `Plane.Type`, its centre pose and its outline (at most 64
  vertices), and the ids of planes merged into another since the last event. `capabilities()`
  says `planes: true`, and the provider listens only then (the iOS plugin sends none). The web side
  (`src/ar/native-scene.ts`) tags them by type and height (a vertical plane is a wall, a downward
  one the ceiling, an upward one within 15 cm of the lowest the floor, any other upward one a raised
  surface with no tag) and offers them as the provider's `sceneGraph`, the `sceneGraph` of the
  scan's upload. Planes alone cannot see the object itself, so a detection is placed on them only
  when ARCore's hit test and feature points miss it (`src/spatial/resolver.ts`). Not run on a device
  ([Checklist E row 14](../testing/DEVICE_TESTING.md#checklist-e--native-arcore-scan-android-app)).
- Pausing the app stops the GL loop and pauses the ARCore session, which releases the camera.
  Resuming lets the next frame resume it.
- The shell asks for portrait. Android 16 ignores that on a display of 600 dp or more, so on a tablet
  the app can turn: the camera view is fitted again, and the poses and the keyframes turn with the
  display (`ScanARDisplayTurnTest.java`, `tests/unit/node/native_ar_codec.test.ts`). Not run on a
  device ([Checklist E row 17](../testing/DEVICE_TESTING.md#checklist-e--native-arcore-scan-android-app)).
- The shell is HTTPS only (no cleartext, no mixed content), and left out of Android
  backup and device-to-device transfer. Companion Account sign-in runs at the Companion Portal
  with a code, or at the Scan server in the browser sheet, which comes back on
  `com.companionintelligence.scan://auth`. The Scan server's session token and the Portal
  sign-in's refresh token are sealed with an Android Keystore key by `ScanKeystore`, in the app's
  no-backup folder. A phone whose Keystore refuses the session token keeps it in the WebView's
  `localStorage`, unencrypted, as earlier builds did on every phone
  (`tests/unit/node/shell_session_keychain.test.ts`). The Portal sign-in's access token is
  held in memory only, never written (the refresh token is held beside it only in a run whose
  store refused a renewal, until the next renewal, or Look again, seals it)
  ([mobile/README.md](../../mobile/README.md#companion-account-sign-in),
  `tests/unit/node/portal_keystore.test.ts`). On a phone, `ScanKeystore` has kept only the Portal
  sign-in so far ([Known gaps](#known-gaps)).
- The app carries the XR Engine unmodified and shows Niantic's notice, and it carries ARCore,
  whose terms and Google's disclosure are in its Legal notices
  ([NOTICE.md](../../NOTICE.md)).

## Status

- **Run on one phone.** Rooms were scanned, lined up and saved on a Galaxy Z Fold7 on 2026-12-15
  and 2026-12-16. The pause, resume and destroy hooks, the origin anchor and the sign-in return (its
  intent filter and Custom Tabs) have not been checked on a phone one by one
  ([mobile/README.md](../../mobile/README.md#native-ar-capture)).
- **Build: the merged tree builds.** At commit `81e437c`, the tree `main` merged as `e897380`
  (#282), a local `./gradlew assembleDebug` made a debug APK of about 41 MB, and the Mobile Build
  workflow's Android job built one too (run 45260987425, 2026-11-23;
  [Builds of the merged tree](README.md#builds-of-the-merged-tree)). Neither ran the Android unit
  tests. Since wave 14 the Mobile Build workflow runs `./gradlew testDebugUnitTest` (11
  `ScanARRules` tests and 8 `OriginAnchorStoreTest` tests, where Capacitor's template stubs were) and
  compiles the instrumented tests, which no job runs; its run 45327838056 passed on `main` at
  `8deb264`. On 2026-11-25 `9872ccb` was built on a Mac: a debug APK, an unsigned release APK, and
  the 19 JVM tests, which pass ([Builds of 9872ccb](README.md#builds-of-9872ccb-2026-11-25)). That
  debug APK installed and started on an Android 16 emulator, which has no ARCore and no camera
  pose, so the native session could not run there. The later Galaxy Z Fold7 sessions above used a physical phone.
- **Web side: tested without a device.** `npm run test:native-ar` covers the codec, the provider
  against a fake plugin (with the fallback) and the runtime choice. `tests/mock-native-ar.spec.ts`
  runs the scanner in Chromium on a stand-in plugin and checks the handover to the 8th Wall mock.
- **Releases.** Check the package, signing key and track separately for each build. See [release workflows](README.md#releases) and [workflow checks](../../tests/unit/node/store_builds.test.ts).
- **Emulator run, 2026-12-07/08, with the one web client.** On an Android emulator without ARCore the
  app fell back to 8th Wall. The 24 JVM tests passed ([the run](../testing/DEVICE_TESTING.md#simulator-and-emulator-run-2026-12-07-and-2026-12-08)).

## Entry points and files

| What | Where |
|---|---|
| Shell config | `mobile/capacitor.config.ts` (`appId` `com.companionintelligence.scan`, `androidScheme: 'https'`) |
| Activity and plugin | `mobile/android/app/src/main/java/com/companionintelligence/scan/`: `MainActivity.java`, `ScanARPlugin.java`, `ScanARRenderer.java` |
| ARCore dependency | `mobile/android/app/build.gradle`, version `arcoreVersion` in `mobile/android/variables.gradle` |
| Pinned libraries | `mobile/android/app/gradle.lockfile` |
| Web side | `src/ar/native.ts`, `src/ar/native-bridge.ts`, `src/ar/runtime-select.ts`, the runtime choice in `src/main.ts` |
| Web build for the shell | `scripts/native/build-web.mjs` (`npm run build:web` in `mobile/`) |
| Offline queue | `src/page-upload-queue.ts`: the app has no service worker, so the scanner page queues the scan, summary and finalize uploads it cannot send, in the IndexedDB database `companion-scan-offline-queue`, and retries them at start, when the device is back online and every minute. It deletes nothing for its age or its tries: an upload that waited too long is kept and the person is asked (Send now, Keep waiting, Delete), and the small photo of each object is taken out of a scan that has to wait. `src/ui/queue-notice.ts` words its notices. Not run on a device |
| Not used | `ArSessionPlugin.java` compiles into the app and is unregistered: neither shell puts it on the bridge ([DEVICE_TEST_KIT.md](../testing/DEVICE_TEST_KIT.md#ar-in-the-shells)) |

## Build

From `mobile/`, after `npm ci` in the repo root. JDK 21, and the Android SDK with platform 36 and
build-tools 36.0.0 (`ANDROID_HOME` set):

```bash
npm ci
npm run build:web
npx cap sync android
(cd android && ./gradlew assembleDebug)      # or assembleRelease
```

`VITE_API_BASE=https://<host>:5173` before `npm run build:web` names a default Scan server; an
address saved in the app overrides it. Release signing, the dependency lock and the store steps
are in [mobile/README.md](../../mobile/README.md#build) and [Releases](README.md#releases). The
**Mobile Build** workflow, run by hand, builds a debug APK.

## Run

1. Install `mobile/android/app/build/outputs/apk/debug/app-debug.apk` on an ARCore-capable phone
   with Google Play Services for AR installed (`adb install -r ...`).
2. For a new installation, choose **Type the address**, enter the HTTPS origin and choose **Connect**, or use **Sign in with Companion Account**. On a paired phone check **Settings → Your server** and **Account**. [First run](../../tests/mock-footprint-first-run.spec.ts) · [Existing pairing](../../tests/mock-pair-entry.spec.ts)
3. Select a test Place on Home, choose **Scan a room** and allow camera access. Check which runtime actually starts in the WebView console. Finish and [verify the saved room](../testing/SCAN_CONTROLS.md#verify-the-saved-room). [Home tests](../../tests/mock-footprint-home.spec.ts) · [Runtime choice](../../tests/unit/node/native_ar_runtime_select.test.ts)

The emulator is the quickest way to see the shell boot. It has no ARCore and no camera pose, so it
shows that the shell starts, not that AR works
([DEVICE_TEST_KIT.md](../testing/DEVICE_TEST_KIT.md#android-emulator)).

## Test

- [DEVICE_TEST_KIT.md](../testing/DEVICE_TEST_KIT.md#android-native-shell): the Android native
  shell steps. Read `Capacitor.Plugins.ScanAR.capabilities()` in the WebView console
  (`chrome://inspect` on the debug build) and write down `supported` and `reason`. A native start
  logs `[native-ar] trackingStatus:` lines; the warning `[native-ar] the native session did not
  start; using the web runtime:` means it fell back to 8th Wall.
- [Checklist E](../testing/DEVICE_TESTING.md#checklist-e--native-arcore-scan-android-app) in
  DEVICE_TESTING.md, rows 1 to 13: `capabilities()`, the status line, the native start and its
  console lines, a wall hit test, pause and resume, the origin anchor, depth, a refused camera,
  the sign-in return, the 8th Wall build, and a device without ARCore. Row 15: leaving the scanner
  page without End scan releases the camera.
- The room-loop benchmark asks for an ARCore phone or tablet in the Android shell
  ([DEVICE_TESTING.md](../testing/DEVICE_TESTING.md#devices)).
- Without a device: `npm run test:native-ar`, `npm run test:android-lockfile`, and
  `npm run device:preflight`, which checks the APK, the shells' CORS answers and the bundle's host.

## Known gaps

From [mobile/README.md](../../mobile/README.md#not-done) and [Not done yet](README.md#not-done-yet):

- AR capture on a phone other than the Galaxy Z Fold7. On any phone: the 8th Wall fallback in the
  shell, GLB export and the sign-in return on Android.
- The identifier `com.companionintelligence.scan` is provisional, and permanent once on Google
  Play.
- Sealing the session token in the Keystore, and moving one that an older build kept in the
  WebView's `localStorage`, on a phone. `ScanKeystore` has run on one phone, a Galaxy Z Fold7
  (2026-12-14), with the Portal sign-in. Capacitor's log of each plugin call's data, tokens
  included, is off in every Android build (`android.loggingBehavior: 'none'`,
  `tests/unit/node/mobile_shell_config.test.ts`);
  [mobile/README.md](../../mobile/README.md#companion-account-sign-in) says how to turn it on for
  a build that stays on your own phone.
- The ARCore disclosure has had no legal review and has not been seen on a device. Whether to show
  it before the first AR session is the owner's call.
- The keyframe upload sends no ARCore depth, in a build made with `VITE_ENABLE_KEYFRAME_DEPTH=true` too
  (`tests/unit/node/wp-keyframe-depth.test.ts`): where its grid lies on the picture is not known (`unverified`), so the
  server's LiDAR layer and the start of a splat leave it out. Checking that on a phone comes first.
- A saved origin is not restored in a later session: the origin file is written, and nothing
  reads it back.
- WebXR comes last in the fallback order, and the Android WebView has no WebXR AR
  ([AR_DEVICE_SUPPORT.md](../operations/AR_DEVICE_SUPPORT.md#where-they-exist-read-from-documents-on-2026-11-16-no-device-run)).
- Store builds wait on the measurement step and the owner's sign-off on the XR Engine licence.
