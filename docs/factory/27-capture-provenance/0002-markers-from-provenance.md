> **Type:** Frontend + Backend
> **Wave:** 27-capture-provenance
> **Branch:** `feat/markers-from-provenance`
> **Commit style:** `feat(editor): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0001

## Goal

On the photo a thing was recognised in, its marker sits on the box the phone drew, and that photo is offered first. A
thing with no recorded box keeps the projected marker.

## Non-goals

- Do not drop projection: it is still how every other photo of the thing is found.

## Pinned conventions

- **ADR 0001:** reads 0001's fields. The order of photos stays `framesSeeing`'s, with the recorded keyframe first when it
  is in the same epoch. The editor (`src/viewer/photo-inventory.ts`) and the inventory route (`server/inventory.ts`)
  read the same helper in `src/shared/frame-projection.ts`, so they agree.
- `server/inventory.ts` is served from `server/main.ts`: `npm run spec:world` must pass.

## Open questions & answers

- Q: Draw the box, or only its centre? — Proposed: the box outline on the recognised photo, a dot elsewhere.

## Files impacted

- Changed: `src/shared/frame-projection.ts`, `src/viewer/photo-inventory.ts`, `server/inventory.ts`

## Schema required

None.

## Definition of Done

- [ ] The recognised photo is first and its marker is the box. Other photos keep projected dots.

## Tests

- [ ] Unit: the recorded keyframe is first. A box from another epoch is not used, and the fallback is the projection.
- [ ] Mock spec: the marker sits on the box's centre on the recognised photo.

```
npm run test:server && npm run spec:world
```

## Acceptance Criteria

- [ ] On the desk scan, the monitor's first photo is the one it was recognised in, boxed.

## Risks / potential issues

- **Risk:** a box and a projection that disagree confuse a person. — **Mitigation:** show the box only on its own photo.

## Subtasks

1. [ ] Shared helper. 2. [ ] Editor. 3. [ ] Route. 4. [ ] Tests.
