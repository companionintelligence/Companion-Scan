> **Type:** Frontend
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design: A13 and A14, A12's dot card and bubble, section 5's Bottom sheet, List row, Switch,
> Status pill (Photos paused) and Confirm sheet, and the feature map's "Camera HUD and bottom bar", "More menu" and
> "Side panel" rows. The kit's sheets (`screens/A13*.html`, `A14*.html`) are the reference markup.
> **Dependencies:** 0007

## Goal

During a walk, Things opens a sheet of what has been found so far, with the photos, the finds to check and the ones
whose spot wasn't found, and a way to add what the AI missed. More opens one sheet with everything else, with nothing
that can drop the scan by accident. Back during a walk asks before it leaves. Today's rail, tag sheet and the side
panel's Objects tab go.

## Non-goals

- Do not change how a walk is recorded, processed or built (the wave's rule). Pause photos holds the two kinds of
  photo the walk already takes, the way the re-anchor flow holds them. A thing added by hand is today's manual tag.
- Do not build the Finish sheet (A15: 0009). Save room on Leave this scan? runs Finish as 0007 left it.
- Do not build the frame-shift sheet or the marks card (0010). Check it lines up starts today's drift check, whose
  banner answers it.
- Do not send a person recording to the 4d-capture host from the phone. Today the clip goes to your server and the
  4D job is requested later from the editor (`person-4d-reconstruct` is request-only). See Open questions.
- Do not move the side panel's Export tab (Export GLB, the reports, Generate Floor Plan, Clear session's twin) or its
  Settings tab. They are the Room page's and Share's (0011, 0015). The panel stays in the page for the headset panel,
  which presses its Export button.
- Do not change the headset panel's own tag flow (`src/ar/xr-session-panel.ts`): it keeps `TAG_MENU`.

## Pinned conventions

- Words on screen are the design's, word for word, in `src/ui/fp/walk-copy.ts`: A13's and A14's copy lists, A12's dot
  card and bubble, A14b1's row ("Not during a walk on this phone. Finish first, then use Ways to scan > Person.") and
  the Photos paused pill. Counts follow the design's pattern in the singular too: "1 thing so far", "1 photo is still
  being read.", "1 thing here".
- The Things sheet (A13) is a 0002 sheet over the running camera, half the screen's height. Its title is
  "N things so far" (the live run's detections, `store.currentRunDetections()`). Under it, while photos wait to be
  identified (`unread`), "3 photos are still being read."; while the server can't be reached, "Things get named when
  beta-red is back." (the server's name as 0007's coach names it), or "Things get named once you sign in to beta-red
  again." when it wants a sign-in. Then "Something missing?" with Add a thing.
  - Rows (0002's list row with a 48 px photo crop, `thumbnailDataUrl`, or the 20 px box icon): the name with a capital
    first letter, then the detection's description on one line. Newest first. A row's menu holds Rename and Remove.
  - Check these: finds under `LOW_CONFIDENCE` that no person named or confirmed, the same ones whose camera name has a
    question mark (0007). Each row: "Toy?", the tag Not sure (words, never colour alone), "Is it a toy?", Yes and
    Rename. Yes keeps the name and drops the question mark.
  - Spot not found: things at `placement: 'fallback'`, with "Named from a photo. Its place in the room wasn't found."
  - Empty: "Nothing found yet. Things appear as you walk." with no button (A13b1: there is no shutter to tap).
  - A count bubble tapped (A12) opens the sheet on just its things, titled "12 things here".
- Sure and unsure: a thing is unsure while `confidence < LOW_CONFIDENCE`, its origin is not `user` or `scene`
  (`detectionSourceNote`) and its `labelSource` is not `user`. Yes and Rename set `labelSource: 'user'` on the
  `WorldDetection` (ADR 0001: an existing field, which a person's name already carries on a manual tag). The camera's
  names, the dot card and the sheet read the same rule (`thingIsUnsure`).
- Rename (a sheet: "What is it?", placeholder "Name it", Add renamed Save) writes the label through
  `store.updateDetection`, as the side panel's edit form did. Remove hides the thing at once (from the camera, the
  sheet and the count) and the toast "Curtain removed. Undo" brings it back. The thing leaves the store
  (`store.removeDetection`, whose listener also hides an uploaded thing on the server) once the toast has gone without
  Undo, or before Finish saves. No confirm sheet: Remove is undoable (A13's build note).
- The dot card (A12): a tap on a dot or its name opens a sheet with the name, "2.8 m away" (the distance the pill
  shows, `distanceText`), and for an unsure find "Not sure (54%)", "Is it a desk?", Yes and Rename. A sure thing's card
  has Rename and Remove. A hollow ring's card says "Named from a photo. Its place in the room wasn't found." and no
  distance. The marks layer takes taps on dots, names and bubbles only; every other tap goes to the camera.
- Add a thing (A13), from the Things sheet and from More: the sheet closes and the camera shows a glass plate "Point
  at the thing and tap it.", a crosshair at the centre and Cancel. The tap is read as today's Tag read it
  (`mountAddTag`'s `readTap` through `calibrationTapSampler`, `MAX_TAG_RANGE_M`), with Auto paused while the plate
  shows. A miss says "No surface there. Move closer and tap again." and the plate stays. A hit opens What is it?
  (input "Name it", suggestion chips, Add), which sits on the keyboard. The suggestions are `TAG_MENU_LABELS` (every
  one is in a quick group) that start with what is typed, at most six; a typed name that matches a `TAG_MENU` label
  takes its category, others none. Add stores today's manual
  tag (`addManualTag`) and shows "Toy box added. Undo". Undo removes it.
- More (A14) is one 0002 sheet, at most 70% of the height, built once when the camera mounts and opened by More. Rows:
  1. Photos for 3D, a switch: "Sending to beta-red." while on, "Off for this walk." while off. Turning it on when the
     server was never answered asks first with A04's words (`KEYFRAME_CONSENT_COPY.firstRun`'s body and
     `firstRunWhere`) and two buttons the same size, Send photos for 3D and Not now. It drives today's streamer
     (`kfStreamer`, `cameraFrames.requestStart`). The switch keeps the id `stream-btn` and the class `active` while
     sending, and the question keeps `keyframe-consent-allow` and `keyframe-consent-decline` in a `<dialog>` with an
     `h2` and `p`s, which the headset panel presses and reads (`ACTION_TARGET`).
  2. Pause photos, a switch: "Stops photos for naming and for 3D until you turn it off." On, it pauses Auto
     (`autoCapture.paused`) and holds keyframes (the streamer's `hold`, beside the re-anchor's), and the top row shows
     the Photos paused pill. It lasts for the walk.
  3. Add a thing.
  4. Record a person here: today's person recording (`#person-capture-btn`'s handler), the row's line saying it records
     and its count while it does. Where `personClipBlocked` names a reason (native AR holds the camera, decision 16),
     the row is unavailable with A14b1's line.
  5. Room outline, LiDAR iPhones only (`roomModelOffered`): "Outlines the walls with this iPhone's LiDAR.", a row with
     a chevron as the design draws it. A tap turns today's Room choice on or off (`roomModelWanted`,
     `rememberRoomModel`) and a toast says which: RoomPlan ends the AR session, so the outline is still taken at
     Finish.
  6. Check it lines up, on lined-up walks only: today's Check drift (`ReanchorFlow.startCheck`), shown when the flow
     would show its button (`phase === 'watching'` and a checkable calibration). The floating Check drift button goes.
  7. Scanning tips: today's help page (`openHelp('scanner')`).
  8. Discard scan, apart under a hairline, in `--destructive`: always through the confirm sheet, "Discard this scan?",
     "The walk and its 14 things are deleted from this phone. Photos already sent for 3D stay on beta-red until you
     delete them in Settings.", Discard scan and Keep scanning (focus on Keep scanning). A walk that found nothing names
     no things, and one that sent no photo for 3D says nothing of photos (`footprint_walk.test.ts`). Discard erases the walk's
     record and its photos (`store.deleteSession`, so History lists no empty scan; `store.clear()` if that fails),
     drops what waits to be sent (`kfStreamer.abandon`), takes the walk's entry off the place unless a save already
     sent it, and ends the walk without saving, back to Home. Once a save has sent the walk so far, or is sending it, as
     each photo does with Auto photos off, the sheet also says "Copies of the walk already saved on beta-red stay there
     until you delete them." No such save starts while the sheet is open (`tests/unit/node/footprint_walk.test.ts`).
- The Sending pill (0007) opens the Sending sheet: "Sending photos to beta-red to build the room in 3D. 214 sent."
  (the streamer's `sent`), Stop sending and Keep sending. Stop sending stops the streamer as the switch does and says
  "Stopped. Photos already sent stay on beta-red until you delete them." as a toast.
- Leave this scan? (A14c1): from the walk's start a back-stack layer sits under every sheet, so Android Back (or the
  browser's) with no sheet open asks "Leave this scan?", "Save it as a room, or keep scanning.", Save room, Keep
  scanning and Discard scan. Save room runs Finish. Discard scan asks A14c2 first. The `beforeunload` guard stays for
  a tab closed or reloaded; the two links that asked with `confirm()` leave the camera with the rail. The layer's
  history entry is taken off before Finish or Discard reloads to Home, so Home's first Back isn't spent on it.
- Gone with the rail: History, 3D, Export, Switch and Account. History is the Room page's (0011), 3D is Home's Look
  around in 3D (0004), Export waits for the Finish sheet and the Room page (0009, 0011), Account is in Settings (0005)
  and Switch, the runtime switch, stays on `webxr.html`. Auto is Developer tools' (0005). The Gimbal link was never
  shown and is in Developer tools.
- ADR 0001: nothing new is stored or sent. Things are `StoredDetection`s; `labelSource: 'user'` is an existing
  `WorldDetection` field. Pause photos is a page flag for the walk. No new type, config or connection.

## Before implementation

- The kit: `screens/A13*.html`, `A14*.html`, `assets/scan-ds.css` (`.sheet`, `.row`, `.tag`, `.plate`, `.crosshair`).
- `src/ui/add-tag.ts` (`mountAddTag`, `tagRefusalText`, `askLabel`), `src/scene/manual-tag.ts`,
  `src/shared/thing-categories.ts` (`TAG_MENU`).
- `src/ui/panel.ts` (`_buildCard`, `buildDetectionEditForm`), `src/scene/store.ts` (`updateDetection`,
  `removeDetection`, `addDetection`, `clear`).
- `src/main.ts`: `addManualTag`, `tagBlocked`, the Auto, Stream, Person and Room handlers, `resetScanner`, `stopScan`,
  the `beforeunload` guard and the removal listener that hides uploaded things.
- `src/ar/reanchor-flow.ts` (`refreshButton`, `startCheck`), `src/ar/reanchor-banner.ts` (`CHECK_BUTTON_ID`).
- `src/ui/keyframe-consent-ui.ts` (`askKeyframeConsent`, `settingsPhotos`), `src/capture/keyframe-consent.ts`.
- `src/ui/fp/back-stack.ts` (a layer's `ask`), `src/ui/fp/camera.ts`, `src/ui/overlay.ts`.

## Open questions & answers

- Q: Record and send (A14b2) sends the recording to the 4d-capture host. Today the phone uploads the clip to your
  server only, and the 4D job is requested later from the editor. A: Not built here: it would add a job request from
  the phone, which changes how a recording is processed. The row records as today. OPEN for the owner: build A14b2
  (the host is in the server's capability report, the `fdanyone-host` row) or keep the editor's request.
- Q: The side panel's Export tab (Export GLB, Generate Floor Plan, the reports) has no way in on the phone once More
  and Things are the design's. A: It waits for 0009 and 0011, as the feature map moves it. Finish already saves and
  sends the scan, and the editor has the reports. OPEN for the owner.
- Q: What do the name suggestions hold? A13 draws Box, Basket, Toy and Chair. A: `TAG_MENU_LABELS` that start with
  what is typed, at most six; with nothing typed, the first six. Every one is in a quick group. Decided here,
  2026-12-15.
- Q: A sure thing's dot card isn't drawn. A: Name, distance, Rename and Remove. Decided here, 2026-12-15.
- Q: Remove at once with `removeDetection`, then put it back on Undo? A: No. `removeDetection` drops the thing's photo
  with it and tells the server an uploaded thing is gone, so Undo could not bring the photo back. Remove hides it, and
  the removal runs when the toast goes without Undo or before Finish saves. A thing removed in the last seconds before
  the tab is closed stays. Decided here, 2026-12-15.
- Q: Room outline: the design draws a chevron, not a switch, and has no words for what a tap does. A: A chevron row
  that turns Room on or off with a toast ("Room outline on. It is taken when you tap Finish." or "Room outline
  off.", our words). OPEN for the owner: a switch, or a page that says what the outline is.
- Q: Yes on a find that an autosave already sent? A: The phone keeps the person's word (`labelSource: 'user'`); it is
  not sent on its own. The next save sends it with the scan. Decided here, 2026-12-15.
- Q: Things with no server set (seen on the Fold7, 2026-12-15): it says "Things appear as you walk." and nothing will be
  named. A: Left as the design has it, which draws no such state. OPEN for the owner.
- Q: History, the 3D viewer and the side panel's Export and Settings tabs have no way in during a walk on the phone.
  A: History is the Room page's Scans (0011; 0009 says what is left of the old drawer); Export waits for 0009 and 0011. The dev
  build's test hooks (`__playwright_hooks.openPanel`, `openHistory`) open them for the specs. Finish,
  the Room page and Settings have since taken over saving, Download and the naming choices. The code stays for now: the
  headset's Export button is the panel's (`#panel-export-glb-btn`), the live view that is off by default
  (`WEBRTC_LIVE_ENABLED`) has its button there and 13 specs open it. OPEN for the owner: take `src/ui/panel.ts` and the
  History drawer out in a PR of their own, once 0009's question on kept sessions is answered.
- Q: Today's stream lines on the status line ("Streaming on", "Streaming off") and a refused start's "Sign in, then
  tap Stream". A: The first two go, since More's line and the Sending pill say it. The refusal now says "Sign in, then
  turn on Photos for 3D under More". Decided here, 2026-12-15.
- Q: Help said where to sign in, or that there is nothing to sign in to, by reading the Account item, which went with
  the rail. A: The page keeps the account's state on `<body data-account>` (`src/ui/account-chip.ts`) and Help reads
  that. The code that drew and opened the item goes; Settings (0005) has its own Account page. Decided here,
  2026-12-15.
- Q: Record a person here while capture is off (no camera, or a read-only scanner)? A: Every row that captures
  (Photos for 3D, Add a thing, Record a person here) is unavailable with the reason the camera shows. Decided here,
  2026-12-15.

## Files impacted

- New: `src/ui/fp/walk-copy.ts` (the words), `src/ui/fp/walk-things.ts` (the groups and the suggestions),
  `src/ui/fp/walk-sheets.ts` (Things, the dot card, What is it?, More, Sending, Discard and Leave this scan?),
  `tests/unit/node/footprint_walk.test.ts`, `tests/mock-footprint-walk.spec.ts`.
- Changed: `index.html` (the rail goes), `src/main.ts`, `src/ui/add-tag.ts` (its read stays, its sheet goes),
  `src/ui/fp/camera.ts` (the Photos paused pill, the plate, taps on marks), `src/ui/fp/sheet.ts` and `toast.ts` (a
  Close word beside actions, `onRemoved`, `onDismiss`), `src/ui/overlay.ts`, `src/ui/detection-facts.ts`
  (`thingIsUnsure`), `src/scene/store.ts`, `src/ui/icons.ts`, `src/ui/panel.ts` and `history.ts` (no button of their
  own), `src/ui/help-page.ts` (the walk's controls), `src/ui/keyframe-consent-ui.ts`, `src/capture/keyframe-consent.ts`,
  `src/ui/stream-status.ts`, `src/ar/reanchor-flow.ts` and `reanchor-banner.ts` (the check is a row),
  `src/ui/account-chip.ts` (no Account item; the state Help reads), `src/ar/runtime-select.ts` (no switch on the page),
  `public/styles/app.css`, `package.json` (`test:footprint`), `tests/support/scan-more.ts` and `scan-sheet.ts`, the
  specs and unit tests that pinned the rail, the tag sheet and the Objects tab, `README.md`,
  `docs/testing/DEVICE_TESTING.md`, this wave's README.

## Schema required

None.

## Definition of Done

- [x] Things opens A13's sheet with its groups, its empty, waiting and offline lines; Rename, Remove with Undo, Yes.
- [x] Add a thing reads a tap, says the miss, names the thing with suggestions and stores today's manual tag.
- [x] A tap on a dot opens its card, a tap on a bubble the sheet on its things.
- [x] More opens A14's sheet with every row it can hold; Discard goes through the confirm sheet.
- [x] The Sending pill opens the Sending sheet; Pause photos holds photos and shows the pill.
- [x] Back during a walk asks Leave this scan?.
- [x] Today's rail, tag sheet and the Objects tab's way in are gone; the headset panel still works.
- [x] Run on the Fold7 (the wave's rule for 0007 to 0010). Done on 2026-12-15 with no server set: Things with nothing
  found, More, Back's "Leave this scan?" and Discard scan, which goes back to Home. A walk the same day found 61 things
  and a dot opened its card. A second walk opened the Things sheet with 16 things, a row's menu, More, two thing cards
  and two bubbles ("2 things here").

## Tests

- [x] Unit (`tests/unit/node/footprint_walk.test.ts`): the words against the design; the groups and their order; the
  unsure rule with Yes and Rename; the counts in the singular; the suggestions and their categories; More's rows for
  each runtime (LiDAR, lined up, person blocked); the discard and leave words.
- [x] Browser (`tests/mock-footprint-walk.spec.ts`) at 411 x 960: Things empty, then with things in each group; Remove
  and Undo; Yes; Rename; Add a thing with a miss and a hit; a dot card; a bubble; More's rows; Pause photos and its
  pill; Discard with Keep scanning and with Discard; Back with no sheet open; screenshots of each state.
- [x] The specs and unit tests that pinned the rail, the tag sheet and the Objects tab, changed to the new ones.
- [x] `npm run verify`.

```
npx tsc --noEmit -p .
npm run typecheck:tests
npm run test:footprint
node --experimental-strip-types --no-warnings --test tests/unit/node/*.test.ts
VITE_URL=https://localhost:5193 npx playwright test --project=chromium-mock mock-footprint-walk
```

## Acceptance Criteria

- [x] Given a walk with a find under 60% sure, Things lists it under Check these as "Lamp?" with Not sure, and Yes
  moves it up with its name and no question mark, on the sheet and on the camera.
- [x] Given Remove on a thing, the toast "Lamp removed. Undo" puts it back with its photo and place.
- [x] Given Discard scan, nothing is erased until Discard scan is pressed on the confirm sheet, whose focus starts on
  Keep scanning.
- [x] Given Android Back with no sheet open, Leave this scan? shows and Keep scanning leaves the walk running.

## Risks / potential issues

- **Risk:** about 40 specs open More or the side panel through `openScanMore` and `openScanSheet`. **Mitigation:** the
  ids the headset panel and the specs press stay on what replaces them; the helpers open the new sheets.
- **Risk:** the back-stack layer under the walk could catch a Back meant for the page before the walk. **Mitigation:**
  it is pushed when the walk starts and taken off when it ends.

## Subtasks

1. [x] This ticket.
2. [x] The words, the unsure rule and their tests.
3. [x] The Things sheet, the dot card and bubbles.
4. [x] Add a thing.
5. [x] More, Sending, Pause photos, Discard and Leave this scan?.
6. [x] Wiring in `src/main.ts`; the rail, tag sheet and Objects tab out.
7. [x] The old tests changed; the browser spec; `verify`.
8. [x] The Fold7 run.
