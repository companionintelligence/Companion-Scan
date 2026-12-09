> **Type:** Design
> **Wave:** 26-memory-contract
> **Branch:** `docs/memory-contract`
> **Commit style:** `docs(adr): summary`
> **Design:** an ADR in `docs/adr/`, agreed with the Memory owners
> **Owner:** Liam, who owns Companion Memory (named by the owner, 2026-12-08)
> **Record:** to be recorded in CI-engineering (the owner's ask, 2026-12-08). No CI-engineering repository is on this
> machine (`~/devel` has CI-Server, CI-Hub, CI-Cloud and others, none by that name), so this file is the draft to file
> there. It has not been pushed or filed anywhere.
> **Dependencies:** none in this repo; Liam's time

## Goal

A written contract, agreed with the people who own Companion Memory's ingest, for what a Scan push means. It covers
which payload field becomes a sighting, how an edited scan's second push is told apart from a duplicate, and which
category list Memory files things under. Then one push run against a Memory test instance shows the contract holds.

## Non-goals

- No change to `server/memory_push.ts` here: 0002 builds what this agrees.
- Do not rename `sourceSystem 'companion-scan'` (CLAUDE.md, "Do not rename").

## Pinned conventions

- **ADR 0001:** the contract extends the existing `capture.scan` event (`server/memory_push.ts`), its idempotency pair
  `(source_system, source_id)` and the existing `/files/upload` for photos. No new event type unless Memory asks for
  one.
- The outcome is an ADR (`scripts/factory/factory.sh adr new "Scan to Memory contract"`) that names the Memory-side
  handler and version it was agreed against.

## Open questions & answers

- Q: Which field makes a sighting? — OPEN. Memory promotes only `payload.objects` today, and `mesh_objects` becomes no
  sighting. Either Memory reads `mesh_objects`, or the Scan sends its resolved things in `objects` with a `source` that
  tells them from splat boxes.
- Q: How does an edited scan's re-push get through? — OPEN. A revision in `source_id` (`<scanId>@<latest patch id>`),
  which makes every scan new to Memory once. Or an update event keyed on the scan, which Memory has to accept.
- Q: Which categories? — OPEN. CI-Server's `ThingType` is used nowhere and `ci.inventory.category` is free text. Agree
  whether Memory files under `ThingType` (the Scan's list since 25/0001) or keeps free text.
- Q: Photos? — OPEN. A keyframe URL behind the Place's token (25/0009), or a `file_id` from `/files/upload`.

## Files impacted

- New: `docs/adr/00NN-scan-to-memory-contract.md`

## Schema required

What the ADR agrees. Nothing in this repo changes.

## Definition of Done

- [ ] The ADR is written and the Memory owners have agreed to it.
- [ ] One push from this box reaches a Memory test instance and is read back there as the ADR says.

## Tests

- [ ] The run against the Memory test instance, recorded in the ADR: the event, Memory's reply, and the record read
  back.

## Acceptance Criteria

- [ ] 0002 and 0003 can be built from the ADR without asking Memory again.

## Risks / potential issues

- **Risk:** no Memory test instance is reachable from this box. — **Mitigation:** the run is a precondition of 0002
  landing, not of the ADR. Say which instance is missing in the ADR.

## Subtasks

1. [ ] The four questions, with the Memory owners. 2. [ ] The ADR. 3. [ ] The test run.
