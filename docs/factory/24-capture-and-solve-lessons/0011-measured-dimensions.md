> **Type:** Frontend, Backend and Docs
> **Wave:** 24-capture-and-solve-lessons
> **Branch:** `feat/floor-plan-measured-lengths`
> **Commit style:** `feat(floor-plan): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** None to build. Its agent answers extend wave 21's tools where they have landed, and its accuracy
> figures use main's wave 23 accuracy script (23/0007) once that has landed.

## Goal

Let a person's tape or laser measurement stand beside the scan's value, and find out how accurate our floor plans
really are. Canvas lets a customer submit verified dimensions that override the scan, and claims 1 to 2% against a
tape measure. We had no way to enter a measured length, and no accuracy figure at all.

This ticket covers three things:
- **Entering a measurement.** In the editor's floor-plan section, a person types the measured length of a wall, or a
  room's length or width. It is stored as an `EditPatch`.
- **Showing it.** The floor plan panel and the agent MCP give it as "measured by a person", beside the scan's value.
  When three or more measurements agree, the answer reports the scan's scale error.
- **Measuring accuracy.** Main's wave 23 (0007) plans the tape-measure check for RoomPlan and ARKit planes, with
  `scripts/room-accuracy.mjs <csv>` over a CSV kept outside the repository. This ticket writes that same CSV from the
  lengths people enter, for every runtime, and so adds no second report script or protocol.

## Non-goals

- Do not rescale a scan, a plan or a splat from measurements. The scale error is reported, never applied.
- Do not rewrite the floor-plan files (JSON, SVG, DXF). Measurements live in the world's patch log, and the files stay
  what the job drew.
- Do not add measuring by clicking on the drawing. Measurements are typed into a list of walls and rooms.
- Do not measure objects or heights here. Object facts already take a person's values (`facts` with source `'user'`).

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies:
  - A measurement is an `EditPatch` (`src/world/types.ts`) through the existing route,
    `POST /worlds/:slug/patches` (`server/main.ts`), on scope `'scan'` with `targetId` set to the scan's `scanId` and
    no `transform`. `patchTransformProblem` (`server/world/patch_validate.ts`) already accepts a scan patch without a
    transform.
  - `EditPatch` gains one optional field, `measurement`. No new scope, record, route or setting.
  - Searched first:
    - `facts` holds object facts in millimetres, with sources, not plan lengths;
    - `notes` is free text;
    - the area tool (`src/viewer/measure-area-tool.ts`) saves nothing, by its non-goals in wave 20.
- **The target.** A measurement names a part of the scan's floor-plan file (`FloorPlanFile`, `src/world/manifests.ts`):
  - a wall by its index in `walls`;
  - or a room by its index in `rooms`, with a `side` of `'length'` or `'width'`. A room's sides are those of its
    smallest-area rectangle (`minAreaRect`).
  - It carries `planVersion`, the manifest's `createdAt`, as the floor-plan panel already uses it (`planVersion` in
    `src/viewer/floor-plan-layer.ts`).
  - A measurement made on an earlier plan is shown as "measured on an earlier plan", and is attached to no wall,
    because a redrawn plan's indexes may differ.
- **`minAreaRect`.** Wave 21's 0003 puts plan geometry in `src/shared/plan-geometry.ts`, and its `minAreaRect` in
  `server/agent_mcp/spatial_geometry.ts`. Whichever ticket lands first adds `minAreaRect` to
  `src/shared/plan-geometry.ts`, and the other imports it.
- **Values.**
  - `valueM` is in metres, between `MEASURED_MIN_M = 0.05` and `MEASURED_MAX_M = 100`. `null` clears the target's
    measurement.
  - `method` is `'tape'`, `'laser'` or `'other'`.
  - The latest patch for a scan and target wins, as other patch fields do.
  - Validation sits in `patchFieldsProblem`, and a bad value is a 400 with the reason.
- **The scale check.** `src/shared/measured-lengths.ts`, pure, so the editor, the server and the report share it.
  - **The ratio.** For each current measurement, `ratio = planValue / valueM`, in a plan whose `units` is `'m'` or
    `'m-estimated'`.
  - **When it is reported.** With at least `SCALE_CHECK_MIN = 3` measurements whose ratios all lie within
    `SCALE_CHECK_AGREEMENT = 0.01` of their median.
  - **What it says.** "The scan reads 1.4% long (3 measurements agree within 1%)."
  - **Disagreeing measurements.** The answer says they disagree, and gives no scale error.
  - **Session units.** A plan in `'session'` units gives the factor from one session unit to a metre, labelled as such.
- **The editor.** Layers → Floor plan gains a "Measured lengths" list:
  - each wall with its scanned length;
  - each room with its scanned length and width;
  - a number field (metres, `inputmode="decimal"`, 16 px on touch screens as `test:viewport` requires) and a method
    choice beside each;
  - a "Clear" button;
  - the scale-check sentence under the list.

  The patch is posted the way other patches are, through the editor's patch client (see `src/viewer/editor.ts`).
- **Agent answers.** These read `world.editPatches` through the same resolver:
  - `describe_place` and `estimate_floor_area` carry each measured scan's `measuredLengths` and the scale-check
    sentence;
  - wave 21's `measure` (its room kind), where it has landed, shows a measured side beside the scanned one, labelled
    "measured by a person".
- **The accuracy figures, through main's wave 23 check (23/0007).**
  - `scripts/measured-lengths-csv.mjs <world.json>` writes the entered lengths as the CSV that `room-accuracy.mjs`
    reads, with header `source,feature,tape_m,plan_m`. It writes to a path given on the command line, outside the
    repository.
  - The `source` is the sidecar's `sceneGraph.source` (`SceneSource`: `arkit`, `arcore`, `webxr`, `meta-openxr`).
    Otherwise it is the keyframes' scale-mode family, and otherwise `unknown`.
  - `room-accuracy.mjs` takes these sources beside its own `roomplan` and `arkit`. If it rejects one, widen its source
    list in this ticket, citing 23/0007.
  - The `feature` is `wall`, or `room-length` and `room-width` for a room side. If `room-accuracy.mjs` knows only its
    own features, add these two.
  - Canvas's 1 to 2% claim is a reference point, not a target we have met. Results are published as figures only, in
    23/0007's results table, never with room names or addresses.
  - If 23/0007 has not landed, this part waits for it. The rest of the ticket does not.

## Before implementation

- Read these:
  - `src/viewer/floor-plan-layer.ts`, and the floor-plan section of `viewer.html`;
  - `EditPatch` in `src/world/types.ts`;
  - `patchFieldsProblem` and `patchTransformProblem` in `server/world/patch_validate.ts`;
  - the `/worlds/:slug/patches` route, and `applyPatchToWorld` (`server/main.ts`). Confirm a scan patch without a
    transform leaves the scan's placement alone, and add a guard and a test if it does not;
  - `resolveThingEditsForWorld` (`src/shared/thing_tags.ts`), for how "latest wins" is done for other patches.
- Read `FloorPlanFile`, `FloorPlanWall`, `FloorPlanRoom` and `FloorPlanUnits` in `src/world/manifests.ts`.
- Check `docs/testing/` for an existing accuracy or measurement checklist to extend, before writing a new file.

## Open questions & answers

- Q: Should a measured length replace the scan's value in answers? — A (proposed): no, it sits beside it, labelled
  "measured by a person". An agent then gives the measured one first. Replacing would hide how far the scan was off,
  which is the point of the accuracy check. Owner to confirm (wave README, decision 4).
- Q: Should a consistent scale error rescale the plan? — A (proposed): not in this ticket. It is reported. A later
  ticket can add an explicit "apply this scale" patch, once the owner wants it.
- Q: A plan redrawn after a measurement? — A (proposed): the measurement is kept, shown as made on an earlier plan,
  and attached to nothing, because indexes can change between runs.

## Files impacted

- New:
  - `src/shared/measured-lengths.ts`, `tests/unit/node/measured_lengths.test.ts`;
  - `scripts/measured-lengths-csv.mjs`.
- Changed, once main's wave 23 (0007) has landed: `scripts/room-accuracy.mjs`, only if its sources or features need
  widening.
- Changed:
  - `src/world/types.ts` (`EditPatch.measurement`), `server/world/patch_validate.ts`, `server/main.ts`;
  - `src/viewer/floor-plan-layer.ts`, `viewer.html`, `src/viewer/viewer.ts`;
  - `server/agent_mcp/mcp_server.ts` and `place_facts.ts`;
  - `src/shared/plan-geometry.ts` (`minAreaRect`, or its import);
  - `tests/unit/server/` (route and validation tests);
  - `docs/product/UI_MANUAL.md`, `docs/operations/AGENT_MCP.md`, `docs/factory/atlas.html`.

## Schema required

```ts
// src/world/types.ts
export interface MeasuredLength {
  target: { kind: 'wall'; wallIndex: number } | { kind: 'room'; roomIndex: number; side: 'length' | 'width' }
  /** Metres, as the person measured it. null clears this target's measurement. */
  valueM: number | null
  method: 'tape' | 'laser' | 'other'
  /** The plan's own value for the target when it was measured, in the plan's units. */
  planValue: number
  /** The floor plan manifest's createdAt, so a redrawn plan is not mistaken for this one. */
  planVersion: string
}
// EditPatch gains:
  /** A person's measurement of a floor-plan wall or room side. Scope 'scan', targetId the scanId, no transform. */
  measurement?: MeasuredLength

// src/shared/measured-lengths.ts
export const MEASURED_MIN_M = 0.05
export const MEASURED_MAX_M = 100
export const SCALE_CHECK_MIN = 3
export const SCALE_CHECK_AGREEMENT = 0.01
export interface ResolvedMeasurement extends MeasuredLength { patchId: string; createdAt: string; current: boolean }
export function resolveMeasuredLengths(patches: readonly EditPatch[], scanId: string, planVersion: string | null): ResolvedMeasurement[]
export interface ScaleCheck { measurements: number; agree: boolean; medianRatio: number | null; sentence: string }
export function scaleCheck(measured: readonly ResolvedMeasurement[], units: FloorPlanUnits): ScaleCheck
```

## Definition of Done

- [ ] A person can enter, change and clear a measured length for any wall or room side of a scan's floor plan, by
  mouse and by touch, at desktop and phone width.
- [ ] The panel and the agent MCP show it as measured by a person, with the scale check when three or more agree.
- [ ] `measured-lengths-csv.mjs` writes the CSV that main's wave 23 accuracy script reads. The first figures from the
  owner's rooms go into 23/0007's results, once they are measured.

## Tests

- [ ] Validation: a value under 0.05 m or over 100 m, a wall index past the plan, a bad method, and a missing
  `planVersion` are each a 400 with the reason.
- [ ] Latest wins per target, and `null` clears.
- [ ] A measurement on an earlier `planVersion` is not current.
- [ ] Scale check:
  - three ratios of 1.012, 1.015 and 1.010 give "1.2% long";
  - ratios of 1.00, 1.05 and 0.97 disagree and give no figure;
  - two measurements give no figure;
  - a `'session'` plan gives a factor labelled per session unit.
- [ ] A scan patch with `measurement` and no `transform` leaves the scan's `localToWorld` untouched.
- [ ] The report script, run on a fixture world, gives the per-wall errors and the median and largest per runtime.
- [ ] The agent MCP's `describe_place` carries `measuredLengths`, cut through redaction.
- [ ] `npm run test:viewport` passes with the new number fields.
- [ ] `world-hand-over` passes, since `server/main.ts` changed.

```
npm run typecheck:server && npx tsc --noEmit && npm run typecheck:tests
node --experimental-strip-types --no-warnings --test tests/unit/node/measured_lengths.test.ts
node --test --test-concurrency=1 tests/unit/server/agent_mcp_server.test.ts
npm run test:viewport
npm run spec:install && npm run spec:world
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given a room scanned with ARKit, when the owner enters three wall lengths from a laser measure, then the panel
  says how far the scan reads long or short. An agent asked about the room's size gives the measured lengths first,
  labelled as measured.
- [ ] Given five walls measured per room in two rooms, when the CSV goes through `room-accuracy.mjs`, then it prints the
  median and 90th-percentile error for that runtime, which goes into 23/0007's results.

## Risks / potential issues

- **Risk:** a wall index points at the wrong wall after the plan is redrawn. — **Mitigation:** `planVersion` on every
  measurement, and a measurement on an earlier plan is not attached.
- **Risk:** a person measures to the skirting while the scan measures to the wall plane, so small errors read as
  scan error. — **Mitigation:** the protocol says what to measure between, and the agreement rule needs three
  consistent measurements.
- **Risk:** someone treats the reported scale error as applied. — **Mitigation:** the sentence says "reads … long",
  and nothing rescales.
- **Risk:** measurements reveal room sizes to the agent's model provider. — **Mitigation:** they are lengths of the
  same rooms `estimate_floor_area` already describes, and every answer goes through redaction.
- **Risk:** a duplicate `minAreaRect` if this and wave 21's 0003 land apart. — **Mitigation:** the pinned rule:
  whichever lands first adds it to `src/shared/plan-geometry.ts`.

## Subtasks

1. [ ] `MeasuredLength`, the patch field, its validation and the route, with tests.
2. [ ] `measured-lengths.ts`: the resolver and the scale check, with tests.
3. [ ] The editor's "Measured lengths" list, at desktop and phone width.
4. [ ] The agent MCP answers, and wave 21's `measure` where it has landed.
5. [ ] `measured-lengths-csv.mjs`, and any widening of `room-accuracy.mjs`'s sources.
6. [ ] Docs and the atlas.
