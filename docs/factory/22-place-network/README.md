# Wave 22 — Place network

> **Visual localization.** For a private visual map, use [the worker setup](../../../subsystems/vps-worker/README.md). Verify [map access](../../../tests/unit/server/vps_map_routes.test.ts) and [revision deletion](../../../tests/unit/server/vps_map_deletion.test.ts) separately.

Planned on 2026-11-29 from the owner's review of OpenVPS and linked maps ("constellations"), and from
[ADR 0018](../../adr/0018-place-network-and-visual-localization.md). It takes the
[OpenVPS pilot](../../pipelines/openvps.md) from one map per Place to a Place network:

- a private visual map per Place;
- measured links between Places that cannot share a frame;
- one solve onto the Earth;
- one localization route that answers in every linked frame.

**Decisions it starts from (owner, 2026-11-29):**

- **House model.** A building is one Place with Areas ([PLACE_SCAN_DESIGN.md](../../product/PLACE_SCAN_DESIGN.md), Place
  Hierarchy, #333). Place links are only for frames that cannot be one: another building, a part with its own share
  list or owner, or scans that never overlap.
- **Name.** Place network and Place link. "Constellation" keeps its WP-04b meaning, the return-visit check.
- **Worker.** OpenVPS MapLocalizer and the HLOC build scripts at `dd8df87`, private, on this PC's RTX 4080 laptop GPU
  for the pilot. MapBuilder's web service, MapAligner and FusionAuth are not deployed.
- **Features.** SuperPoint with LightGlue, and NetVLAD for retrieval. SuperPoint's weights are for non-commercial
  research only, so a configured worker is not handed to anyone else. The choice is revisited before any shared
  deployment.

## Tickets

| # | Ticket | Carries out | Depends on | Status |
|---|---|---|---|---|
| 0001 | [Private VPS worker](0001-private-vps-worker.md) | pilot stage 2, the worker | the GPU and approved downloads | done; the Scan server was checked outside its container |
| 0002 | [`vps-map-build` job](0002-vps-map-build-job.md) | pilot stage 2, Scan's half | 0001, 0004 | planned |
| 0003 | [`vps-map-register` job](0003-vps-map-register-job.md) | pilot stage 3 | 0001, 0002, 0004 | planned |
| 0004 | [Map revisions and their routes](0004-vps-map-revisions.md) | pilot stage 4 | none to build | done |
| 0005 | [Localize route](0005-localize-route.md) | ADR 0018 decision 6 | 0001, 0003, 0004 | planned |
| 0006 | [Quint spec: link staleness](0006-place-link-staleness-spec.md) | the spec before the link code | none | done |
| 0007 | [Place links](0007-place-links.md) | ADR 0018 decision 4 | 0001, 0003, 0004, 0006 | planned |
| 0008 | [Network solve](0008-network-solve.md) | ADR 0018 decision 5, pilot stage 5 | 0006, 0007 | planned |
| 0009 | [Editor network view](0009-editor-network-view.md) | the editor's part, revision buttons included | 0004, 0007, 0008 | planned |
| 0010 | [Agent MCP: linked Places](0010-agent-mcp-linked-places.md) | the agents' part | 0007, 0008, and #334 and #335 | planned |
| 0011 | [Linked localize answers](0011-linked-localize-answers.md) | answers in every linked Place | 0005, 0006, 0007, 0008 | planned |

Each ticket's header gives its dependencies in full. 0001, 0004 and 0006 depend on no other ticket and can start at
once. 0001 needs the RTX 4080, and downloads the owner approves first: container images, and the SuperPoint, LightGlue
and NetVLAD weights.

**Names the tickets share.** A later ticket uses these and does not define its own:

- `server/vps/vps_worker.ts`: the worker client, its skip contract and `DELETE /maps/:rev` (0001);
- `server/vps/vps_accept.ts`: `acceptAnswer` and the one worker query (0003);
- `VpsMapRevision`, `VpsMapFit` and `answeringRevision` (0004);
- `server/vps/localize_answer.ts` (0005), and `linkedPoses` added to it (0011);
- `spec/quint/placeLinks.qnt` and `npm run spec:links` (0006);
- `PlaceLink`, `effectivePlaceLinkStatus` and `markPlaceLinksStale` (0007);
- `src/world/place-network.ts`, with `placeNetworkFor`, `relativePlacePose` and `placeGeoPose` (0008).

## Gates

Each comes from ADR 0018 or the pilot. A later ticket does not start until the gate before it passes.

| After | Gate |
|---|---|
| 0003 | The pilot's acceptance targets: at least 80% of 30 or more held-out queries accepted, zero wrong-room, P90 within 0.5 m and 10°, P95 within 3 s on a warm worker. |
| 0004 | The pilot's deletion test: revoking, purging or a new frame generation stops queries at once, and deleting removes files, derived features, queued work and loaded maps. |
| 0005 | No wrong-map answer in a query set that includes look-alike rooms, and P95 within 3 s. |
| 0007 and 0008 | Every loop closes within 0.5 m and 10°, and independent checkpoints agree across two linked Places. |
| 0008 | The pilot's stage 5 survey check: axes, heights and bearing agree with surveyed outdoor points. |
| 0011 | The pilot's wrong-room queries run again on a linked pair, with no wrong-room answer. |
| 0009 and 0010 | Their own tests, and a device check for each client that sends queries. |

All the targets are adopted, not measured (ADR 0005 rule 5). Device data replaces them.

## How it was drafted

Three readers drafted 0001 to 0010 in parallel against ADR 0018, each reading the code it cites. Reconciling them
changed four things:

- 0003's map fit now uses 0004's shape: one column-major matrix, and a held-out error in metres and degrees.
- 0011 was added: no ticket wired the solve's linked answers into the localize route.
- 0009 gained the activate, revoke and delete buttons: no ticket built them.
- ADR 0018 took in what the readers found in the code. Only two-point frames have ids. Map files belong in the Place's
  own data folder. The worker's patch list needed a map delete and triangulation from Scan's prior. And the GeoPose
  export encodes a heading only and fills in a height of 0.

## Outside this repo

- **Companion Compass:** localize one landmark against the route (its build order step 4), then join a room by invite
  on a shared Place frame (step 5).
- **The Quest app:** send camera frames with their intrinsics to the route, on Quest 3 first.
- **CI-Agent-Sync:** the agent skill that teaches the Place tools.

## Atlas

This wave's atlas pass, as planned:

- a wave card;
- a new entry, "Visual positioning (OpenVPS pilot)", which the atlas did not have, with a planned diff (0001 to 0011);
- a planned diff on "Place registration check (place-register)": a link between Places, proposed on the same card
  (0007);
- a planned diff on "Place index": the localize route is its first caller (0005);
- a planned diff on the `Project` row: `vpsMaps` and `placeLinks` (0004, 0007).

## Verification available on this machine

- Type-checks, the node and server unit suites, and Quint for 0006 (set `QUINT_HOME` per shell).
- The RTX 4080 for the worker, once the owner approves its downloads.
- No device has sent a query yet.

## Decisions for the owner

1. **The worker's downloads**, listed with their names, sources and sizes when 0001 starts.
2. **Where the pilot's Scan server runs.** On this PC is recommended: the worker then listens on loopback only.
   Anywhere else needs a worker credential first, since MapLocalizer has no auth.
3. **How an owner gets a Place's owner token.** Nothing hands one out today: the Share menu offers view, comment and edit
   links. 0004's and 0007's write routes, and 0009's buttons, cannot be used until this is settled.
4. **The consent words** for map building, for query images, and for sending stored keyframes to the worker to measure
   a link (0007). The pilot requires a separate opt-in for each, beyond the capture consent.
5. **Whether the Places tab ships on** (`VITE_ENABLE_PLACE_COMPOSER`). Until it does, the network view is hidden and
   the World tab keeps the link cards.
6. **Accepting ADRs 0011 and 0015**, which are still Proposed, before 0007 lands.
7. **Whether the `/projects` routes ask for a token** (wave 20, owner decision 4). Routes that ask for none can make
   every map stale or delete maps.
