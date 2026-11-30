> **Type:** Backend
> **Wave:** 21-spatial-map-agent-tools
> **Branch:** `feat/agent-measure`
> **Commit style:** `feat(agent-mcp): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** 0003

## Goal

Answer "How far is the bed from the window?", "How big is that desk?" and "How big is the living room?" with numbers
that carry their units and say what they rest on. `measure` covers three kinds:

- `between`: two objects, or an object and a wall, door or window;
- `size`: one object;
- `room`: one room.

## Non-goals

- Do not measure on point clouds, meshes or photos. Only the map's boxes, walls, openings and room polygons are used.
- Do not convert session units to metres, or guess a scale.
- Do not save a measurement. Nothing is stored, and the editor's measure tools are unchanged.
- Do not measure across frames.
- Do not give free floor or clear spots. That is 0009 and 0010.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies. This ticket reuses:
  - 0003's map: `resolveThings`, `resolveRoom`, `roomOpenings`, `roomArg`, `MapRoom`, `MapWall` and `MapOpening`;
  - 0003's geometry: `boxGap`, `wallGap`, `minAreaRect`, `isMeasuredBasis`, `weakerBasis`, `lengthValue` and
    `areaValue`;
  - `PlaceObject.sizeM`, for the vision model's size facts.

  It adds no setting, route, job or stored data.
- **Module.** `server/agent_mcp/spatial_measure.ts`, pure.
- **Units.** Every number goes through `lengthValue` or `areaValue`.
  - A `'session'` frame is measured in session units, with no feet, and carries this note, verbatim: "This scan is in
    session units, not metres: these numbers compare only with each other, within this scan." This follows openreality:
    measure, but never call the result metres.
  - An `'m-estimated'` frame carries: "Approximate metres: the AR runtime estimated this scan's scale."
- **`between`.** `object` is required. `other` is one of:
  - a Thing ref;
  - a wall, door or window id from `get_spatial_map`;
  - the word `wall`, `door` or `window`, meaning the nearest one in the object's frame.

  What it gives:
  - **Thing to Thing:** `centreDistance`, the 3D distance between box centres (else positions). With both boxes it
    also gives `gap`, `horizontalGap` and `verticalGap` from `boxGap`. With either box missing it gives only
    `centreDistance`, marked "between centres only".
  - **Thing to wall or opening:** `wallGap(box, a, b).gapM`. The answer names the wall or opening by id, its length or
    width, and the opening's `source` and `widthTruncated`.
    - With no box, it gives the distance from the Thing's position to the segment (`pointSegmentDistance`, in this
      module), marked "from its centre".
    - The nearest is the one with the least distance.
  - **Basis:** `'measured'` only when every box involved is measured. Walls and openings count as measured, except an
    opening whose `source` is `'estimated'`.
- **`size`.** The `LevelBox`'s `length`, `width` and `height`, with its basis. A `'facts'` box is labelled "the vision
  model's estimate".
  - When any of `PlaceObject.sizeM`'s values differs from the box's matching side by more than `FACTS_DIFFER_SHARE`,
    the vision model's size is given beside the box's. The box's sides are matched to the facts' `length`, `width` and
    `height` as sorted horizontal sides and height.
  - With no box and no `sizeM`, it refuses: `No size is known for <label>: its scans measured no box and the vision
    model gave no size.`
- **`room`.**
  - The room is chosen by the first of these that names one:
    1. `room`, through 0003's `resolveRoom` (an id, then a name, then "walked area");
    2. the room of `object`;
    3. the frame's only room.

    When several rooms are possible and none is named, it refuses and lists the frame's rooms by id and name.
  - What it gives:
    - `area` (`areaValue`);
    - `perimeter` (`polygonPerimeter`, in this module);
    - `length` and `width`, from `minAreaRect(room.polygon)`;
    - `ceilingHeight`, or null;
    - `doors`, each with its id, `width`, `source` and `widthTruncated`;
    - `windows`, a count.
  - Doors and windows come from 0003's `roomOpenings(frame, room)`: the openings whose segment lies within 0.3 m of
    the room's outline.
  - A `'walk'` room gives its area only, with this note, verbatim: "Walked area: the floor the walk saw, not a room
    outline, so it has no length, width or doors."
- **Refusals**, each a plain sentence:
  - an unknown object, room or id;
  - a kind without what it needs. `between` needs `object` and `other`, and `size` needs `object`;
  - a pair in different frames: `<A> and <B> are in different frames (<scan id> is not placed in this Place), so the
    distance between them is not known.`
  - When a ref matches several Things, the first is measured, and the answer lists the other ids.
- **The tool.** `measure`:
  - Inputs:
    - `place`;
    - `kind`, `z.enum(['between', 'size', 'room'])`;
    - `object` (`thingArg`, optional);
    - `other` (`z.string().optional()`);
    - `room` (`roomArg`, 0003);
    - `frame` (`frameArg`).
  - Registered with `READ_ONLY` and answered through `answer()`. The answer names its frame.
  - Description, verbatim: "Measures, with units: the distance between two objects (between their boxes and between
    their centres), from an object to the nearest wall, door or window, an object's size, or a room's area, length,
    width, ceiling height and door widths. 'session' units are not metres."

## Before implementation

- 0003's `spatial_geometry.ts` and `spatial_map.ts`, and the fixture.
- `PlaceObject.sizeM` in `server/agent_mcp/place_facts.ts`.
- The editor's measure tools (`src/viewer/measure.ts`, `src/viewer/measure-area.ts`) for how they word their units.
  Read them only, and do not change them.
- `server/agent_mcp/mcp_server.ts`: `thingArg`, `frameArg`, `answer` and `refusal`.

## Open questions & answers

- Q: Should Thing to Thing with one box missing still give a gap? — A (proposed): no, only the centre distance,
  labelled. 0006's `objects_near` estimates a gap for ranking, but a figure from `measure` should not be one guessed
  side.
- Q: Should room length and width come from the polygon's bounding box? — A (proposed): from `minAreaRect`, so a room
  turned in the frame still reads 5 m by 4 m. An L-shaped room reads as its rectangle's sides, and the answer adds:
  "Length and width are of the smallest rectangle around the room."
- Q: Which openings belong to a room? — A (proposed): those that 0003's `roomOpenings` gives, within 0.3 m of its
  outline, so a door between two rooms belongs to both. 0010's doorway check reads the same function, which is why it
  lives in 0003 and not here.

## Files impacted

- New: `server/agent_mcp/spatial_measure.ts`, `tests/unit/server/agent_mcp_spatial_measure.test.ts`.
- Changed:
  - `server/agent_mcp/mcp_server.ts`;
  - `tests/unit/server/agent_mcp_server.test.ts`;
  - `tests/unit/server/agent_mcp_fixtures.ts`, adding a 1.2 m living-room window, a 2.5 m ceiling and a chair whose
    size facts differ from its box, if it lacks them;
  - `docs/operations/AGENT_MCP.md`, `docs/factory/atlas.html`.

## Schema required

No stored schema. New types and constants:

```ts
export const FACTS_DIFFER_SHARE = 0.2

type Length = ReturnType<typeof lengthValue>
type Area = ReturnType<typeof areaValue>
export type MeasureKind = 'between' | 'size' | 'room'
export interface BetweenResult {
  kind: 'between'; frame: string; units: MapUnits
  from: { id: string; label: string }
  to: { kind: 'thing' | 'wall' | 'door' | 'window'; id: string; label: string; width?: Length; source?: 'scene-plane' | 'estimated'; widthTruncated?: boolean }
  centreDistance?: Length; gap?: Length; horizontalGap?: Length; verticalGap?: Length
  basis: 'measured' | 'estimated'; notes: string[]
}
export interface SizeResult {
  kind: 'size'; frame: string; units: MapUnits; object: { id: string; label: string }
  box: { length: Length; width: Length; height: Length; basis: 'measured' | 'estimated'; byVisionModel: boolean } | null
  visionModelSize?: { length?: Length; width?: Length; height?: Length }
  notes: string[]
}
export interface RoomResult {
  kind: 'room'; frame: string; units: MapUnits; room: { id: string; name: string | null; source: MapRoom['source'] }
  area: Area; perimeter: Length | null; length: Length | null; width: Length | null; ceilingHeight: Length | null
  doors: Array<{ id: string; width: Length; source: 'scene-plane' | 'estimated'; widthTruncated: boolean }>
  windows: number; notes: string[]
}
export type MeasureResult = BetweenResult | SizeResult | RoomResult | { refused: string }

export function pointSegmentDistance(p: PlanPoint, a: PlanPoint, b: PlanPoint): number
export function polygonPerimeter(points: readonly PlanPoint[]): number
export function measure(map: SpatialMap, input: { kind: MeasureKind; object?: string; other?: string; room?: string; frameId?: string }): MeasureResult
```

## Definition of Done

- [ ] `between`, `size` and `room` answer on the fixture with units and basis.
- [ ] A `'session'` frame is measured in session units, with no feet and the note.
- [ ] Every refusal is a plain sentence.
- [ ] The tool is in the agent MCP docs' tools table, and in "How the figures are reached".

## Tests

- [ ] `agent_mcp_spatial_measure`, `between`:
  - the sofa and the floor lamp: gap 0, with a centre distance over 1 m;
  - the desk and a chair, with the boxes' gaps;
  - `wall` finds the nearest wall, with its id and length;
  - `door` finds the 0.9 m door, with its source;
  - `window` finds the living-room window;
  - a Thing with no box gives centres only, and its wall distance is "from its centre";
  - a pair across frames is refused.
- [ ] `size`:
  - the desk is 1.4 × 0.7 × 0.75 m, measured;
  - the chair whose facts differ by more than 20% shows both sizes, and one within 20% shows the box only;
  - a `'facts'` box is labelled the vision model's estimate;
  - no box and no facts is refused.
- [ ] `room`:
  - the living room is 20 m² (215 ft²), with perimeter 18 m, 5 m × 4 m, the fixture's ceiling height, the 0.9 m door
    and 1 window;
  - the same room turned 30° in the frame still reads 5 m × 4 m;
  - a room by id, by name and by object;
  - several rooms with none named are refused with the list;
  - a walk room gives its area only, with the note verbatim.
- [ ] Units:
  - a `'session'` frame gives no feet and the note verbatim;
  - an `'m-estimated'` frame gives its note.
- [ ] `agent_mcp_server`:
  - the tool is listed as read-only;
  - a bad `kind` is rejected by the schema;
  - an unknown room is refused with `isError`;
  - a stored address in a room name is redacted.

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/agent_mcp_spatial_measure.test.ts tests/unit/server/agent_mcp_server.test.ts
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given the fixture flat, when an agent asks how big the living room is, then it gets 20 m² and 215 ft², 5 m by
  4 m, the ceiling height, and a 0.9 m door, all labelled metres.
- [ ] Given a scan in session units, when an agent measures two of its objects, then the numbers come with "session
  units, not metres", and no feet.

## Risks / potential issues

- **Risk:** an estimated box's size is read as a measurement. — **Mitigation:** every answer carries its basis, and a
  vision-model size that disagrees is shown beside it.
- **Risk:** a door between two rooms is listed in both. — **Mitigation:** that is intended, because each room has that
  door. The door's id is the same in both answers.
- **Risk:** `minAreaRect` overstates an L-shaped room's sides. — **Mitigation:** the note on how length and width are
  taken. The area is the polygon's own area, not the rectangle's.
- **Risk:** placement error between two placed scans makes a cross-room distance a few centimetres wrong.
  — **Mitigation:** the answer names the frame. Placement error is a known limit that 0002's readiness explains.

## Subtasks

1. [ ] `pointSegmentDistance` and `polygonPerimeter`, with tests.
2. [ ] `between`, `size` and `room` on the fixture.
3. [ ] Units, notes and refusals.
4. [ ] Tool registration and protocol tests.
5. [ ] Docs.
