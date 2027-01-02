# Device targets

[Compare devices and limits](../product/DEVICE_PARITY.md) · [Android, WebKit and Linux](../images/screens/devices/README.md) · [Quest, WebXR and Mapper](../images/screens/xr/README.md)

[Release by channel](../release/README.md) · [Walk location](../release/location-behavior.md) · [Test reports and rollout checks](../release/device-load.md)

[Scan a room](../product/SCAN_A_ROOM.md) · [Check the controls](../testing/SCAN_CONTROLS.md) · [Compare two walks](../paired-room.md) · [Store copy](../release/store-copy.md)

Companion Scan captures a Place on a phone or a headset and sends it to one Scan server. The browser, mobile apps and native Quest client have separate capture paths. The desktop app is the editor and viewer.
On a Mac it can also train a splat of a captured scan ([desktop/README.md](../../desktop/README.md#solve-on-this-mac)).

Each page says what the target is, what has run on a device and what has not, its entry points
and files, and how to build, run and test it. A status here repeats what the owning document
records, and links to it. A result counts as verified only when someone ran it on the hardware
and read the output back, the rule of [AR_DEVICE_SUPPORT.md](../operations/AR_DEVICE_SUPPORT.md)
and [PLATFORM_SUPPORT.md](../operations/PLATFORM_SUPPORT.md).

See [Build a 3D room from a saved scan](room-reconstruction.md) for capture guidance,
the editor workflow, supported geometry and optional NeRF training on the server.

## Choose a test path

| Goal | Start here | What to verify |
| --- | --- | --- |
| Walk through the app without a device | [Scanner rehearsals](../product/SCANNER_REHEARSALS.md) | Check prompts, evidence and highlights in [two browser profiles](../../playwright.companion.config.ts). |
| Pair an iPhone or Android phone | [First walk](../../mobile/README.md#first-walk) | [QR, code entry and switching accounts](../../tests/mock-pair-entry.spec.ts) |
| Scan in a Quest app | [Wrist panel](../../meta/README.md#start-from-the-wrist-panel) | [Panel states](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) and a separate passthrough check |
| Check PICO or XREAL | [WebXR-only build](android-webxr.md) and [headset browser](web-webxr.md) | [Browser recovery](../../tests/mock-pico-webxr.spec.ts), then confirm camera and tracking separately |
| Compare saved visits | [Editor walkthrough](../../desktop/README.md#review-a-saved-space) | [Scope changes](../../tests/mock-scene-companion.spec.ts) and [alignment evidence](../../tests/mock-editor-paired-walks.spec.ts) |

The ordinary scanner hides person capture. Use the [experimental flag](../product/SCANNER_REHEARSALS.md#walkthrough-and-findings) only for the dedicated checklist. [Home choices](../../tests/mock-footprint-home.spec.ts)

## Recorded build checks

For [the scanner revision in PR #536](https://github.com/companionintelligence/Companion-Scan/pull/536), the Android phone, 8th Wall and WebXR variants passed 49 JVM tests apiece. The iOS simulator exercises [11 camera and recovery states](../testing/SCAN_CONTROLS.md). The [desktop builds](https://github.com/companionintelligence/Companion-Scan/actions/runs/50436936982) are for installation tests. The earlier dates below identify historical hardware evidence. Use the [device test kit](../testing/DEVICE_TEST_KIT.md) to record a fresh pass.

## Matrix

| Target | Devices | AR runtime | Entry point | Status | Page |
|---|---|---|---|---|---|
| Web, 8th Wall | iPhone and iPad, Safari | the 8th Wall XR Engine (`public/xr.js`) | `/?project=default` | In code. The web bundle built at `9872ccb` on 2026-11-25 ([below](#builds-of-9872ccb-2026-11-25)), and the iPhone 15 and desktop Safari Playwright profiles pass on `npm run test:box`'s own servers. No run on an iPhone or iPad is recorded. | [web-8thwall.md](web-8thwall.md) |
| Web, WebXR | Android Chrome with ARCore, Meta Quest Browser | WebXR `immersive-ar`; on a Quest in scene mode, with the headset's planes and meshes (Space Setup) | `/`, with 8th Wall behind it; `/webxr.html`; `/quest.html` on a Quest (scene mode) | In code, in the same bundle. A [Galaxy Tab S8 Ultra test](../testing/DEVICE_TESTING.md#browser-ar-on-an-android-tablet-2026-12-08) saved camera frames and surface points with simulated labels. Quest support is documented, not verified; scene mode runs on the iwer emulator only. | [web-webxr.md](web-webxr.md) |
| Android app, ARCore | Android phones and tablets | ARCore through `ScanAR` (its planes are the scan's room structure), then 8th Wall, then WebXR | the app (`mobile/`) | Built at `9872ccb` on 2026-11-25, with its 19 JVM unit tests ([below](#builds-of-9872ccb-2026-11-25)); Mobile Build ran on `main` at `bd80f58` (run 45330560945). It installs and starts on an Android 16 emulator, which has no ARCore. The [ARCore report](android-arcore.md#status) records a Galaxy Z Fold7 walk on 2026-12-15 and 2026-12-16. Repeat [Checklist E](../testing/DEVICE_TESTING.md#checklist-e--native-arcore-scan-android-app). | [android-arcore.md](android-arcore.md) |
| Android app, 8th Wall | Android phones and tablets | 8th Wall only | the app, built with `VITE_AR_RUNTIME=8thwall` | Built at `9872ccb` on 2026-11-25; Mobile Build's 8th Wall job last ran on `main` at `bd80f58` (run 45330560945); `npm run build:8thwall` in `mobile/` makes it. It installs and starts on an Android 16 emulator. Not run on a device: Checklist E row 12. | [android-8thwall.md](android-8thwall.md) |
| Android app, WebXR only | XREAL Aura (Android XR on its Compute Puck); PICO headsets (PICO OS 5 and 6) | WebXR only: no ARCore session, and no 8th Wall engine in the bundle. Whether the WebView has WebXR is per device: documented on PICO OS 6, not stated for Android XR or PICO OS 5 | the app, built with `VITE_AR_RUNTIME=webxr` | Built at `9872ccb` on 2026-11-25 (`npm run build:webxr` in `mobile/`, then Gradle), a debug APK of about 26 MB with no engine files. Mobile Build's job for it passed on 2026-11-24 at `da82b88` on `feat/xreal-aura-target`, merged as #308 (run 45480257543). An earlier installation on [XREAL Aura](xreal-aura.md#status) lacked WebXR in its WebView. Where the WebView has no WebXR, the device's browser at `/webxr.html` is the capture path to try first. | [android-webxr.md](android-webxr.md); devices: [xreal-aura.md](xreal-aura.md), [pico.md](pico.md) |
| Meta Quest app | Meta Quest 3 and 3S | Native Meta Spatial SDK, Camera2 passthrough | The app (`meta/`) | A Quest 3 paired and uploaded a walk on 2026-12-14. Check [live boxes and mapped planes](meta-quest.md#use-scene-on-quest) on the headset. | [meta-quest.md](meta-quest.md) |
| iOS app | iPhone | ARKit through `ScanAR`, drawn in RealityKit's `ARView`, then 8th Wall | the app (`mobile/`) | Built for a device (development-signed) and for the Simulator at `9872ccb` on 2026-11-25 ([below](#builds-of-9872ccb-2026-11-25)); Mobile Build's Simulator job ran on `main` at `bd80f58` (run 45330560945). Repeat [Checklist D](../testing/DEVICE_TESTING.md#checklist-d--native-arkit-scan-ios-shell) on the candidate device build. | [ios.md](ios.md) |
| Desktop app | Windows, macOS, Linux | none: no capture | the app (`desktop/`) | In code. The macOS app's *Solve on this Mac* has run on a synthetic capture on one Mac, not on a real one. Built by workflows run by hand: Desktop Build passed on `main` after wave 14 for Linux, Windows and macOS (runs 45327841063 and 45330563893). The universal macOS app built at `9872ccb` on 2026-11-25; a test copy with the one web client ran on a Mac on 2026-12-07/08. Sign-in has not run against a real Portal. | [desktop/README.md](../../desktop/README.md) |
| Scan server | Linux and macOS on Apple Silicon; Intel Macs and Windows unverified | none | `server/main.ts` | Runs on Linux: verified on one host. Runs on macOS on Apple Silicon: verified on one Mac (an M2 Max) at `b0771b4` on 2026-12-02, with detection on Ollama, the unit suite, and the Unity iPhone app's calls for one scan on the happy path ([PLATFORM_SUPPORT.md](../operations/PLATFORM_SUPPORT.md#what-was-measured-and-where)). Its GPU tools have not run on a Mac. | [server.md](server.md) |

On 2026-12-07/08 the targets, PICO apart, ran in simulators, emulators and test harnesses, none on a phone or headset:
[DEVICE_TESTING.md](../testing/DEVICE_TESTING.md#simulator-and-emulator-run-2026-12-07-and-2026-12-08).

The browser and Capacitor clients use one contract, `ARProvider` (`src/ar/provider.ts`), so the scanner above
it does not change with the runtime. There are three providers: 8th Wall (`src/ar/eighthwall.ts`),
WebXR (`src/ar/webxr.ts`) and native (`src/ar/native.ts`, ADR 0009). `src/main.ts` picks one when
the page loads: in a browser, WebXR where it has an immersive AR session, with 8th Wall behind it, and
8th Wall otherwise (`webRuntimeOrder` in `src/ar/runtime-select.ts`), but on a PICO WebXR alone; in the phone apps,
native first ([ADR 0009](../adr/0009-native-ar-runtime-beside-8th-wall.md)); in the WebXR-only
build, for XREAL Aura and PICO, WebXR alone.

Planning for the device targets is in wave 13:
[factory/13-device-targets/README.md](../factory/13-device-targets/README.md). XREAL Aura and
PICO are planned in wave 17: [factory/17-xr-device-targets/README.md](../factory/17-xr-device-targets/README.md).

## Depth hardware by target

A device that measures depth is not always one Scan reads depth from. This table says, for each target, what the
devices have and what the code does with it. "LiDAR" is Apple's name for its scanner. The depth on the other targets
comes from other hardware, or from an estimate, through other interfaces, and Scan does not call it LiDAR.

| Target | Depth on its devices | What Scan reads from it |
|---|---|---|
| iOS app, iPhone | A LiDAR Scanner on the Pro models from the iPhone 12 Pro on ([Apple's list](https://support.apple.com/guide/iphone/aside/iphc07537a89/ios), read 2026-12-11). | ARKit's scene depth, as the [LiDAR layer](ios.md#what-it-is): a switch on the start screen, off by default, shown only where `capabilities().lidar` is true. In a build made with `VITE_ENABLE_KEYFRAME_DEPTH=true` depth also goes with each keyframe, and nothing reads it. Built; not run on a device (Checklist D row 24). |
| iOS app, iPad | A LiDAR Scanner on the iPad Pro 11-inch (2nd generation on, M4 and M5 included), 12.9-inch (4th generation on) and 13-inch (M4 and M5) ([Apple's list](https://support.apple.com/guide/ipad/aside/ipad8a95fdc0/ipados), read 2026-12-11). | The same code: the app is universal (`TARGETED_DEVICE_FAMILY = "1,2"`). The plugin asks ARKit what the device supports and does not look at the kind of device, so a LiDAR iPad Pro shows the switch. Seen on a 12.9-inch iPad Pro (5th generation) on 2026-12-30; no scan with it on has been made there. |
| Android app, ARCore | ARCore's Depth API needs no depth sensor: it works depth out from the camera's motion, and uses a sensor's readings where the device has one ([Google](https://developers.google.com/ar/develop/depth)). ARCore says whether a device supports depth, not what measured it. | Depth when the page asks, in ARCore's `AUTOMATIC` mode (`ScanARPlugin.java`). The plugin does not announce `lidar`, and no layer is kept. With `VITE_ENABLE_KEYFRAME_DEPTH=true` depth goes with each keyframe, and nothing reads it. Not run on a device. |
| Web, WebXR | The `depth-sensing` feature, where the browser grants it. | Choose **WebXR depth points** for one walk. Only a granted, CPU-readable depth view can add samples. The survey URL alone collects none. [Checks and limits](../pipelines/webxr-depth.md). |
| Meta Quest app (`meta/`) | The Depth API on the Quest 3 and 3S. Meta's name for it is depth, not LiDAR, and it needs passthrough ([Meta](https://developers.meta.com/vr/documentation/unity/unity-depthapi-overview/), updated 2026-10-07). The Spatial SDK's environment depth has the modes `OFF`, `OCCLUSION` and `TEXTURE_ONLY`, for drawing; the pages read describe a texture for shaders and give no way to read it on the CPU. | None. The app sends no depth, and its consent screen says so. The Unity Quest app, in companion-unity, is the depth source [keyframe-depth.md](../pipelines/keyframe-depth.md) describes. |
| PICO | A depth-sensing (iToF) camera on the PICO 4 Ultra, and none on the PICO 4 and 4 Pro ([pico.md](pico.md)). | None. The PICO build captures poses, not camera frames. |
| XREAL Aura | WebXR depth sensing in Chrome on Android XR (Google), and a depth camera among one puck's camera devices, seen in `dumpsys media.camera` ([xreal-aura.md](xreal-aura.md)). | None. |

A layer like the LiDAR layer for another target is not a port of the iOS code. Each one needs a reader of its own
and a run on the device. The layer's file record names its source (`arkit_scene_depth`), and the start screen and
[PRIVACY.md](../operations/PRIVACY.md) say "LiDAR", so a layer from another source would need its own source name
and its own words. On Android and in WebXR there is also nothing that says whether a reading was measured or
estimated. The code claims in this table are held by `tests/unit/node/wp-docs-depth-targets.test.ts`. Scan Unity
and Scan Mapper are built from other repositories (companion-unity, Companion-Scan-Meta), and this table does not
read them.

## Builds of `9872ccb` (2026-11-25)

On 2026-11-25 every phone, web and desktop target was built and tested on a Mac from `main` at `9872ccb`, for
testing on devices. The Android and iOS builds name a default Scan server (`VITE_API_BASE`). No workflow ran on
that commit: GitHub last built these targets on `main` at `bd80f58` (#292).

| Build | Result |
| --- | --- |
| Gates | `npm run verify`: 9,965 pass, 0 fail, 12 skipped. `npm run test:box` (`api`, `chromium-mock`): 239 pass, with `mock-editor-homes:172` the known failure |
| Web bundle (`npm run build`) | built. The two Safari profiles (`TEST_BOX_PROJECTS=webkit-iphone15,webkit-desktop npm run test:box`) passed 344, skipped 22, failed 0 once their stale tests were fixed the same day |
| Android app, ARCore, 8th Wall and WebXR only (`npm run build:web`, `build:8thwall` or `build:webxr` in `mobile/`, then `./gradlew assembleDebug`) | three debug APKs and an unsigned release APK; `testDebugUnitTest` 19 of 19, the instrumented tests compiled; the release dependency lock unchanged. Each installed and started on an Android 16 emulator, which has no ARCore and no camera pose |
| iOS app (`xcodebuild`, Debug) | a development-signed device build, and a Simulator build that started on an iPhone 17 Pro Simulator. The device build was installed on one iPhone; no checklist row has run on it |
| Desktop app (`npm run build --prefix desktop -- --target universal-apple-darwin --bundles app,dmg`) | a universal app and disk image, ad-hoc signed; `npm run test:native` 7 of 7 and `cargo test --locked` 2 of 2. Not opened on a Mac |

Nothing else built from it has run on a phone or a tablet.

## Builds of the merged tree

Commit `81e437c` is the tree that PR #282 merged into `main` as `e897380`: the two trees are
identical. On 2026-11-23 it was built in two places, and nothing built from it has run on a
device.

| Build | Where | Result |
|---|---|---|
| Web bundle (`npm run build`), for both web targets | locally | built, about 30 MB packed |
| Android app, ARCore (`./gradlew assembleDebug`) | locally | a debug APK, about 41 MB |
| Android app, 8th Wall (the same, with `VITE_AR_RUNTIME=8thwall`) | locally | a debug APK, about 41 MB. Its main web chunk differs from the ARCore build's, and it has the same application id |
| Meta Quest app (`./gradlew testDebugUnitTest assembleDebug` in `meta/`) | locally | 81 JVM unit tests pass; a debug APK, about 101 MB |
| iOS app, Simulator (`xcodebuild`, Debug) | GitHub, the Mobile Build workflow, run 45260987425 | succeeded |
| Android app, ARCore (`./gradlew assembleDebug`, with the dependency-lock checks) | the same run | succeeded |

The local builds ran from a build script that is not in this repository; wave 13's ticket 0002
plans to move it in. The APKs are debug builds for the owner's own devices, and none is
published. No build then ran the Android app's unit tests.

After wave 14 merged (`main` at `8deb264`), the workflows, started by hand, built it again:

| Workflow | Run | Jobs |
|---|---|---|
| Mobile Build | 45327838056 | Android (debug APK, with `testDebugUnitTest` and the instrumented tests compiled), Android 8th Wall (debug APK), iOS (Simulator app): all succeeded |
| Quest Build | 45327834865 | Quest app (108 JVM unit tests and the debug APK): succeeded |
| Subsystem Tests | 45327830988 | 4D capture service and gimbal: succeeded |
| Desktop Build | 45327841063 | Linux, Windows and macOS (universal): succeeded |

Nothing built from it has run on a device. After the integration ticket (#292, `bd80f58`), Mobile Build
(45330560945), Desktop Build (45330563893) and the server workflow (45330557474, then named Deno CI;
Server CI since wave 18) passed again; the server workflow had failed at `8deb264` on
`onnxruntime-node`'s install, which #292 fixed.

## Where the checklists are

- [testing/DEVICE_TESTING.md](../testing/DEVICE_TESTING.md): the per-device checklists (A for
  iPhone Safari, B for Android Chrome WebXR, C for person capture, D for the iOS app, E for the
  Android app), the results matrix, the room-loop benchmark and the remote-controlled Android
  setup.
- [testing/DEVICE_TEST_KIT.md](../testing/DEVICE_TEST_KIT.md): the preflight (`npm run device:preflight`),
  each surface with what was checked on the dev box and what only a device shows, and the steps for
  each device.
- [operations/AR_DEVICE_SUPPORT.md](../operations/AR_DEVICE_SUPPORT.md): which devices ran the live
  scanner, and which runtimes have anchors.
- [XREAL Aura first run](../testing/FIRST_RUN_XREAL_AURA.md), [PICO 4 Pro first run](../testing/FIRST_RUN_PICO_4_PRO.md) and [Quest 3 first run](../testing/FIRST_RUN_QUEST_3.md) cover the headset-specific checks.

## Releases

Before installing, check the actual package and signature. The [Android variants](../../mobile/tests/native-config.test.mjs) now have distinct IDs. An [earlier headset prerelease](android-webxr.md#build) used the phone package ID. Keep the installed app, its unsent scans and its pairing intact if the package or signature differs. Use [the device checklist](../testing/SCAN_CONTROLS.md) and keep a separate [record per build](../change-evidence.md).

The [GitHub pre-release workflow](../../.github/workflows/native-release.yml) packages desktop and Android builds.
For signing and upload options see [Store builds](#store-builds) and [workflow checks](../../tests/unit/node/store_builds.test.ts).
Verify distribution in the relevant console for the exact package and build number.

Each app carries `THIRD-PARTY-NOTICES.txt` (generated from the lockfiles for exactly what that
bundle contains) and `LICENSE.txt`, and shows both under Legal notices. No server address, API
key or secret is built into either app, and no model weights ship in them.

### Building the apps

```bash
npm ci
npm ci --prefix desktop && npm run build --prefix desktop     # this OS's installers
npm ci --prefix mobile && npm run build:web --prefix mobile   # then:
(cd mobile && npx cap sync android) && (cd mobile/android && ./gradlew assembleRelease)
```

Both web builds go through [`scripts/native/build-web.mjs`](../../scripts/native/build-web.mjs),
which builds without the service worker, leaves the engine out of the desktop app's window (the
scanner the desktop app serves to phones carries it), leaves model
weights, test files and the dev pages (`DEV_PAGES`: the two 8th Wall AR diagnostics, the camera
check, the compass bench, the smoke page and the static 404 page) out of both, refuses a `.env` file that sets a `VITE_` variable, and writes
the notices. The Android release build signs from four environment variables or the git-ignored
`mobile/android/keystore.properties` ([mobile/README.md](../../mobile/README.md#publishing)).

### Publishing a pre-release

1. Update the [native version sources](../../scripts/native/check-versions.mjs), including package locks, Quest,
   both iOS configurations and the diagnostics fallback. Increment both Android codes and the iOS build together.
   Run `node scripts/native/check-versions.mjs --tag v0.2.11` with the proposed tag and [rehearse the release](../release/README.md).
2. Dispatch **Native Release** with the tag `v<version>` (for example `v0.2.0`; `v0.1.0` is the
   container pre-release), `publish` on, and `android_signing`: `auto` signs with the release key when the four
   secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`
   and `ANDROID_KEY_PASSWORD` of the environment `android-signing` are set, with a throwaway key made in the job and never stored when
   none of them is, and stops when only some are. The tag must not exist yet, as a release or as
   a git tag: the release makes it on the commit it built, and the workflow stops if it finds
   one, before building and again just before publishing.
3. The workflow builds every installer and the APK, and publishes only when all of them
   succeeded: a GitHub pre-release with the installers, the APK, `LICENSE`,
   `THIRD-PARTY-NOTICES.txt`, `SHA256SUMS.txt` and notes on installing each one.

With `publish` off, the default, the run is a dry run: it builds the same installers and APK, keeps
them as artifacts for 7 days and publishes nothing, and `auto` signs with a throwaway key even when
the release key is set.

The Android job runs in the environment `android-signing` in every run, a dry run too. A run from a
branch the environment does not allow stops there. The
release key signs only a build of `main`: from any other branch, `keystore`, or `auto` with `publish`
on, stops before the APK is built.

The APK it publishes is the default build, native first. Native Release does not build the 8th Wall
APK or the WebXR-only APK; the Mobile Build workflow builds a debug one of each
([android-8thwall.md](android-8thwall.md), [android-webxr.md](android-webxr.md)), and Android
Release (below) builds a release WebXR-only APK.

### Store builds

Each workflow is started by hand, on its own or as part of the
[Release](../../.github/workflows/release.yml) workflow, which runs them all after the tests
([the release guide](../release/README.md#release-in-one-run)). With its `sign` input off, the default, it builds unsigned and
uploads nothing. With `sign` on, on `main` only, it signs with the secrets of a GitHub environment,
and says what it did not sign when one is missing. Create each environment with `main` as its only
deployment branch before adding secrets. None has a required reviewer, so a run of `main` signs and
uploads without waiting for anyone.

| Workflow | Builds | Signs and uploads |
|---|---|---|
| [Desktop Build](../../.github/workflows/desktop-build.yml) | The desktop installers | `sign`, environment `desktop-signing`: Developer ID with notarization on macOS, Azure Artifact Signing on Windows ([desktop/README.md](../../desktop/README.md#signing)) |
| [Android Release](../../.github/workflows/android-release.yml) | The Android app: an app bundle and a release APK for phones, a release WebXR-only APK for headsets | `sign`, environment `android-signing`: the upload key (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`). `upload`: Google Play's internal testing track, as a release the testers get (`release_status` `draft` leaves it for the Play Console), with `PLAY_SERVICE_ACCOUNT_JSON`. Never production |
| [iOS Release](../../.github/workflows/ios-release.yml) | The iOS app: an unsigned archive; signed, an App Store Connect `.ipa` | `sign`, environment `ios-signing`: `APPLE_TEAM_ID`, `IOS_DIST_CERT_P12_BASE64`, `IOS_DIST_CERT_PASSWORD`, `IOS_PROVISIONING_PROFILE_BASE64`. `upload`: App Store Connect (TestFlight) with `APPSTORE_ISSUER_ID`, `APPSTORE_KEY_ID`, `APPSTORE_PRIVATE_KEY`; nothing is submitted for review. `runner` `xcode-27` builds with the iOS 27 SDK, required from April 2027 |
| [Quest Release](../../.github/workflows/quest-release.yml) | The Quest app's release APK, checked as Meta asks | `sign`, environment `quest-release`: `QUEST_KEYSTORE_BASE64`, `QUEST_KEYSTORE_PASSWORD`, variables `QUEST_KEY_ALIAS` and `QUEST_CERT_SHA256`, the release certificate's SHA-256: the job fails without it. Nothing is uploaded to Meta ([meta-quest.md](meta-quest.md#release-build)) |

The Android release builds fail unless the app is at its current version, targets API 36, is not
debuggable, and loads on 16 KB memory pages, which Google Play requires of updates from
2027-02-01.

### Not done yet

Before each release, check the following against the candidate build.

- Match the identifier to the artifact. The [desktop editor](../../desktop/src-tauri/tauri.conf.json) uses `computer.ci.scan.desktop`. The iPhone and default Android apps use `com.companionintelligence.scan`. Check [Android suffixes](../../mobile/tests/native-config.test.mjs) for 8W and WebXR. The [Quest release check](../../tests/unit/node/store_builds.test.ts) expects `com.companionintelligence.scan.quest` and a separate build number.
- Run the [device checks](../testing/SCAN_CONTROLS.md) for each build. Record camera and sign-in results independently.
- Verify desktop signatures and macOS notarization on the actual installers.
- Check each upload, track and review state against the matching store record
  ([mobile/README.md](../../mobile/README.md#publishing)).
