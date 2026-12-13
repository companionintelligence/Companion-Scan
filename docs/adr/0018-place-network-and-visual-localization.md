# 0018. Places join a Place network through measured Place links, and visual maps stay private revisions

- **Status:** Proposed
- **Date:** 2026-11-29
- **Related:** ADR 0001 (reuse: this extends `Project` the way `ProjectGeoreference` did, adds `WorldJob` types and
  reuses the registration, georeference and member-token code), ADR 0005 (rules 3 and 5: accuracy is claimed only
  from measurement, and adopted constants say so), ADR 0011 (a frame is replaced by a new generation; a link names the
  generations it joins), ADR 0015 (the scene axes and the one georeference per Place this builds on),
  `docs/pipelines/openvps.md` (the pilot whose stages this extends), `docs/product/PLACE_SCAN_DESIGN.md` ("Place
  Hierarchy": a building is one Place), wave `docs/factory/22-place-network/`, owner decisions of 2026-11-29 (house
  model, name, GPU, features).

## Context

The owner wants scans and visual maps of their Places merged and co-registered, so that a device that localizes
against any one map gets its pose in every linked frame and on the Earth. The request called the result a
constellation. Eight facts, each read in the code or the reviewed sources, shape the decision:

1. **The name is taken.** "Constellation" already means the return-visit check that fits three or more tapped points to
   a Place's stored points (WP-04b): `verifyConstellation` in `src/world/frame-fit.ts`, `src/ar/constellation-flow.ts`,
   and the stored value `ScanManifest.calibrationCheckedBy: 'constellation'`. A second meaning would repeat the two
   `ScanManifest` types that ADR 0001 records.
2. **One Place is one frame, and sessions already join it.** A session is placed by its calibration
   (`ScanCalibration.sessionToProject`). The `place-register` job proposes a correction by wall match
   (`server/register/scan_match.ts`, at most 1 m and 10°) or, with `PLACE_REGISTER_SFM=1`, by photo match
   (`server/register/place_register_sfm.ts`, pairs within 3 m and 60°). Both only refine a placement that exists.
3. **Nothing joins two Places.** `Project.parentProjectId` is containment only (`projectHierarchyError`,
   `server/main.ts`), Areas carry no pose, and each Place has its own world. The owner chose on 2026-11-29 that a
   building is one Place with Areas (`docs/product/PLACE_SCAN_DESIGN.md`, #333), which answers audit question Q1-6. A
   link between Places is still needed for another building, or for a part with its own share list or owner.
4. **Places meet only through the Earth, at metres.** A georeference's accuracy floor is 3.5 m typed or clicked, 10 m
   from phone GPS and compass, and 0.05 m surveyed (`ACCURACY_FLOORS`, `src/world/georef.ts`).
5. **There is no visual localization.** The repo's COLMAP setup is SIFT only, there is no HLOC code and no retrieval
   index, and the SfM reference cache (`ReferenceCacheManifest`, `server/register/sfm_workspace.ts`) is per session and
   thrown away when stale. `docs/pipelines/openvps.md` plans one OpenVPS map per Place.
6. **OpenVPS is a sound engine for one map and nothing more.** At the pinned `dd8df87`, MapLocalizer answers the OSCP
   GeoPose protocol for one map chosen by `X-OpenVPS-Map-Id`. It has no map registry, versions or links. It has no
   auth, it never sets `accuracy`, and it does not return its inlier count. A map with no anchor still answers a
   top-level GeoPose at 0°, 0°, 0 m. MapBuilder passes an uploaded file name to `bash -c` unquoted.
7. **The `/projects` routes ask for no token.** Strict world authorisation covers the `/worlds/<slug>` routes, and "the
   Place and scan routes never ask for one" (README, Strict world authorisation). Member records already carry
   `expiresAt` and `revokedAt`, which `activeMemberForToken` (`server/world/world_access.ts`) honours, but no route sets
   them.
8. **The standards cover the wire format, not the network.** OGC GeoPose Basic-Quaternion is a WGS-84 position with
   an ellipsoidal height and a rotation from local East-North-Up, with no accuracy or covariance field. SpatialDDS 1.8,
   a draft, models linked maps with `MapMeta` (a `graph_epoch` bumped on merges), `MapAlignment` (an SE(3) transform,
   a separate scale ratio, covariance, a method, evidence and revisions), `GeoAnchor` and `FrameTransform`.

## Decision

**1. The name is Place network (owner, 2026-11-29).** The set of co-registered Places and their visual maps is a
Place network. One measured transform between two Place frames is a Place link. "Constellation" keeps its WP-04b
meaning.

**2. Merge within a Place, link between Places.** The sessions of one building keep joining its one frame, as they do
now. A Place link joins frames that cannot be one: another building, a part with its own share list or owner, or
scans that never overlap the rest. Within one Place, nothing new is needed to join scans.

**3. A visual map is an immutable revision of one Place.** A `VpsMapRevision` record is kept on its Place, the way
`ProjectGeoreference` is. It holds:

- `revisionId` and `projectId`;
- `frameId`, the frame generation it was fitted in (ADR 0011);
- `sources`: per source session, `scanId`, `sessionId`, `epoch` and `frameFingerprint`, the keys the SfM reference
  cache already uses;
- `build`: upstream `openvps@dd8df87`, features, matcher, retrieval and preprocessing;
- `fit`: the Sim(3) into the Place frame, its scale, its residuals, and the held-out error in metres and degrees;
- `coverage`: bounds in the Place frame and the Areas covered;
- `status`: `building`, `qualified`, `active`, `stale` or `revoked`;
- `createdAt`, and `revokedAt` when revoked.

Only the server writes a revision: its jobs (decision 9) and an owner action that activates, revokes or deletes one. A
new frame generation marks every revision of the old one `stale`, as a hand-placed scan is flagged `placementStale`. A
changed source or calibration makes a new revision; nothing is edited in place.

The map's files (features, retrieval index, sparse model) live in the Place's own data folder,
`PROJECT_MEDIA_DIR/<projectId>/vps-maps/<revisionId>/`. Deleting the Place takes them, and they keep the retention of
camera frames.

- A revision's id is `vpsrev-` followed by the id of the job that built it.
- A failed build leaves no revision.
- A revision whose fit is refused, or that misses a pilot target, stays `building` and can be retried.
- One revision per Place is `active` at a time.
- The fit is stored as one column-major 4×4 matrix (map frame to Place frame), as a link's transform is, with the
  held-out error in metres and in degrees.

**4. A Place link is a reviewed record with evidence.** A `PlaceLink` holds:

- `linkId`;
- `from` and `to`, each a `projectId` and the `frameId` it was measured against;
- `transform`, from the `from` frame to the `to` frame, in Place-frame metres. Between two gravity-aligned metric
  frames it is a heading and a translation, and a scale away from 1 or a tilt away from level is a reason to refuse it.
- a `covariance`;
- the `method`: `cross-localized`, `shared-session`, `fiducial`, `hand` or `georeference`;
- the `evidence`: keyframe and observation ids, residuals and inlier counts;
- `status`: `proposed`, `accepted`, `stale` or `rejected`, with who accepted it and when;
- a `revision`.

The fields follow SpatialDDS 1.8's `MapAlignment` where they mean the same thing. A link is stored once, on its `from`
Place. It is written only through a compare-and-swap route in the pattern of `PUT /projects/:id/georeference`, and that
route requires an owner member token of both Places. A `place-link` job proposes links and a person accepts each one,
the way `place-register` proposes corrections; nothing is applied silently. A link goes `stale` when either Place's
frame gets a new generation. A link measured only from two georeferences is a prior, used to choose candidates, never
an accepted link.

A link also needs:

- **Frame ids.** Both Places must hold a frame with a `frameId`, which only two-point ground frames carry today.
- **Metric scans for four degrees of freedom.** Only `metric` scans make a frame count as metric for a link solved in
  four degrees; `estimated-metric` does not.
- **The second owner token in the body.** The second Place's owner token travels in the request body, since a URL
  carries one token and the `Authorization` header may hold the sign-in session.

**5. The network is solved, never stored as truth.** A pure module solves accepted, current links by robust least
squares. Between gravity-aligned metric frames it solves position and heading (four degrees of freedom), otherwise
seven. The Place with the smallest georeference accuracy floor is held fixed, and every other Place gets a transform to
it and an uncertainty. The module reports how well each loop closes, and turns the other Places' georeferences into
checks. The result is cached and recomputed when a link or a georeference changes. The module is browser-safe, so the
editor and the server share it.

- A component that mixes four- and seven-degree links is solved in seven.
- A georeference check passes within twice the combined uncertainty.
- A GeoPose comes only from a component solved in four degrees whose root has an ellipsoidal height and a georeference
  made against its current frame. `toGeoPoseBasicQuaternion` encodes a heading only, and writes a height of 0 when it
  has none, so its caller refuses rather than pass either on.

**6. One localization route, with a key and a rate limit.** `POST /api/vps/localize` on the Scan server, mounted only
with `VPS_LOCALIZE=1`, the way `AGENT_MCP=1` mounts `/api/mcp`.

- **Key.** Unlike the other `/projects` routes, it needs a member token of each Place it may answer in: the scanner
  role for the pilot, since a query sends camera images. Each token is rate-limited.
- **Candidates.** The Place named in the request, else the Place hint, else the coarse fix through `place_index.ts`.
  Only Places the token may read, and only their `active` revisions. At most three maps are tried.
- **Accept.** The answer needs the worker's inlier count and reprojection error, agreement over two or more frames in
  time, and no second map nearly as good. An ambiguous answer is refused, never guessed.
- **Answer.** The pose in the answering map's Place frame, and in every Place linked to it that the token may read. A
  GeoPose (Basic-Quaternion, `ellipsoidalHeightM`) only when the chain reaches a georeference with an ellipsoidal
  height. A covariance beside each pose. Provenance: the request id, camera timestamp, `revisionId`, `frameId`, and
  which map answered. The worker's top-level `geopose` is never read.
- **Privacy.** Query images stay in memory. Logs keep the revision, outcome and latency, without images or
  coordinates.
- **Refusals and order.**
  - A request that names no Place, gives no hint and has no coarse fix is a 400.
  - Linked answers come after the solve (wave ticket 0011). Until then, two matching maps of linked Places are refused
    as ambiguous.
  - A linked pose is given only in a Place whose scanner token the request carries.
- **Reads stay open.** `GET /projects` and `GET /projects/:id/vps-maps` stay as open as the other Place routes, as the
  georeference already is. Map and link records hold ids, transforms and bounds, never images or descriptors. Whether
  the `/projects` routes ask for a token at all is wave 20's open owner decision 4.

**7. The worker is private and pinned (owner, 2026-11-29: this PC's RTX 4080).** OpenVPS MapLocalizer and the HLOC
build scripts at `dd8df87` run as a worker reachable only from the Scan server, at `VPS_WORKER_URL`. MapBuilder's web
service, MapAligner and FusionAuth are not deployed. HLOC is pinned with it; ticket 0001 names the commit. A patch
list is kept beside the pin:

- return the inlier count and reprojection error;
- give an answer without an anchor no top-level GeoPose;
- reload a loaded map when its transform changes;
- unload and delete a map on request, which the pilot's deletion test needs;
- triangulate from Scan's prior, keeping its cameras, intrinsics and poses, instead of a fresh single-camera solve;
- keep the retrieval settings consistent when a map was built without retrieval pairs.

MapLocalizer has no auth. For the pilot, the worker listens only on this PC's loopback, and the Scan server it serves
runs on this PC too. Whether a Scan server elsewhere may reach it is the owner's decision, and needs a worker
credential first.

**8. Features are SuperPoint with LightGlue (owner, 2026-11-29).** LightGlue is Apache-2.0. SuperPoint's weights are
licensed for non-commercial research only, so a configured worker is not given to anyone else, and the choice is
revisited before any shared or commercial deployment. Each revision records its build, so revisions built with other
features (DISK, Apache-2.0) can sit beside these. Retrieval uses NetVLAD, the only working option at the pin, and its
weights need the same licence review.

**9. Jobs extend `WorldJob`.** Three new types:

- `vps-map-build` builds HLOC artifacts from Scan's own keyframes and sparse model (the pilot's formatted-prior
  adapter), never through MapBuilder's upload.
- `vps-map-register` fits the revision to the Place frame by Sim(3) (`server/register/sim3_chain.ts`,
  `umeyamaSimilarity`). It refuses a weak baseline, a reflection, mixed epochs or a poor held-out residual.
- `place-link` proposes links (decision 4).

Unconfigured, each one completes as `skipped` with a hint, like every other optional GPU tool.

**10. Privacy.** Feature maps and query images are camera-derived. Published work recovers recognisable images from
sparse points, from line clouds, and from the poses a localizer returns. So maps never leave the owner's storage, and
deletion removes files, derived features, queued work and loaded maps (the pilot's deletion test). A home is never
registered in public discovery (OSCP Spatial Service Discovery). An H3 cell is computed only for a Place its owner
marks public. Agents get positions in a Place frame, or in its scene axes for a georeferenced Place (ADR 0015). They
never get a GeoPose, a latitude or a longitude; the agent MCP endpoint already leaves the georeference out of every
answer.

**11. Interchange.** Poses leave as GeoPose Basic-Quaternion with an ellipsoidal height and a covariance beside them.
Records borrow SpatialDDS 1.8's field names where the meaning matches, so a bridge stays cheap.

## What this reuses (ADR 0001)

- **Places:** `Project` gains `vpsMaps` and `placeLinks`, written only through compare-and-swap routes with their own
  versions, as `georeference` and `georefVersion` are. Frame generations (`frameId`, `frameHistory`) and
  `placementStale`-style staleness come from ADR 0011.
- **Registration:** the reference cache keys (`sfm_workspace.ts`), `sim3_chain.ts`, `umeyamaSimilarity`
  (`server/splat/splat_align.ts`), the proposal flow and card (`src/world/register-proposal.ts`), and the stitch tools'
  "Match to neighbour" hook (`setNeighbourMatch`), which holds one source and since G22 holds the server's two-scan
  match (`src/viewer/neighbour-match.ts`). Through that hook, a scan calibrated in a linked Place's
  frame is placed through a four-degree link.
- **The Earth:** `ACCURACY_FLOORS`, `ellipsoidalHeightM`, `toGeoPoseBasicQuaternion` (`src/world/georef.ts`) and
  `src/world/enu.ts`.
- **Candidates:** `scansNear` and `clusterScansByProximity` (`server/gis/place_index.ts`), which nothing calls yet.
- **Access:** world member tokens and `activeMemberForToken`, with the `expiresAt` and `revokedAt` it already honours.
- **New, after searching for an existing one:**
  - two record types on `Project`: `VpsMapRevision` and `PlaceLink`;
  - three job types: `vps-map-build`, `vps-map-register` and `place-link`;
  - one route family: `/projects/:id/vps-maps`, `/projects/:id/place-links`, and `POST /api/vps/localize`;
  - two settings: `VPS_LOCALIZE` and `VPS_WORKER_URL`;
  - one connection: the private worker.

  No second job queue, token type or Place type.

## Consequences

- **Easier:**
  - A phone or headset localizes once and gets a pose in every linked Place.
  - Compass, the Quest app, the editor and agents share frames.
  - A map can be revoked or rebuilt on its own.
  - Every link carries the evidence for a person to judge it.
- **Harder:**
  - A second runtime to operate: a Python and CUDA worker.
  - GPU memory for each resident map.
  - Storage for every revision.
  - A licence that fences the configured worker.
  - Owner tokens of both Places to write a link, and an owner token to manage maps. Nothing hands an owner link out
    today: the Share menu offers view, comment and edit links, and a Companion session never counts as an owner
    token. How an owner gets one is the owner's decision, and the routes can't be used until it is made.
  - Routes that ask for no token can still make every map stale (`PUT /projects/:id/spatial-frame`) or delete maps
    (the scan, session and Place deletions). That is the same open decision, wave 20's owner decision 4.
- **Follow-up work:**
  - wave 22 (`docs/factory/22-place-network/`);
  - a Quint spec entry for link staleness: no answer passes through a stale link;
  - ADRs 0011 and 0015 accepted;
  - making `isInPlaceFrame` and `inPlaceFrame` agree.
- **Adopted, not measured (ADR 0005 rule 5):** the three-map candidate limit, the pilot's acceptance targets (at least
  80% of 30 held-out queries, zero wrong-room, P90 within 0.5 m and 10°, P95 within 3 s), and the 0.5 m and 10° loop
  check.
- **Revisit:**
  - if the pilot accepts a wrong room;
  - if four degrees of freedom do not hold between real devices' frames;
  - if the SuperPoint licence meets a deployment it does not allow.
