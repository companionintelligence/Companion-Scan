> **Type:** Frontend
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design: A23 (with A23b, A23c and A23d), A24, A26 (with A26b), A07's search and Rooms | Things,
> section 5's Segmented control, List row, Bottom sheet and Toast. The kit's screens (`screens/A23*.html`,
> `screens/A24-home-in-3d.html`, `screens/A26*.html`) are the reference markup.
> **Dependencies:** 0012

## Goal

Three screens that work on the whole place rather than one room. Home finds a thing: a search field and a Rooms |
Things switch under the tray, the place's things by room and answers as you type that say which room a thing is in.
Look around in 3D with two rooms or more opens Home in 3D, every lined-up room together, with a way into each. Line
up opens a page where a room not lined up is dragged and turned into place on the plan, then matched to its neighbour
by the server's wall match. Today Home has no search and no Things, Look around in 3D opens the desktop editor on the
whole place (`openEditorOn`, `src/main.ts`). Line up opens the editor's Edit tab (`edit=1`).

## Non-goals

- Do not change the desktop editor, a `?world=…` link or the editor's own Edit tab on a computer.
- Do not change how a scan is placed, matched or stored. Placing by hand saves today's scan patch and Undo reverts it;
  the match is today's `POST /worlds/:slug/neighbour-match`.
- Do not add a server route, a job or a field on the server.
- Share (A29) is 0015's: Home in 3D's top bar leaves it off, as the 3D view does.

## Pinned conventions

- Words on screen are the design's, word for word: A23's in `src/ui/fp/home-copy.ts` (`THINGS_COPY` and its
  functions), A24's and A26's in `src/ui/fp/view-copy.ts`. "Home" is the place's name, "Living room", "Bedroom" and
  "Hall" are rooms' names and "lamp" the words typed.

### A23 Things in Home

- **Where**: under the Not lined up yet tray on Home (A07): the search field, then the Rooms | Things switch, then the
  list the switch chose. Both stay hidden until there is a room (A06's build note). Rooms is today's rooms list.
- **Search**: a 52 px field with the search icon, the placeholder "Find a thing in Home" and, once something is typed,
  Clear (the field's own button, primary colour). It matches each word typed against the start of a word in a thing's
  name or its one-line description, ignoring case, as you type (`searchThings`, `src/project/home-things.ts`). While
  something is typed the page shows the place's head, the field and the answers only: the plan, Look around in 3D, the
  tray, the switch, the lists and the ways to scan step aside. Scan a room stays pinned. Clear (or emptying the
  field) brings them back.
- **Answers**: "2 things called lamp" ("1 thing called lamp"), then a row per thing: its photo (the inventory's crop,
  as the Room page) or the box mark, its name and "Living room. Seen today." (`Seen 9 Dec.` on another day, with the
  year when it isn't this one). None: "Nothing called drill in Home. Try another word, or look in another place." The
  count and None are a polite status.
- **Things**: "Check these (3)" first, a row with the question mark that opens a sheet of the same rows as the Room
  page's Check these, for every room (unsure finds with Yes, Rename and Remove; spots not found with Place it), under
  their rooms' names. Then each room with things: its name and its count on the right, a header that sticks while the
  page scrolls, then its things (photo, name, description; "Seen in 2 scans, last today." when two scans or more saw
  it). Rooms in Home's order. Empty: "No things yet. Things appear as you scan rooms."
- **A thing** (an answer or a row) opens its Thing sheet (A22) in its room's 3D view:
  `?project=<id>&scan=<its scan>&thing=<its tag id>`, which `src/viewer/viewer.ts` selects and opens once the room is
  drawn. A thing whose spot wasn't found opens its room's page, where Place it is.
- **The phone's copy**: every time Home reads a place's inventory (`GET /worlds/:slug/inventory`) it keeps the rows,
  with each one's room and when it was last seen, in a new `things` store of the `'ci-xr-projects'` database
  (version 4; a store added behind a version bump, which `CLAUDE.md` says is safe). Offline, or before the
  inventory answers, Home searches and lists that copy. The answers then say "Searching what's on this phone." (cloud-off
  icon) above the count. Photos need the server, so offline rows show the box mark.

### A24 Home in 3D

- **When it shows**: Look around in 3D on Home with two rooms or more opens `viewer.html?project=<id>&view=home`; with
  one room it opens that room's 3D view (0012), as today. On a phone's layout (`SHEET_LAYOUT_QUERY`) `viewer.ts` mounts
  the 3D view (`src/viewer/room-view.ts`) for the whole place (`homeViewWanted`, `room-view-model.ts`). Without
  `view=home`, or on a computer, the page is today's editor.
- **What is drawn**: the place's scans that are lined up (`scanLinedUp`: verified, provisional or placed by hand). The
  others are switched off as the Scans list does. Framed together on the 2nd to 98th percentile of their points, from
  the room view's angle; Recenter does the same.
- **Top bar**: Back "Home" goes to `/` (Home); the title "Home in 3D" in the middle. Android Back does the same with
  nothing open.
- **Room labels**: each lined-up room's name on a glass plate over the middle of its points, as the things' chips
  are drawn. A tap on a room's plate or its dots picks the room: it stays at full strength and the others' dots drop
  to 60%. The room card: "Living room. 18 things." and "Open Living room" (primary), which opens the room's 3D view.
  A tap on empty floor or the plate again puts the rooms back.
- **Not lined up**: "Bedroom isn't lined up, so it isn't shown." with Line up (A26) in a glass card over the tool bar
  (or over the room card). With several rooms not lined up, the first in Home's order.
- **Opening**: "Opening Home in 3D. 3 rooms, 35 things." Didn't open: "Home didn't open in 3D." with today's
  sentence under Details.
- **Tools**: the room view's four. Plan draws the place plan (`drawPlacePlan`, `src/ui/fp/footprint.ts`) of the
  lined-up rooms' tiles at one scale, names inside each room. Measure is the room view's. Show adds a Rooms group
  with one switch per lined-up room, which hides that room's scans. Things and the thing sheet work as in a room.
- **Compass and scale bar** sit above the cards, as in the room view.

### A26 Line up by hand

- **When it shows**: Line up (Home's tray, the Room page's news and Home in 3D's card) opens
  `viewer.html?project=<id>&scan=<the room's newest scan>&edit=1`. On a phone's layout `viewer.ts` mounts the line-up
  page (`src/viewer/line-up-view.ts`) over the editor (`lineUpWanted`); on a computer it is today's Edit tab.
- **The page** follows the phone's light or dark setting, as pages do: top bar Cancel, "Line up Bedroom", Done (both
  84 px so the title is centred). "Drag Bedroom into place. Turn it with two fingers." Then the plan, filling the
  height the controls leave. Pinned at the foot: Turn ("15° left", "15° right"), Nudge (Left, Right, Up, Down) and the
  match button.
- **The plan**: `drawPlacePlan` with every lined-up room's tiles (`tilesFromPoints` of each room's scans, as the
  editor shows them) on one grid in the place's frame. The room being lined up is drawn where it is now, dashed with
  `--scan-control-line` and its tiles at 60%. Up on the plan is the place's −z, as the room view's Plan. The plan's
  extent is the rooms with one tile round them, as the design draws the place to the plan's edges, and it is fixed
  while the page is open, so a drag never rescales the plan under the finger.
- **Moving**: one finger drags the room; two fingers turn it about its middle (and drag). Turn buttons turn 15°;
  Nudge moves 10 cm. Each changes the editor's unsaved move of the scan (`stitch-tools.ts`'s transform session),
  so the editor's own rules hold: the size stays and the height stays.
- **Done** saves the move as today's scan patch (`saveSelectedTransform`), then goes back where Line up was pressed
  (Home, or the Room page) with "Bedroom placed by hand." and Undo, which reverts that patch (the revert route
  `postPatchRevert` uses). The page hands Home the scan, the patch and the matched scan on the address
  (`&placed=&patch=&match=`); Home takes them off as it reads them, so a reload says nothing. The Room page's Line up
  adds `back=room`. Done with nothing moved goes back with nothing said. Cancel discards the move and goes back.
  Android Back is Cancel. A save that fails stays on the page with "beta-red didn't take that change. Try again."
  (`notChanged`), as the Room page says it.
- **Match**: "Match to Hall" with the magnet icon shows only while the room's tiles overlap a lined-up room's, named by
  the room the editor's pick finds (`chooseNeighbour`: the scan whose footprint shares the most floor, never one filed
  under another room; see the open question). Busy: "Matching to Hall". The answer is the server's:
  - a match: the sheet "Match to Hall" / "Moves it 54 cm and turns it 3.0°." / "1199 of 1199 wall cells line up
    (100%), 2.5 cm apart." / Accept match / Discard. The room is drawn where the match puts it and the dragged
    outline stays faint. The plan stays above the scrim, as A26b draws it: the sheet's backdrop is clear, the bar and
    the hint dim, Turn and Nudge go under the sheet and the plan takes the height above it. Accept saves through the
    same patch route and leaves as Done does, with "Bedroom lined up with Hall." and Undo. Discard, Back or a tap
    off the sheet puts the room back where it was dragged to;
  - no match: the server's sentence, with "(RMS)" and internals left out, then "Line it up by hand, or drag it closer
    and match again.";
  - busy (503): "Another match is running on beta-red. Try again in a moment.";
  - any other failure: "beta-red didn't take that change. Try again." The room stays where it was.
- **Pills afterwards** are Home's and the Room page's as built: a room placed by hand reads Placed by hand
  (`isHandPlaced`), one matched reads Lined up once the match is saved and it is no longer at its calibration.
- **States**: picked up, dragging, turned, match offered, matching, match shown, no match, accepted, done, undone.
- Every id the line-up page sets is `line-up` (its root) or starts with `line-up-`; Home's search starts with
  `home-search` and its Things list with `home-things`; Home in 3D's are the room view's (`room-view-…`).
- ADR 0001: no new route, job, server field or config variable. Things are the inventory's rows (`InventoryThing`),
  rooms are `PlaceArea`s, placing is an `EditPatch` the editor already sends and the match is today's route. The one
  new store is the phone's copy of the inventory rows, in the existing `'ci-xr-projects'` database behind a version
  bump; it extends nothing on the server and its rows are `InventoryThing`s with the room and the date added.

## Before implementation

- The kit: `screens/A23-things-in-home.html`, `A23b-search-results.html`, `A23c-no-results.html`,
  `A23d-offline.html`, `A24-home-in-3d.html`, `A26-line-up-by-hand.html`, `A26b-match-to-hall.html`.
- `src/ui/fp/home.ts`, `home-screen.ts`, `home-copy.ts`, `room-page.ts`, `segmented.ts`, `sheet.ts`, `row.ts`,
  `footprint.ts` (`drawPlacePlan`, `PlacedRoom`).
- `src/project/home-model.ts`, `room-model.ts`, `project-store.ts`.
- `src/viewer/room-view.ts`, `room-view-model.ts`, `viewer.ts` (`saveSelectedTransform`, `postEditPatch`,
  `postPatchRevert`, the room view's hooks), `stitch-tools.ts`, `stitch-session.ts`, `neighbour-match.ts`.
- `src/world/neighbour-match.ts`, `scan-hand-placement.ts`; `server/register/neighbour_match.ts` (the sentences).

## Open questions & answers

- Q: Match to Hall, a different room. A: Today's server never matches two rooms: `PLACE_REGISTER_EXCLUDE_OTHER_AREAS`
  is on, the route refuses scans filed under different areas and the editor's pick leaves them out. So Match shows
  only when the room overlaps another lined-up scan of the same room. It is named by that room. Matching a room to
  its neighbour room as A26 draws it needs the server's rule changed. OPEN for the owner.
- Q: The neighbour must be lined up. A: The editor's pick doesn't check, so the page picks from the lined-up rooms'
  scans only. Stated here because it is the page's rule, not the editor's.
- Q: "Seen in 2 scans". A: An inventory row lists every scan that saw it (`scanIds`); two or more give the line.
  "Last" is the newest of those scans' dates.
- Q: Check these on Home (A23 draws the row, not what it opens). A: A sheet with the Room page's Check these rows for
  every room. OPEN for the owner.
- Q: Open Living room (A24): the room's page or its 3D view? A: Its 3D view, whose Back goes to the Room page. OPEN for
  the owner.
- Q: Home in 3D's things. A: The five biggest across Home have names, as the room view's rule. The rooms' plates are
  placed first and a chip that would cover one gives way, so at the whole place's scale only the rooms are named, as
  A24 shows; zoomed in, the chips come back. OPEN for the owner.
- Q: Home in 3D with no room lined up (two rooms, neither with marks). A: Nothing is drawn and the not lined up card
  names the first room with Line up. OPEN for the owner.
- Q: With the match only between scans of one room (the first question), the sheet reads "Match to Bedroom" and the
  toast "Bedroom lined up with Bedroom." on Line up Bedroom. A: Built as the design's words with the neighbour's room
  name; they read oddly until the server matches across rooms. OPEN for the owner, with the first question.

## Files impacted

- New: `src/project/home-things.ts` (the things by room, the search, the phone copy's rows; pure),
  `src/viewer/line-up-view.ts` (the page), `src/viewer/line-up-model.ts` (the plan's rooms, the drag's maths, the
  match's words; pure), `tests/unit/node/footprint_things.test.ts`, `tests/unit/node/footprint_line_up.test.ts`,
  `tests/mock-footprint-things.spec.ts`, `tests/mock-footprint-home-3d.spec.ts`, `tests/mock-footprint-line-up.spec.ts`.
- Changed: `src/ui/fp/home.ts`, `home-screen.ts`, `home-copy.ts`, `room-page.ts` (its Check these rows shared with
  Home's sheet), `view-copy.ts`; `src/project/project-store.ts` (the `things` store); `src/viewer/room-view.ts` and
  `room-view-model.ts` (the place's scope, `homeViewWanted`, `lineUpWanted`, `&thing=`), `viewer.ts` (the hooks);
  `src/main.ts` (Look around in 3D and Line up); `public/styles/app.css`; `package.json` (`test:footprint`); this
  wave's README.

## Schema required

The phone's `'ci-xr-projects'` database gains a `things` store (version 3 to 4), keyed by place: the place's
inventory rows as Home last read them. Nothing on the server changes.

## Definition of Done

- [x] Home's search answers as you type, online and offline, with the design's words.
- [x] Rooms | Things; Things by room with sticky headers, Check these and Empty.
- [x] A thing opens its sheet in its room's 3D view.
- [x] Home in 3D: lined-up rooms framed together, room labels, a tapped room's card, the not lined up card, Show's
  Rooms, Plan of the place.
- [x] Line up by hand: drag, turn with two fingers, Turn and Nudge, Done with Undo, Cancel.
- [x] Match with its sheet, Accept with Undo, Discard, no match and busy.
- [x] The desktop editor and its Edit tab unchanged.

## Tests

- [x] Unit (`footprint_things.test.ts`): the words; `searchThings` (words, starts of words, descriptions, case); the
  things by room; Seen and Seen in 2 scans; the phone copy's rows.
- [x] Unit (`footprint_line_up.test.ts`): the words; `homeViewWanted`, `lineUpWanted`; the plan's grid; the drag and
  turn's matrix; the match's sentences.
- [x] Browser at 411 x 960: Home's search (answers, none, offline) and Things; Home in 3D (opening, a room tapped, not
  lined up, Show's Rooms, Back); Line up (drag, Turn, Nudge, Done and Undo, Match with Accept, no match, Cancel).
- [x] The editor's specs at desktop size pass as they were. `mock-measure-area`'s "picks points on a scan" fails on
  `main` too.
- [x] `npm run verify`.

## Acceptance Criteria

- [x] Given Home with a lamp in two rooms, typing "lamp" lists "2 things called lamp" with "Living room. Seen today."
  and "Bedroom. Seen 9 Dec."; offline the same answers come with "Searching what's on this phone."
- [x] Given three lined-up rooms and Bedroom not, Look around in 3D opens Home in 3D with three rooms drawn and
  "Bedroom isn't lined up, so it isn't shown."; a tap on Living room reads "Living room. 18 things."
- [x] Given Line up Bedroom, a drag and Done save one scan patch and toast "Bedroom placed by hand." with Undo, which
  reverts it.
- [x] Given the editor at 1440 px with `edit=1`, nothing changes.

## Risks / potential issues

- **Risk:** lining up loads every scan of the place into the editor, which is slow on a phone for a big place.
  **Mitigation:** the plan is drawn once from the loaded points; a room still loading is left off until it has loaded.
- **Risk:** a version bump of `'ci-xr-projects'` while an older tab holds the database open blocks the upgrade.
  **Mitigation:** the store opens as today (`onblocked` already reported); the copy is a cache, so a phone that can't
  upgrade searches only while online.

## Subtasks

1. [x] This ticket.
2. [x] A23: the model, the phone copy, Home's search and Things, with their tests.
3. [x] A24: Home in 3D on the room view, with its tests.
4. [x] A26: the line-up page, with its tests.
5. [x] The browser specs; `verify`.
