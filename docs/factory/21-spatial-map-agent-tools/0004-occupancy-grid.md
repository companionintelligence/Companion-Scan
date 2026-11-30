> **Type:** Backend
> **Wave:** 21-spatial-map-agent-tools
> **Branch:** `feat/agent-occupancy-grid`
> **Commit style:** `feat(agent-mcp): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** 0003

## Goal

Turn a metre frame of the spatial map into a floor grid. The grid says which floor the scans saw, which of it is
blocked by walls or furniture, which of it a person can walk with room to spare, and how far each spot is from the
nearest obstacle. Free space (0009), will it fit (0010) and route (0011) all read the same grid.

## Non-goals

- Do not add a tool of its own. `get_spatial_map` gains a summary of the grid, and nothing more.
- Do not read point clouds, depth or meshes. Obstacles come from the map's walls and boxes only.
- Do not guess floor the scans never saw. Unseen floor is unknown, not free.
- Do not build a grid for a `'session'` frame.
- Do not plan paths. That is 0011.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies: nothing is stored and nothing is
  configured. The grid is computed from `SpatialFrame` (0003) and from nothing else.
- **Module.** `server/agent_mcp/occupancy_grid.ts`, pure.
- **The rules come from openreality's `server/server/oreos/pathplan.py`** (BSD-2-Clause), as numbers and rules only:
  - the body band 0.2 m to 1.5 m;
  - 0.3 m of clearance;
  - floor nobody scanned is not free;
  - the largest connected region;
  - the check for cameras below the floor.

  Our inputs are polygons and boxes, not points, so no code is translated. The module's header credits the source in a
  comment. If any function is translated from `pathplan.py`, that file's notice goes in the header and a row goes into
  `THIRD_PARTY.md`, as the wave README says.
- **Constants**, exported:
  - `GRID_CELL_M` = 0.05;
  - `BODY_BAND_LOW_M` = 0.2 and `BODY_BAND_HIGH_M` = 1.5, both above the frame's floor;
  - `CLEARANCE_M` = 0.3;
  - `WALL_THICKNESS_M` = 0.1;
  - `DOOR_CLEAR_M` = 0.1;
  - `MAX_GRID_CELLS` = 1_000_000;
  - `CAMERA_MIN_ABOVE_FLOOR_M` = 0.5;
  - `CAMERA_BELOW_SHARE` = 0.1.
- **Refusals.** Each one returns `{ refused: string }`, with a sentence an agent can pass on:
  - the frame's units are `'session'`;
  - `floorY` is null;
  - the frame has no room with any area;
  - more than `CAMERA_BELOW_SHARE` of the walk's camera heights are under `floorY + CAMERA_MIN_ABOVE_FLOOR_M`. A
    handheld or headset camera is about 1.2 m to 1.7 m up, so this means the floor is wrong (openreality's
    cameras-below-the-floor check).
- **Extent.** The bounding box of the rooms, plus 4 cells of margin. When the cell count exceeds `MAX_GRID_CELLS`, the
  cell size doubles until it does not. `cellM` records the size used.
- **Masks.** Each is a `Uint8Array`, row-major, `index = iv * nu + iu`. The cell centre is
  `(originU + (iu + 0.5) * cellM, originV + (iv + 0.5) * cellM)`.
  - **`known`** is the union of each room's own area: the polygon of a floor-plan or floor-planes room, and the
    footprint cells (`scanFootprintCells`) of a walk room. It is not the walk room's hull.
  - **`blocked`** holds:
    - every cell within `WALL_THICKNESS_M / 2` of a wall segment;
    - except the cells of a door, which are cleared again after all walls are drawn. A door's cells are those whose
      centre projects onto the door segment strictly between its two ends, and lies within `DOOR_CLEAR_M` of its line.
      Nothing past either end is cleared, so a 0.9 m door stays 0.9 m wide. Windows stay blocked;
    - the footprint of every Thing whose box reaches into the body band, meaning
      `boxBottom < floorY + BODY_BAND_HIGH_M` and `boxTop > floorY + BODY_BAND_LOW_M`. So a rug (0.01 m high) and a
      ceiling light are not obstacles.
  - **`free`** is `known && !blocked`. It is the floor nothing stands on, read by 0009 and 0010.
  - **`walkable`** is `known && !dilate(blocked, CLEARANCE_M)`. It is where a person fits, read by 0011.
- **Clearance.** `clearanceM` is a `Float32Array`: for each cell, the metres to the nearest cell that is blocked or not
  known. Compute it as the exact Euclidean distance transform (Felzenszwalb and Huttenlocher, 1D squared transforms by
  rows and then columns). The width of a gap at a cell is about `2 × clearanceM`.
- **Regions.** `region` is an `Int32Array`: the 8-connected component id of each walkable cell, and −1 elsewhere.
  `largestRegion` is the id with the most cells.
- **Obstacle accounting.**
  - `obstacles` counts Things with a measured box, and `estimatedObstacles` counts those with an estimated or
    `'facts'` box.
  - `unsizedThings` counts Things with no box. They are not obstacles, and the answer says so.
- **`get_spatial_map`.** Each frame gains `navigable`. It is either:
  - `{ knownFloorM2, freeFloorM2, walkableM2, largestRegionM2, cellM, obstacles, estimatedObstacles, unsizedThings }`,
    in the frame's units, with ft² beside each area; or
  - `{ refused: string }`.

## Before implementation

- 0003's `SpatialFrame`, `LevelBox`, `footprint`, `boxBottom` and `boxTop`, and `scanFootprintCells`.
- In openreality at `86f545d`, `server/server/oreos/pathplan.py`: `DEFAULTS_M` and `build_occupancy_grid` (lines 107 to
  125 and 506 to 562), `largest_free_component`, and the camera height check near lines 1087 to 1108. The clone used
  for planning was a scratch copy: clone it again rather than look for it.

## Open questions & answers

- Q: 5 cm cells, or 10 cm? — A (proposed): 5 cm, as openreality uses. A 0.8 m door is then 16 cells wide, which
  0011's narrowest-width figure needs. A 20 m by 20 m flat is 160,000 cells.
- Q: Should Things with estimated boxes block? — A (proposed): yes, and they are counted apart, so every answer that
  rests on the grid can say how many of its obstacles were estimated.
- Q: Should a door with `widthTruncated` be cleared to its stated width only? — A (proposed): yes. The opening may be
  wider than stated, so the grid errs narrow, and 0011 says so when such a door is on the route.

## Files impacted

- New: `server/agent_mcp/occupancy_grid.ts`, `tests/unit/server/agent_mcp_occupancy_grid.test.ts`.
- Changed: `server/agent_mcp/mcp_server.ts` (`navigable` in `get_spatial_map`), `tests/unit/server/agent_mcp_server.test.ts`,
  `docs/operations/AGENT_MCP.md`, `docs/factory/atlas.html`.

## Schema required

No stored schema. New types:

```ts
export interface OccupancyGrid {
  frameId: string
  units: 'm' | 'm-estimated'
  cellM: number
  originU: number
  originV: number
  nu: number
  nv: number
  known: Uint8Array
  blocked: Uint8Array
  free: Uint8Array
  walkable: Uint8Array
  clearanceM: Float32Array
  region: Int32Array
  largestRegion: number | null
  obstacles: number
  estimatedObstacles: number
  unsizedThings: number
}
export type GridResult = OccupancyGrid | { refused: string }
export function buildOccupancyGrid(frame: SpatialFrame): GridResult
export function cellOf(grid: OccupancyGrid, p: PlanPoint): { iu: number; iv: number } | null
export function centerOf(grid: OccupancyGrid, iu: number, iv: number): PlanPoint
export function maskAreaM2(grid: OccupancyGrid, mask: Uint8Array, within?: PlanPoint[]): number
```

## Definition of Done

- [ ] The fixture flat gets a grid whose known floor matches its rooms' area, to within one cell's width around each
  room's edge.
- [ ] Walls block, the door is open, the sofa and desk block, and the rug and ceiling light do not.
- [ ] A `'session'` frame, a frame with no floor, and a frame whose cameras are under the floor each get a refusal that
  says why.
- [ ] `get_spatial_map` shows `navigable` for each frame.

## Tests

- [ ] A 4 m by 5 m room: known area within 0.5 m² of 20 m².
- [ ] A 1.0 m corridor between two walls: its centre's `clearanceM` is 0.5 m (± one cell), and its walkable width is
  about 0.4 m.
- [ ] The distance transform matches brute force on a random 40 × 40 mask.
- [ ] Doors clear the wall, and windows do not. A 0.9 m door's opening measures 0.9 m (± one cell) along the wall,
  and no cell past either end of it is cleared.
- [ ] Body band: a box from 0.0 to 0.01 m, one from 2.3 to 2.4 m, and one from 0.4 to 0.8 m. Only the last blocks.
- [ ] Two rooms joined by a door are one region. Two rooms with no door are two regions.
- [ ] The cell cap: a 100 m by 100 m frame doubles `cellM`.
- [ ] Each refusal's sentence.
- [ ] Timing: the fixture flat in under 200 ms, logged.

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/agent_mcp_occupancy_grid.test.ts tests/unit/server/agent_mcp_server.test.ts
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given the fixture flat, when an agent calls `get_spatial_map`, then the Place frame's `navigable` gives known,
  free and walkable floor in m² and ft², and says how many obstacles were estimated.
- [ ] Given a frame in session units, then `navigable` is a refusal that says session units are not metres.

## Risks / potential issues

- **Risk:** an estimated box in the wrong place blocks a real doorway. — **Mitigation:** obstacle counts by basis in
  every answer. 0011 names any estimated obstacle that sets the narrowest point of a route.
- **Risk:** a scan that saw only part of a room makes the rest unknown, so free space reads low. — **Mitigation:**
  that is the intended direction of error. The answers say known floor is what the scans saw.
- **Risk:** walls from two placed scans of one room disagree by a few centimetres and narrow a doorway.
  — **Mitigation:** door spans are cleared after all walls are drawn, and placement error is a known limit that the
  answers name.
- **Risk:** large Places use too much memory. — **Mitigation:** `MAX_GRID_CELLS`, about 18 MB across all arrays at the
  cap.

## Subtasks

1. [ ] Grid extent, cell maths and rasterising, with tests.
2. [ ] Masks, refusals and obstacle accounting.
3. [ ] Distance transform and regions.
4. [ ] `navigable` in `get_spatial_map`, and the docs.
