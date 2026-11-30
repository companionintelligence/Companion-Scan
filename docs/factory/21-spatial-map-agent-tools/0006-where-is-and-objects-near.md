> **Type:** Backend
> **Wave:** 21-spatial-map-agent-tools
> **Branch:** `feat/agent-where-and-near`
> **Commit style:** `feat(agent-mcp): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** 0003

## Goal

Answer "Where is my laptop?" and "What is next to the sofa?" from the spatial map.

- **`find_object` (#335) gains `spatial`.** For each object it finds, it adds the room it stands in, what it rests on,
  and the larger objects near it.
- **A new tool, `objects_near`,** lists the objects within a distance of one object. Distances are measured between
  their boxes, not their centres.

As first drafted, this ticket added a `where_is` tool. Main's `find_object` landed first and already answers which
object, in which Area and when it was last seen, so this ticket adds only what the map knows.

## Non-goals

- Do not add a second finding tool, or change how `find_object` matches (`findObjects`,
  `server/agent_mcp/place_queries.ts`).
- Do not add relations beyond 0003's `restsOn`. Under, inside and against a wall are 0007.
- Do not measure sizes or rooms. That is 0008.
- Do not compare objects across frames. An object seen in two frames is two entries, each naming its frame.
- Do not read photos or call the vision model.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies. This ticket reuses:
  - `find_object`, its matching (`findObjects`) and its output schema (`findObjectOutput`,
    `server/agent_mcp/tool_schemas.ts`), which it extends;
  - 0003's map (`buildSpatialMap`, `resolveThings`) and geometry (`boxGap`, `isMeasuredBasis`, `weakerBasis`);
  - main's answer contract (`server/agent_mcp/answer_contract.ts`) for every length;
  - `labelCounts` (`place_facts.ts`).

  It adds no setting, route, job or stored data.
- **Module.** `server/agent_mcp/spatial_queries.ts`, pure.
- **`find_object` gains `spatial`.** For each returned object, when the map holds its Thing:
  - **`frame`:** `'place'`, or the scan id of a scan frame.
  - **`room`:** the map room with its `id` and `name`. A room drawn from a scan filed under an Area also carries the
    `area` (`areaRef`), as the wave README pins. `"walked area"` for a `'walk'` room, `"unnamed room"` for a room with
    no name, and null when `roomId` is null.
  - **`restsOn`**, in words:
    - "on the floor";
    - "on the <label>". The label is that of the surface's Thing when `MapSurface.thingId` is set, and otherwise the
      surface's own label;
    - null when `restsOn` is null.
  - **`landmarks`:** up to `LANDMARK_COUNT` other Things in the same frame that are larger, nearest first by
    `boxGap(match, other).gapM`. Larger means a box volume at least `LANDMARK_VOLUME_RATIO` times the match's, or
    category `'furniture'`.
    - Each landmark gives its id, its label, its gap as a contract figure (method `'box-gap'`), and its basis.
    - A pair where either side has no box uses the centre distance (method `'centre-distance'`) and has confidence
      `low`.
  - **`boxBasis`:** `'measured'` when `isMeasuredBasis(box.basis)`, `'estimated'` for any other box, and null with no
    box.
  - The map is built once per call, for the returned objects only. If it cannot be built, `spatial` is left out and a
    note says why. Never fail `find_object` because of the map.
- **`objects_near(place, object, radiusM?, limit?, frame?)`**:
  - `radiusM` defaults to `NEAR_DEFAULT_RADIUS_M` and is clamped to `NEAR_MAX_RADIUS_M`. `limit` defaults to, and is
    at most, `NEAR_MAX_RESULTS`.
  - The anchor is the first match of `resolveThings`. When the ref matches several Things, the answer says how many,
    which one it used, and the other ids.
  - The distance:
    - with both boxes, `boxGap(anchor, other).gapM` (method `'box-gap'`);
    - with one box, the centre distance minus half that box's `length`, never below 0 (method
      `'centre-distance'`, confidence `low`);
    - with neither, the centre distance (method `'centre-distance'`, confidence `low`).
  - It keeps distances within `radiusM`, nearest first, up to `limit`. Things in another frame are never compared.
  - In a `'session'` frame no radius in metres applies. The answer is the `NEAR_SESSION_COUNT` nearest, in unit
    `'session'`, with this note verbatim: "This scan is in session units, not metres, so no radius in metres applies:
    these are its nearest objects."
- **`METHODS` gains** `'box-gap'` ("the shortest distance between two objects' boxes") and `'centre-distance'` ("the
  distance between two objects' centres, one or both without a box").
- **The tool.** `objects_near` is registered with `READ_ONLY` and an `outputSchema` (`objectsNearOutput`), and
  answered through `answer()`. Its inputs are `place`, `object` (`thingArg`), `radiusM`, `limit` and `frame`
  (`frameArg`). Its description, verbatim: "The objects within a distance of one object (default 1 m, at most 3 m),
  nearest first, measured between their boxes, not their centres."

## Before implementation

- `find_object` in `server/agent_mcp/mcp_server.ts`, `findObjects`, `placeIndex` and `areaRef` in `place_queries.ts`,
  and `findObjectOutput` in `tool_schemas.ts`.
- 0003's `spatial_map.ts` and `spatial_geometry.ts`, and the fixture.
- `answer_contract.ts`: `figure`, `METHODS`, `weakestBasis`.

## Open questions & answers

- Q: Should `find_object` always build the map, or only when asked? — A (proposed): always, for the objects it
  returns, within 0003's timing budget of 250 ms. If 0003's measurement shows it is slower, add a `spatial: boolean`
  input that defaults to false, and record the numbers here.
- Q: The Place frame and an unplaced scan both saw the laptop. One entry or two? — A (proposed): two, as
  `find_object` already lists them, each with its own frame. Joining them needs that scan placed, which 0002's
  readiness explains.
- Q: Should "near" use the centre distance? — A (proposed): no. By centres, a lamp touching the end of a 2.1 m sofa is
  more than 1 m away. Box gaps are what a person means; centres are only the fallback, with low confidence.

## Files impacted

- New: `server/agent_mcp/spatial_queries.ts`, `tests/unit/server/agent_mcp_spatial_queries.test.ts`.
- Changed:
  - `server/agent_mcp/mcp_server.ts` (`find_object`'s answer, and the new tool);
  - `server/agent_mcp/tool_schemas.ts` (`findObjectOutput`, `objectsNearOutput`);
  - `server/agent_mcp/answer_contract.ts` (two `METHODS` tokens);
  - `tests/unit/server/agent_mcp_server.test.ts`;
  - `tests/unit/server/agent_mcp_fixtures.ts`, adding a floor lamp if it lacks one;
  - `docs/operations/AGENT_MCP.md`, `docs/factory/atlas.html`.

## Schema required

No stored schema. New types and constants:

```ts
export const LANDMARK_COUNT = 3
export const LANDMARK_VOLUME_RATIO = 2
export const NEAR_DEFAULT_RADIUS_M = 1.0
export const NEAR_MAX_RADIUS_M = 3.0
export const NEAR_MAX_RESULTS = 50
export const NEAR_SESSION_COUNT = 10

export interface Landmark { id: string; label: string; gap: Figure; basis: 'measured' | 'estimated' | null }
/** Added to each FoundObject (place_queries.ts) that the map holds. */
export interface SpatialContext {
  frame: string
  room: { id: string; name: string; area?: AreaRef } | null
  restsOn: string | null
  landmarks: Landmark[]
  boxBasis: 'measured' | 'estimated' | null
}
export interface NearItem { id: string; label: string; distance: Figure; basis: 'measured' | 'estimated' | null }
export type NearResult = {
  anchor: { id: string; label: string; otherMatches: string[] }
  frame: string; radius: Figure | null
  objects: NearItem[]; notes: string[]
} | { refused: string }

export function spatialContext(map: SpatialMap, thingId: string): SpatialContext | null
export function objectsNear(map: SpatialMap, ref: string, opts?: { radiusM?: number; limit?: number; frameId?: string }): NearResult
```

`FoundObject` gains `spatial?: SpatialContext`. `basis` in `NearItem` and `Landmark` is `weakerBasis` of the two boxes:
`'measured'` only when both are measured, and null when either has no box.

## Definition of Done

- [ ] `find_object` "laptop" on the fixture gives the office, "on the desk", and the desk as the first landmark, beside
  what it gave before.
- [ ] `objects_near` the sofa measures between boxes, and gives the nearest objects in a session frame.
- [ ] Both answers pass their output schemas.
- [ ] Both are in the agent MCP docs' tools table, and in "How the figures are reached".

## Tests

- [ ] `agent_mcp_spatial_queries`:
  - `spatialContext` for the laptop: the office room with its Area, "on the desk", landmarks led by the desk;
  - landmarks are only larger Things or furniture, nearest first by box gap, and have low confidence when one side has
    no box;
  - a Thing the map does not hold gives null.
- [ ] `objects_near`:
  - the fixture's floor lamp touches the sofa's end, so its gap is 0 although its centre is more than 1 m away;
  - the radius default, the clamp to 3.0, and the limit;
  - an anchor that matches several Things uses the first and lists the others;
  - a `'session'` frame gives its 10 nearest in unit `'session'`, with the note verbatim.
- [ ] `agent_mcp_server`:
  - `find_object` still answers when the map cannot be built, with the note;
  - `objects_near` is listed as read-only, with its output schema;
  - a stored address in an object's name is redacted.

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/agent_mcp_spatial_queries.test.ts tests/unit/server/agent_mcp_server.test.ts
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given the fixture flat, when an agent calls `find_object` with "laptop", then it learns the Area and the last
  scan as before. It also learns the room, that the laptop is on the desk, and what is near it. Each fact names its
  frame.
- [ ] Given the sofa, when an agent calls `objects_near`, then it gets the objects within 1 m by their boxes, each as a
  figure with its basis.

## Risks / potential issues

- **Risk:** building the map makes `find_object` slow. — **Mitigation:** only the returned objects are placed in it,
  with 0003's timing budget, and the `spatial` input is the fallback.
- **Risk:** an estimated box puts a mug "on the floor". — **Mitigation:** 0003 gives null rather than a guess, and
  every entry carries its basis.
- **Risk:** an agent adds up the entries for two frames that are not placed. — **Mitigation:** each entry names its
  frame, and the notes say the frames do not compare.

## Subtasks

1. [ ] `spatialContext`, with tests.
2. [ ] `find_object`'s `spatial`, and its output schema.
3. [ ] `objectsNear`, including the session frame, and its tool and output schema.
4. [ ] Protocol tests and docs.
