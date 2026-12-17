> **Type:** Frontend
> **Wave:** 30-editor-redesign
> **Branch:** `feat/editor-4-left-panel`
> **Commit style:** `type(scope): summary`
> **Design:** the owner's editor review of 2026-12-17, faults 1, 3, 4, 8 and 9
> **Dependencies:** 0003

## Goal

One panel on the left is the way around the editor: the place's plan, then Rooms, Things, Photos and Notes for the whole
place, or Things, Scans, Photos and Notes for the room the view is in. In a window of any size it closes to a rail.

## Non-goals

- Do not change the right panel's forms. They keep their three tabs (Project, Layers, Edit) until 0005, which shows them
  for what is picked.
- Do not move the tools, the View menu or the top bar's counts. 0006 does.
- Do not restyle the right panel. 0007 does, once 0005 has settled what is in it.

## Pinned conventions

- ADR 0001: the rooms, the plan, the things and their lines are the phone's. `homeRooms` and `roomsApart`
  (`src/ui/home/`), `drawPlacePlan` and `planBlocks` (`src/ui/fp/footprint.ts`), `catalogueRows` (`src/world/catalogue.ts`)
  and the words in `src/ui/fp/room-copy.ts`. Nothing is stored that was not stored before, apart from the panel's width and
  whether it is a rail (`src/shared/storage-keys.ts`).
- Adding, renaming and removing a room write the place's areas with the same `PUT /projects/<id>` the phone's room page
  uses, its revision and its one retry included.
- A note on a room is the same comment with `areaId`, which the server already takes.

## Before implementation

`src/viewer/editor-layout.ts`, `renderItemsPanel` and `renderCataloguePanel` in `src/viewer/viewer.ts`, `src/ui/fp/rooms.ts`.

## Open questions & answers

- Q: How does the panel get out of the way? A: Hide panel in the top bar, Ctrl+B, or its edge dragged in to the side. The
  rail keeps the plan and the four lists. Under 1100 px the panel starts as the rail, and a list opened from it lies over the
  view until something is picked or Esc. (owner, 2026-12-17)
- Q: Where do scans go? A: They belong to a room, so their list is there once a room is open. Scans with no room are under
  No room set. (owner's plan, 2026-12-17)
- Q: What replaces the two filters of Things? A: Find a thing, and the room the view is in. (owner's plan, 2026-12-17)
- Q: Where does the Navigate menu's way to scan go? A: Add a room, at the foot of the panel, with the phone's code, files
  from this computer and a headset. (owner's plan, 2026-12-17)

## Files impacted

New: `src/viewer/home-panel.ts`, `src/viewer/home-panel-model.ts`, `src/ui/ask-text.ts`, `tests/support/editor-page.ts`,
`tests/support/editor-controls.ts`, `tests/fixtures/editor-controls.json`, `tests/mock-editor-controls.spec.ts`,
`tests/mock-editor-panels.spec.ts`, `tests/unit/node/editor_panels.test.ts`, `tests/unit/node/home_panel.test.ts`.
Changed: `viewer.html`, `src/viewer/viewer.ts`, `src/viewer/editor-layout.ts`, `src/viewer/photo-inventory.ts`,
`public/styles/app.css` and the specs that went through the old tabs.

## Schema required

None.

## Definition of Done

- [x] The plan, the tabs and the room's head stay in sight while a list scrolls
- [x] A room opens from the plan, the list, the view or the address, and all four agree
- [x] The panel is open, a rail or over the view, and a reload keeps the first two
- [x] Adding, renaming, scanning again, downloading and removing a room work from the panel
- [x] The old tab strip, the Items tree, the Things filters and their styles are gone
- [x] A test holds the list of the controls the editor had before the wave

## Tests

- [x] `tests/mock-editor-panels.spec.ts` at three window sizes: the lists, a room, the rail, over the view, the edge dragged
- [x] `tests/mock-editor-controls.spec.ts`: each of the 359 controls is on a screen and takes the pointer, waits for
  something the sample home lacks and says what, or is gone and says what does its work
- [x] `tests/mock-editor-panel-reach.spec.ts`: the wheel and Tab reach every control, with the panel open and as the rail

## Acceptance Criteria

The sample home opens with its plan and five rooms. Hide panel gives the view its width back and leaves a rail of four lists.
