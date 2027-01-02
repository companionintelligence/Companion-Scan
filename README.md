<p align="center">
  <img src="https://raw.githubusercontent.com/companionintelligence/Companion-Scan/main/docs/images/builds/scan.png" width="96" height="96" alt="Companion Scan icon">
</p>

<h1 align="center">Companion Scan</h1>

<p align="center"><strong>Companion Scan turns AR captures and uploaded media into a private, structured record of a Place.</strong></p>

[![release](https://img.shields.io/badge/GitHub-releases-0a6358?style=flat-square)](https://github.com/companionintelligence/Companion-Scan/releases)
[![platform](https://img.shields.io/badge/platform-WebXR%20%C2%B7%20iOS%20%C2%B7%20Android-0a6358?style=flat-square)](https://github.com/companionintelligence/Companion-Scan)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-0a6358?style=flat-square)](LICENSE)
[![Discord](https://img.shields.io/badge/chat-Discord-5865F2?style=flat-square&logo=discord&logoColor=white)](https://discord.com/invite/yQp9hwpzAa)

<p align="center"><a href="docs/product/SCAN_A_ROOM.md">Scan a room</a> · <a href="docs/pipelines/phone-gpu.md">Pair a GPU computer</a> · <a href="docs/pipelines/trained-phone-room.md">Train from photos</a> · <a href="docs/README.md">Documentation</a> · <a href="docs/SIMULATION.md">Simulation</a> · <a href="#builds">Builds</a> · <a href="#device-targets">Device targets</a> · <a href="#screens">Screens</a> · <a href="#quick-setup">Get started</a> · <a href="#license">License</a> · <a href="https://docs.ci.computer/docs/reference/open-source-systems">Systems map</a></p>

<p align="center">
  <a href="https://docs.ci.computer/docs/spatial-scan"><img src="https://img.shields.io/badge/Companion%20Scan%20docs-Companion%20Scan%20docs-0a6358?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Companion Scan docs" height="30"></a>
</p>

Open a **Place**, scan a room and check the things the scanner found. Ask Companion can help you find a tagged object during a walk. Later, open the same Place in the editor to check an answer against the saved evidence. [Follow a room walk](docs/product/SCAN_A_ROOM.md) or [rehearse 22 conversations](docs/product/SCANNER_REHEARSALS.md).

**“How many screens go back on the middle desk?”** Start with the saved walk from before the move. Ask which `monitor` tags might repeat, then check the desk in a photo. [Choose an assistant and a sharing scope](docs/operations/AGENT_MCP.md#choose-a-connection) before sharing the room. A tag marks a sighting. It cannot establish a physical count. [Inventory checks](tests/unit/server/account_tools.test.ts)

<p align="center"><a href="docs/images/screens/current/README.md"><img src="docs/images/screens/current/evidence.png" width="840" alt="Companion Scan Editor with the Living room selected, tagged furniture in the 3D view and a desk and lamp cited in Ask Companion"></a></p>

### What one walk gives you

1. **A map of your home.** Each saved room is drawn as a floor plan with its walls, doors, windows and larger furniture, where the phone measured them. On an iPhone or iPad with LiDAR, Apple's RoomPlan adds them as the [last step](docs/targets/ios.md).
2. **A 3D model, then a photo-real one.** After a walk with eight or more photos for 3D, a server with the [tools installed](#splat-training-backends) builds both by itself, once nobody has scanned for five minutes. It first [corrects where each photo was taken](docs/pipelines/pose-refine.md). [What runs, and how to turn it off](docs/operations/SCAN_COMPUTE.md)
3. **Something your AI can read.** After the first saved scan, one yes sends the Place's scans and floor plan to [Companion Memory](docs/operations/PRIVACY.md), so you can ask about your home. Nothing goes there unless you ask for it.

| To get started | Open |
| --- | --- |
| Try it without a headset | [Local setup](#quick-setup) · [Simulation](docs/SIMULATION.md) · [Screens by device](docs/product/DEVICE_PARITY.md) · [Editor tour](docs/images/screens/editor/README.md) |
| Document a single detail | [Quick capture and return visits](docs/pipelines/field-observations.md) · [Browser checks](tests/mock-quick-capture.spec.ts) |
| Revise a measured plan | [Wall views and Pascal Editor](docs/pipelines/pascal-editor.md) · [Verify the local handoff](tests/support/check-pascal-scene.py) |
| Choose a client | [Builds](#builds) · [Target capabilities](docs/targets/README.md) · [Sign in another device](#companion-account-sign-in) |
| Check a count | [Compare live sightings](docs/operations/SCENE_COMPANION.md#compare-live-counts) · [Plan a kit](docs/operations/SCENE_COMPANION.md#plan-a-kit-from-sightings) · [Practice on a saved walk](docs/operations/AGENT_MCP.md#rehearse-an-inventory-handoff) |
| Ask about saved visits | [Connect ChatGPT to Companion Scan Library](docs/operations/SCAN_LIBRARY.md) · [Compare a kitchen, office, garden or café](docs/operations/SCAN_LIBRARY.md#try-a-real-question) · [Check the answer](docs/testing/SCAN_LIBRARY.md) |
| Limit what an assistant can read | [One Place for Claude Code, Hermes, OpenClaw or OpenCode](docs/operations/AGENT_MCP.md#connect-a-private-place) · [Object types only in ChatGPT](docs/operations/CHATGPT_BRIDGE.md) · [Selected walks and photos](docs/operations/SCAN_EVIDENCE.md) |
| Test a device | [Capture and recovery checklist](docs/testing/SCAN_CONTROLS.md) · [Ask and camera evidence](docs/testing/ASK_SPATIAL_REHEARSAL.md) · [Record a result](docs/change-evidence.md) |
| Test the next release | [0.2.11 build 45](docs/release/README.md) · [Location during a walk](docs/release/location-behavior.md) · [Load tests](docs/release/device-load.md) · [Campaign and short films](docs/release/marketing.md) |
| Plan a change | [Product model](docs/product/PLACE_SCAN_DESIGN.md) · [Architecture](docs/architecture.md) · [Release gates](docs/roadmap.md#release-gates) |


---

## Builds

**Candidate 0.2.11** uses build 45 for iPhone, Android, WebXR and Quest. [0.2.10](https://github.com/companionintelligence/Companion-Scan/releases/tag/v0.2.10) is out as a GitHub pre-release for desktop and Android. The [release guide](docs/release/README.md) separates store packages from compatibility builds and lists the checks needed for each. For a quick checkout check, run `node scripts/release/rehearse.mjs --check` using [.node-version](.node-version). [Version tests](tests/unit/node/native_release.test.ts) · [Release checks](tests/unit/node/release_rehearsal.test.ts)

The iPhone app and the Android ARCore app are named **Companion Scan**, as the app's own help says. Every other
build is named **Scan** plus what sets it apart from the other builds on the same device, and the desktop app is
**Companion Scan Editor**. The device in your hand already says which platform you are on, so the name leaves that
out and this table adds it. See [store listing copy](docs/release/store-copy.md) for the names used in each store. The iPhone app and the
Android ARCore app wear the room alone, and every other app adds a badge to it
(`scripts/icon-source/badges.mjs`). `npm run gen-icons` draws this repository's icons, and
`node scripts/generate-icons.mjs others <dir>` the copies kept in companion-unity and
Companion-Scan-Meta.

| Icon | Name | Runs on | How it captures | Build | Docs |
|---|---|---|---|---|---|
| <img src="docs/images/builds/scan.png" width="44" alt="Companion Scan icon"> | **Companion Scan** for iPhone | iPhone | ARKit | `npm run build` in `mobile/`, then Xcode | [ios.md](docs/targets/ios.md) |
| <img src="docs/images/builds/scan.png" width="44" alt="Companion Scan icon"> | **Companion Scan** for Android | Android phones and tablets | ARCore first | `npm run build` in `mobile/`, then `./gradlew assembleDebug` in `mobile/android/` | [android-arcore.md](docs/targets/android-arcore.md) |
| <img src="docs/images/builds/8thwall.png" width="44" alt="Scan 8W icon"> | **Scan 8W** | Android 7 or later, old phones without ARCore included | 8th Wall, never ARCore | `npm run build:8thwall` in `mobile/`, then Gradle | [android-8thwall.md](docs/targets/android-8thwall.md) |
| <img src="docs/images/builds/webxr.png" width="44" alt="Scan WebXR icon"> | **Scan WebXR** | XREAL Aura, PICO | WebXR only | `npm run build:webxr` in `mobile/`, then Gradle | [android-webxr.md](docs/targets/android-webxr.md) |
| <img src="docs/images/builds/unity.png" width="44" alt="Scan Unity icon"> | **Scan Unity** for iPhone and iPad | iPhone, iPad | ARKit | `tools/build.sh scan ios <out>`, then `tools/xcode-build.sh` in companion-unity | [companion-unity](https://github.com/companionintelligence/companion-unity/blob/main/Assets/Apps/Scan/README.md) |
| <img src="docs/images/builds/unity.png" width="44" alt="Scan Unity icon"> | **Scan Unity** for Android | Android phones and tablets | ARCore | `tools/build.sh scan android <out>` in companion-unity | [companion-unity](https://github.com/companionintelligence/companion-unity/blob/main/Assets/Apps/Scan/README.md) |
| <img src="docs/images/builds/unity.png" width="44" alt="Scan Unity icon"> | **Scan Unity** for Quest | Quest 3 | OpenXR and the passthrough camera | `tools/build.sh scan quest3 <out>` in companion-unity | [companion-unity](https://github.com/companionintelligence/companion-unity/blob/main/Assets/Apps/Scan/README.md) |
| <img src="docs/images/builds/unity.png" width="44" alt="Scan Unity icon"> | **Scan Unity** for Aura | XREAL Aura | OpenXR | `tools/build.sh scan aura <out>` in companion-unity | [companion-unity](https://github.com/companionintelligence/companion-unity/blob/main/Assets/Apps/Scan/README.md) |
| <img src="docs/images/builds/unity.png" width="44" alt="Scan Unity icon"> | **Scan Unity** for PICO | PICO 4, PICO 4 Pro | Poses only, no camera frames | `tools/build.sh scan pico4pro <out>` in companion-unity | [companion-unity](https://github.com/companionintelligence/companion-unity/blob/main/Assets/Apps/Scan/README.md) |
| <img src="docs/images/builds/quest.png" width="44" alt="Scan for Quest icon"> | **Scan for Quest** | Quest 3, 3S | Native, on the Meta Spatial SDK | `./gradlew assembleDebug` in `meta/` | [meta-quest.md](docs/targets/meta-quest.md) |
| <img src="docs/images/builds/mapper.png" width="44" alt="Scan Mapper icon"> | **Scan Mapper** | Quest 3 | A WebXR page in an app wrapper | `quest/build.sh <out>` in Companion-Scan-Meta, after the site is deployed | [Companion-Scan-Meta](https://github.com/companionintelligence/Companion-Scan-Meta#readme) |
| <img src="docs/images/builds/web.png" width="44" alt="Scan Web icon"> | **Scan Web** | Phone and headset browsers | WebXR where the browser has AR passthrough, else 8th Wall | `npm run build` | [web-8thwall.md](docs/targets/web-8thwall.md), [web-webxr.md](docs/targets/web-webxr.md) |
| <img src="docs/images/builds/editor.png" width="44" alt="Companion Scan Editor icon"> | **Companion Scan Editor** | Windows, macOS, Linux | Does not capture; serves Scan Web to phones | `npm run build` in `desktop/` | [desktop/README.md](desktop/README.md) |
| <img src="docs/images/builds/sessions.png" width="44" alt="Scan Sessions icon"> | **Scan Sessions** | macOS | Does not capture: shows sessions | `tools/build.sh scan macos <out>` in companion-unity | [companion-unity](https://github.com/companionintelligence/companion-unity/blob/main/Assets/Apps/Scan/README.md) |
| <img src="docs/images/builds/probe.png" width="44" alt="Scan Probe icon"> | **Scan Probe** | XREAL Aura | A diagnostic recording, uploads nothing | `./gradlew :probe:assembleDebug` in `android-xr/` | [android-xr/README.md](android-xr/README.md) |
|  | **Scan Server** | Linux, Apple silicon Macs | Receives the scans; the container serves Scan Web over HTTPS | `Dockerfile`, or `npm run server` | [server.md](docs/targets/server.md) |

The Android app builds have separate package IDs: Companion Scan is `com.companionintelligence.scan`,
Scan 8W is `com.companionintelligence.scan.eighthwall` and Scan WebXR is
`com.companionintelligence.scan.webxr`. Their separate IDs allow side-by-side installation
(`mobile/tests/native-config.test.mjs`), though that has not been checked on hardware. PICO Space Pro
has no build of its own yet: reading its camera needs PICO's new Unity SDK, which companion-unity does
not install. The PICO build has not run on a headset. What each target has run on hardware is
[below](#device-targets).

---

## Device targets

Each target has a page under [docs/targets/](docs/targets/README.md): what it is, what has run on a
device and what has not, its entry points and files, and how to build, run and test it. A result
counts as verified only when someone ran it on the hardware and read the output back.

| Target | Evidence and next check | Page |
|---|---|---|
| **Web, 8th Wall**: iPhone and iPad Safari | Use the Safari browser path and test camera access on the intended device. A Playwright profile covers layout only. | [web-8thwall.md](docs/targets/web-8thwall.md) |
| **Web, WebXR**: Android Chrome with ARCore, Meta Quest Browser | Check for an immersive session and available tracking before starting. Test camera access separately. | [web-webxr.md](docs/targets/web-webxr.md) |
| **Android app, ARCore**: the Capacitor shell with `ScanAR`, native first, then 8th Wall, then WebXR | The [Galaxy Z Fold7 run](docs/targets/android-arcore.md#status) covered scanning, alignment and saving on 2026-12-15 and 16. Repeat tracking, finish and reopen on the exact build being released. | [android-arcore.md](docs/targets/android-arcore.md) |
| **Android app, 8th Wall**: the same shell built with `VITE_AR_RUNTIME=8thwall` | Optional variant built with `npm run build:8thwall` in `mobile/`. Earlier Android emulator evidence is in the target guide. Repeat camera and tracking checks on hardware. | [android-8thwall.md](docs/targets/android-8thwall.md) |
| **Android app, WebXR only**: the same shell built with `VITE_AR_RUNTIME=webxr`, for XREAL Aura and PICO | Signed WebXR QA build with 49 JVM tests passed. Confirm the runtime exposes WebXR. On the previously tested XREAL Aura the WebView did not. Check the headset browser and manual path separately. | [android-webxr.md](docs/targets/android-webxr.md) |
| **Meta Quest app** on the Meta Spatial SDK (`meta/`) | A Quest 3 paired and uploaded a walk on 2026-12-14. Verify the new wrist panel, live tags, room planes and saved sync points in passthrough. | [meta-quest.md](docs/targets/meta-quest.md) |
| **iOS app**: the Capacitor shell with ARKit through `ScanAR` | One app for iPhone and iPad. The simulator exercises UI and recovery with synthetic poses. Check real ARKit tracking and final save on both. On an iPad also walk with it on its side and with the app in a window. | [ios.md](docs/targets/ios.md) |
| **Desktop app**: the editor and viewer, for Windows, macOS and Linux | Viewer and editor. The shell can serve a scanner to phones. Check installation, server connection and reopening a room on each OS. On Apple silicon, test *Solve on this Mac* separately. | [desktop/README.md](desktop/README.md) |

What simulators, emulators and test harnesses showed on 2026-12-07/08, for these and for the Unity, Mapper and
Probe builds, is in [DEVICE_TESTING.md](docs/testing/DEVICE_TESTING.md#simulator-and-emulator-run-2026-12-07-and-2026-12-08).

Check the [build and distribution paths](docs/targets/README.md#releases) and [candidate scope](docs/roadmap.md#release-gates) before installing. Verify the package, signature and version against the intended channel. Record the upload, availability to testers, review and public release separately. [Release evidence](docs/change-evidence.md)

### Names on each surface

The apps carry the names under [Builds](#builds). Other surfaces still say something else. This is
what each one shows, read from the file that sets it. `tests/unit/node/wp-surface-names.test.ts`
holds each row this repository sets to its file.

| Surface | Shows | Set in |
|---|---|---|
| iOS app, home screen | Companion Scan | `CFBundleDisplayName` in `mobile/ios/App/App/Info.plist` |
| Android app, launcher | Companion Scan | `app_name` and `title_activity_main` in `mobile/android/app/src/main/res/values/strings.xml` |
| Android app, 8th Wall build, launcher | Scan 8W | `app_name` and `title_activity_main` in `mobile/android/app/src/runtime-8thwall/res/values/strings.xml` |
| Android app, WebXR-only build, launcher | Scan WebXR | `app_name` and `title_activity_main` in `mobile/android/app/src/runtime-webxr/res/values/strings.xml` |
| Meta Quest app, launcher | Scan for Quest | `android:label` in `meta/app/src/main/AndroidManifest.xml` |
| Android XR probe, launcher | Scan Probe | `android:label` in `android-xr/probe/src/main/AndroidManifest.xml` |
| Desktop app, app name and window title | Companion Scan Editor | `productName` and the window's `title` in `desktop/src-tauri/tauri.conf.json` |
| Web app, browser tab | Companion Scan: capture a 3D map of a room | `<title>` in `index.html` |
| Web app, installed from the browser | Scan Web | `name` and `short_name` in `public/manifest.json`; `apple-mobile-web-app-title` in `index.html`, `scanner.html`, `viewer.html` and `webxr.html` |
| Home, in the browser and the phone apps | Companion Scan | the name a screen reader gives the top bar's app icon, in `src/ui/fp/topbar.ts` |
| Editor, browser tab | Companion Scan Editor | `<title>` in `viewer.html`; `src/viewer/viewer.ts` puts the Place's name in front |
| Product video | Companion Scan | `app.name` in `video/storyboard.json`; the film has no title card, so a caption says it |
| Unity Scan app, home screen | Scan Unity; Scan Sessions on a Mac | companion-unity's build (`Assets/Build/Editor/BuildProfile.cs`); its `ProjectSettings.asset` says `Companion` between builds |
| This repository | Companion-Scan | GitHub, which still redirects links that use the repository's earlier name |

What the editor's tab should say is the owners' decision
(X-02 of the 2026-12-02 iOS review). The package names, the glTF `generator` tag and the public site's
Cloudflare project still say `ci-spatial`, after the repository's
earlier name, and the gimbal subsystem's backend still reads `CI_SPATIAL_URL`;
[foundation-updates/0011](docs/factory/foundation-updates/0011-name-ci-spatial.md) records that
choice for the web package, the tag and the `User-Agent`. They are identifiers rather than names the
apps show, so they keep their values unless the owners decide to migrate them.

## Common server

Every target talks to one Scan server. The phone and desktop apps have none of their own: each is
pointed at the person's own server by its https address. The server is a Node 26 API
(`node server/main.ts`, `:8000`) behind Vite (`:5173`, HTTPS).

The server stores Places, scans and capture sessions. The [job queue](tests/unit/server/world_job_pump.test.ts) schedules scan optimization and optional reconstruction work. [Splat training](#splat-training-backends) can use Brush, Spirula Studio or SplatKit. [Object detection](#inference) uses the engine selected by `INFERENCE_MODE`. Enable [Companion Account](#companion-account-sign-in) with `PORTAL_OIDC_ENABLED`.

Check [server setup and status](docs/targets/server.md), [configuration](#server-settings-and-sign-in), the [API](#server-api) and [inference options](#inference).

---

## Quick setup

The web app and its server, on one machine:

```bash
git clone https://github.com/companionintelligence/Companion-Scan.git
cd Companion-Scan
export ONNXRUNTIME_NODE_INSTALL_CUDA=skip   # onnxruntime-node's CUDA download answers 404
npm ci             # not `npm install` — an in-place install has corrupted this tree before;
                   # the symptom is a phantom Playwright "two different versions" error
ALLOW_DEV_ORIGINS=1 npm start   # localhost development, API :8000 and HTTPS :5173
```

It needs Node 26 (see [Requirements](#requirements)). `npm start` uses `concurrently` to run the
API server on `:8000` (`npm run server`, which is `node server/main.ts`) and the Vite dev server
on `:5173` with HTTPS (`npm run dev`).

Then open `https://localhost:5173` (accept the self-signed cert warning, or run
`tailscale cert <your-machine>.<tailnet>.ts.net` first and restart — see `vite.config.ts` for how
it picks that up automatically). The server admits a page on `localhost` only when it runs with
`ALLOW_DEV_ORIGINS=1` (`server/origin.ts`); without it the editor's live-update socket (`/events`)
is refused there, so use `ALLOW_DEV_ORIGINS=1 npm start` on a dev machine. A page on your tailnet
address needs no flag. Point a phone at the same URL over Tailscale to scan for real;
`npm run qr` prints a scannable link.

A phone browser opens the camera only over HTTPS. For trusted HTTPS on every device, phones use
the [Tailscale](https://tailscale.com) address and its `tailscale cert` certificate. Vite finds the
host name at startup: the `TAILSCALE_HOSTNAME` env var, then
`tailscale status --json`, then a `<hostname>.ts.net.crt` file in the repo root. Set
`TAILSCALE_HOSTNAME` explicitly only if detection picks the wrong name (see `.env.example` for all
configuration knobs).

Key routes, on `https://<host>:5173`:

- Scanner / uploader, to scan or upload content from a Place: `/?project=default`
- Companion Scan Editor, on a computer: `/editor?world=default`
- WebXR scanner: `/webxr.html`
- Sign in another device by QR on a server with sign-in enabled at `/pair.html`

**Server vision models.** The native Quest app includes its own photo detector. For the server’s default `ollama` mode, install
[Ollama](https://ollama.com), then run `npm run setup:models` to see the recommended vision models
and pull the ones you want. Only for `INFERENCE_MODE=onnx`, download the ONNX model (2.2 GB):

```bash
python3 download_models.py
```

This downloads `LiquidAI/LFM2.5-VL-1.6B-ONNX` into `public/models/LiquidAI/LFM2.5-VL-1.6B-ONNX/`.

**Plus the gimbal-driven capture subsystem** ([`subsystems/osmo-ble/`](subsystems/osmo-ble/),
full details in [docs/operations/GIMBAL_INTEGRATION.md](docs/operations/GIMBAL_INTEGRATION.md)) — controls a DJI Osmo
Mobile 6 over Bluetooth for automated pan/tilt capture sweeps:

```bash
cd subsystems/osmo-ble
npm install
npm run backend    # must run in a real terminal — macOS Bluetooth permission can't be scripted
```

The `osmo-gimbal` MCP server is already registered in this repo's [`.mcp.json`](.mcp.json) —
Claude Code picks it up automatically once the backend above is running.

**Next.** For persistent serving from a Linux box (systemd units, GPU inference, cert renewal) or a Mac
(LaunchAgents) see [docs/operations/DEPLOY.md](docs/operations/DEPLOY.md). For each phone, headset and app, see the
[device targets](docs/targets/README.md). For the on-device test protocol, including driving an
Android device's UI directly through
[android-remote-control-mcp](https://github.com/danielealbano/android-remote-control-mcp) as a
Claude Code connector, see
[docs/testing/DEVICE_TESTING.md](docs/testing/DEVICE_TESTING.md#remote-controlled-testing-android-remote-control-mcp).

New here? [docs/product/UX_FLOW.md](docs/product/UX_FLOW.md) walks the whole happy path as a user
story — install and onboarding on the phone, scanning a room, structuring scans into the 4D world
in the desktop editor, queuing reconstruction jobs, and sharing a world — plus the mental model for
the four capture modes (manual tap, auto-capture, keyframe streaming, and WebRTC live). For the
full documentation index see [docs/README.md](docs/README.md).

---

## Screens

| Choose a room | Check the floor | Find a tag |
| --- | --- | --- |
| [![Home with one room waiting to be lined up](docs/images/screens/current/home.png)](docs/images/screens/current/home.png) | [![Expanded walk coverage and missing ceiling](docs/images/screens/current/coverage.png)](docs/images/screens/current/coverage.png) | [![Desk highlighted in a simulated walk](docs/images/screens/current/find.png)](docs/images/screens/current/find.png) |

[Follow a scan from first run to recovery](docs/ui-flow/README.md) or [find an account, camera or editor control](docs/images/screens/current/README.md). The [device comparison](docs/product/DEVICE_PARITY.md) separates native windows, browser layouts and headset simulations. All new examples use local test scenes.

Build the [searchable offline gallery](docs/product/DEVICE_PARITY.md) with `npm run docs:gallery`. Open `.test-run/scan-gallery.html` in your browser.

### Review a room in the editor

[![Private What if layout in Scan with three numbered floor marks, a proposed kitchen and Oscar beside the island](docs/images/screens/editor/desktop.png)](docs/images/screens/editor/README.md)

Choose a visit in [Memory](docs/memory-guides.md), then open it in **Scan**. Keep **Scan plan**, **Reviewed points** and **What if** separate. Try **Top view** to inspect a proposal or **Face guide** to talk to Oscar, June or Iris. **Ask guide** jumps to the question. **Back to design** returns without saving. [See the steps on six screen sizes](docs/images/screens/editor/README.md) · [Interaction tests](tests/mock-guide-layout.spec.ts)

| Phone · June | Tablet · Iris | Immersive preview · Oscar |
| --- | --- | --- |
| [![June answering a layout question on a phone](docs/images/screens/editor/answer-june.png)](docs/images/screens/editor/answer-june.png) | [![Iris in the synthetic kitchen on a tablet](docs/images/screens/editor/meet-iris.png)](docs/images/screens/editor/meet-iris.png) | [![Floor placement in a simulated XR session](docs/images/screens/xr/what-if.jpg)](docs/images/screens/xr/README.md) |

[Android, WebKit and Linux](docs/images/screens/devices/README.md) · [Browser tools and permission states](docs/images/screens/browser/README.md) · [Quest, WebXR and Mapper](docs/images/screens/xr/README.md)

### Controls by device

[Scan a room](docs/product/SCAN_A_ROOM.md) covers sign-in, the two floor marks, recovery after tracking loss and comparing walks in the editor. For a repeatable test, use the [scanner checklist](docs/testing/SCAN_CONTROLS.md).

<table>
  <tr>
    <td width="26%" align="center"><a href="docs/product/SCAN_A_ROOM.md#phone"><img src="docs/images/screens/scan-controls/phone.png" width="200" alt="Phone camera, guidance and room coverage"></a><br>Phone</td>
    <td width="41%" align="center"><a href="docs/product/SCAN_A_ROOM.md#quest"><img src="docs/images/screens/scan-controls/quest.png" width="360" alt="Quest wrist controls with room preview and Stop and save at left"></a><br>Native Quest</td>
    <td width="33%" align="center"><a href="docs/product/SCAN_A_ROOM.md#browser"><img src="docs/images/screens/scan-controls/webxr.png" width="300" alt="Immersive browser panel with Things and Finish and exit"></a><br>WebXR</td>
  </tr>
</table>

These examples use test data from the [phone](tests/mock-native-ar.spec.ts), [Quest](meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) and [immersive browser](tests/mock-webxr-session-panel.spec.ts) display checks. They show the controls, without measuring camera quality or headset readability.

<details>
<summary>Reference gallery and older builds</summary>


The phone, web, desktop, Sessions, Unity and Probe examples below date from 7–8 December 2026. The [headset browser and Mapper examples](docs/images/screens/xr/README.md) were refreshed separately. None is
from a physical phone or headset. The camera pictures are each simulator's own test scene, or blank, and the
object labels come from the server's mock engine, so neither says anything about capture or recognition quality.
For current controls, start with the [device comparison](docs/product/DEVICE_PARITY.md).

[Phone apps](#phone-apps) · [Scan Web](#scan-web) · [Companion Scan Editor](#companion-scan-editor) ·
[Scan Sessions](#scan-sessions) · [Headsets](#headsets)

### Phone apps

Scan for iPhone, Scan for Android and Scan 8W share these screens. The Android ones are from a test build of
Scan 8W on an emulator, and the iPhone ones from the iOS app in the Simulator. Neither has ARCore or ARKit, so
both ran on 8th Wall. The native ARKit and ARCore camera views, and the iPhone's geo view, are not pictured.

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/gif/android-new-place.gif" width="240" alt="A new Place, then its world frame (Android)"><br><sub>A new Place, then its world frame (Android)</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/gif/android-live-labels.gif" width="240" alt="Labels while walking (Android)"><br><sub>Labels while walking (Android)</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/gif/iphone-capture-and-save.gif" width="240" alt="Capture, settings and save (iPhone)"><br><sub>Capture, settings and save (iPhone)</sub></td>
  </tr>
</table>

**First run**

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/phone/01-onboarding-camera.jpg" width="190" alt="Camera and motion"><br><sub>Camera and motion</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/02-onboarding-server.jpg" width="190" alt="How to move, and what the server says"><br><sub>How to move, and what the server says</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/03-server-needs-https.jpg" width="190" alt="Adding a server: plain http is refused"><br><sub>Adding a server: plain http is refused</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/04-start.jpg" width="190" alt="Start: what you are capturing, and how"><br><sub>Start: what you are capturing, and how</sub></td>
  </tr>
</table>

**Choosing a Place**

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/phone/05-street-address-consent.jpg" width="190" alt="Asked once: look up the street address?"><br><sub>Asked once: look up the street address?</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/06-new-place.jpg" width="190" alt="New Place"><br><sub>New Place</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/07-places-nearby.jpg" width="190" alt="Places nearby"><br><sub>Places nearby</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/08-place-selected.jpg" width="190" alt="A Place chosen"><br><sub>A Place chosen</sub></td>
  </tr>
</table>

**Scanning**

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/phone/09-alignment.jpg" width="190" alt="Setting the Place's world frame"><br><sub>Setting the Place's world frame</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/10-capturing.jpg" width="190" alt="Capturing, with automatic photos"><br><sub>Capturing, with automatic photos</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/11-more.jpg" width="190" alt="More"><br><sub>More</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/12-send-frames-consent.jpg" width="190" alt="Asked before camera frames leave the phone"><br><sub>Asked before camera frames leave the phone</sub></td>
  </tr>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/phone/13-live-labels.jpg" width="190" alt="What it finds, labelled in place"><br><sub>What it finds, labelled in place</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/20-stop.jpg" width="190" alt="Stop: save, or keep scanning"><br><sub>Stop: save, or keep scanning</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/21-saved.jpg" width="190" alt="Saved to your server"><br><sub>Saved to your server</sub></td>
  </tr>
</table>

**Objects, export and settings**

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/phone/14-objects.jpg" width="190" alt="Objects"><br><sub>Objects</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/15-export.jpg" width="190" alt="Export and server processing"><br><sub>Export and server processing</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/16-low-quality-confirm.jpg" width="190" alt="A thin scan asks before exporting"><br><sub>A thin scan asks before exporting</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/17-exported.jpg" width="190" alt="Exported: view in 3D, or download the GLB"><br><sub>Exported: view in 3D, or download the GLB</sub></td>
  </tr>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/phone/18-settings.jpg" width="190" alt="Settings"><br><sub>Settings</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/19-past-scans.jpg" width="190" alt="Past scans"><br><sub>Past scans</sub></td>
  </tr>
</table>

**The editor on a phone**

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/phone/22-editor-on-phone.jpg" width="190" alt="The 3D view"><br><sub>The 3D view</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/phone/23-editor-scan-list.jpg" width="190" alt="Its scan list"><br><sub>Its scan list</sub></td>
  </tr>
</table>

**The new screens and other states**, from [docs/ui-flow/](docs/ui-flow/README.md): headless Chromium with a scripted 8th Wall mock. The
photos above are from phones and show the app before Home, the Finish sheet and the Room page (wave 29).

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/ui-flow/mobile/04-home.png" width="190" alt="Home"><br><sub>Home</sub></td>
    <td valign="top" align="center"><img src="docs/ui-flow/mobile/08-camera-walking.png" width="190" alt="Walking, with things found"><br><sub>Walking, with things found</sub></td>
    <td valign="top" align="center"><img src="docs/ui-flow/mobile/12-finish.png" width="190" alt="Finish"><br><sub>Finish</sub></td>
    <td valign="top" align="center"><img src="docs/ui-flow/mobile/13-saved.png" width="190" alt="The room it was saved into"><br><sub>The room it was saved into</sub></td>
  </tr>
  <tr>
    <td valign="top" align="center"><img src="docs/ui-flow/mobile/14-saved-on-this-phone.png" width="190" alt="No connection: kept on the phone"><br><sub>No connection: kept on the phone</sub></td>
    <td valign="top" align="center"><img src="docs/ui-flow/mobile/15-server-refused.png" width="190" alt="The server refused the scan"><br><sub>The server refused the scan</sub></td>
    <td valign="top" align="center"><img src="docs/ui-flow/mobile/19-motion-off.png" width="190" alt="Motion access refused"><br><sub>Motion access refused</sub></td>
    <td valign="top" align="center"><img src="docs/ui-flow/mobile/17-video.png" width="190" alt="Scan from a video"><br><sub>Scan from a video</sub></td>
  </tr>
</table>

**Scan WebXR**, on a phone that has no WebXR

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/phone/24-webxr-only-no-arcore.jpg" width="190" alt="No live capture; it points to /webxr.html"><br><sub>No live capture; it points to <code>/webxr.html</code></sub></td>
  </tr>
</table>

### Scan Web

Once a capture starts, the browser shows the phone screens above. These are the browser's own, from headless
Chromium, with Chrome on an Android emulator for the two fallback screens.

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/web/01-start-phone.jpg" width="190" alt="Start, phone browser"><br><sub>Start, phone browser</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/web/04-chrome-install-bar.jpg" width="190" alt="Android Chrome without ARCore offers to install it"><br><sub>Android Chrome without ARCore offers to install it</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/web/05-chrome-8thwall.jpg" width="190" alt="With that bar dismissed, 8th Wall captures"><br><sub>With that bar dismissed, 8th Wall captures</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/web/06-editor-phone.jpg" width="190" alt="The editor in a phone browser"><br><sub>The editor in a phone browser</sub></td>
  </tr>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/web/03-webxr-unsupported.jpg" width="190" alt="/webxr.html without immersive AR"><br><sub><code>/webxr.html</code> without immersive AR</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/web/07-places-around.jpg" width="190" alt="/locar-viewer.html: Places around you"><br><sub><code>/locar-viewer.html</code>: Places around you</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/web/08-camera-check.jpg" width="190" alt="/camera-check.html"><br><sub><code>/camera-check.html</code></sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/web/09-compass-bench.jpg" width="190" alt="/compass-bench.html"><br><sub><code>/compass-bench.html</code></sub></td>
  </tr>
</table>

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/web/02-start-desktop.jpg" width="400" alt="Start, desktop browser"><br><sub>Start, desktop browser</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/web/10-agents.jpg" width="400" alt="/agents.html: connect an AI agent (the key is blurred)"><br><sub><code>/agents.html</code>: connect an AI agent (the key is blurred)</sub></td>
  </tr>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/web/11-smoke-test.jpg" width="400" alt="/smoke.html: a check before testing AR on a phone"><br><sub><code>/smoke.html</code>: a check before testing AR on a phone</sub></td>
  </tr>
</table>

### Companion Scan Editor

The desktop app shows the web editor in its own window and adds what a phone needs to reach it. These pictures are the
same editor served to headless Chromium, with a made-up home of five rooms.

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/desktop/01-home.jpg" width="640" alt="A home with four scanned rooms in the editor"><br><sub>A place: its plan and rooms on the left, the rooms in 3D</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/desktop/02-room.jpg" width="400" alt="A room picked, with the others dimmed"><br><sub>A room, picked on the plan, in the list or in the view</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/desktop/03-thing.jpg" width="400" alt="A sofa picked, with its photo and what is known of it"><br><sub>A thing: what it is, its photos and Move, Rename and Remove</sub></td>
  </tr>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/desktop/04-scan.jpg" width="400" alt="A scan picked, with what it can become"><br><sub>A scan: what can be made from it and its files</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/desktop/05-plan.jpg" width="400" alt="The rooms from above, with their furniture"><br><sub>Plan: the place from straight above</sub></td>
  </tr>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/desktop/06-measure.jpg" width="400" alt="A distance between two points on Plan"><br><sub>Measure, on Plan or in 3D</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/desktop/07-line-up.jpg" width="400" alt="The kitchen being dragged into place"><br><sub>Line up a room by hand</sub></td>
  </tr>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/desktop/08-show.jpg" width="400" alt="Show open, with its switches"><br><sub>Show: what the view draws</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/desktop/09-find.jpg" width="400" alt="Three lamps, each with its room"><br><sub>Find a thing in every room</sub></td>
  </tr>
</table>

### Scan Sessions

The macOS viewer is one panel: the sessions on your Scan server, keyframes of the selected one, and Refresh,
Previous and Next. This picture is from the Unity editor's test runner, drawn by the app's own camera against a
local server. It was taken while companion-unity drew this panel mirrored, and is flipped back here; builds
from [companion-unity#68](https://github.com/companionintelligence/companion-unity/pull/68) on draw it the right way round.

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/sessions/01-sessions.jpg" width="520" alt="The sessions on a local server, with keyframes of the selected one"><br><sub>The sessions on a local server, with keyframes of the selected one</sub></td>
  </tr>
</table>

### Headsets

None of these is a picture from inside a headset.

#### Scan Web in a headset browser

See the [XR screen guide](docs/images/screens/xr/README.md) for the test setups and hardware limits.

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/headset/01-webxr-capture-emulated.jpg" width="400" alt="Capturing, with the panel drawn in the room"><br><sub>Capturing, with the panel drawn in the room</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/headset/02-headset-editor.jpg" width="400" alt="/xr-world.html: the headset editor"><br><sub><code>/xr-world.html</code>: the headset editor</sub></td>
  </tr>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/headset/03-headset-editor-in-vr.jpg" width="400" alt="The headset editor in VR"><br><sub>The headset editor in VR</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/headset/04-quest-page-unsupported.jpg" width="400" alt="/quest.html in a browser without immersive AR"><br><sub><code>/quest.html</code> in a browser without immersive AR</sub></td>
  </tr>
</table>

#### Scan for Quest

On your computer open **Sign in another device**. On Quest choose **Scan QR** and compare the confirmation on both screens.
For measured outlines, [load the room](docs/targets/meta-quest.md#use-scene-on-quest) before starting. Use the left square **Start scan** and choose **Start + room** to share the planes for this walk, or **Photos only** to keep the map local.

Check **Room map** against the walls. Use **Scene** to inspect an object or plane and [edit a box](docs/targets/meta-quest.md#wrist-controls-and-object-boxes). Finish with **Stop & save** in the same left square. Verify the saved plane count and, if marked, **Sync point saved**. See the [Quest walkthrough](docs/targets/meta-quest.md#sign-in-and-scan) and [room capture checks](meta/app/src/test/java/com/companionintelligence/scan/quest/scene/RoomCaptureTest.kt).

#### Scan Unity

From the Unity editor's screenshot tests at each device's resolution. No camera runs there, so what would be
the room is blank, and the server address and sign-in code are placeholders.

<p align="center"><img src="docs/images/screens/gif/unity-tagging.gif" width="240" alt="Tagging an object in Scan Unity"></p>

**Phone**

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/unity/01-phone-ready.jpg" width="190" alt="Ready"><br><sub>Ready</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/unity/02-phone-recording.jpg" width="190" alt="Recording"><br><sub>Recording</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/unity/03-status.jpg" width="190" alt="Scan status"><br><sub>Scan status</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/unity/04-consent.jpg" width="190" alt="Asked before anything is sent"><br><sub>Asked before anything is sent</sub></td>
  </tr>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/unity/05-settings.jpg" width="190" alt="Settings"><br><sub>Settings</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/unity/06-sign-in.jpg" width="190" alt="Sign in with a code"><br><sub>Sign in with a code</sub></td>
  </tr>
</table>

**Tags**

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/unity/07-tag.jpg" width="190" alt="A tag"><br><sub>A tag</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/unity/08-tag-type.jpg" width="190" alt="What is it?"><br><sub>What is it?</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/unity/09-tag-furniture.jpg" width="190" alt="Furniture"><br><sub>Furniture</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/unity/10-tag-add-field.jpg" width="190" alt="Add a field"><br><sub>Add a field</sub></td>
  </tr>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/unity/11-tag-colour.jpg" width="190" alt="Colour"><br><sub>Colour</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/unity/12-tag-filled.jpg" width="190" alt="Filled in"><br><sub>Filled in</sub></td>
  </tr>
</table>

**Quest, XREAL Aura and tablet layouts**

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/unity/13-quest-ready.jpg" width="260" alt="Quest: ready"><br><sub>Quest: ready</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/unity/14-quest-recording.jpg" width="260" alt="Quest: recording"><br><sub>Quest: recording</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/unity/15-quest-consent.jpg" width="260" alt="Quest: consent"><br><sub>Quest: consent</sub></td>
  </tr>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/unity/16-quest-placing-a-tag.jpg" width="260" alt="Quest: placing a tag"><br><sub>Quest: placing a tag</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/unity/17-aura-ready.jpg" width="260" alt="Aura: ready"><br><sub>Aura: ready</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/unity/18-tablet-tag.jpg" width="260" alt="Tablet: a tag"><br><sub>Tablet: a tag</sub></td>
  </tr>
</table>

#### Scan Mapper

The Mapper is a web page in an app wrapper, from [Companion-Scan-Meta](https://github.com/companionintelligence/Companion-Scan-Meta#readme).
These are its pages from a local copy, with an emulated Quest 3 (IWER) in headless Chrome; the account, the
Memory server and the home are the test suite's stand-ins.

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/mapper/01-sign-in.jpg" width="190" alt="Sign in, or capture without"><br><sub>Sign in, or capture without</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/mapper/02-found-memory.jpg" width="190" alt="Your Memory server, found but not yet contacted"><br><sub>Your Memory server, found but not yet contacted</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/mapper/03-using-memory.jpg" width="190" alt="In use"><br><sub>In use</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/mapper/04-phone-width.jpg" width="190" alt="On a phone: it says to open it on a Quest"><br><sub>On a phone: it says to open it on a Quest</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/mapper/05-in-headset.jpg" width="640" alt="In the emulated headset, with the panel on the left controller"><br><sub>In the emulated headset, with the panel on the left controller</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/mapper/06-viewer-empty.jpg" width="400" alt="/viewer.html: the desktop viewer"><br><sub><code>/viewer.html</code>: the desktop viewer</sub></td>
    <td valign="top" align="center"><img src="docs/images/screens/mapper/07-viewer-home.jpg" width="400" alt="A sample home loaded"><br><sub>A sample home loaded</sub></td>
  </tr>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/mapper/08-viewer-pin.jpg" width="400" alt="Editing a pin"><br><sub>Editing a pin</sub></td>
  </tr>
</table>

#### Scan Probe

On the Android XR emulator's see-through display. It tracked the head, and that emulator offers no rear camera,
so it recorded no frames.

<table>
  <tr>
    <td valign="top" align="center"><img src="docs/images/screens/headset/06-probe-on-android-xr.jpg" width="640" alt="The probe's report"><br><sub>The probe's report</sub></td>
  </tr>
</table>

</details>

## How it fits together

A **Place** groups rooms and visits. A **scan** records one visit. Keep the source scans when you align two walks so you can inspect either one. See the [data model](docs/architecture.md#3-data-model) and [alignment checks](tests/unit/node/room_sync.test.ts).

```mermaid
flowchart LR
  Phone["Phone or browser"] -->|Walk| API["Scan server"]
  Quest["Quest"] -->|Keyframes and room data| API
  API <--> Store[("Places and scans")]
  API --> Jobs["Processing jobs"]
  Jobs -->|Models and review results| Store
  Editor["Editor"] <-->|Read, edit and export| API
  API -->|Selected evidence| Ask["Ask Companion"]
  Agent["External assistant"] -.->|Scoped MCP access| API
```

## Architecture & Flows

### 1. System Architecture

Use the [client matrix](docs/architecture.md#where-each-client-fits) to pick the capture runtime. A web camera, native AR session and headset expose different measurements. [Vision requests](docs/operations/HUB_POOL.md) and [reconstruction workers](docs/operations/SCAN_COMPUTE.md) have separate setup and permissions.

### 2. User Flow

1. Choose a Place and start a room. To compare walks, mark the same two physical points in the same order. [Sync tests](tests/mock-native-ar.spec.ts)
2. Check coverage and correct tags. Ask “Highlight the desk” to return to matched tags, or use **Guide rescan** for the next view. [Walk rehearsals](tests/mock-companion-rehearsal.spec.ts)
3. Finish and check the save result. In the editor, select the room or visits before asking a follow-up. [Save recovery](tests/mock-footprint-finish.spec.ts) · [Editor scope](tests/mock-scene-companion.spec.ts)

### 3. Data Flow

A photo upload, a saved room and a completed reconstruction have [separate receipts](docs/architecture.md#native-capture-receipts). The [job catalog](docs/architecture.md#world-job-types--processing-worldsslugjobs) describes the inputs and outputs of each stage. Check the [agent sequence](docs/architecture.md#ask-companion-and-external-agents) before extending what a conversation can read or change.

## Features

People capture and unfinished processing actions are hidden in ordinary builds. [Experimental flags and checks](docs/product/SCANNER_REHEARSALS.md) explain how to exercise them in development.

| Feature | What it provides |
|---|---|
| **Place-first capture** | Group scans into Places and Areas while retaining each scan's provenance. |
| **Replaceable vision** | Choose a configured vision engine or deterministic fixtures. See [inference](docs/architecture.md#inference-engine-engine-agnostic). |
| **Offline recovery** | Queue writes when disconnected and export scene geometry as GLB. |
| **Local video reconstruction** | [Turn a continuous clip into an editable room proposal](docs/pipelines/video-room.md) and [check it from held-out views](scripts/video_room/test_pipeline.py). Scale and object boundaries are estimates. |
| **Visit comparison** | [Inspect overlapping proposals from both visits](docs/pipelines/compare-visits.md) in Split or Together, then [check offline use](tests/mock-room-compare.spec.ts). |


- **AR scanning** — the 8th Wall XR Engine's SLAM tracks the environment, and the scanner accumulates a point cloud in real time. Each live point is a position (x, y, z) with no camera colour (`tests/unit/node/frame_epoch_eighthwall.test.ts`); the colour in an exported GLB comes from each point's height, blue at the lowest to red at the highest (`tests/unit/node/glb_provenance.test.ts`). The engine is Niantic Spatial's proprietary binary (`public/xr.js`), free to use but not open source; see [NOTICE.md](NOTICE.md). WebXR (`/webxr.html`) and, in the phone apps, the native ARKit or ARCore session (`ScanAR`) are the other runtimes; see [Device targets](#device-targets).
- **Vision engines** — the server supports `ollama`, `onnx`, `grounding-dino` and `mock`. See [inference configuration](#inference) and the [Grounding DINO checks](tests/unit/server/inference_grounding_dino.test.ts). For comparisons, use [labeled photos](test-data/real/README.md). The mock engine’s colored rectangles exercise the pipeline without measuring recognition accuracy.
- **Names and dots** — each thing the walk placed has a dot at its spot on the camera. Three at most carry a name with the live distance, each shrinking to its dot after 3 s, and dots that crowd merge into a count (`tests/unit/node/footprint_camera.test.ts`). [Quest photo tags](docs/targets/meta-quest.md#review-photo-tags) stay in image coordinates.
- **Onboarding Overlay** — 2-step interactive overlay guiding users through permission prompts and walking speed. Its second step lists this install's setup status (see [First-run setup status and settings](#first-run-setup-status-and-settings)). Bypasses automatically on CI/mocks and replays on help button click.
- **The coach** — a short suggestion near the camera tells you what to do next. One function picks it, in one order, and it changes at most every 4 s unless something blocks, such as a room too dark to scan. The scan's verdict reads as Keep going, Nearly there or Looks complete, and at Ready Finish fills (`tests/unit/node/footprint_camera.test.ts`).
- **The camera** — in the fitted phone layout, the picture stays above the controls in portrait and to their left in landscape. Tap the map to inspect coverage. Use **More** for walk options and the green orb to ask about tags ([phone layout tests](tests/mock-native-ar.spec.ts)). Finish opens a sheet over the running camera with the walk's floor map, its verdict, a room name suggested from the things found and the place it saves into. Save room sends the scan with a bar that counts its bytes. A saved room goes back to Home with a toast. A scan the server or the connection didn't take stays on this phone, listed under Scans on this phone with Try again and Delete (`tests/unit/node/footprint_finish.test.ts`, `tests/mock-footprint-finish.spec.ts`). Auto-capture is on when a scan starts, until you turn it off, and the shutter shows only while it is off.
- **Accidental leave guards**: Back during a walk asks Leave this scan? (Save room, Keep scanning or Discard scan). Closing or reloading the tab asks the browser's question while the walk holds data.
- **Quality-gated export** — Gating manual exports behind a confirmation prompt when scan quality is poor (`needs-rescan`). Displays a "View in 3D →" quick redirect link in the scan sheet's footer on successful export.
- **Things and More**: Things lists what the walk found, the unsure ones first under Check these: Yes keeps the name, Rename changes it and Remove takes it off with Undo. A tap on a dot opens its card. A tap on a count bubble lists the things it stands for. Add a thing tags one the AI missed with a tap on it. More holds Photos for 3D, Pause photos, Add a thing, Room outline on a LiDAR iPhone, Check it lines up on a lined-up walk, Scanning tips and Discard scan, which asks first (`tests/unit/node/footprint_walk.test.ts`, `tests/mock-footprint-walk.spec.ts`).
- **Session persistence** — every scan is saved to IndexedDB; browse, reload, edit, or delete past sessions from the History sheet.
- **GLTF export** — exports the full scan (point cloud + camera path + labelled boxes) as a `.glb` file, saved locally and uploaded to the server.
- **Role-scoped Place links** — view, comment, edit, scanner, and owner links carry capability tokens; regular project manifests redact stored tokens, and sign-in, `WORLD_STRICT_AUTH=1` or `SCAN_REQUIRE_AUTH=1` turns on [strict world authorisation](#strict-world-authorisation) on the `/worlds/<slug>` routes.
- **Processing queue** — one world-job queue ([the job types](docs/architecture.md#world-job-types--processing-worldsslugjobs)). Most types have a worker, among them LingBot-Map reconstruction, splat training, finishing and detection, floor plans, the push to Companion Memory and the Place's `.world.glb` export. Four have none and complete as `No-op:`: `ingest`, `extract-layers`, `merge-points` and `semantic-pass` (`src/shared/placeholder-jobs.ts`, `tests/unit/node/honest_placeholders.test.ts`). A phone's finished walk whose scan holds eight photos or more gets its LingBot-Map model and then its trained splat without being asked for, one at a time, once nobody has scanned for five minutes and nothing else is queued; `SCAN_BUILD_AFTER_MIN` sets the wait and `0` turns it off. With Auto photos off the app saves the walk after each photo: those saves are not built, and the finished scan holds the photos taken since the last of them (`tests/unit/server/auto_build.test.ts`, `tests/unit/server/auto_build_server.test.ts`). `depth-reconstruct` fuses a capture's depth maps into the scan's LiDAR layer, and `align-scan` queues an alignment check for each scan nothing has placed yet.
- **Automatic scan optimization** — every upload is queued as an `optimize-scan` WorldJob for quantization, Draco and point-cloud levels of detail. The [job pump](tests/unit/server/world_job_pump.test.ts) defaults to serial processing and supports limited parallel work on independent workers.
- **Keyframe streaming** — once you have allowed camera frames, each scan streams pose+intrinsics-tagged keyframes to the server while you walk (Photos for 3D under More turns it off for the walk; Pause photos holds it): reconstruction-ready `FrameObservation` sidecars under `scans/sessions/`. The native iOS app also locks exposure, sends its measured lens, holds back blurred frames and takes them more densely ([mobile/README.md](mobile/README.md#keyframes-on-ios)).
- **Live geometry to desktop**: only in a build with `VITE_ENABLE_WEBRTC_LIVE=true`, which the server reads at run time too (off in the store's image). The walk's More then has Share live. The editor's Watch a scan live shows the walk of the Place it has open (`tests/unit/node/live_room.test.ts`). The WebRTC live stream also carries point-cloud deltas, detections and camera pose, so the desktop editor shows the scan growing in real time.
- **Companion Scan Editor**: `/editor` shows a place's rooms in 3D and on a plan. Move and name things, line scans up, measure, choose what is drawn and share. Scans stand in a shared ENU Place frame and load LOD-first (Draco-aware).
- **PWA** — installable on iOS/Android with app-shell caching and an offline write queue for uploads, patches, jobs, summaries, and project writes: it deletes nothing for its age or its tries, and asks the person what to do with an upload that waited too long (camera frames, reference photos and the web editor's object edits and Place settings are not queued, see [docs/operations/PRIVACY.md](docs/operations/PRIVACY.md)).

---

### Revisit a scan

Choose **Scans → Compare visits** in the web editor to inspect the exact earlier and later sightings of an object. Ask Companion where an item was last seen and what was nearby. See [spatial history and MCP permissions](docs/operations/SPATIAL_MCP.md#find-what-was-nearby) and [the simulator replay, LOCI comparison and per-room results](docs/pipelines/spatial-replay.md).

## Capture geometry: walk the camera, don't spin it

This is the single biggest difference between a scan that reconstructs and one that does not, and it is not a tuning problem.

Monocular structure-from-motion locates a 3D point by intersecting the rays to it from two camera centres **that are in different places**. Rotate on the spot and there is no second place: the rays are collinear, the intersection is undefined at any noise level, and the two-view geometry collapses to a homography. COLMAP has a name for this exact condition — it reports such pairs as `PLANAR_OR_PANORAMIC`. No amount of extra frames, better exposure, or matcher tuning changes it.

Three captures from this repo, ordered by how much the camera actually moved:

| Capture | Frames | Camera motion | COLMAP result |
|---|---|---|---|
| Walkthrough video, `sess-video-20260830-033839` | 32 | translating through the space | **32 / 32 registered**, 9362 points, 27.6 s — trained to a usable splat |
| Handheld phone, `sess-a7e2f642-…` | 17 | near-in-place; rotation dominated translation | **3 / 17 registered, 1 triangulated point** |
| Gimbal dome, one station | 9 | effectively none — lens offset from the pan/tilt axes only | **4 / 9 registered**; 29 of 36 pairs `PLANAR_OR_PANORAMIC` |

(Row 1 is `scans/sessions/sess-video-20260830-033839/colmap-poses.manifest.json`, still on disk. Row 2's session is on disk but its solve manifest is not — those numbers, and the re-runs that showed the ratio is reproducible on a bad capture while the point count is not, are recorded at `server/colmap/colmap_poses.ts:204-236`. Row 3 is from [ADR 0007](docs/adr/0007-splat-backends-are-selectable-and-a-rotation-only-sweep-is-not-a-reconstruction-capture.md), sourced from `docs/operations/GIMBAL_INTEGRATION.md`.)

**So, when you capture:**

- **Walk.** Move through the room and keep moving while recording — down a hallway, around a table, along a wall. Sideways steps buy you more than sweeps do.
- **Orbit things, don't pan across them.** To capture an object, circle it. Standing in one spot and turning to face it is the failure case above.
- **Give the shot a baseline comparable to the depth of what you're looking at.** Baselines measured for the two rows above (ADR 0007): the 32/32 run reached ~13.6 units against a 2.2–2.5 unit scene depth — several times the depth it was looking at; the 3/17 run reached 0.88 m over a 3.62 m path while rotating 90.4°.
- **Keep overlap while you move**, so features survive between viewpoints — translate steadily rather than jumping between disconnected vantage points.
- **A rotation-only sweep is a panorama, not a reconstruction capture.** It is the *ideal* input for a 360° projection and a useless one for SfM; those are the same property seen from two sides. Don't run a dome and expect a 3D model.

**Check the verdict, don't assume it.** A solve that ran, exited 0, and wrote real files still reports `status: "ok"` — the 3-of-17 capture above did exactly that. The usable signal is the quality block a `colmap-poses` job now writes into `colmap-poses.manifest.json`: `quality.registrationRatio`, `quality.degenerate`, and `quality.status` (a `ScanReviewStatus` — `ready` / `needs-rescan`), with `quality.reasons` saying which gate tripped and `quality.thresholds` recording what it was judged against. The defaults are a 0.6 registration ratio and a 100-point floor, both overridable (`COLMAP_MIN_REGISTRATION_RATIO`, `COLMAP_MIN_POINTS3D`). Treat `degenerate: true` as "go back and walk the room again", not as something to tune around.

---

## Requirements

| Tool | Version | Purpose |
|------|---------|---------|
| [Node.js](https://nodejs.org) | ≥ 26.13.0 | The API server (`node server/main.ts`, run by type stripping), the Vite dev server and build, every script |
| [Python 3](https://python.org) | ≥ 3.8 | Model downloader |
| [ffmpeg](https://ffmpeg.org) (with `ffprobe`) | any | `/ingest-video` — `scripts/ingest-video.mjs` shells out to it. Missing, an Upload Content video fails with `spawnSync ffmpeg ENOENT` inside an HTTP 500. `/ingest-photos` does not need it: `scripts/ingest-photos.mjs` reads and scales photos in Node, with `sharp` or `jimp` |

AR scanning needs a phone or tablet with a camera, or a headset with WebXR; see [Device targets](#device-targets). The 3D viewer and inference server work on desktop.
The **Upload Content** path — a walkthrough video or photos, no phone, tailnet, cert or AR engine involved — needs only ffmpeg on the server.

### Reconstruction toolchain (all optional)

Everything downstream of a capture — poses, points, splat, segmentation — is an external program the server shells out to. **None of them is a deployment requirement**: an absent tool makes its job complete as `skipped` carrying a `remediation` string, never fail, so a box with none of these installed still runs the whole queue green.

| Tool | Used by | How it is found |
|------|---------|-----------------|
| [COLMAP](https://colmap.github.io) | `colmap-poses`, and the automatic pose solve inside `splat-train` | `COLMAP_BIN` if set (taken at its word), else PATH, else `~/.local/micromamba/envs/colmap/bin/colmap` |
| [Brush](https://github.com/ArthurBrussee/brush) (default splat backend) | `splat-train` | `BRUSH_BIN`, else `~/brush/target/release/brush-cli` |
| [Spirula Studio](https://github.com/harry7557558/spirula-studio) (alternative splat backend, `SPLAT_BACKEND=spirula`) | `splat-train` | `SPIRULA_BIN`, else `~/opt/spirula/spirula`, `~/.local/bin/spirula`, `/usr/local/bin/spirula` |
| [SplatKit](mobile/ios/SplatKit/) on a Metal host (`SPLAT_BACKEND=splatkit`) | `splat-train` | `SPLATKIT_BIN` points to `scan-splat-solve`. See the [driver tests](tests/unit/server/splatkit_train.test.ts). |
| LingBot-Map / SenseNova / panoptic segmenter | their own job types | a venv interpreter named by env var — see the sections below and `.env.example` |

**`which colmap` finding nothing does not mean COLMAP is missing.** The supported install is a micromamba environment (`~/.local/micromamba/envs/colmap/bin/colmap`), which is not on a normal login PATH — so `command -v colmap` reports nothing on a box where COLMAP is installed and working. That is why `resolveColmapBin()` (`server/colmap/colmap_poses.ts:177`) probes that path after PATH, and why the manifest records the absolute binary it actually ran. Check `params.colmapBin` in a session's `colmap-poses.manifest.json` before concluding anything from `which`. The same shape applies to Brush and Spirula, neither of which is normally on PATH either.

The opposite trap for ffmpeg: it *is* on PATH here, but the server resolves it from **the PATH it was started with**. Installing ffmpeg without restarting the server leaves `/ingest-video` failing while a fresh shell says everything is fine (`scripts/ingest-video.mjs:102-113`).

Rather than checking any of this by hand, ask the box — `server/capabilities.ts` probes every external tool the pipelines shell out to, the same way the runners resolve them:

```bash
node server/capabilities.ts            # --json for the report as JSON, --no-versions to skip the version probes
```

See [docs/operations/PLATFORM_SUPPORT.md](docs/operations/PLATFORM_SUPPORT.md) for what it reports, and [docs/operations/COLMAP_SETUP.md](docs/operations/COLMAP_SETUP.md) for the COLMAP install itself.

The 8th Wall SLAM engine is committed to this repo at `public/xr.js` — nothing to download.
It is Niantic Spatial's XR Engine and carries its own licence agreement, reproduced in that
file's header and separate from this repo's licence.

---

## Android MCP Testing (Claude Code)

The four Android remote-control MCP servers are defined in the tracked
`.mcp.json`. It uses `${ANDROID_MCP_URL_*}` and `${ANDROID_MCP_TOKEN_*}`
expansion, so neither a device's tailnet address nor its bearer token is in
`.mcp.json`, `README.md`, or source control — set persistent environment
variables instead (a `.mcp.local.json` file is gitignored, but Claude Code does
not read it, so it is not a working alternative). On Windows, set the eight
user environment variables (the `ANDROID_MCP_URL_*` values are each phone's
`http://<host>.<tailnet>.ts.net:8080/mcp`, listed in
[docs/testing/DEVICE_TESTING.md](docs/testing/DEVICE_TESTING.md)):

```powershell
[Environment]::SetEnvironmentVariable("ANDROID_MCP_URL_TAB_S8_ULTRA", "http://<tab-s8-host>.<tailnet>.ts.net:8080/mcp", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_URL_TAB_S9_ULTRA", "http://<tab-s9-host>.<tailnet>.ts.net:8080/mcp", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_URL_BEAM_PRO_1", "http://<beam-pro-1-host>.<tailnet>.ts.net:8080/mcp", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_URL_BEAM_PRO", "http://<beam-pro-host>.<tailnet>.ts.net:8080/mcp", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_TOKEN_TAB_S8_ULTRA", "<tab-s8 token>", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_TOKEN_TAB_S9_ULTRA", "<tab-s9 token>", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_TOKEN_BEAM_PRO_1", "<beam-pro-1 token>", "User")
[Environment]::SetEnvironmentVariable("ANDROID_MCP_TOKEN_BEAM_PRO", "<beam-pro token>", "User")
```

Close and reopen the terminal after setting them. Each `ANDROID_MCP_URL_*` must
be the plain HTTP endpoint ending in `/mcp`.

Then start Claude Code from this repository, accept the workspace trust prompt,
and approve the project MCP servers when prompted:

```powershell
cd C:\devel\ci\Companion-Scan   # your clone's folder; CI-Spatial if you cloned it before the rename
claude
```

Verify the result in a second terminal:

```powershell
claude mcp list
```

An entry shown as `Pending approval` is configured but not enabled for this
project. If the project choices are stale, run `claude mcp reset-project-choices`,
restart Claude Code in the repository, and approve the servers again. MCP
configuration is loaded when the Claude Code session starts.

`C:\Users\<user>\AppData\Roaming\Claude\claude_desktop_config.json` is the
Claude Desktop configuration and is not the project configuration used by
Claude Code. Claude Code's user-level registry is `C:\Users\<user>\.claude.json`;
the simplest portable setup for this project is the tracked `.mcp.json`, the
four user environment variables, and one-time project approval.

For the full device table, token-variable alternative, adb fallback, and server
health troubleshooting, see [docs/testing/DEVICE_TESTING.md](docs/testing/DEVICE_TESTING.md).

---

## Server settings and sign-in

These are the server's settings, and they apply whichever target is in use. Running and testing the
server: [docs/targets/server.md](docs/targets/server.md).

### First-run setup status and settings

On a new phone choose **Sign in with Companion Account** or **Type the address**. In a configured app, open **Settings** and check **Your server**, **Naming things** and **Companion Memory**. Open **Details** under the server for a closer look. **Account** appears when sign-in is enabled, or when the app holds a Companion Account for that server. [First run](tests/mock-footprint-first-run.spec.ts) · [Settings](tests/mock-footprint-settings.spec.ts) · [Account](tests/mock-pair-entry.spec.ts)

| Check | Read from | What to verify |
|---|---|---|
| Companion Memory | `GET /memory/status` | Check the connection independently of the Scan server. See [Hub setup](docs/operations/COMPANION_HUB.md). |
| Model | `GET /health` (`model`, `engineLoadState`) | Check the server model and load state. [Quest photo tags](docs/targets/meta-quest.md#review-photo-tags) run on the headset independently. |
| Sign-in | `GET /authenticate/status`, then `GET /authenticate/whoami` while sign-in is on. While it is off, the Companion Account an app holds for that server | Confirm the current account before sending a scan. See the [sign-in tests](tests/unit/node/portal_device_sign_in.test.ts) and [mobile guide](mobile/README.md#companion-account-sign-in). |

`engineLoadState: ready` means Ollama answered and a model was resolved. It does not mean a capture has run. The engine loads when the server starts. With `ollama` or `grounding-dino`, a load that failed is tried again when a capture comes, at least 10 s after it failed, so Ollama may start after the server does.

#### The Scan server in the Android, iOS and desktop apps

The apps have no server of their own. They talk to the person's own Scan server, such as the one on their Companion Hub, and its address is set on the device. On a phone, **Type the address** checks the server with `GET /health` when you choose **Connect**. An address behind a Companion Hub's own login leads to **Sign in with Companion Account**, which takes the app through ([How the apps reach Scan on a Hub](docs/operations/COMPANION_HUB.md#how-the-apps-reach-scan-on-a-hub)). On a paired phone use **Settings → Account** to review sign-in without signing out. The installed desktop editor asks for an address when none is set. Its Account menu includes server settings, sign-in and legal notices. See [phone setup](mobile/README.md#server-address), [editor setup](desktop/README.md) and [notices](tests/unit/node/third_party_notices.test.ts). Either way the address is kept in the app's storage (`companion-scan-server`, `src/shared/api-base.ts`), and saving a different server drops the session token, which belongs to the old one. A build can name a default server with `VITE_API_BASE`; an address saved on the device wins over it. The hosted web app never reads the saved address, so the public site behaves as it always has.

Only `https://` addresses are accepted, and an address is an origin: no path, query or user name. Plain `http` is refused rather than allowed, because no documented setup needs it. A Companion Hub serves its apps over HTTPS, a self-hosted server on a tailnet uses a `tailscale cert` certificate ([docs/operations/DEPLOY.md](docs/operations/DEPLOY.md)), and the phone browser already needs HTTPS for the camera. The Android app refuses cleartext and mixed content (`mobile/capacitor.config.ts`), the desktop app's content security policy allows only `https:` and `wss:` to remote hosts, and the session token must not cross a network in clear text. A server that only answers plain `http` on a LAN needs TLS in front of it before the apps can use it. The one exception is a Scan server on the desktop app's own computer: when the person signs in at the Companion Portal and the Portal lists their Scan server as reached on that machine alone, at `http://localhost:<port>` (a self-hosted server added there as on this computer), the desktop app uses it, since no network is crossed and its content security policy admits `http://localhost:*`. That policy does not admit `http://127.0.0.1` or `http://[::1]`, so add such a server on the Portal as `http://localhost:<port>`, or with https. An address typed in is https in every app, and the phone apps never use a server listed on the computer it runs on (`tests/unit/node/portal_device_sign_in.test.ts`, `tests/unit/node/api_base.test.ts`).

### Settings the server reads

The server reads these settings. Defaults are the code's own, and the Hub column says where Companion Hub supplies a value.

| Variable | Default | Effect | Companion Hub |
|---|---|---|---|
| `LISTEN_HOST` | `127.0.0.1`, this machine only | The address the API listens on. Phones and browsers reach the API through Vite's HTTPS port, which forwards to it there. `0.0.0.0` (every interface) or one address of this machine lets other machines call port 8000 itself; with sign-in off the server then prints a warning at start, and serves anyway. The default closes port 8000 only: Vite's HTTPS port listens on every interface and forwards the scan and Place routes, so with sign-in off anyone who reaches it can still read and delete every scan. Sign-in is what protects them. A value that is not an IP address stops the server at start ([DEPLOY.md](docs/operations/DEPLOY.md#configuration); `tests/unit/server/listen_host.test.ts`, `tests/unit/server/listen_host_server.test.ts`). | The Docker image sets `0.0.0.0`: the container's port is the way in. |
| `INFERENCE_MODE` | `ollama` | Engine: `ollama`, `onnx`, `mock`, `libreyolo26` (after `npm run setup:libreyolo26`) or `grounding-dino` (which also needs `GDINO_URL`, and `GDINO_TOKEN` when the service has one). | Not set by the Hub. |
| `OLLAMA_HOST` | `http://localhost:11434` | Ollama address. A bare `host:port` is accepted. | From the Hub's AI settings (`hub_integration.inference`). |
| `OLLAMA_API_KEY` | unset | Sent with every Ollama call as a bearer token, for an address that asks for one, such as a Companion Hub's pool from outside that Hub. With it, no redirect is followed and no other model is put in place of `OLLAMA_MODEL` (`server/inference.ts`; `tests/unit/server/inference_ollama.test.ts`). | Not needed: an app on the Hub is let in without one. |
| `OLLAMA_MODEL` | `qwen3-vl:4b` | Vision model to run. If that tag is not pulled, the server uses a substitute, and `/health` reports the one in use. With `OLLAMA_API_KEY` there is no substitute: the model fails to load. | From the Hub's AI settings (`vision_model`). |
| `SCAN_HUB_LINK` | on | `0` leaves the Hub link of `npm run hub -- connect` unused. Otherwise the link stands over `OLLAMA_HOST`, `OLLAMA_API_KEY` and `OLLAMA_MODEL` ([HUB_POOL.md](docs/operations/HUB_POOL.md)). | Not used on a Hub: with `HUB_DEVICE_ID` set the link is left alone. |
| `CI_PORTAL_URL` | `https://hub.ci.computer` | The Portal `npm run hub -- connect` signs in to; `--portal` overrides it. | Not set by the Hub. |
| `OLLAMA_NUM_CTX` | `8192` | Context window for each Ollama call. Values above 131072 are clamped; invalid values fall back to 8192. | Not set by the Hub. |
| `OLLAMA_NO_THINK` | `auto` | How a thinking model is kept from reasoning. `auto` asks a Qwen3 or Qwen4 model once at start-up and uses `think: false` if it honours it, else answers it with its reasoning closed; `think-false` or `prefill` skips that check. `/health`'s `noThink` says which is in use. | Not set by the Hub. |
| `CI_SERVER_URL` | unset (memory push inert) | Companion Memory API base, for example `http://host:8642/api`. | Written after the user connects Companion Memory in the Hub. |
| `CI_SERVER_TOKEN` | unset (memory push inert) | Companion Memory API key, sent as `x-api-key`. No route or screen shows it. | Written after the user connects Companion Memory in the Hub. |
| `SCAN_MAPANYTHING` | off | Set to `1` to offer an [experimental estimated cloud](docs/pipelines/mapanything.md) with a successful room build. Requires absolute `SCAN_MAPANYTHING_PYTHON` and `SCAN_MAPANYTHING_WEIGHTS` paths. Choose `cpu` (default), `mps` or `cuda` with `SCAN_MAPANYTHING_DEVICE`. | Local worker only. |
| `VPS_WORKER_URL` | unset (the visual map jobs skip, with a hint) | The private OpenVPS worker, [`subsystems/vps-worker/`](subsystems/vps-worker/README.md): an http(s) URL, and one with a user name or password is refused. The worker takes no token, so it must answer this server alone; on this PC both run in containers, on a private Docker network where it is `http://vps-worker:9050`. The capability report's `vps-worker` row shows its origin only. | Not set by the Hub. |
| `VPS_LOCALIZE` | off | Set to `1` for [camera queries](docs/pipelines/visual-positioning.md) against active, fitted Place maps using scanner credentials. | Not set by the Hub. |
| `VPS_RGBD_PYTHON` | unset | Python for the [owner-only RGB-D solver](docs/pipelines/visual-positioning.md). Works without a GPU or map build. | Not set by the Hub. |
| `PORTAL_OIDC_ENABLED` | off | `1` or `true` turns on "Sign in with Companion Account". With an `OIDC_ISSUER_URL`, this also turns on [strict world authorisation](#strict-world-authorisation). | The app form's sign-in switch (default off). |
| `OIDC_ISSUER_URL` | unset | CI-Portal base URL. Sign-in stays off while it is empty. The sign-in endpoints are discovered from it. | From the Hub's Companion cloud URL (`hub_integration.oidc`). |
| `OIDC_CLIENT_ID` | `ci-web-xr-scan` | Must match the CI-Portal client registration. Do not rename it. | Not set by the Hub. |
| `APP_BASE_URL` | the origin the page was opened at | Public origin the server sends people back to: the sign-in redirect, the device sign-in page and the share links. Unset, it is the origin the request came in on, which through Vite on this machine, or a proxy in `HUB_TRUSTED_PROXY_CIDRS`, is the HTTPS page the person opened, from the proxy's `X-Forwarded-Host` and `-Proto` (`server/forwarded.ts`; `tests/unit/server/sign_in_vite_server.test.ts`). Set it when people reach the server through a proxy it does not trust. With sign-in on, `APP_BASE_URL` unset and `LISTEN_HOST` off the loopback address, the server prints a warning at start that names it. Its host is also a name the API answers to (`server/host_check.ts`; `tests/unit/server/host_check_server.test.ts`). Pairing with the Companion Account ([Portal device tokens](#portal-device-tokens)) needs it set, and never uses the origin a request came in on: CI-Portal keeps this origin and sends the browser back to it. CI-Portal keeps `https` with a host name, a tailnet `.ts.net` name among them, or plain `http` on this computer (`localhost`, `127.0.0.1`, `[::1]`). It refuses any other IP address ("Use a host name, not an IP address"), and an address that belongs to Companion Intelligence: its own, or a name under its domains. The pairing page refuses all of these before it sends you there, saying what to set, except a name under CI-Portal's domains, which only CI-Portal knows (`tests/unit/server/portal_pairing.test.ts`). | Set by the Hub when the app is exposed (to confirm for this app). |
| `APP_LOCAL_DOMAIN`, `APP_DOMAIN`, `APP_BASE_HOST` | unset | More names the API answers to; a request for any other dotted name that no setting gives is refused with `421` (`server/host_check.ts`; `tests/unit/server/host_check_server.test.ts`). | Set by the Hub for every app: the `<app>.<LOCAL_DOMAIN>` name its router and the Cloudflare tunnel reach the app by, the app's public name or the Hub's LAN host and port, and the host of `APP_BASE_URL` ([COMPANION_HUB.md](docs/operations/COMPANION_HUB.md#the-names-the-api-answers-to)). |
| `HUB_GATEWAY_ALLOWED_HOSTS` | unset | More names the API answers to, comma-separated; an entry after a leading dot, such as `.ts.net`, stands for every name under it. Unset while one of the three above is set (a Hub that writes no list), the API answers `host.docker.internal` and every name under `.ts.net`, `.local`, `.lan`, `.home`, `.home.arpa` and `.internal` (`server/host_check.ts`; `tests/unit/server/host_check.test.ts`, `host_check_server.test.ts`). | Set by the Hub v0.3.17 and later for every app: its tailnet names (`.ts.net`, for Private VPN's `tailscale serve`), `host.docker.internal`, the Private VPN router's `<app>.<store>`, the tunnel's name, and the LAN suffixes when the app's port is open on the network ([COMPANION_HUB.md](docs/operations/COMPANION_HUB.md#the-names-the-api-answers-to)). |
| `HUB_TRUSTED_PROXY_CIDRS` | unset: this machine only | The proxies whose `X-Forwarded-For`, `-Proto` and `-Host` the server believes, comma-separated addresses or ranges such as `172.18.0.5/32` or `fd00::/8`. A loopback peer (Vite, `vite preview`, any proxy on this machine) is always believed; every other peer's forwarded headers are ignored, so nobody who reaches the API's port directly chooses the address a sign-in is sent back to, the rate-limit bucket it is counted in, the address the device approval page shows, or a cookie's `Secure` flag. From a trusted proxy the client's address is the nearest `X-Forwarded-For` entry that is not a trusted proxy, the connection is HTTPS when the last `X-Forwarded-Proto` entry says so, and a forwarded host counts only when it is a name the API answers to. List every proxy between the client and the API. The walk stops at the first address that isn't listed, so a proxy left out behind a listed one is read as the client. With `SCAN_REQUIRE_AUTH=public` the internet clients it forwards for then get past the gate. An `X-Forwarded-For` entry on loopback is believed only while every hop after it, the connection included, is loopback too, so that it can only be this machine. Past a listed proxy on another machine the walk stops at that machine's own address, whether that is its loopback entry or the address it is listed at. So a listed machine that runs two proxies of its own (Caddy, then nginx on its loopback) is the client of every request through them, with one sign-in budget between them. There, point the outer proxy at this server, or have the inner one pass `X-Forwarded-For` on as it got it instead of appending to it (nginx: `proxy_set_header X-Forwarded-For $http_x_forwarded_for`). The second way lets anything else on that machine that reaches the inner proxy name its own address again. An entry that is neither an address nor a range is left out, with a warning at start (`server/forwarded.ts`; `tests/unit/server/forwarded.test.ts`, `forwarded_server.test.ts`). | Set by the Hub v0.3.2 and later for every app: Traefik's address on the Hub network and the edge hops before it (cloudflared, the Tailscale sidecar), each as a `/32`, and left out when it can vouch for none ([COMPANION_HUB.md](docs/operations/COMPANION_HUB.md#the-proxies-in-front-of-the-app)). |
| `PORTAL_OIDC_ALLOWED_EMAILS` | empty, which admits nobody | Comma-separated allowlist of signed-in emails. Fails closed, for a Portal device token (below) as for every sign-in (`tests/unit/server/portal_device_token.test.ts`). Each account may edit every Place on the server, and **the first email is the server's owner** (see [Strict world authorisation](#strict-world-authorisation)). | The app form's allowlist field. |
| `HUB_DEVICE_ID` | unset | The Hub's device id. With sign-in on, the data routes take a CI-Portal access token whose `aud` names `urn:ci:device:<HUB_DEVICE_ID>` ([Portal device tokens](#portal-device-tokens)). Unset, and `PORTAL_APPLIANCE_AUDIENCE` unset too, they take the tokens addressed to the server's pairing with the Companion Account, and none before it is paired. Set, there is nothing to pair: the pairing page says so and refuses. | Set by the Hub for every app once the Hub is registered with the Portal (Companion-Hub `app.helpers.ts`). |
| `PORTAL_APPLIANCE_AUDIENCE` | unset | The appliance this server is, for a server outside a Hub: `urn:ci:device:<id>`, or the bare id, which becomes that URN. Wins over `HUB_DEVICE_ID`, and over a pairing, which is then kept but not read. A value with a space or a comma names none, and the data routes then take no Portal token, not even one addressed to a pairing. It names the appliance by hand, without pairing: the value is the resource value CI-Portal shows once the server is added there as a Companion Scan server ([Portal device tokens](#portal-device-tokens)). | Not set by the Hub. |
| `PORTAL_DEVICE_CLIENTS` | `companion-unity-scan` | Comma-separated OAuth clients whose Portal tokens the data routes take, matched against the token's `azp`. | Not set by the Hub. |
| `PORTAL_ML_DSA_REQUIRED` | unset: required | Portal tokens must be signed ML-DSA-65 (post-quantum), and Ed25519 ones are refused (`tests/unit/server/portal_device_token.test.ts`). `off` takes Ed25519 ones too: only for a CI-Portal that has no ML-DSA-65 key. | Not set by the Hub. |
| `SESSION_SECRET` | a key the server keeps | Signs the sign-in session: the browser cookie and the native shell's token. Unset, the server makes a key on its first start with sign-in on and keeps it in the worlds folder (`WORLDS_DIR/.session-secret`, readable by its owner alone), so a restart signs no one out; deleting the file signs everyone out. Set it to choose the key yourself. | Not set by the Hub. |

When Companion Hub hosts the scanner, the Hub fills the memory and inference values from the app's store manifest (`hub_integration` in `ci-web-xr-scan/config.json` in the CI-Marketplace repo), so nobody types them by hand. The Hub writes the memory values after a completed connect. The app form also has advanced fields for an external Companion Memory, which you can fill instead. The server reads its memory settings once at boot, so a connect needs a server restart. Whether the Hub restarts the app itself is to confirm.

### Companion Account sign-in

**Already paired on a phone?** Open **Settings → Account** for **Scan sign-in QR**, **Enter code**, **Switch account** and **Sign out**. You can cancel a new invitation and keep the current account. [See the account screen](docs/images/screens/current/account.png) · [Pairing checks](tests/mock-pair-entry.spec.ts)

**Sign in a phone or headset.** On a signed-in computer, open **Sign in another device** or
`/pair.html`. Use **Enlarge QR code** to make the same invitation easier to see. Keep the tab
open and choose **Scan sign-in QR** on the phone or **Scan QR** on Quest. For manual entry,
type the eight letters below the QR on the receiving device. With **Quick approval**, compare
the six digits and approve on the computer. For **Scan server** or **CI-Portal** approval,
compare the new letters and use the approval link. Repeat with a fresh QR for each device. On a
[Companion Hub](docs/operations/COMPANION_HUB.md#how-the-apps-reach-scan-on-a-hub) you need no computer. Choose
**Sign in with Companion Account** on the phone or **Use phone** on Quest.
See [Quest sign-in](docs/targets/meta-quest.md#sign-in-and-scan) and [pairing tests](tests/mock-qr-sign-in.spec.ts).

The sign-in endpoints (authorize, token, userinfo and JWKS) are not set by hand. The server reads them from CI-Portal's OpenID metadata, at `${OIDC_ISSUER_URL}/.well-known/openid-configuration` or, where CI-Portal serves it under its auth routes, at `${OIDC_ISSUER_URL}/api/auth/.well-known/openid-configuration`. It accepts the metadata only if its issuer is `OIDC_ISSUER_URL`, every endpoint is on that origin, and PKCE S256 is offered. The boot log says what it found. If neither location can be read, the server uses the usual `/api/auth/` paths and logs a warning. `PORTAL_OIDC_JWKS_URI` overrides the JWKS URL only.

Sign-in is off unless `PORTAL_OIDC_ENABLED` is on. The first-run control starts it at `/authenticate/oidc?redirect=/`, which returns to the scanner after CI-Portal, on the Place the scanner was opened on when its address names one (`?project=`, `?world=`: only those two are carried, and only as well-formed names; `tests/unit/server/phone_scan_link.test.ts`). A direct visit to `/authenticate/oidc` ends in the default world's editor, with no token in the address. When sign-in is off, the only sign-in route registered is `/authenticate/status`. A native shell starts the same sign-in with `shell=1`, a PKCE challenge and a `state` of its own, which the server hands back beside the code so the app can ignore a return it did not ask for, and gets its session from `POST /authenticate/shell/exchange`; see [mobile/README.md](mobile/README.md#companion-account-sign-in). The desktop app sends `shell=desktop` instead, and the server hands its code back at `computer.ci.scan.desktop://auth` rather than the phone app's scheme. CI-Portal only ever redirects to the Scan server's own `/authenticate/oidc/callback`, so neither app scheme is registered with the Portal.

An app that cannot come back from a browser, such as the Unity apps on a Quest 3, an XREAL Aura or a phone, signs in with a code instead (`server/device_sign_in.ts`, the OAuth device grant of RFC 8628). It asks `POST /authenticate/device/code` for a code and shows it beside a QR of the approval page. The person opens `/authenticate/device` on a phone or laptop, signs in with their Companion Account as usual, checks that the code matches, ticks that the device is with them and that they started the sign-in, and approves. The app's next poll of `POST /authenticate/device/token` gets the same session token a shell exchange hands out. A code lasts five minutes and works once: 8 letters, with no digits and no I, L, O or U. The app polls no faster than its interval (5 seconds); each early poll adds 5 seconds, and the third burns the code. The server checks the client ID against `DEVICE_CLIENTS`. The Quest app uses `companion-unity-scan` for this grant. The approving phone has to reach this server, so on a tailnet install it has to be on the tailnet too.

**A pasted session token (the Unity apps' fallback).** The Unity apps also take a token typed into their settings, `Companion.Token.ScanServer` (or `COMPANION_SCAN_SERVER_TOKEN` in their environment), and send it as `Authorization: Bearer` when no Companion Account is signed in on the device. The server has no token of its own for that field: what works there is a session token, the one the device grant hands out, which the guard takes like any other session of an allowlisted account (`tests/unit/server/device_sign_in.test.ts`, `tests/unit/server/scan_session_guard.test.ts`). To get one without the app, run the device grant from a terminal with the Unity Scan app's id: `POST /authenticate/device/code` with `client_id=companion-unity-scan`, open its `verification_uri_complete` in a browser signed in with an allowlisted account and approve, then `POST /authenticate/device/token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code`, the `device_code` and the same `client_id`, no faster than every 5 seconds, until the answer carries `access_token`. The token lasts seven days. It outlives a restart, since the key that signs it is kept (`tests/unit/server/session_secret.test.ts`), and stops working when that key changes: the `.session-secret` file deleted or `SESSION_SECRET` changed, which ends every session. Taking its account off `PORTAL_OIDC_ALLOWED_EMAILS` ends it at the next request. Signing out ends that token alone on this server: `POST /authenticate/logout` with it as `Bearer` puts the token's own id on a list of signed-out sessions until the token would have expired, and the browser that approved it stays signed in. The list is kept in the worlds folder (`WORLDS_DIR/.session-revocations`, readable by its owner alone), so it outlasts a restart (`server/session_revocations.ts`; `tests/unit/server/session_revocations.test.ts`, `tests/unit/server/device_sign_in.test.ts`). The answer's `revoked` says whether a session was ended. A token signed before sessions had ids has none, and lasts its seven days.

Once sign-in is on, the API needs a Companion session. The session comes as the browser cookie or as a `Bearer` token from an app (the phone and desktop apps, the Unity apps), and never in a URL: a session sent as `?token=` is refused. A request that cannot carry a header (a socket, a map tile, a link that opens in the person's browser) carries a URL token instead, which a signed-in app asks `POST /authenticate/url-token` for. It opens one path, or the files of one scan, for one use (a `GET` or `HEAD`, or a socket's opening request), for five minutes, and the guard accepts it there alone (`tests/unit/server/scan_session_guard.test.ts`, `tests/unit/server/ws_upgrade_routes.test.ts`). The data, write and compute routes (scans, sessions, projects, uploads, ingest, inference, jobs, events) answer `401` without a session or such a token, and `/health`, `/authenticate/*` and the app bundle stay open. One world's routes (`/worlds/<slug>…`) take that world's token in place of a session, so a share link works without an account. The table under [Strict world authorisation](#strict-world-authorisation) says what each route needs. A request with neither gets `401` (`code: "needs-session"`). One with a token that is none of the world's members gets `403`. Both get the same answer whether a world of that name exists or not, so it does not tell anyone which Places there are. A signed-in account gets `404` for a world that does not exist. The assist reads and the compute routes ask for their own credential first and answer as before (`tests/unit/server/world_reads_sign_in.test.ts`). `SCAN_REQUIRE_AUTH=1` applies the same gate with sign-in off. No session can be made then, so only a world's token gets a request through, on that world's routes alone. The tokens are in each world's file in the worlds folder (`WORLDS_DIR/<slug>.json`). The server's own worlds, `default` and a Place's `project-<id>`, are built there by the first request that names them, even one that is refused. A public Scan needs sign-in on. `SCAN_REQUIRE_AUTH=public` is a backstop for a server that is not meant to be public: with sign-in off, the data routes and every `/worlds` route answer this machine and private networks (loopback, 10/8, 172.16/12, 192.168/16, 169.254/16, the 100.64/10 a tailnet uses, and IPv6's unique-local fc00::/7 and link-local fe80::/10) and answer `403` to a request from anywhere else, or to one that came through a Cloudflare tunnel or Tailscale Funnel (`server/public_gate.ts`; `tests/unit/server/public_gate.test.ts`). A tunnel on the same machine in front of Vite (Funnel, ngrok, Caddy) needs no listing: Vite hands the server the `X-Forwarded-For` the tunnel writes in a header of its own, which the gate reads only to refuse, so an internet client the tunnel names gets `403`. Sign-in and its per-address budgets still count each caller of Vite as the address it connected from, since a relay that names no client looks the same as a tunnel and its client could write anything. A caller on another address, such as a proxy on the LAN or one on the same machine that opens Vite by its LAN or tailnet name, is refused in the same way when it names an internet client. A proxy listed in `HUB_TRUSTED_PROXY_CIDRS` in front of Vite is read as one in front of the server is (`tests/unit/server/sign_in_vite_server.test.ts`, `tests/unit/server/forwarded.test.ts`). The desktop app's phone server puts the `X-Forwarded-For` a tunnel in front of it wrote into that same header of its own. The gate reads it to refuse even past a listed proxy, so a tunnel on a desktop listed in `HUB_TRUSTED_PROXY_CIDRS`, or on the machine Vite runs on, cannot bring an internet client in (same tests). Behind a proxy, list the proxy in `HUB_TRUSTED_PROXY_CIDRS`, so the server reads the client it forwards for. A proxy that is not listed reaches the server from its own address, which is private, so the gate also refuses a request whose `X-Forwarded-For` or `X-Real-IP` names an address on the internet; it reads those two headers only to refuse, never to let a request in. A relay that names no client, such as a TCP port forward, hides where a request came from, and every request through it passes (same tests). A Hub's Private VPN address keeps working: its `tailscale serve` names the visitor's tailnet address. It is off unless set, for two reasons: behind a Hub's own login (on by default from Hub v0.3.16) a person who passed that login reaches the Scan from the internet, and it would refuse them; and on a home network with IPv6 one computer can reach another by a global address, which it counts as the internet.

#### Portal device tokens

A Scan app on a headset or phone can sign in at CI-Portal itself, with the Portal's own code sign-in (RFC 8628) as the OAuth client `companion-unity-scan`, and send the Portal's access token to this server as `Authorization: Bearer`, with no exchange. With sign-in on, the data routes, `POST /authenticate/url-token` and the world routes take it as they take a session when (`server/portal_auth.ts` `portalDeviceVerdict`; `tests/unit/server/portal_device_token.test.ts`):

- its signature is one of the Portal's keys (its JWKS), made with ML-DSA-65 (`server/portal_ml_dsa.ts`); an Ed25519 one is taken only with `PORTAL_ML_DSA_REQUIRED=off`. Its issuer is `OIDC_ISSUER_URL` (or that origin's `/api/auth`);
- its `aud` names this server's appliance, the first of these that is set: `PORTAL_APPLIANCE_AUDIENCE`, `urn:ci:device:<HUB_DEVICE_ID>`, which a Hub sets, and the server's pairing with the Companion Account (below). A setting that is set but names no appliance stops there. The pairing is held in memory, read from its file at start and replaced when the server pairs or unpairs, and asked on every request, so pairing and Unpair on the pairing page need no restart; a change to the file by hand counts from the next start (`tests/unit/server/portal_pairing.test.ts`, "the pairing is held in memory"). A token that names another appliance, or none, is not read further. A server that knows no appliance takes no Portal token, and says so in its boot log;
- its `azp` is in `PORTAL_DEVICE_CLIENTS` (`companion-unity-scan` by default), `email_verified` is `true`, and it has not expired (about an hour; the app refreshes it at the Portal);
- its email is on `PORTAL_OIDC_ALLOWED_EMAILS`, which stays a second check as for every sign-in: an empty list admits nobody. The Portal names an appliance in a token only for a person who can reach it, when the code is approved and again at every refresh (CI-Portal's `canReachDevice`); whether that alone should let a person in is for the owners to decide.

**A server outside a Hub** has no Portal id of its own until it is added to a Companion Account, and pairing does that from the server (`server/portal_pairing.ts`; `tests/unit/server/portal_pairing.test.ts`). Both pairing and adding the server by hand need a CI-Portal that has Companion Scan servers (the `kind` of a self-hosted entry, CI-Portal migration `0102_self_hosted_kind.sql`). A Portal without them can do neither yet: when Pair sends you there, its page offers to add a Companion Memory, and the Scan apps never find a Memory (below), so choose Cancel there, which pairs nothing. Until it has them, the apps reach this server by its address, set on the device, and sign in with the server's own sign-in: the Unity apps with its code sign-in at `/authenticate/device`, the phone and desktop apps through the system browser (both above).

On a Portal that has them, with sign-in on and `APP_BASE_URL` set to an address CI-Portal keeps (its row above), sign in on the server in a browser with an allowlisted account, open `/authenticate/portal-pairing` and press **Pair with Companion Account**. The server sends the browser to the Portal's `/self-hosted/add` page with `kind=scan`, `APP_BASE_URL`'s origin, a name and a one-time state. There you add the server to your account as a Companion Scan server, and the Portal sends the browser back to `/api/portal-registration/callback` on that origin, with the state and the id it gave the server, `sh-` and a UUID. The server keeps `urn:ci:device:<that id>` in `WORLDS_DIR/.portal-pairing`, readable by its owner alone, with the Portal user id (`sub`) of the account that pressed Pair, and the data routes take the tokens addressed to it at once, with no restart. The state lasts ten minutes and answers once, a Cancel included; the server keeps only its SHA-256, in memory, so a restart forgets it.

The pairing serves the apps of the account that paired it. CI-Portal keeps one entry per account and address, and names an entry in a token only for the account that holds it (CI-Portal `SelfHostedMemoryService.register`; `canReachDevice` in `applianceTarget.ts`). Pairing again from the same account keeps the id: the Portal renames its entry and sends the same one back. When another allowlisted account opens the pairing page, the page says the server is paired with another Companion Account, and that **Pair again** moves the pairing to that account's own entry, with an id of its own, and cuts the first account's apps off: they stop reaching the server through CI-Portal at once ("another allowlisted account is told the server is paired with another account" in the same tests). A pairing kept before the server noted the account still works, and its page says it cannot tell whose it is ("a pairing kept before the account was noted"). **Unpair** on the same page stops taking the tokens at once; remove the server in CI-Portal too (User settings, then Self-hosted, in the account that paired it), so its apps stop offering it. Only an allowlisted session in the browser's cookie can pair or unpair, never a `Bearer` or URL token: the server has no admin of its own. A server on a Hub has nothing to pair. A pairing counts only with the Portal it was made with: after `OIDC_ISSUER_URL` moves to another Portal, pair again.

**By hand**, once CI-Portal has Companion Scan servers, open User settings, then Self-hosted, and add the server as a **Companion Scan server** (the form starts on Companion Memory), at the address the apps reach it by: an `https` origin with a DNS name, a tailnet name among them, or a loopback address for apps on the same computer; the Portal takes no other IP address. Set `PORTAL_APPLIANCE_AUDIENCE` to the resource value the Portal then shows, `urn:ci:device:sh-…`, and restart. A server added as a Memory gets a resource value too, but the Scan apps look for their server among Scan servers (`slug=ci-web-xr-scan`), and the Portal never lists a Memory there, so they never find it (CI-Portal `docs/ACCOUNT_MANAGEMENT.md`, "Self-hosted Memories"; its `apps/hono-app/test/ListMyApps.spec.ts`, "never lists a Scan server as a Memory, or a Memory as a Scan server"). Either way, set `OIDC_ISSUER_URL` to the origin of the Portal the apps sign in at, `https://hub.ci.computer` unless they were pointed at another (the PORTAL SIGN-IN CONTRACT; `DEFAULT_PORTAL_URL` in `src/shared/portal-device-sign-in.ts`, the Unity apps' `ScanApp.DefaultPortal`): a token's issuer is the Portal origin it was issued at, and a token from any other issuer is refused (`tests/unit/server/portal_device_token.test.ts`, "another issuer").

`GET /authenticate/whoami` answers such a token with `via: "portal-device"`, or `403` when it names this appliance and fails the client, email or allowlist check. A URL token made from one ends no later than it. The session cookie is only ever this server's session, and the code sign-in's approval page reads only the cookie, so a token of an hour never becomes a session of seven days. Signing out with it (`POST /authenticate/logout`) ends it on this server at once. The app is to revoke its grant at the Portal as well (RFC 7009), which this server never sees. The server's own code sign-in above stays for a server that does not know its appliance.

#### Who made a scan

A capture session or an uploaded scan made by a signed-in request records its owner, the account's Portal user id (`sub`) and email: in the session's `session.json` (`POST /sessions`, `/ingest-video`, `/ingest-photos`) and in an uploaded scan's sidecar (`POST /upload-scan`). `GET /scans` gives every scan an `owner`: `null` for one made by a request with no session (as on an install with sign-in off) or before owners were kept, and a scan made from a session shows that session's owner. `GET /sessions` returns each session's record, with `owner` when it has one. `?mine=1` lists only the caller's own, matched on `sub`, and nothing for a request with no session; the lists are unchanged without it. A client cannot set `owner`: one sent in an upload's metadata is dropped. A signed-in upload records its owner whatever its metadata: metadata that is not JSON, which nothing on the server reads, is stored as the owner's record alone, and with sign-in off it is stored as it came (`server/scan_owner.ts`; `tests/unit/server/scan_owner.test.ts`).

Update a server that has sign-in on together with the phone and desktop apps, or before them. An app from before URL tokens puts its session in `?token=` on those requests, which an updated server refuses, so its pictures, download links and live sockets get `401` there; its other requests carry the session as `Bearer` and still work. An app with URL tokens asks an older server for one and gets `404` while `/authenticate/status` says sign-in is on. It then sends those URLs without a credential, which that server refuses as well, and its console says to update the server (`tests/unit/node/url_token.test.ts`; [mobile/README.md](mobile/README.md#companion-account-sign-in)).

#### Strict world authorisation

**Turning sign-in on also turns on strict world authorisation.** Sign-in is on when `PORTAL_OIDC_ENABLED` is on and `OIDC_ISSUER_URL` is set, and no flag turns strict mode off while it is (`server/wp-a-auth.ts`, `tests/unit/server/wp-a-auth.test.ts`). With sign-in off, `WORLD_STRICT_AUTH=1` turns strict mode on by itself, and `SCAN_REQUIRE_AUTH=1` turns it on together with the session gate. Only the value `1` turns either flag on.

A world token is the token in one of a world's share links (owner, editor, commenter, viewer or scanner), sent as `?token=` or `Authorization: Bearer`. A Companion session is not a world token, but the account it belongs to **holds a role on every world on the server**: an **editor**, and the **owner** for the first email on `PORTAL_OIDC_ALLOWED_EMAILS` (`server/world/world_access.ts`, "Accounts"). A session counts from the session cookie of a browser and from the `Authorization: Bearer` of an app, never from `?token=`: a session sent there is refused like any token that is not the world's (`403`, `tests/unit/server/server_core_world_access.test.ts`). A caller holds the higher of its link's role and its account's, and a stale link beside a signed-in account is not a refusal. The account role exists only while sign-in is on. In strict mode:

| Request on one world (`/worlds/<slug>…`) | What it needs |
|---|---|
| `GET` of the record, `/patches`, `/comments`, `/jobs` | **Sign-in on:** a viewer token or higher, or a signed-in account. A caller with neither gets the session guard's `401` (`code: "needs-session"`). **`SCAN_REQUIRE_AUTH=1` with sign-in off:** a viewer token or higher. A caller with none gets the same `401`. **`WORLD_STRICT_AUTH=1` alone:** nothing. The record holds the world's name, location, scans, Things and comments. Its share tokens are blanked for a caller with no token. |
| `GET /frames/:scanId`, `GET /inventory`, `GET /summary.md`, `GET /export.glb` | A viewer token or higher, or a signed-in account |
| `GET /scans/:file`, `GET /scans/:file/manifest`, `GET /scans/:file/layers`, `GET /scans/:folder/:frame` (the files of a scan the Place lists: see below) | A viewer token or higher, or a signed-in account |
| `POST /comments` | A commenter token or higher, or a signed-in account |
| `GET /share`, `POST /patches`, `POST /patches/revert`, `POST /neighbour-match`, `POST /jobs` | An editor token or higher, or a signed-in account |
| `PUT /scans/:scanId/geo-pose`, `PUT /scans/:scanId/details` (a scan's place on the map, its name and notes) | An editor token or higher, or a signed-in account. Their `GET`s ask for what the record's `GET` asks for. |
| `POST /members` (an agent key) | An editor token or higher, or a signed-in account |
| `POST /members/:memberId/revoke` | The owner token or the owner account, also without strict mode |

With sign-in on, `/scans/<file>` itself asks for a Companion session, which a person who opened a view, comment or edit link does not have. The link's token reads a scan's files through the Place instead, with `GET /worlds/<slug>/scans/…` (`server/world/place_scan_files.ts`; `tests/unit/server/place_scan_files.test.ts`): the scan's GLB and the optimizer's copy and previews of it with their manifest, its trained splat (`.splat.ply`, `.compressed.ply`, `.sog`) with the manifests of the runs that made it, its layers (`.lidar.glb`, `.splat.glb`) and their list, its floor plan (`.floor-plan.json`, `.svg`, `.dxf` and the manifest), the files the editor's detection layers read (`.interactions.json`, `.splat-detect.manifest.json`, `.panoptic.detections.json`, `.panoptic-lift.manifest.json`), and a person capture's 4D sequence (`.4d-capture.manifest.json` and the frames in `<scan>.4d/`). Only a scan the world lists and files under its own Place is served, with the files made from it, and one whose deletion has been asked for is not. The editors (`src/viewer/viewer.ts`, `src/viewer/xr-world.ts`) ask there once `/scans` has refused a page that holds a link's token, and a signed-in person with or without a link keeps reading `/scans` (`tests/unit/server/editor_share_scans.test.ts`, `tests/unit/server/editor_place_scan_files.test.ts`, `tests/mock-guest-scan-files.spec.ts`). What a link's token still does not read: the scan's sidecar (it names who made the scan), the solver's log, the RoomPlan room, a camera frame, a detection's photo crop, and the files made on request (the LAS point cloud, the layered GLB), which stay behind the session on `/scans`.

The photos those routes name are keyframes, served by `GET /sessions/:id/keyframes/:file` behind the session gate. Where the gate is on, that route also opens with a viewer token or higher of a world that lists a scan of that session filed under its own Place, so a person a Place was shared with sees its photos without signing in. A token of another world opens none of them. Neither does the default world's for a scan since filed into a Place, which the default world still lists. That token reads none of its frames (`/frames` answers 404) and none of its things in `/inventory` or `summary.md` either. A signed-in account reads them as before. It opens no other session route, nor the measured depth map beside a photo. A token no world holds is refused without reading a world file (`server/world/world_token_index.ts`). An agent key, scoped or legacy, opens none of a world's routes and no photo: it works only on the agent MCP endpoint and the scan assist reads (`tests/unit/server/world_photo_access.test.ts`).

So a signed-in person who opened the editor with no world token, as the scanner and the apps open it, can read the world and save to it, comment, queue jobs and make agent keys. With a session alone, only the owner account sees its own owner link and may revoke a key. Only it may delete a Place too (`DELETE /projects/:id`), the one account the apps offer **Delete place** to: a Place records no account that made it, so another account is refused with `403` even for a Place it made. A merge (`POST /projects/:id/merge`) removes one of the two Places with its world and its notes, so it is the owner's alone as well. A world's link beside its session changes nothing (`tests/unit/server/walk_owner_deletes.test.ts`). What an account writes is named by a short digest of its subject, never its email or name, because whoever holds one of the world's links reads its patches and comments. A person who is not signed in is refused as before, and the editor says to sign in. A sign-in started by visiting `/authenticate/oidc` directly ends in the editor at `/editor?world=default` with nothing else in the address: the session cookie it has just set is what the editor works from, so no owner link, or any other token, is put in the address bar, the history or a screenshot. A sign-in that carries a return address (`?redirect=`, a path on this server only) ends there, and an app's sign-in ends in the app, as before. These rules are held by `tests/unit/server/server_core_world_access.test.ts`, `tests/unit/server/world_reads_sign_in.test.ts` and `tests/unit/server/export_route_guard.test.ts`, and for `POST /neighbour-match`, which answers every caller as `POST /patches` does, by `tests/unit/server/neighbour_match_route.test.ts`. The scan geo-pose and details routes call the same gate (`scanRouteAccess` in `server/main.ts`). Their own tests drive them with the gate stubbed (`tests/unit/server/scan_geo_routes.test.ts`, `tests/unit/server/scan_details.test.ts`); `tests/unit/server/world_reads_sign_in.test.ts` runs their reads through it.

**Making a world and whose its tokens are.** `POST /worlds` never makes a world under a name the server keeps for its own, `default` or a Place's own world `project-<id>`, which are built on their first read: it answers `400`. A world made with a `projectId` takes in that Place's scans on every read, new ones too, so the request must be an editor of the Place's own world, as the table above answers for it: an editor token of it or higher, or a signed-in account. On an install open by design a request with no token is that editor, as before; a Place that does not exist is a `404`.

With sign-in enabled, each account gets separate links for the roles it can share. This includes `default` and each Place's own world. A link still grants access to whoever receives it. Removing the issuing account from `PORTAL_OIDC_ALLOWED_EMAILS` and restarting stops that account's links and keys. Restoring the account enables them again unless revoked or expired. A separate invitation from someone else stays valid. The owner can turn off a role to stop **every** copy of that role and keys issued through them. A directly issued account key has its own revocation control. A world read hides account details and marks stopped entries. See [world creation](tests/unit/server/server_world_create_claims.test.ts), [account checks](tests/unit/server/world_token_creator.test.ts) and [key routes](tests/unit/server/agent_mcp_key_routes.test.ts).

**Upgrading a server with sign-in enabled.** Notify recipients before restarting. Before accepting requests, Scan retires every old shared link, including owner and scanner links, even when an old link names its original creator. It also retires keys made through them, keys with no issuer and older keys indistinguishable from keys inherited from a shared editor or owner link. This can disconnect an independently configured assistant with the same issuer. After sign-in open the Place to get replacements. Send fresh invitations, re-pair affected scanners and reconnect affected assistants. Do not restore old world files on an older server during rollback. They could restore retired credentials. This change does not reset unrelated Portal sign-ins or erase previously downloaded copies. Open installations use a separate set of links. Verify the transition on disposable data with [the upgrade test](tests/unit/server/share_account_upgrade.test.ts).

**The phone-scan link and its QR** (**Scan with a phone**, under Add a room in the editor's left panel) name the Place (`?world=<slug>`, and `?project=<id>` for a Place) and, with sign-in on, hold no key: the scanner page never reads `?token=`, a URL is logged and a QR can be photographed, and a phone that signs in holds a role on every Place. A phone that is not signed in is sent to the sign-in from the scanner's start screen and returns to the scanner on the same Place; the editor says so under the code, also when its own page was opened on a share link with no session, whose key is never copied into it. Only well-formed names go into the address (letters, digits, `_` and `-`). With sign-in off and the server asking for a world's key all the same (`WORLD_STRICT_AUTH=1` or `SCAN_REQUIRE_AUTH=1`), or when the server could not be asked, the link stays the scanner link the server gave, key included, with the Place named as well (`src/viewer/device-link.ts`, `phoneScan`; `tests/unit/node/phone_scan_link.test.ts`, `tests/unit/server/phone_scan_link.test.ts`).

**Six Place and scan writes ask for an editor of the world they change, on every install.** `PUT /projects/:id`, `PATCH /projects/:id/scans/:scanId`, `PUT` and `DELETE /projects/:id/georeference` and `DELETE /projects/:id` ask about the Place's own world (`project-<id>`). `DELETE /scans/:filename` asks about the scan's world: its Place's, or `default` for a scan filed under no Place. A move (`PATCH`) also asks about the world each scan leaves, so an editor of one Place cannot take a scan out of another. A withdrawal that takes the scans made from a session's frames (`DELETE /sessions/:id?withScans=1`) asks what `DELETE /scans/:filename` asks of each of those scans before it deletes any. It keeps each scan the caller may not delete and still deletes the frames, as `DELETE /sessions/:id` does for anyone. It then answers `422`, with the kept scans in `kept` and what became of the frames in `frames`: `deleted`, `gone` or, for a headset's capture registered as the kept scan, `kept`. A merge (`POST /projects/:id/merge`) moves one Place's scans into another and removes it, so it asks for an editor of both Places. `DELETE /projects/:id` and a merge also remove every other world that says it is the removed Place's (one `POST /worlds` made with its `projectId`). They ask for an editor of each of those too. A scan whose GLB and sidecar are both gone has no world of its own. `DELETE /scans/:filename` then asks for an editor of each world that still lists it. When no world does it asks for none, so asking again after a deletion is the 404 it was. The bulk delete (`DELETE /scans?confirm=delete-all`) asks for an editor of the world of every stored scan. With no stored scan it still deletes every session's camera frames, which no world's token vouches for, so in strict mode it then asks for a signed-in account. They ask as `POST /worlds/<slug>/patches` does: an editor or owner token of that world, as `?token=` or `Authorization: Bearer`, or a signed-in account. A viewer, commenter or scanner token of that world is a `403`. In strict mode a request with no token is a `401`, while another world's token is a `403`, as is a token the server cannot check. With sign-in off and neither strict flag set, a request with no token is still the open install's editor. So is one whose token is none of the world's members: another Place's link, which the editor page sends with every request, or a Companion session that a server with sign-in off cannot check. It counts as no token there. A member's token keeps its role, so a viewer's link still cannot rename its own Place (`tests/unit/server/place_write_roles.test.ts`). The `/worlds/<slug>` routes still answer `403` to a token that is none of the world's members.

**Strict mode covers nothing else outside the `/worlds/<slug>` routes.** The other Place (`/projects`), scan, session and `/process-scan` routes never ask for a world token, except the two below, and some of them change or delete a world. Among other things, a caller they admit can queue a job into a Place's world (`POST /process-scan`) even though `POST /worlds/<slug>/jobs` refuses that caller (`tests/unit/server/server_core_world_access.test.ts`). Who they admit:

- **Sign-in on:** any account on the allowlist, with its session and no world token.
- **Sign-in off, `WORLD_STRICT_AUTH=1` alone:** anyone who can reach the server, with no credential. They can also create worlds that belong to no Place (`POST /worlds`). This flag does not protect a shared server: turn sign-in on.

**The two exceptions: a Place's visual maps (ADR 0018, wave 22 ticket 0004).** `PUT /projects/:id/vps-maps/:revisionId/status` and `DELETE /projects/:id/vps-maps/:revisionId` ask for an owner token of the Place's own world (`project-<id>`, the world `GET /projects/:id/world` reads) on every install, an open one included, whatever the strict flags say. The token comes as `?token=` or `Authorization: Bearer`, and only an owner whose record is neither revoked nor expired counts:

| Caller | What the two routes answer |
|---|---|
| No member token, on any install | `401` |
| A viewer, commenter, editor or scanner token | `403` |
| A token that is no member's of this world: a revoked or an expired owner token, another world's | `403`, and `401` beside a valid session, which reads as a request with no member token (F-05) |
| The owner token | Let in, to the route's own answers |
| **Sign-in on:** a Companion session alone | `401`: a session is never an owner token, and the owner account is none either: these two routes read no account. The `/projects` session guard runs first, so a write needs the session and the owner token both |

`GET /projects/:id/vps-maps` asks for no token, as `GET /projects/:id` asks for none. Nothing hands an owner link out yet (Share offers view, comment and edit links), so these two routes can be used only by someone who can read `worlds/project-<id>.json` on the server; how an owner gets the link is an open decision of wave 22. The routes that ask for no owner token can still make a Place's maps stale (`PUT /projects/:id/spatial-frame`) or delete them (a session's deletion; a scan's or the Place's, for an editor of its world), as retention requires. These rules are held by `tests/unit/server/vps_map_routes.test.ts`.

---

## Project Structure

```
.
├── index.html                # AR scanning app entry point
├── viewer.html                # Standalone 3D viewer / World Editor entry point
├── scanner.html               # Share-link scanner redirect entry point
├── webxr.html                 # WebXR-forced runtime entry point
├── xr-world.html              # Headset world editor (immersive-vr) entry point
├── ar-hittest-sphere.html     # 8th Wall hit-test prototype (diagnostic)
├── ar-ground-anchor.html      # Ground-anchor calibration prototype (diagnostic)
├── download_models.py         # ONNX model download helper
├── vite.config.ts             # Vite + Tailscale HTTPS config (also the Rollup multi-page build input)
├── playwright.config.ts       # Playwright project configurations
├── package.json
├── tsconfig.server.json       # Type-check config for server/ and scripts/*.ts (npm run typecheck:server)
│
├── server/                    # All server-side modules, run by Node 26 as TypeScript (grouped out of the repo root)
│   ├── main.ts                #   HTTP + WebSocket routes, CORS allowlist, capability-token auth
│   ├── inference.ts           #   Engine-agnostic inference (ollama / onnx / mock)
│   ├── prompt.ts               #   VLM prompt builder + JSON parser
│   ├── jobs.ts                 #   Legacy Job/OptimizeScanManifest shapes (queue retired — ADR 0003)
│   ├── pipeline.ts             #   Scan-optimization pipeline (dedup/LOD/quantize/Draco)
│   ├── portal_auth.ts          #   OIDC "Sign in with Companion Account" (CI-Portal)
│   ├── memory_push.ts          #   CI-Server /v1/events memory push
│   ├── scan_id.ts / scan_index.ts / session_id.ts / thing_match.ts / sensenova_vision.ts / exec_probe.ts
│   ├── repo-root.ts            #   REPO_ROOT — resolves paths outside server/ (scripts/, public/models/)
│   ├── migrations/             #   migrate_jobs.ts, migrate_scan_ids.ts (one-shot data migrations)
│   ├── world/                  #   world_job_pump.ts (serial by default), world_lock.ts,
│   │                           #     world_membership.ts, world_prune.ts
│   ├── splat/                  #   splat_train.ts, spirula_train.ts and splatkit_train.ts
│   │                           #     share the splat-train job type. splat_detect.ts
│   │                           #     (OWLv2), splat_finish.ts (@playcanvas/splat-transform),
│   │                           #     splat_clean.ts (its opt-in clean-up of faint blobs),
│   │                           #     splat_align.ts, splat_train_dataset.ts
│   ├── colmap/                 #   colmap_poses.ts (pose solve + quality verdict), colmap_model.ts
│   ├── panoptic/               #   panoptic_scan.ts, panoptic_segments.ts, panoptic_lift.ts
│   ├── person4d/               #   person_4d.ts (off-box 4DAnyone delegation — ADR 0006)
│   ├── vps/                    #   vps_map_write.ts, vps_map_deletion.ts, vps_map_routes.ts (a Place's
│   │                           #     visual map revisions: their writers, deletion and owner routes, ADR 0018);
│   │                           #     vps_worker.ts (the private OpenVPS worker's client and skip contract)
│   └── lingbot-map/            #   lingbot_map.ts, lingbot_map_glb.ts (LingBot-Map reconstruction glue)
│
├── public/
│   ├── xr.js                  # 8th Wall SLAM engine (committed; separately licensed)
│   ├── manifest.json          # PWA manifest
│   ├── sw.js                  # Service worker (precache + offline write queue)
│   ├── icon-192.png           # app icons, drawn by npm run gen-icons (scripts/generate-icons.mjs)
│   ├── icon-512.png           #   the plain mark: the browser tab's
│   ├── icon-web-192.png       #   "Scan Web", the installed web app's, with its badge
│   ├── icon-web-512.png
│   ├── icon-maskable-512.png  #   maskable variant: the design sits inside the safe circle
│   ├── apple-touch-icon.png   #   iOS home-screen icon (180 px, opaque)
│   ├── camera-check.html / compass-bench.html / smoke.html   # device diagnostic pages
│   ├── models/                 # ONNX model files for INFERENCE_MODE=onnx (gitignored, 2.2GB;
│   │                           #   populated by download_models.py; also what the browser
│   │                           #   downloads for on-device inference — see "Inference" below)
│   └── resources/              # 8th Wall worker scripts + tflite models
│
├── scans/                     # Uploaded .glb scan files (created at runtime, repo root)
├── worlds/                    # World manifests, edit patches, and queued jobs (created at runtime)
│
├── src/                        # Frontend — unaffected by the server/ regrouping above
│   ├── main.ts                #   Frontend app bootstrap
│   ├── pwa.ts                  #   Service-worker registration + offline write queue
│   ├── ar/                     #   provider.ts, eighthwall.ts, webxr.ts, native.ts (ScanAR),
│   │                           #     native-bridge.ts, runtime-select.ts, scanner.ts
│   ├── capture/                 #   capture.ts, auto-capture.ts, keyframes.ts, quality-monitor.ts
│   ├── inference/                #   router.ts, server.ts, webgpu.worker.ts, prompt.ts,
│   │                               #     lfm-driver.ts, model-provisioning.ts
│   ├── scene/                   #   store.ts, pointcloud.ts
│   ├── spatial/                  #   resolver.ts  (2D bbox → 3D world position)
│   ├── export/                    #   gltf.ts, summary.ts
│   ├── ui/                        #   overlay.ts, panel.ts, history.ts
│   ├── viewer/                     #   editor + layers: viewer.ts, editor.ts, assets.ts,
│   │                               #     geomap.ts, lingbot-map.ts, livefeed.ts, measure.ts, measure-area*.ts,
│   │                               #     splat-toolbox.ts, splat-viewer.ts, splat-layer.ts,
│   │                               #     splat-detect-layer.ts, xr-world.ts (headset editor)
│   ├── world/                      #   types.ts (WorldProject/ScanManifest/LayerManifest/EditPatch),
│   │                                #     geo.ts, layers.ts, vps-maps.ts (the visual map revision rules)
│   ├── geo/                         #   geo-tracker.ts  (device geolocation tracking)
│   ├── project/                      #   project-store.ts
│   ├── rtc/                           #   broadcaster.ts  (WebRTC live geometry)
│   ├── debug/                          #   remote-log.ts
│   ├── shared/                          #   cv-palette.ts, test-homes.ts, session-id.ts
│   └── test/                             #   webxr-emulation.ts
│
├── scripts/                   # Node, shell and Python dev scripts — see Development Scripts below
│
├── tests/
│   ├── *.spec.ts               # Playwright specs (AR flow, API/CV-mock, house-readiness,
│   │                           #   test-homes, video-ingest, e2e-suite, editor/lingbot/splat
│   │                           #   mocks, webxr-emulated, xr8-scan, project, server) + fixtures/, support/
│   └── unit/
│       ├── server/             #   The server unit suite (node:test) — inference_mock, lingbot_map,
│       │                       #     memory_push, portal_auth, scan_index, session_id, splat_*, …
│       └── node/               #   Node unit suites — detection_store, editor_pick, glb_provenance,
│                                #     lingbot_map_glb, pipeline_detection_graph, resolver
│
├── mobile/                    # Capacitor 8 shell: the Android and iOS apps (ScanAR plugin)
├── desktop/                   # Tauri 2 desktop app: the editor and viewer; serves the scanner to phones
├── deploy/                    # systemd units, launchd agents + env template for a persistent deployment
├── docs/                      # adr/, factory/ (ticket waves + the atlas), operations/, pipelines/,
│                               #   product/, targets/ (one page per device target), testing/
├── video/                     # Self-contained marketing/capture tool (own package.json)
├── subsystems/4d-capture/     # Off-box 4D person reconstruction (ADR 0006; own package.json)
├── subsystems/osmo-ble/       # Self-contained BLE gimbal-control subsystem (own package.json)
├── subsystems/scan-assist/    # Read-only MCP server over one Place, off by default (own package.json)
└── subsystems/vps-worker/     # Private OpenVPS worker: MapLocalizer and HLOC map builds on an NVIDIA GPU (ADR 0018; own package.json)
```

The server's unit suite lives under `tests/unit/server/`. It ran on Deno until wave 18, as
`tests/unit/deno/`, and moved with the server to Node (ADR 0016). Run it all with
`npm run test:server` (`node --test`, one file at a time; `npm run typecheck:server` type-checks
it). Its assertions come from `tests/unit/server/assert.ts`, which keeps `@std/assert`'s equality
rules, and its fake upstream servers from `tests/unit/server/http_server.ts`. The
`tests/unit/node/` suites run under `node --test` too, each with its own script:

| Suite | Script | What it covers |
|-------|--------|----------------|
| `lingbot_map_glb.test.ts` | `npm run test:lingbot:glb` | the PLY → GLB sidecar path through `@gltf-transform/functions`, which loads the `sharp` native binary |
| `pipeline_detection_graph.test.ts` | `npm run test:pipeline:graph` | the real `optimizeScan()`, on the same `@gltf-transform` packages |
| `editor_pick.test.ts` | `npm run test:editor:pick` | frontend viewer code (`src/viewer/editor.ts` + `three`) |
| `detection_store.test.ts` | `npm run test:store` | frontend code (`src/scene/store.ts`'s `indexedDB`/`navigator.storage`) |
| `glb_provenance.test.ts` | `npm run test:provenance` | frontend code (`src/export/gltf.ts` + `src/viewer/editor.ts`), transitively DOM-typed |
| `resolver.test.ts` | `npm run test:resolver` | frontend code (`src/spatial/resolver.ts` + `three`, DOM-typed `ARProvider.start(canvas)`) |
| `inference_router.test.ts` | `npm run test:router` | `src/inference/router.ts`, with `navigator` and `Worker` stubbed |
| `model_provisioning.test.ts` | `npm run test:model-provisioning` | `src/inference/model-provisioning.ts`'s pure helpers only, deliberately avoiding its `IndexedDB`/`fetch`/`navigator` module-scope code |
| `detection_gate.test.ts` | `npm run test:detection-gate` | `scripts/lib/detection-gate.mjs`, shared logic for the npm-script family (`eval-cv.mjs`, `check-detection-gate.mjs`, `accept-detection-baseline.mjs`) |
| `clock_sync.test.ts` | `npm run test:clock-sync` | `src/capture/clock-sync.ts`, which lives under `src/` with the browser code it ships alongside |
| `clip_validation.test.ts` | `npm run test:clip-validation` | `src/capture/clip-validation.ts` |
| `splat4d_window.test.ts` | `npm run test:splat4d` | `src/viewer/playback-clock.ts`, frontend viewer code |

Every suite above except `test:lingbot:glb` is wired into `npm run verify` — it runs on its own
because `@gltf-transform/functions` pulling in `sharp`'s native binary makes it the one suite
that can fail on a machine with no prebuilt binary for its platform, which shouldn't block a
routine `verify`.

CI runs `npm run typecheck:server` and `npm run test:server` only when started by hand, via
[`.github/workflows/server-ci.yml`](.github/workflows/server-ci.yml) (`workflow_dispatch`). Nothing runs it on push or PR. The pre-push hook runs `npm run verify` locally. The full containerized
smoke test (Docker build + `/health` + static UI gate) is manual via
[`.github/workflows/docker-publish.yml`](.github/workflows/docker-publish.yml), which pushes the image to GHCR only
with its `publish` input on (off by default).

---

## Development Scripts

The repo defines over 140 npm scripts (`package.json`). The most common:

> **Node ≥ 26.13.0 is required.** The server runs its TypeScript directly (`node server/main.ts`),
> and so do the scripts that import `.ts` (`scripts/generate-test-homes.mjs`,
> `scripts/generate-cv-images.mjs`, `scripts/smoke-pipeline.mjs`): Node strips the types, and
> there is no build step. `.node-version` (26.15.1) is read automatically by the version managers
> that support it (fnm, nodenv, Volta); nvm and asdf read their own files (`.nvmrc`,
> `.tool-versions`), so on those you either configure them to read `.node-version` or select
> 26.15.1 yourself (`nvm install 26.15.1`). `engine-strict=true` in `.npmrc` is the backstop either
> way — it makes `npm ci` refuse rather than warn. The Dockerfile's `node:26.15.1-alpine` and
> `node:26.15.1-trixie-slim` tags name the same version, and so does the VPS worker's Dockerfile, so
> change them together.

| Script | Description |
|--------|-------------|
| `npm start` | Start both the API server and Vite together |
| `npm run dev` | Vite only |
| `npm run server` | The API server only, reading `.env` when there is one. It starts again when one of its files changes (`scripts/node-watch.mjs`: `node --watch`, and on Windows a watch that ignores files that were only read) |
| `npm run build` | TypeScript check + Vite production build |
| `npm test` | Playwright tests (webkit-desktop) |
| `npm run test:mobile` | Playwright tests (webkit iPhone 15 emulation) |
| `npm run test:iphone` | Playwright (WebKit, iPhone 15 profile) against the live tailnet URL; no real device, no USB |
| `npm run test:ios-sim` | Optional, on a Mac with Xcode and AXe: opens the editor in Safari on an iPhone Simulator and checks that its ? menu and Share draw. Starts and stops its own servers; not part of `verify` ([DEVICE_TESTING.md](docs/testing/DEVICE_TESTING.md#the-editors-menus-on-the-ios-simulator-run-by-a-script)) |
| `npm run test:house` | Two-story-house field-acceptance suite |
| `npm run test:box` | Self-contained browser loop — boots its own API server (`:8100`) and Vite (`:5273`) on scratch data dirs, seeds a corpus, runs the `api` + `chromium-mock` Playwright projects (or the ones `TEST_BOX_PROJECTS` names), tears it all down. Never touches the long-lived `:8000`/`:5173` servers or the real `scans/`. |
| `npm run test:mock` / `test:api` | Mock-engine + API-only test tiers |
| `npm run smoke:pipeline` | End-to-end scan-optimization pipeline smoke test |
| `npm run setup:models` | Show the recommended Ollama vision-model catalog and install the ones you want |
| `npm run bench:models` | Score Ollama vision-model candidates against the real-photograph corpus to pick `OLLAMA_MODEL` (`BENCH_MODELS=mock` for the mock-engine baseline, `CV_CORPUS=...` to override the corpus) |
| `npm run eval:cv` | Score `/infer` output against ground truth — real-photograph corpus by default, `CV_CORPUS=synthetic` for the mock-engine regression fixture |
| `npm run ingest:video` | Ingest a walkthrough video into a session scan |
| `npm run links:house` | Print the house-validation scanner/viewer links |
| `npm run gen:test-data` / `seed:test-data` | Generate / seed test fixtures |
| `npm run typecheck:server` / `test:server` | Type-check the server and its suite / run the server unit suite (`tests/unit/server/`) |
| `npm run test:splat:unit` / `test:splat:make-fixture` | The server suite's splat_train (Brush), spirula_train, splat_detect/finish/align files + Playwright fixture builder |
| `npm run test:mock:unit` | The server suite's file for the mock inference engine |
| `npm run test:lingbot:glb` / `test:lingbot:fetch-video` / `test:lingbot:make-fixture` | LingBot-Map GLB test (Node, needs `sharp`) + fixture scripts |
| `npm run gen-icons` | Regenerate PWA icons |
| `npm run qr` / `logs:watch` / `logs:iphone` | Dev QR link + log tailing helpers |

One file of the server suite runs on its own with `node --test` (e.g. `node --test tests/unit/server/splat_train.test.ts`).

---

## Server API

All endpoints are served by the API server on `:8000` and proxied through Vite on `:5173`. Port 8000 answers this machine only unless [`LISTEN_HOST`](#settings-the-server-reads) opens it, so from another machine use `:5173`.

The full, canonical route table lives in [docs/architecture.md](docs/architecture.md); the most-used endpoints:

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health` | Returns `{ status, model, mode, modelReady, engineLoadState }`. `engineLoadState` is `loading`, `ready` or `failed`. |
| `GET` | `/memory/status` | Returns `{ enabled, baseUrl, sourceSystem, reachable? }`, or `{ enabled: false, hub, reason }` when Memory isn't connected, where `hub` says the app runs on a Companion Hub (which connects Memory). Never returns the token. |
| `GET` | `/authenticate/status` | Returns `{ enabled }`: whether "Sign in with Companion Account" is on. Boolean only. |
| `GET` | `/authenticate/oidc` | Starts Companion Account sign-in when it is on. The callback, `/authenticate/whoami` and `POST /authenticate/logout` complete the flow. |
| `POST` | `/authenticate/url-token` | A signed-in app (the session as `Authorization: Bearer`, or the cookie) asks for a URL token: `{ path, use }`, where `use` is `get` or `socket`, → `{ token, expiresIn }`. The token opens `path` and the paths below it (a `path` ending in `.` opens every name that starts with it, so one token opens one scan's files) for that use alone, for five minutes and never past the session's end. Never `/`, `/authenticate…`, a query or a fragment (`400`). Not registered while sign-in is off (`404`). |
| `POST` | `/authenticate/shell/exchange` | A native shell trades the one-time code from its sign-in, with its PKCE verifier, for a session token (`{ token, email, name }`). Single use, 60 seconds. The body is at most 4 KiB (`413`). A request that names no live code is limited to 60 a minute per client address (`429`, `Retry-After: 60`); a request that names a live code is never refused for that budget. Behind Vite, or a proxy in `HUB_TRUSTED_PROXY_CIDRS`, the client's address is the one the proxy forwards; behind any other proxy it is the proxy's (`server/forwarded.ts`). This budget and every other per-address one count an IPv6 address by its /64, since one host may send from any address in it, and an IPv4-mapped one (`::ffff:203.0.113.7`) as its IPv4 address. A NAT64 address (`64:ff9b::203.0.113.7`) or a Teredo one counts as the IPv4 client it stands for, not as its translator's /64. A loopback or private address (a tailnet's, a link-local one) counts as itself. So does an address in a /64 this machine has a global address in, as a phone on the server's own home network has, read from its interfaces once a minute (`budgetKey` in `server/public_gate.ts`; `tests/unit/server/budget_key.test.ts`). |
| `POST` | `/authenticate/device/code` | An app that cannot finish a browser sign-in asks for a code: `{ client_id, device_name?, device_platform? }` → `{ device_code, user_code, verification_uri, verification_uri_complete, expires_in: 300, interval: 5 }` (RFC 8628). Only the Unity apps' ids (`DEVICE_CLIENTS`, else `400 invalid_client`). 20 per 10 minutes per client address, read as for the shell exchange (`429`), and at most 32 codes waiting at once (`503`). |
| `POST` | `/authenticate/device/token` | The app polls with `{ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code, client_id }`. Until approved the answer is a `400` with `authorization_pending`, `slow_down` (5 seconds more each time; the third burns the code), `access_denied`, `expired_token` or `invalid_grant`; once approved, a single `{ access_token, token_type: "Bearer", expires_in, email, name }`, the same session token as the shell exchange. |
| `GET`, `POST` | `/authenticate/device` | The approval page for a code. A browser without a session signs in first and comes back to the same code. The page shows the code, the app, what the device says it is and the address it asked from (as this server, or the proxy it trusts, saw it), and connects nothing until both boxes are ticked. |
| `POST` | `/infer` | Multipart `image` → `RawDetection[]` |
| `POST` | `/process-scan` | Sync scan analysis: `object-count`, `scene-description`, `floor-plan`, `mesh-cleanup`, `room-segment`. Another action is 400 and a scan this server does not store is 404. Both are refused before anything is kept ([route test](tests/unit/server/job_request_bounds.test.ts)) |
| `POST` | `/upload-scan` | Multipart `file` (.glb) + optional `metadata` (JSON) → saves to `scans/`. An optional `Idempotency-Key` header (at most 200 printable characters) names the upload: a repeat with the same key, file and metadata, with the same object photos or none, within 15 minutes gets the first reply with `Idempotent-Replayed: true`, and nothing is stored or queued again. The server keeps the last 256 keys in `scans/.upload-replays` (mode 600), so a repeat after a restart still gets the first reply (`server/scan_upload_replay.ts`; `tests/unit/server/scan_upload_replay.test.ts`, `tests/unit/server/scan_contract.test.ts`) |
| `GET` | `/scans` | Returns JSON array of `{ filename, size, uploadedAt }` |
| `GET`/`DELETE` | `/scans/:filename` | Serve or delete one stored `.glb` (+ sidecars, world refs). Deleting needs an editor of the scan's world ([Strict world authorisation](#strict-world-authorisation)). A job working on the scan is asked to stop; when it has not ended within a few seconds the delete answers 202, hides the scan at once and finishes when the job ends, and asking again answers 404 once it is gone ([PRIVACY.md](docs/operations/PRIVACY.md#5-deletion)) |
| `GET` | `/scans/:filename/capture.zip` | Download calibrated photos and poses as the signed-in recorder. An open server or an unowned walk cannot provide this [private export](tests/unit/server/room_export_access.test.ts). |
| `GET` | `/scans/:filename/estimate.glb` | Download the [experimental MapAnything cloud](docs/pipelines/mapanything.md#enable-the-optional-server-download) under the calibrated capture access checks. Stale estimates and disabled workers return 404. |
| `POST` | `/worlds/:slug/visit-comparison` | Read the [dated comparison](docs/operations/SPATIAL_MCP.md) for two visible scans with editor access. |
| `GET` | `/scans/:filename/unsplat.zip` | Download the trained PLY and an [Unsplat workspace for Blender](docs/pipelines/unsplat.md). Uses the scan session guard when enabled ([test](tests/unit/server/unsplat.test.ts)). |
| `GET` | `/scans/:filename/capture-review` | Read-only review of what is recorded about one scan: findings `{code, severity, evidence, suggestion}`, with missing evidence reported as unavailable. Behind the Companion session guard, when it is on, like the rest of `/scans`. See [docs/architecture.md](docs/architecture.md#capture-review) |
| `GET` | `/worlds/:slug/assist`, `/worlds/:slug/assist/scans/:scanId` | Only with `SCAN_ASSIST=1` (off by default): one Place, read-only, to its viewer token, for the [scan assist MCP server](subsystems/scan-assist/README.md). What it returns may reach a hosted model. |
| `POST` | `/capture/ask`, `/worlds/:slug/ask` | [Ask Companion](docs/operations/SCENE_COMPANION.md) from the green orb during a walk or in the editor. Uses a configured Hub pool, with direct evidence for recognized count and workshop questions. [Route tests](tests/unit/server/scene_agent_routes.test.ts) |
| `POST` | `/api/mcp` | Enable `AGENT_MCP=1` for the [read-only agent tools](docs/operations/AGENT_MCP.md). Start with [`scene_brief`](docs/operations/AGENT_MCP.md#ask-about-a-task) for task-specific evidence, then inspect area, seating, object details, changes or measurements. Set up from Ask an AI in the editor's Share sheet (`/agents.html`). What it returns goes on to the agent's model provider. |
| `GET` | `/api/mcp/models/:place/place.glb`, `/api/mcp/models/:place/scans/:filename` | Only with `AGENT_MCP=1`: the 3D files `get_3d_model` names, written from an allowlist on each request, for a Place's viewer token or agent key ([Agent MCP](docs/operations/AGENT_MCP.md#the-3d-model-files)). One is written at a time across the server, and another answers `503` with `Retry-After` (`tests/unit/server/agent_mcp_busy.test.ts`). |
| `DELETE` | `/scans?confirm=delete-all` | Clears test scan storage and every account's Quick captures, and prunes world manifests ([what goes](docs/operations/PRIVACY.md)) |
| `POST` | `/ingest-video` | Video-upload → session scan (no `.glb` on disk) |
| `GET` | `/sessions` | Lists sessions |
| `GET` | `/sessions/:id` | One session's record, plus `keyframeIndices`: the indices of the frames it holds, ascending. A keyframe whose upload failed leaves a gap (`tests/unit/server/scan_contract.test.ts`) |
| `GET` | `/sessions/:id/…` | Session sidecars: `lingbot-map.manifest.json`, `.point-cloud.ply`, `.poses.json`, keyframe JPEGs |
| `POST` | `/upload-summary` | Stores a scan summary |
| `GET` | `/scan-locations` | Returns geo-located scan positions |
| `GET`/`POST` | `/worlds` | List / create world projects |
| `GET` | `/worlds/:slug` | World manifest: scans, layers, members, jobs, patches (+ `.splat` sidecars) |
| `GET` | `/worlds/:slug/share` | Compatibility endpoint returning the share links scoped to one Place, only those at or below the caller's role (an owner token gets the owner link). `openInstall` is true when the world routes take a request with no token (sign-in off, neither strict flag set) |
| `POST` | `/worlds/:slug/members` | Makes an agent key: a viewer token for one agent that expires (`{ days?, label? }`, 1 to 365 days, 30 by default), taken only by the agent MCP endpoint and the scan assist reads. Editor or owner. See [Keys](docs/operations/AGENT_MCP.md#keys) |
| `POST` | `/worlds/:slug/members/:memberId/revoke` | Revokes a member: an agent key, or a share link's token, which is replaced by a new link. Owner token only, on every install; an owner cannot be revoked |
| `POST` | `/worlds/:slug/patches` | Persists transform, label, category, notes, visibility edit patches |
| `POST` | `/worlds/:slug/neighbour-match` | Matches one scan to another scan of the Place (`{ scanId, referenceScanId, placement? }`, at most 4 KB) with place-register's wall match, and answers a placement with the move and the fit (cells lined up, RMS), or a refusal with the reason, such as too little overlap. It stores and moves nothing: the editor's **Match to neighbour** shows the placement as an unsaved move, and **Accept match** saves it through `/patches`. Who may ask is decided as for `/patches`; one match runs at a time, and another answers `503` with `Retry-After` (`tests/unit/server/neighbour_match_route.test.ts`) |
| `GET` | `/sessions/:id/grounded-sam2.json` | [Grounded SAM 2, RF-DETR or EoMT](docs/pipelines/mask-engines.md) masks and optional BioCLIP 2 suggestions from the latest successful [keyframe job](tests/unit/server/grounded_sam2.test.ts). |
| `GET` | `/worlds/:slug/scans/:scanId/tagged.glb` | [Tagged scan](docs/pipelines/scan-tags.md) with edited objects, depth evidence and point associations. [HTTP test](tests/unit/server/scan_tags.test.ts). |
| `GET`, `POST` | `/worlds/:slug/scene-graph` | [Review identities, record state and relationships, and attach AR overlays](docs/pipelines/scene-graph.md). Compass reads `?projection=compass`. |
| `GET` | `/worlds/:slug/scans/:scanId/objects.geojson` | [Located tag centres](docs/pipelines/visual-positioning.md). Use `tagged.glb?includeGeoPose=1` for the same coordinates in the GLB. |
| `POST` | `/worlds/:slug/scans/:scanId/localize` | [Owner check](docs/pipelines/visual-positioning.md) using retained metric RGB-D frames. |
| `POST` | `/api/vps/localize` | [Scanner query](docs/pipelines/visual-positioning.md) against up to three private OpenVPS maps. |
| `GET` | `/scans/:filename/floor-plan.ifc` | [IFC4](docs/pipelines/scan-tags.md#building-geometry) for a metric floor plan. [Route test](tests/unit/server/floor_plan_scene.test.ts). |
| `GET`/`POST` | `/worlds/:slug/jobs` | List / queue async world jobs (`align-scan`, `semantic-pass`, `splat-train`, `lingbot-map-reconstruct`, …). A scan job whose `scanId` names no scan of the world is 404. Once 200 jobs are waiting in the world a new one is 503 with `Retry-After`. A request that a waiting job already does is still answered with that job ([route test](tests/unit/server/job_request_bounds.test.ts)) |
| `GET` | `/jobs` / `/jobs/:id` | Legacy view of `optimize-scan` jobs (shimmed from WorldJob data, shape unchanged) |
| `GET` | `/worlds/:slug/frames/:scanId` | Pose, intrinsics, RGB URL, frustum for streamed keyframes |
| `GET` | `/worlds/:slug/scans/:file`, `/worlds/:slug/scans/:file/manifest`, `/worlds/:slug/scans/:file/layers`, `/worlds/:slug/scans/:folder/:frame` | A scan of the Place, as `/scans/...` serves it, for a viewer token or higher: its GLB and the optimizer's copies, its trained splat, layers, floor plan and detection files, and a 4D sequence's frames. Only a scan the world lists and files under its own Place. [Strict world authorisation](#strict-world-authorisation) lists what is served and what is not |
| `GET` | `/rtc-signal` | WebSocket upgrade: the WebRTC signalling relay for live geometry |
| `GET` | `/events` | WebSocket upgrade: the server's event broadcast (scans, jobs, sessions) |
| `POST` | `/client-logs` | Ingests client-side log batches |
| `GET` | `/projects` | Lists projects |
| `GET` | `/projects/:id/vps-maps` | A Place's visual map revisions and their version, as stored: ids, a fit, bounds and counts, never an image, a feature or a file path. Asks for no token, as `GET /projects/:id` does |
| `PUT` | `/projects/:id/vps-maps/:revisionId/status` | The Place's owner activates (`active`) or revokes (`revoked`) a map revision, naming the `vpsMapsVersion` it read (`409` with what the Place holds otherwise). Needs the Place's owner token on every install |
| `DELETE` | `/projects/:id/vps-maps/:revisionId?expectedVersion=<n>` | The Place's owner deletes a map revision: its files, its queued jobs, its copy on the VPS worker and its record. Needs the Place's owner token on every install |

By default (sign-in off, neither strict flag set) world routes are open for local/Tailscale development. Invalid tokens are rejected, except the Companion Account token that a signed-in app sends: with sign-in off the server cannot check it, so it counts as no token there (`tests/unit/server/server_core_world_access.test.ts`). A world's record never shows another member's token except to its owner. Sign-in, `WORLD_STRICT_AUTH=1` or `SCAN_REQUIRE_AUTH=1` requires world tokens, or with sign-in on a signed-in account, for protected actions on the `/worlds/<slug>` routes, such as share-link generation, edit patches and queued jobs. With sign-in on or `SCAN_REQUIRE_AUTH=1`, reading a world's record, patches, comments and jobs needs one too. Of the Place and scan routes, the six that change a Place, move a scan or delete one ask for an editor of its world on every install. The two owner routes of a Place's visual maps ask for the Place's owner token on every install. The others ask for none: see [Strict world authorisation](#strict-world-authorisation).

**With sign-in off, nobody is given a Place's owner link.** Share gives a caller only the links at or below its own role, which on an open install is an editor's (`shareableRoles`, `server/world/world_access.ts`). So the owner's actions there (turning off an agent key, publishing a Place to Memory and sending a scan a splat made on a device) work only with an owner token read off the disk, as a Place's visual maps do. What the apps say follows that: the agents page and Share's Ask an AI page ask `GET /authenticate/status` and, with sign-in off, say that turning a key off needs sign-in instead of naming an owner (`tests/unit/node/agent_setup.test.ts`, `tests/unit/node/footprint_share.test.ts`). The Mac app says the same of sending a splat (`tests/unit/server/server_core_device_splat.test.ts`). A publish that is not the owner's gets `403` "Publishing needs sign-in, which is off on this server." (`tests/unit/server/space_publish.test.ts`).

A Place's visual maps (ADR 0018, wave 22) are kept as revision records on the Place (`Project.vpsMaps`) and as files in the Place's own data folder, `<PROJECT_MEDIA_DIR>/<projectId>/vps-maps/<revisionId>/`. They go when the owner deletes one, when a session a map was built from is deleted or purged (`DELETE /scans/:filename`, `DELETE /scans?confirm=delete-all`, `DELETE /sessions/:id`, `KEYFRAME_RETENTION_DAYS`), and with their Place (`DELETE /projects/:id`, a merge); a new reference frame for the Place makes every map of the old one stale. See [PRIVACY.md](docs/operations/PRIVACY.md), sections 4 and 5 (`tests/unit/server/vps_map_deletion.test.ts`, `tests/unit/server/vps_map_routes.test.ts`).

---

## Inference

Inference is engine-agnostic. The server picks its engine from `INFERENCE_MODE`:

- **`ollama`** (default) — POSTs a JPEG to a local [Ollama](https://ollama.com) server running whatever `OLLAMA_MODEL` names (`qwen3-vl:4b` by default). Use `npm run setup:models` to see the recommended models and install the ones you want, and `npm run bench:models` to compare candidates.
- **`onnx`** — runs the bundled `LiquidAI/LFM2.5-VL-1.6B-ONNX` locally via `onnxruntime-node` (CPU/GPU). ~2–8s on Apple Silicon.
- **`mock`** — a deterministic colour-blob CV engine for CI and tests; needs no model download.
- **`grounding-dino`** — POSTs the frame to the detection service (`scripts/grounding_dino_server.py`, `POST /detect`) at `GDINO_URL`, with the scanner's own labels as the prompt: Grounding DINO's boxes from a GPU box in about a quarter of a second, with no description. See [GPU_BACKENDS.md](docs/operations/GPU_BACKENDS.md).
- **`libreyolo26`** — runs [LibreYOLO26](https://github.com/LibreYOLO/libreyolo26) in the server process on the CPU, with no Ollama and no GPU. It finds the 80 COCO classes and gives boxes with no description. Run `npm run setup:libreyolo26` once first (`-- s` or `-- n` for a smaller model). See [the setup notes](docs/pipelines/mask-engines.md#libreyolo26) and [its tests](tests/unit/server/libreyolo26.test.ts).

Separately, a **WebGPU in-browser path** runs the same LFM2.5-VL-1.6B-ONNX model directly on-device via `onnxruntime-web`'s WebGPU execution provider (`src/inference/lfm-driver-web.ts`) — detection without the server, and no image leaves the phone. It is **opt-in and capability-gated**: the router (`src/inference/router.ts`) uses the server by default and only switches to WebGPU when both the `infer-mode` localStorage key selects it *and* `InferenceRouter.hasWebGPU` is true. In the web app that is a live `navigator.gpu` check, not a build flag — a browser without WebGPU never gets the option, and the side panel's toggle says so specifically instead of failing on use. The Android, iOS and desktop apps leave the path out (`ON_DEVICE_IN_BUILD` in the router; their bundles carry neither the worker nor `onnxruntime-web`, and no model), so `hasWebGPU` is false there whatever the WebView offers, and the toggle says that the app sends its photos to the Scan server (`tests/unit/node/inference_router.test.ts`, `tests/unit/node/native_build.test.ts`). If on-device inference fails once selected (timeout, a crashed worker, or an unprovisioned model), the router never silently retries through the server: it rejects with a typed `WebGpuInferenceError` and the capture fails honestly, so a capture the UI marked "On-device" never quietly leaves the device. See `docs/factory/05-on-device-inference/0004-ungate-toggle-and-fallback-policy.md`.

### On-device (browser) model provisioning

The ONNX files above are downloaded once, on a machine you control, for the **server** path. The on-device WebGPU path needs the same 2.2 GB reachable over HTTP from the *phone* instead — offered in the web app whenever the browser supports WebGPU (`InferenceRouter.hasWebGPU`), and never in the apps. Nothing extra is needed server-side: Vite already serves `public/models/...` once `download_models.py` has populated it.

What's new is getting those bytes onto the phone durably. `src/inference/model-provisioning.ts`:

- downloads each file with resumable `Range` requests, flushing progress to IndexedDB every few MB so an interrupted transfer resumes instead of restarting;
- verifies every file's received size against the server's before trusting it, so a truncated download is never handed to the inference runtime as a working session;
- caches the result in a dedicated IndexedDB database (survives reloads — a re-download only happens if the cache is explicitly cleared or the server's file size changes);
- requests persistent storage (`navigator.storage.persist()`) so the ~2.2 GB isn't the first thing evicted under storage pressure, and reports honestly when the browser declines;
- reports progress through the same `{stage, pct}` protocol `webgpu.worker.ts` already uses, which Settings draws as a bar with its sizes.

None of this starts implicitly. It's an explicit "Download it" in Settings > Where things get named (shown under the same `hasWebGPU` capability check as On this device itself) and it never touches scan data to make room — `checkStorageQuota` (`src/main.ts`) accounts for the model cache alongside scan data and, when storage is tight, suggests removing the model first, since weights are re-downloadable and scans are not.

Measured on a Lume Pad 2 over a warm Tailscale link (2026-08-18): 21.6 MB/s, ~104 s for the full 2.2 GB, against a 10.04 GB origin quota. See `docs/factory/05-on-device-inference/0002-browser-model-provisioning.md` for the full measurement and design rationale.

### LingBot-Map server processing

Sessions that stream RGB keyframes can be densified server-side with [LingBot-Map](https://github.com/Robbyant/lingbot-map) — a feed-forward Geometric Context Transformer that runs streaming 3D reconstruction directly from the JPEG keyframes the mobile app uploads.

**Setup** (one-time, on the inference box):

```bash
# 1. Install LingBot-Map in a venv the server can reach
git clone https://github.com/Robbyant/lingbot-map ~/lingbot-map
python3 -m venv ~/.venvs/lingbot-map && source ~/.venvs/lingbot-map/bin/activate
pip install -e ~/lingbot-map

# 2. Download a checkpoint (see lingbot-map README for variants), at the commit
#    whose files docs/pipelines/lingbot-map.md lists with their sha256
huggingface-cli download robbyant/lingbot-map \
  --revision 832df2c9083d335a0b0eb02859a35ae577ad37ed --local-dir ~/models/lingbot-map

# 3. Point the server at the venv python + checkpoint
export LINGBOT_MAP_PYTHON=~/.venvs/lingbot-map/bin/python
export LINGBOT_MAP_MODEL_PATH=~/models/lingbot-map/checkpoint.pt
```

**Triggering a reconstruction.** The server exposes the `lingbot-map-reconstruct` world job type. Enqueue one against a scan that has a finalized session:

```bash
curl -X POST http://localhost:8000/worlds/default/jobs \
  -H 'Content-Type: application/json' \
  -d '{"type":"lingbot-map-reconstruct","scanId":"<scanId>"}'
```

The job invokes `scripts/lingbot_map_worker.py` as a subprocess and writes three sibling artifacts into the session directory:

| File | What it is |
|------|-----------|
| `lingbot-map.point-cloud.ply` | Binary PLY of merged world points (XYZ + RGB when available) |
| `lingbot-map.poses.json` | Per-frame camera-to-world matrices + intrinsics |
| `lingbot-map.manifest.json` | Run index + stats; always written, even on skip/error |

All three are served read-only at `/sessions/<id>/<artifact>`. The desktop editor consumes them via the world-job artifact metadata. If LingBot-Map / torch is not installed, or the checkpoint is missing, the worker writes a `skipped` manifest with a `remediation` hint and the world job completes with that message rather than failing — so the UI explains *why* no reconstruction was produced.

A reconstruction that succeeds queues a `floor-plan` job (`FLOORPLAN_AUTO=0` turns that off): `scripts/floor_plan_worker.py`, on the same interpreter and needing only its numpy, draws a 2D plan from the point cloud, as `<base>.floor-plan.json`, `.svg` and `.dxf` (for CAD tools; `tests/unit/server/floor_plan_server.test.ts`) beside the scan, shown in the editor's Layers → Floor plan section. The cloud is first fitted to the capture's own AR poses, which sets its scale and which way is up, so the plan is in metres when the capture's AR runtime measured in metres; a capture with no AR poses gets no plan. It is derived, not survey-grade. See [docs/pipelines/splat-toolbox.md](docs/pipelines/splat-toolbox.md#floor-plan--walls-and-area-from-a-lingbot-map-cloud-cpu).

The same section of the editor that shows the LingBot-Map points downloads them, and the live cloud the phone recorded, as LAS files. They are estimated, not surveyed, and each records whether its coordinates are in metres (`tests/unit/server/point_cloud_las.test.ts`). See [docs/pipelines/lingbot-map.md](docs/pipelines/lingbot-map.md#las-download).

See [docs/pipelines/lingbot-map.md](docs/pipelines/lingbot-map.md) for the full architecture diagram, UI walkthrough with screenshots, test setup, and CC-BY clip provenance.

### Splat training backends

Choose one `SPLAT_BACKEND` value for the server’s `splat-train` job. The [server selector](server/main.ts) uses Brush when the setting is missing or unrecognized.

| Value | Driver | Where to check |
| --- | --- | --- |
| `brush` | Brush | [Training walkthrough](docs/pipelines/splat-train.md) |
| `spirula` | Spirula Studio | [Spirula driver](server/splat/spirula_train.ts) |
| `splatkit` | SplatKit on Metal | [Solver tests](tests/unit/server/splatkit_train.test.ts) |

Check the manifest’s `tool` field to identify the trainer for a saved result. A successful run writes `<base>.splat.ply` and `<base>.splat-train.manifest.json`. SplatKit can also keep a [solver log](server/splat/splatkit_train.ts).

**Brush is the default and stays the default.** Its number on the known-good fixture (`scans/sess-video-20260830-033839.splat-train.manifest.json`, 32 keyframes, COLMAP-solved 32/32): 15 000 iterations → 246 838 gaussians, 37.5 MB, 166 s. The head-to-head against Spirula on that same session — and the reason "Spirula is faster" is the wrong summary of it — is in [docs/pipelines/splat-train.md § Measured A/B](docs/pipelines/splat-train.md); the criteria that would move the default are [ADR 0007](docs/adr/0007-splat-backends-are-selectable-and-a-rotation-only-sweep-is-not-a-reconstruction-capture.md), item 7.

**Installing Spirula.** It is **not vendored and not bundled** — no Spirula source is in this repo, no Spirula binary ships in the container image, and nothing here builds it from source. It is downloaded separately by whoever runs the box and invoked as a child process over argv and files on disk, exactly as Brush and COLMAP already are. Spirula Studio is **GPL-3.0** and this repo is not; that arm's-length arrangement is the only permitted coupling, and the reasoning, the open licence review, and the things that would change the analysis are all in [ADR 0007](docs/adr/0007-splat-backends-are-selectable-and-a-rotation-only-sweep-is-not-a-reconstruction-capture.md) rather than repeated here. Do not bundle, fork, or link it without going back to that document first.

```bash
# Download a prebuilt release (the ubuntu-vulkan-x86_64 zip) — do NOT build from source
#   https://github.com/harry7557558/spirula-studio/releases
unzip spirula-*.zip -d ~/opt/spirula && chmod +x ~/opt/spirula/spirula
~/opt/spirula/spirula --version      # 2026.8.28 is what this box runs
```

`~/opt/spirula/spirula` is the first path the resolver tries, so that layout needs no env var at all; `SPIRULA_BIN` overrides it. It needs a Vulkan-capable GPU.

**When Spirula is absent**, a `splat-train` job with `SPLAT_BACKEND=spirula` completes as `skipped` with a remediation naming the download and reminding you that `SPLAT_BACKEND=brush` switches back — the same contract as a missing `BRUSH_BIN` or `COLMAP_BIN`. It is never a crash and never a failed job.

The remaining knobs (`SPIRULA_DEVICE`, `SPIRULA_TRAIN_ITERS`, `SPIRULA_SH_DEGREE`, `SPIRULA_PRESET`, `SPIRULA_QUALITY`) are documented in `.env.example`; iterations and SH degree default to Brush's 15000/2 so an A/B is like-for-like. Two behaviours differ from Brush and are worth knowing: Spirula's Nerfstudio parser rejects `"camera_model": "PERSPECTIVE"`, so the dataset builder writes `OPENCV` for it instead of adding a second converter; and Spirula has no max-resolution flag anywhere in its CLI, so it trains at the dataset's native size and there is no counterpart to `BRUSH_MAX_RES`.

### SenseNova Vision (optional, WSL)

`sensenova_vision.ts` drives the upstream [SenseNova-Vision](https://github.com/OpenSenseNova/SenseNova-Vision) launcher for recon3d / camera-pose / depth / normal / bbox / pan-seg tasks against a session's keyframes, invoking it through WSL when `SENSENOVA_BASH` points at `wsl.exe`. Install the isolated Linux runtime with `scripts/setup-sensenova-wsl.sh` (run as root inside WSL), then set `SENSENOVA_DIR`, `SENSENOVA_MODEL_PATH`, and `SENSENOVA_BASH` — see `.env.example` for details. If unset or the runtime isn't installed, the worker returns a `skipped` result with a remediation hint instead of failing.

For the splat tools (view / train / detect / ingest-video / compress) see [docs/pipelines/splat-toolbox.md](docs/pipelines/splat-toolbox.md).
For the two-story-house field acceptance protocol see [docs/testing/HOUSE_VALIDATION.md](docs/testing/HOUSE_VALIDATION.md) (`npm run links:house`, `npm run test:house`).

---

## Testing

With Node 26, the project dependencies and Playwright browsers installed, use `npm run docs:screens` to refresh the [local screenshot tour](docs/images/screens/current/README.md#refresh-the-images). Use `npm run test:companion:sim` to generate the [conversation review](docs/product/SCANNER_REHEARSALS.md). Both runs use disposable local services.

```bash
# Hermetic gate — the server, frontend and test type-checks, the server suite, and
# the Node unit suites `verify` names. No servers, browsers, or seeded corpus needed.
npm run verify

# Playwright E2E tests (desktop WebKit)
npm test

# Mobile Safari viewport (WebKit with the iPhone 15 profile; no simulator, no device)
npm run test:mobile

# The same profile against the live tailnet URL, so the real cert, proxy and CORS path
# is exercised. No real device and no USB: Playwright cannot drive Safari on an iPhone.
npm run test:iphone

# Full isolated browser loop: boots its own API server + Vite on scratch ports and
# data dirs, seeds a corpus, runs the api + chromium-mock Playwright projects.
npm run test:box

# The same loop on the two Safari profiles (npm test and npm run test:mobile above
# need servers of their own): TEST_BOX_PROJECTS replaces the api + chromium-mock pair.
TEST_BOX_PROJECTS=webkit-iphone15,webkit-desktop npm run test:box
```

See `playwright.config.ts` for project configurations. The on-device checklists for each target are linked from [docs/targets/](docs/targets/README.md).

### Pre-push guard

`.githooks/pre-push` runs `npm run verify` and refuses the push if it fails, so
a red `main` can't leave your machine. It's opt-in per clone (git doesn't track
`.git/hooks`):

```bash
git config core.hooksPath .githooks
```

The hook covers only the hermetic gates — the Playwright suites need servers, a
browser binary, and a seeded corpus, so they stay in `npm run test:box` rather
than in front of every push. Emergency escape hatch: `git push --no-verify`.

### 8th Wall in automated tests

The automated tests do not run the engine. `public/test-fixtures/xr8-mock.js`, loaded with
`/?mock=xr8`, is a scripted stand-in: it sends SLAM poses, world feature points and a fake camera
feed, and the `mock-xr8-*` Playwright specs drive the capture loop on it in headless Chromium
(`npm run test:mock`). No spec is tagged `@simulator`, though `tests/ar-scan.spec.ts` mentions the
tag, and no test uses an engine simulator.

---

<!-- companion-hub-readme-deep-review -->

## Data and deployment boundaries

| Stage | Data handled |
|---|---|
| Capture | Camera and spatial scene input from the client device |
| Processing | Optional local reconstruction/model pipeline |
| Server | Local API and session state |
| Viewer | Scene and WebXR presentation |

The optional reconstruction toolchain is separate from the basic viewer/server flow. Camera capture requires the HTTPS setup described in [Quick setup](#quick-setup); keep model files, captured scenes, and any server credentials in the intended local storage and deployment boundary.

## License

Companion Scan is free and public under the [PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0). The full text is in [`LICENSE`](LICENSE); common questions are answered in the [License FAQ](docs/License-FAQ.md). For commercial licensing, email support@companionintelligence.com.

Required Notice: Copyright LifeScope INC, DBA Companion Intelligence (https://ci.computer)
