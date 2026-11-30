> **Type:** Backend
> **Wave:** 21-spatial-map-agent-tools
> **Branch:** `feat/agent-object-relations`
> **Commit style:** `feat(agent-mcp): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** 0003

## Goal

Answer "Is the lamp on the desk?", "What is on the desk?" and "What is against this wall?" as facts with their numbers.
`object_relations` gives an object's relations: on, under, inside, next to, against a wall, reaches the ceiling, and in
which room. Every threshold is a fixed number of metres.

## Non-goals

- Do not add distances or sizes beyond each fact's own numbers. That is 0006 and 0008.
- Do not name walls by compass direction. A frame has no compass. Walls are named by id, length and room.
- Do not infer what an object is used for, or relations from words in its description.
- Do not compare objects across frames.
- Do not change 0003's `restsOn`, `restingSupport` or any 0003 helper.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies. This ticket reuses:
  - 0003's map: `resolveThings`, `restsOn` and the surfaces whose `MapSurface.thingId` names a Thing;
  - 0003's geometry: `restingSupport`, `boxGap`, `footprintOverlap`, `wallGap`, `isAgainstWall`,
    `nearestSideLength`, `AGAINST_WALL_M`, `AGAINST_WALL_ALONG_M`, `footprint`, `boxBottom`, `boxTop`,
    `isMeasuredBasis`, `weakerBasis` and `lengthValue`.

  It adds no setting, route, job or stored data.
- **Module.** `server/agent_mcp/spatial_relations.ts`, pure.
- **Thresholds.** These are metres, used only in a metre frame (`'m'` or `'m-estimated'`). openreality's relations use
  unitless thresholds (1.5 and 3.0). The comparison found those should be avoided, because the same number means
  different things in different scenes.
- **The relations.** A fact is `{ subject, relation, object }`. The tolerance `tol` is `ON_GAP_MEASURED_M` (0.05)
  when both boxes are measured, and `ON_GAP_ESTIMATED_M` (0.15) otherwise.
  - **`on`.**
    - A rests on B when `A.restsOn` is a surface whose `thingId` is B. This is Thing-on-Thing, through the top face of
      a Thing in `SURFACE_LABELS`.
    - Otherwise the surface's label, or "floor", is the object of the fact.
  - **`under`.** A is under B when `boxTop(A) ≤ underside(B) + tol` and `footprintOverlap(A, B) ≥ UNDER_OVERLAP_MIN`.
    `underside(B)` is:
    - `boxTop(B) − TABLE_TOP_THICKNESS_M` when B has a `'thing-box'` surface;
    - otherwise `boxBottom(B)` when it is more than `RAISED_MIN_M` above the floor;
    - otherwise undefined, and nothing is under B.
  - **`inside`.** A is inside B when all of these hold:
    - `footprintOverlap(A, B) ≥ INSIDE_OVERLAP_MIN`;
    - `boxBottom(A) ≥ boxBottom(B) − tol`;
    - `boxTop(A) ≤ boxTop(B) + tol`;
    - A does not rest on B. A laptop on a desk is `on`, never `inside`.
  - **`next_to`.** `boxGap(A, B).horizontalM ≤ NEXT_TO_GAP_M`, and `verticalM` is 0 (the height ranges overlap), and
    neither `on`, `under` nor `inside` holds between the two.
  - **`against_wall`.** 0003's `isAgainstWall(A, wall.a, wall.b)` with its default: `wallGap.gapM ≤ AGAINST_WALL_M`
    (0.15 m), and `alongM ≥ min(AGAINST_WALL_ALONG_M, nearestSideLength / 2)`.
    - The second condition keeps a box just past a wall's end from counting. It is openreality's "within the wall's
      real extent" (`imported_objects.py`, lines 652 to 696).
    - 0010 uses the same function for placements, with a stricter length along the wall.
  - **`reaches_ceiling`.** `floorY + room.ceilingHeightM − boxTop(A) ≤ CEILING_GAP_M`. Only when both are known.
  - **`in_room`.** From `roomId`: the room's name, "walked area", or "unnamed room".
- **Numbers and basis.** Each fact carries its numbers:
  - `gap` (`boxGap.gapM` or `wallGap.gapM`, through `lengthValue`);
  - `overlap`, 0 to 1, rounded to 0.01;
  - `along`, through `lengthValue`;
  - `ceilingGap`, through `lengthValue`.

  It also carries `basis`: `'measured'` only when every box the fact rests on is measured. A wall counts as measured.
  A Thing with no box takes part only in `in_room`.
- **`'session'` frames.** Only `in_room` is given, with this note, verbatim: "This scan is in session units, not
  metres, so only the room is given: the other relations use distances in metres."
- **The tool.** `object_relations`:
  - Inputs:
    - `place`;
    - `object` (`thingArg`), which may also be a wall id from `get_spatial_map`;
    - `other` (optional, `thingArg`);
    - `relation` (optional), one of the seven relation names;
    - `frame` (`frameArg`).
  - Without `other`, the answer gives facts in both directions: what the object is on, under, inside or next to, and
    what is on it, under it, inside it or next to it. With a wall id, it gives the Things against that wall.
  - With `other`, it gives only the facts between the two, and their `boxGap`.
  - Caps:
    - `RELATIONS_MAX_SUBJECTS` matches of `object`, each with its own facts, and the answer says how many matched;
    - pairs only within one frame. A pair across frames is a note, not a fact;
    - at most `RELATIONS_MAX_FACTS` facts, with a `truncated` count.
  - Registered with `READ_ONLY` and answered through `answer()`. Unknown objects are refused as plain sentences.
  - Description, verbatim: "How objects stand relative to each other and to the room: on, under, inside, next to,
    against a wall, reaching the ceiling, and which room. Pass one object for all its relations, two for the relation
    between them, or a wall id from get_spatial_map for what stands against it."

## Before implementation

- 0003's `spatial_geometry.ts`, `spatial_map.ts` (surfaces with `thingId`, and `restsOn`) and the fixture.
- In openreality at `86f545d`, `imported_objects.py` lines 652 to 696 (placement facts) and its relation thresholds,
  to state the contrast in the module's header. The clone used for planning was a scratch copy: clone it again rather
  than look for it.
- `server/agent_mcp/mcp_server.ts`: `thingArg`, `frameArg`, `answer` and `refusal`.

## Open questions & answers

- Q: Does "under" mean A's top is below B's bottom? A table's box reaches the floor through its legs, so that never
  holds. — A (proposed): use `underside(B)` as pinned above. For a Thing with a top surface, it is the top minus
  `TABLE_TOP_THICKNESS_M`. For a raised Thing, it is its bottom. Any other Thing has nothing under it.
- Q: Must `inside` mean full containment? — A (proposed): `INSIDE_OVERLAP_MIN` = 0.9, because estimated boxes are
  rarely exact. The basis in the fact says when the boxes were estimated.
- Q: "Against the north wall"? — A (proposed): not in this ticket. A frame has no compass unless its Place is
  georeferenced, and 0003 does not carry a bearing. Walls are named by id, length and room. A follow-up could add
  bearings for a georeferenced Place.

## Files impacted

- New: `server/agent_mcp/spatial_relations.ts`, `tests/unit/server/agent_mcp_spatial_relations.test.ts`.
- Changed:
  - `server/agent_mcp/mcp_server.ts`;
  - `tests/unit/server/agent_mcp_server.test.ts`;
  - `tests/unit/server/agent_mcp_fixtures.ts`, adding a bookshelf with a book, a waste bin under the desk and a
    wardrobe, if it lacks them;
  - `docs/operations/AGENT_MCP.md`, `docs/factory/atlas.html`.

## Schema required

No stored schema. New types and constants:

```ts
export const NEXT_TO_GAP_M = 0.5
export const CEILING_GAP_M = 0.1
export const UNDER_OVERLAP_MIN = 0.3
export const INSIDE_OVERLAP_MIN = 0.9
export const TABLE_TOP_THICKNESS_M = 0.05
export const RAISED_MIN_M = 0.15
export const RELATIONS_MAX_SUBJECTS = 5
export const RELATIONS_MAX_FACTS = 50

export type RelationName = 'on' | 'under' | 'inside' | 'next_to' | 'against_wall' | 'reaches_ceiling' | 'in_room'
type Length = ReturnType<typeof lengthValue>
export interface RelationFact {
  subject: { id: string; label: string }
  relation: RelationName
  /** A Thing, a wall, the floor, a surface's label, a room, or the ceiling. */
  object: { kind: 'thing' | 'wall' | 'floor' | 'surface' | 'room' | 'ceiling'; id: string | null; label: string }
  gap?: Length; overlap?: number; along?: Length; ceilingGap?: Length
  basis: 'measured' | 'estimated' | null
}
export type RelationsResult = {
  frame: string; units: MapUnits; matched: number
  facts: RelationFact[]; truncated?: number; notes: string[]
} | { refused: string }

export function relationsOf(frame: SpatialFrame, subject: SpatialThing, filter?: RelationName): RelationFact[]
export function relationsBetween(frame: SpatialFrame, a: SpatialThing, b: SpatialThing): RelationFact[]
export function thingsAgainstWall(frame: SpatialFrame, wallId: string): RelationFact[] | null
export function objectRelations(map: SpatialMap, ref: string, opts?: { other?: string; relation?: RelationName; frameId?: string }): RelationsResult
```

## Definition of Done

- [ ] On the fixture, the laptop and the mug are `on` the desk, and "what is on the desk" lists both.
- [ ] The bin is `under` the desk, the book is `inside` the bookshelf, the bookshelf is `against_wall`, and the
  wardrobe `reaches_ceiling`.
- [ ] A `'session'` frame gives only `in_room`, with the note.
- [ ] The tool is in the agent MCP docs' tools table, and in "How the figures are reached", with every threshold.

## Tests

- [ ] `agent_mcp_spatial_relations`:
  - `on`: the laptop and the mug on the desk, the sofa on the floor, and the reverse direction from the desk;
  - `under`: the bin, with overlap ≥ 0.3, is under the desk; a chair beside the desk at overlap 0.2 is not; nothing is
    under the sofa;
  - `inside`: the book in the bookshelf; the laptop on the desk is never `inside` it;
  - `next_to`: a chair 0.3 m from the desk is; one 0.6 m away is not; stacked objects are not;
  - `against_wall`: the bookshelf 0.05 m from a wall, along 0.8 m, is. A box 0.1 m from the wall line but past the
    wall's end, along 0.1 m, is not;
  - `reaches_ceiling`: a wardrobe top 0.05 m under the ceiling does; with no `ceilingHeightM`, there is no fact;
  - `in_room` for every Thing, and "walked area" for a walk room;
  - `basis` is `'estimated'` when either box is;
  - a wall id lists what stands against it;
  - more than 5 matches gives 5 subjects and `matched`; a pair across frames gives a note and no fact;
  - the `relation` filter;
  - a `'session'` frame gives only `in_room`, with the note verbatim.
- [ ] `agent_mcp_server`:
  - the tool is listed as read-only;
  - an unknown object is refused with `isError`;
  - a stored address in an object's name is redacted.

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/agent_mcp_spatial_relations.test.ts tests/unit/server/agent_mcp_server.test.ts
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given the fixture flat, when an agent asks `object_relations` about the desk, then it learns what is on it and
  under it, what is next to it and which room it is in. Each fact has its gap or overlap and its basis.
- [ ] Given two objects in different frames, then the agent is told that they are not in one frame, and gets no fact.

## Risks / potential issues

- **Risk:** estimated boxes make wrong facts ("the mug is next to the lamp" across a room). — **Mitigation:** the
  thresholds are metres, the wider tolerance applies to estimated boxes, and every fact's basis and numbers go to the
  agent.
- **Risk:** a Thing in `SURFACE_LABELS` that has no top surface (a stool with a cushion) makes `under` claims.
  — **Mitigation:** `under` needs an overlap of at least 0.3, and the facts carry the numbers.
- **Risk:** "against the wall" misses furniture when two placed scans' walls disagree by a few centimetres.
  — **Mitigation:** `AGAINST_WALL_M` is 0.15 m, and the wall fact names its wall id, so the agent can check it with
  `measure`.
- **Risk:** large Places make all-pairs facts slow. — **Mitigation:** facts are computed only for the matched subjects,
  at most 5, against their own frame. The test times a 300-object Place, and the time is logged.

## Subtasks

1. [ ] Relation predicates, with tests on boxes.
2. [ ] `relationsOf`, `relationsBetween` and `thingsAgainstWall` on the fixture.
3. [ ] `objectRelations` with its caps and the session-frame rule.
4. [ ] Tool registration and protocol tests.
5. [ ] Docs.
