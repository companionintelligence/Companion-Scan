# Ask about a scanned room

Use the [agent setup guide](AGENT_MCP.md) to connect an agent to one Place. Spatial queries are read-only. A facts-only grant hides these tools because local coordinates, room dimensions and routes can reveal the layout of a home. The camera-photo permission is separate. Spatial answers never contain image bytes.

## First conversation

1. Ask “Which rooms have measured boundaries, and which visits still need alignment?” Have the agent call `list_places` and `get_spatial_map`. It should follow `nextOffset` until null, keeping the same Place, frame and options on each page.
2. Ask “Show the chairs and the desk in the study. Which chair is closest to the desk?” Choose an object ID when two labels match. Ask for the distance, units, supporting scan and capture date.
3. Ask “Would a 1.2 by 0.6 by 1.5 metre shelf fit upright with 10 cm clearance? Check the door separately.” Verify the actual opening, turns and usable space before buying anything.
4. If the agent has only photo labels, ask “Which chair sightings have enough views to review a 3D position?” Set `includeCandidates` on `get_spatial_map`. Open the cited frames in the signed-in editor and compare them before adding anything to the inventory.

## Check a rescan

With a spot marked in the scanner, try “Did we get the marked spot?” or “Do I still need another angle?” The answer starts with the guide’s next step. If the camera pose is stale or the tracking frame changed, address that first. Two photos can show the same area while a piece of furniture still blocks the wall.

Ask “Did I get the wall beside the second door?” During capture, Ask can report the scanner’s tracking segment, pose age and acknowledged photos at question time. The selected patch can have two views while its depth is still uncertain. Check the photo number on the guide and confirm that the marker actually points at the named wall. If tracking changed, realign first. Older clients can omit these diagnostics. See the [live and saved Ask tests](../../tests/unit/server/scene_agent_routes.test.ts) and [client compatibility checks](../../tests/unit/node/scene_client.test.ts).

For a saved walk, use the Place key and scan ID from `describe_place` with `scene_brief`. Read `capture` and `readiness.unverifiedEdges`. The receipt time is the last server upload among retained photos. A retry can arrive later than a newer capture. A missing timestamp stays unknown. If the photo and floor epochs disagree, check the floor marks before comparing visits. A receipt cannot verify a particular target. The [MCP tests](../../tests/unit/server/agent_mcp_server.test.ts) check the one-walk scope and access revalidation.

## Rehearse with recorded odometry

The [offline reader](../../scripts/replay-telemetry.ts) accepts a timestamp-only JSONL export on standard input. Replay the [synthetic walk](../../tests/fixtures/recorded-telemetry.jsonl) under Node’s permission model from the repo root.

```sh
node --permission --allow-fs-read='*' scripts/replay-telemetry.ts < tests/fixtures/recorded-telemetry.jsonl
node --test tests/unit/server/recorded_telemetry.test.ts
```

Prepare one recording per walk. Use integer milliseconds from a common monotonic origin. For a ROS recording, export only the following fields in receipt order. Omit topic names, images, coordinates, commands and raw messages.

| Record | Fields and meaning |
| --- | --- |
| Every record | `kind`, `atMs` (receipt time), `epoch` (tracking segment) |
| `start` | First row at zero with `cameraFreshMs` from 1 to 10000 and `receipts` true only for an export including successful Scan upload acknowledgements |
| `odom`, `camera` | `stampMs` for source time. Camera also needs a monotonically increasing integer `frame` within the segment |
| `ack` | `frame` of a recorded camera sample in this segment |
| `disconnect`, `reset` | Freeze the last observation on disconnect. Resume only with an explicit reset to a higher epoch |
| `check` | Emit an observation at this time. Include at least one per export |

The [reader tests](../../tests/unit/server/recorded_telemetry.test.ts) cover stale streams, late packets, duplicate acknowledgements, changed frames, disconnect and rejection of unknown fields. A camera message cannot prove an upload or visible surface. Results stay on stdout. This path has no ROS connection, bag decoder, motion control or server write.

## Trace one object across visits

With an object ID, the [object history test](../../tests/unit/server/agent_mcp_server.test.ts) checks that the timeline counts all visible matching scans across pages. It includes the oldest and newest capture time, distinct filed Areas, known device families and the number of scans with unknown devices. The same date, Area and device filters apply to both the timeline and the evidence rows. Two scans can come from one visit. A second device does not prove an object moved.

Ask “Where did I last see the desk lamp, and did both the Quest and phone see it?” Use `list_objects` or `find_object` to choose an ID. Call `object_history` with that `objectId` and the same `place`. Rows include the recording date, Area, scan and observation, plus the device family and score when available. A missing family stays unknown. Limit the search with `area`, `deviceFamily`, `since` (inclusive) or `until` (exclusive). Dates without times begin at midnight UTC. Continue with the same filters, the returned `revision` and `nextOffset` as `offset`. Restart if the observations change.

Run Understand to preserve identities. Results marked temporary may change on the next match. Two sightings with the same label can refer to different things. Use `compare_visits` for displacement within a verified frame. A gap in the history gives no evidence of removal. See the [MCP protocol tests](../../tests/unit/server/agent_mcp_server.test.ts) for two-device selection, date boundaries, share restrictions and pagination.

## Find what was nearby

In the saved editor, try “Where did I leave my drill?” then “What was within 1 metre of it?” Ask Companion uses the latest unambiguous sighting in your selection. It looks for measured points in the **same scan**, within two metres by default, and returns up to three named neighbours with distances. This lookup runs on the Scan server without sending coordinates or history to a model. A dated sighting does not establish the object's current location.

For a spatial MCP grant, get the Thing ID from `list_objects` and the reference scan ID from `object_history`. To search around that precise sighting, call `object_history` again. Substitute the IDs you received for these example values.

```json
{
  "place": "home",
  "near": { "objectId": "drill-id", "scan": "first-workshop-walk", "radiusM": 1.5 },
  "since": "2026-11-01", "until": "2026-12-01", "limit": 10
}
```

The server excludes the reference Thing. An optional top-level `objectId` restricts results to one *other* Thing. Time, Area and device filters apply to results. The radius includes its boundary. Distances are straight lines between measured points in 3D and can cross walls. Cross-visit results require the same filed Area, a shared calibration frame ID and independent walks. Without those frame details the lookup stays within the reference scan. Hidden, ambiguous, superseded, manually repositioned or unverified sightings cannot supply distances. An empty result only describes the available evidence.

## Compare visits in 3D

1. Open a room in the web editor and choose **Scans → Compare visits**. Use a link with editor access and show at least two dated walks. If a view filter hides one, switch **Show** to all scans.
2. Choose the earlier and later visits and select **Compare**. Verify both walks use the same measured coordinate system. Check alignment manually if a scan predates recorded frame IDs. Run **Understand** if the new walk still needs object matching.
3. Choose **Earlier** or **Later** under an object to select and frame that exact sighting. Position differences of at least 15 cm appear first. Distance is measured between observed positions and includes alignment error. A one-sided sighting may reflect camera coverage. **Check match** calls for manual review.

The editor calls `POST /worlds/:slug/visit-comparison` with `earlierScan` and `laterScan` and optional pagination fields. This read uses the same comparison as MCP and checks editor access and the current revision again before highlighting. It neither writes changes nor sends imagery to a model. A revoked link, changed comparison or missing target stops selection.

## Tool inputs and evidence

Each tool accepts `place`. Supply `frameId` when the map lists several coordinate frames. A named room must resolve uniquely. Prefer the returned IDs for objects, rooms, walls, windows and doors. IDs for room outlines and boundaries refer to one version of one scan. Refresh the map after rebuilding a plan.

| Tool | Inputs beyond Place and frame | How to read the result |
| --- | --- | --- |
| `get_spatial_map` | Optional `offset`, `limit` up to 50, `includeCandidates` | Each item is a room outline, a boundary, an inventory object or an optional proposal. Compare object IDs across pages. Overlapping room outlines from different visits can cover the same floor. |
| `objects_near` | `object`, optional `radiusM` and `limit` | Box gap when both boxes exist, otherwise distance between recorded points. Default radius is 1 m. Omit the radius for unscaled sessions. A wall can lie between two near objects. |
| `object_relations` | `object`, optional `other` | Tests room membership by centre. Other relations use same-scan boxes and planes. An estimated overlap cannot establish physical support, actual containment or accessibility. |
| `measure` | `kind` of `size` with `object`, `between` with `object` and `other`, or `room` with `room` | Point distance and box gap are distinct. For a wall or opening the distance is horizontal to the projected segment. Size estimates can come from a user or model. |
| `free_space` | `room` | Estimates unoccupied floor and the largest axis-aligned rectangle using a 5 cm grid. Excludes cells near the boundary, walls and measured obstacles. |
| `will_it_fit` | `room`, `lengthM`, `widthM`, `heightM` and optional `clearanceM`, default 0.1 | Checks upright placement in two axis-aligned orientations and straight doorway margins independently. Negative margins indicate a shortfall. A null verdict means inconclusive. |
| `route` | `room`, `from` and `to` as object or door IDs | Four-direction grid path with 30 cm clearance between model approach points within 1.5 m of the endpoints. No inter-room navigation or safety guidance. |

The [planning tests](../../tests/unit/server/agent_mcp_spatial.test.ts) cover doorway obstructions and incomplete measurements. Planning needs measured walls or openings around this room’s perimeter and obstacle evidence from this room. For a door, `route` checks the room-side path from the measured opening to the first grid cell, including low obstacles beside that path. Reported length covers the path between the approach points. A positive width margin in `will_it_fit` can still have a null door verdict if the item lacks a clear straight entry. Verify swing, handles, headroom, turns and the far side of the opening in person.

Use `compare_visits` with `earlierScan` and `laterScan` to compare matched observations in two dated, aligned walks of the same filed Area. For another page pass the returned `revision` and `nextOffset` as `offset`. A missing observation cannot establish that an object moved or was removed.

The Place frame requires verified, level placement. Conflicting frame generations, rejected placements and provisional alignment stay local to each scan. Coordinates are Y-up with X and Z on the floor. Room outlines and boundary endpoints use their frame’s units. Close each polygon from the final vertex to the first. Keep every other frame separate. A filed Area is the user's organizational choice. An object is assigned to a geometric room only when its centre lies inside a single matching outline from its scan. Check `lastSeen` and use `what_changed` for changes across aligned visits. A position remains historical until the next observation.

Read each figure's `basis`, `method`, `confidence`, `unit` and `evidence`. Session units have unknown scale. Areas in that frame use squared session units. Measured metric lengths and areas can include feet and square feet. A missing box leaves the gap unknown. Planning requires measured scale and floor, surrounding walls, reliable obstacle boxes and a plausible camera height if one was recorded. A clear grid cell can still contain an unseen obstacle. An `unknown` result, an empty inventory or an unobserved object cannot establish absence.

## Reviewing Quest photo proposals

Ordinary `search_sightings` results refer to JPEGs. Several detections can show the same physical object. The optional 3D proposals are computed locally on demand. Each needs a successful, non-degenerate COLMAP solve matching the retained JPEG fingerprint. The registered filenames select which original Quest poses and intrinsics to use. Raw COLMAP coordinates have arbitrary scale and never supply the metric location.

The estimator requires three distinct camera positions in one tracking epoch, at least 30 cm of translation between a pair and sufficient parallax. It reprojects the fitted centre into the supporting photos. It skips edge-clipped boxes, scores below 0.40, poorly conditioned fits, competing assignments and labels with over 64 eligible detections. The uncertainty estimates sensitivity to centre error. Treat it as a heuristic. It provides no statistical confidence interval. A consistent estimate can still be wrong for a moving object, a reflection or a detector error.

A proposal carries an ID tied to the scan, image fingerprint and precise detection revisions. Review links use the original frame and detection indices and confer no access. Replaced photos, removed frames or changed tags can invalidate a proposal. A proposal adds **zero** to object counts and supplies no obstacle size. Compare with existing objects before approving. After approval the inventory records a user position with low confidence and the proposal ID as evidence. A later manual move replaces that position. Hiding a reviewed object also suppresses that proposal.

To collect better evidence, capture the entire floor boundary, walls, openings and ceiling, then step sideways while keeping each object fully visible in several frames. Turning in place gives no depth baseline. Check the registration result and level placement before asking for measurements again.

## Local verification

From the repository root with the project's Node version and dependencies installed, run

```sh
node --test tests/unit/server/agent_mcp_spatial*.test.ts
node --test tests/unit/server/spatial_memory.test.ts tests/unit/server/agent_mcp_server.test.ts tests/unit/server/scene_agent_routes.test.ts
node_modules/.bin/tsc -p tsconfig.server.json
```

The first suite exercises the real MCP client and server over an in-process transport using a furnished room and a synthetic camera walk. It checks dimensions, fit, blocked routes, selection ambiguity, granted scope, image retention, triangulation and approval. Its registered JPEG fixture uses generated poses and a simulated solver manifest. It does not run COLMAP or verify headset tracking, passthrough alignment or real-world measurement accuracy.


With a local Vite server running, set `VITE_URL` to its address and run `node_modules/.bin/playwright test --project=chromium-mock tests/mock-editor-visit-memory.spec.ts`. The browser test renders two generated kitchen GLBs in the editor. A mocked HTTP route provides the comparison. The separate server tests exercise real role checks, page revisions and evidence calculations with synthetic walk metadata.
