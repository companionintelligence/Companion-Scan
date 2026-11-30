> **Type:** Backend
> **Wave:** 21-spatial-map-agent-tools
> **Branch:** `feat/agent-spatial-map`
> **Commit style:** `feat(agent-mcp): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** 0001, for `ThingObservation.box` and `ThingObservation.placement`

## Goal

Build one spatial map per Place, with one entry per frame: the Place frame, and each scan that is not placed. Each
frame holds its rooms, walls, doors and windows, raised surfaces and objects. Each object has a level box, a room and
the thing it rests on. Every part records its units and where it came from.

Serve the map to agents as `get_spatial_map`. Tickets 0004 to 0011 build on the same structure, so an agent and those
tools read the same facts.

## Non-goals

- Do not store the map. It gets no file, no world field and no job, and is built per request.
- Do not change the floor-plan job, the schematic map's drawing or the editor.
- Do not place a scan that is not placed. Do not join rooms across frames.
- Do not read point clouds (LingBot-Map PLY) or keyframe depth.
- Leave the rest to later tickets: relations other than "rests on" (0007), distances (0006, 0008), the grid (0004) and
  the image (0005).
- Do not cache the map between requests. That waits for this ticket's timing test.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies: nothing new is stored. The map is a
  view built from records that already exist:
  - Things: `WorldProject.things` and `thingObservations`. When a world has none, `runThingCorrespondence` runs in
    memory, exactly as `placeObjects` does (`server/agent_mcp/place_facts.ts`).
  - `ScanManifest.localToWorld`.
  - The sidecar's `sceneGraph` (`SceneGraphSummary`: planes, volumes, `floorY`, `ceilingY`).
  - Sidecar detections, read by `readSidecarDetections`, including `obb`.
  - The floor-plan file (`FloorPlanFile`: walls, rooms, openings, units, `ceilingHeightM`) and its manifest
    (`FloorPlanManifest.roomName`).
  - The keyframe log's camera path.

  What is searched for reuse, and what is used:
  - Objects: `PlaceObject` already exists, so `SpatialThing` **extends** it and is not a new object type.
  - Units: `FloorPlanUnits` already exists and is reused (`MapUnits = Exclude<FloorPlanUnits, 'cloud'>`).
  - Plan coordinates and polygon helpers already exist in `src/viewer/schematic-map.ts`. They are moved, not copied.
- **Modules.**
  - `server/agent_mcp/spatial_map.ts` holds the builder and the map types.
  - `server/agent_mcp/spatial_geometry.ts` holds `LevelBox` and the geometry helpers.
  - `src/shared/plan-geometry.ts` is new. These move into it from `src/viewer/schematic-map.ts`:
    - the plan point helpers: `PlanPoint`, `planPointOf`, `scanPointOf`, `transformPoint`;
    - the polygon helpers: `convexHull`, `polygonArea`, `pointInPolygon`, `segmentOfOutline`;
    - the plan file reader: `readFloorPlanFile` and `PlanFileData`.

    `src/viewer/schematic-map.ts` imports and re-exports them, so no viewer caller and no test changes.
  - Server code never imports from `src/viewer/`.
- **Frames.** One frame holds every scan for which `scanTakesPartInThingMatching(scan)` is true, with id `'place'`. Each
  other scan is a frame with id `` `scan:${scanId}` ``. The Place frame comes first, and the scan frames follow, newest
  `capturedAt` first.
- **Units.**
  - A scan's units are `floorPlanUnitsFor(floorPlanScaleKind(...))` (`server/floor_plan.ts`), called with the same
    inputs the floor-plan job gives it: read how the job calls it, and call it the same way.
  - `place_source.ts` computes them from the `keyframes.jsonl` it already reads, and passes them in a new
    `ScanInput.units` field.
  - A frame takes the weakest units of its scans, in the order `'m'`, then `'m-estimated'`, then `'session'`.
  - Lengths in the map are in the frame's units. Fields keep the repo's `M` and `M2` suffixes, as `FloorPlanFile`
    does, and the frame's `units` says what they are.
- **Placement.** Scan-frame geometry of a placed scan goes through `localToWorld`, using `transformPoint` from
  `src/world/geo.ts`, as `thingLikesForScan` does. A box's yaw adds the matrix's yaw. Its size is multiplied by the
  matrix's uniform scale, the cube root of the 3×3 determinant.
- **Rooms**, per scan. The first source that gives any rooms wins:
  1. **The floor-plan file's `rooms`** (`source: 'floor-plan'`). Only for a plan whose `frame` is `'scan'`: a `'cloud'`
     plan is refused, as the schematic map refuses it. `ceilingHeightM` comes from the plan. `rooms[0]` takes its
     `name` from `FloorPlanManifest.roomName`, with `nameSource: 'suggested'`.
  2. **Floor planes**, `sceneGraph.planes` whose `semanticLabel` is `'floor'` (`source: 'floor-planes'`). The polygon is
     the plane's outline on the plan. `ceilingHeightM` is `ceilingY − floorY` when both are known.
  3. **The walk** (`source: 'walk'`, `name: null`). The polygon is the convex hull of the walk's footprint cells.
     `areaM2` is the footprint's own area, not the hull's, so it equals `estimate_floor_area`'s walk figure. Export the
     cells from `place_facts.ts` as `scanFootprintCells(path, objects)` and have `scanFootprintM2` use it.

  In the Place frame, two rooms that overlap by at least 50% of the smaller one's area are one room. Overlap is counted
  on a 0.1 m raster. The room kept is the one with the better source (floor-plan, then floor-planes, then walk), and
  then the larger area, and it takes both rooms' `scanIds`.
- **Walls.** The plan's `walls` (`source: 'floor-plan'`). Otherwise wall planes: `semanticLabel` `'wall'`, as
  `segmentOfOutline` of the outline on the plan (`source: 'wall-plane'`), with `bottomY` and `topY` when known.
- **Openings.** Only kinds `'door'` and `'window'`.
  - From the plan JSON's `openings`:
    - An entry with `estimate: true` is a `FloorPlanEstimatedOpening`: `source: 'estimated'`, with `confidence` and
      `widthTruncated`.
    - An entry with `planeId` is a `FloorPlanOpening`: `source: 'scene-plane'`, with `bottomY` and `topY`.
  - With no plan, door and window planes from `sceneGraph`.
  - `wallId` is the wall within 0.1 m of the opening that runs within 10° of it, or null.
- **Surfaces.**
  - Horizontal scene planes whose height above the frame's floor is above 0.15 m and below the ceiling minus 0.3 m, or
    below 2.2 m when the ceiling is unknown. These have `source: 'scene-plane'`. The 0.15 m is
    `FLOOR_TOLERANCE_M`, as the schematic map uses it.
  - The top face of each Thing that has a box and whose label is in `SURFACE_LABELS` (`source: 'thing-box'`).
- **Things.** `placeObjects(...).things`, unchanged. On main since #334, each is a `PlaceThing`: its `object` (a
  `PlaceObject`), its `sightings` (`ThingObservation[]`, oldest first) and its facts. Each object is then extended,
  reading boxes and placements from those sightings.
  - **The box is the first available of:**
    1. the representative observation's `box`. The representative is the observation whose `targetId` is
       `Thing.representativeTargetId`;
    2. the most confident observation's box with a measured basis;
    3. the most confident observation with any box;
    4. for an observation stored before 0001, which has no `box`: the `obb` of its scan's sidecar detection with the
       same `targetId`, built as `thingLikesForScan` builds it;
    5. a `'facts'` box from `lengthMm`, `widthMm` and `heightMm`, centred on the Thing's position;
    6. null.
  - `roomId` is the room whose polygon contains the box's centre (else the Thing's position). Failing that, the nearest
    room whose edge is within 0.5 m. Failing that, null.
  - `restsOn` comes from `restingSupport(box, surfaces, floorY)` in `spatial_geometry.ts`, and is null when there is no
    box:
    - It is `{ kind: 'surface', surfaceId }` when the box's bottom is within `ON_GAP_M` of a surface's height and the
      box's footprint centre lies inside that surface's polygon. A surface wins over the floor.
    - It is `{ kind: 'floor' }` when the bottom is within `ON_GAP_M` of the floor.
    - `ON_GAP_M` is 0.05 m for a measured box and 0.15 m for any other.
  - `evidence` holds the sighting count, the `scanIds`, a count per `ObjectPlacement` (from `ThingObservation.placement`)
    and the box's basis.
  - `needsReview` is true when the Thing has `review` (0001).
- **The tool.** `get_spatial_map` is registered in `mcp_server.ts` with `READ_ONLY` and an `outputSchema`
  (`getSpatialMapOutput`, `server/agent_mcp/tool_schemas.ts`, built from the answer contract's schemas), and answered
  through `answer()`.
  - Every room carries its `area` (`areaRef`) when its scan is filed under an Area (`scanArea`,
    `server/agent_mcp/place_queries.ts`).
  - Input: `place` (`placeArg`) and an optional `frame`, which is `'place'` or a scan id.
  - Output is capped at 300 objects per frame, with a `truncated` count. Coordinates are rounded to 0.01. Polygons are
    thinned to at most 64 points.
  - Every area and length is a contract figure (`lengthValue`, `areaValue`). Square feet are given, in `converted`,
    only in a metre frame (`'m'` or `'m-estimated'`).
- **`INSTRUCTIONS` gains one sentence**, verbatim: "Positions compare only within one frame: the Place frame holds the
  scans placed in the Place, and each other scan is its own frame; every length is in the units its frame states, and
  'session' units are not metres."

## Before implementation

- `server/agent_mcp/place_facts.ts`, `mcp_server.ts` and `place_source.ts`, and their three test files.
- `src/viewer/schematic-map.ts`, all of it. It is the floor-plan and scene-plane reading this ticket follows on the
  server. Also read `tests/unit/node/wp-map-schematic.test.ts`.
- `src/world/manifests.ts` (`FloorPlanFile`, `FloorPlanOpening`, `FloorPlanEstimatedOpening`, `FloorPlanManifest`) and
  `src/world/types.ts` (`ObjectBox`, `SceneGraphSummary`, `Thing`, `ThingObservation`).
- `server/floor_plan.ts`: `floorPlanScaleKind`, `floorPlanUnitsFor`, `keyframesScaleKind`, and how the job calls them.
- `server/thing_match.ts` after 0001. `CORE_LABELS` in `server/prompt.ts`, for `SURFACE_LABELS`.
- `docs/operations/AGENT_MCP.md` and the agent MCP paragraph of `docs/operations/PRIVACY.md`.

## Open questions & answers

- Q: Which labels hold things up (`SURFACE_LABELS`)? — A (proposed): the `CORE_LABELS` entries among table, desk,
  counter, shelf, cabinet, dresser, nightstand, bed, sofa, bench and stool, pinned from `server/prompt.ts` when this is
  built. A label outside `CORE_LABELS` never matches, because `normalizeThingLabel` files under the canon.
- Q: Quest keyframes carry no `scaleMode`, so a Quest scan nobody calibrated reads as `'session'`. Should the map
  treat the Quest as metric? — A (proposed): no. The map reports what the stamp says, and the frame's notes say that
  session units are not metres. Stamping is the producers' change (wave README, decision 1).
- Q: Is building per request fast enough? — A (proposed): measure it. The test times the fixture and a generated
  300-object Place. Under 250 ms each, there is no cache. Above that, record the numbers here and open a follow-up.
- Q: Does a `'walk'` room count as a room in answers? — A (proposed): it is listed as "walked area", never with a room
  name. A tool that counts rooms counts it apart.

## Files impacted

- New:
  - `server/agent_mcp/spatial_map.ts`, `server/agent_mcp/spatial_geometry.ts`;
  - `src/shared/plan-geometry.ts`;
  - `tests/unit/server/agent_mcp_spatial_map.test.ts`, `tests/unit/server/agent_mcp_spatial_geometry.test.ts`;
  - `tests/unit/server/agent_mcp_fixtures.ts`, the synthetic flat that later tickets reuse.
- Changed:
  - `src/viewer/schematic-map.ts` (move and re-export);
  - `server/agent_mcp/place_facts.ts` (`scanFootprintCells`), `server/agent_mcp/place_source.ts` (`ScanInput.units`,
    and a `y` in the camera path), `server/agent_mcp/mcp_server.ts`;
  - `tests/unit/server/agent_mcp_server.test.ts`;
  - `docs/operations/AGENT_MCP.md`, `docs/operations/PRIVACY.md`, `docs/factory/atlas.html`.

## Schema required

No stored schema. New TypeScript types, which later tickets import:

```ts
// src/shared/plan-geometry.ts (moved): PlanPoint { u: number; v: number } and the helpers named above.

// server/agent_mcp/spatial_geometry.ts
export type LevelBoxBasis = ObjectBoxBasis | 'facts'
export interface LevelBox {
  center: Vec3            // frame coordinates
  /** length ≥ width: the horizontal sides; height: vertical. In the frame's units. */
  size: { length: number; width: number; height: number }
  /** Rotation about +Y of the length axis from +x, radians, in [0, π). */
  yawRad: number
  basis: LevelBoxBasis
}
export const ON_GAP_MEASURED_M = 0.05
export const ON_GAP_ESTIMATED_M = 0.15
export function isMeasuredBasis(basis: LevelBoxBasis): boolean   // 'scene-volume' | 'scene-mesh'
export function levelBoxFromObjectBox(box: ObjectBox, toFrame?: readonly number[]): LevelBox
export function footprint(box: LevelBox): PlanPoint[]             // four corners, counter-clockwise
export function boxBottom(box: LevelBox): number                  // center.y − height / 2
export function boxTop(box: LevelBox): number
export function restingSupport(box: LevelBox, surfaces: readonly MapSurface[], floorY: number | null): Support | null
/** Shortest distance between two footprints (0 when they overlap), the gap between their height ranges, and both combined. */
export function boxGap(a: LevelBox, b: LevelBox): { horizontalM: number; verticalM: number; gapM: number }
/** Share of a's footprint area that lies inside b's footprint, 0 to 1. */
export function footprintOverlap(a: LevelBox, b: LevelBox): number
/** Distance from a footprint to a wall segment, and how much of the footprint's nearest side runs along the segment. */
export function wallGap(box: LevelBox, a: PlanPoint, b: PlanPoint): { gapM: number; alongM: number }
export const AGAINST_WALL_M = 0.15
export const AGAINST_WALL_ALONG_M = 0.3
/** The length of the footprint side whose midpoint is nearest the segment. */
export function nearestSideLength(box: LevelBox, a: PlanPoint, b: PlanPoint): number
/**
 * The one "against a wall" rule (0007 for objects, 0010 for placements): wallGap.gapM ≤ AGAINST_WALL_M, and
 * alongM ≥ minAlongM, which defaults to min(AGAINST_WALL_ALONG_M, nearestSideLength / 2). The second condition is
 * openreality's "within the wall's real extent" (imported_objects.py, lines 652 to 696).
 */
export function isAgainstWall(box: LevelBox, a: PlanPoint, b: PlanPoint, minAlongM?: number): boolean
/** Smallest-area rectangle around points (rotating calipers on the convex hull), as openreality's level boxes do. */
export function minAreaRect(points: readonly PlanPoint[]): { center: PlanPoint; length: number; width: number; yawRad: number } | null

/** The weaker of two bases: measured only when both are measured. */
export function weakerBasis(a: LevelBoxBasis | null, b: LevelBoxBasis | null): 'measured' | 'estimated'

// Answer formatting, so every tool writes lengths alike: main's answer contract (answer_contract.ts, #334).
// 'm' frames give unit 'm' / 'm2' with basis 'measured'; 'm-estimated' the same units with basis 'estimated';
// 'session' frames unit 'session', never converted. Feet ('ft', added to UNITS here) and square feet go in `converted`.
// Rounding: a length to 0.01 and an area to 0.1 (areaFigure's own); feet to 0.1; square feet to a whole number.
export function lengthValue(m: number, units: MapUnits, method: Method, confidence: Confidence, evidence: Iterable<string>): Figure
export function areaValue(m2: number, units: MapUnits, method: Method, confidence: Confidence, evidence: Iterable<string>): Figure

// server/agent_mcp/spatial_map.ts
export type MapUnits = Exclude<FloorPlanUnits, 'cloud'>
export type Support = { kind: 'floor' } | { kind: 'surface'; surfaceId: string }
export interface MapRoom {
  id: string; name: string | null; nameSource: 'suggested' | null
  source: 'floor-plan' | 'floor-planes' | 'walk'
  polygon: PlanPoint[]; areaM2: number; ceilingHeightM: number | null; scanIds: string[]
  /** The Area (place_queries.ts AreaRef) its scan is filed under, when there is one (#333: rooms are Areas). */
  area: AreaRef | null
}
export interface MapWall { id: string; a: PlanPoint; b: PlanPoint; lengthM: number; source: 'floor-plan' | 'wall-plane'; bottomY: number | null; topY: number | null; scanId: string }
export interface MapOpening {
  id: string; kind: 'door' | 'window'; a: PlanPoint; b: PlanPoint; widthM: number
  source: 'scene-plane' | 'estimated'; confidence: number | null; widthTruncated: boolean
  bottomY: number | null; topY: number | null; wallId: string | null; scanId: string
}
export interface MapSurface { id: string; label: string; heightM: number; polygon: PlanPoint[]; source: 'scene-plane' | 'thing-box'; thingId: string | null }
export interface SpatialThing extends PlaceObject {
  box: LevelBox | null; roomId: string | null; restsOn: Support | null
  evidence: {
    sightings: number; scanIds: string[]; placements: Partial<Record<ObjectPlacement, number>>; boxBasis: LevelBoxBasis | null
    /** The newest scan that saw it, by that scan's capturedAt. */
    lastSeen: { scanId: string; capturedAt: string | null } | null
  }
  needsReview: boolean
}
export interface SpatialFrame {
  id: string; kind: 'place' | 'scan'; scanIds: string[]; units: MapUnits; floorY: number | null
  rooms: MapRoom[]; walls: MapWall[]; openings: MapOpening[]; surfaces: MapSurface[]; things: SpatialThing[]
  /** The camera path on the plan, with heights, for 0004. Never sent to an agent. */
  walk: Array<PlanPoint & { y: number }>
  notes: string[]
}
export interface SpatialMap { schemaVersion: 1; place: string; frames: SpatialFrame[]; notes: string[] }
export function buildSpatialMap(world: WorldProject, scans: readonly ScanInput[]): SpatialMap
/**
 * How every tool names an object: an exact id first, then the label, name, category or colour match of `filterObjects`.
 * Searches one frame when `frameId` is given, else all of them.
 */
export function resolveThings(map: SpatialMap, ref: string, frameId?: string): Array<{ frame: SpatialFrame; thing: SpatialThing }>
/** A room's doors and windows: openings whose segment lies within 0.3 m of the room's outline. 0008 and 0010 read it. */
export function roomOpenings(frame: SpatialFrame, room: MapRoom): MapOpening[]
/**
 * How every tool names a room: an exact id (`room-N`), then the name, case-insensitive, then "walked area" for a walk
 * room. All the matches, so a tool can refuse an ambiguous name with the list.
 */
export function resolveRoom(frame: SpatialFrame, ref: string): MapRoom[]
```

`mcp_server.ts` gains two shared arguments for later tools:

- `thingArg`: `z.string().describe('An object: its id from list_objects or get_spatial_map, or a word such as "sofa".')`
- `frameArg`: `z.string().optional().describe('The frame: "place", or a scan id from describe_place. Optional when the object or Place has one.')`
- `roomArg`: `z.string().optional().describe('A room: its id from get_spatial_map, or its name, e.g. "office".')`

`ScanInput` (`place_facts.ts`) gains three fields:

- `units?: MapUnits`, which is `'session'` when absent;
- `planFile?: unknown`, the parsed `<base>.floor-plan.json`;
- `planManifest?: unknown`, the parsed `<base>.floor-plan.manifest.json`.

`place_source.ts` reads the two plan files where it already reads the plan for `summarizePlan`, and `spatial_map.ts`
reads them defensively, as `readFloorPlanFile` does. `cameraPath` entries gain `y`.

Ids are stable within one build: `room-1`, `wall-1`, `door-1`, `window-1` and `surface-1`, numbered in reading order.

## Definition of Done

- [ ] `buildSpatialMap` gives the fixture's two rooms, its door, its desk surface, and the laptop and mug resting on the
  desk, with units `'m'`.
- [ ] A scan that is not placed is its own frame, with units `'session'`, and its notes say that session units are not
  metres.
- [ ] `get_spatial_map` answers through redaction with the shape above. The agent MCP docs and PRIVACY.md say what it
  sends.
- [ ] The schematic map's tests and the editor's map behave as before.

## Tests

- [ ] `agent_mcp_spatial_geometry`:
  - a box turned 30° gives the right yaw, footprint and size;
  - a tilted box's level size never shrinks;
  - `restingSupport` returns surface, floor and null at both gap limits;
  - `boxGap` for overlapping, side-by-side and stacked boxes, and two boxes turned 45°;
  - `footprintOverlap` and `wallGap` on known shapes;
  - `isAgainstWall` for a box along a wall, one 0.2 m off it, and one just past the wall's end, with the default and a
    given `minAlongM`;
  - `minAreaRect` of a turned rectangle and of an L shape;
  - `lengthValue` and `areaValue` give feet only in metre units;
  - `resolveThings` finds an exact id before a label, and searches one frame when it is given one;
  - `resolveRoom` finds an id before a name, finds "walked area", and returns every room of an ambiguous name;
  - `roomOpenings` gives a door between two rooms to both, and a window only to its own room.
- [ ] `agent_mcp_spatial_map`:
  - room sources in order: floor plan, then floor planes, then the walk;
  - a `'cloud'` plan is refused, with a note;
  - two placed scans of one room give one room;
  - openings from both plan shapes;
  - wall matching within 0.1 m and 10°;
  - surfaces from planes and from Thing boxes;
  - every box source, including the sidecar lookup for an observation stored before 0001;
  - `roomId` inside a room, near one, and in none;
  - units at their weakest across a frame;
  - the timing check, a generated 300-object Place built in under 1 s, with the measured time logged.
- [ ] `agent_mcp_server`:
  - `get_spatial_map` lists the tool as read-only;
  - it refuses an unknown frame;
  - it redacts a stored address in a room name;
  - it caps objects at 300.
- [ ] `tests/unit/node/wp-map-schematic.test.ts` passes unchanged.

```
npm run typecheck:server && npx tsc --noEmit
node --test --test-concurrency=1 tests/unit/server/agent_mcp_*.test.ts
npm run test:wave
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given the fixture flat, when an agent calls `get_spatial_map`, then it gets two rooms with their areas in m² and
  ft². It gets a 0.9 m door between them, the desk with the laptop on it, the rug on the floor, and the ceiling
  light, which rests on nothing the map knows.
- [ ] Given a local copy of a real Quest scan, when the map is built, then it has one frame in `'session'` units, a
  walked-area room, and no error. Never commit the copy.

## Risks / potential issues

- **Risk:** the move breaks a viewer import. — **Mitigation:** re-export every moved name from
  `src/viewer/schematic-map.ts`. Run `npx tsc --noEmit` and the schematic test.
- **Risk:** estimated boxes put a mug "on the floor" or nowhere. — **Mitigation:** the wider `ON_GAP_M` for estimated
  boxes, the basis in the answer, and null instead of a guess.
- **Risk:** room merging joins two small rooms that one scan's walk hull covers. — **Mitigation:** a walk room is never
  kept over a floor-plan or floor-plane room, and the 50% rule uses the smaller room's area.
- **Risk:** the answer is too large for an agent's context. — **Mitigation:** the 300-object cap, rounding, and
  polygon thinning. The test checks the size of the fixture's answer.
- **Risk:** geometry is new information for the agent's model provider. — **Mitigation:** the PRIVACY.md paragraph,
  and the wave README's decision 3.

## Subtasks

1. [ ] Move the plan geometry to `src/shared/plan-geometry.ts` and re-export it. Run the schematic test.
2. [ ] `spatial_geometry.ts` and its tests.
3. [ ] `ScanInput.units`, the camera path's `y`, and `scanFootprintCells`.
4. [ ] `buildSpatialMap` and the fixture, with tests.
5. [ ] The `get_spatial_map` tool, its instructions sentence, and the protocol tests.
6. [ ] Docs and atlas.
