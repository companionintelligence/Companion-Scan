> **Type:** Frontend, with one optional field on a Place (server and client)
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design, screens A06 to A08 (with A06b1 and A06b2) and the flows "A scan from start to result"
> and "Adding a second room"
> **Dependencies:** 0003

## Goal

Home (A06, A07) replaces today's start screen: one place at a time, its rooms, the ways to scan and Scan a room
pinned at the foot. The place switcher (A08) replaces today's Place sheet, with New place (a name and a type) and
Move for older scans that have no place. Scan a room starts the walk in the place Home shows, with no sheet first
(decision 2).

## Non-goals

- Do not draw the plan of lined-up rooms or the 48 px footprint thumbnails. The frames are built here and show the
  empty plan's hairline dots. 0006 draws footprints, and the walk saves them with the room in 0009.
- Do not build Share (0015), the More menu with Place settings and Delete place (0005), the search field and Rooms |
  Things (0013), Line up by hand (0013), the Room page (0011) or Home in 3D (0013). Until they land:
  - Line up opens the editor on that room's scan, where manual placement is today.
  - A room row opens the editor on the room's latest scan.
  - Look around in 3D opens the editor on the place.
  - Share, More and the search field are left off the page rather than shown going nowhere.
- Do not build Nearby places. It needs Settings > Location > Suggest the nearest place (0005), off by default.
- Do not build Shared with you. No server answer says which places were shared with this account: `GET /projects`
  lists every place, and a role is only given by `GET /worlds/:slug/share`, to editors. See the open question.
- Do not change the camera. Whole home, Object and Person start today's walk; their camera variants are 0007 and 0008.
- Do not build the guided Tripod, Video and Photos screens (0014). Tripod opens today's sweep sheet, and Video and
  Photos open the file picker for videos or for photos.
- Do not build Settings (0005). Settings opens today's overlay, which holds the server, sign-in and legal rows.
- Do not name the room before a walk. The room is named on the Finish sheet (0009); until then a walk saves into the
  place with no room, as today's "Whole place" choice did.

## Pinned conventions

- Words on screen are the design's copy for A06 to A08, word for word, in `src/ui/fp/home-copy.ts`. Where the design
  gives an example and not a rule, the rule is stated there: room and thing counts are "1 room." and "2 rooms.";
  a room scanned on another day reads "Scanned 9 Dec." with the year added when it isn't this one; a place's scans
  that have no room are one row, No room set (the design's word for Room_Unknown).
- **ADR 0001.** A place is a `Project` (`src/world/types.ts`), listed by `GET /projects` through `fetchPlaceList`
  (`src/project/frame-sync.ts`) and kept on the phone in `ProjectStore` (`'ci-xr-projects'`, unchanged). Each
  place the list returns is written to the store, so the switcher reads the phone's own list when the list can't
  be fetched. `proj-default` ("Unassigned") is not a place: its scans are Not in a place.
- **ADR 0001, the one new field.** The design's place Type (Home, Workshop, Shop, Rental, Office, Other) is what the
  place is used as. `Project.placeType` (building, floor, room, other) is its level in the place hierarchy, which
  the design moves to Place settings > Part of a bigger place, so it is not reused for this. `Project.placeKind`
  is added, optional: `'home' | 'workshop' | 'shop' | 'rental' | 'office' | 'other'`. `placeBodyError`
  (`server/wp-a-projects.ts`) checks it, `POST /projects` and `placeFromBody` store it, and a place without it is a
  place from before the field. New place sends `placeType: 'building'` (today's default, D7) with it, and, when the
  phone has a fix, the fix's pose with the north of its bearing (`fixToGeoPose`, G31), as the Place sheet did. The
  sheet asks for no position, so a place made with no fix has none until Place settings (0005).
- The place Home shows is the scanner's selected place (`selectedProject`), written as today under
  `PLACE_SELECTION_SESSION_KEY` in sessionStorage and now also in localStorage, so the app opens on the same place
  after it is closed. `resolveInitialPlace` restores it only when the server lists it, as before. With nothing kept (the
  versions before this wave kept it for the tab alone) or the kept place gone, Home opens the place this phone's latest
  scan is in, else the only place that is the account's own (`placeOfThisPhone`, `src/project/place-list.ts`). It never
  goes by the list's order: with several places and no scan in any of them, Home says Choose a place (words the design
  has no state for). A kept
  `projectId: null` (the first run's Start, a phone back from a helper's link, the last place deleted) opens none. With
  no place on the server, Home shows Home with No rooms yet. The walk then names no place (decision 2: the first save
  creates Home).
- What Home says about a place comes from `GET /projects/:id/world` (the `WorldProject` the server library already
  reads):
  - Rooms are the place's areas that are not its `'site'` area and hold a scan, in the order the place lists them.
  - Things are the rows of the place's inventory, filed by room (0011 says why they are not `world.things`).
  - A room is Building 3D model while a `WorldJob` for one of its scans is queued or processing. Its row then gives
    the pill in place of when it was scanned, as A07 draws Kitchen (13 things. / Building 3D model).
  - A room is Not lined up when its latest scan's `calibrationStatus` is `'uncalibrated'` or missing and no person
    placed it by hand (`isHandPlaced`, `src/world/scan-hand-placement.ts`, from the world's `editPatches`).
  - Waiting to send counts the outbox rows (`ScanOutbox.list()`, state not `'synced'`) whose scan entry
    (`ProjectStore.getScan(scanKey)`) names the place. A room named on this phone that its place doesn't have yet is
    listed from its scan's row until the scan is sent (0009).

  Offline, Home reads the place from the store and lists its rooms by name, with the Offline pill.
- Not in a place: the scans of `proj-default` and the `default` world, read as `src/ui/server-library.ts` reads
  them. Move sends `PATCH /projects/:id/scans/:scanId` (the route the editor's Places panel uses) for each. A scan
  the server refuses stays where it was and is still counted under Not in a place when the switcher is read again;
  the spec names no toast for it.
- Ways to scan:
  - Each row runs today's handler for its method (`beginArSession` for a walk, the tripod sheet, the upload input).
    The upload input is filtered to videos or photos.
  - Which rows can run comes from `resolveCapture` (`src/capture/capture-intent.ts`), unchanged.
  - A phone that can't scan as you walk shows the A06b1 order, and the pinned button reads Use a tripod and opens
    Tripod.
  - Over a plain http link no phone can scan as you walk: the page isn't secure, so the camera can't open. The reason
    under Whole home and Object is then the start screen's own words for that page, "Camera and AR need HTTPS. Ask for
    the https:// link.", not "This phone can't scan as you walk". The desktop app keeps its line.
  - On a computer, in a browser or in the desktop app, the reason is "Live scanning isn’t available here", the title of
    the page that sends it back to Home, since it isn't a phone. A computer's browser that has shown that page keeps
    the A06b1 order for the rest of the tab's visit, as a phone whose walk failed does
    (`tests/unit/node/desktop_no_live_here.test.ts`). A phone or headset tries a walk again on the next load.
  - Photo-real on this iPhone is the row `mountSplatSolveCard` already shows on iOS.
  - With no server, Tripod, Video and Photos open the address sheet (A03), as the banner's Connect does.
- `#start-screen` stays the container Home is drawn in and keeps its id, so the walk still removes it when AR
  starts. `#start-ar-btn` is the pinned Scan a room and keeps its id, its `disabled aria-busy` until the boot wires
  it and its status line. What the start screen held that has no place on Home yet stays inside it, under the ways
  to scan, until its ticket moves it:
  - the scans waiting to send (`#scan-outbox-btn`, to Settings in 0005);
  - kept models (`#kept-models-btn`, iOS with no server);
  - the upload's progress and result (0014);
  - the AR help (`#ar-help`, A32 in 0016);
  - the LiDAR layer switch (More, 0008);
  - the privacy link (Settings, 0005).
- Cut here: the subject question and its chips, the method cards' words, the brand block, the Place Scan Editor card,
  the server library on the start screen (Home's rooms and Not in a place take its job), the start screen's account
  chip (Settings opens the sign-in rows) and the ? button (Settings opens what it opened).
- The pre-walk Place sheet (`mountPlacePicker`) is removed with its tests, and `requestPlaceSelection` runs the
  method at once with Home's place. "Wrong Place? Choose another" in the line-up card opens the place switcher over
  the camera, the same wait it had (`openPlacePickerAndWait`).
- The startup word budget counts Home: the rendered text of `#start-screen` at boot (`tests/support/startup-budget.ts`).
- `?mock` boots open Home as every boot does. The first run is still skipped there.
- What the start screen held for later reads lands on Home: the held and overdue upload banners at the head of Home's
  page. The card after a Stop (`#saved-scan-card`) was there too until a save opened the Room page (0009, 0011).
- A tap on the place's name before the phone's stores open is kept, and the switcher opens once Home can read its
  places, as a walk started early waits for location (`locationOwed`).
- The switcher opens on the list Home has and reads the server's again each time, and so does Finish's Change, so a
  place made or deleted on another device is right without leaving the page (`footprint_places_list.test.ts`).

## Before implementation

- `src/main.ts`: the start tap (`onStartTap`, `beginArSession`), `mountPlacePicker`, `resolveInitialProject`,
  `renderCaptureChoice`, `mountCaptureIntent`, `setStartButtonState`, `wireContentUpload`, `mountTripodCapture`,
  `wireOnboarding`, `pointEditorLinksAtPlace`.
- `src/project/frame-sync.ts` (`fetchPlaceList`, `resolveInitialPlace`), `src/project/project-store.ts`,
  `src/ui/server-library.ts`, `src/capture/capture-intent.ts`, `src/capture/scan-outbox.ts`, `src/ar/splat-solve.ts`,
  `src/ar/calibration-exits.ts`.
- `server/wp-a-projects.ts` (`placeBodyError`, `placeFromBody`) and `POST /projects` in `server/main.ts`.
- `index.html` `#start-screen`; the specs that tap the start screen or the Place sheet.

## Open questions & answers

- Q: Shared with you needs to know which places were shared with this account and with which role. Nothing answers
  that today: every signed-in account holds a role on every world (`accountRole`), and `GET /worlds/:slug/share`
  gives the role only to editors. Should the server say, per place, whether this account owns it and its role?
  A: Yes, as a small server change (the owner, 2026-12-14; the design's decision 29). Built: `GET /projects` adds
  `access` (`{ owned, role }`, `Project.access`) to each place for the signed-in account and stores nothing. The
  switcher lists a place the account doesn't own under Shared with you, with Can look, Can comment or Can edit and
  its rooms alone. On this server the first account on the allowlist owns every place and the others edit them, so
  a second account's phone lists every place there as Can edit. With sign-in off nothing is shared. The offline line
  for a shared place (Opens when you're back online.) is not built.
- Q: A place used to be made with a latitude and a longitude typed in. A08 asks for a name and a type only, and a map
  position moves to Place settings (0005). A: As the design draws it (closes the 2026-11-02 P0).
- Q: New place offline? A: Creating a place needs the server, as today: offline the sheet says today's words
  (`PLACE_NEEDS_CONNECTION`) under the name.

## Files impacted

- New: `src/ui/fp/home-copy.ts`, `src/ui/fp/home.ts` (A06, A07), `src/ui/fp/places.ts` (A08: Your places, New place,
  Move), `src/project/home-model.ts` (what Home shows, from a place, its world and the outbox; DOM-free),
  `tests/unit/node/footprint_home.test.ts`, `tests/mock-footprint-home.spec.ts`.
- Changed: `src/main.ts`, `index.html`, `public/styles/app.css`, `src/ui/icons.ts`, `src/world/types.ts`
  (`Project.placeKind`), `server/wp-a-projects.ts`, `server/main.ts`, `src/shared/storage-keys.ts`,
  `src/project/frame-sync.ts`, `package.json` (`test:footprint`), `tests/support/startup-budget.ts` and the specs
  that tap the start screen or the Place sheet.

## Schema required

`Project.placeKind?: 'home' | 'workshop' | 'shop' | 'rental' | 'office' | 'other'`, optional, in `src/world/types.ts`
and the registry the server keeps. No migration: a place without it reads as before.

## Definition of Done

- [x] An onboarded install opens on Home, with the place it last showed.
- [x] Every state the design lists for A06 to A08 that this ticket builds is reachable and matches its copy.
- [x] Scan a room starts the walk in Home's place in one tap.
- [x] The startup word budget counts Home and stays inside its ceiling (worst browser Home 101 words with the boot
  line, worst app Home 131, against 190).

## Tests

- [x] Unit: the copy; the model (rooms, things, Not lined up, Building 3D model, Waiting to send, No room set, the
  tray only with two or more rooms); `placeKind` checked and stored by the server.
- [x] Browser (`?mock=`): A06, A06b1, A07 with rooms, the tray and the pills, the switcher with a second place, New
  place with its error, Move, Scan a room into the shown place, dark and light, at 411 x 960. A06 without a server
  is drawn by the unit test: its banner shows only in a phone app's own bundle (`appHasNoServer`), which a dev
  server never is.
- [x] `npm run verify`

## Acceptance Criteria

- [x] Given an onboarded install with a place, when the app opens, then Home shows that place's rooms and Scan a room
  starts the walk in it with no sheet.
- [x] Given an onboarded install that kept no place, when the app opens on a server with places, then Home shows the place
  the phone last scanned in, or the only one, or asks for one.
- [x] Given the place switcher, when New place is saved with a name and a type, then Home shows the new place with
  No rooms yet.
- [x] Given a phone that can't scan as you walk, then the pinned button reads Use a tripod and Whole home and Object
  are unavailable, with the reason.

## Risks / potential issues

- **Risk:** Removing the Place sheet before the Finish sheet (0009) names rooms means a walk can't be filed under a
  room until 0009. **Mitigation:** the walk saves into the place with no room, a state today's sheet already allowed
  ("Whole place"), and its scans are listed as No room set.
- **Risk:** the scans waiting to send lose their button on the start screen's first view.
  **Mitigation:** `#scan-outbox-btn` stays on Home under the ways to scan until Settings takes it in 0005.

## Subtasks

1. [x] `Project.placeKind` on the server and the client.
2. [x] The model, from a place, its world, the outbox and the phone's scans.
3. [x] Home (A06, A07, A06b1, A06b2) in `#start-screen`, with the ways wired to today's handlers.
4. [x] The place switcher, New place and Move; the Place sheet removed.
5. [x] Startup budget, tests and `verify`.

## Notes
