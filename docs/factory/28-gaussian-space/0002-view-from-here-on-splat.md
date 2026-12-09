> **Type:** Frontend
> **Wave:** 28-gaussian-space
> **Branch:** `feat/view-from-here-splat`
> **Commit style:** `feat(editor): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0001

## Goal

"View from here" on a photo puts the camera where the photo was taken and shows the splat's render behind the photo, at
the photo's own field of view. A person can then compare the photo with its Gaussian reconstruction and see the tags on
both.

## Non-goals

- No new viewer: the splat is drawn by `src/viewer/splat-viewer.ts` as today.

## Pinned conventions

- **ADR 0001:** reuses `viewFrom` (`src/viewer/viewer.ts`, `25-photo-tags-and-inventory/0004`) and the photo opacity
  slider. The camera's field of view takes the frame's `fovYDeg` while the view is held, and goes back when the person
  orbits.

## Open questions & answers

- Q: Hide the mesh while viewing from a photo over a splat? — Proposed: yes, while the view is held.

## Files impacted

- Changed: `src/viewer/viewer.ts`, `src/viewer/photo-inventory.ts`

## Schema required

None.

## Definition of Done

- [ ] Over a splat, the photo and the render line up at the photo's field of view.

## Tests

- [ ] Mock spec: after "View from here" the camera's pose and field of view are the frame's.

## Acceptance Criteria

- [ ] On 0001's splat, a screenshot with the photo at 50% opacity shows the monitor's edges matching.

## Risks / potential issues

- **Risk:** the splat's render and the photo differ in exposure. — **Mitigation:** the opacity slider already lets a
  person fade between them.

## Subtasks

1. [ ] Field of view. 2. [ ] Mesh hidden. 3. [ ] Tests.
