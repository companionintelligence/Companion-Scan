# 0005 — DXF for floor plans drawn from planes

> **Type:** Backend
> **Wave:** 23-roomplan-capture
> **Branch:** `feat/scene-plan-dxf`
> **Commit style:** `feat(floor-plan): summary`
> **Design:** [wave README](README.md)
> **Dependencies:** 0004.

## Goal

A floor plan drawn from planes (RoomPlan, ARKit, ARCore, Quest) also downloads as DXF, as a point-cloud plan does today.
Today `floorPlanFromScenePlanes` writes JSON and SVG only.

## Non-goals

- No second DXF writer, and no CAD formats other than DXF.
- No change to point-cloud plans' DXF.

## Pinned conventions

- [ADR 0001](../../adr/0001-reuse-existing-domain-model.md): draw with the existing writer,
  `scripts/floor_plan_worker.py --from-plan <plan json> --out-svg <p> --out-dxf <p>`, keeping the SVG from
  `server/floor_plan_svg.ts`.
- Plan openings (`widthM`, no confidence) are drawn on the DXF `OPENINGS` layer: `door` and `window` as today's lines,
  `opening` as a gap. `drawable_openings` today needs `width` and `confidence`, which only estimated openings have.
- Without Python or numpy, the plan still succeeds with JSON and SVG, and the manifest says why there is no DXF
  (`dxfSkippedReason`, as the point-cloud path does).

## Before implementation

- `server/floor_plan.ts`: how the point-cloud path calls the worker and records `dxfPath` and `dxfSkippedReason`.
- `scripts/floor_plan_worker.py`: `--from-plan`, `drawable_openings`, `render_dxf`.
- `tests/unit/python/test_floor_plan_dxf.py`.

## Open questions & answers

- Q: Should furniture footprints go into the DXF? — OPEN (default: not in this ticket).

## Files impacted

New: none.
Changed: `server/floor_plan.ts`, `scripts/floor_plan_worker.py`, `tests/unit/python/test_floor_plan_dxf.py`,
`tests/unit/server/floor_plan_scene.test.ts`.

## Schema required

None. The manifest already has `dxfPath` and `dxfSkippedReason`.

## Definition of Done

- [ ] A scene-plane plan has a DXF with walls and openings, and the editor offers it.
- [ ] Without Python, the plan is unchanged apart from the reason.

## Tests

- [ ] The DXF of a synthetic room has its walls and openings on their layers.
- [ ] A missing Python gives `dxfSkippedReason`.

```
npm run typecheck:server
npm run test:server
npm run test:python:floorplan
```

## Acceptance Criteria

- [ ] After a RoomPlan scan, Layers → Floor plan downloads a DXF that opens with the same walls as the SVG.

## Risks / potential issues

- **Risk:** the two drawings disagree. **Mitigation:** both come from the one plan JSON.

## Subtasks

1. [ ] Opening handling in the worker, with tests.
2. [ ] Call the worker from the scene-plane path.
3. [ ] Manifest and editor check.
