> **Type:** Frontend
> **Wave:** 31-editor-opening
> **Branch:** `feat/editor-phone-search`
> **Commit style:** `type(scope): summary`
> **Design:** CI-Design `Companion-Scan/editor/2026-12-18-loading-redesign`, "The top bar on a phone"
> **Dependencies:** None
> **Built in:** #523

## Goal

On a phone the editor's top bar gives the place's name the row, with Find, More and Share as icons. A tap on Find gives the
search the whole bar with Cancel beside it. Cancel empties it and brings the name back, as Esc does on a computer.

## Non-goals

- Do not change the top bar on a computer or in a window wider than 720 px.
- Do not change what search finds or how its answers look.
- Do not add a second row to the bar. It would cost the view 52 px.

## Pinned conventions

- ADR 0001: the search is `createFindBox` (`src/viewer/find-box.ts`) and its field `#find-thing`. Cancel calls the box's own
  `clear()`, the one Esc runs. No new state.
- The phone width is `SHEET_LAYOUT_QUERY` (`(max-width: 720px)`, `src/viewer/editor-layout.ts`).
- The bar keeps the search while words are in it, because the view keeps marking what they found until they're emptied.
- Cancel is an `ed-btn is-quiet`, hidden on a computer.

## Before implementation

`src/viewer/find-box.ts`, `#top-toolbar` in `viewer.html`, the top bar's rules in `public/styles/app.css` under
`(max-width: 720px)`.

## Open questions & answers

- Q: How does search fit on a phone? A: As an icon that takes the whole bar when used. (owner, 2026-12-18)
- Q: What does Cancel do with words in the box? A: Empties them as Esc does and puts the bar back. (design)

## Files impacted

Changed: `viewer.html`, `public/styles/app.css`, `src/viewer/find-box.ts`, `docs/factory/31-editor-opening/README.md`,
`docs/factory/atlas.html`.
New: `tests/mock-editor-phone-search.spec.ts`.

## Schema required

None.

## Definition of Done

- [x] At 390 x 844 the bar holds the place's menu, then Find, More and Share as icons. A name too long for the row ends
  in "..." and leaves the icons on the screen.
- [x] A tap on Find gives the search the whole bar with Cancel. The keyboard is in the field (the field has focus in
  Chromium; whether Safari on an iPhone raises the keyboard is not tried).
- [x] The bar stays so while words are in the box. Cancel or Esc empty it and bring the name back.
- [x] Nothing changes at 1280 x 600, 1536 x 649 or 1920 x 1080

## Tests

- [x] `tests/mock-editor-phone-search.spec.ts`: the bar at a phone's width, a long name, Find, typing, Cancel, Esc; the
  bar unchanged on a computer

## Acceptance Criteria

On a 390 x 844 window the sample home's name has the bar. A tap on Find, then "lamp", shows its answers under a bar that is
all search with Cancel. Cancel brings "Home" back with nothing marked in the view.
