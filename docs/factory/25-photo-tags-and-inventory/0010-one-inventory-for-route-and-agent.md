> **Type:** Backend
> **Wave:** 25-photo-tags-and-inventory
> **Branch:** `refactor/one-inventory`
> **Commit style:** `refactor(inventory): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0005 (the rows)

## Goal

One builder of a Place's rows. Before this ticket there were two. `server/inventory.ts` (0005) applied a person's
edits. The Agent MCP's `placeObjects` (`server/agent_mcp/place_facts.ts`) filed every object under its scan label
(`thing.canonicalLabel`), guessed its category from that label (`defaultCategoryForTag`) and never read `editPatches`. So
an agent described a Place as the scan saw it, not as its owner fixed it.

## Non-goals

- Do not change what the MCP tools are called or what fields they return. New fields are added, and none is removed.
- Do not give an agent a description or notes: the MCP still sends no free text a vision model or a person wrote.
- Do not store the matcher's in-memory Things.

## Pinned conventions

- **ADR 0001:** `buildInventory` is the one row builder. `placeObjects` passes it the Things: the world's stored ones, or
  the ones `runThingCorrespondence` matched in memory (`byThing: true`, so an empty match means no objects, not a row per
  sighting, and the objects no Thing holds are left to the answer's own notes; 0005 lists them on the route). It then
  turns each row into a `PlaceObject`. Edits go through `resolveThingTagsForScan` and
  `resolveThingEditsForWorld`, categories through `thingCategoryFor`, as in 0005.
- `PlaceObject` keeps its fields. `label` is now a person's name when they gave one. New fields: `labelSource`,
  `kind` (the label it is filed under), `categorySource` and `sceneCategory` (the editor's room word). `category` is
  Memory's when one applies, else the room word, else `'object'`.
- Counts, seats and the label filter go by `kind`, so a chair renamed "Gran's chair" still seats one. The category filter
  matches Memory's category or the room word, so `"lighting"` still finds a lamp.
- In-memory matching numbers ids over every sighting before any is left out, so an id is the editor's
  (`thingLikesForScan` numbers by position). Before, a guessed sighting ahead of a chair shifted the chair's id, and a
  patch on it missed.
- A Thing whose every sighting a person hid or deleted gets no row. The route follows the same rule.

## Open questions & answers

- Q: Should an agent see a person's label? — A: yes, it is what the owner calls the thing, and `labelSource` says whose
  it is. The answer's notes say a "person" value came from the editor.

## Files impacted

- Changed: `server/inventory.ts` (`kind`, `facts`, `sightings`, `byThing`, hidden sightings),
  `server/agent_mcp/place_facts.ts`, `server/agent_mcp/mcp_server.ts` (two tool descriptions),
  `docs/operations/AGENT_MCP.md`
- Tests: `tests/unit/server/agent_mcp_server.test.ts`, `tests/unit/server/agent_mcp_place_facts.test.ts`,
  `tests/unit/server/inventory.test.ts`

## Schema required

Additive `PlaceObject` fields (above) and `InventoryRow.kind`, `.facts`, `.sightings`. Nothing stored changes.

## Definition of Done

- [x] `list_objects` returns a person's label and Memory category after a patch.
- [x] Every existing MCP test passes unchanged.
- [x] The route and the MCP build their rows in one function.

## Tests

- [x] `agent_mcp_server.test.ts`: "list_objects gives a person's name and Companion Memory category for an object they
  edited", with seats still counted by kind.
- [x] `agent_mcp_place_facts.test.ts`: the editor's ids after a guessed sighting, a deleted object gone, counts by kind.
- [x] `inventory.test.ts`: a Thing loses a deleted sighting, then its row once every sighting is deleted.

```
npm run typecheck:server && npm run test:server
```

## Acceptance Criteria

- [ ] With `AGENT_MCP=1` on this box, `list_objects` for the default Place names the monitor's category Electronics,
  set by a person (the 0005 demo edit).

## Risks / potential issues

- **Risk:** `objectColors().byCategory` keys change from room words to Memory's names. — **Mitigation:** the shape is
  unchanged, and an agent reads the keys it is given. It is named in the wave's notes.

## Subtasks

1. [x] Row fields. 2. [x] `placeObjects` on rows. 3. [x] Kind for counts, seats and filters. 4. [x] Tests.
5. [ ] The acceptance run.
