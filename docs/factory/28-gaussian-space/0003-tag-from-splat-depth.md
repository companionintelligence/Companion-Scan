> **Type:** Frontend
> **Wave:** 28-gaussian-space
> **Branch:** `feat/tag-from-splat`
> **Commit style:** `feat(editor): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0001; `25-photo-tags-and-inventory/0007` (tagging from a photo on a mesh)

## Goal

On a Place that has a splat and no mesh where the thing is, a person can still place a tag. A click on a photo, or on
the splat, places it at the depth the splat shows.

## Non-goals

- Do not make the splat stop picks in general: other picks still pass through it.

## Pinned conventions

- **ADR 0001:** the same create patch as 25/0007 (`create: { kind: 'object', origin: 'user', placedFrom }`). It adds
  `'editor-splat'` to `EditPatchCreate.placedFrom` and `PLACED_FROM` if the source must be told apart. That extends
  the existing union. No new field.
- Depth: along the ray, the first Gaussians with opacity above 0001's threshold. No surface within 6 m: refuse, never
  guess, as 25/0007 does.
- `server/world/patch_validate.ts` is reached through `server/main.ts`: `npm run spec:world` must pass.

## Open questions & answers

- Q: Does Spark expose a ray query? — OPEN. Otherwise sample the splat's centres near the ray on the CPU.

## Files impacted

- Changed: `src/viewer/splat-viewer.ts`, `src/viewer/photo-inventory.ts`, `src/viewer/viewer.ts`, `src/world/types.ts`,
  `server/world/patch_validate.ts`

## Schema required

Perhaps `'editor-splat'` in `placedFrom` (above).

## Definition of Done

- [ ] A tag placed on 0001's splat from a photo lands on the thing, marked on its other photos.

## Tests

- [ ] Unit: the depth query on a synthetic splat.
- [ ] Mock spec: a click posts a create patch at the depth.
- [ ] Validation accepts the new `placedFrom` and still refuses other words.

```
npm run test:server && npm run typecheck:tests && npm run spec:world
```

## Acceptance Criteria

- [ ] On 0001's splat, a tag placed on the lamp's shade from one photo is marked on the shade in another.

## Risks / potential issues

- **Risk:** floaters in a splat catch the ray. — **Mitigation:** the opacity threshold, and showing the distance before
  saving, as 25/0007 does.

## Subtasks

1. [ ] Depth query. 2. [ ] Click path. 3. [ ] Union. 4. [ ] Tests.
