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
  recommendations. The [camera](../src/main.ts) and [Finish](../tests/unit/node/footprint_finish.test.ts) present guidance before export.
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

### Companion Scan Editor (`/editor`, implemented by `viewer.html`)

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
  generation on export; the editor streams keyframes and loads coarse LODs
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

### Scene review and delivery

The [SpAItial and Pointorama comparison](testing/SCENE_REVIEW_PARITY.md) links each gap to current tests and nine room replays. See [capture, quality and compute](testing/RECONSTRUCTION_REVIEW.md), [object review](testing/OBJECT_IDENTITY_REVIEW.md), [room packages](testing/ROOM_PACKAGE.md) and [plan corrections](../tests/unit/server/floor_plan_review.test.ts) for implementation and checks.

1. **P0 · Show missing coverage.** The [camera guide](../tests/unit/node/room_photo_views.test.ts) and [Finish sheet](../tests/unit/node/footprint_finish.test.ts) now call out measured surfaces outside acknowledged views. Keep a save option visible. Next, check visibility against depth and masks. A framed wall behind a cabinet and an inferred texture must never count as direct evidence. Repeat the high ceiling, Game Room and doorway holds on touch and headset.
2. **P0 · Protect object identity.** [Observation review](testing/OBJECT_IDENTITY_REVIEW.md) supports comparing source photos and masks, linking identities and splitting observations. More groups appeared in the latest replay, but High ceiling and L-shape lost groups. Annotate repeated objects, score precision, recall and false merges, then confirm undo survives reopening on another client.
3. **P0 · Compare before replacing.** [Candidate checks](../tests/unit/server/splat_candidate.test.ts) stage the new fit before publishing. Keep the previous fit for the L-shape regression. Add revision rollback, independent depth and worst-patch comparisons. Recheck interrupted fits, stale previews and trackers after a rescan.
4. **P1 · Edit plans against the cloud.** The [nine-room replay](testing/SCENE_REVIEW_PARITY.md#nine-room-follow-up) now closes all nine point outlines. Eight are within 5% of reference area. Game Room needs measured wall support. Office and Trapezoidal still have corner errors above 1.5 m. Extend [single-contour review](../tests/unit/server/floor_plan_review.test.ts) to shared corners and hosted openings across rooms with undo. Reopen SVG, DXF and IFC and compare dimensions, corners and area. Check two floors, stairs, cabinets and a facade.
5. **P1 · Package one room for different users.** [Room packages](testing/ROOM_PACKAGE.md) combine a metric surface, camera transforms, proxy collision and an optional compatible splat. Test round trips in two independent importers. Compare door clearance and camera reprojection. Expand reviewed USD boxes to individual meshes only after support and collision checks pass.
6. **P1 · Review and automation.** Keep [fact queries](operations/AGENT_MCP.md) read-only. The [opt-in compute API](testing/RECONSTRUCTION_REVIEW.md#authorize-one-reconstruction) quotes, submits, tracks and cancels scoped work. Test interruption after submit and revocation while clients reconnect. Reconcile the existing job after a server restart before offering another paid run.

### Indoor mapping and return visits

Use the [feature matrix](testing/INDOOR_MAPPING_MATRIX.md) to distinguish a saved observation, a route and a live position. Prioritize a private home or office that works without a venue deployment.

1. **P0 · Find an item on the correct floor.** [Floor selection](../tests/mock-editor-indoor.spec.ts) uses explicit room membership, scopes the lists and labels, and follows Find results across levels. Keep unassigned rooms discoverable. Verify two buildings with repeated floor and room names, a basement, a mezzanine and an item moved between visits. Show the source and observation time beside each result.
2. **P0 · Refuse uncertain alignment.** The [nine-room positioning replay](testing/INDOOR_POSITION_REPLAY.md) accepted 60/72 visits with up to 32 references, but only 23/72 after excluding close views. Game Room fell to zero. Keep manual floor selection and the two sync marks available. Compare image diversity and spatial sampling without access to the test poses. Require a real [three-pass pilot](pipelines/openvps.md#pilot-acceptance), including look-alike rooms on different floors, before offering automatic positioning.
3. **P1 · Connect rooms before suggesting routes.** Add stable IDs for shared boundaries, doors, corridors and vertical connections with direction, reviewed access, clear width and served floors. Test a lift outage, locked door, unknown opening and a step-free route. If a connection is uncertain, show a destination without directions.
4. **P1 · Exchange reviewed geometry.** Start with a private, offline [OSM and IMDF crosswalk](testing/INDOOR_MAPPING_MATRIX.md#what-to-preserve-between-systems). Require an explicit geographic transform. Validate and reopen an owner-approved export in a separate reader and a MapKit sample. Check posted floor names against numeric levels and report any lost features. Exclude captures, private assets and trails by default. Public publication is separate.
5. **P2 · Evaluate positioning providers.** Accept authorized measurements with provider, timestamp, uncertainty, coordinate frame, map revision, level and expiry. Distinguish a phone from a tagged asset. Test stale data, offline use, permission withdrawal, remapped floors and conflicting signals. Pilot one provider at a time against the same checkpoints and installation budget.

### Two devices, one measured room

The first release gate is simple. Someone can start a room on a phone, join it
from a headset, tell what each device saved and inspect the overlap. Keep both
original walks available even if alignment fails. Treat these as proposed
acceptance criteria. Passing a fixture alone does not qualify a device.

#### P0 · Make a saved room trustworthy

1. **Capture clients.** Offer **Start room** and **Join room**. Use a short-lived
   invitation to select the same Place, room and ordered floor marks A → B on
   both devices. Check membership on redemption. Show a floor reticle, A, an
   arrow to B and the measured distance. Use the same words on touch, hand
   tracking and controllers. Show which data will leave the device before
   capture. Include approved room planes automatically on Save. Make mesh,
   photos and worker sharing separate choices. Offer a way to continue with
   photos when no measured floor is available.
2. **Check tracking before Finish.** Keep marks, poses and planes in their
   original tracking segment. After a reset, explain which mark needs another
   tap. Give a choice to re-mark or save the walk separately. If tracking
   changes while saving, keep the reviewed geometry together. Queue unresolved
   labels and show progress after exiting the camera. Quarantine implausible
   pose jumps with their camera, depth, plane and hit-test samples. Test a
   one-frame excursion, a persistent shift and a second shift within 500 ms.
   Keep uncertain segments separate. Make the next action
   specific, such as “Rescan the wall behind the sink”.
3. **Solve server.** [Keyed retry tests](../tests/unit/server/scan_upload_restart.test.ts)
   cover a lost response across restart with a writable, single-server cache.
   It retains at most 256 completed keys for 15 minutes. It cannot bridge a
   crash between storing the file and recording the job, and falls back to
   memory if persistence fails. Give each walk one durable receipt with separate states
   for photos, planes, point, direction, plan, object recognition and model.
   Include the accepted tracking segment and counts. Distinguish delayed,
   rejected, unsupported and saved. Allow the same account to retrieve the
   receipt after reconnect. Retrying the same upload must never duplicate a
   walk. A changed payload must never inherit an old success. Retry transient
   transport errors with a limit. Keep malformed model output out of the
   live request loop and offer a background retry of the affected frames.
   Restore agreement with [the Unity contract check](../tests/unit/server/scan_contract.test.ts)
   before a joint client release. Verify the [bearing reference](../tests/fixtures/scan-contract/scan-sidecar.json)
   and [409 after restore](../tests/fixtures/scan-contract/withdrawal.json) in both consumers.
   Count low-confidence-only results separately from truncated or malformed
   detections. Test both sides of the confidence threshold without lowering it.
4. **Editor.** Start with a side-by-side floor plan. Color each walk, expose A
   and its heading, and show floors, shared walls and disagreement in cm and
   degrees. Link a failed check to the affected photo or surface. Keep **Save
   separately** available. Offer **Combine** as a reversible new revision only
   after independent checks. A combined revision must link each tag to its
   source walk and preserve edits. Show how many camera positions lie inside
   each measured footprint. When a walk crosses its boundary, prompt the user
   to verify the chosen room or add the next one. Retain the original path.

**Exit test.** Run both save orders, a network drop after server commit, an
app restart, a permission refusal, a tracking reset before review and another
during save. Verify each accepted point, direction and floor against persisted
geometry and the generated plan. A stale or absent mark must never display
“aligned”. Repeat with the two physical devices and record the installed
builds. Use the [cross-device fixture](../tests/unit/node/phone_sync_roundtrip.test.ts),
[Quest room tests](../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/RoomCaptureTest.kt),
[upload tests](../tests/unit/server/keyframe_routes.test.ts) and
[editor fit tests](../tests/unit/node/room_sync.test.ts) as starting points.

#### P1 · Improve the model and explain the wait

- **Solve quality.** Partition by tracking segment and camera calibration.
  Use the directed mark to seed a gravity-aligned, metric transform. Cross-check
  it against floor height, two nonparallel walls and held-out photo matches.
  Never stretch one room to make it fit. Flag a reversed baseline, ambiguous
  repeated cabinets or too little overlap. Preserve unsupported areas as gaps.
  Use measured surfaces for shape, multiview depth for detail and sharp,
  exposure-consistent views for color. Compare a candidate splat with the
  last accepted version on unseen views before promoting it.
- **Pool and admin.** Give interactive detection a separate queue from dense
  reconstruction and splat training. Route only to approved workers with the
  model, memory and data access the job requires. Measure queue age, transfer,
  inference and end-to-end p50/p95 per stage. Checkpoint long jobs and reclaim
  expired leases. Provide retry of one failed stage and an audit trail without
  photos, prompts, credentials or full URLs. Show “server reachable”, “can
  save” and “can solve” separately. Make one slow or failing worker visible.
- **Editor and capture feedback.** Let a person select a room, inspect objects
  and switch between a plan, original photos, measured mesh, points and splats
  without losing their viewpoint. Highlight missing coverage and blurry areas.
  Let them send just that area back to a device for a short follow-up pass.
  Distinguish measured, inferred and edited content throughout export.

**Exit test.** Replay all nine simulator rooms with fixed poses and held-out
views, then verify a measured physical room. Report floor offset, wall error,
heading error, registration inlier count and fraction, missing surface area,
tag precision and time to first useful result. Set tolerances before running.
Track failures as well as successful matches. Compare single-worker and pool
runs on the same data, including a disconnected worker and a malformed reply.
Start with [coverage](../tests/unit/server/room_coverage.test.ts),
[combination](../tests/unit/server/combine_tracked_rooms.test.ts),
[holdout](../tests/unit/server/splat_holdout.test.ts),
[pool](../tests/unit/server/compute_pool.test.ts) and
[recognition](../tests/unit/server/quest_enrichment.test.ts) tests.

#### P1 · Make server setup predictable

- **Settings.** Show the active server, signed-in identity, Place, effective
  permissions, retention and allowed compute destinations on one screen. Test
  the route, protocol, authorization and actual capabilities before starting a
  walk. Explain whether to reconnect, update, authorize or continue locally.
  Scope pending uploads to their original account and server. Switching servers
  or signing out must never redirect a queued room.
- **SSO.** Use a single session model for Portal and direct server login.
  Validate the configured issuer against [OpenID Connect discovery](https://openid.net/specs/openid-connect-discovery-1_0.html).
  Use [authorization code with PKCE](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1)
  for browser-based login. For QR pairing show the server and matching code
  on both screens, require approval, expire the challenge and reject replay.
  Keep the room invitation separate from login. If an issuer supports the
  [OAuth device flow](https://www.rfc-editor.org/rfc/rfc8628.html#section-3.5),
  honor its polling interval, slowdown, denial and expiry. Return to the
  interrupted screen after approval.
- **API discovery.** Publish one versioned, same-origin bootstrap document with
  protocol versions, login methods and links to OpenAPI, status and MCP.
  Advertise only implemented routes. Keep public discovery free of private
  machine and account details. Fetch effective capabilities after authorization.
  Use [protected resource metadata](https://www.rfc-editor.org/rfc/rfc9728.html)
  only for OAuth-protected resources. Never forward credentials across origins
  on a redirect. Generate client fixtures from the schemas and run compatibility
  checks against the previous release and a server with unknown features.

**Exit test.** Cover hosted and self-hosted servers, expired and reused codes,
issuer mismatch, wrong account, missing scopes, offline restart, sign-out with
a queued upload, stale discovery and an unavailable solver. A client must
explain its next action without exposing a token. Extend the
[server settings](../tests/unit/node/server_setting.test.ts),
[health](../tests/unit/server/health_version.test.ts),
[Portal discovery](../tests/unit/server/portal_discovery.test.ts),
[device sign-in](../tests/unit/server/device_sign_in.test.ts) and
[capabilities](../tests/unit/server/capabilities.test.ts) tests.

### Other near-term work

- **Finish and open the saved model.** The [web flow](../src/main.ts)
  already confirms a low-quality manual export and offers a 3D link after
  upload. Verify a headset confirmation that works in immersive mode, plus
  reconnect and open after a delayed save. Keep tracking loss, moving too
  fast and a missing ceiling as separate recommendations.
- **OpenVPS for one private Place** — qualify a retained photo reference for
  HLOC and measure return localization on independent images. Scan owns map
  build and revocation. Compass consumes an authorized map revision and offers
  alignment after pose checks. See the [OpenVPS pilot plan](pipelines/openvps.md).
- **Account isolation.** Verify [Portal sign-in](../tests/unit/server/portal_auth.test.ts)
  and [strict world access](../tests/unit/server/wp-a-auth.test.ts) across server switches.
  A pending room or cached result must stay with its original account.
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

- **Open world writes in unconfigured mode.** With sign-in disabled and
  no strict flags, [world writes remain open](../tests/unit/server/wp-a-auth.test.ts).
  Check the actual authentication configuration before sharing a server.
- **SLAM drift on long scans** — pose error accumulates over long (~10 min)
  sessions; walking back to the origin helps. Loop-closure is Near-term.
- **Compute capacity varies by installation.** Check eligible
  [reconstruction](../tests/unit/server/compute_pool.test.ts) and
  [recognition](../tests/unit/server/recognition_pool.test.ts) workers before
  promising a turnaround time. Local-only installations can still contend for compute.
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
