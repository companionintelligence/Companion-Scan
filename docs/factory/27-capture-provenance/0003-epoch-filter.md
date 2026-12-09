> **Type:** Backend (shared module)
> **Wave:** 27-capture-provenance
> **Branch:** `fix/frames-seeing-epoch`
> **Commit style:** `fix(projection): summary`
> **Design:** this ticket is the spec
> **Dependencies:** none (0001 adds the thing's epoch; until then a thing's epoch is its scan's placement epoch)

## Goal

A photo from another tracking epoch is not offered as a view of a thing. When tracking resets, a session's later frames
are in a different coordinate frame, so a projection across epochs lands somewhere unrelated.

## Non-goals

- Do not re-register epochs to each other here.

## Pinned conventions

- **ADR 0001:** `framesSeeing(frames, point, { epoch })` in `src/shared/frame-projection.ts` filters by
  `recordEpoch(frame)` (`src/shared/keyframe-epoch.ts`), the rule `server/register/session_priors.ts` and
  `src/viewer/mac-splat-plan.ts` already use. A record with no epoch is in epoch 0.
- Which epoch a thing is in: its detection's (0001), else the epoch its scan was placed in.

## Open questions & answers

- Q: A scan with a single epoch? — A: unchanged.

## Files impacted

- Changed: `src/shared/frame-projection.ts`, its callers in `src/viewer/photo-inventory.ts` and `server/inventory.ts`

## Schema required

None.

## Definition of Done

- [ ] Across an epoch change, a thing's photos come from its own epoch only.

## Tests

- [ ] `frame_projection.test.ts`: fixtures for two epochs with the same pose numbers; only the thing's epoch is listed; a
  record with no epoch is epoch 0. This is the "another epoch" projection fixture from wave 25's test plan.

```
node --test tests/unit/server/frame_projection.test.ts && npm run spec:world
```

## Acceptance Criteria

- [ ] On a session with a tracking reset, no photo from before the reset is listed for a thing placed after it.

## Risks / potential issues

- **Risk:** most sessions have one epoch, so the filter is rarely exercised. — **Mitigation:** the fixture above.

## Subtasks

1. [ ] Option and filter. 2. [ ] Callers. 3. [ ] Fixtures.
