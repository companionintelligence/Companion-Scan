> **Type:** Backend
> **Wave:** 21-spatial-map-agent-tools
> **Branch:** `feat/agent-route`
> **Commit style:** `feat(agent-mcp): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** 0004

## Goal

Answer "How do I get from the desk to the front door, and how narrow is the way?". Plan a walking route across the
floor the scans saw, between an object, a room or a door and another, or to the nearest door. Say how long it is,
where it is narrowest and what stands there, and which rooms and doors it passes. Say plainly that it is not a safety
assessment.

## Non-goals

- Do not certify a way out, or call any door an exit, a fire exit or a way outside.
- Do not plan through floor the scans never saw, through a window, or across frames.
- Do not plan for wheelchairs, robots or stairs. There is one clearance, a person's (`CLEARANCE_M`, 0004).
- Do not store a route, draw it, or change the grid.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies. Nothing is stored or configured.
  Reused as they are:
  - the `walkable` mask, `clearanceM`, `region`, `cellOf` and `centerOf` (0004);
  - `resolveThings`, `resolveRoom`, `thingArg`, `frameArg`, `footprint`, `lengthValue` and `pointInPolygon` (0003).
- **Module.** `server/agent_mcp/route_plan.ts`, pure.
- **Source.** openreality's `pathplan.py` (BSD-2-Clause) is credited in a comment, for its rules: A* on a grid
  inflated by clearance, "park beside" an object goal, and the line-of-sight shortcut. No code is translated. If any is,
  the wave README's credit rule applies.
- **Endpoints.** `resolveEndpoint(frame, ref)` tries, in order:
  1. `'exit'`, which is allowed only for `to`;
  2. a door's id;
  3. a room (0003's `resolveRoom`). A name that matches several rooms gives a refusal that lists them;
  4. an object (`resolveThings` within the frame). Several matching objects give a refusal that lists their ids.
- **Where each endpoint stands.**
  - An object stands at its box's centre, or else its position.
  - A room stands at its walkable cell with the largest `clearanceM`, the lowest index on a tie.
  - A door stands at its midpoint.
- **Snapping.** An endpoint whose cell is not walkable moves to the nearest walkable cell within `APPROACH_RADIUS_M`
  (1.5 m) of it, found by a ring search on the grid ("park beside", as openreality does). The answer gives how far each
  end moved.
- **The search.**
  - A* on `walkable`, 8-connected. A diagonal step needs both of its orthogonal neighbours walkable, so it cannot cut a
    corner.
  - Costs are in metres: `cellM` for a straight step and `cellM × √2` for a diagonal one.
  - The heuristic is octile distance. Ties break by lower index, so the same question gives the same route.
- **`'exit'`.** Dijkstra from the start over `walkable`, stopping at the first door whose snapped cell it reaches. That is
  the nearest door by path length. Windows never count.
- **Refusals**, each a sentence an agent can pass on:
  - the grid's own refusal, unedited;
  - an end with no walkable cell within 1.5 m: "Nothing within 1.5 m of <name> is open floor with 0.3 m of clearance
    on each side.";
  - ends in different regions: "No way with 0.3 m of clearance on each side joins these two on the floor the scans saw:
    a door may be shut, narrower than 0.6 m, or unseen.";
  - `'exit'` in a frame with no door: "The scans of this frame found no door.";
  - an A* failure within one region, as a guard: the same sentence as different regions.
- **The narrowest point.**
  - `2 × min(clearanceM)` along the path, and the cell where it is.
  - The answer names what stands nearest that cell, within `ROUTE_NEAR_OBSTACLE_M` (0.5 m): a Thing (by distance to its
    footprint), a door edge, or a wall.
  - A Thing with an estimated box is named as such: "an estimated box: the real gap may be wider or narrower".
  - A `widthTruncated` door is named as possibly wider.
- **Rooms and doors passed.**
  - Rooms are listed in order, by the cell centres along the path (`pointInPolygon`), with repeats collapsed.
  - Doors are listed in order, each counted once the path comes within `DOOR_CLEAR_M + cellM` of its segment.
- **Waypoints.**
  - A line-of-sight shortcut over `walkable` cells: from each waypoint, the farthest later path cell reachable by a
    straight supercover line.
  - Then at most `MAX_WAYPOINTS` (20). When there are more, 20 are kept, evenly spaced by path length, both ends
    included.
- **Estimated obstacles.** Things with an estimated or `'facts'` box within 0.5 m of the path are counted and named,
  with the frame's `estimatedObstacles` beside them.
- **The tool** is `route`, with inputs `place`, `frame` (`frameArg`), `from` and `to`. It is registered with
  `READ_ONLY` and answered through `answer()`. `thingArg` names objects only, so `from` and `to` have their own
  descriptions:
  - `from`: `z.string().describe('Where to start: an object (its id, or a word such as "desk"), a room (its id or name), or a door id from get_spatial_map.')`
  - `to`: the same, ending `'..., or "exit" for the nearest door the scans saw.'`
- **`INSTRUCTIONS` gains one sentence**, verbatim: "route plans a way across the floor the scans saw: it is not a safety
  assessment or a certified way out, and the door it calls nearest may not lead outside."
- **Notes.** Every answer says: "This is a way across the floor the scans saw, with 0.3 m of clearance on each side; it
  is not a safety assessment." An `'exit'` answer adds: "This is the nearest door the scans saw; it may not lead
  outside."

## Before implementation

- 0004's grid, especially how `walkable` dilates `blocked` and clears door spans.
- 0003's `resolveThings`, `resolveRoom`, `MapOpening` and `footprint`.
- In openreality at `86f545d`, `server/server/oreos/pathplan.py`: `astar`, `_line_clear`, `shortcut_path`,
  `classify_goal_cell` and `DEFAULTS_M["approach_radius"]`. The planning clone was a scratch copy, so clone it again.

## Open questions & answers

- Q: Why `APPROACH_RADIUS_M` = 1.5 m, where openreality uses 3.0 m? — A (proposed): openreality's figure was
  measured for a robot reaching objects across an office building, ceiling fixtures included. In a home, "beside the
  sofa" is within an arm's reach plus a step. An object with no open floor within 1.5 m is boxed in, and the answer
  should say so rather than route to a spot 3 m away.
- Q: Should `resolveRoom` move into 0003, so this ticket does not depend on 0009? — A (decided at planning,
  2026-11-29): yes. 0003 pins `resolveRoom` and `roomArg`.
- Q: A 0.6 m gap is the narrowest the grid lets through (two 0.3 m clearances). Is that too strict for a person?
  — A (proposed): keep `CLEARANCE_M` as 0004 pins it. The refusal says a door may be narrower than 0.6 m, so an agent
  can tell the owner why. Record measured cases here.
- Q: Should the narrowest width count unknown floor as an obstacle? — A (proposed): yes, as `clearanceM` does. A path
  along the edge of what the scans saw reads narrow, which errs safe, and the note says it is the floor the scans saw.

## Files impacted

- New: `server/agent_mcp/route_plan.ts`, `tests/unit/server/agent_mcp_route_plan.test.ts`.
- Changed: `server/agent_mcp/mcp_server.ts` (the tool and the `INSTRUCTIONS` sentence),
  `tests/unit/server/agent_mcp_server.test.ts`, `docs/operations/AGENT_MCP.md`, `docs/factory/atlas.html`.

## Schema required

No stored schema. New types:

```ts
export const APPROACH_RADIUS_M = 1.5
export const MAX_WAYPOINTS = 20
export const ROUTE_NEAR_OBSTACLE_M = 0.5
export type Endpoint =
  | { kind: 'thing'; thing: SpatialThing }
  | { kind: 'room'; room: MapRoom }
  | { kind: 'door'; door: MapOpening }
  | { kind: 'exit' }
export function resolveEndpoint(frame: SpatialFrame, ref: string): Endpoint | { refused: string }
export function snapToWalkable(grid: OccupancyGrid, p: PlanPoint, radiusM: number): { cell: number; movedM: number } | null
export function astar(grid: OccupancyGrid, start: number, goal: number): number[] | null      // cell indices
export function nearestDoor(grid: OccupancyGrid, frame: SpatialFrame, start: number): { door: MapOpening; path: number[] } | null
export function shortcut(grid: OccupancyGrid, path: readonly number[]): PlanPoint[]
export interface Narrowest {
  widthM: number; at: PlanPoint
  near: { kind: 'thing'; id: string; label: string; estimated: boolean } | { kind: 'door'; id: string; widthTruncated: boolean } | { kind: 'wall'; id: string } | null
}
export interface RouteResult {
  lengthM: number; narrowest: Narrowest
  rooms: string[]; doors: string[]; waypoints: PlanPoint[]
  startMovedM: number; goalMovedM: number
  estimatedObstaclesNear: Array<{ id: string; label: string }>
  summary: string
}
export function planRoute(frame: SpatialFrame, grid: OccupancyGrid, from: Endpoint, to: Endpoint): RouteResult | { refused: string }
```

`summary` is one sentence, for example: "About 7.4 m from the desk to door-1, through the hall; narrowest 0.72 m, beside
the bookshelf (an estimated box)." The answer gives every length through `lengthValue`, and names the frame and its units.

## Definition of Done

- [ ] `route` plans from the fixture flat's sofa to its desk through the 0.9 m door, with its length, narrowest point,
  rooms and doors.
- [ ] `to: 'exit'` gives the nearest door, with the note that it may not lead outside.
- [ ] Each refusal reaches the agent as pinned, and the instructions carry the safety sentence.

## Tests

- [ ] A* on an open 5 m grid: the length equals the octile distance, within one cell.
- [ ] No corner cutting: a diagonal past a blocked corner is not taken.
- [ ] The same question twice gives the same route.
- [ ] An L-shaped corridor shortcuts to three waypoints. A long winding route is cut to 20.
- [ ] Narrowest point:
  - the 0.9 m door reads 0.9 m (± one cell) and names the door;
  - a gap beside an estimated chair names the chair as an estimated box.
- [ ] A 0.55 m door leaves the two rooms in different regions, and the refusal says why.
- [ ] An object boxed in by furniture beyond 1.5 m is refused. One with open floor 1.0 m away moves there, and the answer
  gives 1.0 m.
- [ ] `'exit'`: with two doors, the nearer by path length wins, even when the other is nearer in a straight line.
- [ ] The `'session'` frame's refusal is unedited.
- [ ] No answer text contains the word "exit", except where the answer repeats the `to` it was given.
- [ ] `agent_mcp_server`: `route` is listed as read-only, the `INSTRUCTIONS` sentence is present, and a stored address in
  an object name is redacted.

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/agent_mcp_route_plan.test.ts tests/unit/server/agent_mcp_server.test.ts
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given the fixture flat, when an agent asks for a route from the sofa to the desk, then it gets a length in metres
  and feet, the narrowest width and what stands there, the rooms and the door passed, and the safety note.
- [ ] Given a request for the way out, then the answer names the nearest door the scans saw, and says that the door may
  not lead outside and that this is not a safety assessment.

## Risks / potential issues

- **Risk:** an agent presents the route as a fire exit. — **Mitigation:** the `INSTRUCTIONS` sentence, the note on
  every answer, and no word "exit" in the answer except the input value.
- **Risk:** an estimated box in the wrong place closes a real way, or opens a false one. — **Mitigation:** estimated
  obstacles near the route are named, and so is the one at the narrowest point.
- **Risk:** placed scans that disagree by a few centimetres narrow a door below 0.6 m. — **Mitigation:** the refusal
  names a narrow door as one possible cause. Placement error is a known limit (0004).
- **Risk:** A* over a 1,000,000-cell grid is slow. — **Mitigation:** the grid cap (0004) and a binary heap. The test logs
  the time on the fixture.

## Subtasks

1. [ ] `resolveEndpoint` and `snapToWalkable`, with tests.
2. [ ] A* and `nearestDoor`, with tests.
3. [ ] The narrowest point, rooms and doors passed, and the shortcut.
4. [ ] The `route` tool, the `INSTRUCTIONS` sentence, its protocol tests, and the docs row and "How the figures are
   reached" line.
