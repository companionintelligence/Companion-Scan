> **Type:** Frontend
> **Wave:** 30-editor-redesign
> **Branch:** `feat/editor-5-right-panel`
> **Commit style:** `type(scope): summary`
> **Design:** the owner's editor review of 2026-12-17, faults 2, 6, 10 and 12
> **Dependencies:** 0004

## Goal

The right panel is there only while something is picked and says what that is: a thing, a scan, a photo or the place's
settings. Move and Line up take it over until Done or Cancel. The three tabs (Project, Layers, Edit) and the floating
inspector go.

## Non-goals

- Do not move the tools over the view or the top bar's counts, Save Tags and Undo. 0006 does.
- Do not restyle the forms under Advanced. 0007 does.
- Do not change when an edit is saved, apart from a move by numbers, which now waits for Done as a drag does. 0009 does.

## Pinned conventions

- ADR 0001: the words and rules are the phone's. A thing's question and its rows come from `src/viewer/room-view-model.ts`,
  its toasts from `src/ui/fp/view-copy.ts`, what can be made from a scan from `makeRows` (`src/project/room-model.ts`), its states from
  `src/ui/fp/room-copy.ts`, and Move from the phone's Move mode (`src/viewer/move-mode.ts`).
- Every save goes through the editor's one save queue (`editSaves`) with the same patches as before. A thing's removal is
  the Hide patch, so Show it still brings it back.
- The place's name, type and address are written with the `PUT /projects/<id>` the phone uses, and a scan's room with
  `PATCH /projects/<id>/scans/<scanId>`. Nothing is new on the server.
- The phone app's pages of `viewer.html` have no right panel. Their sheets are theirs.

## Before implementation

`syncEditPanel` and the inspector's body in `src/viewer/viewer.ts` as they were at 0004,
`src/viewer/object-panel.ts`, `src/viewer/stitch-tools.ts`, `src/viewer/photo-inventory.ts`, `src/viewer/move-mode.ts`.

## Open questions & answers

- Q: Where does each control of the three tabs go? A: the layers to the View menu, what belongs to a scan to the scan's
  page, what belongs to a thing to the thing's, the rest to Place settings. `tests/support/editor-controls.ts` has each of
  the 359 by name. (owner's plan, 2026-12-17)
- Q: Hide Object or Delete? A: one Remove. Both saved the same patch. (owner, 2026-12-17)
- Q: Does a match compare any two scans? A: no, the server compares scans of the same room or one that is in no room, so
  Line up says so and offers Match to neighbour once it lies over one. (`server/register/place_register.ts`, 2026-12-17)
- Q: Does the newest scan still open by itself? A: it is still the one the jobs run on, and its row is marked, but the
  panel stays closed until somebody picks something. (2026-12-17)

## Files impacted

New: `src/viewer/picked-panel.ts`, `src/viewer/picked-panel-model.ts`, `src/viewer/tag-menu.ts`,
`src/viewer/floor-handles.ts`, `src/viewer/move-numbers.ts`, `tests/unit/node/picked_panel.test.ts`,
`tests/unit/node/move_numbers.test.ts`, `tests/unit/node/floor_handles.test.ts`.
Changed: `viewer.html`, `src/viewer/viewer.ts`, `src/viewer/photo-inventory.ts`, `src/viewer/object-panel.ts`,
`src/viewer/stitch-tools.ts`, `src/viewer/move-mode.ts`, `public/styles/app.css` and the specs that went through the old
tabs.

## Schema required

None.

## Definition of Done

- [x] With nothing picked there is no right panel, and Close lets go of what is picked
- [x] A thing, a scan, a photo and the place each have one page, with what is rarely needed folded under Advanced
- [x] Move and Line up save on Done and put everything back on Cancel and Escape
- [x] A photo is as big as the window allows, with the names of the things in it
- [x] The three tabs, the floating inspector and their styles are gone
- [x] Every control of the old panel is on a page, in the View menu or named with what does its work

## Tests

- [x] `tests/mock-editor-panel-reach.spec.ts`: the wheel and Tab reach every control of each page at 1280 x 600,
  1536 x 649 and 1920 x 1080, and a finger does on a phone
- [x] `tests/mock-editor-controls.spec.ts`: the list of the 359 controls
- [x] `tests/unit/node/picked_panel.test.ts`, `move_numbers.test.ts`, `floor_handles.test.ts`
- [x] The editor's other browser specs go through the new pages

## Acceptance Criteria

In the sample home a press on the sofa opens its panel with its photo, Move, Rename and Remove. Move shows an arrow and a
ring on the floor and five numbers. Done saves it and says so, with Undo.
