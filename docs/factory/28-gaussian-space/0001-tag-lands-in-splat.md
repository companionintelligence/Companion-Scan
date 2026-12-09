> **Type:** Pipeline + test
> **Wave:** 28-gaussian-space
> **Branch:** `test/tag-in-splat`
> **Commit style:** `test(splat): summary`
> **Design:** this ticket is the spec
> **Dependencies:** one splat trained from a scan with tagged things (on this box or by the Mac splat solve)

## Goal

Measure, on one real splat, that a tag placed in the scan frame lands on the splat where the thing is. The owner's
"tags persistent from the real world to the gaussian render space" then rests on a run, not only on the transform.

## Non-goals

- Do not change the fit. If tags miss, that is a finding for `splat-align`, raised as its own ticket.

## Pinned conventions

- **ADR 0001:** reuses the `splat-train` / `splat-align` WorldJobs and the `projectTransform` they write. No new job type.
- The bar is the fit's own RMS residual (`splat_align.ts`), times a factor this ticket states and justifies. It is not
  a new constant picked to pass.

## Open questions & answers

- Q: Which scan? — Proposed: the Android desk scan, which wave 25 demoed on (its tags are checked against its photos).
- Q: "The splat's surface" at a point? — Proposed: the nearest Gaussian centres with opacity above a stated threshold.

## Files impacted

- New: `tests/unit/server/splat_tag_alignment.test.ts` (fixture), a script under `scripts/` for the real run
- Changed: none in the product

## Schema required

None.

## Definition of Done

- [ ] One trained splat on record, with its fit residual.
- [ ] Each tagged thing's distance to the splat's surface is listed, and within the bar.

## Tests

- [ ] Fixture: a synthetic splat moved by a known transform; tags through `projectTransform` land within the residual.
- [ ] The real run's table, in this ticket.

```
npm run test:server
```

## Acceptance Criteria

- [ ] The desk scan's monitor, keyboard and lamp tags sit on their splats within the stated bar.

## Risks / potential issues

- **Risk:** no GPU here to train. — **Mitigation:** the Mac splat solve. Say which machine trained it.

## Subtasks

1. [ ] Train. 2. [ ] Fixture test. 3. [ ] Real run and table.
