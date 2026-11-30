> **Type:** Backend
> **Wave:** 21-spatial-map-agent-tools
> **Branch:** `feat/agent-will-it-fit`
> **Commit style:** `feat(agent-mcp): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** 0004, and 0009 (`rotatedMask`, `largestClearRectangle`, `roomAxis`)

## Goal

Answer "Will a 2.2 m sofa fit in the living room, and will it get through the door?". Given an item's size, find up to
three places in a room where its footprint stands on free floor. Check its height against the ceiling, and check
whether it passes each door of the room. When it does not fit, say how big the largest clear spot is.

## Non-goals

- Do not move, remove or rearrange existing furniture in the search.
- Do not model carrying an item around corners or through hallways (the moving-sofa problem). Each door is checked on
  its own.
- Do not search for a free spot outside a room's outline, or across frames.
- Do not store a placement or draw it. 0005's image is not changed.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies. Nothing is stored or configured.
  Reused as they are:
  - the `free` mask and `clearanceM` (0004);
  - `rotatedMask`, `largestClearRectangle` and `roomAxis` (0009);
  - `resolveRoom`, `roomArg`, `roomOpenings`, `isAgainstWall`, `MapOpening`, `MapWall`, `MapRoom`, `lengthValue` and
    `areaValue` (0003).
- **Module.** `server/agent_mcp/fit_check.ts`, pure.
- **Inputs.**
  - `length`, `width` and `height` are numbers, each above 0 and at most 20 m once converted.
  - `unit` is one of `'m'`, `'cm'`, `'mm'`, `'in'` or `'ft'`, and defaults to `'m'`.
  - `room` (`roomArg`) is optional. Without it, every room of the frame is searched.
  - `clearance` is in the same `unit`, and defaults to 0.
  - `againstWall` is a boolean, and defaults to false.
  - `place` and `frame` are as everywhere else.
  - `toMetres`: cm ÷ 100, mm ÷ 1000, in × 0.0254, ft × 0.3048.
- **The footprint in cells.** `ceil(length / cellM)` by `ceil(width / cellM)`, plus `ceil(clearance / cellM)` cells on
  every side. Rounding up errs on the side of not fitting.
- **The search.** On `rotatedMask(grid, grid.free, roomAxis(frame, room), room.polygon)`:
  - build a summed-area table of the unset cells;
  - a window fits when its sum is 0;
  - try both turns of the footprint, with the length along the room's axis and across it. That is 0° and 90° to the
    room's longest wall.
- **Smallest clearance.** The widest whole-cell margin, up to `MAX_CLEARANCE_SEARCH_M` (1.0 m), that the summed-area
  table still finds clear around the footprint.
- **Ranking.**
  - Placements are ranked by smallest clearance, largest first.
  - With `againstWall`, only placements whose long side is against a wall are kept. A placement is a `LevelBox` with
    `basis: 'manual'`, its box set by the question. It is against a wall when 0003's `isAgainstWall(box, wall.a,
    wall.b, 0.5 × length)` holds. That is the rule 0007 uses for objects, with a stricter length along the wall, since
    an item placed against a wall should have most of its long side there.
  - At most `MAX_PLACEMENTS` (3) are kept, and no two of them may have centres within half the item's length of each
    other.
- **Height.**
  - `'fits'` when `height ≤ room.ceilingHeightM`.
  - `'too-tall'` when it is above.
  - `'unknown'` when the ceiling is not known.
- **Doors of a room.** The openings of kind `'door'` among 0003's `roomOpenings(frame, room)`, the openings within
  0.3 m of the room's outline. 0008 lists a room's doors with the same function.
- **The door check.**
  - Sort the item's sides so that `a ≤ b ≤ c`. It passes a door when `a ≤ width` and `b ≤ height`, where `width` is the
    opening's `widthM`.
  - `height` is `topY − bottomY` when both are known. Otherwise it is `ASSUMED_DOOR_HEIGHT_M` (2.0 m), and the check
    says it assumed it.
  - A `widthTruncated` door says it may be wider than stated.
- **`fits`.**
  - `true` when a placement was found and the height is not `'too-tall'`.
  - `false` when the height is `'too-tall'`, or when no placement was found in a room whose `seenShare` (0009) is 1.
  - `null` when no placement was found in a room the scans saw only in part, a walk room: the item may still fit on floor
    nobody saw.
  - With no `room`, these apply across all the rooms searched: `true` when any room has a placement, `false` when none
    does and every room was seen in full, and otherwise `null`.
- **Largest clear spot.** When there is no placement, `largestClear` is the room's `largestClearRectangle` at angle 0
  and at the room's axis, whichever is larger.
- **The tool** is `will_it_fit`, registered with `READ_ONLY` and answered through `answer()`. The grid's refusal passes
  on unedited.
- **Notes**, verbatim where quoted:
  - Always: "Placements use the floor the scans saw and leave existing furniture where it is."
  - When any door was checked: "The door check takes each door on its own; carrying an item around a corner or along a
    hallway is not checked."
  - When the door height was assumed: "Door height was not measured; 2.0 m was assumed."
  - The count of estimated obstacles in the searched rooms, from 0009's per-room counts.

## Before implementation

- 0009 (`free_space.ts`) as built, especially `rotatedMask`'s cell layout and the five-point sampling.
- 0004's `free` and `clearanceM`, and 0003's `MapOpening` (`bottomY`, `topY`, `wallId`, `widthTruncated`) and `wallGap`.
- `estimate_seating` in `mcp_server.ts`, for how an existing tool says "short by".

## Open questions & answers

- Q: Should the door check also try the item with its longest side across the door (`c ≤ width`)? — A (proposed):
  no. `a ≤ width` with `b ≤ height` is the most forgiving way to carry an item, and anything that passes another way
  passes that way too.
- Q: A door wider than it is tall? — A (proposed): not handled. Doors are taller than they are wide. Record a case here
  if a scan shows otherwise.
- Q: Should "against a wall" share 0007's rule for Things? — A (decided at planning, 2026-11-29): yes. 0003 pins one
  function, `isAgainstWall`, and its constants. This ticket passes `0.5 × length` as the length along the wall.
- Q: Should a `clearance` given in feet keep feet in the answer? — A (proposed): no. Answers give metres and feet,
  through `lengthValue`, whatever the input unit.

## Files impacted

- New: `server/agent_mcp/fit_check.ts`, `tests/unit/server/agent_mcp_fit_check.test.ts`.
- Changed: `server/agent_mcp/mcp_server.ts`, `tests/unit/server/agent_mcp_server.test.ts`,
  `docs/operations/AGENT_MCP.md`, `docs/factory/atlas.html`.

## Schema required

No stored schema. New types:

```ts
export const ASSUMED_DOOR_HEIGHT_M = 2.0
export const MAX_PLACEMENTS = 3
export const MAX_CLEARANCE_SEARCH_M = 1.0
export type LengthUnit = 'm' | 'cm' | 'mm' | 'in' | 'ft'
export function toMetres(value: number, unit: LengthUnit): number
export interface ItemSize { length: number; width: number; height: number }   // metres
export interface Placement { roomId: string; center: PlanPoint; yawRad: number; smallestClearanceM: number; againstWall: boolean; wallId: string | null }
export interface DoorCheck { doorId: string; widthM: number; heightM: number; heightAssumed: boolean; widthTruncated: boolean; passes: boolean }
export interface FitResult {
  fits: boolean | null
  placements: Placement[]
  height: 'fits' | 'too-tall' | 'unknown'
  doors: DoorCheck[]
  largestClear: ClearRectangle | null
  notes: string[]
}
export function passesDoor(item: ItemSize, door: MapOpening): DoorCheck
export function findPlacements(frame: SpatialFrame, grid: OccupancyGrid, room: MapRoom, item: ItemSize, opts: { clearanceM: number; againstWall: boolean }): Placement[]
export function willItFit(frame: SpatialFrame, grid: OccupancyGrid, rooms: readonly MapRoom[], item: ItemSize, opts: { clearanceM: number; againstWall: boolean }): FitResult
```

The answer gives every length through `lengthValue`, `yawDeg` for `yawRad`, and the frame and its units.

## Definition of Done

- [ ] `will_it_fit` answers the fixture flat's living room with placements, the height check and a door check for the
  0.9 m door.
- [ ] An item too big for the room gets `fits: false` and the largest clear spot.
- [ ] A walk room with no placement gets `fits: null`, and the answer says why.

## Tests

- [ ] `toMetres` for every unit.
- [ ] An empty 4 m by 3 m room with walls:
  - a 2.0 by 0.9 m item fits, and its best placement is within two cells of the room's centre;
  - a 3.7 by 0.9 m item fits with a smallest clearance under 0.15 m;
  - a 4.2 by 1.0 m item does not fit.
- [ ] The 4 m by 3 m room turned 30°, from 0009's tests: a 3.5 by 2.5 m item fits only along the room's axis. A
  search on the plan's axes alone would find no place for it.
- [ ] `againstWall` keeps only placements whose long side lies along a wall.
- [ ] No two placements within half the item's length of each other.
- [ ] Doors:
  - a 0.85 by 0.6 by 2.0 m wardrobe passes the 0.9 m door;
  - a 1.0 by 1.0 by 2.1 m crate does not;
  - an estimated opening uses the assumed 2.0 m height and says so.
- [ ] Height: 2.6 m against a 2.4 m ceiling is `'too-tall'`; any height against an unknown ceiling is `'unknown'`.
- [ ] The `'session'` frame's refusal is unedited.
- [ ] `agent_mcp_server`: `will_it_fit` is listed as read-only, and it refuses a size of 0 and a size over 20 m.

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/agent_mcp_fit_check.test.ts tests/unit/server/agent_mcp_server.test.ts
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given the fixture flat, when an agent asks whether a sofa of 220 by 90 by 85 cm fits in the living room, then it
  gets `fits: true`, up to three places with their clearance in metres and feet, and whether the sofa passes the 0.9 m
  door.
- [ ] Given a 5.5 m item, then `fits` is false and the answer gives the largest clear rectangle in the room.

## Risks / potential issues

- **Risk:** an estimated box in the wrong place hides the only spot that fits, or offers a spot that is taken.
  — **Mitigation:** the count of estimated obstacles in every answer, and the placement note.
- **Risk:** the door check says yes and the sofa still sticks in a hallway turn. — **Mitigation:** the turning note,
  every time a door is checked.
- **Risk:** rounding the footprint up by a cell rejects an item that would just fit. — **Mitigation:** accepted. The
  answer errs toward "no", and it gives the largest clear spot so the agent can judge.
- **Risk:** door heights from estimated openings are assumed. — **Mitigation:** the check says so whenever it assumed
  one.

## Subtasks

1. [ ] `toMetres` and `passesDoor`, with tests.
2. [ ] The summed-area search, smallest clearance and ranking, with tests.
3. [ ] `willItFit`, the height check and the `fits` rule.
4. [ ] The `will_it_fit` tool, its protocol tests, and the docs row and "How the figures are reached" line.
