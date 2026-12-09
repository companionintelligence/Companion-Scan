> **Type:** Frontend (every scanner, and the editor)
> **Wave:** 27-capture-provenance — first in this wave's order
> **Branch:** `feat/one-tag-menu`
> **Commit style:** `feat(tags): summary`
> **Design:** the Unity quick-tag menu's layout: the thing's current tag above the groups (owner, 2026-12-08)
> **Dependencies:** `26-memory-contract/0004` for the six groups shown first; buildable with the ten offered now

## Goal

The owner's decision (2026-12-08), in their words: "All the edit tag on all device scanners and in the server tagged
object list should all use the same menu with the same groups." Every place a person names or files a thing offers one
menu, built from one shared module:

- every device scanner's edit-tag UI: the phone's Tag sheet (`src/ui/add-tag.ts`), the headset's session panel
  (`src/ar/xr-session-panel.ts`) and headset world editor (`src/viewer/xr-world-model.ts`), and any scanner added later;
- the server editor's tagged-object list: the Items and Things lists, the details form's category, the photo tag
  editor (`src/viewer/photo-inventory.ts`) and the new-object form (`newObjectSuggestions`).

The groups are Memory's categories (`THING_CATEGORIES`), the quick ones first (`QUICK_THING_CATEGORIES`, the Unity
menu's six once `26-memory-contract/0004` has the names). Each group lists the labels filed under it.

This replaces the earlier 0004, "the phone's quick tags use the shared categories", which covered the phone alone.

## Why it is not in wave 25

It changes the scanners' tag UIs, and those need device runs: the phone sheet on a phone, and the headset panel, which
today steps through one label at a time with the thumbstick, so a grouped menu is a new layout there. Wave 25 changed
only the editor.

## Non-goals

- No third list. Today there are two shared lists, `LABEL_CHOICES` (labels: the phone, the headset, the editor's quick
  labels) and `THING_CATEGORIES` (categories: the editor only). This ticket joins them in one module; it does not add a
  list beside them.
- Do not change what a tag is: a label and a category (`facts.category`), kept as the editor's patches on the server.
- Edits do not go back to the phone (decision 3, 2026-12-08): the menu is the same everywhere, the saved tags live with
  the scans on the server.

## Pinned conventions

- **ADR 0001:** the menu is `src/shared/thing-categories.ts`, extended: `LABEL_CHOICES` moves there from
  `src/viewer/xr-world-model.ts` (which re-exports it, so nothing breaks), and a `TAG_MENU` built from the two lists
  gives each group its labels. `TAG_CHOICES` (`src/ui/add-tag.ts`) and `CATEGORY_SUGGESTIONS`
  (`src/viewer/object-details.ts`) become reads of it, not lists of their own.
- Each UI renders the menu its own way (a sheet, a world-space panel, chips), but every option it shows comes from
  `TAG_MENU`. A category set anywhere is written as `facts.category` in Memory's spelling.
- **Unity adopts this module.** The Unity project is not on this machine, so it cannot be changed here. The module is
  the one source: publish it as data the Unity app can read (for example a generated `tag-menu.json` beside the app's
  other static files) rather than a copy kept by hand.

## Open questions & answers

- Q: Which labels go under which group? — OPEN, proposed: each label under `defaultCategoryForTag`'s answer in Memory's
  spelling (`thingCategoryFor`), with `other` in every group.
- Q: How does a headset pick a group? — OPEN: the thumbstick steps groups, the trigger opens one. Needs a headset run.
- Q: Pinch-zoom and text size on the phone sheet? — A: `npm run test:viewport` covers them, unchanged.

## Files impacted

- Changed: `src/shared/thing-categories.ts`, `src/viewer/xr-world-model.ts`, `src/ui/add-tag.ts`,
  `src/ar/xr-session-panel.ts`, `src/viewer/object-details.ts`, `src/viewer/object-details-panel.ts`,
  `src/viewer/photo-inventory.ts`, `src/viewer/viewer.ts` (Items, Things, the new-object form)
- Tests: `tests/unit/server/thing_categories.test.ts`, a mock spec for the scanner page, `tests/mock-photo-tags.spec.ts`

## Schema required

None: `TAG_MENU` is a constant. No stored field changes.

## Definition of Done

- [ ] Every surface above offers `TAG_MENU`'s groups in the same order, and no surface has a list of its own.
- [ ] A category set on the phone, the headset or the editor reads back the same in the editor and the inventory.

## Tests

- [ ] Unit: `TAG_MENU`'s groups are Memory's categories, quick ones first; every label is in a group; `TAG_CHOICES` and
  `CATEGORY_SUGGESTIONS` are read from it.
- [ ] Mock spec: a tag set on the scanner page arrives with `facts.category` in Memory's spelling, and the editor's
  photo tag editor shows the same groups in the same order.

```
npm run test:viewport && npm run typecheck:tests && npx tsc --noEmit
```

## Acceptance Criteria

- [ ] On the phone, the headset and the editor, the menu shows the same groups in the same order. A lamp filed under
  Lighting on the phone reads as Lighting in the editor and in the inventory.

## Risks / potential issues

- **Risk:** thirty groups on a phone. — **Mitigation:** the Unity layout: the current tag above the quick groups, the
  rest behind "More".

## Subtasks

1. [ ] The menu in the shared module. 2. [ ] The editor's surfaces. 3. [ ] The phone sheet. 4. [ ] The headset panel.
5. [ ] The data file for Unity. 6. [ ] Tests and device runs.
