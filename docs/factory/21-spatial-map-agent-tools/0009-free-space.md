> **Type:** Backend
> **Wave:** 21-spatial-map-agent-tools
> **Branch:** `feat/agent-free-space`
> **Commit style:** `feat(agent-mcp): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** 0004

## Goal

Tell an agent how much open floor each room has, for questions such as "Is there room to dance in the living room?"
or "Where could a 2 m table go?". Each answer gives the floor the scans saw, the part of it nothing stands on, the
largest clear rectangle and the largest clear circle.

## Non-goals

- Do not place an item of a given size. That is 0010, which reuses this ticket's rectangle search.
- Do not plan walking routes, or apply walking clearance. Free floor here is floor nothing stands on.
- Do not count floor the scans never saw. Unknown floor is not free.
- Do not change the grid (0004) or the map (0003).

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies. Nothing is stored or configured.
  Reused as they are:
  - the `free` and `known` masks, `clearanceM`, `cellOf`, `centerOf` and `maskAreaM2` (0004);
  - `MapRoom` and `SpatialThing.roomId` (0003);
  - `minAreaRect`, `lengthValue` and `areaValue` (0003).
- **Module.** `server/agent_mcp/free_space.ts`, pure.
- **Rooms are named by 0003's `roomArg`, and found by 0003's `resolveRoom(frame, ref)`** (an exact id, then the name,
  case-insensitive, then "walked area"). A name that matches several rooms is refused with their ids and names.
- **Per room**, cells are counted when their centre lies inside the room's polygon (`pointInPolygon`,
  `src/shared/plan-geometry.ts`).
  - `knownFloor` is the `known` cells and `freeFloor` the `free` cells.
  - `seenShare` is `knownFloor / room.areaM2`. 0004 counts a floor-plan or floor-planes room's whole outline as seen,
    so their share is 1, and the answer says so. For a walk room it is the share of the walk's hull that the walk
    covered.
  - `freeShare` is `freeFloor / knownFloor`.
- **The room's axis.** `roomAxis(frame, room)` gives the angle of the longest wall whose midpoint is within
  `ROOM_WALL_NEAR_M` (0.3 m) of the room's outline. With no such wall it is `minAreaRect(room.polygon).yawRad`, and
  with no polygon it is 0. The angle is reduced to `[0, π/2)`.
- **The turned search.** `rotatedMask(grid, mask, angleRad, within?)` resamples a mask onto a grid turned by
  `angleRad`. It has the same cell size and covers `within`'s bounding box, or the whole grid.
  - A turned cell is set when five sample points all fall on set cells of `mask`, and inside `within` when given. The
    points are its centre and its four corners, pulled in by 1% of a cell.
  - So the search errs small. At angle 0, the samples fall inside the cell itself and the turned mask equals the mask.
- **The largest clear rectangle.**
  - `largestClearRectangle(grid, mask, angleRad, within?)` is the maximal rectangle of set cells in `rotatedMask`,
    found by the histogram-and-stack method in `O(cells)`.
  - Its sides are whole cells. `length` is the longer side and `yawRad` is the angle of that side. The centre is mapped
    back to the plan.
  - It is exported for 0010.
- **Which angles are searched.** Angle 0, plus the room's axis when that is more than `TURN_MIN_RAD` (2°) from 0. The
  larger area wins.
- **The largest clear circle.** Its diameter is `2 × max(clearanceM)` over the room's `free` cells, and its centre is
  that cell's centre. `clearanceM` counts unknown floor as an obstacle (0004), so the circle lies on seen floor.
- **Obstacles per room.** Things whose `roomId` is the room are counted by box basis: measured, estimated (including
  `'facts'`), and unsized (no box).
- **The tool** is `free_space`, with inputs `place` (`placeArg`), `frame` (`frameArg`) and `room` (`roomArg`), all
  optional except as `resolvePlace` needs.
  - With no `room`, every room of every frame is answered, the Place frame first.
  - A frame whose grid is refused carries `refused`, with 0004's sentence unedited.
  - The tool itself refuses only when every frame asked about is refused, and it then passes the first sentence on
    unedited.
- **Notes**, verbatim where quoted:
  - Every answer: "Free floor is floor no scanned object stands on; objects the scans did not size are not subtracted,
    so free floor can read high."
  - A walk room: "This is the floor the walk saw, not a room outline: the room is likely larger."
  - An `'m-estimated'` frame: "Lengths are approximate metres (the runtime's estimate)."

## Before implementation

- 0004's `OccupancyGrid`, `buildOccupancyGrid`, `cellOf`, `centerOf` and `maskAreaM2`.
- 0003's `MapRoom`, `MapWall`, `SpatialThing`, `resolveRoom`, `minAreaRect`, `lengthValue` and `areaValue`, and
  `resolvePlace` and `roomArg` in `mcp_server.ts`.
- `server/agent_mcp/place_facts.ts`'s footprint grid (`scanFootprintCells`), for what a walk room's cells are.

## Open questions & answers

- Q: Should `resolveRoom` and `roomArg` live in 0003 beside `resolveThings`, since 0008, 0010 and 0011 take a room
  too? — A (decided at planning, 2026-11-29): yes. 0003 pins both, and this ticket imports them.
- Q: Why not search every 15°? — A (proposed): rooms are mostly rectangles along their walls. Two angles cost two
  passes, and twelve would cost twelve for little gain. Record a measured case here if one shows otherwise.
- Q: Should the rectangle keep clearance from walls and furniture? — A (proposed): no. "Clear" means nothing stands
  there. 0010 takes a `clearance` for an item.
- Q: The clear circle can pass through a door into the next room. — A (proposed): accepted. The centre is in the room
  and a door is open floor. The risk is noted below.

## Files impacted

- New: `server/agent_mcp/free_space.ts`, `tests/unit/server/agent_mcp_free_space.test.ts`.
- Changed: `server/agent_mcp/mcp_server.ts`, `tests/unit/server/agent_mcp_server.test.ts`,
  `docs/operations/AGENT_MCP.md`, `docs/factory/atlas.html`.

## Schema required

No stored schema. New types:

```ts
export const ROOM_WALL_NEAR_M = 0.3
export const TURN_MIN_RAD = (2 * Math.PI) / 180
export interface RotatedMask { angleRad: number; cellM: number; originA: number; originB: number; na: number; nb: number; cells: Uint8Array }
export interface ClearRectangle { center: PlanPoint; length: number; width: number; yawRad: number; areaM2: number }
export function roomAxis(frame: SpatialFrame, room: MapRoom): number
export function rotatedMask(grid: OccupancyGrid, mask: Uint8Array, angleRad: number, within?: readonly PlanPoint[]): RotatedMask
export function largestClearRectangle(grid: OccupancyGrid, mask: Uint8Array, angleRad: number, within?: readonly PlanPoint[]): ClearRectangle | null
export interface RoomFreeSpace {
  roomId: string; name: string | null; source: MapRoom['source']
  knownFloorM2: number; freeFloorM2: number; seenShare: number; freeShare: number
  largestClearRectangle: ClearRectangle | null
  largestClearCircle: { diameterM: number; center: PlanPoint } | null
  obstacles: { measured: number; estimated: number; unsized: number }
}
export function roomFreeSpace(frame: SpatialFrame, grid: OccupancyGrid, room: MapRoom): RoomFreeSpace
```

The answer turns every length and area into `lengthValue` and `areaValue`, gives `yawDeg` for `yawRad`, and names the
frame and its units.

## Definition of Done

- [ ] `free_space` answers each room of the fixture flat with known and free floor in m² and ft², its largest clear
  rectangle and circle, and its obstacles by basis.
- [ ] A turned room gets its rectangle along its walls, not across them.
- [ ] A `'session'` frame passes 0004's refusal on unedited.

## Tests

- [ ] An empty 4 m by 3 m room outline on the plan's axes, with no walls drawn: largest clear rectangle 4.0 by 3.0 m,
  within one cell.
- [ ] The same outline with its four walls: the rectangle shrinks by the walls' half thickness on each side, within one
  cell.
- [ ] The outline turned 30°: the rectangle is found at 30°, within two cells of 4.0 by 3.0. At angle 0 alone it is
  smaller.
- [ ] `rotatedMask` at angle 0 equals its mask.
- [ ] A 1 m sofa footprint in a corner: free floor drops by its area, within one cell's width around its edge.
- [ ] A rug and a ceiling light do not reduce free floor.
- [ ] The clear circle of an empty 3 m by 3 m outline with no walls is 3.0 m, within two cells.
- [ ] A walk room's `seenShare` is under 1, and its answer carries the walk note.
- [ ] A room by id, by name, and as "walked area"; an unknown or ambiguous room is refused with the rooms' ids and
  names.
- [ ] The `'session'` frame's refusal is unedited.
- [ ] `agent_mcp_server`: `free_space` is listed as read-only, and a stored address in a room name is redacted.

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/agent_mcp_free_space.test.ts tests/unit/server/agent_mcp_server.test.ts
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given the fixture flat, when an agent asks `free_space` for the living room, then it gets the free floor in m² and
  ft². It gets the largest clear rectangle beside the sofa, with its length and width in metres and feet. It is told
  how many of the room's obstacles were estimated.
- [ ] Given the unplaced scan's frame, then the answer for it is the grid's refusal, word for word.

## Risks / potential issues

- **Risk:** an estimated box in the wrong place hides real free floor, or leaves a phantom gap. — **Mitigation:**
  obstacles by basis in every answer, and the free-floor note.
- **Risk:** a floor-plan outline drawn past what the cloud saw counts as seen floor, so `seenShare` reads 1 for floor
  that nobody saw. — **Mitigation:** the answer says a room outline counts as seen in full. Tightening `known` is 0004's
  business, not this ticket's.
- **Risk:** the five-point sampling loses up to a cell on each side of a turned rectangle. — **Mitigation:** accepted.
  The search errs small, which is the safe direction for "will it fit".
- **Risk:** the clear circle's centre is in the room but its edge reaches through a door. — **Mitigation:** accepted.
  The answer gives the centre, so an agent can see where it is.

## Subtasks

1. [ ] `roomAxis`, with tests.
2. [ ] `rotatedMask` and `largestClearRectangle`, with tests.
3. [ ] `roomFreeSpace`, the clear circle and obstacle counts.
4. [ ] The `free_space` tool, its protocol tests, and the docs row and "How the figures are reached" line.
