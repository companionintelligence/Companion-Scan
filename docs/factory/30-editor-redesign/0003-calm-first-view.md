> **Type:** Frontend
> **Wave:** 30-editor-redesign
> **Branch:** `feat/editor-3-calm-view`
> **Commit style:** `type(scope): summary`
> **Design:** the owner's editor review of 2026-12-17, faults 10 and 12
> **Dependencies:** 0002

## Goal

The editor opens on the whole home with its rooms' names over it and nothing else. In a room, the five biggest things have
their names and the rest are dots, which is the phone's rule.

## Non-goals

- Do not move the switches. 0006 makes one Show menu of the four places they are in.
- Do not take the cards over the view away. 0005 does.
- Do not remember what somebody switched on. Each place opens calm.

## Pinned conventions

- ADR 0001: the marks are the phone's, `decorateRoomChips` and `drawRoomMarks` in `src/viewer/viewer.ts` over
  `src/viewer/room-marks.ts`. They rank the things of each room in the editor and of the one room on the phone.
- Each layer still has one switch, `globalLayerVisible` (F-41). The first view only starts some of them off.
- A thing's box and its stand-in model are kept for picking and not drawn, as the phone's view does (`drawThing`,
  `src/viewer/detections.ts`). Bounds draws them all. The picked thing's is always drawn, so the person sees what they move.

## Before implementation

`roomReady`, `decorateRoomChips`, `updateLabels`, `upgradeSemanticMeshes` in `src/viewer/viewer.ts`, `src/world/layers.ts`.

## Open questions & answers

- Q: Which layers start off? A: The walked path, where photos were taken, the floors (which hold the room's flat surfaces),
  the grid and its axes, on top of what was off already. (owner's plan, 2026-12-17)
- Q: What does a click on a thing do while the whole home is shown? A: It goes to the room. The thing has no mark there, so
  picking it would pick something nobody can see. (2026-12-17)
- Q: A place with no rooms? A: It has no names to show, so its things are marked from the start. (2026-12-17)
- Q: How does somebody read a dot? A: Pointing at it shows its name, and the lists have them all. (2026-12-17)

## Files impacted

New: `tests/mock-editor-first-view.spec.ts`.
Changed: `src/viewer/viewer.ts`, `src/viewer/camera-glide.ts`, `public/styles/app.css`, `docs/product/UX_FLOW.md`,
`docs/factory/30-editor-redesign/README.md`.

## Schema required

None.

## Definition of Done

- [x] The first view frames the whole home, with the part under the tool bar left free
- [x] The path, the photos' positions, the floors, the grid and the things' boxes start off
- [x] A room has five names, and a dot or a count for each of the rest
- [x] The thing picked or pointed at always has its name
- [x] A crowd of dots opens by going nearer

## Tests

- [x] `tests/mock-editor-first-view.spec.ts` at three window sizes: what is drawn, the switches, names and dots, the mouse
  over a dot, a click, Bounds

## Acceptance Criteria

The sample home opens with room names alone over its dots. With Bounds on, every thing's box is back.
