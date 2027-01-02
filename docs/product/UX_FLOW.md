# UX Flow & FTUE Spec — Companion Scan

Use the [current controls](UI_MANUAL.md#current-controls) and [screen tour](../images/screens/current/README.md) for the current build. This design history also records earlier capture flows, control identifiers and proposals. Check the [release gates](../roadmap.md#release-gates) before treating a proposal as ready.

## Walkthrough for a new user

1. **Choose a space.** Open Home, check which Place is selected and look under Settings for the server. A paired phone can open Account without signing out. [Pairing](../../tests/mock-pair-entry.spec.ts)
2. **Start with a room.** For a repeat visit, choose the same floor marks. Open the map to see what is missing. Ask Companion can point back to a tag when you request it. [Coverage](../../tests/mock-native-ar.spec.ts) · [Live questions](../../tests/mock-companion-rehearsal.spec.ts)
3. **Check the result.** Finish, confirm the destination, then look for the saved room or a local copy awaiting retry. [Finish](../../tests/mock-footprint-finish.spec.ts) One finger turns the 3D preview and the map, while the scan saves too. **Turn** does it without a drag. [Turning](../../tests/mock-finish-turn.spec.ts)
4. **Open the editor.** Select a room and ask about a specific thing. Check the cited evidence and match before making an edit. [Saved scenes](../../tests/mock-scene-companion.spec.ts)

| Phone · Choose a room | Tablet · Check a thing | Landscape tablet · Finish | Desktop · Review |
| --- | --- | --- | --- |
| [![Home with a plan and room list](../ui-flow/mobile/glance.png)](../ui-flow/mobile/glance.png) | [![Sofa selected on Home](../ui-flow/tablet/glance-picked.png)](../ui-flow/tablet/glance-picked.png) | [![Named room ready to save after rotation](../ui-flow/tablet/03-finish-landscape.png)](../ui-flow/tablet/03-finish-landscape.png) | [![Editor layers and generated scene](../ui-flow/desktop/06-show.png)](../ui-flow/desktop/06-show.png) |

On Home, compare **Rooms**, **Things**, **More ways to scan** and **Ask AI** in the [paired phone and tablet views](../ui-flow/README.md#phone-and-tablet). A phone form opens at the bottom. The tablet form centres on the available area. Check that the draft survives rotation and that the save action stays visible. [Tablet dialogs](../../tests/mock-tablet-dialogs.spec.ts) · [Save and recovery](../ui-flow/README.md#save-and-recover)

The [device gallery](../images/screens/devices/README.md) identifies browser emulation and installed apps. For Quest and immersive browsers, follow [the headset controls](SCAN_A_ROOM.md#quest). For pairing and camera permission screens, see [browser tools](../images/screens/browser/README.md).

If a count will guide a decision, [compare live sightings](../operations/SCENE_COMPANION.md#compare-live-counts) and inspect the flagged matches. For saved walks, [check photos](../testing/ASK_SPATIAL_REHEARSAL.md#verify-an-answer-and-edit-the-saved-scene) before acting on a label. An external reader can [practice a handoff](../operations/AGENT_MCP.md#rehearse-an-inventory-handoff) without changing the Place. [Practice tests](../../tests/unit/server/agent_mcp_server.test.ts)

## Design history

**Related docs:** [README.md](../README.md) · [../architecture.md](../architecture.md) (canonical system design) · [UI_MANUAL.md](./UI_MANUAL.md) (exhaustive control catalog) · [../roadmap.md](../roadmap.md) (timelines / shipped-vs-planned)

This doc sits between ../architecture.md (the engineer's system sequence) and UI_MANUAL.md (the surface-by-surface control reference). It owns the *narrative*: the first-time journey, the mental model of the four capture pipelines, and the FTUE improvement backlog.

> **Current product vocabulary:** the user starts with a **Place**, may choose
> an **Area** such as a room or floor, then creates or uploads a **Scan**. The
> desktop destination is the **Companion Scan Editor** at `/editor`.
> See [PLACE_SCAN_DESIGN.md](PLACE_SCAN_DESIGN.md) for the canonical contract;
> legacy `WorldProject` language in implementation details refers to the
> compatible ENU scene record, not a separate user concept.

> **Phases 0 and 1 describe the phone before wave 29.** Home, the Finish sheet and the Room page have since replaced
> the start screen, the onboarding steps, the scan sheet and the history drawer. [docs/ui-flow/](../ui-flow/README.md)
> has today's phone screens and [the wave's plan](../factory/29-footprint-redesign/README.md) says what each one does.

The [current workflow images](../ui-flow/README.md) come from the [mobile](../../tests/mock-ui-mobile.spec.ts) and [desktop](../../tests/mock-ui-desktop.spec.ts) tests. The [earlier mobile screens](ui-flow/README.md) accompany the historical walkthrough below.

---

## 1. Purpose & the everyday-user persona

### Who this is for

The **everyday user** is a non-expert who owns a place — a home, a workshop, a rental, a small shop — and wants to **digitize it into a private, structured, explorable map they control**. They are not a 3D artist, a photogrammetry hobbyist, or a SLAM engineer. They will not read tooltips, will not know what "ENU" or "gaussian splat" means, and will judge the product by one question: *"Did I capture enough, and can I go look at it?"*

Their intent is concrete:

- Walk through a room with their phone and have it "understand" the space.
- End up with something they can open later, explore in 3D, label, and share with a specific person (a contractor, an insurer, a family member) — without it being public.
- Do all of this without learning a pipeline.

Everything in this doc is measured against that persona. Jargon, hidden verdicts, and dead-end developer copy are treated as bugs, not details.

### What a "4D map" is (one paragraph)

A **4D map** in Companion Scan is a `WorldProject` (`src/world/types.ts`): an anchored spatial container living in a single `LocalFrame` of type `ENU_Y_UP` — units in **meters**, axes **x = east, y = up, z = north**, anchored at an `originGeoPose` (lat/lng/altitude/bearing). It holds one or more `ScanManifest`s, each carrying typed **layers** — `points`, `mesh`, `floor`, `detections`, `labels`, `cameraPath`, `cameraFrustums`, `rgbFrames`, `depth`, `splat`, `semanticMasks` — so geometry, semantics, and provenance are addressable separately instead of fused into one flat mesh (that is the *structured* part). The **4th dimension is time**: it does not live in a single mesh but in the per-frame observation stream (`FrameObservation.timestamp` + pose/intrinsics/frustum — the camera's path through the space over capture time), in each scan's `capturedAt`, and in the append-only `EditPatch[]` edit history (every patch stamped `createdAt`). Because of that time axis, one world can hold **multiple scans of the same place captured at different moments** and replay the camera trajectory — the map is a time-series of posed observations composed into one anchored frame, not a static snapshot.

---

## 2. End-to-end journey map

Five phases. The first decision is always the **Place** (and, when useful, an
**Area**). Phases 0–1 happen on the phone through **Scan a Place** or **Upload
Content from a Place**. Phases 2–4 happen in the **Companion Scan Spatial
Editor** (`/editor`, implemented by `viewer.html`) plus the async server job
queue.

```mermaid
flowchart TD
  subgraph ftue ["Phase 0 - Install / FTUE - phone"]
    A1["Open HTTPS link -> #start-screen"]
    A2["2-step onboarding overlay with setup status"]
    A3["Grant camera + motion"]
    A1 --> A2 --> A3
  end

  subgraph scan ["Phase 1 - Scan or upload content from a Place"]
    B0["Choose/create Place -> optional Area -> calibrate"]
    B1["Scan: move slowly - tracking init; Upload: select media"]
    B2{"Capture mode?"}
    B3["Manual - tap capture-btn"]
    B4["Auto-capture - snap while walking"]
    B5["Cloud keyframe stream to server"]
    B6["RTC live - stream to editor"]
    B7["Quality monitor - coverage / drift / light"]
    B1 --> B2
    B2 --> B3
    B2 --> B4
    B2 --> B5
    B2 --> B6
    B3 --> B7
    B4 --> B7
    B5 --> B7
    B6 --> B7
  end

  subgraph structure ["Phase 2 - Structure a Place - the editor"]
    C1["Autosave + Export GLB into the selected Place"]
    C2["Scan placed in ENU frame - GPS anchor plus repeatable local calibration"]
    C3["Inspect layers - toggle - measure"]
    C4["Right panel - move / rename / tag / note -> EditPatch"]
    C1 --> C2 --> C3 --> C4
  end

  subgraph process ["Phase 3 - Guided processing - server queue"]
    D1["Understand -> Reconstruct -> Publish"]
    D2["lingbot-map-reconstruct -> point cloud + poses"]
    D3["splat-train -> splat.ply"]
    D4["splat-detect -> interactions.json boxes"]
    D5["semantic-pass / depth / align / merge - plan artifacts"]
    D1 --> D2
    D1 --> D3
    D1 --> D4
    D1 --> D5
  end

  subgraph share ["Phase 4 - Export / share the Place"]
    E1["Share links - view / comment / edit / scanner / owner"]
    E2["export-world job - bundled Place artifact"]
    E3["Recipient opens the scoped editor"]
    E1 --> E3
    E2 --> E3
  end

  A3 --> B1
  B7 --> C1
  C4 --> D1
  D2 --> E1
  D3 --> E1
  D4 --> E1
```

---

## 3. FTUE spec

### 3.1 Current onboarding (verified)

The first screen a new owner sees is the **first run** over Home (`#start-screen`): `wireOnboarding` in `src/main.ts` opens `openFirstRun` (`src/ui/fp/first-run.ts`). With no server it opens at Welcome and connect (**Scan a room in 3D**, or **Scan with your headset** on a headset). With a server it opens at **Your first room**. It is gated on the `localStorage` key **`companion-scan-onboarded`** (constant `ONBOARDING_KEY` in `src/shared/storage-keys.ts`): it shows only while that key is unset. Finishing it writes the key. [First run](../../tests/mock-footprint-first-run.spec.ts)

The **onboarding overlay** (`#onboarding-overlay`, z-index 25) is no longer part of the first run. It opens from Settings > **Help and tips** and for `?onboarding=1` (`runOnboarding` in `src/main.ts`). Its two steps, quoted verbatim from `index.html`:

| Step | Icon | Title (`.onboard-title`) | Description (`.onboard-desc`) |
|---|---|---|---|
| 0 | camera | **Before you scan** | "• Camera sees the room • Motion tracks where you stand • Your phone asks when you start" |
| 1 | refresh | **Walk slowly** | "Move steadily and keep the camera up. Moving fast loses tracking. Coverage fills in as you go." Below it, three setup rows from `src/ui/ftue-status.ts`: Companion Memory, Model and Sign-in. When none of them answers, one Server row replaces them. It asks for a sign-in when a login in front of the server does. See [First-run setup status](../../README.md#first-run-setup-status-and-settings). |

**Controls:** one button, `#onboard-next-btn` (**`Continue`** on both steps), and two `.onboard-dot` progress dots. There is no Skip: step 0 comes before the system's permission prompts, and App Review 5.1.1(iv) asks for a neutral title and one button there. The overlay is a `role="dialog"`. On finish it writes `localStorage['companion-scan-onboarded'] = '1'` and hides.

**Skip paths** (where `onboarding` is set in `src/main.ts`): **`?onboarding=0`**, **any `?mock`** value, a helper's link or Back from the editor to Details (`placeSettings=1`, written by `markPlaceSettingsBack()`) skips the first run (`?mock=webxr` also installs the iwer WebXR emulation runtime). `?onboarding=1` shows the overlay instead. `?firstrun=1` forces the first run even under a mock. `?firstrun=welcome` opens it at Welcome and connect whatever the server.

**Re-entry:** there is no `?` button. Settings > **Help and tips** replays the overlay from step 0. During a walk, **More** > **Scanning tips** opens the help page, which repeats the overlay's two steps (`openHelp` in `src/ui/help-page.ts`).

**Place step:** there is none. Home opens on a place (`placeOfThisPhone` in `src/project/place-list.ts`: the place of the latest scan, else the account's only place). **Scan a room** starts the walk in it with no sheet first. The app icon and the place's name on Home open **Places**, which has **New place**. A walk reads location only when it is already allowed (`locationAllowed` in `src/main.ts`, `src/geo/walk-location.ts`), so neither the first run nor the start of a walk shows a location prompt. [Home](../../tests/mock-footprint-home.spec.ts) · [Walk location](../../tests/unit/node/wp-walk-location.test.ts)

**Places:** the view above every place (`openPlacesPage` in `src/ui/fp/places.ts`). The app icon opens it from a place and closes it again. It shows the places as a **List** or on a **Map**, with **New place** above them and a menu beside each place: **Rename**, **Details** and **Delete**, less what the account may not do with a place shared with it. The map draws a named pin where `GET /project-locations` puts a place, shows the open place under it until another pin is pressed, and lists the rest under **Not on the map**. It has streets, which the server fetches through Companion Portal; a server that turned them off (`MAP_TILE_SOURCE=none`) shows the pins alone. [Its drawing](../../tests/unit/node/vector_tiles.test.ts) With several places and none chosen, Home is this list. [Places in a browser](../../tests/mock-footprint-settings.spec.ts)

**A place** has three tabs, **Details**, **Rooms** and **Things**, over one bar. It opens on Rooms.

- **Details** is one pane with everything the place says of itself (`src/ui/fp/place-details.ts`): name, type, address and notes, which are changed there; its rooms, things, scans and dates; its map position and the bigger place it is in; its marks and suggested fixes; **Use your own AI** and **Delete place**. [Details](../../tests/unit/node/footprint_place_settings.test.ts)
- **Rooms** has the place's plan, then each room. The plan has a marker for each thing with a spot: an icon for its kind, or a dot where there is no room for one or the find is unsure. A tap on a marker names the thing in a row under the map, which opens it. The line there says how many more things are only under Things. A tap on a room, with no marker picked, opens the room. A place with one unnamed room has no room name on it.
- **Things** has the search, then the things by room. While something is typed the answers take the list's place. [Things](../../tests/mock-footprint-things.spec.ts)
- **The bar** at the foot is one row: **Scan a room**, **More ways to scan** (Whole home, Object, Tripod control, Photos, Video), **See in 3D**, **Ask AI** and **Edit**. The last three come with the first room, and Ask AI and Edit are for someone who can change the place. See in 3D draws the lined-up rooms where they stand, and with none lined up yet, each room side by side (`tests/mock-footprint-home-3d.spec.ts`). A phone and a tablet have the same buttons and open the same views; on a computer the editor is the 3D view too, so one **View and edit** stands for both. On a phone that can't scan as you walk, Tripod control has Scan a room's place and the reason is over the bar.
- **Ask AI** opens the assistant over Home. A server with no Hub model says so and offers **Use your own AI**, which is in **Details** as well.

[Home in a browser](../../tests/mock-footprint-home.spec.ts) · [Home's parts](../../tests/unit/node/footprint_home.test.ts) · [Icons](../../tests/unit/node/thing_icon.test.ts)

**With no Scan server (phone apps):** **Scan a room** opens the scanner at once. The cards and controls that need a server are hidden. On a phone Home's banner says **No server yet. Scans stay on this phone and nothing gets named.** with **Connect**. **Save room** keeps the 3D model on the phone instead of uploading it. Home lists those models under **3D models on this phone**, each with Share and Delete (`src/ui/no-server.ts`, `src/ui/kept-models.ts`).

**Permission timing:** after the first run, the flow blocks on a **Scan a room** tap (`#start-ar-btn`). Inside that click handler, *before any await*, it synchronously calls `DeviceOrientationEvent.requestPermission()` / `DeviceMotionEvent.requestPermission()` (the iOS 13+ motion prompt). The **camera** prompt fires slightly later, inside `provider.start(canvas)`.

**Readiness:** that permission call cannot be buffered and replayed later — it must sit in a real, await-free gesture handler — so the handler *is* the tap, and the only question is how early it can exist. It is attached at the top of `main()` (section 0), before the IndexedDB stores and the inference router's model load, none of which the button needs. A tap during boot is therefore honoured: it dismisses the start screen, requests motion permission inside the genuine gesture, and AR starts when section 5 is reached. `#start-ar-btn` still ships `disabled aria-busy="true"` with a `Preparing…` line in the static markup, and `setStartButtonState('ready')` clears it — that now covers only the ~50 ms until section 0 runs, plus the case where the bundle never loads at all, where staying disabled is the honest state. The same helper puts the card into a terminal `unavailable` state on the boot paths that give up (insecure context, no AR runtime, a crash in `main()`).

When a walk can't start, a page over Home says why, with the fix and a way round (`src/ui/fp/cant-start.ts`): the camera refused, motion access off, a phone that can't scan as you walk, or live scanning that didn't start. A tap that came before the runtime was known is answered the same way, so "no AR runtime" cannot end as a blank screen. Home stays until AR has started.

### 3.2 Prioritized FTUE improvements

Ordered by value to the everyday user. Each is grounded in a specific, verified gap.

1. **Surface the completion verdict + a Done/Finish affordance on the phone (highest value).**
   The quality monitor already computes a verdict — `ScanQualitySummary.status` is `ready` / `needs-review` / `needs-rescan` plus a `recommendations[]` array (`quality-monitor.ts`). But it is **only written into the GLB and shown in the editor** — never rendered on the phone. The everyday user's core question ("do I have enough?") is answerable in code but invisible where it matters.
   → Render `qualityMonitor.summary(...)` as a status chip in the HUD (`✓ Ready to export` / `Review recommended` / `Keep scanning`) with the top recommendation, and add a **`Done / Finish scan`** control near `#capture-btn` that opens the panel scrolled to Export. Make "finished" a real, visible state.

2. **Fix the help-button onboarding-key leak.**
   `#help-btn` currently **deletes** `companion-scan-onboarded` to replay and only rewrites it if the user reaches the last step. Close the app mid-replay and the key stays deleted → **full FTUE re-triggers on next launch**. It also binds a fresh advance handler on every tap without removing the prior ones, so repeated taps stack duplicate handlers and `Next` jumps multiple steps.
   → Drive replay from a parameter (do not delete the key); restore the key unconditionally on dismiss; bind the advance listener exactly once.

3. **Humanize permission + secure-context failures.**
   Motion/camera denial is caught with only `console.warn` — the user proceeds into a session that never tracks, seeing `Move camera to initialise tracking…` forever with no explanation. And the insecure-context bail shows developer copy (`HTTPS required — … run: tailscale cert <host>`) with a dead greyed `Start AR` button.
   → Replace silent denial with a persistent, OS-specific banner ("Enable in Settings → Safari → Motion & Orientation", plus camera re-enable steps). Replace the insecure-context copy with a human message ("This page must be opened over a secure https link — ask for the correct link"); keep the `tailscale` hint in the console only.

4. **Disambiguate the three capture modes.**
   Manual (`#capture-btn`), auto-capture (`📷 #auto-capture-btn`), and cloud keyframe streaming (`☁️ #stream-btn`) are three different data pipelines whose only differentiation is `title` tooltips that never appear on touch. The capture button itself is a blank circle with no shutter glyph.
   → Add a one-time labelled coach-mark sequence using outcome language ("Auto-snap as you walk", "Send frames for 3D/splat reconstruction"); give `#capture-btn` a shutter glyph and a distinct recording state when auto-capture is active; fold streaming into onboarding step 1's copy (today it mentions only "tap the capture button").

5. **Group the action rail.**
   `#scanner-action-rail` interleaves scan-tools (`📷` auto-capture, `☰` panel, `☁️` stream) with *navigate-away* controls (`🥽` runtime switch, `🖥` the editor) in one undifferentiated emoji row. Tapping `🥽` or `🖥` performs a full navigation and silently abandons the live session.
   → Split into a scan-tools cluster and a nav cluster; add short labels or first-use coach-marks; guard `🥽`/`🖥` with a "leave scan?" confirm when the session has unsaved points.

6. **Close the loop after export.**
   After `Export GLB` the button reads `Exported` and the status is `Scan exported & synced ✓`, but nothing tells the user the scan is now openable in the viewer (and autosave already uploaded it silently).
   → On successful export, surface a **`View in 3D →`** link (reuse the video-upload `#upload-video-open` pattern). Gate *manual* export behind a confirm when `status === 'needs-rescan'`, surfacing the recommendations.

### 3.3 Proposed improved onboarding step list **[proposed]**

Rework the overlay to teach outcomes and set expectations for the four capture modes and the "you'll know when you're done" verdict:

| Step | Working title | Intent |
|---|---|---|
| 0 | **Allow camera & motion** | Same permission ask, but preview the OS prompts and pre-empt denial ("if you tap Don't Allow, tracking won't work — you can re-enable in Settings"). |
| 1 | **Sweep the room slowly** | Animated sweep hint; explain the live point cloud and that moving too fast loses tracking. |
| 2 | **Three ways to capture** | Tap to identify objects · Auto-snap as you walk · Send frames for 3D/splat reconstruction. One line each, outcome language. |
| 3 | **We'll tell you when you have enough** | Introduce the coverage bar and the Ready / Review / Keep-scanning verdict so it isn't a surprise mid-scan. |
| 4 | **Finish & view in 3D** | Export a `.glb`, then open the desktop world to explore, label, and share. End on the `View in 3D →` promise. |

---

## 4. Per-phase flow detail

### Phase 0 — Install / FTUE (phone)

[![start screen](ui-flow/mobile/01-start-screen.png)](ui-flow/mobile/01-start-screen.png) [![onboarding](ui-flow/mobile/02-onboarding-step-1.png)](ui-flow/mobile/02-onboarding-step-1.png)

**User goal:** open the link, understand what the app does, grant access, and get to scanning without friction.

**Screens/controls today:**
- `#start-screen` — brand eyebrow `Companion Intelligence`, title **`Companion Scan`**, subtitle **`Private spatial memory for places you own.`**, primary CTA **`Start AR`** (`#start-ar-btn`), quiet secondary **`or upload a walkthrough video`** (`#upload-video-btn` → hidden `#upload-video-input`), and a conditional `#ar-help` block (shown when no AR runtime is found, and on a computer's browser, where it says to open the page on a phone).
- `#onboarding-overlay` — the 2 steps in §3.1.
- Permission prompts — iOS motion (from the `Start AR` click), then camera (from `provider.start`).

**Guidance signals:** `#status-text` walks `Press Start AR to begin` → `Move camera to initialise tracking…`. On first SLAM lock it flips once to `Tracking — tap to capture`. `#start-ar-btn` is enabled well *before* the status reaches `Press Start AR to begin` — it goes live at the top of the boot, and that status is only the prompt shown if the user hasn't already tapped. See **Readiness** in §3.1.

**Gaps:**
- Insecure-context bail shows developer copy + a dead greyed button; `main()` returns before onboarding ever runs.
- Motion/camera denial is `console.warn`-only — the user lands in a session that never tracks with no explanation.

**Recommended improvements:** items 2, 3 in §3.2; the reworked step list in §3.3.

---

### Phase 1 — Scan a room (phone)

[![scanning HUD](ui-flow/mobile/05-scanning-hud.png)](ui-flow/mobile/05-scanning-hud.png) [![detections panel](ui-flow/mobile/07-detections-panel.png)](ui-flow/mobile/07-detections-panel.png)

**User goal:** capture the space well enough to be worth exploring later, and know when that's true.

The everyday user must understand there are **four distinct capture pipelines**, which today look nearly identical:

| Mode | Control | What it actually does |
|---|---|---|
| **Manual capture** | `#capture-btn` (center circle) | On tap: `Capturing next frame…` → `Analysing…` → `N objects detected`; runs on-device (or WebGPU/server) inference, spawns AR pins, shows the `#infer-dialog` "Latest scan" card. |
| **Auto-capture** | `📷 #auto-capture-btn` (+`#auto-capture-count`) | Pose-delta triggered snapshots as you walk. Status `Auto-capture ON — move camera to scan`; button gets `.active`. |
| **Cloud keyframe streaming** | `☁️ #stream-btn` (+`#stream-count`) | Streams RGB keyframes to the server, seeding `sessionId`-keyed reconstruction jobs (lingbot-map, splat-train need this). |
| **RTC live** | `#rtc-stream-btn` (`LIVE · tap to stop`, hidden until active) / `📡 Start Live Stream` in the panel | Live WebRTC stream to the desktop editor's Live Feed — the editor grows a live point cloud + moving frustum in real time. |

**Screens/controls today:**
- Live HUD: `#capture-btn`, `#scanner-action-rail` (`🥽 #xr-mode-link` · `☰ #panel-toggle` · `🖥 #viewer-link` · `☁️ #stream-btn` · `📷 #auto-capture-btn` · `🕒 #history-btn`), `#help-btn`.
- `#quality-overlay`: coverage bar (`Cov` + `#quality-coverage-text`, which reads "N areas missing" while any are), drift/light/reflection badges.
- Top-left HUD: compass ring, `#status-text`, `#scan-stats` ("N pts"), `#geo-chip` (`Locating…` / coords), `#autosave-status`.
- `#infer-dialog` "Latest scan" card (auto-shows per capture, auto-dismisses ~4 s).
- `#side-panel` (`☰`): header **`Review & Export`**, step strip `Scan · Review · Edit · Export`, per-object cards, footer actions (`Export GLB`, `Export Summary`, `Server Processing`: `🗺 Generate Floor Plan`, `✍ Scene Description`, `📊 Object Report`, `Clear session`, `📡 Start Live Stream`, `AI Engine` toggle `🖥 Server` / `⚡ WebGPU`).
- `#history-drawer` (`🕒`): `Scan Memory`, Leaflet geomap, session cards.

**Guidance signals:** coverage color (green ≥80 / amber ≥50 / red) + `coverageLabel()` text (`Low — keep scanning` / `Partial — scan more surfaces` / `Good` / `Excellent`); drift badges (`⚡ Fast` / `↗ Speed`) + one-shot `⚠ Moving too fast — slow down`; `🌑 Low light` / `✦ Refl` badges; `N areas missing` from a 4×4 floor-grid density check; autosave cycle (`Autosave queued` → `Saving scan…` → `Autosaved <name> · HH:MM`).

**Gaps:**
- The **verdict** (`ready` / `needs-review` / `needs-rescan` + `recommendations[]`) is never shown on the phone.
- No "done/finish" affordance; export is buried in the side panel.
- The four capture pipelines are visually indistinct; the capture button is a blank circle.
- `🥽` / `🖥` navigate away mid-session without confirmation.
- WebGPU vs server inference is **opt-in** via `localStorage['infer-mode']` (the `AI Engine` toggle) — not auto-detected. Server-side is the default.
- `needs-rescan` scans autosave and upload silently anyway; the user only learns the verdict later on desktop.

**Note on inference (for accuracy):** default inference is `INFERENCE_MODE=ollama` with `OLLAMA_MODEL=qwen3-vl:4b`. `onnx` mode runs `LiquidAI/LFM2.5-VL-1.6B-ONNX`; `mock` mode is the deterministic colour-blob CV engine used in tests. See [../architecture.md](../architecture.md) for the full inference explainer.

**Recommended improvements:** items 1, 4, 5, 6 in §3.2; an animated sweep hint before first SLAM lock.

---

### Phase 2 — Structure into the 4D map (desktop editor)

[![editor overview](../ui-flow/desktop/01-editor-overview.png)](../ui-flow/desktop/01-editor-overview.png)

**User goal:** open the world, see scans placed correctly, and organize/label/compose them.

**Where:** the **Companion Scan Editor** at `/editor?project=<id>` (or `?world=<slug>`), implemented by `viewer.html` and `src/viewer/viewer.ts`. `?project=` opens the Place's own world (`project-<id>`), and `?token=` is the share link's role. The headset editor (`xr-world.html`) opens the same world by the same rule (`src/viewer/world-rules.ts`). With sign-in on, a page opened by a view, comment or edit link has no session, so both editors read each scan's files (its 3D model and optimized copy, trained splat, layers, floor plan and detection files) through the Place's own routes, `GET /worlds/<slug>/scans/…`, with the link's token, instead of `/scans/…`; a signed-in person keeps reading `/scans/…`.

**Screens/controls today:**
- **Rooms in the 3D view.** Every scanned room has its name over it, lined up or not (`#room-plates`). A press on the name, on the room's dots on its row or on the plan turns the view to the room in 300 ms, or cuts to it when the computer asks for less motion. The other rooms' dots drop to 60%, and `?room=` in the address names the room, so a link or a reload opens it and Back returns to the one before. Esc, the Place's name over the room's, a press on the room in the plan and Reset go back to the whole Place: every room within 40 m of the newest one (`tests/mock-editor-rooms.spec.ts`, `tests/unit/node/camera_glide.test.ts`).
- **The first view.** The whole Place as outlines, each thing in the colour of its kind, with its rooms' names, the floor, the path that was walked and the street map where the Place has a location. The photos and where they were taken, the raw LiDAR points, masks and a 4D person start off (`DESK_HIDDEN`, `src/viewer/viewer.ts`). Each place opens the same way, whatever the last one had switched on or off. In a room the five biggest things are named and the rest are dots, with a count where dots crowd (`src/viewer/room-marks.ts`). A room walked more than once with no walk lined up marks the things of all its walks. A thing two of them saw is marked once, where its newest walk saw it (`tests/unit/node/editor_first_view.test.ts`). The thing that is picked or under the mouse always has its name, and the picked one its shape in every look (`tests/mock-editor-first-view.spec.ts`).
- **Top toolbar.**
  - In the apps, **Scan** (`#shell-scan-link`, `src/viewer/shell-menu.ts`) comes first and goes back to scanning on the open Place, after the question about unsaved changes when there are some. A change still on its way to the server is waited for, up to 3 s, and then asked about, and so is one that lost to somebody else's (`leavesForScanner`, `src/viewer/viewer.ts`). A browser has Back instead (`tests/mock-editor-shell-back.spec.ts`).
  - The Place's name (`#toolbar-project`) opens the list of places (`#place-menu`, `src/viewer/place-menu.ts`): the open one ticked, then the ones at its address or within 50 m, then the rest, the ones shared with this account and the scans that are in no place. **Place settings** under them opens the right panel on the Place. Each switch is a step of the browser's history (`src/viewer/place-history.ts`), so Back returns to the place before, after the question about unsaved changes when there are some (`tests/unit/node/place_menu.test.ts`).
  - **Find a thing** (`#find-thing`, `src/viewer/find-box.ts`) looks in every room. The answers are listed under it with their rooms and marked in the view. Enter or a press goes to one. A comma or a space looks for several and a minus leaves a word out, as in `-wall -floor`. `/` goes to the box (`tests/mock-editor-tools.spec.ts`).
  - **What the server is making** (`#jobs-menu`, `src/viewer/jobs-line.ts`): "Building Kitchen's photo-real 3D", or what didn't build. A press lists them for the whole Place, with the reason and **Try again**. A scan whose photos were too few or unclear, from a walk, a video, photos or a tripod, gets **Scan again** instead, which opens Scan with a phone for its room. A failure leaves the list once a later scan of the same room has built that thing or is building it. The old scan's own panel still says it didn't build. With neither, the line isn't there (`tests/unit/node/editor_tools.test.ts`).
  - **Undo** is there after a change and says what it takes back (`src/viewer/object-undo.ts`). There is no Save: a field saves itself when it is left. While a change hasn't reached the server the top bar says **Not saved. Try again** and the editor sends it again by itself (`src/viewer/save-retry.ts`, `tests/mock-editor-saves.spec.ts`).
  - **Help** (`#help-menu`): how to move around and the keys. **Account** (`#account-menu`) is there on a server with sign-in. Inside a shell it also has the Scan server and Legal notices. In a narrow window both are behind the **?** button, which opens Help at once where there is no account.
  - **Share** (`#btn-share`), in Phase 4.
  - **Add a room**, at the foot of the left panel, has the ways to scan (`#add-room`):
    - **Scan with a phone**: a link to the scanner for this Place, with its QR on a click, when the Place issues a scanner link. It names the Place and holds no key: with sign-in on, the phone signs in and the scan goes into the Place it names (the sign-in returns to the scanner on that Place); a page opened on a share link, with no session, gets the same link and a note that the phone has to sign in. With sign-in off and a server that still asks for a key, it is the scanner link the server gave, with the Place named as well (`phoneScan`, `src/viewer/device-link.ts`; `tests/unit/node/phone_scan_link.test.ts`).
    - **From a video or photos** (`#scan-place-link`): Scan's start page on this Place. A room's Scan again opens it on the room, at the address the 3D view's Back opens (`roomPageHref`, `tests/unit/node/home_panel_wiring.test.ts`). Where live scanning can't start, its Film a video and Choose photos send into that room (`tests/unit/node/footprint_problems.test.ts`).
    - **With a headset** (`#webxr-link`), which the native shells drop.
    - **Live** (`#btn-livefeed`), only in a build with `VITE_ENABLE_WEBRTC_LIVE=true`.
- **The left panel** (`#sidebar`, `src/viewer/home-panel.ts` over the rules in `src/viewer/home-panel-model.ts`). From the top:
  - the Place's plan, the phone's own drawing (`drawPlacePlan`), each room as one floor with its walls, doors, windows and furniture where its floor plan has them, and squared to the page. Only what reaches up near the ceiling is a wall there: the sides of furniture and the walls of the floor above are left out, and so is a door in no wall (`tests/unit/node/room_outline.test.ts`, `tests/mock-footprint-room.spec.ts`): the rooms that are lined up as they stand, the others beside them in a dashed outline. A press on a room goes there. A Place with two floors or more has a switch under it;
  - in a room, the way back, the room's name, when it was scanned and **More**: Rename, Scan again, Download the 3D file once the server has made it, Remove the room. A room that isn't lined up says so, with **Line up**;
  - the lists, as tabs: **Rooms, Things, Photos, Notes** for the whole Place and **Things, Scans, Photos, Notes** in a room. Only the list scrolls (`tests/mock-editor-panel-reach.spec.ts`);
  - **Add a room**, at its foot: the phone's code, files from this computer, a headset.
  - **Rooms**: every room, the ones with no scan included, with its count of things. Scans nobody put in a room are under **No room set**.
  - **Things** (`catalogueRows`, `src/world/catalogue.ts`): what is in the room, or in the whole Place under its rooms' names, after the ones to check. A row goes to the thing, in its room. **Spatial authoring** is folded under the list.
  - **Scans** (`#tab-scans`): the room's scans. Each `.scan-item` has a visibility checkbox, the scan's name and its health.
    - A meta line (`src/viewer/scan-calibration-chip.ts`): the calibration chip, or the GPS accuracy (or `manual align`) for a scan with no calibration, plus what the calibration did not check.
    - The frame chip (`src/viewer/frame-banner.ts`: "previous reference", "not in Place frame" or "frame not recorded"). A scan in a Place frame made with another method than the Place's own also says "Different frame from this Place". The two chips ask one predicate, so a row never shows both. What they add up to for the Place is under the rooms (`#frame-banner`).
    - Tracking notes, and `.scan-status`.
    - A press on a scan turns the view to it and opens the right panel on it.
  - **Photos**: the photos the room's scans were made from, or the Place's under its rooms' names (`src/viewer/photo-inventory.ts`).
  - **Notes**: the notes on the room, or on all of the Place, with a box for a new one.
  - **Ask** is the first page, over **Rooms** in the rail: Ask Companion (`src/agents/scene-companion.ts`), for who can edit the Place. It has the whole panel under the tabs and stands beside the view, so what an answer points at is seen without closing it. In a window under 1100 px it opens over the view and goes when the view is pressed. The conversation is kept while another page is open, or the panel closed. On a phone the orb in the top bar opens it (`tests/mock-scene-companion.spec.ts`).
  - The panel is open, a rail of its lists, or open over the view from the rail (`src/viewer/editor-layout.ts`). **Hide panel** in the top bar and Ctrl+B change it, and the panel's edge drags. Width and rail are kept for the next visit. Under 1100 px it starts as the rail, and on a phone it is a sheet that **Rooms** opens (`tests/mock-editor-panels.spec.ts`, `tests/unit/node/editor_panels.test.ts`).
  - **Places** is a tab of its own only in a build with `VITE_ENABLE_PLACE_COMPOSER=true`.
- **The right panel** (`#details-drawer`, `src/viewer/picked-panel.ts` over the rules in `src/viewer/picked-panel-model.ts`) is there while something is picked and says what that is. It has no tabs. **Close** lets go of what is picked.
  - **A thing**: its photo, what it is, how sure the AI was, its brand, when it was last seen, its photos and its note. When the AI isn't sure, the panel asks: **Yes**, **Rename** or **Remove**. That page has no foot, so a guessed place's line has **Move** beside it.
    - **Move**, **Rename** and **Remove** are at the foot of any other thing's page. Remove saves a Hide patch. The thing is then under **Removed things** in the Things list, with **Show it**.
    - **More details**: the tag menu every scanner has (`src/viewer/tag-menu.ts`), the fields Companion Memory keeps and a person's own fields. What **Fill with AI** proposes is kept or dropped by the person.
    - **Advanced**: its size, what the AI called it, its position and id, the Thing it is matched to, the scan's own tag and **Spatial authoring**.
  - **Moving a thing**: five numbers (right, ahead, up, turn, size) beside an arrow and a ring on the floor, in the view. The arrow keys move it 10 cm. Nothing is saved until **Done**. **Cancel** or Escape puts it back. Going to another room, scan or thing first leaves it where it is, not saved, in the banner's "moved · not saved" with **Save** and **Discard**. **More numbers** has all nine of its axes and, where the scan has a location, its latitude and longitude.
  - **A scan**, by the name a person gave it, else by when it was made: whether it is lined up, the things to check, what can be made from it (3D model, photo-real 3D, floor plan, deeper analysis), the room it is in, **Name and notes**, **Line up by hand** and **On the map**. **Download** has its files. **Advanced** has Map Quality, **Guided Processing**, the **Advanced queue** (Phase 3), **World export** (Phase 4), **LingBot-Map**, **Floor plan**, **SenseNova Vision** and **Splat tools**. **Delete scan** is at the foot.
  - **Lining a room up**: drag it on the floor, turn it 15° or nudge it 10 cm at a time, or **Match to neighbour** once it lies over another scan of the same room. The 15° turns go about the room's middle as Line up found it, which moves with the room, so the room turns where it lies and 15° right undoes 15° left. The ring turns it about the point **Place by numbers** names, in the steps the snap sets at the time (`tests/unit/node/stitch_tools_dom.test.ts`, `tests/unit/node/floor_handles.test.ts`). **Place by numbers** has the offsets, the snap, Reset to calibrated and Undo last save. **Fix size** and **Tints** are under it. The room is seen through while it is lined up.
  - **A photo**: what is in it, where it was taken and a slider that fades it into the 3D view behind it (`src/viewer/photo-inventory.ts`). A press on a name on the photo opens that thing.
  - **Place settings**: name, type and address, **On the map** (the location and heading), **Part of a bigger place**, rooms and floors, marks, **Suggested fixes** (place-register proposals: Show, Apply) and **History**. **Delete place** is at the foot.
- **The tools** (`#tool-dock`), one row over the foot of the view. The compass and the scale bar are at the top right of the view (`#view-top`), with the street map's panel under them. While a tool is on, a strip over the row says what to click next (`src/viewer/tool-strips.ts`). Escape steps back.
  - **Plan** (`#btn-plan`, `src/viewer/plan-view.ts`): straight down, with everything above 2 m cut off and the walls, doors and windows drawn over the dots: a headset's room planes, or the scan's floor plan where it has one. A drag slides it. Pressed again, the view is back where it was.
  - **Measure** (`#btn-measure`): a distance or an area.
  - **Add a thing** (`#btn-add-object`): a click where it is, in 3D or on Plan, then its name.
  - **Show** (`#show-menu`): below.
  - **Recenter** (`#btn-reset-camera`): the room the view is in, or the whole Place.
- **Show** (`src/viewer/show-menu.ts`) is the one place that decides what is drawn:
  - the rooms as **Outlines** (each thing's edges in the colour of its kind, `src/viewer/kind-colours.ts`, `tests/unit/node/editor_outlines.test.ts`), **3D dots**, a **Solid home** (the measured plan as walls, doors, windows, a floor and plain furniture, `src/viewer/solid-home.ts`, `tests/unit/node/solid_home.test.ts`; the rooms' dots, flat surfaces and walked path are left out of it, and a room with no walls found keeps its own look), the **3D model** or **Photo-real**. A Place opens on Outlines, and a scan with nothing to outline shows its dots there. A look that no room has is disabled and a line says it isn't built, is too big for this device or has no walls to draw;
  - a switch each for **Things**, **Names on things**, **Floor** (the tiles of where was walked, the flat surfaces and the metre grid), **Street map**, **Path you walked** and **Where photos were taken**. All but the last start on. One no scan here can draw is disabled and says why (`tests/unit/node/editor_tools.test.ts`);
  - **More layers**, folded: shapes of things, meshes and line-up marks, with **Raw LiDAR** (off until asked for, or while it is all a scan has) and the 4D person where a scan has them; the colour of the dots (each scan's own, by height or by kind, `src/viewer/dot-colour.ts`); and which scans: all, the newest of each room, only this room or the ones you tick. Under them are **Scan layers**, **Previous reference**, **Placed objects** and **External splat**.
- **The street map** lies under the scans at true scale (`src/viewer/map-plane-panel.ts`). It needs the Place's location. Without one Show says so and opens **Place location**. Where only a phone's fix places it, its panel says it is rough. After **Clear location** it is off until it is turned on (`tests/unit/node/wp-geo-map-plane.test.ts`). A tile host that isn't this server's is asked for nothing until the person says yes, and a no on any map stops them all. The metre grid, which is Floor's, is away while map tiles are drawn. With no tiles to draw the map shows only a north arrow. Every Place on a flat map is **Places on a map** in the place menu.
- **A distance** is a line between two clicks on scan geometry, with "About" and the dots or the 3D model it was read from in the strip. It reads `m` only on a scan that records metres (`src/viewer/measure.ts`). A splat can't be clicked.
- **An area** (`src/viewer/measure-area-tool.ts`):
  - Click the corners in order, then click point 1 again, press Enter or use **Close shape**. Backspace takes a point back. Escape clears, then leaves (`tests/unit/node/measure_area_tool.test.ts`).
  - The strip says the area. **All the numbers** has the perimeter, each edge and interior angle, and how far the points are from their best-fit plane (`tests/unit/node/measure_area.test.ts`).
  - An outline that crosses itself, lies on one line or repeats a point gets no area and says why (same test).
  - "m" appears only when every point is on a scan that records a metre unit. On a scan that records none it reads as a distance there does, "About 2 m², unit not checked", with the reason under **All the numbers**. Anything else reads "units" with the reason (`tests/unit/node/measure_area_tool.test.ts`, `tests/unit/node/measure_area.test.ts`).
  - A point on an object moved or resized in the editor, saved or not, reads "units" too (same test).
  - Hidden things, both tools' overlays, the gizmo, the splat renderer's quad, the placed-object markers, the alignment check preview and the RGB frames are not picked; a splat still cannot be (same test).
  - When the scan's floor plan is loaded, its room areas are listed, read only (`tests/mock-measure-area.spec.ts`).
- **The server not answering** is said in a strip over the tools, with **Try again**. The editor can still be looked around in.

**How placement works (verified):**
- **The declared frame.** Every world file declares `{ type:'ENU_Y_UP', units:'meters', axes:{x:'east', y:'up', z:'north'} }`, anchored at `originGeoPose`: the GPS fix of a located scan, taken when the world file was made (`inferWorldOrigin`, newest upload first), not the Place's landmark.
- **Calibrated scans** are placed by their stored calibration (`projectTransform`) in their Place's frame.
  - A two-point frame's +Z is its landmark → marker baseline.
  - A one-point frame's +Z is north and its +X west.
  - Neither is the declared (east, up, north), so the compass and the coordinate readout are only approximate in a Place world.
- **GPS scans with no calibration** are placed at their east/up/north offset (`geoToEnu`) and turned by the phone's compass heading when the scan was exported.
  - That is a rotation alone into a left-handed frame, so the scan is mirrored east-west against the GPS layout.
  - The heading is not the bearing of the session's own axis.
  - `src/world/enu.ts` sets this out. Fixing it is a pending owner decision (the right-handed, z-south scene).
- **No-GPS scans** ("manual align") land on a fallback 3 m grid, six to a row. Video-ingest scans get the same grid placement.
  - Once the server knows a room's size it stands the room close to the others and a metre clear of them. It then stays put (`tests/unit/server/grid_clear.test.ts`).
- **Manual alignment** is **Line up**, saved by **Done** (a `scope: 'scan'` `EditPatch`). A reload re-applies it and **Undo last save** takes the last one back.
- **Match to neighbour** (Edit → Compare, G22) asks the server to match the selected scan to the loaded scan whose footprint it overlaps most (`POST /worlds/:slug/neighbour-match`).
  - The selected scan starts from where it is shown, a move not saved yet included. The scan it lines up with is read where it is saved, so it must have no unsaved move: while it has one, nothing is sent and the editor names it and says to save or discard that move first (`tests/unit/node/stitch_tools_dom.test.ts`).
  - A match is put on the scan as an unsaved move, with how far it moves (and how much it resizes the scan, when the two sessions ran in different units) and how well the walls fit (cells lined up, RMS); **Accept match** saves it as the same patch Save Transform writes, and **Discard match** puts the scan back (`tests/unit/node/stitch_tools_dom.test.ts`, `tests/unit/server/neighbour_match.test.ts`).
  - A match is offered only while the scan it lines up with stays where it was: once that scan moves, saved or not, Accept goes and the note names it. A match that would not move the scan, or would move a scan that is lined up already no more than it can measure (its farthest wall up to 2 cm, `ALREADY_LINED_UP` in `src/world/neighbour-match.ts`), says it already lines up and shows the fit, with nothing to accept. A room that isn't lined up yet is offered even a small move, since saving it is what lines the room up. So is a scan with a move not saved yet, since the match started from where it is shown (`tests/unit/node/stitch_tools_dom.test.ts`, `tests/unit/node/neighbour_match_provider.test.ts`).
  - A poor fit is refused with the reason, for instance "Too little overlap", and moves nothing (`tests/unit/server/neighbour_match_route.test.ts`).
  - Its notes, its refusals and the toast after Accept match name the other scan as the Scans tab lists it. A scan listed by its time is "the scan from today at 2:16", so the toast reads "Living room lined up with the scan from today at 2:16." A sentence that opens with it opens with a capital: "The scan from today at 2:16 has no points to compare." (`tests/unit/node/neighbour_match_provider.test.ts`).

**Guidance signals:**
- the scan list's calibration, frame and coverage lines;
- the compass, scale bar and coordinate readout, which follow the orbit camera;
- Show's lines for what isn't built or wasn't kept;
- the top bar's line for what the server is making.

**Gaps:**
- There is no "1. Import 2. Align 3. Reconstruct 4. Export" sequence telling a non-expert what to do next beyond the Guided Processing steps.
- Coordinate labels such as ENU still need a plain-language explanation.
- Legacy jobs still have API history. The scanner and editor defaults are documented in [Scanner rehearsals](SCANNER_REHEARSALS.md).
  - They report `completed`, and the job list prints their `No-op:` result.
  - The editor hides Prepare. Understand links matching Things across scans. Only builds with `VITE_ENABLE_PLACEHOLDER_JOBS=true` offer the experimental Prepare button and the two no-op queue entries.
  - Real alignment today is the gizmo, the Alignment checks' Apply and Match to neighbour's Accept match. `align-scan` queues an alignment check for every unplaced scan; each proposes, and nothing moves until a person applies it (`tests/unit/server/align_scan.test.ts`).
- **Scans** in Show narrows the scans drawn to the newest of each room. Ask Companion can compare positioned label counts for two selected visits with distinct times. A visual difference overlay remains open.
- Esc goes back one step: the open menu, the tool, the picked thing, then the room. The editor has no other keyboard shortcuts.

**Where "4D" (time) is visible today:**
- the timeline;
- the **Camera path**, **Camera frustums** and **RGB frames** layers, drawn from a scan's frame set and only from it: a scan with no usable frames draws no trail;
- the **4D person** layer (`splat4d`), a person capture's splat sequence on a loop;
- the **Live** feed, in a build that enables it: while someone walks the room, the editor grows a live point cloud and a moving device frustum.

The two senses of "4D" are distinguished in ADR 0006.

**Recommended improvements:**
- a lightweight guided sequence for first-time worlds;
- explain jobs at the point of use;
- visually distinguish placeholder jobs from real ones;
- a scan-diff view as a later iteration.

---

### Phase 3 — Reconstruction / detection jobs (server queue)

[![the photo-real 3D tools of a scan](../ui-flow/desktop/05-splat-toolbox.png)](../ui-flow/desktop/05-splat-toolbox.png)

**User goal:** turn raw scans into richer artifacts (dense point clouds, splats, detected objects) without understanding the pipeline.

**One queue, two UI surfaces — do not conflate them:**
- **A scan’s page.** Under **Advanced**, Guided Processing offers Understand, Reconstruct and Publish. Send summary shares counts separately. The Advanced queue is for expert use.
- **`optimize-scan`**, the GLB optimizer, writes `.opt.glb` / `.lodN.glb` / `.manifest.json`. This is where **progressive LOD** comes from.
  - It runs through the *same* WorldJob queue (`docs/adr/0003-merged-job-system.md`).
  - It keeps its own surface: transient scan-status text ("Optimization queued…" / "Optimizing (quantize/draco/LODs)…").
  - It is filtered *out* of the job list, so upload bursts cannot crowd out the reconstruction jobs.

The [WorldJobType union](../../src/world/types.ts) defines 30 job types. The [architecture reference](../architecture.md#world-jobs) lists the inputs and outputs, including work the server starts automatically.
- **The Advanced queue’s `#job-type` select** offers 12 jobs by default (`POST /worlds/:slug/jobs`). They are `depth-reconstruct`, `thing-correspondence`, `lingbot-map-reconstruct`, `splat-train`, `splat-detect`, `grounded-sam2`, `object-mesh`, `splat-finish`, `sensenova-vision`, `export-world`, `place-register` and `align-scan`. See [queue tests](../../tests/unit/node/honest_placeholders.test.ts).
  - A job that reads one scan needs a selected scan (`SCAN_REQUIRED_JOB_TYPES`, `src/world/job-types.ts`). The line under the select says whether the chosen job runs on the selected scan or the whole Place, and **Queue Job** refuses a scan-backed job with no scan selected.
- **Other surfaces:**
  - Splat tools queue `splat-train` and `splat-detect` with their own payload.
  - The Floor plan section queues `floor-plan`, which a successful `lingbot-map-reconstruct` also queues.
  - The SenseNova panel queues `sensenova-vision`.
  - The Publish step queues `memory-push` and `export-world`.
  - `optimize-scan` runs on upload.
- **The rest** are queued by the server or reached through the API.
- **Not this queue:** the **sync `/process-scan` actions** (`object-count`, `scene-description`, `floor-plan`) are a different route and pipeline, on the phone panel's `Server Processing` block. Its `floor-plan` action lists the detected object types; it is not the `floor-plan` job.

**Screens/controls today:**
- **Guided Processing** (Advanced on a scan's page): each stage queues its jobs for the selected scan.
- **Advanced queue** (Advanced on a scan's page): `#job-type`, the job-type line (`#job-type-hint`), `#btn-queue-job` and `#job-list`, the newest eight with each job's result sentence.
- **Map Quality** (Advanced on a scan's page): the tier stepper and the reconstruction verdict.
  - No line for a scan whose poses never went through the solver.
  - A "not known" line when the server does not serve the solver's report, or the read fails, so it is not mistaken for "never ran" (`src/viewer/artifact-read.ts`).
- **SenseNova Vision** (Advanced on a scan's page):
  - the task (`#sensenova-task`), optional labels and **Run SenseNova**;
  - the panel shows the selected scan's latest SenseNova job: queued, running, failed, skipped (with the runtime hint), or completed with its result and the names of its output files;
  - the files stay on the server, which has no route to open them from the editor yet.
- **Scan layers** (Show, More layers, `#scan-layers-section`): the selected scan's LiDAR points and Gaussian splat, as the server lists them (`GET /scans/<base>.glb/layers`).
  - Each layer is a row with its own switch, and its file loads the first time the row is switched on. A layer node inside the scan's own GLB is filed here by its `extras.layer`, not under the point cloud (`tests/unit/server/editor_scan_layers.test.ts`, `tests/unit/server/editor_scan_layers_panel.test.ts`).
  - A scan shows one set of LiDAR points. When its GLB carries the ones the phone recorded, those are **LiDAR points** under More layers and the server's LiDAR layer is neither listed nor drawn here (the section says so); the server still makes it. In the headset the phone's points are the scan's LiDAR row, off at first (`tests/unit/server/editor_scan_layers_panel.test.ts`, `tests/unit/server/editor_xr_scan_layers.test.ts`).
  - The LiDAR controls set the point size and colour the points by RGB or by confidence. A layer not in the scan's frame and metres, or a splat the device cannot draw at any SH degree (the trained splat's limits: over its gaussian count, or over its bytes even at degree 0), is listed and cannot be switched on. Any other layer's file is read only up to the device's byte limit, and a splat's own count and SH degree are checked once its file is read; a layer refused then says why and stays off. On a phone, 500,000 gaussians at degree 2, the trainer's default, are drawn (`tests/unit/server/editor_scan_layers.test.ts`, `tests/unit/server/editor_scan_layers_panel.test.ts`).
  - The splat's `KHR_gaussian_splatting` primitive is read into a 3DGS PLY that Spark draws, spherical harmonics included, placed by its node (`tests/unit/server/editor_khr_splat.test.ts`). A compressed splat (SPZ_2, L-GSC), one whose accessors hold no data, and one under a mirrored node are refused with the reason. A `lin_rec709_display` splat is drawn approximately, since Spark blends it as sRGB, and its row says so (`tests/unit/server/editor_khr_splat.test.ts`, `tests/unit/server/editor_scan_layers_panel.test.ts`).
  - A splat layer the server placed again (same id and createdAt, a new updatedAt) is drawn again where it now goes (`tests/unit/server/editor_scan_layers_panel.test.ts`).
  - A scan shows one splat. Switching this row on hides the scan's trained splat once the row's is drawn; ticking "Show trained splat" switches the row off (`tests/unit/server/editor_scan_layers_panel.test.ts`, `tests/unit/node/wp-splat-alignment-note.test.ts`).
  - "Download layered GLB" is the server's bundle (`GET /scans/<base>.glb/bundle.glb`), saved as `<base>.bundle.glb` and shown once the list names a layer (`tests/unit/server/editor_scan_layers_panel.test.ts`).
  - The headset editor (`xr-world.html`) has the Place's things as Home lists them, also before its scans are matched. **Things** on its card lists them by name, and a press selects one and says where it is. One not matched yet can be renamed there and not moved (`tests/mock-xr-world.spec.ts`). It lists the same layers and draws them as points, the splat as its `COLOR_0` fallback points; in VR, A or X switches every LiDAR layer and B or Y every splat. Its help names both buttons. A press buzzes the controller where the browser can, and the status line says what it did: loading, drawn, not drawn with the reason, or failed. The points drawn together are held to 200 MiB: a layer past that is not drawn and says why, and switched on again after another is switched off, it is drawn (`tests/unit/server/editor_xr_scan_layers.test.ts`).
- **Floor plan** (Advanced on a scan's page, `#floor-plan-section`): the selected scan's plan from its LingBot-Map points.
  - `#btn-floor-plan` "Generate floor plan", and "Download SVG" and "Download JSON" once there is a plan, with "Download DXF" when the plan has one (`tests/mock-floor-plan.spec.ts`);
  - the walls, rooms, area and ceiling height, in the point cloud's own units, and the drawing as a preview;
  - a skip says why and what fixes it (no LingBot-Map cloud yet, no numpy), and a read that fails says the answer is not known.
- **Placed objects** (Show, More layers): what panoptic-lift placed in the scan, with firm and unsure markers.
  - It says "nothing has looked for things" only when the lift has not run.
  - When the server does not serve the record, or the read fails, it says that is not known.
- **Splat tools** (Advanced on a scan's page, `#splat-toolbox-section`):
  - `#btn-splat-train` "Train splat";
  - "Download .ply", and "Download .sog" once splat-finish has run;
  - `#splat-layer-toggle` "Show trained splat";
  - **Detect objects**: `#splat-detect-prompt` (placeholder `sofa, chair, table, tv, lamp`), `#btn-splat-detect` "Detect" and `#splat-detect-toggle` "Show detected object boxes", which shows and hides the boxes' captions with them;
  - **External splat**: a URL or a file (`.ply,.spz,.splat,.ksplat,.sog,.zip`, and `.glb` with `KHR_gaussian_splatting`).
    - A splat loaded from an address is kept in the Place as a `layer` patch, without the access token and with its name cut to 80 characters; the Place lists it when it opens, and Show loads it. One loaded from a file is shown in that window only (`tests/unit/server/editor_scan_layers.test.ts`, `tests/unit/server/editor_scan_layers_wiring.test.ts`).
    - A drawn splat the Place keeps has Hide, which takes it off this screen and leaves it in the Place, and ✕, which takes it out of the Place for everyone after asking (`tests/unit/server/editor_scan_layers.test.ts`, `tests/unit/server/editor_scan_layers_wiring.test.ts`).
    - A `.glb` from an address is read only up to the device's byte limit: refused from its Content-Length before its body is read, and otherwise (no length, or an encoded body, whose length is its compressed size) as soon as the body runs past the limit, the rest cancelled. A file over the limit is not parsed, and its splats together are checked by count and bytes before any is converted (`tests/unit/server/editor_scan_layers.test.ts`, `tests/unit/server/editor_scan_layers_wiring.test.ts`).

**Selected job outputs** use ✅ for a file produced by a configured worker and ⚠ for plan or placeholder metadata.

| Job | Real? | Artifact / where it surfaces |
|---|---|---|
| `ingest` | ⚠ | `ingest-report`; job list only |
| `extract-layers` | ⚠ | `layer-manifest`; job list only |
| `align-scan` | ✅ | `align-scan-plan`: the `place-register` checks it queued, one for each scan with a Place calibration, no saved move and an earlier calibrated scan of its area (at most twelve a run), and the scans it left out with why; each check's proposal shows under **Project → Alignment checks**. Offered in the Advanced queue as "Alignment check, every scan". It moves nothing and sets no status (`tests/unit/server/align_scan.test.ts`) |
| `merge-points` | ⚠ | `merge-points-report`; job list only |
| `semantic-pass` | ⚠ | `semantic-report`; job list only |
| `depth-reconstruct` | ✅ | `.lidar.glb` + `.layers.json` + manifest: the session's depth maps fused into a point cloud in the scan frame; queued by a finalize whose session has depth unless `LIDAR_LAYER_AUTO=0`; served at `GET /scans/:filename/layers` and in `GET /scans/:filename/bundle.glb`, job list only in the editor (`tests/unit/server/lidar_layer.test.ts`) |
| `lingbot-map-reconstruct` | ✅ | `lingbot-map.manifest.json` + `.point-cloud.ply` + `.poses.json` + `.lingbot.glb`; **Advanced → LingBot-Map** |
| `floor-plan` | ✅ | `.floor-plan.json` + `.svg` + `.dxf` + manifest, from the LingBot-Map cloud fitted to the capture's AR poses, in metres when the capture measured them; auto-chains after `lingbot-map-reconstruct` unless `FLOORPLAN_AUTO=0`; **Layers → Floor plan** (numbers, the drawing, three downloads) |
| `splat-train` | ✅ | `.splat.ply` (+ `.compressed.ply` + manifest); **Splat tools**: "Trained splat ready — N gaussians", toggle, Download .ply |
| `splat-detect` | ✅ | `.interactions.json` (+ manifest); **Splat tools → Detect objects**; 3D boxes and their captions in the viewport |
| `splat-finish` | ✅ | `.sog` + `.compressed.ply` + the `.splat.glb` layer (+ manifest); auto-chains after `splat-train` unless `SPLAT_FINISH_AUTO=0`; Download .sog (`tests/unit/server/splat_layer.test.ts`) |
| `sensenova-vision` | ✅ | output files under the server's scan store, listed by name in the **SenseNova Vision** panel; a skip names the runtime to install |
| `memory-push` | ✅ | `memory-event` (a `capture.scan` push to CI-Server); job list only — inert until the Companion Hub connects Companion Memory (it sets `CI_SERVER_URL` and `CI_SERVER_TOKEN`), or both are set by hand. See [Companion Hub](../operations/COMPANION_HUB.md) |
| `export-world` | ✅ | `<slug>.world.glb` (a `world-glb` artifact): every scan's GLB under its `localToWorld`, plus one node per Thing with its tag in `extras`; **Project → World export** links it |
| `place-register` | ✅ | `place-register-proposal`: how a scan's walls line up with the Place's other calibrated scans, and the move that would line them up better; **Project → Alignment checks** (Show, Apply). Queued when a second calibrated scan is uploaded to a Place, or from the Advanced queue. It never moves a scan and never sets `aligned`; Apply writes an ordinary scan patch with its provenance. See [`../pipelines/place-register.md`](../pipelines/place-register.md) |
| `optimize-scan` | ✅ | `.opt.glb` + `.lodN.glb` + `.manifest.json`; the per-scan status line and progressive LOD loading — deliberately **not** in the job list |

**Guidance signals:**
- On the `/events` WebSocket, a `world-job-update` refreshes the job list.
- A completed LingBot-Map, splat or panoptic-lift job re-reads the scan's layer, and a finished floor-plan job (completed or failed) the selected scan's Floor plan section, so the panels update without a reload.
- Failure reasons (`jobFailureReason`) are sentences.
- A missing GPU tool writes a **`skipped` manifest with a remediation hint**, and the job still shows `completed`.

**Gaps:**
- **Historical runs.** Four job types (`ingest`, `extract-layers`, `merge-points`, `semantic-pass`) write only placeholder metadata. The editor hides their launch controls by default. Older runs can still report `completed` with a `No-op:` result. See [editor tests](../../tests/mock-editor-scan-pick.spec.ts).
- **When-to-run-which is only partly in the UI.** The Advanced queue says when a job needs a scan, but not its other prerequisites:
  - `splat-detect` needs a trained splat first;
  - `splat-train` needs a keyframe session.
- **Job outputs are not linked from the job list.** They surface on the scan's page, in the World export section and the download links.

**Recommended improvements:**
- badge placeholder jobs distinctly from real ones;
- annotate jobs whose prerequisites are not met;
- link artifacts from the job list.

---

### Phase 4 — Export / share the world

[![Place settings](../ui-flow/desktop/03-place-settings.png)](../ui-flow/desktop/03-place-settings.png)

**User goal:** hand a specific person a private, explorable copy — scoped to what they should see.

**Screens/controls today:**
- **Share** (top bar, `#btn-share`, `openShareSheet` in `src/viewer/viewer.ts` with `src/ui/fp/share.ts`): the phone's own sheet, under its button.
  - **Send a link**: **Can look**, **Can comment** or **Can edit**, with a line that says what it lets people do, **Copy link** and **Show code**. A role the caller has no link for isn't offered. The links are the Place's, from `/worlds/<slug>/share` and the owner link is not among them.
  - **Send to Companion Memory** and **Download**: the 3D file of the room and of the whole Place and the floor plan.
  - **Use your own AI** in **Details** on Home, and **Ask an AI about** the Place in Share: choose the assistant and **Connect**, which makes its key and tests it, then send the setup to the computer (`tests/mock-footprint-share.spec.ts`). From the editor in a browser it opens `/agents.html` with the best token the caller has (`src/viewer/agents-link.ts`): the setup for the [agent MCP server](../operations/AGENT_MCP.md), with each agent's snippet and a connection test (`tests/unit/node/agent_setup.test.ts`).
  - The link to the scanner for this Place is under **Add a room** in the left panel, with a QR that shows only on a click. It names the Place and, where a sign-in does the job, holds no key. Recipients open only the granted Place.
- **Publish** (Advanced on a scan's page, `GUIDED_WORKFLOWS.publish` in `src/viewer/viewer.ts`) queues:
  - `memory-push`, which pushes the scan to Companion Memory;
  - `export-world`, which writes the Place's `.world.glb`.
  - On an install without strict world auth, `memory-push` sends data off the server, so it needs an editor token or a Companion sign-in (`jobNeedsCredential`, `server/world/job_request.ts`). Without one, the server refuses it with 401. The step still queues `export-world`, and the line under the steps (`#processing-flow-status`) repeats the server's reason (`src/viewer/guided-workflow.ts`; tested in `tests/unit/node/guided_workflow.test.ts`).
- **World export** (Advanced on a scan's page, `#world-export-section`): once an `export-world` job has completed, **Download world GLB** links `GET /worlds/<slug>/export.glb`, carrying the page's world token, under that job's result sentence.

**Guidance signals:** the line under the link's role and the toast that says it was copied. Whoever opens a link that can only look or comment sees **Can look** or **Can comment** in the top bar and none of the controls that would be refused (`src/viewer/place-role.ts`, `tests/mock-editor-roles.spec.ts`). On the phone the 3D view leaves them out too.

**Gaps:**
- On the **phone** side the loop doesn't close: after `Export GLB` there's no `View in 3D →` link back to the world.
- A link can't be switched off from here yet. The sheet says so.

**Recommended improvements:** add the phone-side `View in 3D →` (§3.2 item 6).

---

## 5. Scanner state model

The mobile scanner's lifecycle, from load to a quality verdict and export. The verdict states (`ready` / `needs-review` / `needs-rescan`) are computed today but **not yet surfaced on the phone** — see §3.2 item 1.

```mermaid
stateDiagram-v2
  [*] --> Init
  Init --> InsecureContextBlocked: not isSecureContext
  Init --> Onboarding: secure and first run
  Init --> Permissions: secure and onboarded
  Onboarding --> Permissions: Continue

  InsecureContextBlocked --> [*]: dead-end today

  Permissions --> PermissionDenied: camera or motion denied
  Permissions --> TrackingInit: granted
  PermissionDenied --> TrackingInit: proceeds but never tracks

  TrackingInit --> Tracking: first SLAM lock
  Tracking --> Capturing: manual / auto / stream / RTC
  Capturing --> Tracking: capture resolved

  Tracking --> VerdictReady: coverage high
  Tracking --> VerdictNeedsReview: partial coverage
  Tracking --> VerdictNeedsRescan: low coverage or drift

  VerdictNeedsReview --> Tracking: keep scanning
  VerdictNeedsRescan --> Tracking: keep scanning
  VerdictReady --> Export: Export GLB
  VerdictNeedsReview --> Export: export anyway
  VerdictNeedsRescan --> Export: export anyway - confirm

  Export --> [*]: synced + View in 3D
```

---

## 6. Accessibility & mobile-ergonomics notes

Building on the merged accessibility/onboarding work:

- **Safe-area insets.** All fixed HUD chrome (`#scanner-action-rail`, `#capture-btn`, `#quality-overlay`, `#help-btn`, top-left status cluster) must respect `env(safe-area-inset-*)` so nothing hides behind notches, home indicators, or rounded corners. The capture button in particular sits low-center and must clear the home indicator on tall phones.
- **Tap targets.** `#capture-btn` is a large (~78 px) target — good. The action-rail emoji buttons are smaller and denser; keep each ≥ 44×44 px and add spacing between the scan-tools and nav clusters (§3.2 item 5) so users don't navigate away by mistake.
- **Reduced motion.** Any proposed animated cues (the sweep hint, the auto-capture recording pulse) must honor `prefers-reduced-motion: reduce` and degrade to a static equivalent.
- **Labels over glyphs.** Emoji-only controls (`🥽 ☰ 🖥 ☁️ 📷 🕒`) are opaque to screen readers and to sighted non-experts alike. Every control needs an accurate `aria-label` (the capture button already has `aria-label="Capture"`), and the highest-traffic ones should carry visible text or first-use coach-marks.
- **Status is announced.** `#status-text` carries the primary feedback loop; it should live in an `aria-live` region so tracking/capture/verdict changes are announced, not just painted.
- **Color is not the only signal.** The coverage bar and drift/light badges encode state in color (green/amber/red). Pair each with text (`coverageLabel()` already does) and an icon so color-blind users get the same verdict.
- **One-handed reach.** Primary actions (capture, done/finish, panel) should sit within thumb reach at the bottom; navigation-away controls can sit higher, reinforcing the scan-tools-vs-nav split.

---

## 7. Open questions / next design iterations

1. **Guided world flow.** Should the desktop editor gain an explicit, dismissible "Import → Align → Reconstruct → Export" wizard for first-time worlds, or stay a flat expert panel with better in-context hints? What's the right default for a non-expert vs a returning power user?
2. **Placeholder-vs-real legibility.** What's the clearest way to show that `merge-points` / `semantic-pass` currently record intent rather than produce artifacts — a badge, a disabled state, a "coming soon" tag — without lying about capability?
3. **Time navigation.** The data for a real 4D experience exists (`capturedAt`, per-frame timestamps, `EditPatch[]` history), and the editor's timeline (`#timeline-scrubber`) already narrows the scans by capture time. What's the next useful slice — a two-scan before/after toggle, a camera-path scrubber, or an edit-history timeline?
4. **Verdict-gated export.** Once the verdict is on the phone, how hard should `needs-rescan` gate export — a soft confirm, or a stronger nudge? How do we avoid nagging users who legitimately want a partial scan?
5. **Capture-mode defaults.** Should keyframe streaming be on by default (so reconstruction jobs "just work" later) or stay opt-in to save bandwidth? How do we teach the tradeoff without a wall of text?
6. **Job prerequisites in-UI.** Should the editor auto-chain dependent jobs (e.g. auto-run `lingbot-map-reconstruct` before `splat-train` for video-ingest scans) or just surface the ordering as guidance?
7. **Share confidence.** How do we communicate view/comment/edit/scanner/owner capability boundaries at the moment of sharing so an owner knows exactly what a recipient will and will not be able to do?

---

*See also: [../architecture.md](../architecture.md) · [README.md](../README.md) · [UI_MANUAL.md](./UI_MANUAL.md) · [../roadmap.md](../roadmap.md)*
