# PICO

PICO makes standalone VR and MR headsets that run PICO OS, which is built on Android. Two
generations of it matter here:

- **PICO OS 5** runs on the headsets on sale: PICO 4 Ultra, PICO 4 (with 4 Pro and 4 Enterprise)
  and the Neo3 series.
- **PICO OS 6** runs only on PICO Space Pro and on the PICO Emulator. PICO's FAQ, read on
  2026-11-24, says Space Pro launches globally in 2026. Reports say it went on sale in China on
  2026-12-02 ([DarkString](https://darkstring.com/en/articles/pico-space-pro-launch-2026),
  [VRAR Wiki](https://vrarwiki.com/wiki/Pico_Space_Pro)); none read says it is on sale elsewhere.

There are three paths to Scan on PICO. Live image capture on hardware remains unverified.

1. **The [WebXR-only Android build](android-webxr.md).**
   - On PICO OS 6, PICO documents WebXR in the system WebView, with passthrough AR, hit test and
     anchors. There the APK may capture.
   - On PICO OS 5 the pages read do not say whether the WebView has WebXR.
2. **PICO Browser**, opening the server's `/webxr.html`. That is the existing
   [Web, WebXR](web-webxr.md) target, and it needs no build. PICO documents WebXR in its browser
   on both generations.
3. **Scan Unity**, from [companion-unity](https://github.com/companionintelligence/companion-unity)
   (`tools/build.sh scan pico4pro <out>`), for PICO 4 and 4 Pro. By default it is built on the Khronos
   OpenXR plugin with no PICO code; with `COMPANION_PICO_ROUTE=integration` the build installs PICO's
   Integration SDK 3.4.0 for that build only. Neither route reads the camera, so it records poses and no
   camera frames.

Plan: [wave 17](../factory/17-xr-device-targets/README.md).

## The devices and the platform, as PICO's documentation describes them

Read on 2026-11-24. Nothing here was checked on a device. The [sources](#sources) are at the end.

| What | What the documents say |
|---|---|
| PICO OS 5 headsets | PICO 4 Ultra has a Snapdragon XR2 Gen 2, two 32 MP colour passthrough cameras, a depth-sensing (iToF) camera and four tracking cameras. PICO 4, 4 Pro and 4 Enterprise have an XR2, four monochrome fisheye cameras and one RGB camera. Each comes with two 6DoF controllers. |
| PICO OS 6 | Runs only on PICO Space Pro and the PICO Emulator. Older devices stay on PICO OS 5. |
| Android version | No page read gives the Android version or the API level of either OS. |
| Android apps | Existing Android apps run on PICO OS 6 unchanged, in "2D app compatibility mode". PICO's table of app types lists native 2D Android apps. |
| Google Play Services | "PICO OS 6 does not currently integrate GMS components and does not support Google Play Services." The pages read say nothing on this for PICO OS 5. |
| WebXR on PICO OS 6 | PICO OS 6 has three web runtimes on one Chromium (M138): the Web App Runtime, PICO Browser and the WebView. All three can start a WebXR session. The modules listed are the WebXR Device API, Gamepads, Hand Input, Layers, Augmented Reality (passthrough), Plane Detection, Hit Test and Anchors. One note for the current alpha of PICO OS 6: a WebXR session also shows the web window, pending a fix. |
| WebXR on PICO OS 5 | PICO Browser and the WebView use Chromium M125. PICO's PICO 4 Ultra page describes the built-in browser as having WebXR support, with a WebXR MR API and WebXR hand input. No page read says whether the WebView on PICO OS 5 has WebXR. |
| Cameras | Three statements, for three routes. (1) Showing passthrough (Unity OpenXR SDK 1.4.0; Neo3, PICO 4 and PICO 4 Ultra on system 5.7.0 or later): "the app is unable to access any images or videos of users' surroundings". (2) PICO's Camera Pack sample gives a Unity app "passthrough RGB camera access" through PICO's Unity SDK (`com.bytedance.pico.xr`, version 6.2.0, public on GitHub as `Pico-Developer/PICO-Unity-SDK`; namespace `ByteDance.PICO.CameraPack`, component `PXR_CamTextureManager`). Its manifest asks for `android.permission.CAMERA`, and the camera does not start until the headset camera permission is granted. It names its two headsets by codename: `sparrow`, which no page read identifies, and `swan` (Project Swan, now PICO Space Pro); environment depth is `swan` only. It runs on a headset only, not in the Unity editor or a simulator. (3) The Spatial SDK's camera-driven features run in SpatialML (SecureMR), a protected runtime that keeps passthrough imagery and frames inside it. No page read says what a WebView's `getUserMedia`, or an app's Camera2, gets. |
| Input | PICO OS 6: eye tracking, gaze and pinch, hand tracking, PICO controllers and motion trackers, plus keyboards, mice and game controllers. |
| Back | "PICO devices lack a physical back button and system-level navigation hand gestures". So an app must offer Back in its own interface. |
| Developer mode | Settings, then General, then About. Keep clicking Software Version until Developer appears in the left panel, open Developer, and turn on USB Debug. This is from PICO's Unreal Integration SDK 3.4.0 guide. |
| adb | Android Studio lists a connected PICO OS 6 device and installs on it (Spatial SDK 6.2.x quickstart). |
| Emulator | The PICO Emulator runs the full PICO OS 6 image. It runs on Windows, with 8 GB of GPU memory, and on Apple-silicon macOS. |

## Camera frames in PICO's Unity SDKs

Read in the SDKs' sources on 2026-12-07; neither was compiled with Scan or run.

- `com.bytedance.pico.xr` 6.3.2 ([`Pico-Developer/PICO-Unity-SDK`](https://github.com/Pico-Developer/PICO-Unity-SDK)
  at `a4010e7`) has `PXR_CameraImage`, over the `XR_PICO_camera_image` OpenXR extension: the cameras,
  their intrinsics and extrinsics, RGBA frames and each frame's capture time. It has the Camera Pack
  too. Camera access asks for `android.permission.CAMERA` and `com.picovr.permission.SPATIAL_DATA`.
- The PICO Unity Integration SDK 3.4.0 (`Unity.XR.PXR`), which companion-unity's `integration` route
  installs, has `PXR_CameraImage` as well, with spatial mesh and plane detection. What was read does
  not say which headsets give camera images through it.
- companion-unity records that PICO's Unity OpenXR SDK 1.4.0 does not compile on Unity 6000.6.

So a Unity capture on PICO could have camera frames with their intrinsics and pose, which the WebXR
routes may not. That needs a frame source in companion-unity that implements its `IFrameSource`, and,
for PICO Space Pro, the newer SDK, which companion-unity does not install. PICO's licence does not
allow its SDKs to be copied into a repository.

## Why the APK runs WebXR alone on a PICO headset

The headset gets the [WebXR-only Android build](android-webxr.md); that page says what the build
is, how to make it, and what was checked. These are the reasons for it on this device:

- **No ARCore.** Classic ARCore needs Google Play Services for AR, and PICO OS 6 has no Google
  Play Services. The pages read say nothing about ARCore on PICO OS 5.
- **WebXR is PICO's documented runtime for web content.** On PICO OS 6 every web runtime has it,
  the app's WebView included.
- **No 8th Wall.** The engine takes its camera through `getUserMedia`. The routes to camera
  frames that PICO documents are in its [Unity SDKs](#camera-frames-in-picos-unity-sdks), and no
  page says what a WebView's camera stream shows. That is unverified: [first-run check 6](#first-run-on-a-pico-headset-what-to-record) shows it.
- **No PICO libraries or manifest entries.** PICO's native route for PICO OS 6, the PICO Spatial
  SDK, needs `minSdk` and `compileSdk` 35, Kotlin 2.0 or later, and PICO's own versions of
  Jetpack Compose modules. The shell is a Java Capacitor app with `minSdk` 24, so a native PICO
  runtime would be a separate app, as the Quest app is
  ([ticket 0005](../factory/17-xr-device-targets/0005-native-pico-capture.md)).

## The capture path to try first

| Preview without photos | After Finish & exit |
| --- | --- |
| ![Emulated PICO preview with surfaces but no camera images](../images/screens/xr/pico-preview.jpg) | ![Save room sheet in the browser](../images/screens/xr/pico-review.jpg) |

In the [emulated PICO flow](../images/screens/xr/README.md#pico), **Try anyway** preserves the requested world. **Preview** can show tracked planes with no photos. When the session ends, check **Save room** and the final destination. The [browser test](../../tests/mock-pico-webxr.spec.ts) reads the saved GLB and surface counts. Confirm real tracking and camera support separately on the target headset.

- **PICO OS 6:** the APK itself, since its WebView has WebXR, and PICO Browser's `/webxr.html` to
  compare.
- **PICO OS 5:** PICO Browser, at `https://<host>:<port>/webxr.html` on the person's own Scan server.

The [headset entry](../../tests/mock-pico-webxr.spec.ts) requests an `immersive-ar` session in
[scene mode](../../src/ar/xr-session-features.ts). Hit testing, local floor, anchors, scene geometry,
DOM overlay and hand input are optional. Check the features actually granted for that session.

- If PICO Browser supplies a world-space session without camera images, Scan uses a
  [tracking preview](../../tests/unit/node/wp-car-webxr-session.test.ts). It skips the second
  camera prompt. A preview can receive planes if the runtime provides them.
- If you see two sets of controls, choose **Hide XR panel** in the browser window.
  Use **Ask Companion**, **Things** and **Finish** there. The switch hides Scan’s floating
  card and its pointer targets. It leaves the browser window, tracking and 3D tags in place.
  **Show XR panel** or a controller grip squeeze brings the card back in front of you.
  Finish placing a tag or sync point before switching. Each new walk starts with the XR panel.
  If the browser reports that the page is hidden, the XR panel returns.
  The [window and controller tests](../../tests/mock-webxr-ask.spec.ts) cover both paths.
- On a headset, the WebXR viewer pose is the eyes' pose, and the passthrough cameras sit apart
  from the eyes. A keyframe's field of view is read from the first XR view's projection
  (`getCameraFovY` in `src/ar/webxr.ts`), which on a headset is an eye's display, not a camera.
  Both are inferred from the code, not measured.

## Review a room without opening the headset camera

On a PICO 4 Ultra the WebView can report camera permission granted while returning no video stream.
The [dedicated Android WebXR bundle and PICO browser](../../src/shared/pico.ts) offer file imports
in place of Tripod and Film now. A phone opening `?ar=webxr` keeps its regular capture controls.

1. **Try a simulated room** works from Welcome without signing in or giving camera access.
   The sample is synthetic. Use it to inspect controls and export a model.
2. For a protected Hub, choose **Sign in with Companion Account** and approve the displayed code
   on the Portal sign-in page. Select the Hub and choose **Connect**. A server invitation code is a
   separate flow and may require a browser session at the Hub.
3. On the first room screen choose **Other ways to scan**. **Import video** accepts a saved room
   recording. **Import photos** accepts overlapping JPEG, PNG or WebP images. Select at least 20.
   Check the destination and room name before sending. The server needs a reconstruction worker.
4. If the headset has no file picker, import on another device connected to the same Scan account
   and server. Open the saved room on the headset. For live tracking, try **Other ways to scan**
   and follow the headset browser link when available. The browser signs in separately.

[Camera and picker regression tests](../../tests/mock-pico-webxr.spec.ts) cover a generic Android
WebView, PICO browser, camera refusal, cancellation and file selection. The Android system picker
and live room capture still need a physical PICO 4 Ultra check.

## Status

The PICO OS 6.3 emulator launched the signed WebXR package (0.2.2, build 10) on 2026-12-16.
Its embedded WebView declined immersive AR. The headset browser ran the matching WebXR code
with 1,800 tracked poses in 1,800 stereo frames. It supplied no camera images, planes, meshes or
hit tests. This verifies preview and tracking only. Verify capture, alignment and export on a worn
headset using the checks below. See [the Android build status](android-webxr.md#status).

## Rehearse Ask without a headset

### Run the PICO OS 6.3 browser guest

Use a disposable macOS PICO OS 6.3 arm64 AVD with Android 16, PICO Browser and its local debugging socket. Install the repository dependencies, Android platform tools, `pico-cli` and `jq`. Close other PICO guests first. The [guest runner](../../scripts/pico-guest-ask.sh) expects a prepared AVD in `~/.pico/avd` and the emulator in `~/.pico/6.3/emulator`. Configure the rear camera as `virtualscene`, the front camera as `emulated` and `hw.audioInput` as `no` in the disposable profile.

From the repository root, substitute the disposable AVD name for `ScanTest`. The output directory must be new.

```sh
node --test tests/unit/node/pico_guest_runner.test.ts
bash scripts/pico-guest-ask.sh ScanTest "$(mktemp -d)/evidence"
```

The [launcher checks](../../tests/unit/node/pico_guest_runner.test.ts) reject host camera inputs, audio input and an occupied private ADB port. The launcher starts a read-only guest without snapshots, checks the guest process and model and reserves ADB port 26347 for this run. Before PICO Browser opens, it grants that guest browser access to the virtual camera and simulated hands. This avoids a PICO OS permission dialog that can ignore simulated presses. Microphone and eye tracking must remain off.

The [browser rehearsal](../../tests/support/rehearse-pico-guest.mjs) serves the local build to one loopback tab. It handles the two site prompts for room mapping and hands, checks stereo tracking, hides the duplicate XR panel and opens **Ask Companion → Guide rescan**. It checks all three practice steps and stops at **Save preview**. The launcher closes the guest and private server on exit. For a still of Ask, prefix the command with `PICO_GUEST_SCREENSHOT=1`. Screenshot capture can time out under load.

Check `result.json` for the observed controls, session grants, stereo poses and surface counts. Use `before.txt` and `after.txt` to diagnose guest permissions. Camera permission alone cannot establish that WebXR supplies images. The guide can run with tracking alone. This rehearsal does not test Hub answers, physical hand alignment or image reconstruction.

### What to expect

In the December 20 PICO OS 6.3 browser rehearsal the guest reported 4,800 poses in 4,800 stereo frames, with local floor and anchors. No hit tests, camera images, planes or meshes were available. The browser stayed in front of the immersive card even without a DOM overlay. Fullscreen removed the title bar but left the window in place.

Through the guest browser’s accessibility controls we hid the XR panel, opened **Ask Companion**, started **Guide rescan**, restored the panel, hid it again and opened **Finish**. We stopped before saving. This exercised the window controls in an empty preview. It did not verify a controller ray, physical hand input, scene recognition or a completed rescan.

To repeat with simulated inputs, open the local build in a disposable guest.

1. Choose **Scan a room**. Inspect the session features, camera state and pose count. If the browser overlaps the card, choose **Hide XR panel** and check that the duplicate row disappears while poses keep arriving.
2. In a tracking preview with no images, measured surfaces or tags, open **Ask Companion**. **Plan a room scan** drafts a question. Send it to get local planning advice. Find requires a tag.
3. Choose **Guide rescan**. Look toward the floor, select **Next** for the ceiling and **Next** again for the walls. Each tip says **Practice**. Moving the headset alone should never mark an area as scanned.
4. Dismiss the guide. Choose **Show XR panel**, then **Hide XR panel**. Open **Finish** and check for **Save preview** if the walk still contains only a path. Leave the sheet without saving.

In a second guest session the browser reported 3,000 poses in 3,000 stereo frames. The practice guide reached the wall tip, removed **Next** and returned to **Save preview**. The guest supplied no room geometry. The [browser regression](../../tests/mock-webxr-ask.spec.ts) checks the final grid-free sheet and opens the saved preview in an isolated offline store. It requires a camera path in the GLB and no cloud points. The [offline room export test](../../tests/mock-pico-webxr.spec.ts) separately checks a mock room with six planes and two meshes.

Run `node --test tests/unit/node/pico_apartment_ask.test.ts` for three [apartment stories](../../tests/unit/node/pico_apartment_ask.test.ts). Try finding a moving box that has no tag, counting the media console and reaching the last group on page four. The dining chairs share one mesh group. You can find the group locally, but its name does not establish a chair count.

To use the actual apartment export, set `resources` to the PICO emulator’s `emulator/resources` directory and run these commands from the repository root.

```sh
(
  set -eu
  work=$(mktemp -d)
  mkdir "$work/rooms"
  node scripts/prepare-simulator-room.mjs pico "$resources" "$work/rooms/apartment.room.json"
  SIMULATION_ROOM_DIR="$work/rooms" SIMULATION_ROOM_REPORT="$work/report" node scripts/test-simulation.mjs
  set -- "$work"/report/pico_*.json
  SCAN_PICO_APARTMENT="$1" node --test tests/unit/node/pico_apartment_ask.test.ts
)
```

[The host renderer](../../scripts/test-room-import.mjs) checks the mesh and tags in the GLB and JSON export. These checks use local data and simulated controls. They do not start PICO OS or verify passthrough, tracking or hand input on a headset.

## Run

1. Turn on developer mode, as in [the table above](#the-devices-and-the-platform-as-picos-documentation-describes-them).
2. Connect the headset to the computer with a USB cable, and allow USB debugging when the headset
   asks. A device that `adb devices` lists as `unauthorized` is waiting for that answer.
3. `adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk`, built as on
   [android-webxr.md](android-webxr.md#build).
4. Open **Scan WebXR**. [Connect your server](../../mobile/README.md#server-address) and check the account before capture. Record the [tracking preview and browser attempt](../../tests/mock-pico-webxr.spec.ts) separately.

## First run on a PICO headset: what to record

[FIRST_RUN_PICO_4_PRO.md](../testing/FIRST_RUN_PICO_4_PRO.md) runs this list on a PICO 4 Pro, with the commands. This
list is what the first run should write down,
with the date, the device and its PICO OS version, back into [Status](#status) and into
[AR_DEVICE_SUPPORT.md](../operations/AR_DEVICE_SUPPORT.md). The answers decide
[ticket 0005](../factory/17-xr-device-targets/0005-native-pico-capture.md).

1. **The platform.** Record what no page gives:
   - the PICO OS version (Settings, General, About);
   - `adb shell getprop ro.build.version.release`, `ro.build.version.sdk` and `ro.product.model`;
   - `adb shell pm list features`, all of it.
2. **The window.**
   - How does the APK open, and are the controls accessible in both wide and narrow panels?
   - Do the controller's ray and a pinch act as taps?
   - The headset has no Back button: can every screen of Scan be left from Scan's own controls?
3. **Sign-in.** The shell signs in through a browser sheet and comes back on
   `com.companionintelligence.scan.webxr://auth` for Scan WebXR (see `ExampleInstrumentedTest.onlyThisVariantsSignInReturnOpensTheApp`). Does the sheet open, in which browser, and does the
   return reach the app?
4. **WebXR in the WebView.** Open `chrome://inspect` on the computer: the debug build's WebView is
   inspectable. In its console, record:
   - `navigator.xr`, and `await navigator.xr?.isSessionSupported('immersive-ar')`;
   - `await Capacitor.Plugins.ScanAR.capabilities()`;
   - the start screen's line.
5. **A scan in the APK, where the WebView has WebXR.** Record:
   - whether the `immersive-ar` session starts with passthrough;
   - which features it was granted (the console's `[webxr]` lines);
   - whether the scanner's page is visible during the session;
   - whether the web window shows at the same time (PICO's alpha note).
6. **The cameras.**
   - In the WebView console, after allowing the camera:
     `(await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput')`.
   - Then note whether a scan captures frames, and what they show.
   - `adb shell dumpsys media.camera`: each camera's id, facing and sizes.
7. **PICO Browser.** Open `/webxr.html`, as [above](#the-capture-path-to-try-first). Run checks 5
   and 6 there, and say how they differ from the APK.
8. **Location.** Does the Places map get a fix, and how accurate is it?

## Set up PICO CLI (native PICO projects only)

Read on 2026-12-13. The guide's commands were not run here.

This repository's PICO target is WebXR only. PICO CLI is for a native PICO Spatial or PICO Unity project, and this repository does not contain one, so do not configure this repository as a PICO project. Its Unity project, [`unity/aura-scanner`](../../unity/aura-scanner/README.md), is the Aura client, and it is not a PICO project either. Do not point PICO CLI at it: its `ProjectSettings/ProjectVersion.txt` makes the guide's detection suggest the Unity target.

**Prerequisites:** Node.js 20 or later, npm and Git.

Each of these needs the owner's explicit approval before it runs:

- **Install:** `npm install -g @picoxr/pico-cli`.
- **Setup:** `pico-cli setup`. It installs PICO's general plugin for each Agent tool the owner chooses, registers PICO's user-level MCP servers, and installs a Java runtime, PICO's knowledge data and the Unity CLI.
- **Project configure:** `pico-cli project configure`. It installs a PICO Spatial or PICO Unity plugin into a project.
- **Doctor with `--fix`:** `pico-cli doctor --fix`. It repairs findings, and may download or install software.

`pico-cli doctor` without `--fix` is read-only.

The official guide, [PICO CLI Installation and Setup Guide](https://developer.picoxr.com/document/pico-cli-installation-guide.md), is written for AI agents. It is linked here rather than copied. The CLI's own `--help` output is the final authority: where the guide and `pico-cli <command> --help` differ, follow the help.

Do not hand-copy PICO's Skills, MCP entries or hooks into any directory. The CLI manages them, and a step that fails is reported, not reproduced by hand.

## Known gaps

- **PICO OS 5's WebView:** no page read says whether it has WebXR. Until check 4 runs, the APK
  should be expected not to capture there.
- **Camera frames:** PICO documents them for apps only through [its Unity SDKs](#camera-frames-in-picos-unity-sdks).
  In the APK or the browser a capture may get poses and hit tests and no images.
- **A native capture app** for PICO would be a separate app, like `meta/` for Quest
  ([ticket 0005](../factory/17-xr-device-targets/0005-native-pico-capture.md)). The documented
  routes to frames are in Unity, so it would not share code with the Kotlin Quest app.
- **Hardware verification** remains open for the revised APK, including the Android file picker and live camera images on PICO 4 Ultra.
- **The build's own gaps** (the ARCore notice, the portrait lock, the store's implied features, the
  provisional identifiers) are on [android-webxr.md](android-webxr.md#known-gaps).

## Sources

Read on 2026-11-24, at `developer.picoxr.com`:

- [Developer documentation](https://developer.picoxr.com/document/)
- [PICO devices](https://developer.picoxr.com/document/discover/xr-devices/)
- [Spatial app types](https://developer.picoxr.com/document/discover/spatial-app-types/)
- [PICO Space Pro and PICO OS 6 FAQ](https://developer.picoxr.com/document/discover/faqs-for-project-swan-and-pico-os-6/)
- [Web platform on PICO OS](https://developer.picoxr.com/document/web/), [Web API](https://developer.picoxr.com/document/web/web-api) and [WebXR API](https://developer.picoxr.com/document/web/webxr)
- Spatial SDK 6.2.x: [overview](https://developer.picoxr.com/document/spatial-sdk/), [Port Android apps](https://developer.picoxr.com/document/spatial-sdk/port-android-apps/), [Create and run a spatial project](https://developer.picoxr.com/document/spatial-sdk/create-your-first-spatial-app/)
- [Test and preview](https://developer.picoxr.com/document/unreal/test-and-build/?v=3.4.0) (developer mode; Unreal Integration SDK 3.4.0)
- [SpatialML: privacy and data boundaries](https://developer.picoxr.com/document/pico-unity-spatialml/concepts-privacy-and-data-boundaries/?v=6.2.x)
- [PICO 4 Ultra](https://developer.picoxr.com/pico4-ultra/)
- [Passthrough](https://developer.picoxr.com/document/unity-openxr/passthrough/) (PICO Unity OpenXR SDK 1.4.0)

And PICO's [Camera Pack sample](https://github.com/Pico-Developer/PICO-Unity-SDK-Samples-CameraPack)
(MIT; its README, `docs/pico-camera-pack-sample.md`, its Android manifest and its `Packages/manifest.json`, last pushed 2026-11-14).

Read on 2026-12-07 and 2026-12-08: [PICO's Unity SDK](https://github.com/Pico-Developer/PICO-Unity-SDK),
its [Integration SDK](https://github.com/Pico-Developer/PICO-Unity-Integration-SDK), and the two reports
linked at the top.
