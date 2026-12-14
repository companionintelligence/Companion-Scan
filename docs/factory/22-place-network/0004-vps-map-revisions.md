> **Type:** Backend
> **Wave:** 22-place-network
> **Branch:** `feat/vps-map-revisions`
> **Commit style:** `feat(vps-maps): summary`
> **Design:** [ADR 0018](../../adr/0018-place-network-and-visual-localization.md) decisions 3, 9 and 10;
> [OpenVPS pilot](../../pipelines/openvps.md) stage 4 and its deletion test
> **Dependencies:** None to build. A deletion's worker step is 0001's `DELETE /maps/:rev`; until 0001 lands, that step
> reports `unconfigured`. 0002 and 0003 write the records defined here, through the writers defined here.

## Goal

Keep a Place's visual maps as immutable `VpsMapRevision` records on the Place. Only the Place's owner may activate, revoke
or delete one, and a new frame generation makes every revision of the old one stale. A deletion removes the map wherever
it lives: its files and derived features, its queued jobs, and the copy loaded on the worker.

## Non-goals

- Do not build, register or localize a map (0002, 0003, 0005). Add no job type.
- Do not ask a token of any other `/projects`, `/scans` or `/sessions` route. Wave 20's owner decision 4 stays open.
- No editor control (see the open questions), no copy of the maps into the world file, no cleanup job for stale maps.

## Pinned conventions

- **ADR 0001** ([reuse](../../adr/0001-reuse-existing-domain-model.md)). `Project` gains `vpsMaps` and `vpsMapsVersion`,
  as it gained `georeference` and `georefVersion`. The routes copy `registerGeoreferenceRoutes` and
  `applyGeoreferenceWrite` (`server/world/georef_routes.ts`, `georef_write.ts`). The owner check uses world member
  tokens and `activeMemberForToken` through main.ts's `worldAccess`. Deletion follows `server/scan_job_guard.ts` and the
  `RemoveSessionCopies` hook (`server/session_deletion.ts`). Searched first: no map, revision or VPS record exists in
  `src/` or `server/`. New: one record type and one route family, both in ADR 0018. No setting, job type, queue or token.
- **Server-owned.** Only the writers in `server/vps/vps_map_write.ts` change `vpsMaps`: the jobs of 0002 and 0003, the
  owner routes, the frame write and the deletions all call them. `placeFromBody` (`server/wp-a-projects.ts`) carries both
  fields over and ignores the body's. The phone's `keepNewerFromServer` (`src/project/project-store.ts`) does the same
  while the stored version is higher. Both treat `georeference` this way, and 0007 treats `placeLinks` this way.
  `GET /projects` and `GET /projects/:id` return `vpsMaps` as stored, as they return `georeference`. It holds no image,
  feature, file path or Earth coordinate. This settles 0003's risk.
- **The version.** `vpsMapsVersion` counts every accepted write to `vpsMaps`. Absent reads as 0 (`placeVpsMapsVersion`,
  like `placeGeorefVersion`). An owner write names the version it read.
- **Statuses.** 0002 adds a revision as `building`, with `fit` and `coverage` null. 0003 stores both, and sets
  `qualified` only when its evaluation passed; otherwise the revision stays `building` for a later `vps-map-register`
  (0003's Q3, settled here). The owner activates a `qualified` revision that `isCurrentRevision` says is current; a Place
  has at most one `active` one, so the previous one returns to `qualified`. The owner revokes any status but `revoked`,
  setting `revokedAt`. The frame write turns `building`, `qualified` and `active` into `stale`. `stale` and `revoked` are
  final, because a frame id is never reused (`frame-id-reused`, `decideReplacement`).
- **Stale in the same step.** `applySpatialFrameWrite` calls `markStaleVpsMaps(place)` after storing the frame, in the
  same `mutateProjects` step, so no read sees the new frame beside an `active` revision of the old one. It is the only
  writer that replaces a frame a Place holds. `placeFromBody` and `giveFrame` (`server/place_moves.ts`) store a frame only
  on a Place that has none, so that Place has no current revision. The frame route's answer does not change.
- **Owner token, exactly.** These are the first `/projects` routes that ask for a member token, on every install.
  1. The route finds the Place in the registry (404), then loads its world with `loadProjectWorld(projectId)` (slug
     `project-<projectId>`), the world `GET /projects/:id/world` reads.
  2. It calls `worldAccess(c, world, 'owner', { requireToken: true })`. The new option makes it call `worldRoleDenial`
     with `strict: true` whatever `WORLD_STRICT_AUTH` says; no other route passes it. No member token is 401, on an open
     install too; a token that is neither a member nor a session is 403, and so is a lower role's.
  3. `worldRequestTokens` reads `?token=`, then Bearer (the editor sends its token as `?token=` and leaves the header to a
     native shell's session, `src/shared/access-token.ts`). `activeMemberForToken` decides what counts: no `revokedAt`,
     `expiresAt` not passed. A Companion session is never an owner token. With sign-in on, the `/projects` session guard
     runs first, so the request needs a session as well. 0007's two owner checks can use the same option.
  4. `GET /projects/:id/vps-maps` asks for no token, like `GET /projects/:id`.
- **Ids and files.** 0002 mints `revisionId` as `vpsrev-` plus its job id without the `job-` prefix (0002's Q3, settled
  here). The id is also the worker's `:rev`. A revision's files live at `vpsMapDirPath(mediaDir, projectId, revisionId)`,
  which is `<Place data directory>/vps-maps/<revisionId>/`, and in 0002's `vps-maps/.<revisionId>.partial/` while it
  downloads. That reads "beside the Place's world" as the Place's own data directory, which `removePlaceMedia`
  (`server/place_deletion.ts`) already removes with the Place (0002's Q1, settled here).
- **The jobs' contract (0002, 0003).** Add a revision only while the Place's frame has an id. That id becomes `frameId`.
  A Place holds at most `MAX_VPS_MAPS_PER_PLACE`. Jobs go in the Place's own world with `payload.revisionId`. A writer
  answers `gone` for a revision that is absent, `revoked` or `stale`, and the job then completes as `skipped`. A failed
  build calls `deleteVpsMapRevision` with its own `jobId`, so it leaves nothing (0002's Q2).
- **Delete, in this order** (`deleteVpsMapRevision`). Nothing is reported done that is not.
  1. Under `mutateProjects`: check the version, set `revoked` and `revokedAt`, and raise the version. Queries stop here.
  2. Under the Place's world lock: if a job naming the revision is `processing`, other than `ownJobId`, answer 409 with
     its id and type, and leave the revision revoked. Otherwise take its `queued` jobs out of `world.jobs`. The deletion
     writes its flag before it reads the job's, as `scan_job_guard.ts` does, so a job that starts in between skips.
  3. `removeMap(revisionId)`: 0001's `DELETE /maps/:rev` stops a build, unloads the map and removes the worker's folder.
     0001's client names only 0002, 0003 and 0005 as callers, so it gains this call.
  4. Both directories, recursively; one already gone counts as removed.
  5. Under `mutateProjects`: the record goes. A failure at 3 or 4 is a 500 that keeps the revoked record, so the same
     request finishes the job. An already `revoked` revision is deleted whatever version is named: a retry is one write.
- **Retention.** A map is camera-derived (decision 10), so it goes when its frames go. `removeSessionDataElsewhere`
  (`server/main.ts`) runs on every removal of a session: `DELETE /scans/:filename`, `?confirm=delete-all`,
  `DELETE /sessions/:id` and the retention purge. It calls `deleteVpsMapsOfSession(sessionId)`, which deletes every
  revision whose `sources` name the session, without a version, and throws while a job runs on one, keeping the
  session. `DELETE /projects/:id` and the merge call `releaseVpsMapsOfPlace(place)` in their registry step, before
  `removePlaceMedia`: it takes out the queued jobs, refuses while one runs, and removes each map from the worker.
- **Covered code.** `server/main.ts` and `server/wp-a-projects.ts` are in the `world-hand-over` entry. No rule of its
  `frameModel` changes, so its spec is not edited, and `npm run spec:world` must pass. 0006's entry covers
  `src/world/vps-maps.ts` once 0006 lands.

## Before implementation

- ADR 0018 decisions 3, 9 and 10; the pilot's stage 4; 0001's routes and client; what 0002 and 0003 write.
- The georeference route pair and `tests/unit/server/georef_route.test.ts`; `placeFromBody`, `applySpatialFrameWrite`
  and `server/place_frames.ts`; `server/world/world_access.ts`; in `server/main.ts`, `worldAccess`, `loadProjectWorld`,
  `removeSessionDataElsewhere`, the delete and merge routes; README, "Strict world authorisation";
  `server/scan_job_guard.ts`, `server/scan_world_side.ts`, `server/keyframe_retention.ts`.

## Open questions & answers

- Q: 0001's worker client does not exist yet. What does a deletion call? — A (2026-11-30): `server/vps/vps_map_deletion.ts`
  defines `VpsWorkerMaps` and `UNCONFIGURED_VPS_WORKER`, which answers `unconfigured`, and `server/main.ts` injects it.
  0001 hands its client in at that one place; no setting was added here.
- Q: Who holds a Place's owner token? — OPEN. Nothing hands one out: the share menu offers viewer, commenter and editor
  links (`src/viewer/share-menu.ts`); `GET /worlds/:slug/share` gives the owner link only to a caller that holds it
  (`shareableRoles`); a sign-in hands out none: it ends in the editor with no token in the address. As built, only someone
  who reads `worlds/project-<id>.json` on the server can use these routes. It does not block building them.
- Q: Does the owner token protect the maps? — OPEN. It protects activation only. Tokenless routes still stale maps
  (`PUT /projects/:id/spatial-frame`) and delete them, as retention requires (`DELETE /scans/:filename`,
  `DELETE /sessions/:id`, `DELETE /projects/:id`, the merge). This is wave 20's owner decision 4.
- Q: Can a leaked owner token be replaced? — OPEN. No route sets `revokedAt` or `expiresAt` (ADR 0018 fact 7).
- Q: Which ticket gives the owner buttons to activate, revoke or delete? — OPEN. 0009 leaves those actions to 0004, and
  this ticket ships the routes only.
- Q: 0003's schema writes `mapToPlace` as a `Sim3` with a row-major copy, has no held-out heading, and uses tuples for
  coverage. — OPEN, for 0003 to adopt the shapes below. `src/world/types.ts` cannot import the server's `Sim3`. 0007's
  links are column-major `number[16]`. Decision 3 asks for the held-out error in metres and degrees. 0003 adds its other
  fields (uncertainties, `fittedAt`, `evaluation`) beside these.
- Q: One active revision per Place? — A (proposed by this ticket, owner to confirm): yes. Two active maps of one Place
  would make every query ambiguous under decision 6.
- Q: When Places merge, do the merged-away Place's revisions move to the target if the frames agree? — A (proposed): no.
- Q: A source scan moved to another Place leaves its map on the old one. That Place's scanner token then localizes
  against images now filed elsewhere. — OPEN.

## Files impacted

- New: `src/world/vps-maps.ts`, `server/vps/vps_map_write.ts`, `server/vps/vps_map_deletion.ts`,
  `server/vps/vps_map_routes.ts`, `tests/unit/server/vps_maps.test.ts`, `tests/unit/server/vps_map_deletion.test.ts`,
  `tests/unit/server/vps_map_routes.test.ts`.
- Changed: `src/world/types.ts`, `server/wp-a-projects.ts` (and its header), `src/project/project-store.ts`,
  `tests/unit/node/wp-s0-mirror-guard.test.ts`, `server/main.ts`, `server/vps/vps_worker.ts` (0001's: `removeMap`),
  `README.md`, `docs/architecture.md`, `docs/operations/PRIVACY.md` (sections 4 and 5), `docs/pipelines/openvps.md`
  (stage 4), `docs/factory/atlas.html` (the `Project` row's 0004 badge, on landing).

## Schema required

```ts
// src/world/types.ts. Project gains vpsMaps?: VpsMapRevision[] (oldest first) and vpsMapsVersion?: number (absent = 0).
export type VpsMapStatus = 'building' | 'qualified' | 'active' | 'stale' | 'revoked'
/** One source session, by the keys `ReferenceCacheManifest` uses (server/register/sfm_workspace.ts). */
export interface VpsMapSource { scanId: string; sessionId: string; epoch: number; frameFingerprint: string }
export interface VpsMapBuild {             // what 0002 writes from 0001's health and build.json
  upstream: { openvps: string; hloc: string }; patches: string[]; jobId: string
  features: string; matcher: string; retrieval: string | null; pairs: string
  preprocessing: { features: Record<string, unknown>; retrieval: Record<string, unknown> | null } | null
  counts: { images: number; registered: number; points3D: number } | null
  files: Array<{ name: string; bytes: number; sha256: string }>   // 0001's MapFileName; [] until built
}
export interface VpsMapFit {               // 0003 adds its other fields beside these
  mapToPlace: number[]                     // 16, column-major Sim(3), map frame -> Place frame (sim3ToColumnMajor)
  scale: number                            // Place metres per map unit
  residualM: number; correspondenceCount: number                     // RMS over the fitted camera centres
  heldOutResidualM: number; heldOutHeadingDeg: number; heldOutCount: number   // RMS over the held-out cameras
}
export interface VpsMapCoverage { min: Vec3; max: Vec3; areaIds: string[] }   // Place frame, metres
export interface VpsMapRevision {
  revisionId: string; projectId: string
  frameId: string                          // the Place frame generation it is fitted in; never null
  sources: VpsMapSource[]; build: VpsMapBuild
  fit: VpsMapFit | null; coverage: VpsMapCoverage | null              // null until 0003
  status: VpsMapStatus
  createdAt: string; revokedAt?: string    // ISO; revokedAt exactly when status is 'revoked'
}
// src/world/vps-maps.ts (browser-safe, ADR 0002)
export const VPS_REVISION_ID_RE = /^vpsrev-[A-Za-z0-9-]{1,80}$/   // inside 0001's :rev pattern
export const MAX_VPS_MAPS_PER_PLACE = 20                          // adopted, not measured (ADR 0005 rule 5)
export function placeVpsMapsVersion(place: Pick<Project, 'vpsMapsVersion'>): number
export function isCurrentRevision(place: Pick<Project, 'spatialFrame'>, revision: Pick<VpsMapRevision, 'frameId'>): boolean
export function answeringRevision(place: Project): VpsMapRevision | null   // the active one, when current
export function markStaleVpsMaps(place: Project): number                  // how many; raises the version when > 0
// server/vps/vps_map_write.ts. Each runs inside mutateProjects and returns { result, save }:
//   addVpsMapRevision(projects, projectId, revision, now)               'added' | 'exists' | 'limit' | 'gone'
//   updateVpsMapRevision(projects, projectId, revisionId, change, now)  'updated' | 'gone'; only while `building`;
//     change: { build?; fit?; coverage?; qualify?: true }, and qualify needs fit, coverage and a current frame
//   applyVpsMapStatusWrite(projects, projectId, revisionId, body, now)  the PUT's answers below
// server/vps/vps_map_deletion.ts
export interface VpsWorkerMaps { removeMap(mapId: string): Promise<'removed' | 'absent' | 'unconfigured'> }  // throws
//   deleteVpsMapRevision(deps, projectId, revisionId, { expectedVersion: number | null; ownJobId?: string })
//   deleteVpsMapsOfSession(deps, sessionId); releaseVpsMapsOfPlace(deps, place); vpsMapDirPath(mediaDir, id, rev)
```

Write routes check, in order: the id's format (400), the Place (404), the owner token (401/403), the body (413/400).

```
GET    /projects/:id/vps-maps                      200 { vpsMapsVersion, vpsMaps } | 404
PUT    /projects/:id/vps-maps/:revisionId/status   { status: 'active' | 'revoked', expectedVersion }
       200 { vpsMapsVersion, revision[, unchanged: true] } | 409 { error, current: { vpsMaps, vpsMapsVersion } }
       409 { error, code: 'not-qualified' | 'stale' | 'revoked', current } | 400 | 401 | 403 | 404 | 413
DELETE /projects/:id/vps-maps/:revisionId?expectedVersion=<n>
       200 { vpsMapsVersion, removed: { revisionId, jobsCancelled, worker, files } } | 409 { error, current }
       409 { error, code: 'job-running', jobs: [{ jobId, type }] } | 500 (kept, revoked) | 400 | 401 | 403 | 404
```

## Definition of Done

- [x] The type, the writers, the three routes, the stale marking, the three deletion entry points and both carry-overs.
- [x] Each write route refuses a missing, wrong, revoked or expired owner token: on an open install, with
  `WORLD_STRICT_AUTH=1`, and with sign-in on.
- [x] README, `docs/architecture.md` and PRIVACY.md say which `/projects` routes ask for a token, where maps are kept,
  and what removes them.

## Tests

- [x] `vps_maps.test.ts`: every answer of the three writers, the replay rule and the single active revision;
  `markStaleVpsMaps` on a new generation and not within one (photos added); `placeFromBody` keeping both fields.
- [x] `vps_map_deletion.test.ts`, on real temp directories, **the pilot's deletion test**: files, features and partial
  folder gone, queued jobs out of the world, the stub worker asked, the record gone. A running job gives 409 with the
  map revoked; `ownJobId` lets a job delete its own. A worker failure gives 500 with the record kept, and a retry
  finishes. The session hook deletes the maps naming the session and throws while a job runs; the retention purge's
  `deleteSessionDirectories` reaches it. `releaseVpsMapsOfPlace` takes out the jobs and calls the worker.
- [x] `vps_map_routes.test.ts`, the real server (`tests/unit/server/server_core_harness.ts`, tokens from the world
  file): the owner token as `?token=` and as Bearer; no token 401 on an open install; editor, viewer and scanner tokens
  403, and a revoked or expired owner token too; with sign-in on, a session alone 401 and with the owner token 200; the
  409 and replay answers, staleness through the frame route, the whole-record PUT, a restart.
- [x] `wp-s0-mirror-guard.test.ts`: a stale copy cannot move `vpsMaps` back to a version the server has passed.

```
npm run typecheck:server && npx tsc --noEmit
node --test tests/unit/server/vps_maps.test.ts tests/unit/server/vps_map_deletion.test.ts tests/unit/server/vps_map_routes.test.ts
npm run test:server && npm run test:wave
npm run spec:install && npm run spec:world        # and 0006's check once it has landed
```

## Acceptance Criteria

- [x] Given an active revision, when the Place's frame is replaced by a new generation, then the same registry save shows
  it `stale`, and it cannot be activated again.
- [x] Given a revision with files, a queued job and a loaded map, when its owner deletes it, then no file, job, loaded map
  or record of it is left. The same holds when its source session is deleted or purged.
- [x] Given an open install, when a request with no token, or with an editor token, activates a revision, then it is
  refused and nothing changes.

## Risks / potential issues

- **Risk:** `releaseVpsMapsOfPlace` calls the worker inside the registry step. — **Mitigation:** 0001's client times
  out, and a timeout is the route's existing 500, which keeps the Place.
- **Risk:** locks taken in two orders deadlock. — **Mitigation:** session write queue, then registry, then world lock.
- **Risk:** `VPS_WORKER_URL` unset before a delete leaves the worker's copy. — **Mitigation:** the reply says
  `worker: 'unconfigured'`, and PRIVACY.md says so.

## Subtasks

1. [x] The types, `src/world/vps-maps.ts` and the writers; `placeFromBody`, `keepNewerFromServer`, `applySpatialFrameWrite`.
2. [x] `vps_map_routes.ts`, and the `requireToken` option of `worldAccess`.
3. [x] `vps_map_deletion.ts`, `removeMap` in 0001's client, and the three callers in `server/main.ts`.
4. [ ] The tests, `npm run spec:world`, the docs and the atlas.
