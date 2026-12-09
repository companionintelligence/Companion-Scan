> **Type:** Backend
> **Wave:** 26-memory-contract (moved from 25-photo-tags-and-inventory/0006 on 2026-12-08)
> **Branch:** `feat/memory-push-tags`
> **Commit style:** `feat(memory): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0001 (the contract agreed with the Memory owners); `25-photo-tags-and-inventory/0005` and `/0010`
> (the rows); 0003 (approved device edits)

## Goal

What reaches Companion Memory is what a person sees in the editor: the names and categories they set, in Memory's own
spelling, each thing with the photos that show it, and a later edit reaches Memory too.

## Non-goals

- Do not rename `sourceSystem 'companion-scan'` (CLAUDE.md, "Do not rename").
- Do not add a new job type: `memory-push` stays the one WorldJob that sends.
- Do not inline images: photos are referenced (a keyframe URL, or a `file_id` from the existing `/files/upload`).

## Pinned conventions

- **ADR 0001:** extends the existing `capture.scan` event's `mesh_objects` items (`meshObjectWire`,
  `server/memory_push.ts`) with the resolved fields from `buildInventory`'s rows (`server/inventory.ts`): `label` (the person's, else the scan's),
  `ai_label`, `category` = `thingCategoryFor(...)` in Memory's spelling (the facts rule stores it lowercase), `notes`,
  `photos: [{ url | file_id, u, v }]`. No new env var or endpoint.
- Idempotency stays `(source_system, source_id)`. How a second push carries edits is what 0001 agrees with the Memory
  owners: a revision in `source_id` (`<scanId>@<latest patch id>`), or an update event Memory accepts.
- Where the fields go is also 0001's: Memory promotes only `payload.objects` today, so the resolved tags either move into
  `objects` or Memory starts reading `mesh_objects`.

## Open questions & answers

- Q: Does Memory promote `mesh_objects`? — A: not today (the header of `memory_push.ts`: only `payload.objects` makes a
  sighting). OPEN with the Memory owners; the receiving handler is not in any local CI-Server checkout.
- Q: Re-push semantics. — A (owner, 2026-12-08): edits to a saved scan are made through the server. A device that
  updates a saved scan and pushes it again has its edits collected for approval (0010); approved edits become patches,
  and then the record connected to Memory is updated. How Memory takes that update (a revision in `source_id` or an
  update event) is 0001's to agree with the Memory owners.

## Files impacted

- Changed: `server/memory_push.ts`, `tests/unit/server/memory_push.test.ts`

## Schema required

Additive fields on `mesh_objects[]` items (above). Nothing stored here changes.

## Definition of Done

- [ ] A relabel and a category set in the editor are in the next push. [ ] A second push after an edit is not dropped as
  a duplicate (per decision 2). [ ] Categories in Memory's spelling.

## Tests

- [ ] `memory_push.test.ts`: a patch log with a relabel, a category and a clear gives those fields on the wire.
- [ ] `ThingType` spelling on the wire for a lowercase stored category.
- [ ] A re-push after an edit is not dropped: the second event's idempotency key differs (or it is the agreed update
  event), and a re-push with no edit in between is still deduplicated.
- [ ] Against a Memory test instance: both of the above, read back from Memory.

```
npm run test:server
```

## Acceptance Criteria

- [ ] Against a Memory test instance, a tag edited on a photo appears on the thing in Memory.

## Risks / potential issues

- **Risk:** changing `source_id` makes every scan look new to Memory once. — **Mitigation:** that is decision 2's cost,
  named there; a one-time re-push duplicates nothing if Memory keys sightings by `object_id`.

## Subtasks

1. [ ] 0001 agreed. 2. [ ] Wire fields. 3. [ ] Tests. 4. [ ] A run against a Memory test instance.
