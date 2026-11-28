> **Type:** Frontend
> **Wave:** 20-metric-capture-and-handoff
> **Branch:** `feat/editor-area-angle`
> **Commit style:** `Editor: summary`
> **Design:** this ticket is the spec
> **Dependencies:** None

## Goal

Add area and angle to the Spatial Editor's measure tool, and have a reading claim metres only where the geometry's
scale supports it.

## Non-goals

- Do not save measurements. No `EditPatch`, no world file field, no export. A measurement lasts until it is cleared.
- Do not add snapping to edges or planes, volume, or automatic room area (the floor plan reports that).
- Do not measure on splats: the tool's raycast does not reach them.
- Do not change how the distance mode picks a point.

## Pinned conventions

- **ADR 0001** ([reuse the existing domain model](../../adr/0001-reuse-existing-domain-model.md)). No schema, config or
  connection changes. The unit comes from what a scan already records, `ScanManifest.scaleKind`
  (`src/world/types.ts`, `src/world/scale-mode.ts`). No new type for scale.
- **One tool.** Extend `MeasureTool` (`src/viewer/measure.ts`) with a mode: `distance` (as now), `area`, `angle`. No
  second tool, second overlay group or second click handler.
- **Geometry in a pure module** that node can test without a DOM:
  - area of three or more points: half the length of the Newell normal, with the farthest point's distance from the
    best-fit plane reported beside it;
  - perimeter: the closed loop's length;
  - angle: three points, measured at the second, 0 to 180 degrees. Coincident points give no reading, not 0.
- **Clicks.** Angle completes on the third click. Area takes points until the person closes it (a Close control, or a
  click on the first marker); fewer than three points cannot be closed. The next click after a finished reading starts a
  new one, as distance does. Leaving measure mode clears.
- **Units.** Degrees carry no scale. A length or area on a scan whose `scaleKind` is `metric` reads `m` and `m²`;
  `estimated-metric` reads as approximate; `arbitrary`, and a LingBot-Map cloud (not metric, see the header of
  `measure.ts`), reads in units with no `m`. Points on geometry of different kinds take the weakest.
- The published test hook `lastDistanceM` keeps its name and meaning.

## Before implementation

- `src/viewer/measure.ts` (its header lists which geometry is metric), `#btn-measure` in `viewer.html`, the canvas
  click handler in `src/viewer/viewer.ts`, `src/viewer/lingbot-map.ts`, `src/viewer/splat-viewer.ts`.
- `tests/mock-editor-homes.spec.ts` (the distance check).
- Check for other open branches that edit `measure.ts` or `viewer.ts`, and rebase onto what has landed.

## Open questions & answers

- Q: A GLB scan with no calibration has no `scaleKind`. What does its reading say? — A (proposed by this ticket, owner
  to confirm): as today, `m`. Changing it would relabel most existing scans, and the keyframes that could settle it are
  not read by the editor.

## Files impacted

- New: a geometry module beside `src/viewer/measure.ts` and its node test.
- Changed: `src/viewer/measure.ts`, `src/viewer/viewer.ts`, `viewer.html`, `docs/product/UI_MANUAL.md`,
  `docs/factory/atlas.html`.

## Schema required

None.

## Definition of Done

- [ ] Area and angle can be read in the editor, with a mouse and by touch.
- [ ] No reading on geometry known not to be metric shows `m` or `m²`.
- [ ] Distance behaves as before on metric scans.

## Tests

- [ ] Geometry: a known rectangle (tilted in space too), a concave polygon, a non-planar loop, right, straight and
  zero angles, coincident points.
- [ ] Unit labels for each `scaleKind`, a LingBot-Map hit, and a mix.
- [ ] `npm run test:viewport`, and the editor's distance spec still passes. That spec is the Playwright file
  `tests/mock-editor-homes.spec.ts`; `npm run test:editor:pick` covers which node an edit picks, not measurement.
- [ ] The spec expects the distance label to end in `m` (`/m$/`). A change to the label of a metric or unrecorded scale
  changes that assertion with it.

The spec needs the generated homes and a running server and Vite (`npm start`; set `VITE_URL` if Vite is elsewhere).
Without `test-data/homes` it skips, and a skip is not a pass.

```
npx tsc --noEmit && npm run typecheck:tests
npm run test:viewport && npm run test:editor:pick
npm run gen:test-data && npx playwright test --project=chromium-mock mock-editor-homes
```

## Acceptance Criteria

- [ ] Given a 3 m by 4 m floor in a metric scan, when its corners are clicked and the loop closed, then the area reads
  12 m² within the clicks' accuracy.
- [ ] Given a phone-width editor, then the mode controls fit and do not cover the readout.

## Risks / potential issues

- **Risk:** a self-crossing loop gives a number that is not the area a person meant. — **Mitigation:** say so in the
  readout, or refuse to close it.
- **Risk:** the controls crowd the phone-width HUD. — **Mitigation:** check at phone width.

## Subtasks

1. [ ] Geometry and unit rules, with tests.
2. [ ] Tool modes, overlay and labels.
3. [ ] Controls in the editor.
4. [ ] Manual and atlas.
