> **Type:** Backend
> **Wave:** 22-place-network
> **Branch:** `feat/vps-map-build`
> **Commit style:** `feat(vps-map-build): summary`
> **Design:** [ADR 0018](../../adr/0018-place-network-and-visual-localization.md), decisions 3, 8, 9 and 10;
> [OpenVPS pilot](../../pipelines/openvps.md), stages 1 and 2
> **Dependencies:** 0001 (the worker, `server/vps/vps_worker.ts`, `BuildRequest`); 0004 (`VpsMapRevision`, its
> server-only writer, its folder and its deletion linkage, which must exist before this job writes a file)

## Goal

The `vps-map-build` WorldJob, the pilot's formatted-prior adapter. It takes one scan's SfM reference cache and the
original keyframes it was solved from, has the worker build an HLOC map from them (SuperPoint, LightGlue, NetVLAD), keeps
the map's files in the owner's storage beside the Place, and records it as a `VpsMapRevision` at `building`. Nothing goes
through MapBuilder's upload (decision 9).

## Non-goals

- Do not fit, cover, evaluate or qualify the revision (0003), and do not write `fit`, `coverage` or another status.
- Do not add revision routes, an owner action, an editor control, or a deletion or retention path (0004, 0009).
- Do not run COLMAP or make a reference cache: the cache is `place-register`'s photo method (`PLACE_REGISTER_SFM=1`).
- Do not copy a keyframe on this server: each is read where its session keeps it and streamed to the worker.
- Do not add a setting, and do not run upstream's format, image-filter or metric-alignment stages (0001).

## Pinned conventions

- **ADR 0001.** Extends `WorldJob`: `WorldJobType` (`src/world/types.ts`) gains `'vps-map-build'`, registered in every
  table keyed by job type, in the tables' own words:
  - `SCAN_REQUIRED_JOB_TYPES` (`src/world/job-types.ts`), and `WORLD_JOB_RULES` (`server/world/job_request.ts`):
    `{ needsScan: true, startedBy: ['jobs-api'], dedupe: 'target' }`, request-only;
  - `jobNeedsCredential` is true and `credentialRequiredMessage` says the job sends keyframes to the VPS worker;
  - `WORLD_JOB_ASSIST` (`src/shared/capture-suggestions.ts`): `proposable: false`, `sendsDataOffServer: 'yes'`,
    `dataDestination` naming the registered keyframes and the reference model going to the host `VPS_WORKER_URL` names;
  - `server/main.ts`: a branch in `_dispatchWorldJob`, `workerId: 'vps-worker'`, dead-branch cases in `jobResultFor` and
    `jobArtifactsFor` (the runner writes its own, as `place-register`'s does);
  - `server/capabilities.ts`: a pipeline stage `vps-map-build` that requires `vps-worker` and warns when it did not answer.
- **Runner.** New `server/vps/vps_map_build.ts`, `runVpsMapBuildJob(host, slug, jobId, signal)`, with an injected host in
  the `PlaceRegisterHost` shape (`claim`, `loadWorld`, `commit`, `fail`, `now`) plus `loadProjects`, `mutateProjects`,
  `readScanMeta`, `sessionsDir`, `placeMediaDir`, `env` and `_fetch`. `_runVpsMapBuildJob` in `server/main.ts` wires it,
  as `_runPlaceRegisterJob` and `placeRegisterSfmHost` do, because a test cannot import `main.ts` (ADR 0004).
- **Reused, not copied.** The gate is `scripts/openvps-preflight.mjs`'s `preflight`, moved unchanged into New
  `server/vps/vps_preflight.ts` as `openvpsPreflight(sessionDir)` (never throws: a filesystem error becomes the reason code
  the CLI prints today); the script imports it and keeps its output and its exit codes 0, 1 and 2. The cache check is
  `lookupReferenceCache` (`server/register/sfm_workspace.ts`) with the expectation `run` in
  `server/register/place_register_sfm.ts` builds (lines 674-683), from `gatherSessions`, which that file now exports with
  `ScanSession`. Also: `frameIdOf`, `isInPlaceFrame` (`src/world/frame-generations.ts`), `ScanManifest.scaleKind`
  (`src/world/scale-mode.ts`'s `ScaleKind`), `sha256Hex` (`server/colmap/colmap_poses.ts`), `parseCamerasBin`,
  `parseImagesBin` and `parsePoints3DBin` (`server/colmap/colmap_model.ts`), and 0001's `vpsWorkerConfig`,
  `fetchWorkerHealth` and `workerPinProblem`.
- **Checks, in order.** Each refusal is a sentence with no path, frame name or coordinate.
  1. `vpsWorkerConfig` not ok, or `/health` not answering: `skipped`. `workerPinProblem`: `failed`.
  2. The world names a Place (`world.projectId`); the scan is that Place's; `frameIdOf(place.spatialFrame)` is a string;
     the scan `isInPlaceFrame` and its `calibrationFrameId` equals that id (an unknown generation, neutral in ADR 0011, is
     refused here: a revision binds one); its `scaleKind` is `'metric'`. Else `failed`.
  3. `openvpsPreflight` is `candidate`. `invalid-reference-cache` and `session-or-reference-missing` are `skipped` with
     "Run the Alignment check with photos on this scan first (PLACE_REGISTER_SFM=1): it makes the model a map is built
     from."; every other code is `failed`, listing the codes.
  4. `lookupReferenceCache` is `valid`; otherwise (it has removed a stale cache, as today) `skipped` with the same hint
     and the field it names.
  5. Every registered image's JPEG has the SOF size of its camera (the gate's check) and no EXIF Orientation other than 1
     (New `readJpegOrientation`, beside `readJpegDimensions` in `server/splat/splat_train_dataset.ts`): else
     `failed`, `orientation-tag`. HLOC reads frames with OpenCV, which applies the tag; the prior's cameras do not.
  6. The map-building opt-in (Q4).
- **Revision.** Written through 0004's writer before the first upload: `revisionId` (Q3), `projectId`, the `frameId` of
  check 2, `sources: [{ scanId, sessionId, epoch, frameFingerprint }]` copied from the cache manifest, `build` (Schema),
  `fit: null`, `coverage: null`, `status: 'building'`, `createdAt`. A requeued job (boot recovery requeues every in-flight
  job) finds the revision its job id names and re-attaches; it never starts a second build.
- **Upload.** `PUT /maps/<rev>/inputs/<model>` for `cameras.bin`, `images.bin` and `points3D.bin` from
  `<sessionDir>/sfm-reference/sparse/`, then `PUT /maps/<rev>/inputs/images/<sessionId>/<file>` for each image `images.bin`
  registers, read from `<sessionDir>/<file>`, one at a time, each digest sent with the build; then `POST /maps/<rev>/build`
  (`BuildRequest`). Poll `GET /maps/<rev>` every 15 s for at most 2 h, 2 min a
  request: adopted constants, not settings (ADR 0018 adds two settings). Every request carries the pump's `signal`.
- **Files.** `GET /maps/<rev>/files`, then each file, streamed into `<placeMediaDir>/<projectId>/vps-maps/.<rev>.partial/`
  and renamed to `vps-maps/<rev>/` once every sha256 matched (Q1). Only `MapFileName` names are taken. Nothing is published
  if the Place left the registry or its `frameId` changed during the build, which then fails.
- **Preservation.** After the download, the map's `cameras.bin` holds the prior's cameras by id with the same `modelId`,
  `width`, `height` and `params` (exact), and its `images.bin` the prior's image names with the same `cameraId` and pose
  (within 1e-9). `ColmapCamera` gains `params`, the array `parseCamerasBin` already reads. A difference: `failed`,
  `camera-not-preserved`. This holds only with 0001's Q4.
- **Outcomes.** Ok: `completed`, progress 1, result "Visual map built. It is not fitted to the Place yet and answers no
  query.", artifact `vps-map-revision`. Skipped: `completed`, artifact `vps-map-build-skip`, result `VPS map build
  skipped: <reason> — <remediation>` (matches `SKIP_RESULT_RE`). Failed: `failed`, and the job sends `DELETE /maps/<rev>`,
  removes the partial folder and has 0004's writer remove the revision, so a build that did not finish leaves nothing.
- **Privacy** (decision 10). `docs/operations/PRIVACY.md` section 7 names what goes to the worker (the registered keyframes
  and the reference model), when (a requested build), where (the host `VPS_WORKER_URL` names) and what the worker keeps (the
  map files, never the keyframes). No log line holds a path, an image name or a coordinate.

## Before implementation

- ADR 0018 (decisions 3 and 8 to 10); `docs/pipelines/openvps.md` (stages 1 and 2, Pilot acceptance); 0001's routes and
  `BuildRequest`; 0004's record, writer and folder.
- `scripts/openvps-preflight.mjs`; `server/register/sfm_workspace.ts`; `server/register/place_register_sfm.ts`
  (`gatherSessions`, `run` lines 567-716); `server/person4d/person_4d.ts` (submit, poll, pull back);
  `server/main.ts` (`_dispatchWorldJob`, `_runPerson4DJob`, `_runPlaceRegisterJob`, `placeRegisterSfmHost`);
  `server/world/job_request.ts`; `src/shared/capture-suggestions.ts`; `server/colmap/colmap_model.ts`.
- Upstream at the pin: `mapbuilder/scripts_mapping/hloc_build_map.py` (the `from_poses` branch reads the prior as text) and
  `maplocalizer/server/hloc_localizer.py` (`load_map`: what a map folder must hold).

## Open questions & answers

- Q1: Where is "the owner's storage beside the Place's world"? — OPEN, for 0004. Proposed: the Place's own data directory,
  `<PROJECT_MEDIA_DIR>/<projectId>/vps-maps/<revisionId>/` (`projectMediaDirPath`, `server/project_media_meta.ts`), which
  `removePlaceMedia` (`server/place_deletion.ts`) removes with the Place and where the photo method keeps its work folders.
  Session deletion and the retention purge reach it only through 0004's linkage.
- Q2: Which status has a built, unfitted revision, and what is left of a failed build? Decision 3 lists `building`,
  `qualified`, `active`, `stale` and `revoked`. — OPEN, for 0004. Proposed: `building` until 0003 qualifies it; a failed
  build leaves no record and no file.
- Q3: Who mints `revisionId`? — OPEN, for 0004. Proposed: `vpsrev-` and the job id after `job-` (letters, digits, `-`
  only; MapLocalizer cuts a map id at a dot), so a requeued job finds its own revision.
- Q4: The pilot requires a separate opt-in for map building beyond the capture consent, and nothing records one. — OPEN,
  owner decision 2 in the wave README. Proposed: the job refuses unless `payload.mapBuildConsent` is `true`, sent by an
  owner action whose words the owner approves.
- Q5: Camera ids and distortion survive only if the worker triangulates against the prior. — OPEN until 0001's Q4; without
  it the preservation check fails every build, by design.
- Q6: Does an open install need a credential to queue this job? — A (proposed by this ticket): yes, like
  `thing-interactive-asset`: it sends keyframes off this server and leaves a lasting map of a home.

- Q: What did building 0001's worker show about the prior? — A (found 2026-11-30, while building 0001):
  - pycolmap 3.13 stores a quaternion with w < 0 by flipping its sign, so this job's pose check must treat q and −q as
    equal.
  - pycolmap 3.13 also writes `rigs.bin` and `frames.bin`. The worker keeps only `MapFileName` files, and a map loads
    without them.
  - `py/prior_to_text.py` refuses a prior with fewer than 15 images, because upstream's pair search asks for 15
    neighbours per image. Scan's own preflight accepts 6.

## Files impacted

- New: `server/vps/vps_map_build.ts`, `server/vps/vps_preflight.ts`, `tests/unit/server/vps_map_build.test.ts`,
  `tests/unit/server/vps_preflight.test.ts`.
- Changed: `scripts/openvps-preflight.mjs`, `src/world/types.ts`, `src/world/job-types.ts`, `server/world/job_request.ts`,
  `src/shared/capture-suggestions.ts`, `server/main.ts`, `server/capabilities.ts`, `server/colmap/colmap_model.ts`,
  `server/splat/splat_train_dataset.ts`, `server/register/place_register_sfm.ts` (two exports, no behaviour change).
- Changed tests: `tests/unit/server/server_core_requests.test.ts`, `capture_suggestions.test.ts`,
  `wp-runners-capabilities.test.ts`, `colmap_poses.test.ts`.
- Changed docs: `docs/operations/PRIVACY.md` (section 7), `docs/architecture.md` (the job table and its runner count),
  `docs/pipelines/openvps.md` (stage 2), `docs/factory/atlas.html` (0002's badge).

## Schema required

```ts
// src/world/types.ts
export type WorldJobType = /* ... */ | 'vps-map-build'
// server/colmap/colmap_model.ts
export interface ColmapCamera { /* ... */ params: number[] }  // COLMAP's own order, distortion included
// server/splat/splat_train_dataset.ts
export function readJpegOrientation(bytes: Uint8Array): number | null  // EXIF 0x0112 in APP1; null when absent
// POST /worlds/:slug/jobs
interface VpsMapBuildRequest { type: 'vps-map-build'; scanId: string; payload?: { mapBuildConsent?: true } }  // Q4
// The VpsMapRevision this job writes (the type and its other fields are 0004's)
const written = {
  revisionId, projectId, frameId,
  sources: [{ scanId, sessionId, epoch, frameFingerprint }],          // the cache manifest's values
  build: {
    upstream: health.upstream, patches: health.patches,               // from 0001's VpsWorkerHealth
    features: 'superpoint_aachen', matcher: 'superpoint+lightglue', retrieval: 'netvlad', pairs: 'from_poses',
    preprocessing: null as WorkerBuildRecord['preprocessing'] | null, // build.json's, once done
    counts: null as WorkerBuildRecord['counts'] | null,               // build.json's, once done
    files: [] as MapFiles['files'],                                   // the published files, once done
    jobId,
  },
  fit: null, coverage: null, status: 'building', createdAt,
}
// Job artifacts: counts and names only
type BuildArtifact =
  | { type: 'vps-map-revision'; label: string; metadata: { revisionId: string; images: number; points3D: number;
      features: string; matcher: string; retrieval: string | null } }
  | { type: 'vps-map-build-skip'; label: string; metadata: { skippedReason: string; remediation: string } }
```

## Definition of Done

- [ ] With the worker and a scan whose reference cache passes the gate, the Place holds one `building` revision, its
  files are in the Place's folder, and its cameras and poses are the prior's.
- [ ] With `VPS_WORKER_URL` unset, the job completes as skipped with the hint, and nothing is written anywhere.
- [ ] A failed or stopped build leaves no revision, no folder and nothing on the worker.
- [ ] `node scripts/openvps-preflight.mjs <session-directory>` prints what it printed before, with the same exit codes.
- [ ] `PRIVACY.md` and `docs/architecture.md` say what the job sends, keeps and makes.

## Tests

- [ ] `tests/unit/server/vps_map_build.test.ts` (a fake worker through `_fetch`, real folders under a temp root, the
  fixtures of `tests/unit/server/colmap_model_fixtures.ts`):
  - unset and unreachable skip with the remediation; a pin problem fails;
  - each check of the order above refuses with its own sentence, and no result holds a path or a frame name;
  - exactly the registered images and the three model files are sent, each with its digest, and nothing is written under
    the sessions folder;
  - a requeued job re-attaches: the worker sees one build;
  - the partial folder is renamed only after every digest matched; a name outside `MapFileName`, a digest mismatch, a
    Place deleted or a frame replaced during the build publish nothing;
  - a changed camera parameter, camera id or pose in the downloaded model fails with `camera-not-preserved`;
  - the failure path calls `DELETE /maps/<rev>` and has the revision removed.
- [ ] `tests/unit/server/vps_preflight.test.ts`: on the same fixtures the module and the script give the same result
  (`candidate` and every blocked code), and the script's exit codes stay 0, 1 and 2.
- [ ] `readJpegOrientation`, in `vps_map_build.test.ts`: no tag, 1, 6, and a malformed APP1 segment.
- [ ] `server_core_requests.test.ts` lists `vps-map-build` as requestable and request-only; `capture_suggestions.test.ts`
  adds it to the jobs that send data off the server; `server_core_jobs.test.ts`' F-24 test passes unchanged (both lists
  have it); `wp-runners-capabilities.test.ts` has the stage blocked without the worker; `colmap_poses.test.ts` reads
  `params`.

```
npm run typecheck:server
node --test tests/unit/server/vps_map_build.test.ts tests/unit/server/vps_preflight.test.ts
node --test tests/unit/server/server_core_requests.test.ts tests/unit/server/capture_suggestions.test.ts tests/unit/server/server_core_jobs.test.ts
npm run test:server
npm run spec:world   # server/main.ts is in the world-hand-over entry; QUINT_HOME set as spec/README.md says
```

## Acceptance Criteria

- [ ] Given a pilot scan with a candidate reference cache and the worker on this PC, when an editor queues
  `vps-map-build`, then the Place holds one `building` revision whose `sources` equal the cache manifest's keys and whose
  `build` names the pin, the patches, SuperPoint and LightGlue. **Needs this PC.**
- [ ] Given that revision on the worker, `POST /maps/<rev>/localize` with a held-out keyframe answers `poses[0]` and
  `quality[0].inliers`, with `geopose` null: stage 2's exit gate, measured in full by 0003. **Needs this PC.**
- [ ] A second build of the same source makes a second revision with the same `sources`, the same `build` profile and the
  same camera poses.
- [ ] Given `VPS_WORKER_URL` unset, `GET /worlds/<slug>/jobs` shows the job completed as skipped, with the hint.

## Risks / potential issues

- **Risk:** storage. SuperPoint keeps up to 4096 points a frame, about 2 MB of half-precision descriptors, so a
  120-frame revision is about 250 MB. — **Mitigation:** the artifact counts it; 0004's retention and deletion cover it.
- **Risk:** the build holds the job pump's one slot for up to 2 h. — **Mitigation:** request-only; the budget is the
  adopted ceiling, and `elapsedMs` in `build.json` gives the real time to revisit it.
- **Risk:** the session is deleted mid-build. — **Mitigation:** the upload fails, and the failure path removes everything.
- **Risk:** the map keeps COLMAP's units and frame. — **Mitigation:** nothing reads metres from it before 0003's fit.
- **Risk:** a native or imported frame carries an EXIF orientation. — **Mitigation:** check 5 refuses it by name.

## Subtasks

1. [ ] Move the preflight into `server/vps/vps_preflight.ts`; the script imports it.
2. [ ] Register `vps-map-build` in every table and the capability stage.
3. [ ] The runner: checks, revision, upload, poll, download, preservation, outcomes; `readJpegOrientation`; `params`.
4. [ ] Wire `_runVpsMapBuildJob` in `server/main.ts`.
5. [ ] Tests.
6. [ ] Docs: PRIVACY.md, architecture.md, openvps.md, the atlas badge.
7. [ ] On this PC: build the pilot's revision and record its counts and `elapsedMs` in the pull request.
