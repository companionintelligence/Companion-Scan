> **Type:** Frontend
> **Wave:** 30-editor-redesign
> **Branch:** `feat/editor-2-rooms`
> **Commit style:** `type(scope): summary`
> **Design:** the owner's editor review of 2026-12-17, fault 5
> **Dependencies:** 0001

## Goal

On a computer, a press on a room goes to it: on its name in the view, its name in the list or its dots. It works whether or
not the room is lined up. The address names the room, so a link or a reload opens it and Back returns to the one before.

## Non-goals

- Do not draw the plan or a list of rooms. 0004 does, and its rows call the same function.
- Do not change the phone's Home in 3D. It draws lined-up rooms only and keeps its card.
- Do not limit how many things are named. 0003 does.

## Pinned conventions

- ADR 0001: a room is an area of the place, with the scans Home files under it (`homeModel`, `src/project/home-model.ts`). No
  new type on the server, and `room=` holds the area's id, which the Room page's address already uses.
- The phone's functions are used for both: `drawHomeLabels`, `placeHomeLabels`, `pickHomeRoom` and `homeRoomAt` in
  `src/viewer/viewer.ts`. `DESK_ON` says which rooms they draw.
- A room stands where its lined-up scans are. With none lined up it stands where its newest scan is.
- The redesign's colour and type tokens are shared with the editor by one block, `TOKENS: the redesign` in
  `public/styles/app.css`. New styles go in `PAGE: viewer, the editor (wave 30)` at the end of the viewer's.

## Before implementation

The Home in 3D section of `src/viewer/viewer.ts`, `src/viewer/place-history.ts`, `renderItemsPanel`, `fitCamera`.

## Open questions & answers

- Q: A click on empty floor puts the rooms back on the phone. Here too? A: No. On a computer a click on nothing is how
  people let go of a thing, so it keeps the room. Esc, the place's name and Recenter go back. (2026-12-17)
- Q: What does Esc do first? A: One step each: the open menu, the tool, the picked thing, then the room. (owner's plan)
- Q: A scan placed by GPS can be streets away. Does the whole place include it? A: Only rooms within 40 m of the newest
  one are framed. The others are in the list and in the view's names. (2026-12-17)
- Q: Scans with no room? A: Their dots don't get a name over them, because they can lie anywhere. (2026-12-17)

## Files impacted

New: `src/viewer/camera-glide.ts`, `tests/unit/node/camera_glide.test.ts`, `tests/mock-editor-rooms.spec.ts`,
`tests/support/sample-home.ts`.
Changed: `src/viewer/viewer.ts`, `src/viewer/place-history.ts`, `viewer.html`, `public/styles/app.css`,
`tests/unit/node/place_menu.test.ts`, `tests/unit/node/footprint_tokens.test.ts`, `docs/product/UX_FLOW.md`,
`docs/factory/atlas.html`.

## Schema required

None.

## Definition of Done

- [x] Every scanned room has its name over it in the view
- [x] A press on a room's name, row or dots turns the view to it in 300 ms, or cuts to it under reduced motion
- [x] The other rooms drop to 60%
- [x] `?room=` opens a room, a reload keeps it, and Back and Forward go between rooms and places
- [x] Esc, the place's name over the view and Recenter go back to the whole place

## Tests

- [x] `tests/mock-editor-rooms.spec.ts` at three window sizes: the name, the row, the dots, the reload, Back, Esc
- [x] `tests/unit/node/camera_glide.test.ts`: the whole room fits and fills the view; the turn and the cut
- [x] `tests/unit/node/place_menu.test.ts`: rooms in the address and the history

## Acceptance Criteria

In a home where nothing is lined up, one click on Bedroom shows the Bedroom, and the copied address opens it on another
computer.
