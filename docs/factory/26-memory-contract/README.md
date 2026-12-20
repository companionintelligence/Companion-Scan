# Wave 26 — Memory contract

> **Sharing scope.** Before sharing a Place, compare [count summaries](../../../tests/unit/server/memory_summary.test.ts) with [the full Memory push](../../../tests/unit/server/memory_push.test.ts). The [editor test](../../../tests/mock-editor-scan-pick.spec.ts) checks which scan is sent.

Drafted as wave 22; renumbered 26 on rebasing onto main at `a65547f`, whose waves 21 to 24 are its own (wave 25's README).

Planned on 2026-12-08, split out of wave 25. Wave 25 makes a Place's inventory right in the Scan: a person's names and
categories, the photos that show each thing, one list for the editor, the inventory route and the Agent MCP. This wave
gets that list into Companion Memory, and keeps it right when a scan is edited after it was pushed.

It is a wave of its own because Memory decides half of it. Before any wire change, the contract has to be agreed with
Memory's owner, **Liam** (named by the owner, 2026-12-08), and tested against a Memory instance, and the categories
confirmed against the Unity menu. 0001 is to be recorded in CI-engineering; no repository by that name is on this
machine, so it is drafted here and has not been filed anywhere.

## What is true today (2026-12-08)

| Fact | Where |
| --- | --- |
| Memory promotes only `payload.objects` (splat boxes) into sightings. `mesh_objects`, where the scan's own objects and their categories go, lands in the event's metadata and becomes no sighting. | `server/memory_push.ts`, the note above `meshObjectWire` (~line 632) |
| A push is idempotent on `(source_system, source_id)`, with `source_id` = the scan id. A second push of the same scan, edited, is dropped as a duplicate. | `server/memory_push.ts` |
| CI-Server's `enum ThingType` (30 values) is used nowhere in Memory's own code. `ci.inventory.category` is free text. | CI-Server `backend/apps/api/src/common/constants.ts:55-86` |
| The Scan's categories are those 30 (`src/shared/thing-categories.ts`, wave 25/0001). | |
| The Unity quick-tag menu shows the current tag above six categories (owner, 2026-12-08). The six names are not known: the Unity project is not on this machine. | wave 25 README, decision 1 |
| `sourceSystem 'companion-scan'` must not be renamed: it namespaces the idempotency keys. | CLAUDE.md, "Do not rename" |

## Tickets

| # | Ticket | Needs | Status |
|---|---|---|---|
| 0001 | [Agree the Scan → Memory contract with Memory's owner](0001-agree-the-memory-contract.md) | Liam | planned; to record in CI-engineering |
| 0002 | [Memory push sends the resolved tags and photo references](0002-memory-push-resolved-tags.md) (was 25/0006) | 0001 | planned |
| 0003 | [A device's edits to a saved scan held for approval](0003-device-edits-for-approval.md) | 0001 | planned |
| 0004 | [Confirm the categories against the Unity quick-tag menu](0004-unity-quick-tag-categories.md) | the six names from the owner | planned |

## Order

0001 first: it decides where the resolved tags go and how a re-push is told apart. 0002 and 0003 then build on it, in
either order. 0003 feeds 0002 the approved edits, but 0002 is useful without it, for edits made in the server editor.
0004 is independent and waits only on the owner.

## The owner's decisions this wave carries

- **Decision 2 (2026-12-08):** edits after a scan is saved go through the server. A device that updates a saved scan and
  pushes it again has its edits collected for approval, not applied. Once approved they become the objects' patches,
  and the record connected to Memory is updated (0003, then 0002).
- **Decision 3 (2026-12-08): edits don't go back to the phone.** They live with the past scans saved on the server. So a
  device never receives the server's edits; it only proposes its own (0003).
- **Decision 1 (2026-12-08):** the Unity menu shows the current tag above six categories (0004).

## Atlas

A wave card (0 / 4, planned). The memory-push connection row's planned diff moves here from wave 25. The diff for
re-pushes and approvals is added on the same row.

## Test plan

- 0002: a Memory push carries the resolved tags (a relabel, a category and a clear in the patch log give those fields on
  the wire, a lowercase stored category goes out in `ThingType` spelling), and a re-push after an edit is not dropped.
- 0001 and 0002: the same, against a Memory test instance, read back from Memory.
- 0003: a device's second push of an edited scan writes proposals and no patch. Approving one writes the patch, and
  rejecting one writes nothing.
- 0004: the six chips are the six Unity names, each one of the 30 (`thingCategoryFor` returns it unchanged).
