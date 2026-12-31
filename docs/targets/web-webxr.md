# Web, WebXR: Android Chrome and Meta Quest Browser

The same scanner page on a native WebXR `immersive-ar` session instead of the 8th Wall engine.
It is for browsers with WebXR AR, the kind that shows the room through: Chrome on an Android device
with ARCore, and the Meta Quest Browser. Safari on iOS has no WebXR AR, so on an iPhone the page
has to be opened inside a WebXR-enabled iOS browser such as HelloXR.

For a headset, start with [browser sign-in](../../tests/mock-xr-browser-sign-in.spec.ts) and the [immersive panel](../product/SCAN_A_ROOM.md#browser). Check an actual session, changing poses, camera images and the saved result separately. A [tracking-only preview](../../tests/mock-pico-webxr.spec.ts) can show guidance without supplying photos. For **Ask**, rehearse [pointing, holding and voice interruption](../testing/ASK_SPATIAL_REHEARSAL.md) before testing on hardware.

## From scanning to editing

| Capture in AR | Review in VR |
| --- | --- |
| ![Ask, Things, Sync point and Finish and exit on the emulated panel](../images/screens/scan-controls/webxr.png) | ![Chair selected in the headset editor](../images/screens/xr/picked.jpg) |

**Finish & exit** takes the scan to browser review. Check the save receipt before opening the place in the editor. The editor requests a separate VR session. Compare [the two interfaces](../images/screens/xr/README.md) and the [What if floor checks](../images/screens/xr/README.md#check-a-placement) in the emulator, then verify each session type on hardware.

## What it is

- One client for every browser. At `/` the scanner asks
  `navigator.xr.isSessionSupported('immersive-ar')`: where the answer is yes it starts WebXR, with
  8th Wall behind it, and everywhere else it starts [8th Wall](web-8thwall.md)
  (`webRuntimeOrder` in `src/ar/runtime-select.ts`). 8th Wall takes over from WebXR when the
  session does not start, or when a phone grants it no camera picture
  (`src/ar/fallback-provider.ts`). A PICO gets WebXR alone (`pageForcedRuntime`), so refusing
  AR there opens the page that says live tracking is unavailable.
- `?ar=webxr` is WebXR alone, with no hand-over. `?ar=8thwall` is 8th Wall first.
- `/webxr.html` asks `navigator.xr.isSessionSupported('immersive-ar')`. When the answer is yes, it
  forwards to the scanner at `/?ar=webxr`, keeping the rest of the query. With sign-in on and no
  session it stays instead, with **Sign in with QR or code** and **Start WebXR scan** (`detect()`
  in `webxr.html`, `offersSignIn` in `src/ui/xr-account.ts`). When the answer is no, it says
  so and offers the 8th Wall scanner, except on a PICO and in an Android XR browser. On iOS it also offers
  [HelloXR](https://apps.apple.com/us/app/helloxr/id6757726359), a WebXR-enabled iOS browser,
  because Safari has no WebXR AR.
- `/quest.html` is the headset's entry. It makes the same probe, asks for the camera on a tap and
  stops the stream at once (so the prompt is answered before the immersive session, which cannot
  wait for it), then forwards to `/?ar=webxr&xrscene=on`, keeping the query. That is **scene
  mode** (`src/ar/xr-session-features.ts`): nothing is required, and `local-floor`, `hit-test`,
  `anchors`, `plane-detection`, `mesh-detection` and `dom-overlay` are optional, with
  `depth-sensing` under `?xrdepth=on` and `camera-access` under `?xrcam=on`. The planes and meshes
  Quest Browser gives from Space Setup are read every frame into the provider's `sceneGraph`
  (`src/ar/xr-scene.ts`): walls, floor, ceiling, doors and windows as planes, furniture and the
  room mesh as meshes, and each labelled furniture mesh also as a scene object (a volume) with its
  measured box. Detections are placed against them first (`src/spatial/scene-raycast.ts`), and a
  session with no `hit-test` fills the point cloud from them. The [headset panel](../../tests/mock-webxr-session-panel.spec.ts)
  shows the camera state and room coverage. **Things → Add a thing** places a label where the ray meets
  the room. Open **More** for available photo controls, Export, Sync point or Set up room. **Finish & exit**
  opens review before saving. If Home, Back or the device ends the session, the same review opens. The session logs the features it was granted.
- Under `?ar=webxr`, `index.html` does not load the 8th Wall engine at all, and `src/main.ts`
  starts the WebXR provider, `src/ar/webxr.ts`.
- The session is requested in `start()` of `src/ar/webxr.ts`: in phone mode `hit-test` is
  required; `dom-overlay`, `local-floor`, `anchors` and `camera-access` are optional, and
  `document.body` is the overlay root, so the HUD stays visible over the camera. A runtime without
  `local-floor` falls back to a `local` reference space.
- WebXR exposes no SLAM feature points, so the point cloud grows from per-frame hit-test samples.
  Sweep the camera slowly across surfaces: points grow slower than with SLAM, as expected.
- Capture frames are the session's own camera picture where the browser grants `camera-access`
  (`src/ar/webxr-camera-image.ts`): the image it tracks against, with that frame's pose and lens,
  up to 1920 px. Without a session image a phone can fall back to 8th Wall. A WebXR-only session can attempt a separate camera stream whose pixels may have a different pose. Check the scene and camera status independently. On PICO a world-space session without a camera image skips that second request and shows a tracking preview. Other headsets can enter preview when no camera exists. A denied or busy camera requires recovery. [Camera tests](../../tests/unit/node/webxr_camera_image.test.ts) · [Preview tests](../../tests/mock-pico-webxr.spec.ts) · [Provider](../../src/ar/webxr.ts)
- Runtime anchors are asked for, not used yet. When the browser grants `anchors`, the capability
  exists (`src/ar/anchors.ts`), and the build makes no anchor of its own
  ([AR_DEVICE_SUPPORT.md](../operations/AR_DEVICE_SUPPORT.md#what-is-built-and-what-is-not)).
- The 🥽 button in the scanner and the WebXR scanner link in the editor move between the two
  runtimes. In WebXR mode the button links to the 8th Wall scanner (`?ar=8thwall`); in the 8th
  Wall scanner it appears only when `immersive-ar` is supported.
- On a headset, `xr-world.html` is the world editor (`src/viewer/xr-world.ts`; it opens `?world=`
  or `?project=`, else where the newest scan is): enter VR, pinch or pull the trigger to select a
  Thing, then rename, move (hold and drag), undo or finish from the card in the room. A controller can
  also relabel with the thumbstick and move with grip. Each edit is saved as a patch.
  - Each scan's LiDAR and splat layers (`GET /scans/<base>.glb/layers`) are rows under **Scan
    layers**, a switch each, drawn as points under the scan: the splat as its `COLOR_0` fallback
    points, since the page has no splat renderer. In VR, A or X shows or hides every LiDAR layer and
    B or Y every splat; a press buzzes the controller where the browser can, and the status line says
    what it did. A file is fetched the first time its layer is switched on, one at a time, within the
    phone's splat limits, and the points drawn together are held to 200 MiB
    (`src/viewer/xr-scan-layers.ts`, `tests/unit/server/editor_xr_scan_layers.test.ts`). Not yet run
    on a headset.
  - A scan whose GLB carries the LiDAR points the phone recorded has those as its LiDAR row, off at
    first, in place of the server's LiDAR file.

## Status

- **Android Chrome with ARCore: a session start was seen once, and nothing after it.** On
  2026-08-23 an ARCore Android tablet (Galaxy Tab S8 Ultra), driven over MCP from a desk and never
  moved, loaded `/webxr.html` over the Tailscale certificate, passed the support probe, forwarded,
  started an `immersive-ar` session and showed the HUD over it: Checklist B steps 1 and 2.
  Tracking, capture and the calibration decal (B2 steps 1 to 6) need a person carrying the device,
  and are unverified ([DEVICE_TESTING.md](../testing/DEVICE_TESTING.md#results--b2)).
  [AR_DEVICE_SUPPORT.md](../operations/AR_DEVICE_SUPPORT.md) records that session start and
  lists the tablet's tracking and capture as UNVERIFIED.
- **A device without ARCore cannot run it: verified.** On an XREAL Beam Pro, which has no ARCore,
  `isSessionSupported('immersive-ar')` answers true and `requestSession()` then rejects with
  `NotSupportedError`. Nothing in the app can fix that; the device needs Google Play Services for
  AR ([AR_DEVICE_SUPPORT.md](../operations/AR_DEVICE_SUPPORT.md#the-webxr-path-is-dead-and-permanently)).
- **Meta Quest Browser: documented claims only.** WebXR `immersive-ar` (passthrough) and anchors
  are documented, and no row of the runtime-anchor table is verified
  ([AR_DEVICE_SUPPORT.md](../operations/AR_DEVICE_SUPPORT.md#runtime-anchors-where-they-exist-and-what-the-app-does-with-them)).
  The headset editor has ten Playwright tests on the iwer Quest 3 emulator and no run on a Quest
  ([DEVICE_TEST_KIT.md](../testing/DEVICE_TEST_KIT.md#surfaces)).
- **Chrome on XREAL Aura and PICO Browser: documented claims only.** Google documents WebXR
  `immersive-ar` with hit test and anchors for Chrome on Android XR, and PICO documents it, with
  passthrough, hit test, anchors and plane detection, for every web runtime of PICO OS 6. Neither
  has run here ([xreal-aura.md](xreal-aura.md), [pico.md](pico.md)).
- **iOS through HelloXR: no run is recorded.**
- **Build.** The same web bundle as the 8th Wall target built at commit `81e437c`, the tree `main`
  merged as `e897380` (#282) ([Builds of the merged tree](README.md#builds-of-the-merged-tree)).
- **Scene mode (`/quest.html`): in code, not run on a Quest.** The unit tests drive the scene
  reader, the raycast tier, the panel and the entry page with stand-in objects
  (`tests/unit/node/xr_scene.test.ts`, `scene_raycast.test.ts`, `webxr_scene_mode.test.ts`,
  `xr_session_panel_scene.test.ts`, `quest_entry.test.ts`), and `tests/mock-webxr-scene.spec.ts`
  runs scene mode on the iwer Quest 3 emulator with an emulated room
  ([Checklist F](../testing/DEVICE_TESTING.md#checklist-f--meta-quest-3-scene-scanner-webxr-questhtml)).
- **Automated.** `?ar=webxr&mock=webxr` installs the iwer emulation runtime
  (`src/test/webxr-emulation.ts`), and the `mock-webxr-*` and `mock-xr-world` specs run on it in
  headless Chromium. `&mockscene=room` adds a room for scene mode: iwer gives planes and meshes only
  from a synthetic environment module (`@iwer/sem`, not installed here), so the emulation installs a
  stand-in for one.
- **Run of 2026-12-07/08.** On the iwer Quest 3 emulator a scene-mode capture ran and the headset
  editor opened ([the run](../testing/DEVICE_TESTING.md#simulator-and-emulator-run-2026-12-07-and-2026-12-08)).

## Entry points and files

| What | Where |
|---|---|
| WebXR entry | `/webxr.html`, the entry Checklist B uses. It forwards to `/?ar=webxr` |
| Quest entry (scene mode) | `/quest.html`, the entry Checklist F uses. It forwards to `/?ar=webxr&xrscene=on` |
| Direct | `/?ar=webxr`, with any other parameter the scanner reads (`debug`, `project`, `world`, `xrscene`, `xrdepth`, `xrcam`) |
| Headset world editor | `xr-world.html?world=<slug>`, `src/viewer/xr-world.ts` |
| Provider | `src/ar/webxr.ts`; the session features by mode in `src/ar/xr-session-features.ts` |
| Room structure | `src/ar/xr-scene.ts` (WebXR planes and meshes), `src/spatial/scene-raycast.ts` (placing a detection on it) |
| Headset panel | `src/ar/xr-session-panel.ts`, `src/ar/xr-panel-layout.ts` |
| Runtime anchors and frame epochs | `src/ar/anchors.ts`, `src/ar/frame-epoch.ts` |
| Emulation runtime | `src/test/webxr-emulation.ts` (`?mock=webxr`, and `&mockscene=room` for a room) |

## Build

The same web build as the 8th Wall path: `npm start` in development, `npm run build` for the
bundle that [DEPLOY.md](../operations/DEPLOY.md) serves. A device needs nothing installed. The
container serves it over HTTPS on port 8443 ([DEPLOY.md](../operations/DEPLOY.md)), and the
desktop app can serve it to a phone on its network
([desktop/README.md](../../desktop/README.md#scan-with-a-phone-on-this-network)).

## Run

1. On the box: `npm start`, or the systemd units in [DEPLOY.md](../operations/DEPLOY.md).
2. Android: put the device on the tailnet, run `npm run qr -- "/webxr.html"` on the box and scan
   the code. Quest: type `https://<host>:5173/quest.html` into the Quest Browser for scene mode
   (run Space Setup in the room first), or `/webxr.html` for phone mode.
3. The page forwards into the scanner (on `/quest.html`, after **Allow camera and start**). With
   sign-in on and no session `/webxr.html` stays: sign in, or press **Start WebXR scan** to go on
   without signing in. Tap **Scan a room** and grant the camera.

For the headset editor, open `https://<host>:5173/xr-world.html?world=<slug>` in the Quest Browser
and press Enter VR.

## Test

Run `npm run test:webxr:sim` for the [isolated headset browser matrix](../web-simulator-parity.md#webxr). The test command includes an API fixture and never needs a paired device.

On a device:

- [Checklist B](../testing/DEVICE_TESTING.md#checklist-b--android-chrome-webxr) and
  [B2](../testing/DEVICE_TESTING.md#b2--calibration-anchor-decal-webxr-renderer-verification), the
  WebXR renderer and the calibration decal, in DEVICE_TESTING.md. B2 needs an ARCore-backed Android
  device; a Quest is a useful second data point and not required.
- [Procedure 6](../testing/DEVICE_TESTING.md#procedure-6--webxr-runtimes-resets-tracking-loss-and-anchors-dx6)
  (DX6): resets, tracking loss and anchors, on a Chrome ARCore phone and on a Quest. Steps 7 to 13
  wait for WP-17b.
- [Checklist F](../testing/DEVICE_TESTING.md#checklist-f--meta-quest-3-scene-scanner-webxr-questhtml):
  the Quest 3 scene scanner, from `/quest.html`.
- [DEVICE_TEST_KIT.md](../testing/DEVICE_TEST_KIT.md#quest-headset-edit-a-place): the Quest headset
  editor steps.
- Steps 1 and 2 of Checklist B can be driven remotely over MCP
  ([remote-controlled testing](../testing/DEVICE_TESTING.md#remote-controlled-testing-android-remote-control-mcp));
  the steps after them need the device carried through a room.

Without a device: `npm run test:mock` runs the `mock-webxr-*` and `mock-xr-world` specs on the
emulator. `tests/mock-webxr-session-failure.spec.ts` imitates a device that answers true and then
refuses the session.

## Known gaps

- No Android phone has run a scan on it, and nothing has run on a Quest. One Android tablet has.
- Whether the Quest Browser draws the page's overlay inside the session is not confirmed
  (Procedure 6).
- Android Chrome with WebXR now starts on it at `/` (owner decision D11, changed 2026-12-07).
  One tablet has run that path (DEVICE_TESTING.md, 2026-12-08) and no phone: the session's camera
  picture came out upright in landscape, and portrait is unchecked (Checklist B step 7). In a WebXR
  session the live video the editor watches carries no camera picture.
- The companion camera stream and the session can contend for the camera. On a Lume Pad 2
  (ARCore, Chrome 151) the video froze while it still reported data; a capture is refused in that
  case (`src/ar/webxr.ts`).
- The build asks for `anchors` and makes none yet. Of these browsers only the Quest Browser
  documents persistent anchors, as a small device-local cache.
- Scene mode: which features Quest Browser grants, the label strings it reports, whether it gives
  meshes at all, whether `initiateRoomCapture()` ends or hides the session, and whether the
  companion camera stream is the passthrough camera, are not known: Checklist F records each. On a
  headset with no measured camera model the captured frame is posed by the eyes, so the scene tier
  casts from the eyes' field of view with the video's aspect.
- The Android app's WebView has no WebXR AR ([android-arcore.md](android-arcore.md)).
