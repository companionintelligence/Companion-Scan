> **Type:** Frontend
> **Wave:** 25-photo-tags-and-inventory
> **Branch:** `feat/tag-from-photo`
> **Commit style:** `feat(editor): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0002 (`frameRay`), 0004 (the photo viewer)

## Goal

A person points at something in a photo that nothing tagged, names it, and it becomes a thing in the scan at the place
the photo shows, like an object added in the 3D view.

**Scope (re-planned 2026-12-08): mesh scans.** The ray meets the scan's mesh. Placing a tag from a trained splat's depth
is `28-gaussian-space/0003`.

## Non-goals

- Do not run a detector on the click (Fill with AI already exists for a placed object).
- Do not move an existing tag by dragging its marker.

## Pinned conventions

- **ADR 0001:** reuses the hand-made object path: an `EditPatch` with `create: { kind: 'object', origin: 'user',
  placedFrom }` and `transform.position`, through `addUserObject` (`src/viewer/viewer.ts`) and `userObjectTargetId`.
  `EditPatchCreate.placedFrom` (`src/world/types.ts`) gains `'editor-photo'`, and `PLACED_FROM`
  (`server/world/patch_validate.ts`) with it: an extension of an existing union, not a new field.
- Placement: `frameRay(frame, u, v)` in the scan frame, through the scan root's placement, raycast against the scan's
  geometry (the Add object tool's surface pick). No hit within 6 m: refuse with a message, never place at a guessed
  distance.
- `server/world/patch_validate.ts` is reached through `server/main.ts`'s patch route, covered by the `world-hand-over`
  spec: `npm run spec:world` must pass.

## Open questions & answers

- Q: With no mesh (points only), what does the ray hit? — A (built): nothing; it refuses. Only meshes count, so a scan
  of points alone says there is no mesh within 6 m there.
- Q: Which surfaces take the tag? — A (built): the first drawn mesh of that scan along the ray, a wall or a ceiling
  included. The Add object tool's rule (`takesNewObject`) refuses them because its camera looks in from outside the
  room; a photo's camera stood inside it, so the first surface is the one it saw. Another scan's mesh in front is
  passed through, and so are the photos' own frustums and planes and the gizmo.
- Q: How does a click start it? — A (built): a click on the photo where no marker is. The spot is marked on the photo
  with its distance ("New tag · 3.37 m") and the name form's title says it too, before anything is saved (the risk
  below). Cancel adds nothing.

## Built (2026-12-08)

- `scanMeshAlong` and `PHOTO_TAG_MAX_M` (`src/viewer/add-object-tool.ts`): the ray in the scan frame, through the scan
  root's placement, to the first mesh under that root; null past 6 m.
- The photo viewer (`src/viewer/photo-inventory.ts`): `pointAt` and `addTag` on its host, a pending marker, and a note
  line that says what the click did or why it did nothing.
- `addUserObject` (`src/viewer/viewer.ts`) takes `'editor-photo'` and a title, and resolves what happened and the new
  object's id, so the photo opens the new tag's editor. A new or removed hand-made object now redraws the photos too.
- Not reachable without a pointer: a pixel of the photo is the input. A keyboard user can still add an object with the
  Add object tool.

## Files impacted

- Changed: `src/viewer/photo-inventory.ts`, `src/viewer/viewer.ts`, `src/world/types.ts`, `server/world/patch_validate.ts`
- Tests: `tests/mock-photo-tags.spec.ts` (a click on the photo posts a create patch at the ray's hit),
  `tests/unit/server/` patch validation case for `'editor-photo'`

## Schema required

`EditPatchCreate.placedFrom: 'editor-3d' | 'editor-map' | 'scanner' | 'editor-photo'`.

## Definition of Done

- [x] Click → name → a create patch; the thing is marked on every photo that sees it.

## Tests

- [x] Spec above (`tests/mock-photo-tags.spec.ts`: a click posts the create patch at the ray's hit 3 m away and the new
  tag is marked where it was clicked; a click whose ray meets nothing within 6 m adds nothing and says why).
- [x] Validation accepts `'editor-photo'` and still refuses other words (`tests/unit/server/patch_validate.test.ts`).
- [x] `tests/unit/node/photo_tag_ray.test.ts` (`npm run test:editor:pick`): the 6 m limit, the scan's placement,
  points, hidden and excluded nodes, and another scan in front.

```
npm run test:server && npm run test:editor:pick && npm run typecheck:tests && npm run spec:world
```

## Acceptance Criteria

- [ ] On the Android desk scan, a tag placed on the lamp's shade in photo #0 is marked on the shade in photo #3. Not run:
  it would write a patch into this box's real Place.

## Risks / potential issues

- **Risk:** a ray grazing a sparse mesh lands behind the object. — **Mitigation:** show the placed marker on the photo
  before saving, with its distance.

## Subtasks

1. [x] Union + validator. 2. [x] Click and raycast. 3. [x] Tests.
