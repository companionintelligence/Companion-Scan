# Companion Scan — UI/UX Manual

Start with the [current screen tour](../images/screens/current/README.md) and [scan a room](SCAN_A_ROOM.md). Use the [scanner checklist](../testing/SCAN_CONTROLS.md) to repeat the checks.

See the [interface standard](SCAN_INTERFACE.md) for headset sign-in, model selection and layout checks.

## Current controls

| Task | Where to go | Check |
| --- | --- | --- |
| Connect a phone or switch accounts | **Home → Settings → Account** when sign-in is enabled. Choose **Scan sign-in QR** or **Enter code**. Cancel to keep the old account. Behind a [Companion Hub's login](../operations/COMPANION_HUB.md#how-the-apps-reach-scan-on-a-hub), sign out and sign in with the account instead. | [Paired and first-run cases](../../tests/mock-pair-entry.spec.ts) |
| Change the photo destination | Under **Settings → Your server**, check the server address and **Photos for 3D** before sending media. | [Settings](../../tests/mock-footprint-settings.spec.ts) |
| Manage a space | The app icon opens **Places**, a list or a map of every Place. In a Place, **Details** holds its name, type, address, notes, rooms, scans, map position and marks. | [Home](../../tests/mock-footprint-home.spec.ts) |
| Line up two walks | On a supported phone, open **Set sync point**. Mark the start and a second point in the same direction on both walks. | [Floor guide](../../tests/mock-native-ar.spec.ts) |
| Check what was seen | Open the map for coverage, **Things** for sightings or the green orb to find a tag. | [Rehearsals](SCANNER_REHEARSALS.md) |
| Compare two angles | Keep Ask open after a connected reply. Ask “What changed since the previous view?” and inspect the review flags. After a tracking gap, ask a new question first. | [One-turn comparison](../operations/SCENE_COMPANION.md#compare-live-counts) · [Client checks](../../tests/mock-rescan-guide.spec.ts) |
| Compare saved walks | Choose **Show → Scans → The ones you tick**, select two dated walks, then use **Ask Companion → Compare these scans → Send**. Check positioning separately in **Review scan**. | [Selection tests](../../tests/mock-scene-companion.spec.ts) · [Overlay](../../tests/mock-editor-paired-walks.spec.ts) |
| Recover a room | Review **Finish**. If the upload fails, keep the local copy and retry from **Scans on this phone**. | [Recovery](../../tests/mock-footprint-finish.spec.ts) |
| Review on a small screen | Open the room list, then collapse it for a larger view. **Show** controls the layers. Press Escape to return from a menu. | [Editor navigation](../../tests/mock-editor-navigation.spec.ts) |

<p><a href="../images/screens/current/account.png"><img src="../images/screens/current/account.png" alt="Account actions" width="29%"></a> <a href="../images/screens/current/camera.png"><img src="../images/screens/current/camera.png" alt="Fitted camera with controls" width="29%"></a> <a href="../images/screens/current/ask.png"><img src="../images/screens/current/ask.png" alt="Ask Companion during a walk" width="29%"></a></p>

People capture and unfinished processing actions are off by default. [Build flags](SCANNER_REHEARSALS.md) explain how to review them in development.

## Review a Memory visit

1. Open a pair in [Memory](../memory-guides.md) and verify the sending site. Choose **Record A** or **Record B** in Scan. Check whether the time is an upload or a capture.
2. Under **Room view**, try **Scan plan** and **Reviewed points**. A **3D room** appears only with available geometry. Keep proposals separate in **What if**.
3. Use **Top view** for the layout and **Fit room** to restore perspective. Choose **Face guide**, then **Ask guide**. Use **Back to design** to continue editing. Save explicitly when ready.
4. For a supported headset, follow the [floor checks](../images/screens/xr/README.md). End review before sharing a device.

[![Layout controls below the plan on a short landscape screen](../images/screens/editor/landscape.png)](../images/screens/editor/README.md)

[Editor tour](../images/screens/editor/README.md) · [Keyboard, view and teardown checks](../../tests/mock-guide-layout.spec.ts) · [Persistent placement checks](../../tests/mock-guide-design-anchors.spec.ts)

## Reference and earlier screens

Use the [current device comparison](DEVICE_PARITY.md) and [workflow screenshots](../ui-flow/README.md) for current button locations. The reference below preserves previous interfaces for older builds.

> **Current product model:** the scanner and uploader start with a Place
> selection, optionally choose an Area, and open the Companion Scan Spatial
> Editor at `/editor`. The top bar owns account, Place status, sharing, and
> view visibility; the left panel is the way around the Place, with its plan, rooms,
> things, scans, photos and notes; the right panel has what is picked, guided
> processing and review. See [PLACE_SCAN_DESIGN.md](PLACE_SCAN_DESIGN.md)
> for the authoritative UX contract.

A surface-by-surface guide to every screen and interactive control in Companion Scan:
the mobile AR scanner (`index.html` + `src/main.ts` + `src/ui/*`), the WebXR landing
page (`webxr.html`), the phone smoke-test page (`public/smoke.html`), and the desktop
Companion Scan Editor (`/editor`, implemented by `viewer.html` + `src/viewer/*`).

> **Sections 1 to 7 describe the phone before wave 29** and their pictures show it. Home, the new camera
> screen, Things, the Finish sheet, the Room page and Settings have since replaced those surfaces.
> [docs/ui-flow/](../ui-flow/README.md) has today's phone screens and
> [the wave's plan](../factory/29-footprint-redesign/README.md) says what each one does.

All screenshots in `ui-manual/` were captured from a live instance (the API server in
`INFERENCE_MODE=mock`, Vite dev server, seeded with the generated test-home corpus and
the LingBot-Map fixture session) driven by Playwright — iPhone 15 viewport (393×852)
for the scanner pages. The editor's are in [docs/ui-flow/](../ui-flow/README.md). Because the shots come from the
scripted XR8 mock, the "camera feed" shows the mock's colour-blob furniture palette
(sofa = orange, tv = blue, table = brown, plant = green) rather than a real room.

### Reference index

1. [Start screen](#1-start-screen)
2. [Scanner HUD](#2-scanner-hud)
3. [Capture button](#3-capture-button)
4. [Capture bar and More](#4-capture-bar-and-more)
5. [Latest-scan dialog](#5-latest-scan-dialog)
6. [Scan sheet](#6-scan-sheet--objects-export-settings)
7. [History sheet](#7-history-sheet--past-scans)
8. [WebXR landing page](#8-webxr-landing-page)
9. [Smoke-test page](#9-smoke-test-page)
10. [Companion Scan Editor](#10-companion-scan-editor)
11. [Cross-cutting UX assessment](#11-cross-cutting-ux-assessment)

---

<details>
<summary>Historical phone controls and screenshots, sections 1–7</summary>

## 1. Start screen

![Start screen](ui-manual/start-screen.png)

The first thing a user sees at `/`. A full-screen branded gate (`index.html:1107-1117`)
with the Companion Intelligence orbital mark, the product name, the one-line value
proposition ("Private spatial memory for places you own."), and a single call to
action.

### Controls

| Control | What it does | Source |
|---|---|---|
| **Start AR** button | Resolves the boot sequence: synchronously calls `DeviceOrientationEvent/DeviceMotionEvent.requestPermission()` (Safari requires this inside a real click handler with **no awaits before it**), removes the start screen, then starts the AR provider. | `src/main.ts:448-466`; rationale comment at `index.html:1106` and `src/main.ts:443-446` |
| **`#ar-help` hint** (hidden by default) | Populated and revealed when no AR runtime is available, with per-platform guidance (Safari/HelloXR on iOS, Chrome+ARCore on Android, "open on a phone" on desktop). A computer's browser gets the "open on a phone" line even when its engine loads (`showPhoneAdvice` in `src/main.ts`). | `src/main.ts:625-639`, markup `index.html:1116` |

### Scans on your server

Below the capture paths, once first-run setup is done, **Scans on your server** lists the
Places the Scan server holds, newest first, and their scans: name, date, object count, the
capture check's verdict and processing state (a scan with no check reads "Not checked").
Each scan has **View 3D** and **Edit**, which open the editor on that scan (`?project=&scan=`,
with `edit=1` for Edit); in a browser with `immersive-vr`, a Place also offers **Edit this
place in VR**. Where the server will not let this page save (with sign-in on, a session gives
no role in a Place), neither edit button is offered, and the Place says that moving and
renaming need its Edit link. It reads only, and says so when the server wants a sign-in, cannot be reached
or has nothing yet (`src/ui/server-library.ts`, `tests/unit/node/server_library.test.ts`).

State behaviour:

- On an insecure context (plain HTTP), the button is disabled at 40 % opacity and the
  HUD status line explains exactly what to run (`tailscale cert <host>`) —
  `src/main.ts:51-61`. This fails fast instead of letting camera/IndexedDB/XR
  permissions fail cryptically later.
- Before the tap, the status text under the HUD reads "Press Start AR to begin"
  (`src/main.ts:447`).

### Design intent

- The gate exists for **permission mechanics**, not marketing: iOS will only grant
  motion permission from a genuine user gesture, so the app cannot boot AR without a
  real button press. The screen turns that constraint into a branding moment.
- One primary action, huge tap target, mint-on-dark accent (`--ci-accent: #80ffe1`,
  `index.html:66`) that recurs across every surface — the user learns "mint = go".

### Improvement opportunities

- **No permission preview.** The tap immediately triggers motion + camera prompts with
  no explanation of *why* the app needs them. A one-line "Uses camera + motion to map
  the room — nothing leaves your network" under the button would raise grant rates and
  reinforce the privacy positioning already in the subtitle.
- **No secondary navigation.** From the start screen there is no path to the viewer,
  history, or the smoke page — a user who only wants to browse yesterday's scans must
  enter AR first. A quiet "Open 3D Viewer" text link would fix this.
- **Engine load state is invisible.** `xr.js` (~MB-scale SLAM binary) loads in the
  background; if the user taps before it's ready the app silently waits up to 3 s for
  `XR8` and then falls back (`src/main.ts:162`, `waitForXR8` at `709-724`). A tiny
  "engine loading…" indicator under the button would explain slow starts.
- **`#ar-help` appears only after failure**, below the fold of the user's attention. It
  should replace the button, not sit under it.

---

## 2. Scanner HUD

![Scanner HUD and capture bar](ui-manual/scanner-hud-action-rail.png)

After Start AR, all passive status lives in **one unified top-left panel**
(`#hud-panel`, `index.html:1121-1192`, CSS `531-547`). It is a vertical stack of
sections separated by hairlines, each of which appears only when relevant:

1. **Status row** (`index.html:1124-1156`) — compass ring, primary status text, live
   point count, geo chip, progress bar.
2. **Coverage / quality section** (`index.html:1159-1173`) — hidden until the first
   quality tick.
3. **Autosave line** (`index.html:1175`).
4. **RTC LIVE row** (`index.html:1178-1181`) — only while broadcasting.
5. **Latest-scan dialog** (§5) — expands after a capture.

### Elements

| Element | Behaviour | Source |
|---|---|---|
| **Compass ring** | SVG needle rotates to the device bearing on each geo fix. | markup `index.html:1126-1139`, rotation `src/main.ts:862-864` |
| **`#status-text`** | The single narrative channel: engine readiness ("8th Wall ready"), tracking ("Move camera to initialise tracking…", "Tracking — tap to capture"), capture stages ("Capturing next frame...", "Analysing…", "3 objects detected"), warnings ("⚠ Moving too fast — slow down", "Tracking lost — move slowly"), and typed server-error guidance. | `src/main.ts:141,168,176,216,220,242,285-315,470,556,567-568` |
| **`#scan-stats`** | Live SLAM point count ("96 pts"), updated on every scanner tick that adds voxels. | `src/main.ts:551-553` |
| **Geo chip** | Reverse-geocoded address (ellipsised at 130 px) + raw lat/lng ± accuracy. | `src/main.ts:851-865`, CSS `index.html:510-528` |
| **Progress bar** | Determinate for model download (`setProgress` of `setupStatusOverlay()` in `src/main.ts`; the AR overlay no longer holds the status line or the progress bar); switches to an indeterminate mint sweep while a capture is being inferred (`analyzing` class, CSS `index.html:597-606`, toggled `src/main.ts:222-226,238-240`). |
| **Coverage bar ("Cov")** | 0-100 % fill, red < 50 %, amber < 80 %, green ≥ 80 %, with text like "Low — keep scanning". | `src/main.ts:688-693` |
| **Quality badges** | "⚡ Fast / ↗ Speed" (drift risk), "🌑 Low light", "✦ Refl" (reflective surface), "N areas missing" — each shown only when its condition holds. | `src/main.ts:695-704`, markup `index.html:1167-1172` |
| **Autosave line** | "Autosave ready" → "Autosave queued" → "Saving scan..." → "Autosaved \<name\> · 07:54 AM". Autosave debounces 1.2 s after each capture and uploads a GLB snapshot. | `src/main.ts:344-380,606-609` |
| **RTC LIVE row** | Pulsing green dot + "LIVE · tap to stop"; the row itself is a button that stops the WebRTC broadcast. Visible only while streaming. | `index.html:1178-1181`, `src/main.ts:474-486` |

### Design intent

- **One panel, top-left**: everything passive is grouped into a single glanceable
  card, diagonally opposite the thumb zone, so no status ever sits under a finger and
  the camera view stays as clean as possible. `pointer-events: none` on the panel
  (`index.html:544`) means it never steals AR taps — only the LIVE row and dialog close
  button opt back in.
- **Safe-area aware** (`max(14px, env(safe-area-inset-*))`, `index.html:533-534`) so
  the notch/Dynamic Island never clips it.
- **Progressive disclosure**: coverage, badges, LIVE, and the scan dialog all occupy
  zero height until they have something to say.

### Improvement opportunities

- **`#status-text` is a lossy single channel.** Warnings, engine state, capture
  progress, and results all overwrite each other with no queue or timestamps — a "⚠
  Low light" can be clobbered milliseconds later by "4 objects detected"
  (`src/main.ts:229-233` races `242`). Split transient toasts from persistent state,
  or add a 2-line mini-log.
- **"Cov" is cryptic.** The label is abbreviated to three characters
  (`index.html:1161`) with no tooltip; first-time users can't know it means room
  coverage. Spell it out — the panel is 280 px wide, "Coverage" fits.
- **Type sizes are below comfortable minimums**: 10 px stats/geo coords
  (`index.html:572,404`) on a moving camera background. The panel's translucent
  backdrop helps, but 10 px monospace coordinates are decoration, not information —
  consider hiding raw lat/lng behind a tap on the address.
- **The accuracy figure can mislead**: "±0m" (visible in the screenshot, from the mock
  geolocation) should probably render as "±<1m" or be hidden below a threshold.
- **No tap affordances**: the compass and geo chip look interactive but aren't. Tapping
  the geo chip could open the history drawer's map, which already exists.

---

## 3. Capture button

The dominant control of the scanner: a 78 px circular button, bottom-centre, styled
like a camera shutter (`#capture-btn`, `index.html:1194`, CSS `121-153`).

| Behaviour | Source |
|---|---|
| Tap → `doCapture()`: waits up to 2.5 s for tracking, grabs the next camera frame, runs quality analysis, and frees the shutter. Then, one photo at a time, it sends the JPEG to `/infer` (or the WebGPU worker), resolves detections into world space from where the photo was taken, merges them into the store, shows the latest-scan dialog when auto-capture is off, and queues an autosave. | `src/main.ts` (`doCapture`) |
| While busy: `.busy` class → 50 % opacity, pointer-events off, plus `aria-busy`/`aria-disabled`. Re-entrant taps get "Capture already processing...". | CSS `index.html:150-153`, `src/main.ts:201-207,641-647` |
| During auto-capture inference a mint ring pulses around it (`.auto-busy::after`). | CSS `index.html:254-266`, toggled `src/main.ts:395-397` |
| Failures map typed `InferServerError` codes to actionable copy: timeout → "Server took too long", network → `Can't reach <server>` with "Check Tailscale is on" for a tailnet address that gave no answer at all and "Check that it's running" for any other or when a proxy in front of it answered 502 (`tests/unit/node/server_not_answering.test.ts`) / "You are offline" / in an app, `<server> asks you to sign in again` when a login in front of the server turned the photo away (`tests/mock-walk-hub-login.spec.ts`), model-loading → "retry in a few seconds", unavailable → "try WebGPU in the panel". | `src/main.ts:288-315` |

### Design intent

- **Big, centred circle** = the universal camera-shutter convention; it's the one
  action a user performs dozens of times per scan, so it gets the largest target in
  the thumb-natural bottom-centre position, clear of both the HUD (top-left) and the
  rail (right). `bottom: calc(38px + env(safe-area-inset-bottom))` keeps it above the
  iOS home indicator (`index.html:124`).
- The glassy radial highlight and press-scale animation (`:active` scale 0.92,
  `index.html:145-148`) give physicality without any label — it reads as "shutter"
  purely by shape and placement.

### Improvement opportunities

- **Busy feedback is weak for long inferences.** Real server inference (gemma vision)
  takes ~20 s per frame; the only signals are a dimmed shutter and the indeterminate
  sweep in the far corner. Add elapsed time or progress on/near the button itself, and
  a way to cancel.
- **No shutter confirmation** (flash/haptic/sound). `navigator.vibrate` where available
  plus a 100 ms white-flash overlay would confirm the frame was taken even before
  analysis starts.
- **Disabled ≠ explained.** When tracking has not initialised, tapping produces status
  text far from the button. A brief shake animation or inline tooltip near the button
  would close the loop where the user is looking.

---

## 4. Capture bar and More

![Scanning: the capture bar](ui-manual/scanner-hud-action-rail.png)

One row along the bottom of the camera view, inside the safe area (`#scan-bar`): **Objects**, **Tag**, the shutter,
**More** and **Stop**, each with a word under its icon except the shutter, which reads **AUTO** while auto-capture is on
(`tests/unit/node/wp-ui-rail-and-footer.test.ts`). The bar is hidden while a Place calibration is open, and while
tagging only Tag stays, reading **Cancel**.

**More** (`#scanner-action-rail`) opens a sheet over the bar, closed again by a choice or a tap outside it:

| Group | Controls |
|---|---|
| While you scan | **Auto** and **Stream** (camera frames), each saying On or Off; **Person** (4D clip); **Gimbal** when paired |
| Your scan | **History** (§7), **3D** viewer, **Export** (opens the scan sheet's Export tab, §6), **Switch** AR runtime |

Auto-capture is on when a scan starts unless the person turned it off (`tests/mock-native-ar.spec.ts`). It takes a
photo once the phone has moved 35 cm or turned 35° since the last one, so turning on the spot counts
(`tests/unit/node/wp-09b-auto-capture-hold.test.ts`). Photos are identified one at a time behind the shutter, so it
keeps taking them; it holds only once 6 are waiting (same test), and the status line says how many are being read. Stop
offers to wait for them (`tests/mock-native-ar.spec.ts`). While auto-capture is on, photos stay on the phone and the scan
is uploaded once, by Stop.

**Finish** opens a sheet that says what the walk found, names the room and the place it saves into and saves it. A saved
room then opens its page with "Living room saved" on it (`tests/mock-footprint-finish.spec.ts`). With no connection the
scan is kept on the phone and the sheet's button opens the room's page.

---

## 5. Latest-scan dialog

![Latest scan dialog](ui-manual/latest-scan-dialog.png)

After a capture that produced detections, while auto-capture is off, the bottom section of the HUD panel
expands (max-height transition, CSS `index.html:646-687`) into a "LATEST SCAN" list.

| Element | Behaviour | Source |
|---|---|---|
| Per-detection row | Label (bold), confidence %, model description, world position `(x, y, z)` in metres. | `src/main.ts:774-786` |
| **✕ close** | Collapses the dialog. | `index.html:1187`, binding `src/main.ts:767-770` |
| Auto-dismiss | Hides itself after **9 s** (15 s when reused for server-processing results, §6). | `src/main.ts:790-791,839-840` |

### Design intent

- Renders **inside** the HUD panel rather than as a modal: the user's eyes are already
  on the status text ("Analysing… → 3 objects detected"), so the results appear where
  the narrative was, without blocking the camera view or the shutter. The capture →
  result loop stays fully non-modal.
- Auto-dismiss keeps the panel from permanently eating a third of the screen during
  rapid-fire scanning; the full manifest is always available in the scan sheet.

### Improvement opportunities

- **9 s is tight for multi-object results.** Four detections with descriptions
  scroll past most readers; the timer isn't paused by interaction (scrolling the body
  doesn't cancel `_inferDialogTimer`). Pause auto-hide on touch, or dismiss on the
  *next* capture instead of on a clock.
- **Results appear top-left while the trigger is bottom-centre.** The eye-travel is
  mitigated by the status text, but a subtle scale/glow transition from the shutter to
  the panel would tie cause to effect for first-time users.
- **The ✕ is a 13 px target** (`index.html:675`) — well under the 44 px minimum;
  padding is trivial to add since the header row is full-width.
- **Rows are inert.** Tapping a detection should select it (the store already supports
  selection) and/or deep-link into the scan sheet's card.

---

## 6. Scan sheet — Objects, Export, Settings

![The scan sheet, Objects tab](ui-manual/side-panel-detections.png)

A bottom sheet over the camera (`#side-panel`, built in `src/ui/panel.ts`), opened by **Objects** or More → Export.
Close it with ✕, a tap above it, Escape, or by pulling its header down (`src/ui/sheet-drag.ts`).

| Tab | Holds |
|---|---|
| **Objects** | This run's objects, most confident first. A tap on a card shows or hides its marker; ✏ edits label, description and facts, or deletes it |
| **Export** | Export GLB (primary), Export Summary, server processing (floor plan, scene description, object report), Live Stream where built in, and Clear session last |
| **Settings** | AI engine (Server or On-device, with the model row) and the camera-frames switch |

The Export actions are off until there is an object, and say why (`tests/mock-ux-review.spec.ts`).

---

## 7. History sheet — Past scans

![Past scans](ui-manual/history-drawer.png)

A bottom sheet like the scan sheet (`#history-drawer`, `src/ui/history.ts`). Since the Room page's **Scans** took its
place (wave 29's 0011), only **Past scans** on Home's card about an earlier scan opens it on the phone. Back closes it, as
it closes the other sheets (`wp-ar-run-views.test.ts`, `mock-session-reload.spec.ts`). The sessions come first, each with **Load** and **Delete** (Delete asks first); a header tap
expands the session's objects. The map of scan locations sits under the list: a basemap only when the Scan server names
one (`MAP_TILE_SOURCE`), otherwise pins on a blank canvas.

---

</details>

## 8. WebXR landing page

![WebXR landing](ui-manual/webxr-landing.png)

`/webxr.html` — the router/education page for the alternative AR runtime
(`webxr.html:94-139`).

| Control | What it does | Source |
|---|---|---|
| Auto-detection | On load, if `navigator.xr.isSessionSupported('immersive-ar')` resolves true, the page **immediately redirects** to `/?ar=webxr` ("Opening scanner…"). Otherwise it renders per-platform guidance in `#xr-status`. | `webxr.html:116-138` |
| **Start WebXR Scan** (primary) | Manual entry to `/?ar=webxr` — the scanner then skips loading `xr.js` entirely (`index.html:35`) and boots the WebXR provider. | `webxr.html:100`, `src/main.ts:150-162` |
| **Get HelloXR for iOS** | App Store link; hidden unless the device is iOS without WebXR. | `webxr.html:101,127-132` |
| **8th Wall Scanner** / **Desktop 3D Viewer** | Fallback navigation. | `webxr.html:102-103` |

The screenshot shows the iOS-without-WebXR state (headless Chromium reports no
`immersive-ar`, and the iPhone UA triggers the HelloXR path).

### Design intent

- The page absorbs all the "which runtime do I have?" complexity so the scanner itself
  never has to explain it: capable browsers never even see this page (instant
  redirect), incapable ones get a short diagnosis in bold plus ranked next steps —
  primary styled action first, subtle fallbacks below.

### Improvement opportunities

- **The auto-redirect can trap users**: someone who lands here to read about WebXR on
  a capable device is bounced instantly with no way back to the explanation. Delay the
  redirect by a beat with a "Continue / stay" affordance, or only auto-forward when
  arriving from the 🥽 button.
- **No explanation of *why* to choose WebXR vs 8th Wall** (native session vs SLAM
  binary; battery/quality trade-offs). One sentence per option would let users make an
  informed pick instead of a label-based guess.
- **"Start WebXR Scan" still shows when detection failed** — tapping it leads to the
  scanner's dead-end "WebXR not available" state (`src/main.ts:178-181`). Disable or
  demote the primary button in the unsupported branch.

---

## 9. Smoke-test page

![Smoke test results](ui-manual/smoke-results.png)

`/smoke.html` — a dependency-free, plain-script triage page ("60-second phone triage
before AR testing", `public/smoke.html:113`). Eight sequential checks, each a row with
a PASS/WARN/FAIL badge and monospace detail; the summary pill at the top aggregates
(green all-pass / amber warnings / red failures) — `public/smoke.html:317-335,353-364`.

The checks (`public/smoke.html:171-314`): secure context + UA/viewport, `GET /health`
(model/mode/engine/uptime), `POST /infer` round-trip with a synthesized sofa-orange
canvas (uses the CV palette so the mock engine must detect it), `/events` WebSocket,
IndexedDB write/read on a throwaway DB, service-worker registration state, XR runtimes
(WebXR + XR8 global), and storage quota estimate.

There are **no interactive controls** beyond two footer links back to the scanners;
results are also relayed to the box via `POST /client-logs` so a developer watching
`npm run logs:watch` (on a server started with `CLIENT_LOGS_BROADCAST=1`) sees the phone's results without touching it
(`public/smoke.html:337-351`).

### Design intent

- Built for the *device-testing loop*, not end users: zero imports and no build step
  means it loads even when the module pipeline is broken — precisely when you need it.
  The infer check deliberately times out at 75 s, past the server's 60 s cap, so a
  cold model produces the server's typed 504 rather than an ambiguous client abort
  (`public/smoke.html:206-208`).

### Improvement opportunities

- **No re-run button** — after fixing Wi-Fi/certs you must pull-to-refresh; a "Run
  again" button (and per-row retry for the slow infer check) would tighten the loop.
- **No copy/share of results** — the relay covers the connected case, but when the box
  is unreachable (the main failure mode being diagnosed!) there's no "copy results"
  for pasting into chat.
- Rows render sequentially and the page is silent about which check is *currently*
  blocking (the infer check can sit at "running…" for over a minute); elapsed-time
  ticking in the running row would show liveness.

---

## 10. Companion Scan Editor

![The editor with a place open](../ui-flow/desktop/01-editor-overview.png)

`/editor?project=<id>` — the desktop surface where scans become a persistent,
editable Place. The implementation remains `viewer.html`: the top bar has the Place,
Find a thing and Share; the left panel is the way around the Place; the right panel has
what is picked; one row over the 3D view has the tools. Logic lives in
`src/viewer/viewer.ts` (+ `show-menu.ts`, `plan-view.ts`, `measure.ts`, `geomap.ts`, `livefeed.ts`, `lingbot-map.ts`).

The screenshot shows the seeded test home as it opens: every room in the view, its plan and the list of rooms on the left.

From a link that can only look or comment the editor leaves out what that person can't do. The top bar says **Can look**
or **Can comment** where Share is. **Sign in** stands where Account is if nobody has signed in. Move, Add a thing,
Rename, Remove, Line up, Scan, Share, Place settings and every field that saves are not there. What a thing is known to be
is written out under More details. The plan, Find, Measure, Show and the photos stay. Notes stay for a link that can
comment. A scan's Advanced keeps what it shows (Map Quality, the world GLB, the LingBot-Map and splat switches, the floor
plan with Show on Plan) without what starts a job. An external splat loaded from an address is shown in that window only.
The role is in the link's token as soon as the page opens, then in the server's answer (`members` of the Place, then
`GET /worlds/<slug>/share`, `src/viewer/place-role.ts`; `tests/mock-editor-roles.spec.ts`). A server that doesn't say
leaves everything in.

The server refuses what such a link sends to the Place's own routes (`/worlds/<slug>/...`): a thing's changes and their
undo, jobs, a note from a link that can only look, the scene graph and the share links. The Place's name, type, address,
rooms, structure and location, deleting it, a scan's room and deleting a scan go to `/projects/...` and
`DELETE /scans/<file>`, which ask for no role. Where sign-in is on they want a signed-in account, which a link alone
hasn't got. Where it is off they take the request from anybody, so only the editor leaves those controls out.

### 10.1 Top bar

| Control | What it does | Source |
|---|---|---|
| **The Place's name** | Opens the list of places, **Place settings**, **Explore 3D rooms** (the page that builds a room and shows its surfaces, points and NeRF, opened on the picked scan) and **Open a room file** (a GLB or a point cloud from this device). The last two are not there on a link. | `#place-menu`, `src/viewer/place-menu.ts`, `src/viewer/space-views.ts` |
| **Hide panel / Show panel** | Closes the left panel to a rail, or opens it (10.2). | `#btn-panel` |
| **Find a thing** | Looks in every room. The answers are listed under it and marked in the view and one goes there. A comma or a space looks for several and a minus leaves one out, as in `-wall -floor`. The `/` key goes to it. | `#find-thing`, `src/viewer/find-box.ts` |
| **What the server is making** | "Building Kitchen's photo-real 3D", or what didn't build. It opens the list for the whole Place, with the reason and **Try again**. A scan whose photos were too few or unclear, from a walk, a video, photos or a tripod, gets **Scan again** instead, which opens Scan with a phone for its room, because the same photos would fail the same way. A failure leaves the list once a later scan of the same room has built that thing or is building it. The old scan's own panel still says it didn't build. Not there when nothing is being made. | `#jobs-menu`, `src/viewer/jobs-line.ts`; `tests/unit/node/editor_tools.test.ts` |
| **Undo** | Takes back this window's last change and then the ones before it, up to fifty. Its title says which. Not there with nothing to take back. | `#edit-undo-btn`, `src/viewer/object-undo.ts` |
| **Not saved** | There while a change hasn't reached the server. **Try again** sends it at once. A change the server refused says why on a press. | `#btn-save-changes`, `src/viewer/save-retry.ts` |
| **Help** | How to turn, slide, zoom and pick, worded for touch or a mouse and the keys. | `#help-menu` |
| **Account** | Who is signed in, with sign-out. Not there on a server without sign-in. | `#account-menu` |
| **Share** | The phone's sheet: a link to look, comment or edit, with **Copy link** and **Show code**; **Send to Companion Memory**; the files of the room and the whole Place; and the setup for asking an AI. The owner link is not among them. | `#btn-share`, `openShareSheet` in `src/viewer/viewer.ts`, `src/ui/fp/share.ts` |

**Scan with a phone**, under Add a room in the left panel, gives a link and a QR to the scanner for this Place, naming the Place (`?world=` and `?project=`) and holding no key: a phone signs in, and a signed-in account holds a role on every Place. Where the server has no sign-in and asks for a key all the same, the link is the scanner link the server gave, with the Place named as well. A copy the page cannot make itself (plain http) leaves the text selected in a field (`src/viewer/device-link.ts`, `src/viewer/scanner-share.ts`; `tests/unit/node/phone_scan_link.test.ts`, `tests/unit/server/phone_scan_link.test.ts`).

In a window under 1100 px Help and Account are behind the **?** button, which opens Help at once where there is no account. A menu closes on a press outside it or on Escape.

#### The tools

One row at the foot of the view. The compass and the scale bar are at the top right of the view, beside the name of the room it is in. While a tool is on, a strip over the row says what to click next and Escape steps back (`src/viewer/tool-strips.ts`, `tests/mock-editor-tools.spec.ts`).

| Tool | What it does | Source |
|---|---|---|
| **Plan** | Looks straight down with everything above 2 m cut off and draws the walls, doors and windows where a scan has them. Pressed again, the view is back where it was. | `#btn-plan`, `src/viewer/plan-view.ts` |
| **Measure** | A distance or an area (below). | `#btn-measure` |
| **Add a thing** | A click where it is, in 3D or on Plan, then its name. | `#btn-add-object`, `src/viewer/add-object-tool.ts` |
| **Show** | What is drawn: outlines, 3D dots, a solid home, the 3D model or photo-real, and a switch each for things, their names, the floor, the street map, the path you walked and where photos were taken. **More layers** has the raw LiDAR, which starts off, the dots' colour and which scans. What can't be shown says why. With a scan picked, **One layer alone** draws one of its layers by itself, with a dot size and **See through the near walls**. A person's 4D sequence has **Play 4D** and a slider there. A press on another switch ends it. **Solid home** is the rooms' measured plan as clean walls, doors, windows, a floor and plain furniture, with no ceiling; Show says what it is made of and what of that is a guess. A scan's **Downloads** have it as a `.glb`. | `#show-menu`, `src/viewer/show-menu.ts`, `src/viewer/space-views.ts`, `src/viewer/solid-home.ts`; `tests/mock-editor-space-views.spec.ts`, `tests/mock-editor-solid-home.spec.ts` |
| **Recenter** | Back to the room the view is in, or the whole Place. | `#btn-reset-camera` |

#### Phones, tablets and short screens

On a screen 720 px wide or less the two panels are sheets over the foot of the view,
opened by **Rooms** and by the name of what is picked and shown one at a time. They start closed, as they do
on a screen 500 px tall or less.

#### Move mode

**Move**, on a thing's page, turns moving on (`src/viewer/move-mode.ts`). Outside it, a drag only turns the view, except with a mouse on a thing the person picked.
While something is moved and unsaved, a banner names it and offers **Save** and **Discard**,
plus **Done** in Move mode; a second finger cancels a drag, and Escape cancels a drag or leaves the mode
(`tests/unit/node/move_mode.test.ts`).

#### Measure

![Measure, with the strip that says what to click next](../ui-flow/desktop/08-measure.png)

**Distance**: click two points on the scan. A line is drawn between them and the strip says how long it is, with
"Measured on the 3D dots, so it's rough." or "Measured on the 3D model." A third click starts a
new one. A point goes only on scan
geometry: the raycast uses the area tool's `isPickable` (`src/viewer/measure-area-tool.ts`),
which skips anything not drawn, the editor's overlays and the move tool's gizmo
(`MeasureTool.handleClick` in `src/viewer/measure.ts`, tested in
`tests/unit/node/measure_tool.test.ts`). A length reads "m" only where the scan records a
metre unit, "units" where it is arbitrary, or the object was resized or moved and says the unit isn't checked
where none is recorded; a thing's size under Advanced follows the same rule. The Measure button ships in every build;
the test hook `window.__measureTool` is set only in a dev build or under `?mock=editor`.

**Area** (`src/viewer/measure-area-tool.ts`): click the corners in order and close the shape on point 1, with Enter or with **Close shape**
(`tests/unit/node/measure_area_tool.test.ts`). The strip says the area. **All the numbers** lists the area on the best-fit plane, the perimeter, edge
lengths, interior angles and the out-of-plane distance. An outline that crosses itself gets no area (`tests/unit/node/measure_area.test.ts`). It writes "m" only where the scan records a metre
unit. Where a scan records none, as in the seeded test homes, the area reads as a distance does, "About 2 m², unit not checked",
and the numbers are approximate metres (`tests/mock-measure-area.spec.ts`). It reads
"units" for a point on an object moved or resized in the editor (`tests/unit/node/measure_area_tool.test.ts`).
A loaded floor plan's room areas are listed under the numbers, read only (`tests/mock-measure-area.spec.ts`).

### 10.2 Left panel: the plan and the lists

The Place's plan is at the top. Under it are **Rooms**, **Things**, **Photos** and **Notes** for
the whole Place, or **Things**, **Scans**, **Photos** and **Notes** for the room the view is in,
with the room's name, when it was scanned and **More** (Rename, Scan again, Download the 3D file,
Remove the room). Download is there once the server has made the room's 3D file: a video's
LingBot-Map cloud comes first and is not that file (`tests/unit/node/home_panel_wiring.test.ts`). A
press on a room in the plan, in the list or in the view goes there.

**Play the walk**, under an open photo, turns through the scan's photos in the order they were taken, about four times as
fast as they were walked. Move **See through it** first and the 3D view follows behind each photo from its own camera.
These are the walk's still photos, not a video (`tests/mock-photo-tags.spec.ts`).

| Control | What it does | Source |
|---|---|---|
| **Hide panel / Show panel** (Ctrl+B) | Closes the panel to a rail of its lists, or opens it. A list opened from the rail lies over the view until something is picked or Esc; **Keep open** gives it its place back. | `#btn-panel`, `src/viewer/editor-layout.ts` |
| **The panel's edge** | Drags to another width. All the way in makes the rail. | `#sidebar-grip` |
| **Add a room** | The ways to scan one: the phone's code, files from this computer, a headset. | `#add-room` |

In **Scans**:

- **Scan health**: each scan row carries a status (**Capture looks good**, **Check scan**,
  **Scan again**, **Not checked**, **Needs a look** or **Has problems**) that opens a checklist:
  Capture, Measurements, Position in the Place, Photos, 3D reconstruction, Processing and
  Objects. Each row reads **Passed**, **Check**, **Problem** or **Not known**, with one next step
  where there is one (**Check next**, **Move it**, **Scan again**, **Fix size**). A row with no
  evidence reads **Not known**, never **Passed**, and nothing claims a scan is complete
  (`src/viewer/scan-health.ts`, `src/viewer/scan-health-panel.ts`,
  `tests/unit/node/scan_health.test.ts`).
- **Scan row** = name + meta (captured date, alignment/accuracy,
  Place/Area provenance)
  + status line. Which scans are drawn is **Scans** in Show; clicking the row (`buildScanItem`, `viewer.ts`) opens the right panel on the scan and
  **fits the camera** to it.
- Status lines narrate the progressive load pipeline: "Loading GLB..." → "Preview 12
  KB..." → "Preview shown - loading full quality..." → "Ready - optimized 517 KB -
  draco" (`viewer.ts:488-509`) — the coarsest LOD appears within a few hundred ms
  while the Draco full-quality GLB streams in behind it.

### 10.3 Right panel: what is picked

The panel is there while something is picked: a thing, a scan, a photo or the Place's settings.
It has no tabs. **Close** lets go of what is picked.

| What is picked | What the panel has |
|---|---|
| **A thing** | Its photo, what it is, how sure the AI was, when it was last seen, its photos and its note. **Move**, **Rename** and **Remove** are at the foot, the tag menu and its fields under **More details**. |
| **A scan** | Whether it is lined up, the things to check, what can be made from it, its room, **Scan results** (the plan with a length for each wall, door and window, how many photos were lined up and the splat's state), **Rendered views** where a NeRF's video exists, **Name and notes**, **Line up by hand** and **On the map**. Its files are under **Download**, the engines and the queue under **Advanced**. |
| **A photo** | What is in it, where it was taken and a slider that fades it into the 3D view. |
| **Place settings** | Name, type, address, where it is on the map, the bigger place it is part of, its marks, the suggested fixes and the history. |

Source: `src/viewer/picked-panel.ts`, `src/viewer/picked-panel-model.ts`
(`tests/unit/node/picked_panel.test.ts`, `tests/mock-editor-controls.spec.ts`).

### 10.4 A scan's page: what is made from it and Advanced

Everything here is under **Advanced** on the scan's page, apart from **External splat**,
which is in **Show**, under **More layers**.

- **Guided stages** start with **Understand**, which links matching Things across scans. **Reconstruct** builds models and **Publish** offers delivery actions. **Prepare** is hidden in ordinary builds. See [the default controls](../../tests/unit/node/honest_placeholders.test.ts) and [development flags](SCANNER_REHEARSALS.md).
- **Which scan a job runs on**: the guided stages, Floor plan, SenseNova and Splat tools
  each name the selected scan by their buttons. The editor selects the newest scan when a
  Place opens, unless one was picked while it loaded, and keeps the pick when the Place
  reloads (`tests/mock-editor-scan-pick.spec.ts`).
- **LingBot-Map Reconstruction** section (`viewer.html:906-920`): status text explains
  the state machine — no session → "no streamed keyframes"; no manifest → "Queue the
  lingbot-map-reconstruct job"; ready → "Reconstruction ready — 3,655,008 points, 24
  poses." with run stats (`viewer.ts:948-999`). Two checkboxes toggle the dense-point
  overlay and camera-path overlay under the selected scan (`viewer.ts:1857-1862`).
- **Trained Splat** section: when the selected scan has been through the
  [`splat-train` job](../../README.md#splat-training-backends), shows "Trained splat ready — N gaussians" with
  train timing, and a **Show trained splat** toggle. Selecting the scan loads the served
  `.ply` into a SparkJS `SplatMesh` under the scan root (`src/viewer/splat-layer.ts`,
  `viewer.ts:1027-1084`). A splat that loaded is drawn: the switch starts on, and its box
  reads ticked only over a loaded splat that is on screen. Once it is unticked the
  ready line ends "It is hidden: tick “Show trained splat” to see it." (pinned by
  `tests/unit/node/wp-splat-load-policy.test.ts` and `wp-splat-panel-wiring.test.ts`).
  A scan shows one splat: while its **Scan layers** Gaussian splat row draws one, the
  trained splat is hidden and the box is unticked; ticking it switches that row off
  (`tests/unit/node/wp-splat-alignment-note.test.ts`).
  Skipped/failed runs surface their reason inline
  ("Skipped: …" / "Splat train error: …") instead of loading anything.
- **External splat** (**Show**, then **More layers**): URL field + file
  picker for viewing any external `.ply/.spz/.splat/.ksplat` asset, or a `.glb`
  with `KHR_gaussian_splatting`, alongside scans — independent of the per-scan
  trained-splat pipeline. A splat from an address is kept in the Place and listed
  when it opens; one from a file is shown in that window only
  (`tests/unit/server/editor_scan_layers_wiring.test.ts`). A drawn splat the Place
  keeps has **Hide**, which takes it off the screen and keeps it in the Place, and
  **✕**, which asks before it takes the splat out of the Place for everyone. A
  `.glb` over the device's splat limits is refused with the reason
  (`tests/unit/server/editor_scan_layers.test.ts`,
  `tests/unit/server/editor_scan_layers_wiring.test.ts`).

![Trained splat loaded in the viewer](../pipelines/splat-train/screenshots/viewer-real-splat-loaded.png)

*Above: a real Brush-trained splat (334,681 gaussians, 15k iterations) rendering in
the editor next to the seeded test homes.*

**Improvement opportunities (splat layers)**
- Three adjacent splat-related panels (layer row, Trained Splat, manual Gaussian
  Splats) carry different mental models (per-scan pipeline artifact vs ad-hoc viewer
  asset); a single merged section with a source badge would read better.
- Loading a 50 MB `.ply` gives no progress feedback — status flips from "Loading
  trained splat…" straight to ready; a byte-progress indicator would help on phones.

### 10.5 Review and editing

A field saves itself when you leave it: a thing's note, its details and its own fields, the place's name and kind and a
scan's room, name and notes. What can't be read, such as a weight of "heavy", stays as you typed it and isn't sent. What you
open has its own end: **Done** for Move and Line up, **Save** where a box asks for a new name or an address. **Undo** takes
each of these back. If a change doesn't reach the server the editor sends it again by itself, after 2 seconds at first and
once a minute in the end. The top bar says **Not saved** until it has arrived. Leaving the page before that asks first
(`tests/mock-editor-saves.spec.ts`, `tests/unit/node/save_retry.test.ts`).

When somebody else changed the same scan's name or notes while you typed, the form says so and has **Use yours** and **Keep
theirs**.

| Control | What it does | Source |
|---|---|---|
| **Yes / Rename / Remove** | The panel's one question, when the AI isn't sure what a thing is. Yes keeps the AI's name as a person's. | `src/viewer/picked-panel-model.ts` (`thingParts`) |
| **Move** | Puts an arrow, a ring and the thing's shape on the floor. Drag it, turn the ring, type one of five numbers or press an arrow key for 10 cm. **Done** saves it, **Cancel** and Escape put it back. | `src/viewer/floor-handles.ts`, `src/viewer/move-numbers.ts` |
| **More numbers** | Position (m), rotation (Euler XYZ, degrees) and scale on each axis. Where the scan has a location, the thing's latitude and longitude too. A zero scale is refused. | `src/viewer/object-panel.ts`, `src/viewer/object-transform.ts` |
| **Rename** | Saves a name, at once. **Use the AI's name** takes a person's name back. | `viewer.ts` (`renameThing`) |
| **Remove** | Takes the thing out of the view, saved as a patch. It is then under **Removed** in the Things list, with **Show it**. | `viewer.ts` (`removeThing`, `renderHiddenObjects`) |
| **Note** | Free text kept on the thing. **Done** closes it. | `viewer.ts` (`openNoteForm`) |
| **More details** | The tag menu, the fields Companion Memory keeps and a person's own fields. What **Fill with AI** proposes is marked, with **Keep them** and **Drop them**. | `src/viewer/tag-menu.ts`, `src/viewer/object-details-panel.ts`, `src/viewer/object-fields-panel.ts` |
| **What the scan tagged it** | One-active chip set (sofa/table/door/...), under **Advanced**; it recolours in semantic mode. | `viewer.ts` (`#tag-grid`) |
| **Line up by hand** | A whole scan: drag it on the floor, turn it 15°, nudge it 10 cm, or **Match to neighbour**. Its size is locked but for **Fix size**. | `src/viewer/stitch-tools.ts` |

### 10.6 What else is over the view

- **The compass** tracks the camera's heading and **the scale bar** picks a round length spanning 58-130 px at
  the current zoom, measured along the screen, so turning the view doesn't change it. The bar says metres only when every scan on screen records
  metres, by the rule Measure uses: "About 2 m" where the AR runtime
  estimated them, "2 units" where a scan is known not to be in metres, and
  "About 2 m, unit not checked" where a scan records no unit; its tooltip says why
  (`src/viewer/scale-bar.ts`, `tests/unit/node/scale_bar.test.ts`).
- **Where the view is**, east, north and up with the latitude and longitude of a Place on the map, shows
  while something is measured or moved (`src/viewer/georef-hud.ts`, `tests/mock-georef-hud.spec.ts`).
- **The server not answering** is said in a strip over the tools, with **Try again**.
- **An empty view** says what is missing and has the one button that does something about it. The tools are away then, apart from Show.

### Design intent

- The left panel is where things are and the right panel is what they are. A press on a name in the
  view, on a photo, on the plan or in a list picks the same thing. The right panel says what it is.
- Progressive LOD loading plus per-scan status text keeps a 24-scan world interactive
  within seconds while being honest about what's still streaming.
- **One block of styles.** Everything the editor draws is styled in one part of `public/styles/app.css`
  (`PAGE: viewer`), on the phone app's tokens: Night behind, Sage for what is on and Muted for second lines.
- **Text and targets.** No text is under 13 px, or under 14 px on a touch screen, but for the N on the
  compass. Seven type tokens hold every size (`--ed-name` to `--ed-label`). On a touch screen a button is
  48 px tall and a field 44 px (`tests/unit/server/editor_text_targets.test.ts`).

### Improvement opportunities

- **Label storms**: with 24 scans loaded, 3D labels pile up along the horizon (visible
  at the top of the overview shot) and occlude each other. Cull labels by distance/
  screen density, or only show labels for the selected scan by default.
- **Two disconnected geo clusters silently break the overview**: a world containing
  scans geo-anchored in different cities fits the camera to a mostly-empty box (this
  happened in capture — an autosaved phone scan at one location + test homes at
  another). Detect multi-cluster worlds and offer "focus largest cluster" instead of a
  raw fit.
- **Jobs feedback is poll-once**: `queueSelectedJob` refreshes after 1 s
  (`viewer.ts:1296`), but long jobs (LingBot reconstruct) never update again without a
  manual tab revisit; the Jobs stat can read "0" even while work runs. The `/events`
  WebSocket already exists — push job status through it.
- **Measure keeps nothing**: there is no list of past measurements to copy.
- **Copy buttons flash but don't confirm failure**: clipboard writes can reject on
  non-secure/permission-denied contexts and the catch is silent (`viewer.ts:1261-1268`
  region). Surface an error state.

---

## 11. Cross-cutting UX assessment

### Information architecture

The product splits cleanly into **capture** (phone scanner), **triage** (smoke page),
and **curation** (the editor) and each surface's layout matches its job: the
scanner keeps chrome in the periphery of a camera view (status top-left, actions
right, shutter bottom-centre, two opposite-edge drawers); the editor is a classic
inspector-workbench. Cross-navigation is complete (rail 🖥 → viewer; viewer "← AR
App" / 🥽 → scanners; smoke page footer links) — but it is **one-directional in
prominence**: the phone can reach everything, while the start screen offers nothing
except AR entry. The weakest IA seam is the *conceptual* one on the phone: three
different "recording" ideas (capture, auto-capture, keyframe streaming, live RTC
broadcast) are spread across the rail (☁️/📷), the panel footer (📡), and the HUD LIVE
row, with no place that explains how they relate.

### Iconography

The design system is otherwise disciplined (one accent colour, consistent glass
surfaces, uniform pill/circle shapes), but the icon language is **emoji throughout**
(🥽 ☰ 🖥 ☁️ 📷 🕒 📏 🗺 📡 ✏ ↩ ⟳ 💾). Consequences: platform-dependent rendering,
no colour control (emoji ignore `color`, so active states only recolour rings),
several near-synonyms (☁️ rail = stream keyframes, ☁ viewer = point cloud, 📡 panel =
RTC stream), and zero text labels on touch devices where `title` never shows. A small
inline-SVG icon set with 8 px captions on the rail would resolve discoverability,
consistency, and a11y in one change.

### Feedback loops

The capture → inference loop is well-instrumented for the *fast* path (busy shutter,
"Analysing…" sweep, typed error copy, autosave narration — `src/main.ts:200-323` is
genuinely good error UX). It degrades on the *slow* path that production hardware
actually has (~20 s/frame vision inference): an indeterminate sweep with no elapsed
time, no queue position for stacked auto-captures, no cancel, and a results dialog
that can expire (9 s) faster than the inference that produced it took to run. The
editor's job system has the inverse problem — instant queueing feedback, then silence.
Both would be fixed by the same primitive: a persistent, timestamped activity feed
(the `/events` socket already carries the data server-side).

### Top 5 highest-value UX fixes (ranked)

1. **Confirm/undo for destructive actions** — "Clear session" (`panel.ts:129-134`)
   and history "✕ delete" (`history.ts:128-141`) irreversibly destroy user data in
   one unlabelled tap, adjacent to frequent controls. Cheapest fix with the highest
   downside-prevention.
2. **Label the action rail** (and swap emoji for SVG): 8 px captions under the six
   rail buttons. Nearly every "what does this button do?" failure on the phone traces
   to this one component.
3. **Honest long-inference feedback**: elapsed-time counter + cancel on the busy
   shutter, and keep the latest-scan dialog open until the next capture instead of a
   9 s timer (`src/main.ts:790-791`). This is the core loop; 20 s of dead air is
   currently the product's defining feel on real hardware.
4. **Push job/scan status over `/events` into both surfaces** — live job progress in
   the editor's guided processing drawer and "keyframes → reconstruction ready" notifications on the
   phone. Closes the loop that currently ends at "Queued".
5. **Status-channel separation in the scanner HUD**: persistent state (tracking,
   coverage) vs transient toasts (warnings, results) so messages stop overwriting
   each other (`#status-text` today is last-writer-wins across ~15 call sites).

---

*§4, §6 and §7 and their screenshots were redone on 2026-11-29 for the capture bar and bottom sheets; the assessment
above predates them. Generated 2026-07-02 against an isolated instance (mock inference, seeded test-home
corpus, LingBot-Map fixture). Screenshots: Playwright Chromium — iPhone 15 emulation
for mobile surfaces, 1440×900 for the editor. One capture caveat: the 🥽 runtime
switch is hidden in the scanner screenshots because headless Chromium reports no
`immersive-ar` support (`src/main.ts:186-189`) — on a real phone with WebXR it appears
at the top of the action rail.*
