> **Type:** Backend + Frontend
> **Wave:** 22-place-network
> **Branch:** `feat/place-links`
> **Commit style:** `feat(place-links): summary`
> **Design:** [ADR 0018](../../adr/0018-place-network-and-visual-localization.md), decisions 2, 4 and 9
> **Dependencies:** 0001 (`server/vps/vps_worker.ts` and its skip contract), 0003 (`acceptAnswer`, the localize request,
> a revision's `fit`), 0004 (`Project.vpsMaps`, `answeringRevision`, `worldAccess`'s `requireToken`), 0006 (the
> staleness spec this code conforms to)

## Goal

Two Places whose frames cannot be one get a measured, reviewed `PlaceLink`. A `place-link` job proposes it, a person who
holds the owner links of both Places accepts or rejects it on the alignment-check card, the server stores it on the
`from` Place through one compare-and-swap route, and it goes stale when either Place's frame gets a new generation.

## Non-goals

- Do not solve or compose links (0008), draw a network view (0009) or touch `server/agent_mcp/` (0010).
- Do not let a job write `placeLinks`. A proposal is a job artifact, as a `place-register` proposal is.
- Do not store a link measured only from two georeferences as `accepted`: it is a prior (ADR 0018 decision 4).
- Do not store fiducials or change `src/world/fiducial-evidence.ts` (WP-14b). Do not build a hand-link editor: the route
  takes `method: 'hand'`, nothing in the UI writes one. Do not change `parentProjectId` (containment) or merge Places.

## Pinned conventions

- **ADR 0001.** `Project` (`src/world/types.ts`) gains `placeLinks` and `placeLinksVersion`, server-owned as
  `georeference` and `georefVersion` are, carried over by `placeFromBody` and `keepNewerFromServer`. The route copies the
  georeference pair (`server/world/georef_routes.ts`, `georef_write.ts`); the job extends `WorldJobType`,
  `WORLD_JOB_RULES` (`server/world/job_request.ts`) and `WORLD_JOB_ASSIST`; tokens are world member tokens
  (`server/world/world_access.ts`); the proposal flow is `place-register`'s. Searched: nothing joins two Place frames.
- **Matrices.** Column-major `number[16]`; `x_to = scale · R · x_from + t`, `transform` holding `R` and `t`, `scale`
  apart (SpatialDDS 1.8's `MapAlignment` keeps its ratio apart). Place-frame metres, not the scene: a scan's placement
  is `sessionToProjectOfPlacement(scan.localToWorld, placeFrameToSceneFor(…))` (`src/world/georef.ts`), as 0003 reads it.
- **Degrees of freedom.** Both Places hold a `two-point-ground` frame with a `frameId` (else 400 `frame-id-required`).
  `dof: 4` when every scan the evidence uses (for `cross-localized`, the queried scans and the revision's `sources`) has
  `scaleKind === 'metric'`: `R` is a turn about +Y (right hand, `matrixYawDeg`) and `scale` is exactly 1. Else `dof: 7`.
- **Covariance.** Row-major `dof × dof` of the error `params(transform⁻¹ · truth)` in the `from` frame's axes:
  (x, y, z, yaw) in m and rad for 4; (x, y, z, rx, ry, rz, ln scale) for 7. 0008 reads it so.
- **Who may write.** The `from` owner as 0004 checks one: `worldAccess(c, fromWorld, 'owner', { requireToken: true })`
  on the world `loadProjectWorld` reads, the token as `?token=` or Bearer. The `to` owner by the same rule on the body's
  `toOwnerToken`: `worldCallerFor(toWorld, [toOwnerToken], …)`, then `worldRoleDenial(…, 'owner', { strict: true })`.
  On every install. No token is stored, logged, put in a job payload or answered; the link keeps the two `memberId`s.
- **Staleness, one rule.** `effectivePlaceLinkStatus(link, places)` is `stale` when the stored status is `proposed` or
  `accepted` and either end's Place is gone or holds another `frameIdOf(spatialFrame)` (`src/world/frame-generations.ts`);
  else the stored status. Every reader asks it. `markPlaceLinksStale(projects, now)` writes `stale`, `staleAt`,
  `revision + 1` and the holder's `placeLinksVersion + 1`, in the `mutateProjects` step in which `applySpatialFrameWrite`
  stores a new generation (`decideReplacement`, `server/place_frames.ts`), and in the merge's and the delete's.
- **Measurement, reused.** `fitWithTrim` (`server/register/sfm_fit.ts`) with `gateM: INLIER_GATE_M` (0.15 m,
  `scan_match.ts`), `minFrames: SFM_MIN_REGISTERED_IMAGES` (6, `place_register_sfm.ts`) and
  `minShare: DEFAULT_MIN_REGISTRATION_RATIO` (0.6, `server/colmap/colmap_poses.ts`), so its refusals are
  `fitSessionToSolver`'s; `fitUncertainty` for the turn and the size. For `dof: 4` only: `upAxisInSolver` tilted past
  `MAX_UP_AXIS_TILT_DEG` (5°, `sim3_chain.ts`) is `tilt-off`, a size that
  `sizeIsCarried(…, SFM_SCALE_CARRY_THRESHOLD, SFM_SCALE_CARRY_SIGMAS)` keeps is `scale-off`, and
  `gravityConstrained(fit, centroid, 1)` (`place_register_sfm.ts`) takes out what tilt is left.
  `PLACE_LINK_MAX_QUERIES = 30`: adopted, not measured (the pilot's 30 held-out queries).
- **Methods.** `cross-localized`: posed keyframes of `to` sent through the worker to `from`'s `answeringRevision`, or of
  `from` to `to`'s when only `to` has one; with two georeferences the prior picks them (inside the map's `coverage` grown
  by twice the prior's sigma), else they are sampled evenly. Each goes with its next keyframe within
  `AGREEMENT_WINDOW_MS`, through the one worker query in `server/vps/vps_accept.ts` (0003's, exported there as 0005
  asks), so the axes and `T_place = mapToPlace · T_map` are 0003's; it counts when `acceptAnswer` accepts the pair (no
  second-map check: one map is asked). `fitWithTrim` takes the `from`-frame camera centres as `sessionCentres` and the
  `to`-frame ones as `solverCentres`, so `sessionToSolver` is the link (`metresPerSolverUnit` returns 1).
  `shared-session`: one `sessionId` with a scan filed under each Place, each two-point in its Place's
  current frame, with one `frameEpochs.calibrationEpoch` (`calibrationEpochOf`, exported from `place_register_sfm.ts`):
  `transform = P_to · P_from⁻¹` of the two scans' Place-frame placements. `fiducial`: one `family` and `tagId` seen in
  both current frames; skipped (`fiducials-not-stored`) until WP-14b stores them. Covariance: cross-localized position
  `(rho/√n)² + fit.heldOutResidualM²` per axis, yaw `turnDeg² + fit.heldOutHeadingDeg²` (0004's names);
  shared-session `2·SIGMA0_M² + (|t|·σyaw)²` per axis, `σyaw = √2·SIGMA0_M / separationM` per calibration
  (`frame-fit.ts`). Adopted, not measured (ADR 0005 rule 5).
- **The prior.** `georeferenceTransform(fromGeoref, toGeoref)` (`src/world/place-links.ts`): the yaw and translation that
  take `from`'s origin and a point 1 m along its +Z to where `to`'s frame has them, each frame put on Earth by its own
  georeference (`placeFrameToScene`, `enu.ts`); sigmas `hypot(accuracyAt(from, |t|), to.origin.accuracyM)` and the two
  bearing sigmas in quadrature; vertical 0 and `verticalKnown: false` unless both have an `ellipsoidalHeightM`. It picks
  queries, is never stored as a link, and 0008's checks reuse it.
- **Ids and bounds.** `linkId` is `plink-` + `crypto.randomUUID()`, minted by the job per proposing method, so a second
  accept is the same write. `PLACE_LINKS_LIMIT = 64` per Place: at the limit the oldest `rejected` or `stale` link goes,
  else 400. Evidence lists at most 200 ids each. Body at most `PLACE_JSON_MAX_BYTES`. Adopted, not measured.
- **The card.** `mountRegisterProposals` also draws the newest `place-link` job per `toProjectId` (at most 3): a block
  per method, Accept and Reject while `placeLinkApplyState` is `ready`, and one `type="password"`, `autocomplete="off"`
  field for the other Place's owner link (a pasted link's `token`, or the token), cleared after each request and kept
  nowhere. No Show: the other Place's scans are not in this scene. The host gains an optional
  `placeLinks: { places(); put(fromProjectId, body) }`; `acceptPlaceLinkProposal` (`src/world/place-links.ts`) runs
  once per `linkId` in flight and once more after a 409. A 403 reads "Accepting needs the owner links of both Places."
  No line says aligned, verified or linked.
- **Match to neighbour.** `viewer.ts` calls `stitch.setNeighbourMatch(placeLinkNeighbourMatch(…))` while the open Place
  has an accepted, current `dof: 4` link, and `setNeighbourMatch(null)` otherwise, whenever the world or the Places reload.
- **Specs.** `wp-a-projects.ts` and `place_frames.ts` are in `world-hand-over`'s `covers`, 0006's entry covers
  staleness (`.agent-configs/specs.toml`): read both entries first, and both checks pass.

## Before implementation

- ADR 0018 and 0011, `docs/pipelines/place-register.md`, README "Strict world authorisation"; every file named above;
  the merge, delete and jobs routes of `server/main.ts`; 0001, 0003, 0004 and 0006 as they landed.

## Open questions & answers

- Q: The ADR says a link is written only through the route. May the job store `proposed` records? — A: no. Proposals are
  job artifacts (place-register's flow); only the route writes `placeLinks`.
- Q: How does the second owner token travel? A URL carries one `token` (`src/shared/access-token.ts`) and Bearer may be
  the session. — A (proposed by this ticket, owner to confirm): in the body, `toOwnerToken`. The request log keeps the
  path only; the offline queue never holds `/projects`.
- Q: `NeighbourMatchProvider.propose(scanId)` places one scan in the open Place; a link joins two frames. What does
  "Match to neighbour" propose? — A (proposed, owner to confirm): for a scan of A calibrated in B's current frame, with
  an accepted, current `dof: 4` link between them, `S_A · T_A←B · projectTransform` labelled `the link to "B"`, where
  `S_A` is `placeFrameToScene(A's georeference)` or the identity and `projectTransform` is the sidecar's
  (`scan.metadataUrl`).
- Q: Is an `estimated-metric` scan (8th Wall absolute) metric for `dof` (proposed: no, `dof: 7`), and is the 5° tilt
  gate, borrowed from the SfM registration, tight enough between two gravity-aligned frames? — OPEN, both.
- Q: What does the fiducial method need from WP-14b? — OPEN: per tag, with the frame generation it was measured in, its
  `family`, `tagId`, the fused tag pose in the Place frame (column-major: `FiducialEvidence` has spreads and a range but no
  pose) and its `FiducialEvidence`, wherever WP-14b stores them (`ProjectSpatialFrame` or `ScanCalibration`, as planned).
- Q: Cross-localization sends one Place's stored keyframes to the worker as queries. Which consent covers that? — OPEN
  (wave README, owner decision 2). Until it is decided the method completes as skipped, `no-consent`.
- Q: Does 0006's replay name `effectivePlaceLinkStatus` and `markPlaceLinksStale` otherwise? — OPEN: take 0006's names.
- Q: Who holds two owner links? Nothing hands an owner link out (0004's first question). — OPEN: until it is settled,
  only someone who reads the world files on the server can accept a link or ask for one.
- Q: ADRs 0011 and 0015 are Proposed. — A: accepted before this lands (wave README, decision 3).

## Files impacted

- New: `src/world/place-links.ts`, `server/world/place_link_write.ts`, `server/world/place_link_routes.ts`,
  `server/register/place_link.ts`, `src/viewer/place-link-match.ts`, the tests below.
- Changed: `src/world/types.ts`; `server/wp-a-projects.ts`; `src/project/project-store.ts` and
  `tests/unit/node/wp-s0-mirror-guard.test.ts`; `server/main.ts` (the two routes, a dispatch branch that passes `signal`,
  `jobResultFor`, `jobArtifactsFor`, the stale marking in the merge and the delete); `server/world/job_request.ts`;
  `server/register/place_register_sfm.ts` (export `calibrationEpochOf`); `src/shared/capture-suggestions.ts`;
  `src/viewer/register-proposal.ts`; `src/viewer/viewer.ts`; `README.md` (the `/projects` routes that ask for a token,
  after 0004's); `docs/pipelines/place-register.md`; `docs/architecture.md`; `docs/operations/PRIVACY.md`;
  `docs/factory/atlas.html`.

## Schema required

```ts
export type PlaceLinkMethod = 'cross-localized' | 'shared-session' | 'fiducial' | 'hand' | 'georeference'
export type PlaceLinkStatus = 'proposed' | 'accepted' | 'stale' | 'rejected'
export interface PlaceLinkEnd { projectId: string; frameId: string } // the generation measured against (ADR 0011)
export interface PlaceLinkEvidence {
  keyframes: { from: string[]; to: string[] } // `frameKey(sessionId, file)`, at most 200 each
  observations: string[] // revision ids, scan ids or `family:tagId`, at most 200
  residualRmsM: number | null; residualMaxM: number | null
  inliers: number; used: number
  measuredTiltDeg?: number; measuredScale?: number // what the 7-DoF fit said before a 4-DoF link was held level
}
export interface PlaceLink {
  linkId: string; from: PlaceLinkEnd; to: PlaceLinkEnd
  transform: number[]; scale: number; dof: 4 | 7; covariance: number[]
  method: PlaceLinkMethod; evidence: PlaceLinkEvidence; status: PlaceLinkStatus
  review?: { decision: 'accepted' | 'rejected'; by: { from: string; to: string }; at: string } // memberIds, never tokens
  staleAt?: string; jobId?: string
  revision: number; createdAt: string; updatedAt: string // server-set: a body's values are ignored
}
// Project gains placeLinks?: PlaceLink[] and placeLinksVersion?: number (absent reads as 0).
// WorldJobType gains 'place-link'.
```

- `PUT /projects/:id/place-links`, body `{ link, expectedVersion, toOwnerToken }`: 200 `{ placeLinksVersion, link }`
  (`unchanged: true` for the record held); 400 `{ error, errors }`; 401 and 403 for a missing or non-owner token; 404 for
  either Place; 409 `{ error, current: { placeLinks, placeLinksVersion } }`. A new `linkId` may be `proposed`, `accepted`
  or `rejected`; a held one may move only `proposed → accepted | rejected` or `accepted → rejected`, and every other
  field must be equal. `link.from.projectId` is `:id` and `link.to.projectId` another Place. `georeference` is never
  `accepted`. Both ends' `frameId`s must be the Places' current ones. Checked in order, as 0004 orders its routes: the
  `from` Place (404), its owner (401/403), the body (413/400), the `to` Place (404), its owner (401/403), the swap (409).
- `POST /projects/:id/place-links/proposals`, body `{ toProjectId, toOwnerToken }`: the same owner checks, then
  `createWorldJob(world of :id, 'place-link', undefined, { toProjectId })` and 202 with the job.
- `WORLD_JOB_RULES['place-link'] = { needsScan: false, startedBy: ['place-links-route'], dedupe: 'world' }` (a new
  `JobStarter`); `dedupeKeyFor` answers `world:place-link:<toProjectId>`. `WORLD_JOB_ASSIST['place-link']`:
  `proposable: false`, `sendsDataOffServer: 'yes'` (keyframes go to the host `VPS_WORKER_URL` names, as for 0003).
- Artifacts `place-link-proposal` (metadata `PlaceLinkResult`: `from`, `to` with names, one `PlaceLinkMethodRow` per
  method `{ method, status: 'proposed' | 'refused' | 'skipped', reason, link: PlaceLink | null, detail, elapsedMs }`,
  `prior: { transform, positionSigmaM, yawSigmaDeg, verticalKnown } | null`, `params`, `comparedAt`, `elapsedMs`) and
  `place-link-skip` (0001's skip contract: `skippedReason`, `remediation`, a result `SKIP_RESULT_RE` reads). `detail`
  goes through `scrubPaths` (`sfm_workspace.ts`). Refusals: `too-few-localized`, the four `SessionFitRefusal`s,
  `tilt-off`, `scale-off`. Skips: `worker-off`, `no-active-map`, `no-keyframes`, `no-shared-session`,
  `fiducials-not-stored`, `frame-id-required`, `no-consent`.

## Definition of Done

- [ ] The route, the job, the card and "Match to neighbour" do what is pinned; a proposal is accepted once.
- [ ] A frame replaced on either Place marks its links stale in the same write, and every reader agrees.
- [ ] No member token reaches the registry, a world file, a job, a reply or the log.
- [ ] README lists both routes beside 0004's; PRIVACY.md says what the job sends and where a link lives.

## Tests

- [ ] `tests/unit/node/wp-22-place-links.test.ts`: the validator (shape, `dof: 4` tilt and scale, covariance size and
  symmetry, self-link, `georeference` never accepted); `effectivePlaceLinkStatus`, `markPlaceLinksStale`; an artifact
  read back (checked, not trusted); the apply states; the neighbour placement; no aligned, verified or linked words.
  `wp-s0-mirror-guard.test.ts`: a stale copy cannot move `placeLinks` back, as 0004 pins for `vpsMaps`.
- [ ] `tests/unit/node/wp-22-place-link-card.test.ts` (a stand-in DOM, as in `wp-15a-register-proposal-card.test.ts`):
  Accept and Reject per method, the token field cleared after each request, a 409 note, a stale card has no buttons.
- [ ] `tests/unit/node/wp-22-place-link-wiring.test.ts` (source shape): `setNeighbourMatch(` in `viewer.ts`; the card
  reads `place-link` jobs. `tests/unit/server/place_link_write.test.ts`: every answer, transition, frame-id check, limit.
- [ ] `tests/unit/server/place_link_route.test.ts` (`server_core_harness.ts`, `worldTokens`): both owner tokens on open
  and strict installs (editor, viewer, revoked and expired owner refused); two writers, one wins; a whole-record PUT keeps
  the links; a new generation through `PUT /projects/:id/spatial-frame` makes the other Place's link stale; no token in
  the registry, a world file, the job payload or `server.log()`.
- [ ] `tests/unit/server/place_link_job.test.ts` (fake host and worker): a known `T` recovered to 1e-6 from exact answers
  and to 2 cm with 30% of them 1 m wrong; 8° of tilt is `tilt-off`; a size of 1.1 is `scale-off`; arbitrary-scale scans
  give `dof: 7`; `worker-off` with a hint; the shared session's product; fiducials skipped; `no-consent`; the job never
  writes `placeLinks`; an abort ends it. `capture_suggestions.test.ts` and `server_core_jobs.test.ts` know the new type.

```
npm run typecheck:server && npx tsc --noEmit && npm run typecheck:tests
npm run test:server
node --experimental-strip-types --no-warnings --test tests/unit/node/wp-22-place-link*.test.ts
npm run test:wave && npm run test:register-proposal && npm run test:stitch
npm run spec:install && npm run spec:world   # QUINT_HOME set in this shell
npm run spec:links                           # 0006's check, as 0005 names it; use the name 0006 lands with
```

## Acceptance Criteria

- [ ] Given two Places and their owner links, when a proposal is queued and accepted on the card, then `GET /projects`
  shows it `accepted` on the `from` Place with both `memberId`s, and no token is on disk.
- [ ] Given an accepted link, when the `to` Place's frame is replaced, then it reads `stale` and `placeLinksVersion` rose.
- [ ] Cross-localization of two real Places through the worker. **Needs the worker and two mapped Places.**

## Risks / potential issues

- **Risk:** 0004 edits the same lines (`Project`, `placeFromBody`, `keepNewerFromServer`, `applySpatialFrameWrite`). —
  **Mitigation:** land 0004 first and rebase; one carry-over line per field.
- **Risk:** `GET /projects` asks for no token, so any caller it admits reads a link's relative pose. — **Mitigation:**
  it reads the georeferences already; PRIVACY.md says so; gating `/projects` is the owner's decision.
- **Risk:** wrong localizations drag the fit; a token leaks from a body. — **Mitigation:** the trimmed fit, its gate and
  review; tests read `server.log()` and every file the server wrote.

## Subtasks

1. [ ] Types, `src/world/place-links.ts` and its node tests.
2. [ ] The write, the routes, the stale marking, the main.ts wiring and the server tests.
3. [ ] The job: rule, runner, methods and tests.
4. [ ] The card, the neighbour provider and their tests.
5. [ ] README, place-register.md, architecture.md, PRIVACY.md and the atlas (flip `22-place-network/0007`).
