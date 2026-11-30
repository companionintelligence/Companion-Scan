> **Type:** Backend
> **Wave:** 22-place-network
> **Branch:** `feat/vps-localize`
> **Commit style:** `feat(vps-localize): summary`
> **Design:** [ADR 0018](../../adr/0018-place-network-and-visual-localization.md) decisions 6, 10 and 11;
> [OpenVPS pilot](../../pipelines/openvps.md) stage 4 and "Pilot acceptance"
> **Dependencies:** 0001 (the worker, its client and `POST /maps/:rev/localize`), 0003 (`acceptAnswer`, the one worker
> query, fitted revisions), 0004 (`VpsMapRevision`, `answeringRevision`). Linked answers are 0011's.

## Goal

`POST /api/vps/localize` takes two or three camera frames from one tracking epoch. It tries them against at most three
active map revisions of the Places whose scanner tokens the request carries. It answers the camera's pose in the
answering Place's frame, with a covariance, a GeoPose only when an ellipsoidal height backs it, and its provenance. An
ambiguous or weak match is refused, never guessed.

## Non-goals

- No client: Compass and the Quest app are outside this repo. No consent screen (wave README, owner decision 2).
- No poses in linked Places yet: `poses` holds the answering Place only (open questions). No map build, fit or change.
- No answer cache, no stored query and no OSCP discovery registration (decision 10). The route is not for agents, which
  never get a GeoPose.

## Pinned conventions

- **ADR 0001** ([reuse](../../adr/0001-reuse-existing-domain-model.md)). Mounted like `/api/mcp`. Keys are world member
  tokens read by `activeMemberForToken` (`server/world/world_access.ts`), parsed by `agentMcpTokens`
  (`server/agent_mcp/mcp_server.ts`). The rate limit is `HitLimiter` (`server/wp-a-client-logs.ts`, the only limiter in
  `server/`). Candidates come from `scansNear` (`server/gis/place_index.ts`, its first caller). The single-map rule and
  the worker query are 0003's (`server/vps/vps_accept.ts`). Poses use `sim3FromColumnMajor`, `applySim3`
  (`server/register/sim3_chain.ts`), `quatFromRotationMatrix` and `rotationAngleDeg` (`src/shared/pose-math.ts`). The
  GeoPose uses `toGeoPoseBasicQuaternion`, `ellipsoidalHeightM`, `georeferenceFrameState`, `placeFrameToScene`
  (`src/world/georef.ts`), `enuFromScene` and `enuToGeodetic` (`src/world/enu.ts`). New: the route and `VPS_LOCALIZE`,
  both named in ADR 0018. No new token type, queue, limiter or connection: the worker is 0001's.
- **Mounting.** `const VPS_LOCALIZE = process.env.VPS_LOCALIZE === '1'`, beside `AGENT_MCP` in `server/main.ts`. When it
  is set, `registerLocalizeRoute(app, deps)` runs next to the `/api/mcp` block; otherwise the path answers 404. Like
  `/api/mcp`, it sits outside `SESSION_GUARDED_PATHS`: the scanner token is its credential, with sign-in on too.
- **Keys.** `agentMcpTokens(null, authorization)`: Bearer only, several Places' tokens comma-separated, never `?token=`.
  A Place opens to a request when one of its tokens is that Place world's active scanner member:
  `activeMemberForToken(world, token)?.role === 'scanner'`. No other role counts, as `agentCanRead` takes only a viewer,
  so a device's configuration never holds more than a scanner link. Worlds come from `listWorlds()`, the read
  `GET /worlds` makes of `WORLDS_DIR`, moved into one function both use. A world with no `projectId` opens nothing.
- **Order.** No key gives 401. A key that opens no Place gives 401 (`This key opens no Place on this server.`). Then the
  rate limit (429), the body (`readTextCapped` at `UPLOAD_MAX_FRAME_BYTES`, 413), the shape (400 with every reason, at
  most 20), and the worker (`vpsWorkerConfig` not ok: 503, `code: 'vps-worker-unconfigured'`, 0001's remediation).
- **Rate.** One `HitLimiter(LOCALIZE_RATE_LIMIT, LOCALIZE_RATE_WINDOW_MS)` per process, keyed
  `<worldId>/<memberId>`, so a token's own value is not a key. Each opened member takes one hit per request, and any
  refusal answers 429 with `Retry-After: 60`.
- **Candidates**, at most `LOCALIZE_MAX_CANDIDATES` (3: ADR 0018, and 0001's `maxLoadedMaps`). The named `projectId`
  alone, if the request opens it; else the `placeHint` ids, in order, among the opened Places; else `scansNear` over the
  opened worlds' scan rows from `coarse` at `LOCALIZE_COARSE_RADIUS_M`, distinct Places in hit order; with none of the
  three, 400. A candidate needs `answeringRevision(place)`: the active revision of the Place's current frame. A named
  Place the request does not open reads like one with no map (`no-candidate`), so no answer says a Place exists.
- **The worker.** For each candidate in order, and each frame oldest first, one call through 0003's query:
  `POST <VPS_WORKER_URL>/maps/<revisionId>/localize`, which 0001 forwards with `X-OpenVPS-Map-Id: <revisionId>`. Each
  call has `AbortSignal.timeout(LOCALIZE_WORKER_TIMEOUT_MS)`. A 404 is no answer. A transport error, another status or
  a timeout answers 502, never a guess. Only `poses[0].pose` and `quality[0]` are read; `geopose`, `geoposes` and
  `accuracy` never are.
- **Poses, converted once.** 0003's conversion turns a worker answer into a `PlaceAnswer`: `T_place = mapToPlace · T_map`
  with `mapToPlace` from `sim3FromColumnMajor(revision.fit.mapToPlace)`, then `R_gl = R_cv · diag(1, −1, −1)`. The route
  never converts again. A revision whose `fit` does not read as a Sim(3) is not a candidate, and the log says so.
- **Accept.** A map matches when `acceptAnswer(a_i, a_(i+1), D_i⁻¹ · D_(i+1))` accepts each consecutive pair, `D` being
  the request's `devicePose` as a rigid transform. That is 0003's rule and constants: each frame's inliers (50) and
  reprojection error (4 px), and agreement in time (0.25 m, 5°). Its score is the smallest inlier count of its frames.
  A second map is nearly as good when any of its frames answered with at least `LOCALIZE_AMBIGUITY_RATIO` × that score,
  matched or not: then `ambiguous`. Otherwise the best match answers. Refusals, the first that applies: `ambiguous`,
  `disagreement` (answers passed, did not agree), `weak-match` (answers below the gates), `no-match` (no answer).
- **Still current.** After the worker has answered, the route reads the registry again. If the answering Place's
  `answeringRevision` is no longer that revision, the request is refused `stale-revision`. A frame replaced, or a map
  revoked or deleted mid-query, stops the answer.
- **Covariance.** Diagonal over (x, y, z, rx, ry, rz) in the Place frame, m² and rad²: `σp = max(fit.heldOutResidualM,
  the largest pair disagreement in m)`, `σr = max(fit.heldOutHeadingDeg, the largest in degrees)` in radians.
  `acceptAnswer` returns the disagreement it measured. A bound from two measurements, not an estimator's output, and
  `basis` says so (ADR 0005 rule 3).
- **GeoPose**, only when `ellipsoidalHeightM(georef) !== null` and `georeferenceFrameState(georef, place.spatialFrame)`
  is `'matches'`. Position: `enuToGeodetic` from the origin at its ellipsoidal height by
  `enuFromScene(placeFrameToScene(georef) · p)`, as 0008's `placeGeoPose` composes it. Rotation:
  `q = q_place · qx(+90°) · q_cam · qx(−90°)`, `q_place` from `toGeoPoseBasicQuaternion(georef)`. `geoposeMeta` is that
  call's `meta` with `objectFrame` = `CAMERA_GEOPOSE_OBJECT_FRAME` ("Camera: X right, Y forward (camera −Z), Z up (camera
  +Y); identity is ENU at the Place origin"), so `hSource` is always `'ellipsoid'`. It describes the anchor.
- **Privacy.** Images are decoded into memory, sent, and dropped. Nothing is written to disk. One log line per request:
  `[vps-localize] <accepted | refused:<reason> | error:<status>> revision=<id | -> candidates=<n> frames=<n> ms=<n>`.
  It holds no image, coordinate, pose, token, `requestId` or Place id. An error is logged as `errorKind(err)` only.

## Before implementation

- ADR 0018 decision 6; the pilot's stage 4 (the Compass column) and acceptance; 0001's routes and `LocalizeQuality`;
  0003's `acceptAnswer`, its worker query and its conversion; 0004's `answeringRevision` and `VpsMapFit`.
- `server/main.ts` (`AGENT_MCP` and the `/api/mcp` block, `GET /worlds`, `SESSION_GUARDED_PATHS`);
  `server/agent_mcp/mcp_server.ts` (`agentMcpTokens`, `agentCanRead`); `server/wp-a-client-logs.ts`; `place_index.ts`.
- `src/world/georef.ts` (the GeoPose export and its object frame), `src/world/enu.ts`, `tests/unit/server/http_server.ts`.

## Open questions & answers

- Q: Who adds the poses in linked Places that decision 6 asks for? — A: 0011 (linked answers), decided when the wave
  was reconciled on 2026-11-29. This ticket fixes the shape (`poses[]` with `via: 'map' | 'link'`), so 0011 adds entries
  and one optional provenance field. Two matching maps of linked Places count as `ambiguous` here, until 0011 reconciles
  them.
- Q: Decision 6 says "only Places the token may read", but a scanner ranks below a viewer and reads no frames
  (`ROLE_RANK`). — A (this ticket's reading): a Place is open to a request when the request carries its active scanner
  token. Owner to confirm whether higher roles should also count. The ADR names the scanner role for the pilot.
- Q: May a request name no candidate selector, when its one token opens one Place? — A (proposed): no, 400. The ADR's
  order has no fourth case.
- Q: A GeoPose also needs `georeferenceFrameState === 'matches'`, not only an ellipsoidal height. — A (proposed): yes. A
  registration of an earlier frame does not locate this one (`georef_write.ts` refuses to store such a record).
- Q: Are `COV_POSE6` and `COV_NONE` SpatialDDS 1.8's names? — OPEN. The pilot reads `COV_NONE`; check them against the
  draft before landing.
- Q: The constants marked adopted below. — A: adopted, not measured (ADR 0005 rule 5); the gate after 0005 measures them.
- Q: Where does the one worker query live? 0003 defines it inside its runner, and 0005 and 0007 call it too. — OPEN: one
  exported function in `server/vps/vps_accept.ts`, beside `acceptAnswer`. This ticket moves it there if 0003 has not.

- Q: What did building 0001's worker show about queries? — A (found 2026-11-30, while building 0001):
  - HLOC ignores EXIF orientation when it builds a map, but MapLocalizer applies it when it decodes a query. This route
    should refuse a JPEG with an orientation tag, or strip the tag.
  - Upstream's `pose_from_cluster` changes the query keypoints in place (`kpq += 0.5`), so each covisibility cluster
    after the first shifts them by another half pixel. It is unpatched; one cluster per query avoids it.

## Files impacted

- New: `server/vps/localize_answer.ts` (pure: the request check, candidates, accept, covariance, GeoPose, the answer and
  the log line), `server/vps/localize_route.ts`, `tests/unit/server/localize_answer.test.ts`,
  `tests/unit/server/localize_route.test.ts`.
- Changed: `server/main.ts`, `server/vps/vps_accept.ts` (0003's: the disagreement it measured, the exported query),
  `.env.example`, `deploy/cscan.env.example`, `README.md` (settings and route table), `docs/architecture.md`,
  `docs/pipelines/openvps.md` (stage 4), `docs/operations/PRIVACY.md` (sections 2, 4 and 7),
  `docs/factory/atlas.html` (the 0005 diff on "Place index", on landing).

## Schema required

```ts
// server/vps/localize_answer.ts. Vec3 and Quat are src/world/types.ts's; GeoPose types are src/world/georef.ts's.
export interface LocalizeRequest {
  requestId?: string                  // /^[A-Za-z0-9._-]{1,64}$/; minted (randomUUID) when absent
  projectId?: string                  // the named Place: only it is tried
  placeHint?: string[]                // 1 to 3 Place ids, in order
  coarse?: { lat: number; lng: number; accuracyM: number }   // WGS-84 degrees; 95% radius in (0, 1000] m
  epoch: number                       // the tracking epoch every devicePose is in: an integer, 0 or more
  frames: LocalizeFrame[]             // 2 or 3, oldest first
}
export interface LocalizeFrame {
  timestampMs: number                 // device clock; each 200 ms or more after the last; span at most 10 s
  devicePose: { position: Vec3; rotation: Quat }   // camera to tracking frame, scene axes (ADR 0015), metres
  intrinsics: { model: 'PINHOLE'; width: number; height: number; fx: number; fy: number; cx: number; cy: number }
  image: { mimeType: 'image/jpeg'; base64: string }   // its SOF size is intrinsics.width x height
}
export type PoseCovariance =            // COV_POSE6's matrix: 36 numbers, row-major, m² and rad²
  | { type: 'COV_POSE6'; order: ['x', 'y', 'z', 'rx', 'ry', 'rz']; matrix: number[]; basis: 'held-out-and-agreement' }
  | { type: 'COV_NONE' }
export interface PlacePose {
  projectId: string; frameId: string; via: 'map' | 'link'      // 'link' only once linked answers are wired
  pose: { position: Vec3; rotation: Quat }                     // the camera, Place frame, scene axes
  covariance: PoseCovariance
  geopose?: GeoPoseBasicQuaternion; geoposeMeta?: GeoPoseExport['meta']
}
export interface LocalizeProvenance {
  requestId: string; cameraTimestampMs: number                 // the newest frame's
  projectId: string; revisionId: string; frameId: string        // which map answered
  build: { upstream: { openvps: string; hloc: string }; features: string; matcher: string }
  frames: Array<{ timestampMs: number; inliers: number; reprojectionErrorPx: number }>
  candidates: number; latencyMs: number
}
export type LocalizeRefusal = 'no-candidate' | 'no-match' | 'weak-match' | 'disagreement' | 'ambiguous' | 'stale-revision'
export type LocalizeAnswer =
  | { outcome: 'accepted'; requestId: string; poses: PlacePose[]; provenance: LocalizeProvenance }
  | { outcome: 'refused'; requestId: string; reason: LocalizeRefusal; candidates: number }
// Adopted, not measured (ADR 0005 rule 5), each saying so where it is defined:
export const LOCALIZE_MAX_CANDIDATES = 3, LOCALIZE_MIN_FRAMES = 2, LOCALIZE_MAX_FRAMES = 3
export const LOCALIZE_MIN_FRAME_GAP_MS = 200, LOCALIZE_MAX_SPAN_MS = 10_000, LOCALIZE_COARSE_RADIUS_M = 25
export const LOCALIZE_AMBIGUITY_RATIO = 0.8, LOCALIZE_WORKER_TIMEOUT_MS = 3_000
export const LOCALIZE_RATE_LIMIT = 30, LOCALIZE_RATE_WINDOW_MS = 60_000
```

Answers: 200 `LocalizeAnswer` (accepted or refused); 400 `{ error, errors }`; 401 `{ error }`; 413; 429 `{ error }`;
502 `{ error, requestId }`; 503 `{ error, code, remediation }`.

## Definition of Done

- [ ] Off by default; with `VPS_LOCALIZE=1`, the route answers as pinned, through 0001's worker and 0003's rule.
- [ ] No answer holds a worker GeoPose, a Place the request does not open, or a GeoPose without an ellipsoidal height.
- [ ] `.env.example`, `deploy/cscan.env.example`, README, architecture.md, PRIVACY.md and openvps.md describe it.

## Tests

- [ ] `localize_answer.test.ts`, with a stub worker:
  - candidates named, hinted and coarse; never a Place not opened or a revision not active and current; at most 3;
  - every reason and its precedence; the ratio on both sides of 0.8; a non-matching map nearly as good;
  - a synthetic fit (scale 2, a 90° turn, a translation) and a known camera give the expected Place pose, converted once;
  - the covariance numbers; the GeoPose absent for heights `'unknown'` and `'orthometric'` and for another frame's or a
    null `anchorRef`; a camera at the origin facing Place −Z gives the georeference's own GeoPose; one 10 m along
    Place +Z at a bearing of 90° is 10 m east to 1 mm (`geodeticToEnu`);
  - the stub's `geopose` and `geoposes` never reach the answer; the log line holds no coordinate, pose, image or token.
- [ ] `localize_route.test.ts`, the real server (`tests/unit/server/server_core_harness.ts`) and a fake worker on a free
  local port (`serveFetch`), revisions written into the registry, tokens read from the world file:
  - flag off: 404. No key, a viewer, editor or owner token, and a revoked or expired scanner token: 401. `?token=` is
    ignored. The 31st request in a minute: 429. Over the cap: 413. A bad shape: 400. No `VPS_WORKER_URL`: 503;
  - an accepted answer; the worker saw `/maps/<revisionId>/localize` per candidate, at most 3 maps; its 500 gives 502;
  - a fake worker that writes a new frame through `PUT /projects/:id/spatial-frame` before answering: `stale-revision`;
  - `server.log()` has the outcome line and no base64, coordinate or token; no file appears under the data folders.

```
npm run typecheck:server
node --test tests/unit/server/localize_answer.test.ts tests/unit/server/localize_route.test.ts
npm run test:server
npm run spec:install && npm run spec:world        # server/main.ts is in world-hand-over's covers
npm run spec:links                                # 0006's entry covers server/vps/localize_answer.ts, once landed
```

## Acceptance Criteria

- [ ] Given a qualified, active revision and held-out frames from the mapped room, the answer's Place pose agrees with
  the frames' calibrated pose within the pilot's targets. **Needs this PC and the pilot's captures.**
- [ ] Given a query set with look-alike rooms, no wrong-map answer is accepted, and P95 latency is within 3 s on a warm
  worker: the wave's gate after 0005. **Needs this PC.**
- [ ] Given a revision revoked between two requests, the second is refused `no-candidate`, and the log says so.

## Risks / potential issues

- **Risk:** nine worker calls a request (three maps, three frames) miss the 3 s target. — **Mitigation:** measured at
  the gate; two frames halve it; `LOCALIZE_MAX_FRAMES` is adopted, not fixed.
- **Risk:** `listWorlds()` reads every world file on each request. — **Mitigation:** a home server has few Places;
  revisit with a cache keyed on the files' times if the gate shows it.
- **Risk:** a Compass page on another origin is refused by CORS. — **Mitigation:** its origin goes on the allowlist
  (`server/origin.ts`); no change to the rules here.
- **Risk:** a scanner link already lets its holder upload scans, and now lets them localize. — **Mitigation:** the owner
  turns the route on; PRIVACY.md says what a query sends and keeps.

## Subtasks

1. [ ] `localize_answer.ts`: the check, candidates, accept, covariance, GeoPose, the answer and the log line, with tests.
2. [ ] `localize_route.ts`, `listWorlds`, the flag and the mount in `server/main.ts`; the route tests.
3. [ ] 0003's `vps_accept.ts`: return the disagreement, and export the worker query.
4. [ ] Docs, the env templates, and the atlas diff on "Place index".
