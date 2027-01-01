# iOS app

The iPhone and iPad apps run the Scan scanner and editor in the [Capacitor 8 shell](../../mobile/README.md). The native camera uses ARKit on supported devices. [Shell configuration](../../mobile/tests/native-config.test.mjs) · [Native camera checks](../../tests/mock-native-ar.spec.ts)

| iPhone address sheet | iPad address card | iPad Rooms |
| --- | --- | --- |
| [![Type the address on a phone](../images/screens/devices/iphone-address.png)](../images/screens/devices/iphone-address.png) | [![The same dialog centered on the tablet](../images/screens/devices/ipad-address.png)](../images/screens/devices/ipad-address.png) | [![Four simulated rooms and the scan menu](../images/screens/devices/ipad-home.png)](../images/screens/devices/ipad-home.png) |

The [WebKit gallery](../images/screens/devices/README.md#iphone-and-ipad-layouts) shows setup, photo consent, a floor plan and rotation with a simulated iOS bridge. When testing a real iPad, rotate during a walk and verify that the camera, controls and tags stay aligned. [Dialog checks](../../tests/mock-tablet-dialogs.spec.ts) · [Device tests](#test)

## What it is

- The shell bundles the web app and talks to the person's own Scan server, whose https address is
  set in the app ([README.md](../../README.md#the-scan-server-in-the-android-ios-and-desktop-apps)).
- `ScanBridgeViewController` registers three plugins: `ScanAR` (`ScanARPlugin.swift`), `ScanExport` (in
  `ScanBridgeViewController.swift`, which hands the share sheet a local file for a simulation or an editor download) and
  `ScanKeychain` (`ScanKeychainPlugin.swift`), where the web app keeps its Companion session (below). ScanAR runs an ARKit
  world-tracking session and shows the camera in RealityKit's `ARView` beneath the web view,
  which is transparent while the session runs. The camera image is fitted whole inside the web view
  ("contain"), and the scanner draws its Three.js scene over it from the native pose and
  projection. The web side is `NativeARProvider` (`src/ar/native.ts`, ADR 0009).
- **Which runtime starts.** When `ScanAR.capabilities()` reports `supported`, the page chooses the
  native runtime and the status line reads "ARKit ready", which says only that it was chosen. A
  phone without ARKit starts on 8th Wall (`public/xr.js`, bundled unmodified). A native session
  that fails to start hands the same canvas to 8th Wall, then WebXR. `?ar=webxr` and `?ar=8thwall`
  keep their web runtimes. The app loads 8th Wall's engine at launch without its SLAM part
  (`xr-slam.js`, 5.5 MB), which 8th Wall loads when it takes over; the web app and the Android app
  load both at once (`tests/unit/node/desktop_engine_state.test.ts`; Checklist D row 22).
- **Person capture is off while ARKit runs the scan.** ARKit holds the camera, which the person
  clip's own camera stream would need, so the action rail's person button is dimmed and a tap says
  why. It comes back if the scan falls back to 8th Wall. If ARKit stops the session during a
  scan, it stays off, and the button and a tap say that AR stopped, until a new scan
  (`tests/unit/node/person_clip_camera.test.ts`; Checklist D rows 21 and 22).
- `ScanAR` hands the page camera frames (`captureFrame`, a portrait JPEG with pose, projection,
  lens, exposure and a motion-blur estimate), exact hit tests (`hitTest`), pose, feature-point and
  hit-grid events, and, on a phone with a LiDAR scanner, its scene depth: with each keyframe in a
  build made with `VITE_ENABLE_KEYFRAME_DEPTH=true`, and as the LiDAR layer below.
- **The LiDAR layer** (on by default). Where `capabilities()` says `lidar` (ARKit has scene depth),
  the start screen offers a **LiDAR depth points** switch. With it on, the plugin sends the
  scanner's depth about twice a second as coloured points with ARKit's confidence, the page keeps
  them (one to a 2 cm cell in each tracking epoch, a million at most), and the scan's GLB carries
  them as the `lidar-points` group, which the editor lists as Depth. The reader, the page, the file
  and the editor are in [mobile/README.md](../../mobile/README.md#the-lidar-layer-ios-on-by-default);
  what it keeps and where it goes is in [PRIVACY.md](../operations/PRIVACY.md). Tests:
  `tests/unit/node/lidar_layer_ios.test.ts` (the plugin's source), `tests/unit/node/lidar_layer_glb.test.ts`
  (the file) and `tests/mock-lidar-layer.spec.ts` (a page with the plugin stood in, at an iPhone's
  size and the iPad Pros'). Not run on a device: Checklist D row 24.
- **Capture for reconstruction** ([mobile/README.md](../../mobile/README.md#keyframes-on-ios)).
  Exposure and white balance lock a second after tracking turns normal, with the shutter near
  1/250 s. Keyframes are encoded once at the upload size and carry the lens, exposure and blur; a
  frame blurred past 4.5 px of its 1920 px JPEG (3 px at the 1280 px web keyframe size, scaled; web
  frames carry no blur estimate and are never held back) waits for a sharper one, for at most 4
  tries or 1.5 s (`tests/unit/node/wp-ios-capture.test.ts`); and a session's first 1200 keyframes
  are 0.15 m or 10° apart. The lock and the blur estimate follow Splatelier's approach
  (Apache-2.0), reimplemented. Compiled; not run on a device.
- **World maps** (ADR 0010). `saveWorldMap({ name })` keeps an ARKit world map on the phone, under
  the Place's slug from `?world=`, and `start({ worldMap })` relocalizes into it. A named session
  autosaves every minute, as the app leaves the front and when it goes to the background, when
  ARKit is interrupted, and on stop. `default` never gets a map. Maps are excluded from backups and
  never uploaded. Saves run one at a time, each with background time from iOS to finish, and maps
  are read and written off the main queue; a map ARKit hands over after the 10 s a save waits is
  still written, and each save logs how long ARKit took
  (`tests/unit/node/mobile_shell_config.test.ts`; Checklist D row 19). A map ARKit refuses is not
  used: the session runs again without it, and the start says `rejected`
  (`tests/unit/node/wp-leave-scanner.test.ts`; row 17).
- An ARKit interruption (backgrounding, or another app on the camera) is reported as tracking
  `notAvailable`. When it ends, a session for a named Place relocalizes into the Place's map, so
  the scan stays in the Place's coordinates; any other session restarts at once in a new frame
  (`sessionShouldAttemptRelocalization`, since wave 14), and the plugin's `reset` event starts a new
  epoch on the page (`tests/unit/node/native_ar_provider.test.ts`; Checklist D row 4).
- When ARKit fails the session, the plugin sends `failed` with ARKit's error code and ends the
  session as `stop()` does; the scanner stops the scan and offers to save it, and a camera the
  person refused reads as refused in any language (`tests/unit/node/wp-leave-scanner.test.ts`,
  `tests/unit/node/native_ar_provider.test.ts`; Checklist D row 16).
- **iPad.** The app is universal, by the owner's decision of 2026-12-30: as an iPhone-only app, an iPad
  showed it in a phone-shaped window. It fills the screen either way up, and the camera, its pose and
  its pictures turn with the screen (`ScanFrameTurn`, `ScanARPlugin.swift`), during a walk too. Do not
  lock the screen while scanning: `ARView` turns its picture with the device even then, and the page's
  marks would lie across it (seen on an iPad Pro, 2026-12-30). Each pose also carries the sensor's own
  rotation, so a turned screen is not read as a tracking jump. iPadOS keeps the size
  of an app's last window, so an iPad that had the iPhone-only version opens this one at that size
  once: tap the green window button, and it opens full screen from then on. The app cannot do this
  itself (`sizeRestrictions` and `UIRequiresFullScreen` were both tried on iPadOS 27). In a smaller
  window iPadOS puts its buttons over the app's top left corner, so `ScanBridgeViewController.swift`
  lowers the safe area by the corner's height. The LiDAR layer is offered by what ARKit says
  (`supportsFrameSemantics(.sceneDepth)`), not by the kind of device. Seen on an iPad Pro 12.9-inch
  (5th generation, iPadOS 27.3) and in the iPad Pro simulators; the live camera, three turns during a
  walk and the LiDAR points were on that iPad.
- The app is for iPhone and iPad (`TARGETED_DEVICE_FAMILY = "1,2"`), iOS 18 or later (16.4 until the
  splat solve was added). An iPhone holds it upright; an iPad turns it any way up. Its
  `Info.plist` requires `arkit`, so a device without ARKit cannot install it. Sign-in runs at the Companion Portal with a code
  (`tests/unit/node/portal_device_sign_in.test.ts`), or at the Scan server in the system browser
  sheet, which comes back on `com.companionintelligence.scan://auth` with a state of the app's own
  that a return must carry (`tests/unit/node/shell_sign_in.test.ts`). The tokens of either are kept
  in the Keychain, on this phone only (`AfterFirstUnlockThisDeviceOnly`), so a backup restored to
  another phone holds none and the app there asks to sign in again
  (`tests/unit/node/shell_session_keychain.test.ts`, `tests/unit/node/portal_device_sign_in.test.ts`,
  `tests/unit/node/mobile_shell_config.test.ts`). Capacitor's log of each plugin answer, which in a
  debug build would print the start of these tokens to Xcode's console, is off in every iOS build
  (`ios.loggingBehavior: 'none'`). The token goes in the Authorization header only:
  the app reads the editor's pictures and downloads with it
  (`tests/unit/node/editor_hub_login.test.ts`), and a socket, or a file too large for that, carries
  a URL token of five minutes, for that path or that scan's files alone (`src/shared/url-token.ts`,
  `tests/unit/node/url_token.test.ts`).
- **Splats on the phone** (`mobile/ios/SplatKit`, [mobile/README.md](../../mobile/README.md#splats-on-the-iphone)):
  "Photo-real on this iPhone", a row on Home, captures with ARKit and trains a 3D Gaussian
  splat on the phone's GPU (iPhone 12 or later), with nothing uploaded unless the person sends it.
  The editor shows it, the share sheet takes the PLY and SPZ out, and, signed in to a server that
  has sign-in on, **Send to server** sends the PLY to one of the server's scans as that scan's splat
  layer (`tests/unit/node/splat_solve.test.ts`). A server with sign-in off is not offered it.
  The capture and trainer are Splatelier's, vendored. The solve has run on an iPhone 17 Pro Max; the send has not run on a
  phone.
- **RealityKit: compiled, not run on a device.** Since 2026-11-23 the native view is RealityKit's
  `ARView` in camera mode `.ar`, and the plugin still configures and runs the session itself. Hit
  samples are ARKit raycasts: `hitTest` through the view, and the hit grid from the camera through
  the overlay's cells, cast by the session off the main queue (`tests/unit/node/native_provider.test.ts`;
  Checklist D row 15 measures its cost). The JavaScript contract did not change. Until then
  the view was SceneKit's `ARSCNView`. The iOS Simulator job compiled it on commit `20b2e46` (run
  45247696203), and again on the merged tree (`81e437c`, run 45260987425). See
  [ADR 0012](../adr/0012-the-ios-shell-draws-its-native-ar-view-with-realitykit.md) and
  [wave 13](../factory/13-device-targets/README.md).
- **A geo view** (`GeoViewController.swift`, ADR 0017): the viewer page opens it through two more
  `ScanAR` methods, `openGeoView` and `closeGeoView`, and it shows one label per Place at its pin. It
  runs ARKit geo tracking where Apple offers it, with a GPS and compass fallback, drawn in RealityKit.
  ARKit runs one session at a time, so the geo view and a scan refuse to open while the other runs.
  It opens only when nothing is shown over the app, such as a sign-in sheet, and refuses at once
  otherwise, so its call is always answered, and the geo-view page offers it again once that is
  closed (`tests/unit/node/wp-leave-scanner.test.ts`; Checklist D row 18). Compiled; not run on a
  device.
- **Room outline (RoomPlan)** (`ScanARPlugin+RoomPlan.swift`), on by default. On an iPhone or iPad with LiDAR, where the plugin reports `capabilities().roomPlan` (`RoomCaptureSession.isSupported`),
  the scanner's More sheet has a **Room outline** row for a room or whole-home walk (`src/ui/fp/walk-sheets.ts`); on the
  web, on Android and on a device without LiDAR there is none. Turning it off there is remembered. With it on, **Save room** on the finish sheet first keeps the whole scan on the device,
  with its 3D points, camera path and planes, and then opens Apple's RoomPlan screen on the
  scan's own ARKit session (`captureRoomForScan` in `src/main.ts`). The save that follows takes the kept copy's place. If the
  app is closed on RoomPlan's screen, that copy is sent without the room when the app is next opened, or, with no Scan server,
  is under **3D models on this phone**. A scan the device has no space for is saved without opening RoomPlan
  (`tests/unit/node/scan_outbox_page.test.ts`, `tests/unit/node/scan_outbox.test.ts`). The person walks the
  walls and taps **Done**, and the finished room is sent without another tap. **Skip** before that saves the scan without it. When RoomPlan stops with an error, or does not
  finish within 30 s, the room as far as it had got is sent if it has a wall. The scan's `roomOutline` extra says what came of it and why
  (`tests/unit/node/native_ar_room_plan.test.ts`). The room goes up with the scan as the upload's `roomPlan` part: its walls,
  doors, windows, openings and floors, each with RoomPlan's dimensions, transform and confidence, and RoomPlan's data
  version, and its furniture as boxes with RoomPlan's category. The page also puts the room in the scan's own room scene
  (`src/ar/room-plan-scene.ts`), so the floor plan has its walls, doors, open doorways and windows, the furniture becomes
  things with measured sizes, and Companion Memory and the assistant's tools get both as they get any scan's. A piece a photo
  already named stays that one thing, and one the person removed is not added again. RoomPlan measures one room: where the
  phone's own floor lies under others too, or RoomPlan gives no floor, the phone's floor is the one the plan keeps
  (`tests/unit/node/room_plan_scene.test.ts`). A room that is not in the scan's frame is only stored. When RoomPlan takes the session the scan's events stop and a named Place's map is saved
  first, and the page ends the session after the room, however the person left RoomPlan's screen. The room says
  `frame: "scan"` only when an anchor placed before RoomPlan ran is still where it was and tracking never started again,
  so its transforms are in the frame of the scan's poses; otherwise it says `"unverified"`. The server keeps the room
  beside the scan as `<base>.roomplan.json`, serves it with the scan's other files and deletes it with the scan; a room
  it cannot read is left out, and the scan is stored as it would be without one. With Room off, or where it is not
  offered, a scan is what it always was (`tests/unit/node/native_ar_room_plan.test.ts`,
  `tests/unit/server/room_plan.test.ts`; Checklist D row 23). Nothing reads the room yet: the floor plan is still drawn
  from the scan's planes, and whether RoomPlan's room replaces them for rooms is the team's decision after a device run.
  Wave 23 ([23-roomplan-capture](../factory/23-roomplan-capture/README.md)) plans RoomPlan beside the walk instead, and
  is not built. Not run on a device.

## Status

- **Device verification.** A development-signed build of `9872ccb` launched on one iPhone on 2026-11-25.
  Repeat [Checklist D](../testing/DEVICE_TESTING.md#checklist-d--native-arkit-scan-ios-shell) for the candidate build.
  Check tracking, interruption recovery, relocalization, depth and autosave on the phone. The [mock native tests](../../tests/mock-native-ar.spec.ts) exercise the UI with a stand-in plugin.
- **Build: the merged tree compiles for the iOS Simulator.** The Mobile Build workflow's iOS
  Simulator job compiled commit `81e437c`, the tree `main` merged as `e897380` (#282), on
  2026-11-23 (run 45260987425); the same run built the Android debug APK
  ([Builds of the merged tree](README.md#builds-of-the-merged-tree)). After wave 14 merged, run
  45327838056 compiled `main` at `8deb264` with wave 14's changes to `ScanARPlugin.swift` and
  `Info.plist`. On 2026-11-25 `9872ccb` was built on a Mac with Xcode 27.2: for the Simulator, where
  it started, and for a device, development-signed with the owner's team
  ([Builds of 9872ccb](README.md#builds-of-9872ccb-2026-11-25)). The iOS Release workflow archives
  for devices; it has not run.
- **Sign-in: not run as it is now.** Before the Keychain store and the state check (A-03, A-11),
  the full round trip, the status row after a restart and the return from the sheet ran on the iOS
  Simulator, against a local stand-in for the Portal, not the real one
  ([mobile/README.md](../../mobile/README.md#companion-account-sign-in)). The current sign-in (the
  session in the Keychain, the state, the URL tokens) has run on neither the Simulator nor a phone:
  rows S1 to S4 of [Checklist D](../testing/DEVICE_TESTING.md#d-sign-in--the-companion-session-on-the-iphone)
  are its check.
- **Splat solve: run on one iPhone.** On 2026-11-29 the app with the splat solve compiled
  for devices and the Simulator, unsigned, with Xcode 27.2; no CI run has built it. A solve of a
  synthetic capture ran on a Mac's GPU
  ([mobile/README.md](../../mobile/README.md#splats-on-the-iphone)). An iPhone 17 Pro Max has made
  splats from its camera ([DEVICE_TESTING.md](../testing/DEVICE_TESTING.md#the-splat-solve-on-an-iphone-2026-12-08)).
- **Release verification.** Check [the workflow](../../.github/workflows/ios-release.yml) and [its tests](../../tests/unit/node/store_builds.test.ts).
  Confirm the build number, TestFlight availability and review state independently in App Store Connect.
- **Simulator run, 2026-12-07/08.** In the iOS Simulator (iPhone 17 Pro), which gives no ARKit
  session, the app started on 8th Wall, captured and saved to a local Scan server. SplatKit's 28 tests
  ran, 3 of them skipped ([the run](../testing/DEVICE_TESTING.md#simulator-and-emulator-run-2026-12-07-and-2026-12-08)).

## Entry points and files

| What | Where |
|---|---|
| Shell config | `mobile/capacitor.config.ts` (`appId` `com.companionintelligence.scan`) |
| Xcode project | `mobile/ios/App/App.xcodeproj`, with the local Swift packages `mobile/ios/App/CapApp-SPM` and `mobile/ios/SplatKit` |
| Bridge and plugins | `mobile/ios/App/App/ScanBridgeViewController.swift`, `mobile/ios/App/App/ScanARPlugin.swift`, `mobile/ios/App/App/ScanARPlugin+SplatSolve.swift`, `mobile/ios/App/App/ScanARPlugin+RoomPlan.swift` (Room, the RoomPlan prototype), `mobile/ios/App/App/ScanKeychainPlugin.swift` (the session; its web side is `src/shared/shell-session-store.ts`) |
| Entitlements | `mobile/ios/App/App/App.entitlements` (increased memory limit, for the splat solve) |
| Privacy manifest | `mobile/ios/App/App/PrivacyInfo.xcprivacy` (drafted: the collected data types of [PRIVACY.md](../operations/PRIVACY.md#9-store-answers-draft-after-section-1) section 9, for a developer who hosts the server, and the required-reason APIs of the splat solve) |
| Web side | `src/ar/native.ts`, `src/ar/native-bridge.ts`, `src/ar/runtime-select.ts`; splats: `src/ar/splat-solve.ts`, `src/viewer/solved-splat.ts` |
| Offline queue | `src/page-upload-queue.ts`: the app has no service worker, so the scanner page queues the scan, summary and finalize uploads it cannot send, in the IndexedDB database `companion-scan-offline-queue`, and retries them at start, when the device is back online and every minute. It deletes nothing for its age or its tries: an upload that waited too long is kept and the person is asked (Send now, Keep waiting, Delete), and the small photo of each object is taken out of a scan that has to wait. `src/ui/queue-notice.ts` words its notices. Not run on a device |
| Export compliance | The current `mobile/ios/App/App/Info.plist` has `ITSAppUsesNonExemptEncryption` set to false. In addition to HTTPS, sign-in and page SHA-256 hashes, [Quick capture delivery](../pipelines/ios-field-delivery.md) now uses Apple CryptoKit AES-GCM with a device-only Keychain key. The web layer also uses Web Crypto AES-GCM with a nonextractable key held in the browser profile for new standalone [Whole home photo checkpoints](../pipelines/whole-home-capture.md). The release owner must recheck the declaration before submission. `tests/unit/node/mobile_shell_config.test.ts` verifies the inventory only. |
| Not used | `ArSessionPlugin.swift` is in the tree, unregistered, and not in the Xcode target ([DEVICE_TEST_KIT.md](../testing/DEVICE_TEST_KIT.md#ar-in-the-shells)) |

## Build

On a Mac with Xcode: a Swift 6.3 toolchain and the Metal Toolchain component
(`xcodebuild -downloadComponent MetalToolchain`), which the splat solve's MLX kernels need. From
`mobile/`, after `npm ci` in the repo root:

```bash
npm ci
npm run build:web          # VITE_API_BASE=https://<host>:5173 first names a default server
npx cap sync ios
```

Open `mobile/ios/App/App.xcodeproj`, set your Apple development team under Signing &
Capabilities, and run on the phone. `cap sync ios` takes the Swift Package Manager path because
`ios/App/CapApp-SPM` is tracked. The TestFlight steps need the owner's Apple account
([mobile/README.md](../../mobile/README.md#publishing)).

## Run

1. Use **Sign in with Companion Account** or **Type the address** and **Connect** with your Scan server’s HTTPS origin. On a paired phone check **Settings → Your server** and **Account**. [First run](../../tests/mock-footprint-first-run.spec.ts) · [Existing pairing](../../tests/mock-pair-entry.spec.ts)
2. On Home select a test Place, choose **Scan a room** and allow the camera. Check native tracking in Web Inspector. Record permission prompts and any fallback. Finish and [reopen the room](../testing/SCAN_CONTROLS.md#verify-the-saved-room). [Home tests](../../tests/mock-footprint-home.spec.ts) · [Shell configuration](../../tests/unit/node/mobile_shell_config.test.ts)
3. To drive the plugin, turn on Web Inspector on the phone (Settings, Safari, Advanced) and use
   the console from Safari's Develop menu on the Mac.

## Test

- [Checklist D](../testing/DEVICE_TESTING.md#checklist-d--native-arkit-scan-ios-shell) in
  DEVICE_TESTING.md, rows 1 to 19: the camera fit, tracking, a wall hit test, backgrounding, world
  map save and restore, LiDAR depth, the exposure lock, the keyframe encoder, the blur gate,
  leaving a scan without End scan (row 14: the camera goes off, and the geo view and the splat
  capture open), the hit grid's cost over a 10-minute walk (row 15), ARKit failing the session
  (row 16), a saved map ARKit refuses (row 17), the geo view with a sheet open (row 18), and leaving
  the app while a map is being saved (row 19). Use an iPhone with LiDAR for the depth rows and one
  without for the rest.
- Room outline, RoomPlan (Checklist D row 23): on a LiDAR iPhone, a room taken at Stop and stored beside the
  scan, its walls against a tape measure, how long RoomPlan takes to build the room, and whether the room is in the
  scan's frame; on a device without LiDAR, no Room outline row.
- [DEVICE_TEST_KIT.md](../testing/DEVICE_TEST_KIT.md#iphone-native-shell-needs-a-mac-and-xcode):
  read `Capacitor.Plugins.ScanAR.capabilities()`; `supported` should be true. A native start logs
  `[native-ar] trackingStatus:` lines; the warning `[native-ar] the native session did not start;
  using the web runtime:` means it fell back to 8th Wall.
- Launch time (Checklist D row 20): the app logs one console line each time the scanner's Start
  button is ready,
  `[launch] first launch: Start ready <ms> ms after the page began loading (first paint <ms> ms; page began <time>)`.
  It says `first launch` the first time the app runs on the phone (an update keeps the mark, so
  delete the app first), `relaunch` once the app is quit and opened again, and `page load` when the
  scanner loads again in the same run, such as the reload after End scan or the way back from the
  editor. Only the first two are launches (`tests/unit/node/launch_timing.test.ts`). Time before
  the page began is the app's and WebKit's own start, which the page cannot see: the device
  console's timestamps place the line against the app's launch.
- Without a device: `npm run test:native-ar` and `npm run test:splat-solve` (the web side against a
  fake plugin; `test:native-ar` includes Room, `tests/unit/node/native_ar_room_plan.test.ts`), and `npm run device:preflight`, which checks the iOS manifest, the permission keys
  and the Swift syntax. The splat solve's own tests run on a Mac
  ([VENDORED.md](../../mobile/ios/SplatKit/VENDORED.md)).

## Known gaps

From [mobile/README.md](../../mobile/README.md#not-done):

- Run [capture and save checks](../testing/SCAN_CONTROLS.md) on the intended distribution build.
- Repeat the iPhone 17 Pro Max development splat test on the distribution build and check its memory entitlement, *View* and *Share*.
  A finished splat stays on the phone unless the person shares it, or sends it to one of the server's scans as that scan's
  splat layer (**Send to server**; `tests/unit/node/splat_solve.test.ts`). That send has not run on a phone, and the
  layer is unaligned: nothing registers a phone's splat to the scan it is sent to.
- A saved world map is not linked to the Place's frame: a map's origin is where its first session
  started (ADR 0010).
- Room outline (RoomPlan) has not run on a device: whether RoomPlan keeps the scan's frame, how long it takes to build a
  room and how its walls compare with a tape measure are Checklist D row 23's. It takes one room for each saved walk, so a
  whole-home walk measures the room the person ends in and keeps ARKit's planes for the others. The furniture
  RoomPlan adds goes up with the scan, and no screen shows it to the person first.
- The keyframe upload sends LiDAR depth only in a build made with `VITE_ENABLE_KEYFRAME_DEPTH=true` (off by
  default; [mobile/README.md](../../mobile/README.md#depth-in-keyframes-opt-in-off-by-default)). Not run on a device. The
  server's `depth-reconstruct` job fuses a registered grid into the scan's LiDAR layer (`server/layers/lidar_layer.ts`,
  `tests/unit/server/lidar_layer.test.ts`); no route serves the grid, and `FrameObservation.depthUrl` stays empty.
- The Keychain store of the session (`ScanKeychainPlugin.swift`) has not been built by Xcode, nor run on a device or
  the Simulator: a sign-in there, an update from a build that kept the token in `localStorage`, and a backup restored
  to another iPhone, which should ask for sign-in again, are still to be tried (Checklist D, rows S1 to S3).
- `PrivacyInfo.xcprivacy` is a draft: its collected data types assume the developer hosts the
  server, which the owner has not decided (PRIVACY.md section 1), and the privacy policy is open.
- The App Store and TestFlight need the owner's Apple account. A bare wrapper around an AR app is a
  high review risk under Apple 4.2.1, and the store gates ask for measurement first.
- The app still carries about 24 MB of 8th Wall's engine that it never loads: `xr-face.js`
  (7.7 MB) and `resources/face-model.tflite`, `face-mesh-model.tflite` and `face-ear-model.tflite`
  (4.1 MB), for the engine's face effects, and `resources/semantics-worker.js` and
  `semantics-model.tflite` (7.5 MB) and `media-worker.js` (5 MB), for its sky layers and its video
  recorder. The scanner asks the engine for none of them: it loads the SLAM chunk alone, uses none
  of those modules, and the engine imports the face chunk only when asked for it
  (`tests/unit/node/native_build.test.ts`). No device run has yet checked that the engine never
  fetches the two workers. They stay because the XR Engine License Agreement allows the engine only
  "in the original form" (section 1.1), and `scripts/native/check-xr-engine.mjs` stops a mobile
  build that lacks any of its files. Whether the apps may leave them out is open, as part of the
  owner's sign-off on the licence ([mobile/README.md](../../mobile/README.md#gates), *xr.js
  licence*); until then the bundle carries more than iOS loads.
