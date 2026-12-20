# Ask about a scanned room

Use the [agent setup guide](AGENT_MCP.md) to connect an agent to one Place. Spatial queries are read-only. A facts-only grant hides these tools because local coordinates, room dimensions and routes can reveal the layout of a home. The camera-photo permission is separate. Spatial answers never contain image bytes.

## First conversation

1. Ask “Which rooms have measured boundaries, and which visits still need alignment?” Have the agent call `list_places` and `get_spatial_map`. It should follow `nextOffset` until null, keeping the same Place, frame and options on each page.
2. Ask “Show the chairs and the desk in the study. Which chair is closest to the desk?” Choose an object ID when two labels match. Ask for the distance, units, supporting scan and capture date.
3. Ask “Would a 1.2 by 0.6 by 1.5 metre shelf fit upright with 10 cm clearance? Check the door separately.” Verify the actual opening, turns and usable space before buying anything.
4. If the agent has only photo labels, ask “Which chair sightings have enough views to review a 3D position?” Set `includeCandidates` on `get_spatial_map`. Open the cited frames in the signed-in editor and compare them before adding anything to the inventory.

## Trace one object across visits

With an object ID, the [object history test](../../tests/unit/server/agent_mcp_server.test.ts) checks that the timeline counts all visible matching scans across pages. It includes the oldest and newest capture time, distinct filed Areas, known device families and the number of scans with unknown devices. The same date, Area and device filters apply to both the timeline and the evidence rows. Two scans can come from one visit. A second device does not prove an object moved.

Ask “Where did I last see the desk lamp, and did both the Quest and phone see it?” Use `list_objects` or `find_object` to choose an ID. Call `object_history` with that `objectId` and the same `place`. Rows include the recording date, Area, scan and observation, plus the device family and score when available. A missing family stays unknown. Limit the search with `area`, `deviceFamily`, `since` (inclusive) or `until` (exclusive). Dates without times begin at midnight UTC. Continue with the same filters, the returned `revision` and `nextOffset` as `offset`. Restart if the observations change.

Run Understand to preserve identities. Results marked temporary may change on the next match. Two sightings with the same label can refer to different things. Use `compare_visits` for displacement within a verified frame. A gap in the history gives no evidence of removal. See the [MCP protocol tests](../../tests/unit/server/agent_mcp_server.test.ts) for two-device selection, date boundaries, share restrictions and pagination.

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
node_modules/.bin/tsc -p tsconfig.server.json
```

The first suite exercises the real MCP client and server over an in-process transport using a furnished room and a synthetic camera walk. It checks dimensions, fit, blocked routes, selection ambiguity, granted scope, image retention, triangulation and approval. Its registered JPEG fixture uses generated poses and a simulated solver manifest. It does not run COLMAP or verify headset tracking, passthrough alignment or real-world measurement accuracy.
