> **Type:** Backend and Docs
> **Wave:** 21-spatial-map-agent-tools
> **Branch:** `feat/agent-place-readiness`
> **Commit style:** `feat(agent-mcp): summary`
> **Design:** this ticket is the spec
> **Dependencies:** None

## Goal

Tell the owner, through their agent, why a Place's counts are high and what to do about it.

- `describe_place` gains a `readiness` block. It lists:
  - which scans are not placed in the Place, and why;
  - which scans are earlier autosaves of a walk that a later scan holds in full;
  - which scans have no geometry to measure.
- It also gives the clean-up steps, in the editor's own words.
- Superseded autosaves stop being counted. Each later autosave of a walk holds everything the earlier ones held.

## Non-goals

- Do not move, delete, place or recalibrate any scan. Every tool stays read-only.
- Do not change the editor, the scanner or the world file.
- Do not guess that a scan is a test from its name or date. Readiness reports only what the records say.
- Do not change how placed scans are matched (0001 does that), or what counts as placed (`isInPlaceFrame`).

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies. No new setting, record or route.
  - What counts as placed is `scanTakesPartInThingMatching` (which calls `isInPlaceFrame`,
    `src/world/frame-generations.ts`), unchanged.
  - The reason a scan is not placed is read from the same fields `isInPlaceFrame` reads (`calibrationMethod`,
    `calibrationStatus`, `calibrationOutsidePlaceFrame`).
  - Whether a scan is an autosave is the sidecar's `autoSaved`, which `src/export/gltf.ts` writes.
  - Its walk is `ScanManifest.sessionId`.
- **Module.** `server/agent_mcp/place_readiness.ts`, pure, exporting `placeReadiness(scans: readonly ScanInput[])`.
- **Why a scan is not placed.** One reason per scan, the first that applies, each a fixed sentence:
  - `'never-calibrated'`: no `calibrationMethod`;
  - `'one-point'`;
  - `'known-distance'`: it fixes a size, not where the scan stands;
  - `'own-pair'`: two points, but `calibrationOutsidePlaceFrame`;
  - `'uncalibrated-status'`.
- **Superseded autosave.** A scan is superseded when all three hold:
  1. its sidecar has `autoSaved: true`;
  2. another scan in the same Place has the same `sessionId` and a later `capturedAt`;
  3. both stand in the same frame: both placed, or both not placed.

  A superseded scan is listed in `readiness.superseded`, and `placeObjects`, `estimateFloorArea` and
  `estimateSeating` skip it. Its scan entry in `describe_place` stays, with `superseded: true`.
- **Already in the code (2026-12-12).** Counting no longer waits for this ticket: `walkEnds`
  (`server/agent_mcp/place_facts.ts`) pairs an autosave with the later save that holds it, and use it for
  `readiness.superseded` too. A shared `sessionId` alone misses most autosaves, since each save of a streamed walk opens
  a new camera-frame session, so it also matches the saves' identical sighting positions. For the same reason a later
  save's floor plan covers only the walk since the one before, so the floor area skips no scan: it counts shared floor
  once.
- **No geometry.** A scan with no floor plan, no floor plane and no camera path. Its floor area cannot be measured.
- **Steps.** `readiness.steps` holds only the steps that apply, in this order. Each is one sentence that names the
  control as `docs/product/UI_MANUAL.md` names it:
  1. superseded autosaves can be removed in the editor, or left, since they are no longer counted;
  2. scans of another building belong in their own Place. Since #333 a building is one Place and its rooms are its
     Areas, so a scan filed under no Area is named here, with the step to file it under its room. `count_objects`
     and `inventory` count such a scan's objects apart;
  3. scans that are not placed are counted one by one. Placing them means the two-point ground calibration when
     scanning (see the Open questions on placing after the fact);
  4. scans with no geometry give no floor area.
- **Shape.** `readiness` sits beside `scans` in `describe_place`, and `estimate_floor_area` and `estimate_seating`
  copy its one-line `summary`. Everything goes through `answer()`. Scan names can carry anything a person typed, so
  they are cut like any other answer.
- **Docs.** `docs/operations/AGENT_MCP.md` gains a section, "Getting good answers", with the same steps. Its
  "How the figures are reached" says superseded autosaves are not counted.

## Before implementation

- `src/export/gltf.ts`, wherever `autoSaved` is written, and `src/ar/reanchor-host.ts`. Confirm two things, and record
  them below:
  - an autosave holds the whole scan so far;
  - a re-anchor or an End scan starts a new `sessionId`.
- `src/world/frame-generations.ts` (`isInPlaceFrame`, `PlaceFrameFacts`) and `server/thing_match.ts`
  (`scanTakesPartInThingMatching`).
- `docs/product/UI_MANUAL.md`, for how a person deletes a scan, assigns a scan to a Place or Area (the left drawer's
  Places section), and calibrates a scan.
- `server/agent_mcp/place_facts.ts`, `mcp_server.ts`, and the agent MCP tests.

## Open questions & answers

- Q: Can a scan be placed in the Place after it was taken, for example by place-register or a re-anchor? — OPEN. Read
  the place-register job and the UI manual. If one can be, step 3 names it. If none can, step 3 says to rescan with the
  calibration, and not to throw away the walk, which still answers questions in its own frame.
- Q: Can the editor move a scan to another Place, as opposed to another Area of the same Place? — OPEN. If it cannot,
  step 2 says to pick the right Place in the scanner before the next scan, and the wave README gains a deferred item.
- Q: Should a superseded autosave also leave the floor-area answer's per-scan list? — A (proposed): yes, it leaves the
  list, and `readiness` names it, so a walk is not listed twice.
- Q: Could a later autosave miss something the earlier one had, such as an object a person deleted on the phone?
  — A (proposed): then the later one is right, because the person removed it.

## Files impacted

- New: `server/agent_mcp/place_readiness.ts`, `tests/unit/server/agent_mcp_place_readiness.test.ts`.
- Changed:
  - `server/agent_mcp/place_facts.ts` (skip superseded scans), `server/agent_mcp/mcp_server.ts`;
  - `tests/unit/server/agent_mcp_place_facts.test.ts`, `tests/unit/server/agent_mcp_server.test.ts`;
  - `docs/operations/AGENT_MCP.md`, `docs/factory/atlas.html`.

## Schema required

No stored schema. Answer types in `place_readiness.ts`:

```ts
export type NotPlacedReason = 'never-calibrated' | 'one-point' | 'known-distance' | 'own-pair' | 'uncalibrated-status'
export interface PlaceReadiness {
  scans: number
  placedInPlace: number
  notPlaced: Array<{ scan: string; name: string; capturedAt: string | null; reason: NotPlacedReason; why: string }>
  superseded: Array<{ scan: string; name: string; supersededBy: string }>
  withoutGeometry: Array<{ scan: string; name: string }>
  /** Scans filed under no Area (scanArea, place_queries.ts, gives null). */
  notInArea: Array<{ scan: string; name: string }>
  /** One sentence: how far to trust this Place's counts and why. */
  summary: string
  steps: string[]
}
export function placeReadiness(scans: readonly ScanInput[], areas: readonly PlaceArea[]): PlaceReadiness
export function supersededScanIds(scans: readonly ScanInput[]): Set<string>
```

Each list is capped at 25, with a count of the rest.

## Definition of Done

- [ ] `describe_place` on a Place of 20 scans, none placed and some of them autosaves of one walk, says so in its
  `summary`, lists them, and gives only the steps that apply.
- [ ] Superseded autosaves are no longer counted in objects, seats or floor area.
- [ ] The Open questions are answered from the code, and the steps match the UI manual.

## Tests

- [ ] Every `NotPlacedReason`, from a manifest with exactly those fields.
- [ ] Superseded: three autosaves of one session plus a manual save of another give two counted scans.
- [ ] An autosave and a later scan of the same session in different frames are both kept.
- [ ] Counts: the objects of three cumulative autosaves count once.
- [ ] Steps: a Place with everything placed and no autosaves has no steps, and its summary says the counts merge
  across scans.
- [ ] Protocol: `describe_place` carries `readiness`, redacts a stored address in a scan name, and caps the lists.

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/agent_mcp_*.test.ts
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given a copy of beta-glass's default Place on this PC (local only, never committed), when an agent asks "why are
  there so many objects?", then `describe_place` gives the reason in its `summary` and the steps to fix it.
- [ ] Given a Place whose scans are all placed, then `readiness.steps` is empty.

## Risks / potential issues

- **Risk:** an autosave that is not cumulative would lose objects if it were skipped. — **Mitigation:** the Before
  implementation check. If autosaves are not cumulative, superseding is dropped and readiness only lists them.
- **Risk:** the steps name a control that later moves or is renamed. — **Mitigation:** one sentence per step, with
  the manual's section named in the docs. A test checks that each step names a control the manual mentions.
- **Risk:** the owner reads "not placed" as "broken". — **Mitigation:** the summary says such scans still answer
  questions, each in its own frame.

## Subtasks

1. [ ] Answer the Open questions from the code and the manual, and record the answers here.
2. [ ] `placeReadiness`, `supersededScanIds` and their tests.
3. [ ] Skip superseded scans in counting, with tests.
4. [ ] `readiness` in `describe_place`, and the summary in the two estimate tools.
5. [ ] The "Getting good answers" docs, and the atlas.
