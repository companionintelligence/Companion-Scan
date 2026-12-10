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

## Before implementation

First, check the work is still needed: `grep -rn TAG_MENU src server scripts tests`. If it finds the menu, record that
here and stop.

- Checked 2026-12-10 on `claude/one-tag-menu-029eae` (main at `501d466`): the grep found nothing. `TAG_CHOICES`
  (`src/ui/add-tag.ts`), the photo tag editor and `newObjectSuggestions` each still filtered `LABEL_CHOICES` on their
  own, and `CATEGORY_SUGGESTIONS` was `THING_CATEGORIES`. The work was still needed.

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

- Q: Which labels go under which group? — A (2026-12-10, the proposal taken as the answer): each label under
  `thingCategoryFor(defaultCategoryForTag(label))`, Memory's spelling of the category the scanner already gives it
  (`tagMenuCategoryOf`), with `other` in every group. So `chair`, `table`, `sofa`, `bed`, `shelf` and `desk` are under
  Furniture and `tv` under Electronics. Memory has no category for `lamp`, `plant`, `door` or `window`
  (`thingCategoryFor` maps them to nothing rather than to a guess, wave 25), so the proposal files them under none:
  they make one more group, "No category", offered with the quick groups because a room scan meets them as often as a
  chair. A lamp is therefore filed under no category on every surface. The Acceptance Criteria's "Lighting" is not one
  of Memory's categories; whether Memory gains one, or a lamp goes under another, is for Memory's contract
  (`26-memory-contract`, Liam), and changing `WORD_CATEGORIES` would change the inventory too.
- Q: How does a headset pick a group? — OPEN until a headset run (Checklist F step 8, `docs/testing/DEVICE_TESTING.md`).
  Built as proposed. The session panel names a group, which the thumbstick and Previous/Next step; Open, or a trigger
  aimed off the card, opens it; the same controls then step its labels, a trigger at the room places one, and Groups
  goes back. The world editor (`xr-world.ts`) opens a selected marker's menu on its label's group, the thumbstick steps
  its labels as before, and the trigger on the selected marker again switches between the labels and the groups. Only
  the iwer emulator has run either.
- Q: Pinch-zoom and text size on the phone sheet? — A: `npm run test:viewport` covers them, unchanged (passes).
- Q: Where does the phone sheet put "the thing's current tag"? — A: nowhere: the Tag sheet names a new tag, which has
  none yet. The editor's photo tag editor draws it above the groups. The sheet shows the quick groups, the rest behind
  More, and the open group's labels; a typed name is filed under the open group, or under none with no group open.
- Q: Does the category the phone sheet or the headset panel picks reach the store? — A: in part, until `src/main.ts`
  passes it on. The sheet hands it to `place` as a fourth argument and the panel puts it on `AddManualTagDetail.category`,
  and `manualTagDetection` stores what it is given as a person's `category` fact. `src/main.ts` still passes the label
  alone (it was left alone here: wave 29's 0008 is changing it in another worktree), so `manualTagDetection` falls back
  to the group the menu files the label under. A label picked from a group arrives filed under it; a typed name or
  `other` picked inside a group arrives with no category. The follow-up is two lines in `src/main.ts`: `place`'s
  `category` into `addManualTag`, and `detail.category` from `onAddManualTag`, both on to `manualTagDetection`.
- Q: What do the editor's other surfaces offer? — A: the details form's category suggests the menu's categories in its
  order (`CATEGORY_SUGGESTIONS`). The new-object form and the Things list's relabel offer the menu's labels in its order
  (`TAG_MENU_LABELS`; the relabel's suggestions name each label's group), then the Place's own labels. The Items tree
  offers no tag choice to change. The world editor's relabel files nothing: a Thing patch carries a label and a move.
- Q: How does the Unity app get the menu? — A: `public/tag-menu.json`, served at `/tag-menu.json` and copied into the
  build. `npm run gen:tag-menu` writes it from the module, and `tests/unit/server/thing_categories.test.ts` fails while
  the file differs. The Unity project is not on this machine, so reading it there is the Unity side's work.

## Files impacted

- Changed: `src/shared/thing-categories.ts` (`LABEL_CHOICES` moved here, `TAG_MENU`), `src/viewer/xr-world-model.ts`
  (re-exports it; group stepping), `src/ui/add-tag.ts`, `src/ar/xr-session-panel.ts`, `src/ar/xr-panel-layout.ts`,
  `src/viewer/xr-world.ts`, `src/shared/scan-events.ts`, `src/scene/manual-tag.ts`, `src/viewer/object-details.ts`,
  `src/viewer/object-details-panel.ts`, `src/viewer/photo-inventory.ts`, `src/viewer/viewer.ts` (Things, the
  new-object form), `public/styles/app.css`, `docs/testing/DEVICE_TESTING.md` (Checklist F step 8)
- Added: `scripts/gen-tag-menu.ts`, `public/tag-menu.json` (`npm run gen:tag-menu`)
- Tests: `tests/unit/server/thing_categories.test.ts`, `tests/unit/node/xr_world_model.test.ts`,
  `tests/unit/node/wp-2a-scanner-tags-ui.test.ts`, `tests/unit/node/wp-2a-scanner-tags-store.test.ts`,
  `tests/unit/node/wp-19-xr-session-panel.test.ts`, `tests/unit/node/xr_session_panel_scene.test.ts`,
  `tests/unit/node/device_testing_dx.test.ts`, `tests/mock-webxr-scene.spec.ts` (the scanner page),
  `tests/mock-photo-tags.spec.ts`

## Schema required

None: `TAG_MENU` is a constant. No stored field changes: a hand-placed tag's category is the `category` fact
`WorldDetection.facts` already carries (ADR 0001), and `AddManualTagDetail` gains an optional `category`.

## Definition of Done

- [x] Every surface above offers `TAG_MENU`'s groups in the same order, and no surface has a list of its own. (The
  new-object form and the Things relabel offer its labels in its order; the Items tree has no tag choice.)
- [ ] A category set on the phone, the headset or the editor reads back the same in the editor and the inventory.
  The editor: yes (mock spec). The headset: a group's label, yes, stored as a person's `category` (mock spec reads it
  from the scanner's database). The phone: a group's label, yes (unit test). A typed name or `other` filed under a group
  waits on `src/main.ts` passing the category on (above). The inventory reads Memory's spelling as itself
  (`thingCategoryFor`); no end-to-end upload was run.

## Tests

- [x] Unit: `TAG_MENU`'s groups are Memory's categories, quick ones first; every label is in a group; `TAG_CHOICES` and
  `CATEGORY_SUGGESTIONS` are read from it. Also: no surface's code reads `LABEL_CHOICES`, `THING_CATEGORIES` or
  `QUICK_THING_CATEGORIES`, and `public/tag-menu.json` is the module's menu.
- [x] Mock spec: a tag set on the scanner page arrives with `facts.category` in Memory's spelling
  (`tests/mock-webxr-scene.spec.ts`, the headset panel), and the editor's photo tag editor shows the same groups in the
  same order (`tests/mock-photo-tags.spec.ts`).

```
npm run test:viewport && npm run typecheck:tests && npx tsc --noEmit
```

## Acceptance Criteria

- [ ] On the phone, the headset and the editor, the menu shows the same groups in the same order. A lamp filed under
  Lighting on the phone reads as Lighting in the editor and in the inventory. (Needs the phone and headset runs. Memory
  has no Lighting category: a lamp is filed under none, see the first answer above.)

## Risks / potential issues

- **Risk:** thirty groups on a phone. — **Mitigation:** the Unity layout: the current tag above the quick groups, the
  rest behind "More".

## Subtasks

1. [x] The menu in the shared module. 2. [x] The editor's surfaces. 3. [x] The phone sheet. 4. [x] The headset panel
(how it picks a group is open until a headset run). 5. [x] The data file for Unity. 6. [ ] Tests and device runs: the
tests pass; the phone sheet and the headset panel have not run on a device.
