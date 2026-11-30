> **Type:** Backend
> **Wave:** 22-place-network
> **Branch:** `feat/vps-map-register`
> **Commit style:** `feat(vps-map-register): summary`
> **Design:** [ADR 0018](../../adr/0018-place-network-and-visual-localization.md), decisions 3, 6 (the single-map part of
> "Accept") and 9; [OpenVPS pilot](../../pipelines/openvps.md), stage 3 and Pilot acceptance
> **Dependencies:** 0001 (the worker's localize route and `quality`), 0002 (a `building` revision and its files), 0004
> (the revision writer)

## Goal

The `vps-map-register` WorldJob. It fits a built revision's map frame to the current Place frame with a Sim(3) from the
map's camera centres to the source scans' AR camera centres, refuses a fit it cannot trust, binds the fit to the Place's
frame generation, and measures the map on held-out queries against the pilot's targets. A revision that meets every
target becomes `qualified`, and nothing else does.

## Non-goals

- Do not activate, revoke, delete or mark a revision stale (0004). No route, no `POST /api/vps/localize` and no
  second-map check (0005).
- Do not write to the worker: no `transform.json` edit and no anchor. The fit lives in the revision only.
- Do not make or read a GeoPose. The georeference is read only to take the scene's turn off a placement.
- Do not move a scan or write a scan field, and do not tune a target or an accept constant to make a map pass.

## Pinned conventions

- **ADR 0001.** Extends `WorldJob`: `WorldJobType` gains `'vps-map-register'`, registered as 0002 registers its type:
  - `WORLD_JOB_RULES`: `{ needsScan: false, startedBy: ['jobs-api', 'chain'], dedupe: 'target' }`, and `dedupeKeyFor`
    keys it `revision:<payload.revisionId>` (undefined without one: a job with no target is never deduped). Not in
    `SCAN_REQUIRED_JOB_TYPES`. `jobNeedsCredential` is true; `WORLD_JOB_ASSIST` is `proposable: false`,
    `sendsDataOffServer: 'yes'` (held-out keyframes of the Place's other scans go to the host `VPS_WORKER_URL` names);
    `main.ts` dispatch, `workerId: 'vps-worker'`, dead-branch cases; capability stage `vps-map-register` needs `vps-worker`.
  - The chain: `registerFollowsBuild(result)`, beside `floorPlanFollowsReconstruct` in `server/world/job_request.ts`. A
    `vps-map-build` that completed with a revision queues one with `payload: { revisionId }`.
- **Runner.** New `server/vps/vps_map_register.ts`, `runVpsMapRegisterJob(host, slug, jobId, signal)`, with 0002's host.
- **The fit's two sides.** Map side: the camera centres of the revision's `images.bin`
  (`cameraCentres(parseImagesBin(...), { keepFolder: true })`, `server/colmap/colmap_poses.ts`), keyed
  `<sessionId>/kf-NNNNN.jpg`. Place side: each source's keyframe records in its `epoch` (`readKeyframes`, `keyedRecords`,
  `recordEpoch`), carried through the scan's placement in the Place frame,
  `sessionToProjectOfPlacement(scan.localToWorld, placeFrameToSceneFor(world.georeference, scan, place.spatialFrame))`
  (`src/world/georef.ts`), never `localToWorld` as it stands in a georeferenced world, by `metricCentresFromKeyframes`
  (`server/splat/splat_align.ts`). `fitSessionToSolver` (`server/register/sim3_chain.ts`) fits them with the Place side
  as its "session", so the residual is in Place metres; the stored transform is `mapToPlace =
  invertSim3(sessionToSolver)`. `umeyamaSimilarity` underlies it. Nothing reads metres from map coordinates.
- **Worker first.** `vpsWorkerConfig` not ok, or `/health` not answering, is `skipped`: the evaluation needs the worker,
  so no fit is written without one. `workerPinProblem` is `failed`.
- **Refusals, in order.** Each has a code and a sentence with no coordinate. A refusal completes the job with the
  refusal in its artifact and leaves `fit: null`: a measurement, not a failure, as `place-register`'s refusals are.
  1. `revision-not-found`, `not-building`: `payload.revisionId` names a revision of this world's Place, at `building`.
  2. `stale-generation`: the revision's `frameId` is not `frameIdOf(place.spatialFrame)`.
  3. `mixed-generations`: a source scan is not `isInPlaceFrame`, or its `calibrationFrameId` is absent or not the
     revision's `frameId`.
  4. `mixed-epochs`: a source's `epoch` is not its scan's calibration epoch (`chooseSessionEpoch` with the sidecar's
     `frameEpochs.calibrationEpoch`), or a paired record's `recordEpoch` is not its source's `epoch`.
  5. `not-metric`: a source scan's `ScanManifest.scaleKind` is not `'metric'`.
  6. `poor-fit`: the fit's `too-few-correspondences`, `degenerate-scale` or `high-residual` (`DEFAULT_MIN_CORRESPONDENCES`
     4, `DEFAULT_MAX_RESIDUAL_M` 0.25 m).
  7. `weak-baseline`: the fit's `collinear` (`COLLINEAR_SPREAD_RATIO`), or `fitUncertainty(...).turnDeg`
     (`server/register/sfm_fit.ts`) over `SFM_MAX_TURN_UNCERTAINTY_DEG` (1°, `place_register_sfm.ts`).
  8. `reflection`: `SimilarityFit` gains `reflected?: true`, set by `umeyamaSimilarity` exactly when `det3(u) * det3(v) <
     0` (its S correction, `splat_align.ts` line 319), and `SessionSim3Fit` carries it. A mirror that the correction
     turned into a proper rotation is refused, never placed.
  9. `poor-held-out-residual`: every fifth paired frame, by sorted key, is held out; the fit made on the rest must put
     them within `DEFAULT_MAX_RESIDUAL_M` RMS, with at least `DEFAULT_MIN_CORRESPONDENCES` held out.
  10. `up-axis-disagrees`, two or more sources only: their own fits' `upAxisInSolver` differ by more than
      `MAX_UP_AXIS_TILT_DEG` (5°).
- **Coverage.** The `xyz` of the map's `points3D.bin` (`parsePoints3DBin`) carried by `mapToPlace`; per axis, the 5th to
  95th percentile is the box. Its `areaIds` are the sorted, distinct, non-null `areaId`s of the source scans.
- **Held-out queries.**
  - Scans: the world's other scans of the Place, none a source, each `isInPlaceFrame` with `calibrationFrameId` equal to
    the revision's `frameId`, `scaleKind` `'metric'`, keyframes on this server.
  - Frames: posed in the scan's calibration epoch; `fx`, `fy`, `cx` and `cy` all positive (a field of view alone is no
    calibration, openvps.md), scaled to the JPEG's SOF size by `deriveIntrinsics` (`server/splat/splat_train_dataset.ts`);
    no EXIF Orientation other than 1 (`readJpegOrientation`, 0002); a next keyframe of the same session and epoch within
    `AGREEMENT_WINDOW_MS`. At most 20 a session, evenly (`sampleEvenly`, `server/sample_even.ts`).
  - Truth: the frame's AR pose (`poseToMatrix`, OpenGL camera axes) through its scan's Place-frame placement, as above.
  - Positive: the truth centre is inside the coverage box. Wrong-room: it is outside, and the scan's `areaId` is set and
    not in `coverage.areaIds`. Every other frame is unused.
- **Asking the worker.** One OSCP request a frame (Schema), `POST <VPS_WORKER_URL>/maps/<rev>/localize` with `Accept:
  application/vnd.oscp+json;version=2.0`; one warm-up request first, not counted; latency is the round trip; a 404 is no
  answer. Read `poses[0].pose` and `quality[0]` only, never `geopose`, `geoposes`, `accuracy` or `frame_ref.coord_scale`.
  `T_place = mapToPlace · T_map`, then OpenCV camera axes to OpenGL, `R_gl = R_cv · diag(1, −1, −1)`, exactly once.
- **Errors.** Position: `‖t − t_truth‖`, metres. Heading: the absolute difference, in [0°, 180°], of the yaw about the
  Place's +Y of the camera's −Z axis projected on the floor.
- **Accept.** New `server/vps/vps_accept.ts`, `acceptAnswer`: `inliers ≥ ACCEPT_MIN_INLIERS` (50), `reprojectionErrorPx ≤
  ACCEPT_MAX_REPROJECTION_PX` (4), and agreement in time: the next frame, at most `AGREEMENT_WINDOW_MS` (2000) later,
  answered and passed those two, and its pose relative to this one agrees with the AR poses' relative motion within
  `AGREEMENT_POSITION_M` (0.25 m) and `AGREEMENT_HEADING_DEG` (5°). Each constant is adopted, not measured (ADR 0005 rule
  5), and says so where it is defined (Q1).
- **Targets**, `VPS_MAP_TARGETS` (openvps.md; adopted): at least 30 positive queries from at least 3 sessions, at least 10
  wrong-room queries (Q2), at least 80% of positives accepted, no wrong-room query accepted, P90 position at most 0.5 m,
  P90 heading at most 10°, P95 latency at most 3000 ms. Nearest-rank percentiles: errors over accepted positives,
  latency over every counted request.
- **Binding.** One `mutateProjects` step through 0004's writer writes `fit` and `coverage`, and `status: 'qualified'` only
  when `evaluation.passed`, and only while the revision is `building` and its `frameId` is the Place's. Otherwise it is
  `stale-generation` and nothing is written.
- **Privacy.** Query images stay in memory: read, encoded, sent, dropped. The report, the artifact and the logs hold the
  revision id, counts, percentiles, latencies and codes, never a pose, a coordinate, an image or a frame name.

## Before implementation

- ADR 0018 (decisions 3, 6, 9, 10); openvps.md (stage 3, Pilot acceptance); 0001's routes; 0002's fields; 0004's writer.
- `server/register/sim3_chain.ts`, `sfm_fit.ts`, `session_priors.ts`, `place_register_sfm.ts` (a reference fit, lines
  718-800); `server/splat/splat_align.ts`; `src/world/georef.ts` (`placeFrameToSceneFor`, `sessionToProjectOfPlacement`).
- Upstream at the pin: `maplocalizer/server/main.py` (`localize`), `oscp/geoposeprotocol.py` (`GeoPoseRequest.fromJson`,
  `CameraReading.fromJson`, `CameraModel`), `hloc_localizer.py` (the camera-to-map pose it returns).

## Open questions & answers

- Q1: The evaluation needs decision 6's accept rule before 0005 exists. — OPEN, with 0005 and 0007. Proposed: this ticket
  owns the single-map part (`acceptAnswer`: inliers, reprojection error, agreement in time); 0005 reuses it and adds "no
  second map nearly as good", so "0005's acceptance" in 0007 is this rule plus that check. Its five constants need the
  owner's yes as adopted values.
- Q2: The pilot asks to include wrong-room queries and names no count. — OPEN. Proposed: at least 10, from scans whose
  Area is not one the map covers, so the pilot's sources must name their Area.
- Q3: Which status has a revision whose fit passed and whose evaluation missed a target? Decision 3 lists none for it. —
  OPEN, for 0004. Proposed: it stays `building`, with `fit` and its evaluation recorded; only an owner deletes it.
- Q4: `isInPlaceFrame` and `inPlaceFrame` disagree (ADR 0018 follow-up). — A (proposed by this ticket): require both, and
  a known `calibrationFrameId` equal to the revision's, until they are made to agree.
- Q5: Is a held-out scan's own calibrated AR pose an "independent checkpoint" (openvps.md)? — OPEN. Proposed: yes for this
  automatic check, with the median calibration residual reported beside the errors; the stage 3 exit gate (reference
  markers, Scan and Compass) stays a device check.

## Files impacted

- New: `server/vps/vps_map_register.ts`, `server/vps/vps_accept.ts`, `tests/unit/server/vps_map_register.test.ts`,
  `tests/unit/server/vps_accept.test.ts`.
- Changed: `src/world/types.ts`, `server/world/job_request.ts`, `src/shared/capture-suggestions.ts`, `server/main.ts`,
  `server/capabilities.ts`, `server/splat/splat_align.ts` (`reflected`), `server/register/sim3_chain.ts` (carries it).
- Changed tests: `tests/unit/server/splat_align.test.ts`, `sim3_chain.test.ts`, `server_core_requests.test.ts`,
  `server_core_jobs.test.ts` (the chain), `capture_suggestions.test.ts`, `wp-runners-capabilities.test.ts`.
- Changed docs: `docs/pipelines/openvps.md` (stage 3), `docs/architecture.md` (the job table and its runner count),
  `docs/operations/PRIVACY.md` (section 7: held-out keyframes go to the worker), `docs/factory/atlas.html` (0003's badge).

## Schema required

```ts
// server/splat/splat_align.ts and server/register/sim3_chain.ts
export interface SimilarityFit { /* ... */ reflected?: true }   // the S correction flipped an axis
export interface SessionSim3Fit { /* ... */ reflected?: true }
// POST /worlds/:slug/jobs
interface VpsMapRegisterRequest { type: 'vps-map-register'; payload: { revisionId: string } }
// server/vps/vps_accept.ts: one answer in the Place frame, OpenGL camera axes
export interface PlaceAnswer { position: Vec3Tuple; rotation: number[][]; inliers: number; reprojectionErrorPx: number }
export function acceptAnswer(answer: PlaceAnswer, next: PlaceAnswer | null, arMotion: Sim3 | null):
  { accepted: boolean; reason: 'inliers' | 'reprojection' | 'no-agreement' | null }
export const VPS_MAP_TARGETS = { minPositives: 30, minSessions: 3, minWrongRoom: 10, minAcceptance: 0.8,
  maxWrongRoomAccepted: 0, p90PositionM: 0.5, p90HeadingDeg: 10, p95LatencyMs: 3000 } as const   // adopted, not measured
// Written into 0004's VpsMapRevision. 0004 owns VpsMapFit and pins its base fields: mapToPlace (16 numbers,
// column-major, map frame -> Place frame, as PlaceLink.transform is), heldOutResidualM, heldOutHeadingDeg,
// heldOutCount. The Sim3 stays server-side, in the job's artifact; only the column-major matrix is stored.
// This ticket adds the fields below beside 0004's.
export interface VpsMapFit {
  mapToPlace: number[]                             // 0004's field: x_place = scale · R · x_map + t, column-major
  heldOutResidualM: number; heldOutHeadingDeg: number; heldOutCount: number   // 0004's fields
  residualM: number; correspondenceCount: number   // added here
  spreadRatio: number; turnUncertaintyDeg: number; sizeUncertaintyRel: number; fittedAt: string
  evaluation: VpsMapEvaluation
}
export interface VpsMapEvaluation {
  passed: boolean
  missed: Array<'queries' | 'sessions' | 'wrong-room-queries' | 'acceptance' | 'wrong-room' | 'position' | 'heading' | 'latency'>
  positives: { queries: number; sessions: number; accepted: number }
  wrongRoom: { queries: number; accepted: number }
  positionErrorM: { p50: number | null; p90: number | null }
  headingErrorDeg: { p50: number | null; p90: number | null }
  latencyMs: { p50: number | null; p95: number | null }
  truthResidualM: number | null                    // median calibrationResidualM of the query scans
  targets: typeof VPS_MAP_TARGETS
}
export interface VpsMapCoverage { min: Vec3Tuple; max: Vec3Tuple; areaIds: string[] }   // Place frame, metres
// The request, in the field names GeoPoseRequest.fromJson and CameraReading.fromJson read (imageBytes is base64)
const request = { type: 'geopose', id, timestamp, sensors: [{ type: 'camera', id: 'camera' }], sensorReadings: {
  cameraReadings: [{ timestamp, sensorId: 'camera', sequenceNumber: 0, imageFormat: 'JPG', size: [width, height],
    imageBytes, params: { model: 'PINHOLE', modelParams: [fx, fy, cx, cy] },
    privacy: { dataRetention: [], dataAcceptableUse: [], dataSanitizationApplied: [], dataSanitizationRequested: [] } }] } }
// Artifact 'vps-map-register-report': { revisionId, outcome: 'refused' | 'registered' | 'qualified', refusal: string |
//   null, evaluation: VpsMapEvaluation | null }; a skip writes 'vps-map-register-skip' with skippedReason and remediation.
```

## Definition of Done

- [ ] With the pilot's revision and held-out scans, the job writes `fit`, `coverage` and an evaluation, and sets
  `qualified` exactly when every target is met.
- [ ] Each refusal leaves `fit: null` and says why; a frame replaced during the job writes nothing.
- [ ] A completed build queues the register job once, and a second request for the same revision dedupes.
- [ ] `docs/pipelines/openvps.md` says how stage 3 runs and where its report is.

## Tests

- [ ] `tests/unit/server/vps_map_register.test.ts` (synthetic map and AR paths with known Sim(3); a fake worker through
  `_fetch` that answers from the truth with chosen noise, inliers and latency):
  - a known transform is recovered, and the residual is in Place metres in a georeferenced world too;
  - each refusal, from its own fixture: a straight walk, a mirrored map, two epochs, another generation, an unknown
    generation, a non-metric scan, a held-out outlier, a tilted second source;
  - the targets: a set that meets all passes; each target missed alone fails with that code; 29 positives fail on
    `queries`; one accepted wrong-room query fails;
  - the OpenCV to OpenGL turn is made once: a pose returned in the wrong axes fails the heading target;
  - `geopose`, `geoposes` and `coord_scale` in an answer change nothing;
  - a frame replaced between the fit and the write leaves the revision as it was;
  - no artifact, result or log line holds a coordinate, a pose or a frame name.
- [ ] `tests/unit/server/vps_accept.test.ts`: each threshold at and past its edge; no next frame is `no-agreement`.
  `splat_align.test.ts`: `reflected` set for a mirrored source, absent for a proper one; `sim3_chain.test.ts` carries it.
- [ ] `server_core_requests.test.ts` lists the type as requestable with a starter in the server; `server_core_jobs.test.ts`
  tests `registerFollowsBuild`; `capture_suggestions.test.ts` adds it to the jobs that send data off the server.

```
npm run typecheck:server
node --test tests/unit/server/vps_map_register.test.ts tests/unit/server/vps_accept.test.ts
node --test tests/unit/server/splat_align.test.ts tests/unit/server/sim3_chain.test.ts tests/unit/server/server_core_jobs.test.ts
npm run test:server
npm run spec:world   # server/main.ts is in the world-hand-over entry; QUINT_HOME set as spec/README.md says
```

## Acceptance Criteria

- [ ] Given the pilot's revision on this PC's warm worker and at least 30 held-out queries from three independent passes,
  when the job runs, then at least 80% are accepted, no wrong-room query is, P90 is within 0.5 m and 10°, P95 within 3 s,
  and the revision is `qualified`. **Needs this PC and the pilot's captures.**
- [ ] Given a qualified revision, a frame taken standing on the Place's landmark marker and facing its heading marker
  localizes within 0.5 m of the frame's origin and 10° of its +Z (the stage 3 exit gate's markers). **Needs a device.**
- [ ] Given the Place's frame replaced after the build, the job refuses `stale-generation` and writes nothing.

## Risks / potential issues

- **Risk:** the truth carries the query scans' own calibration error. — **Mitigation:** its median is reported beside
  the errors; a target missed by about that much is read as the truth's error before the map's.
- **Risk:** the reflection check refuses some correct fits of a walk held at one height (`sim3_chain.ts` simulates it). —
  **Mitigation:** the refusal says so; capture with more height in the path.
- **Risk:** with one source, the fit is made to the poses the map keeps, so its residual tests AR against COLMAP, not the
  localizer. — **Mitigation:** the held-out queries are the test of the map.
- **Risk:** wrong-room queries depend on scans being filed under Areas. — **Mitigation:** too few is `wrong-room-queries`.
- **Risk:** `fit` and `coverage` sit on the `Project`, which `GET /projects` serves with no token (ADR 0018 fact 7). —
  **Mitigation:** 0004 decides what the route shows.

## Subtasks

1. [ ] `reflected` in `umeyamaSimilarity` and `SessionSim3Fit`, with tests.
2. [ ] `server/vps/vps_accept.ts`, with tests.
3. [ ] `server/vps/vps_map_register.ts`: refusals, fit, coverage, queries, evaluation, binding, artifact.
4. [ ] Register the type, the dedupe key and the chain; wire the dispatch in `server/main.ts`; the capability stage.
5. [ ] Tests.
6. [ ] Docs: openvps.md, architecture.md, PRIVACY.md, the atlas badge.
7. [ ] On this PC: run against the pilot's captures and put the report in the pull request.
