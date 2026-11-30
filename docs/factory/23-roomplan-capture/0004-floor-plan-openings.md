# 0004 — Floor plan openings and privacy

> **Type:** Backend + Docs
> **Wave:** 23-roomplan-capture
> **Branch:** `feat/roomplan-floor-plan`
> **Commit style:** `feat(floor-plan): summary`
> **Design:** [wave README](README.md)
> **Dependencies:** 0003.

## Goal

The server draws a RoomPlan scan's floor plan correctly, with a doorway as a gap rather than a door, and the privacy
page says what the iOS app now sends.

## Non-goals

- No new route, job type or setting. No DXF yet (0005). No MCP tool changes.
- No filtering by confidence.

## Pinned conventions

- [ADR 0001](../../adr/0001-reuse-existing-domain-model.md): extends the scene-plane path in `server/floor_plan.ts`.
- `SCENE_SOURCES` in `server/floor_plan.ts` gains `'roomplan'`.
- A plane labelled `door` whose `rawSemanticLabel` is `opening` becomes a `FloorPlanOpening` with `kind: 'opening'`
  (`kind` is already a string). The scene input reads `rawSemanticLabel` for this.
- `server/floor_plan_svg.ts` draws an `opening` as the gap alone; `door` and `window` as today.
- `docs/operations/PRIVACY.md`, section 2, the room-model row: add the iOS app's ARKit planes (sent since #331) and,
  on LiDAR iPhones, RoomPlan's surfaces and furniture boxes.
- Atlas: flip this wave's diffs as tickets land (`docs/FACTORY.md`).

## Before implementation

- `server/floor_plan.ts`: `SCENE_SOURCES`, the sidecar reader, `buildScenePlan`.
- `server/floor_plan_svg.ts` and `src/viewer/floor-plan-layer.ts`.
- `server/agent_mcp/place_facts.ts` (reads `sceneGraph`): confirm a `'roomplan'` source needs nothing.

## Open questions & answers

- Q: Does the editor's floor plan layer draw an unknown opening kind safely? — OPEN (check before coding).

## Files impacted

New: none.
Changed: `server/floor_plan.ts`, `server/floor_plan_svg.ts`, `docs/operations/PRIVACY.md`, `docs/factory/atlas.html`,
`tests/unit/server/floor_plan_scene.test.ts`.

## Schema required

None. `FloorPlanOpening.kind` is a string.

## Definition of Done

- [ ] A RoomPlan sidecar gives a plan with walls, a door, a window and a gap, with `source: 'roomplan'`.
- [ ] PRIVACY.md matches what the apps send.

## Tests

- [ ] A `'roomplan'` sidecar keeps its source and objects.
- [ ] The opening is `kind: 'opening'` and the SVG has no door line for it.
- [ ] Quest and Android sidecars draw as before.

```
npm run typecheck:server
npm run test:server
```

This should not touch `server/main.ts`. If it does, run the `world-hand-over` spec (`npm run spec:world`).

## Acceptance Criteria

- [ ] Given a RoomPlan scan with a doorway, the plan shows a gap in that wall.

## Risks / potential issues

- **Risk:** another reader treats every opening as a door or window. **Mitigation:** search for `openings` before
  coding.

## Subtasks

1. [ ] Source and opening kind.
2. [ ] SVG.
3. [ ] Privacy page.
4. [ ] Tests and atlas.
