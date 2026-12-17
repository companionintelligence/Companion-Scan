> **Type:** Frontend
> **Wave:** 30-editor-redesign
> **Branch:** `feat/editor-1-reach`
> **Commit style:** `type(scope): summary`
> **Design:** the owner's editor review of 2026-12-17, faults 1 to 4 and 9
> **Dependencies:** None

## Goal

On a laptop, everything in the editor's left panel can be reached, another place can be opened from the place's name in the
top bar, and Back returns to the place before. A panel somebody closes is still closed the next day.

## Non-goals

- Do not change what the tabs hold or which panel a tab opens. 0004 and 0005 replace both.
- Do not add rooms, counts of things or small plans to the place menu. The plan's drawing comes with 0004.
- Do not remember anything for a phone's sheets. They start closed each time.

## Pinned conventions

- ADR 0001: a place is a `Project`. The menu reads `GET /projects` and `GET /project-locations`, which the page already
  asks for. No new route, field or type on the server.
- The menu is one more `<details>` of the top bar, so `wireMenuDismiss` and `wireMenuPanels` (`src/viewer/editor-layout.ts`)
  close it and draw it in the top layer on a phone as they do the others.
- Its words are the phone's place switcher's (`src/ui/fp/home-copy.ts`).
- The address names a place with `?project=` (`src/viewer/world-rules.ts`). `?world=` goes when another place is opened,
  because `worldSlugFrom` reads it first and "Open on another device" then linked to the place before.
- The panels' state is one key in `src/shared/storage-keys.ts`.

## Before implementation

`src/viewer/editor-layout.ts`, `selectActiveProject` and `switchSidebarTab` in `src/viewer/viewer.ts`,
`tests/mock-editor-panel-reach.spec.ts`.

## Open questions & answers

- Q: Where do the Project tab's lists of places go? — A: Into the menu, and out of the tab. (owner's plan, 2026-12-17)
- Q: How does the menu list the scans that have no place? — A: As one row at the end, `3 older scans not in a place`. The
  editor opens them as it did `Unassigned`. (2026-12-17)
- Q: Does Back ask about unsaved changes? — A: Yes, the same question. Cancel keeps the place and its address.
  (2026-12-17)

## Files impacted

New: `src/viewer/place-menu.ts`, `src/viewer/place-history.ts`, `tests/unit/node/place_menu.test.ts`.
Changed: `viewer.html`, `src/viewer/viewer.ts`, `src/viewer/editor-layout.ts`, `src/shared/storage-keys.ts`,
`public/styles/app.css`, `docs/product/UX_FLOW.md`, `docs/factory/atlas.html`, `tests/mock-editor-panel-reach.spec.ts`,
`tests/mock-frame-banner.spec.ts`, `tests/unit/server/editor_world_rules.test.ts`.

## Schema required

None on the server. One localStorage key, `companion-scan-editor-panels`:
`{ drawers: { <panel id>: 'open' | 'closed' }, tab: <the left panel's tab> }`.

## Definition of Done

- [x] Each tab of the left panel scrolls as one, under the tabs
- [x] The place's name opens the places, with the open one ticked and Place settings under them
- [x] Back and Forward go between places, and the address names one place
- [x] A closed panel stays closed after a reload and its tab names the list it opens
- [x] The two lists of places and their styles are gone from the Project tab

## Tests

- [x] `tests/mock-editor-panel-reach.spec.ts`: every control of the left panel's five tabs with the wheel and with Tab at
  three window sizes, the menu's last place with the wheel, a closed panel after a reload
- [x] `tests/unit/node/place_menu.test.ts`: the menu's order, the address and the history
- [x] `tests/unit/server/editor_world_rules.test.ts`: what is remembered and where

## Acceptance Criteria

On a 1280 x 600 window with 14 things and 13 places, each one is under the pointer after scrolling, and a click reaches it.
