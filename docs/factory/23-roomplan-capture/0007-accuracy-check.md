# 0007 — Accuracy against a tape measure

> **Type:** Test procedure + Docs
> **Wave:** 23-roomplan-capture
> **Branch:** `test/roomplan-accuracy`
> **Commit style:** `docs(accuracy): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0003, 0004. Needs a tape measure and about 30 minutes.

## Goal

Know how far the floor plan's lengths are from a tape measure, with RoomPlan and with ARKit planes, and publish the
numbers. Twindo, a paid LiDAR service, claims 1 to 2%.

## Non-goals

- Do not commit room measurements, plans, photos or room names.
- No claim beyond the rooms measured.

## Pinned conventions

- Two or three rooms. At least six lengths each: wall lengths, door and window widths, ceiling height.
- Each room scanned twice: **Room model** on, then off.
- Measurements go in a CSV kept outside the repository: `source,feature,tape_m,plan_m`, where `source` is `roomplan`
  or `arkit` and `feature` is `wall`, `door`, `window` or `ceiling`.
- `scripts/room-accuracy.mjs <csv>` prints, per source and feature: count, median and 90th-percentile absolute error in
  centimetres, and median percentage error.

## Before implementation

- The floor plan SVG's dimension labels and the JSON's `walls` and `openings`.

## Open questions & answers

- Q: Should the plan include ceiling height from wall tops when ARKit saw no ceiling? — OPEN (report what the plan
  shows today).

## Files impacted

New: `scripts/room-accuracy.mjs`, `tests/unit/node/room_accuracy.test.ts`.
Changed: `package.json` (its test in `verify`), `docs/targets/ios.md` (an accuracy section with the statistics only).

## Schema required

None.

## Definition of Done

- [ ] The script and its test.
- [ ] Statistics from at least two rooms in `docs/targets/ios.md`.

## Tests

- [ ] The script on a synthetic CSV gives the expected statistics and rejects a bad row with its line number.

```
node --test tests/unit/node/room_accuracy.test.ts
```

## Acceptance Criteria

- [ ] The accuracy section states the number of rooms and lengths, the phone model class, and the statistics.

## Risks / potential issues

- **Risk:** a few rooms mislead. **Mitigation:** state the counts; no percentage claim elsewhere.

## Subtasks

1. [ ] Script and test.
2. [ ] Measure and scan.
3. [ ] Write the section.
