> **Type:** Backend + Frontend
> **Wave:** 20-metric-capture-and-handoff
> **Branch:** `feat/floor-plan-dxf`
> **Commit style:** `Floor plan: summary`
> **Design:** this ticket is the spec
> **Dependencies:** None

## Goal

Write the floor plan as a DXF file beside its JSON and SVG, and offer it for download, so the walls and room outline
open in CAD and drawing tools as geometry.

## Non-goals

- Do not change how walls, rooms or area are found. The plan JSON stays as it is.
- Do not add doors, windows, openings, layers per room type, 3D solids, DWG or IFC.
- Do not add a dependency. The worker is standard library and numpy.
- Do not redraw plans that already exist.

## Pinned conventions

- **ADR 0001** ([reuse the existing domain model](../../adr/0001-reuse-existing-domain-model.md)). The same `floor-plan`
  WorldJob writes one more sidecar, `<base>.floor-plan.dxf`. `FloorPlanManifest` (`src/world/manifests.ts`) gains
  `dxfPath?`. No new job type, route or environment variable.
- **One list serves and deletes.** `SPLAT_ARTIFACT_MIME` (`server/main.ts`) is what `GET /scans/<base>.<suffix>` serves
  and what a scan's deletion removes (F-22). Add `.floor-plan.dxf` there and to that route's pattern.
- **Format.** ASCII DXF, `$ACADVER` `AC1009` (R12), written by `scripts/floor_plan_worker.py` from the same values as the
  JSON:
  - one `LINE` per wall on layer `WALLS`;
  - one closed `POLYLINE` per room on layer `ROOMS`;
  - `TEXT` on layer `NOTES` carrying the plan's `disclaimer`;
  - plan coordinates unchanged (`x1`, `y1`, `x2`, `y2`, `polygon`), Z 0.
- **Units are not invented.** `$INSUNITS` 6 (metres) only when the plan's `units` is `m` or `m-estimated`. Otherwise 0
  (unitless). The disclaimer already says which, and it travels in the file.
- **Optional on read.** `dxfPath` is set only when the file was written. A plan drawn before this ticket, or by a
  `FLOORPLAN_WORKER` override that writes none, keeps status `ok` and the editor shows no DXF link.
- Deterministic: no timestamps in the output, as for the JSON and SVG.

## Before implementation

- `scripts/floor_plan_worker.py` (`main`, `render_svg`), `server/floor_plan.ts` (the worker call and the manifest).
- `src/viewer/floor-plan-layer.ts`, `#floor-plan-section` in `viewer.html`, `showFloorPlanFiles` in
  `src/viewer/viewer.ts`.
- `tests/unit/server/floor_plan*.test.ts`.

## Open questions & answers

- Q: R12 or a later DXF? — A: R12, which needs no handles or object tables and can be written by hand correctly.
  `$INSUNITS` is a later header variable; check that the readers used in the tests accept it in an R12 file.
- Q: How does a driver call a worker that does not know `--out-dxf`? — A: It passes the flag. Only when the run ends
  in argparse's refusal of it (exit 2, "unrecognized arguments" naming `--out-dxf`, as a copy of the shipped worker
  prints) is the worker run once more without it (`rejectsOutDxf`, `server/floor_plan.ts`). A worker that ignores the
  flag and writes no DXF is taken as it is. Every other failure is reported from the one run, so none is hidden; that
  includes a worker that refuses the flag in some other way.

## Files impacted

- New: none required.
- Changed: `scripts/floor_plan_worker.py`, `server/floor_plan.ts`, `server/main.ts`, `src/world/manifests.ts`,
  `src/viewer/floor-plan-layer.ts`, `src/viewer/viewer.ts`, `viewer.html`, `docs/pipelines/splat-toolbox.md`,
  `docs/operations/PRIVACY.md` (the scan deletion row), `docs/factory/atlas.html`.

## Schema required

`FloorPlanManifest.dxfPath?: string`, the sidecar's file name, like `svgPath`, and
`FloorPlanManifest.dxfSkippedReason?: string`, why an `ok` plan has none.

## Definition of Done

- [ ] A plan job writes the DXF, the manifest names it, and the editor's Floor plan section offers it.
- [ ] Deleting the scan removes it.
- [ ] A scan whose plan has no DXF shows no DXF link.

## Tests

- [ ] `tests/unit/server/floor_plan.test.ts`: from a known room, the DXF's lines and polyline match the JSON, and
  `$INSUNITS` follows `units`.
- [ ] `tests/unit/server/floor_plan_server.test.ts`: served, and removed with its scan.
- [ ] `tests/unit/server/floor_plan_layer.test.ts`: link shown only when the manifest names the file.

```
npm run typecheck:server && npx tsc --noEmit && npm run typecheck:tests
npm run test:server
```

## Acceptance Criteria

- [ ] Given a metric scan of a rectangular room, when the DXF is opened in a CAD viewer, then four walls and a closed
  outline appear at the JSON's dimensions in metres. **Opening it in a CAD program is a manual check.**
- [ ] Given a plan in session units, then the file declares no unit and says so in its note.

## Risks / potential issues

- **Risk:** a hand-written DXF that one program reads and another refuses. — **Mitigation:** test the group-code
  structure, and open the file in at least one CAD program before calling it done.
- **Risk:** a CAD drawing looks more exact than the data is. — **Mitigation:** the disclaimer is in the file.

## Subtasks

1. [ ] Worker output and its tests.
2. [ ] Driver, manifest, serving and deletion.
3. [ ] Editor link.
4. [ ] Docs and atlas.
