# Companion Scan — UI/UX Manual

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
Companion Scan Spatial Editor (`/editor`, implemented by `viewer.html` + `src/viewer/*`).

> **Sections 1 to 7 describe the phone before wave 29** and their pictures show it. Home, the new camera
> screen, Things, the Finish sheet, the Room page and Settings have since replaced those surfaces.
> [docs/ui-flow/](../ui-flow/README.md) has today's phone screens and
> [the wave's plan](../factory/29-footprint-redesign/README.md) says what each one does.

All screenshots in `ui-manual/` were captured from a live instance (the API server in
`INFERENCE_MODE=mock`, Vite dev server, seeded with the generated test-home corpus and
the LingBot-Map fixture session) driven by Playwright — iPhone 15 viewport (393×852)
for the scanner pages, 1440×900 for the editor. Because the shots come from the
scripted XR8 mock, the "camera feed" shows the mock's colour-blob furniture palette
(sofa = orange, tv = blue, table = brown, plant = green) rather than a real room.

Contents:

1. [Start screen](#1-start-screen)
2. [Scanner HUD](#2-scanner-hud)
3. [Capture button](#3-capture-button)
4. [Capture bar and More](#4-capture-bar-and-more)
5. [Latest-scan dialog](#5-latest-scan-dialog)
6. [Scan sheet](#6-scan-sheet--objects-export-settings)
7. [History sheet](#7-history-sheet--past-scans)
8. [WebXR landing page](#8-webxr-landing-page)
9. [Smoke-test page](#9-smoke-test-page)
10. [Companion Scan Spatial Editor](#10-companion-scan-spatial-editor)
11. [Cross-cutting UX assessment](#11-cross-cutting-ux-assessment)

---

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
| **`#ar-help` hint** (hidden by default) | Populated and revealed only when no AR runtime is available — per-platform guidance (Safari/HelloXR on iOS, Chrome+ARCore on Android, "open on a phone" on desktop). | `src/main.ts:625-639`, markup `index.html:1116` |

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
| Failures map typed `InferServerError` codes to actionable copy: timeout → "Server took too long", network → "is Tailscale connected?" / "You are offline", model-loading → "retry in a few seconds", unavailable → "try WebGPU in the panel". | `src/main.ts:288-315` |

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

A bottom sheet like the scan sheet (`#history-drawer`, `src/ui/history.ts`). Nothing opens it on the phone since the
Room page's **Scans** took its place (wave 29's 0011); the code is still there. The sessions come first, each with **Load** and **Delete** (Delete asks first); a header tap
expands the session's objects. The map of scan locations sits under the list: a basemap only when the Scan server names
one (`MAP_TILE_SOURCE`), otherwise pins on a blank canvas.

---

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

## 10. Companion Scan Spatial Editor

![Viewer overview](ui-manual/viewer-overview.png)

`/editor?project=<id>` — the desktop surface where scans become a persistent,
editable Place. The implementation remains `viewer.html`: the top bar owns account,
Place status, sharing and a unified View menu; the left panel is the way around the
Place; the right panel has what is picked, guided processing and review. The viewport
retains the Three.js scene and floating HUD elements. Logic lives in
`src/viewer/viewer.ts` (+ `measure.ts`, `geomap.ts`, `livefeed.ts`, `lingbot-map.ts`).

The screenshot shows the seeded test-home world with "Media Room C" selected: fitted
camera, per-object labels, transform gizmo, and the floating inspector (top-right).

### 10.1 Top bar

| Control | What it does | Source |
|---|---|---|
| **Companion Scan + account** | Compact two-line product mark (on a phone, "Scan" alone, which fits at the text floor below) followed by the signed-in Companion Intelligence account link. Portal OIDC identifies the user; it is separate from later Companion Memory publishing. | top bar |
| **Place status** | Current Place name, scan count, layer count (the Layers rows with something to show), and jobs finished out of all jobs, with a progress bar. | top bar |
| **Share** | **Copy view-only link**, **Comment** and **Edit**, each copying the Place's existing link for that role (a role with no link here is disabled and says "Coming soon"); **Open on another device**, a QR code and link to this Place's editor with no key on it; and **Connect an AI agent**. The owner link is not listed. **Scan with a phone**, under Add a room in the left panel, gives a link and a QR to the scanner for this Place, naming the Place (`?world=` and `?project=`) and holding no key: a phone signs in, and a signed-in account holds a role on every Place. Where the server has no sign-in and asks for a key all the same, the link is the scanner link the server gave, with the Place named as well. A copy the page cannot make itself (plain http) leaves the text selected in a field. | `#share-menu`, `src/viewer/share-menu.ts`, `src/viewer/device-entry.ts`, `src/viewer/device-link.ts` (`phoneScan`), `src/viewer/scanner-share.ts`, `src/ui/copy-text.ts`; `tests/unit/node/phone_scan_link.test.ts`, `tests/unit/server/phone_scan_link.test.ts` |
| **Help** | How to turn, slide, zoom and select, worded for touch or a mouse, and what the coloured outline, label, frame, line and pins in the view mean (`tests/unit/node/editor_help.test.ts`). | `#help-menu` |
| **View** | Six layer toggles (camera trail; scanned images & frustums; detected objects; hit points; planes; splats & photogrammetry) with **Show all** and **Hide all**; a layer this Place has no data for is disabled and says why. Below them: the object filter, render mode, GIS map, ground grid, tags and calibration anchors. Render style is a view setting, not a row of persistent toolbar buttons. | `#view-menu` |
| **📏 Measure** | Toggles the two-click measurement tool (below). | `viewer.html:815`, `viewer.ts:1877-1883` |
| **🗺 Map** | No longer a toolbar button: the geo-map drawer (Leaflet, scan pins) opens from the View menu's "GIS map" checkbox. | `#view-toggle-map` in `viewer.html` |
| **📡 Live** | Toggles the live-feed panel (WebRTC stream from a phone mid-scan; live frustum + points + detections). | `viewer.html:817`, `viewer.ts:1872-1875`, `livefeed.ts` |
| **← AR App / 🥽 WebXR** | Navigation back to the phone scanner surfaces. | `viewer.html:818-819` |

On small screens the bar prioritises the current Place, View, Help, Navigate and Share;
information that does not fit moves into the relevant drawer rather than becoming a
horizontal row of tiny buttons. A menu closes on a press outside it or on Escape.

#### Phones, tablets and short screens

On a screen 720 px wide or less the two panels are sheets over the foot of the view,
opened by **Rooms** and **Details** and shown one at a time; they start closed, as they do
on a screen 500 px tall or less. A tap on an object, or on its label, selects it and shows
its card without covering the view: **Details** then opens its editor.

#### Move mode

The **Move** button beside the tools (`#btn-move`, `src/viewer/move-mode.ts`) turns moving
on. Outside it, a drag only turns the view, except with a mouse on a thing the person picked.
While something is moved and unsaved, a banner names it and offers **Save** and **Discard**,
plus **Done** in Move mode; a second finger cancels a drag, and Escape cancels a drag or leaves the mode
(`tests/unit/node/move_mode.test.ts`).

#### Measurement tool

![Measure tool active](ui-manual/viewer-measure-tool.png)

Click 📏 (button gains `.active`, HUD info reads "Measure: click two points on the
scan"), then click two points on the scan. A yellow marker pair + line is
drawn with a "3.36 m" pill label that re-projects every frame; a third click starts a
new measurement, and toggling off clears everything. A point goes only on scan
geometry: the raycast uses the area tool's `isPickable` (`src/viewer/measure-area-tool.ts`),
which skips anything not drawn, the editor's overlays and the move tool's gizmo
(`MeasureTool.handleClick` in `src/viewer/measure.ts`, tested in
`tests/unit/node/measure_tool.test.ts`; click routing `viewer.ts:225` region). A length reads "m" only where the scan records a
metre unit, "units" where it is arbitrary, or the object was resized or moved, and
"≈ m · unit not confirmed" where no unit is recorded; the inspector's position and size
follow the same rule with "≈". The Measure button ships in every build;
the test hook `window.__measureTool` is set only in a dev build or under `?mock=editor`.

#### Area and angle tool

The polygon button beside the distance tool (`#btn-measure-area`, `src/viewer/measure-area-tool.ts`) measures a shape.
Click its corners in order and close it on point 1, with Enter or with **Close shape**
(`tests/unit/node/measure_area_tool.test.ts`). The panel then lists the area on the best-fit plane, the perimeter, edge
lengths, interior angles and the out-of-plane distance, and refuses an area for an outline that crosses itself (`tests/unit/node/measure_area.test.ts`). It writes "m" only where the scan records a metre
unit; the seeded test homes record none, so there it reads "units" (`tests/mock-measure-area.spec.ts`). It reads
"units" as well for a point on an object moved or resized in the editor (`tests/unit/node/measure_area_tool.test.ts`).
A loaded floor plan's room areas are listed under the numbers, read only (`tests/mock-measure-area.spec.ts`).

### 10.2 Left panel: the plan and the lists

The Place's plan is at the top. Under it are **Rooms**, **Things**, **Photos** and **Notes** for
the whole Place, or **Things**, **Scans**, **Photos** and **Notes** for the room the view is in,
with the room's name, when it was scanned and **More** (Rename, Scan again, Download the 3D file,
Remove the room). A press on a room in the plan, in the list or in the view goes there.

| Control | What it does | Source |
|---|---|---|
| **Hide panel / Show panel** (Ctrl+B) | Closes the panel to a rail of its lists, or opens it. A list opened from the rail lies over the view until something is picked or Esc; **Keep open** gives it its place back. | `#btn-panel`, `src/viewer/editor-layout.ts` |
| **The panel's edge** | Drags to another width. All the way in makes the rail. | `#sidebar-grip` |
| **Find a thing** | Looks in the names of the things listed. A comma separates names and a minus leaves one out, as in `-wall`. | `#catalogue-search` |
| **Add a room** | The ways to scan one: the phone's code, files from this computer, a headset. | `#add-room` |
| **Spatial authoring** | Folded under Things: numbered objects, overlays, states and relationships. | `#scene-authoring` |

In **Scans**:

- **Scan health**: each scan row carries a status (**Capture looks good**, **Check scan**,
  **Scan again**, **Not checked**, **Needs a look** or **Has problems**) that opens a checklist:
  Capture, Measurements, Position in the Place, Photos, 3D reconstruction, Processing and
  Objects. Each row reads **Passed**, **Check**, **Problem** or **Not known**, with one next step
  where there is one (**Check next**, **Move it**, **Scan again**, **Fix size**). A row with no
  evidence reads **Not known**, never **Passed**, and nothing claims a scan is complete
  (`src/viewer/scan-health.ts`, `src/viewer/scan-health-panel.ts`,
  `tests/unit/node/scan_health.test.ts`).
- **Scan row** = visibility checkbox + name + meta (captured date, alignment/accuracy,
  Place/Area provenance)
  + status line. The checkbox toggles the scan's whole subtree without selecting it
  (`viewer.ts:444-457`); clicking the row selects the scan, attaches the transform
  gizmo, opens the inspector + Edit tab, and **fits the camera** to it
  (`viewer.ts:476-478,933-946`).
- Status lines narrate the progressive load pipeline: "Loading GLB..." → "Preview 12
  KB..." → "Preview shown - loading full quality..." → "Ready - optimized 517 KB -
  draco" (`viewer.ts:488-509`) — the coarsest LOD appears within a few hundred ms
  while the Draco full-quality GLB streams in behind it.

### 10.3 Right panel: Project, Layers and Edit

![Project view](ui-manual/viewer-world-tab.png)

The panel is closed until something is picked, or until **Details** or **Place settings** opens it.

| Tab | Contents |
|---|---|
| **Project** | Place type and names, Guided Processing, World export, Alignment checks and the Advanced queue. |
| **Layers** | Map quality and source layer visibility. Each layer remains independently toggleable. |
| **Edit** | The selected scan's or object's transform, and an object's semantic tag or notes. |

### 10.4 Right panel: guided processing and review

![Layers tab](ui-manual/viewer-layers-tab.png)

- **Guided stages**: **Prepare** (metadata/layers/alignment), **Understand**
  (semantic analysis and Things), **Reconstruct** (LingBot-Map and splats), and
  **Publish** (Companion Memory/export). Each stage requires an explicit selected
  scan where applicable and records its job history.
- **Which scan a job runs on**: the guided stages, Floor plan, SenseNova and Splat tools
  each name the selected scan by their buttons. The editor selects the newest scan when a
  Place opens, unless one was picked while it loaded, and keeps the pick when the Place
  reloads (`tests/mock-editor-scan-pick.spec.ts`).
- **Scene layers**: one checkbox per layer type that has something to show (point cloud,
  meshes, floors, detections, labels, camera path, camera frustums, RGB frames, the 4D person
  and the calibration anchors, and Depth for a Place with a scan that kept the LiDAR depth
  layer, which starts hidden; the semantic-mask and splat rows are not listed, and Depth is
  not either for a Place with no such scan: `tests/unit/node/lidar_layer_editor.test.ts`), with
  counts that read "N items", "N frames", "no frames" or "none" and their provenance;
  toggles drive global layer visibility (`viewer.ts:1182-1215`, counts
  `1305-1325`, visibility model `1329-1372`).
- **LingBot-Map Reconstruction** section (`viewer.html:906-920`): status text explains
  the state machine — no session → "no streamed keyframes"; no manifest → "Queue the
  lingbot-map-reconstruct job"; ready → "Reconstruction ready — 3,655,008 points, 24
  poses." with run stats (`viewer.ts:948-999`). Two checkboxes toggle the dense-point
  overlay and camera-path overlay under the selected scan (`viewer.ts:1857-1862`).
- **Trained Splat** section: when the selected scan has been through the
  `splat-train` world job (Brush), shows "Trained splat ready — N gaussians" with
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
- **Gaussian Splats** manual loader (from the Spark viewer work): URL field + file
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
the Spatial Editor next to the seeded test homes.*

**Improvement opportunities (splat layers)**
- Three adjacent splat-related panels (layer row, Trained Splat, manual Gaussian
  Splats) carry different mental models (per-scan pipeline artifact vs ad-hoc viewer
  asset); a single merged section with a source badge would read better.
- Loading a 50 MB `.ply` gives no progress feedback — status flips from "Loading
  trained splat…" straight to ready; a byte-progress indicator would help on phones.

### 10.5 Review and editing

Empty-state copy: "Click a scan or object in the viewport to move it, label it, and
assign semantic categories." With a selection:

| Control | What it does | Source |
|---|---|---|
| **Name + Rename** | Renames the selected object, saved in the same patch as its tag and notes. A whole scan is not renamed here. | `src/viewer/object-panel.ts`, `viewer.ts` (`renameSelectedObject`) |
| **Physical thing** | Read-only: the Thing the object was matched to across scans or linked to by you, or "Not linked". | `src/viewer/object-panel.ts` |
| **Move / Rotate / Scale** | Switches the viewport transform-gizmo mode. | `viewer.html:941-947`, `viewer.ts:1846-1848` |
| **Position / Rotation / Scale fields** | The selected object's position (m), rotation (Euler XYZ, degrees) and scale as numbers. A typed value applies on Enter or on leaving the field and saves as Save Transform does; a zero scale is refused. A whole scan has none: Place precisely places it, with its size locked. | `src/viewer/object-panel.ts`, `src/viewer/object-transform.ts` |
| **Save Transform** | Persists the gizmo transform as a Place patch. | `viewer.ts:1842-1844` |
| **Semantic tag grid** | One-active chip set (sofa/table/door/...); selection recolours in semantic mode and queues a tag write. | `viewer.ts:1766-1782` |
| **Notes + Save Notes** | Free-text note stored on the object. | `viewer.ts:1784-1792` |
| **Tags and notes (whole scan)** | A scan holds no tag or note of its own, so in place of the two rows above the tab says they belong to objects, with a button to the review note for the scan. | `viewer.ts` (`syncEditPanel`), `tests/mock-editor-scan-notes.spec.ts` |
| **Hide Object (saved as patch)** | Non-destructive hide persisted server-side. The Edit tab lists hidden objects, each with a Show button that writes it back. | `viewer.ts` (`renderHiddenObjects`, `unhideObject`) |

### 10.6 Viewport HUD

- **`#hud-info`** (top-left): world name, scans loaded, point + detection totals
  (`viewer.ts:1533-1552`); also repurposed for tool hints ("Measure: click two
  points…").
- **World HUD** (bottom-left, `viewer.html:991-1000`): compass that tracks the camera
  heading, an adaptive scale bar that picks a round length spanning 58-130 px at
  the current zoom, and an ENU + lat/lng readout of the orbit target
  (`viewer.ts:1554-1599`). The bar says metres only when every scan on screen records
  metres, by the rule the Distance and Area tools use: "≈ 2 m" where the AR runtime
  estimated them, "2 units" where a scan is known not to be in metres, and
  "≈ 2 m · unit not confirmed" where a scan records no unit; its tooltip says why
  (`src/viewer/scale-bar.ts`, `tests/unit/node/scale_bar.test.ts`). The Room map's bar
  follows the same rule.
- **Inspector panel** (top-right, `viewer.html:1003-1007`): name, world position,
  size, room/floor of the clicked scan or object, with ✕ to clear selection
  (`viewer.ts:1036-1062`).
- **HUD controls** (bottom-right, `viewer.html:1010-1016`): **⟳ Reset** (re-fit
  camera, `viewer.ts:1805`), **☁ Cloud** (point-cloud visibility, `1815`), **🏷
  Labels** (`1822`), **⬡ Bounds** (detection boxes, `1829`), **💾 Save Tags** (flush
  pending tag edits, `1834`; says "Nothing to save" when none is waiting,
  `tests/mock-editor-scan-notes.spec.ts`). Off states render at 40 % opacity
  (`viewer.ts:1354-1362`).
- **Placeholder** teaches the camera controls before any scan loads: "Mouse: rotate ·
  Scroll: zoom · Right-click: pan" (`viewer.html:982-986`).

### Design intent

- **Monospace/terminal styling** (`viewer.html:44`) deliberately contrasts with the
  phone app's humanist face: this is the operator/workbench surface.
- The four tabs mirror the data model: *Scans* (inputs) → *World* (assembly + jobs) →
  *Layers* (derived artifacts) → *Edit* (curation). Selection state flows across
  panels — clicking geometry updates the list, inspector, Edit tab, and LingBot panel
  simultaneously (`viewer.ts:933-946,1011-1022`).
- Progressive LOD loading plus per-scan status text keeps a 24-scan world interactive
  within seconds while being honest about what's still streaming.
- **Text and targets.** No text the page's stylesheet sizes is under 12 px, or under 14 px on a
  touch screen (one token, `--ci-text-min`), the two Place on map dialogs and the text on
  their maps included, and on a touch screen every job button and the
  Scan layers and external splat controls are at least 44 px tall. Sizes that script writes
  (the inspector's notes, the geo-map and live-feed panels, the area tool's labels) are not
  covered yet (`tests/unit/server/editor_text_targets.test.ts`).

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
- **Measure lacks affordances beyond entry**: no escape-key exit, no "click 1 of 2"
  progress indicator, and the only reading is the 3D pill (no sidebar list of past
  measurements to copy).
- **HUD-button state = opacity only** (`viewer.ts:1354-1362`) — 40 % vs 100 % is hard
  to judge for colour-low-vision users and invisible in bright rooms; reuse the
  `.active` pill treatment the toolbar already has.
- **Copy buttons flash but don't confirm failure**: clipboard writes can reject on
  non-secure/permission-denied contexts and the catch is silent (`viewer.ts:1261-1268`
  region). Surface an error state.
- **Edit-tab save buttons don't disable while in flight** (Save Transform/Notes/Tags),
  so slow networks invite double-submission.

---

## 11. Cross-cutting UX assessment

### Information architecture

The product splits cleanly into **capture** (phone scanner), **triage** (smoke page),
and **curation** (Spatial Editor), and each surface's layout matches its job: the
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
   the Spatial Editor's guided processing drawer and "keyframes → reconstruction ready" notifications on the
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
