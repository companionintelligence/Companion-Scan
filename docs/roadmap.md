# Roadmap

Status and timelines for Companion Scan live **here and only here**. This file
uses phase framing — **Shipped**, **Near-term**, **Later / Exploratory** — not
calendar dates. For the system design, data model, and full API table see
[architecture.md](architecture.md). For the everyday-user first-time journey see
[product/UX_FLOW.md](product/UX_FLOW.md). For the field-acceptance protocol see
[testing/HOUSE_VALIDATION.md](testing/HOUSE_VALIDATION.md). The current Place-first
product model and migration rules live in
[product/PLACE_SCAN_DESIGN.md](product/PLACE_SCAN_DESIGN.md).

---

## Shipped

Everything below is implemented on `main` and covered by a spec in one of the
three suites (`tests/*.spec.ts` under Playwright, `tests/unit/server/`,
`tests/unit/node/`). The TypeScript codebase compiles clean. **The Playwright
suite does not run green**: a set of its specs has been failing for long enough
to be baselined in `tests/known-failures.json`, so "shipped" here means
implemented and specced, not that every spec passes today. See
[testing/TEST_INFRA.md](testing/TEST_INFRA.md) § "The development loop and the
known-failures baseline" for what that file is and how the gate uses it.

### Capture (phone)

- **AR SLAM scanning** — 8th Wall SLAM with a WebXR fallback; per-frame JPEG
  capture, hit-test-anchored geometry, live point cloud.
- **Live quality monitoring** — `quality-monitor.ts` surfaces a coverage bar,
  drift / lighting / reflection badges, and a missing-areas count during
  capture, and computes a `ready` / `needs-review` / `needs-rescan` verdict with
  recommendations (written into the GLB; see Near-term for surfacing it on the
  phone).
- **Three capture pipelines** — manual tap-to-capture, auto-capture as you walk,
  and keyframe streaming for reconstruction jobs (`capture/keyframes.ts`).
- **Autosave** — first capture uploads silently to the server.

### Inference (engine-agnostic)

- **Ollama (default)** — `INFERENCE_MODE=ollama`, `OLLAMA_MODEL` defaults to
  `qwen3-vl:4b`; install candidates with `npm run setup:models`, pick with `npm run bench:models`.
- **ONNX** — `INFERENCE_MODE=onnx` runs the bundled
  `LiquidAI/LFM2.5-VL-1.6B-ONNX` via `onnxruntime-node` (~1.5 GB download).
- **Mock** — `INFERENCE_MODE=mock` is a deterministic colour-blob CV engine for
  CI and tests.
- **WebGPU vs server routing** — opt-in via the localStorage key `infer-mode`
  (`src/inference/router.ts`); defaults to server-side. Not auto-detected.
- **Sync scan analysis** — `/process-scan` runs `object-count`,
  `scene-description`, and `floor-plan` actions.

### Spatial + storage

- **Spatial resolver** — `spatial/resolver.ts` pins detections to world-space
  positions.
- **IndexedDB persistence** — sessions and detections survive refresh.
- **GLB export** — point cloud + metadata exported as `.glb`; browser download
  plus server upload (`/upload-scan`), stored server-side and served from
  `/scans`.

### Companion Scan Spatial Editor (`/editor`, implemented by `viewer.html`)

- **4D world model** — loads a `WorldProject` (`src/world/types.ts`): many scans
  placed in one anchored `ENU_Y_UP`, metric (`meters`) frame, geo-anchored at an
  `originGeoPose`. Time lives in per-frame `FrameObservation` streams and the
  append-only `EditPatch[]` log, so a world holds multiple scans of the same
  place captured at different moments.
- **Layers** — typed, addressable layers (points, mesh, floor, detections,
  labels, cameraPath, cameraFrustums, rgbFrames, depth, splat, semanticMasks),
  each independently toggled.
- **Editing** — transform controls, label editing, and measurement, recorded as
  append-only `EditPatch` records.
- **Navigation aids** — compass, scale, coordinate readout, geomap, render modes
  (solid / points / wire / semantic), and live feed.

### Optimization pipeline

- **Scan optimization** — quantization, Draco compression, and progressive LOD
  generation on export; the Spatial Editor streams keyframes and loads coarse LODs
  first.

### Realtime + reconstruction jobs

- **WebRTC live geometry** — `/rtc-signal` signalling + `rtc/broadcaster.ts`
  stream live geometry; `/events` (SSE) for server push.
- **Async job queue** — `/jobs` runs the `WorldJobType` set: `ingest`,
  `extract-layers`, `align-scan`, `merge-points`, `semantic-pass`,
  `depth-reconstruct`, `thing-correspondence`, `lingbot-map-reconstruct`,
  `splat-train`, `splat-detect`, `splat-finish`, `sensenova-vision`,
  `memory-push`, `export-world`, `optimize-scan`, and `person-4d-reconstruct`
  (status `queued | processing | completed | failed`). The editor's Queue-Job
  dropdown exposes 12 of these; `splat-detect` also fires from the Splat
  Toolbox, and `memory-push`/`optimize-scan`/`person-4d-reconstruct` are
  triggered by their own flows (Publish, upload, and person-capture) rather
  than picked from the dropdown.
- **Whole-Place export** — `export-world` writes one GLB for a Place,
  `<slug>.world.glb`: each scan's GLB under its `localToWorld`, and one node per Thing
  with its tag in `extras`, people's names, moves and deletions applied
  (`server/world_export.ts`). The editor's Publish step queues it,
  and `GET /worlds/<slug>/export.glb` serves it, with a viewer's world token wherever strict
  world auth is on. The editor shows no link to the file yet.
- **Splat toolbox** — train (Brush, GPU-pinned), detect (3D interaction boxes),
  view, and compress Gaussian splats (`viewer/splat-*.ts`).
- **Video ingest** — `/ingest-video` turns an uploaded walkthrough video into a
  session scan (no `.glb` on disk).
- **4D person capture** — record a person, get an animated splat sequence. The
  capture, storage and playback halves run here; the GPU-class view
  densification runs off-box in `subsystems/4d-capture/` and reports `skipped`
  with a hint when no host is configured, which is the current default (no host
  on the fleet meets its ~44 GiB CUDA requirement). See
  `docs/pipelines/4d-person.md` and ADR 0006.
- **LingBot-Map reconstruction** — `lingbot-map-reconstruct` produces point
  cloud + poses sidecars keyed off `sessionId`.

### App shell + UX

- **PWA / offline** — manifest + icons, installable on iOS/Android; Service
  Worker caches the app shell.
- **Onboarding + accessibility** — 2-step onboarding overlay, whose second step lists setup status (gated on
  `localStorage['companion-scan-onboarded']`, replayable via `#help-btn`,
  skippable with `?onboarding=0` or `?mock`), accessible controls.

### QA

- **House validation kit** — the two-way (live AR + video) field-acceptance
  protocol and helper scripts (`npm run test:house`, `npm run links:house`); see
  [testing/HOUSE_VALIDATION.md](testing/HOUSE_VALIDATION.md).

---

## Near-term

Realistic next steps that build directly on shipped surfaces.

- **Surface the completion verdict on the phone** — render
  `qualityMonitor.summary()` as a status chip (`✓ Ready to export` / `Review
  recommended` / `Keep scanning`) plus the top recommendation, and add a
  `Done / Finish scan` affordance near the capture button. The verdict already
  exists in code but only appears in the Spatial Editor today. See the guided
  "finish your map" flow in [product/UX_FLOW.md](product/UX_FLOW.md).
- **Close the export loop** — after Export GLB, add a `View in 3D →` link back
  into the world (reuse the video-upload open pattern); gate manual export
  behind a confirm when status is `needs-rescan`.
- **OpenVPS for one private Place** — qualify a retained photo reference for
  HLOC and measure return localization on independent images. Scan owns map
  build and revocation. Compass consumes an authorized map revision and offers
  alignment after pose checks. See the [OpenVPS pilot plan](pipelines/openvps.md).
- **Auth / JWT** — optional token auth on the server so scans and worlds
  can be namespaced per user (minimal email + magic-link UI). No auth today.
- **Shared world links polish** — role-scoped links
  (`/worlds/<shareSlug>`, view/comment/edit/scanner/owner tokens) exist; add QR UI plus token
  revocation and expiry controls.
- **Loop-closure / drift correction** — reduce SLAM drift on long walk-throughs
  via loop closure and origin-return recalibration. `merge-points` is a placeholder
  today, and `align-scan` queues place-register's wall match, which proposes one rigid
  move per scan and corrects no drift inside a scan.
- **Multi-scan align + merge UX** — G22 put a pairwise proposal in the editor (Match to
  neighbour: an unsaved move with its fit, Accept or Discard) and gave `align-scan` a
  runner that queues a check per unplaced scan; merging and the Open3D refiner are
  still to do.
- **Capture evidence for assistants** — publish typed quality signals with the
  existing scan summary, then expose a read-only view of the capture, jobs and
  reconstruction evidence. See the [capture and editor integration plan](product/CAPTURE_ENGINE_INTEGRATIONS.md).
- **Spark editor on phone and desktop** — keep the shared editor renderer and
  establish device budgets for compressed assets, alignment, and repeated Place
  switches. See the [capture and editor integration plan](product/CAPTURE_ENGINE_INTEGRATIONS.md#spark-in-the-editor).

---

## Later / Exploratory

Larger bets that are not yet scoped for delivery.

- **Semantic / vector search** — index detection labels and world layers in a
  lightweight vector store; `GET /scans?q=chair`-style ranked queries.
- **Multi-device collaboration** — several devices editing the same world live
  over WebSocket, building on the existing SSE/WebRTC transports.
- **Cloud sync** — mirror server storage to S3-compatible object storage and
  CDN-serve `.glb`/`.splat` assets in share links.
- **Distributed job workers** — move the single job coordinator to a queue
  (e.g. Redis Streams) with CPU/GPU worker capability advertising.
- **AR glasses support** — adapt the provider for WebXR hand-tracking headsets;
  detection pins become volumetric objects.
- **Quest live inference** — compare a separate, opt-in WebRTC inference stream
  with the existing pose-paired keyframe upload and on-device inference.
  See the [capture and editor integration plan](product/CAPTURE_ENGINE_INTEGRATIONS.md#quest-capture-and-live-inference).
- **Depth-backed room models** — persist phone depth with frame pose and
  intrinsics, add confidence-aware reconstruction, and replace the semantic
  placeholder with a normalized room model. See the [mobile room-scan parity
  review](audits/2026-11-27-mobile-room-scan-parity.md).
- **Refined capture poses on devices** — the `pose-refine` job ([how it
  works](pipelines/pose-refine.md)) has run on a rendered room only. Refine
  recorded phone and headset sessions, set its thresholds from them, and compare
  held-out renders of splats trained with and without it.
- **One-click world export** — a labelled button in the editor that downloads the
  `.world.glb` `export-world` already writes (see Shipped), instead of fetching it by URL.

---

## Known limitations

- **No auth by default** — anyone who can reach the server can upload/download
  scans and open worlds. Auth is Near-term.
- **SLAM drift on long scans** — pose error accumulates over long (~10 min)
  sessions; walking back to the origin helps. Loop-closure is Near-term.
- **Single-worker job queue** — the async `/jobs` runner is a single worker that
  shares the box with the VLM; heavy reconstruction jobs and inference contend
  for the same hardware.
- **Planned vs real artifacts** — several job runners emit plan/placeholder
  artifacts unless the real worker (Brush, LingBot-Map Python, Open3D) is wired
  via env vars; the runner reports a "hint" when unset, and this distinction is
  currently invisible to the user.
- **GLB size** — file size grows with session length; quantization/Draco/LOD
  reduce but do not cap it.
- **WebXR on iOS** — the WebXR fallback path needs the HelloXR shim on iOS;
  camera + motion permissions cannot be programmatically granted in Playwright
  WebKit, so those paths are verified manually on device.

---

## Architecture

See [architecture.md](architecture.md) for the system diagram, the 4D world data
model, the complete API table, and deployment topology.
