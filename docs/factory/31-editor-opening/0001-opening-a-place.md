> **Type:** Frontend
> **Wave:** 31-editor-opening
> **Branch:** `feat/editor-opening`
> **Commit style:** `type(scope): summary`
> **Design:** CI-Design `Companion-Scan/editor/2026-12-18-loading-redesign`, "The plan" and "Building it"
> **Dependencies:** None

## Goal

The editor's first paint is its finished layout, from the HTML and CSS alone, with bars where the place's words will be. The
view says what it is opening in the phone app's words and ticks off each room as its first file is drawn. The place opens
when every room is in or has failed. A room that didn't open says so on its row, over the tools and in what search answers.

## Non-goals

- Do not change the server, the scan files or how a preview is made.
- Do not change how the phone's pages over the editor load (the 3D view of a room or a place, Line up, a solved splat).
  They keep "Loading world..." and wait for every full file.
- Do not change the phone's top bar. 0002 does.
- Do not count bytes or show a percentage.

## Pinned conventions

- ADR 0001: nothing new is stored. A room is the place's area from `homeModel` (`homeRooms`, `homeRoomOf`). Its scans
  are the `ScanManifest`s of `world.scans` in it. The loads are `enqueueScanLoad` and `loadScanIntoWorld`, which gain a
  callback for the first file drawn. No new queue, route or setting.
- `#loading-overlay` still goes away when the place is open. The browser specs wait on that (`sampleHomeDrawn`), so the
  opening's words are in it.
- The rule for which left panel starts open lives in `startsOpen` (`src/viewer/editor-layout.ts`). `public/editor-start.js`
  is a copy of it for the page's head, held to it by `tests/unit/node/editor_start.test.ts`. It is a file because the
  desktop app's policy (`script-src 'self'`) won't run a script written into the page.
- The words: `openingPlace`, `openingNamed`, `roomDidntOpen`, `roomsDidntOpen`, `roomsIn`, `noneArrived` and `STILL_OPENING`
  in `src/ui/fp/view-copy.ts`; `inRoomsThatOpened` in `src/ui/fp/home-copy.ts`; `openFailureWhy` in
  `src/viewer/world-rules.ts`.
- Colours are the editor's tokens. The waiting shapes are `--card` and the band crossing them `--popover`, fixed to the
  window so it crosses every shape at once.

## Before implementation

`loadWorldProject`, `loadScanIntoWorld`, `enqueueScanLoad`, `openPlace`, `showPlaceholder`, `showLoading` and
`homePanelHost` in `src/viewer/viewer.ts`; `src/viewer/home-panel.ts`; `src/viewer/find-box.ts`;
`src/viewer/editor-layout.ts`; `arrangeEditorLayout`.

## Open questions & answers

- Q: When does the place open? A: Once each room has its preview drawn or has failed. The full files go on after. (owner,
  2026-12-18)
- Q: Does the camera follow the rooms in? A: No. It is pointed once, when the place opens, by the same `selectScan` as
  before. (owner, 2026-12-18)
- Q: When do names of things show? A: With the open view. `.label3d`, the room plates and the compass are hidden while the
  page is `is-opening`. (owner, 2026-12-18)
- Q: A scan whose preview was drawn and whose full file then fails? A: It stays in. Its preview stays in the view.
  (2026-12-18)
- Q: A room with two scans, one failed? A: It is in when one is drawn. It didn't open only when every one failed.
  (2026-12-18)
- Q: Search finds the things of a room that didn't open? A: When the place's Things are on its record, yes, so it doesn't
  name that room. It names only the rooms with none on record, whose things come with their files. (2026-12-18)
- Q: A full reload of the same place (a scan deleted elsewhere, the place changed) shows the opening again? A: Yes, with
  search waiting. These come from rare events. A new scan still arrives without one (`refreshWorldScans`).
  (2026-12-18)
- Q: More than eight rooms? A: The view counts them in ("12 of 30 rooms in.") instead of a chip each. (design)
- Q: A room whose scan is still being built, so its file isn't made yet? A: It isn't opening: no chip, not counted, no
  strip. Its row says what it waits for, as before. A place with nothing built yet keeps the words it had: "Nothing could
  be drawn". (review, 2026-12-18)
- Q: A new scan of a room that didn't open? A: The room is in once the scan is drawn. (review, 2026-12-18)
- Q: A thing moved on a preview before its full file comes? A: The move goes over to the same thing in the full file and
  is still not saved, so Done saves it. Line up already kept a scan's move that way. (review, 2026-12-18)

## Files impacted

New: `public/editor-start.js`, `src/viewer/place-opening.ts`, `tests/unit/node/editor_start.test.ts`,
`tests/unit/node/place_opening.test.ts`, `tests/mock-editor-opening.spec.ts`, this wave's folder.
Changed: `viewer.html`, `public/styles/app.css`, `src/viewer/viewer.ts`, `src/viewer/editor-layout.ts`,
`src/viewer/home-panel.ts`, `src/viewer/home-panel-model.ts`, `src/viewer/find-box.ts`, `src/viewer/world-rules.ts`,
`src/ui/fp/view-copy.ts`, `src/ui/fp/home-copy.ts`, `src/viewer/stitch-session.ts`, `src/viewer/stitch-tools.ts`,
`tests/support/fake-dom.ts`, `tests/unit/node/editor_first_view.test.ts`, `tests/unit/node/stitch_session.test.ts`,
`tests/unit/node/stitch_tools_dom.test.ts`, `tests/unit/node/stitch_wiring.test.ts`, `docs/factory/atlas.html`.

## Schema required

None.

## Definition of Done

- [x] `viewer.html` draws the top bar, the panel, its tabs, the rail and the tools where the editor puts them, with its
  icons written in and bars for the place's name and rooms. The retired words are gone from the view.
- [x] `editor-start.js` marks the left panel open by `startsOpen`'s rule, with its kept width, before the first paint
- [x] The view names the place, counts its rooms and ticks each off when its first file is drawn
- [x] A room on its way keeps its name in the list and waits for its second line. The plan and the rail's small plan wait.
- [x] Search, the tools and Account wait while the place opens. Names, the room plates, the compass and the hint come with
  the open view.
- [x] After 10 s the view says it is still opening
- [x] One or more rooms that didn't open: their rows and a strip over the tools with Try again for those rooms
  alone. Search names them too.
- [x] None came: the view says so, with Try again and Details listing what each room's file got back
- [x] A place picked from the menu is named at once and nothing of the one left stays listed
- [x] Reduced motion stops the band and the spinner
- [x] The phone's pages leave the opening at once
- [x] A room still being built is not a room that didn't open
- [x] A thing moved before its room's full file comes keeps the move until Done

## Tests

- [x] `tests/mock-editor-opening.spec.ts`: the first paint at four window sizes and that nothing moves when the script takes
  over; rooms held back; one room failing and Try again; a room still being built; a place with nothing built; a thing
  moved on the preview; a place with Things on record; none came; switching places; reduced motion; the phone's room
  view
- [x] `tests/unit/node/editor_start.test.ts`: `editor-start.js` against `startsOpen` for every window and kept state, its
  widths, the icons written into `viewer.html`
- [x] `tests/unit/node/place_opening.test.ts`: when a room is in or out, the words, the still line, Try again, a room
  still being built, a scan that comes after
- [x] `tests/unit/node/stitch_session.test.ts` and `stitch_tools_dom.test.ts`: a thing's unsaved move goes to its
  counterpart when a root is rebuilt. It still counts as unsaved.
- [x] Every `mock-editor-*` spec and the phone's room view specs still pass

## Acceptance Criteria

The sample home opens with "Opening Home in 3D. 4 rooms." and a chip for each scanned room. Nothing on the page moves
when the script takes over. With the Bedroom's file failing, its row says "Didn't open in 3D." and a strip over the tools
says "Bedroom didn't open in 3D." with Try again, which brings it.
