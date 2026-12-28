> **Type:** Frontend
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design: A15 (with A15b1, A15b2 and A15c) and A17 (with A17b to A17f), section 5's Bottom
> sheet, Text field, Chip, Progress bar, List row, Confirm sheet and Toast. The feature map's "Stop, history and
> saving" rows. The kit's sheets (`screens/A15*.html`, `A17*.html`) are the reference markup.
> **Dependencies:** 0007, 0008

## Goal

Finish opens one sheet over the running camera: the footprint grown into the room's picture, what the walk found in
words, the room's name suggested from its things, the place it saves into and Save room. Saving shows the bytes going
to the server. It says plainly when the scan is on the phone only or when the server refused it, with nothing lost.
Today's "Stop scanning?" question, its "Still saving" and "The server did not take it" questions and End anyway go.

## Non-goals

- Do not change how a walk is recorded, processed or built (the wave's rule). The save is today's export and upload
  through the scan outbox (#450): the same GLB, sidecar, crops and room, the same `/upload-scan` request.
- Do not build the Room page (0011). Where the design opens the Room page (A17c's toast, A17d's Open Living room), the
  page goes back to Home on the place the scan saved into, with the room's row on it. Done after 0011: a save opens the
  room's page with the toast on it and the card it left on Home (`#saved-scan-card`) is gone.
- Do not build Scan again (0011 starts it from the Room page). The Finish sheet's Scan again state ("Saves to Living
  room") is built when 0011 gives a walk its room.
- Do not offer marks on the Finish sheet (A15's build note: marks are left as a walk begins, 0010).
- Do not change the place hierarchy. A room is an area of the place, as Home reads it (0004).

## Pinned conventions

- Words on screen are the design's, word for word, in `src/ui/fp/finish-copy.ts`: A15's and A17's copy lists. Where
  the design gives an example and not a rule, the rule is stated there: "18 things found in 1 min 52 s." follows the
  walk's things (`store.currentRunDetections()`) and its time (`walkStartedAt` to the tap), "1 thing", "1 min", "52 s"
  and "2 min" in the singular and round minutes; "4 photos are still being read." is "1 photo is" for one; the server's
  name is the coach's (`walkServerName`, 0007), "this phone" words stay as written.
- **The Finish sheet (A15)** is a 0002 sheet over the running camera, which dims under it. AR, the coach and the photos
  keep running, so Keep scanning loses nothing (it closes the sheet). Back closes it as Keep scanning does.
  - The hero is the walk's footprint (0006's `drawFootprint` from the walk's tiles) at the sheet's full width, with
    names on the four biggest things by 0006's rule. It grows out of the camera's 136 px panel in 320 ms (a crossfade
    under `prefers-reduced-motion`), the app's one orchestrated motion.
  - The verdict line is today's verdict (`verdictShown`, as the camera shows it): `ready` reads "Looks complete. 18
    things found in 1 min 52 s." Any other verdict reads "Some of the floor wasn't seen. Keep scanning to fill the
    outlined tiles or save it as it is."
  - Trouble lines, only when they happened, from the walk's quality summary (`currentQualitySummary()`): drift events
    say "The phone lost its place once, so parts may be out of place." ("twice", "3 times" for more); low-light frames
    say "It was too dark in places."
  - Room name: a 0002 text field labelled Room name, with the placeholder "Room name". It holds the name suggested from
    the things found (`suggestRoomName`, below) with the hint "Suggested from the things found.", or is empty with no
    hint when nothing suggests one. Under it three chips: two room names other than the field's, in the order Office,
    Bedroom, Kitchen, Living room, then Other. A chip puts its name in the field; Other empties it and focuses it.
    Typing hides the hint. With the keyboard up the sheet rises with it (A15c): the field, the chips and Save room stay
    above the keyboard (`--vv-h`, as What is it? does in 0008).
  - `suggestRoomName(labels)` is the design's rule, in this order: a bed is Bedroom; a sofa and a TV are Living room; an
    oven or a fridge is Kitchen; a desk and a monitor are Office. A label matches by a whole word, with the
    synonyms in `room-name.ts` (`couch` and `settee` are sofas, `television` a TV, `refrigerator` and `freezer`
    fridges, `stove` and `cooker` ovens). None of them, no suggestion.
  - A walk from Home's Whole home (A06's way) has the field filled with "Whole home" and no hint. A walk from Object has
    the label and placeholder "Name of the thing" and no chips; its name is the scan's name, not a room. The walk keeps
    the way that started it (`walkKind`: `room`, `whole-home` or `object`), set by Home's ways; nothing else about the
    walk changes with it.
  - The place row: "Place", the place's name and Change with a chevron. With no place selected (a first save), the
    value reads "Home (new)": the save creates the place Home (`createPlace('Home', 'home', …)`, 0004's New place) and
    selects it (decision 2). Change opens 0004's place switcher over the sheet; a place picked there is the save's
    place for this walk only. A walk lined up with one place's marks (`sessionCalibration` present) and moved to
    another says "This walk was lined up with Home. In Workshop it saves as Not lined up." It saves with no
    calibration, as an uncalibrated walk saves today.
  - The 3D line: with photos for 3D sent on this walk (the streamer's `sent` > 0) and a server that can build now (the
    capability report's `lingbot-map-reconstruct` ready, as A04 reads it), "beta-red builds the 3D model after you
    save."; sent but the server can't build now, "beta-red keeps the photos until it can build 3D."; none sent, "No
    photos for 3D were sent on this walk." With no Scan server, no 3D line.
  - Pinned under a hairline: Save room (primary), Keep scanning (secondary) and Discard scan (a destructive text
    button, through 0008's "Discard this scan?" confirm). While photos are still being read (`unread` > 0), the pinned
    area says "4 photos are still being read. Saving now leaves their things out." with Wait, then save (primary) and
    Save now (secondary) in place of Save room: Wait, then save waits as today's "Wait for them, then save" did.
  - Nothing scanned yet (today's `'empty'`: no points, no things, no poses, no capture in flight): Save room is
    unavailable, with "Nothing to save yet. Walk a little further or discard the scan." as its reason (A15b1). Keep
    scanning and Discard scan stay.
  - A read-only tab's Finish has no name and no place: its sheet says "This tab only shows the scan." with Stop, as
    today's question did. Stop ends the scan.
- **Naming the room (ADR 0001).** A room is an area of the place (`PlaceArea`, `src/world/types.ts`), as Home reads it
  (0004). Saving a room name that matches a room the place already has (trimmed, case ignored) saves into that room
  (`areaId`). Any other name is a new room: `{ areaId: area-<uuid>, name, kind: 'room' }`, made on the phone with no
  request (`roomForSave`, `src/project/new-room.ts`). The scan entry names it (`areaId`) and carries it (`newArea`), so
  the scan is kept on the phone in its room before anything waits for the server.
- **Sending the room.** The scan's outbox row carries the room (`newRoom`). Just before the scan's first send, the outbox
  adds it to the place: it reads the place, then writes it through `putPlaceChange` (0005's write) with the room under
  the place's site area. No new route or queue.
  - The phone made the room's id, so a write whose reply was lost isn't made twice. When the place already has a room of
    that name, from another phone or the editor, the scan goes into that one and no second room is added.
  - The server has 10 s to answer (`ROOM_ANSWER_MS`). With no answer the scan waits with its room, as any scan waits for
    a server it can't reach. A 401 waits for the sign-in.
  - A place that is gone, or that refuses the write, still gets the scan, with no room. So does one the server can read
    and fails to write, on the third try (`MAX_ROOM_TRIES`). Home lists that scan under No room set.
  - Until it is sent, Home draws the room in its place with Waiting to send (`withWaitingRooms`, in `listPlaces`). A
    second walk saved under the same name goes into the same room.
  - Tripod, Video and Photos (0014) still add their room first: the server refuses a capture that names a room its place
    doesn't have.
- **Saving (A17)** happens on the Finish sheet, which keeps the footprint and swaps its body:
  - "Saving Living room" (the room's name, or the thing's, or "Saving the scan" with no name), a 6 px bar in sage on
    `--card`, radius full, with "Sending to beta-red. 3 of 5 MB". The bar follows the upload's bytes; it is never a bare
    percentage. Before the upload starts (the export), the bar is empty and the line reads "Sending to beta-red." alone.
  - The bytes: `ScanOutboxEnv.send` takes an optional progress callback. The page's `sendScan` uses
    `XMLHttpRequest` for that one request when one is given, with the same method, path, headers, body, timeout and
    `noQueueHeaders()` as the fetch it replaces, so the request the server sees is unchanged. Sends from `flush` (a
    retry, the next launch) keep the fetch.
  - After 20 s: "Still sending. You can leave this screen and it carries on." with Go to Home. Go to Home ends the walk
    as a finished save does (the scan is in the outbox, which sends it after the reload, `start()`).
  - Saved (`uploaded`): Home opens on the place with the toast "Living room saved" (A17c, on Home until 0011).
  - Offline or waiting for a sign-in (`queued`): "Saved on this phone", "It goes to beta-red when you're back online."
    and Open Living room, which opens Home on the place. Waiting for a sign-in, at the server or in an app at a login in
    front of it, reads "It goes to beta-red once you sign in." (our words: the design has none).
  - Refused and kept (`held`): "beta-red didn't take the scan", "It's kept on this phone with its 3D dots, photos and
    things, until it's sent or you delete it.", Try again (`ScanOutbox.retry` of this scan's row), Scans on this phone
    (A17f) and Details, which shows the server's own answer (the row's `lastError`). Too large for the server (the
    outbox's `too large to send` refusal or a 413): "beta-red can't take a scan this size. It's kept on this phone,
    where you can delete it." with Scans on this phone. Leaving from here goes to Home; the scan stays in the outbox.
  - No copy kept (`failed` and nothing in the outbox): Try again and Keep the scan open. Try again saves again. Keep the
    scan open closes the sheet and the walk goes on, because ending it would lose its 3D dots. End anyway and its
    confirm go.
  - No Scan server, kept as a model on the phone (`kept`): "Saved on this phone" with Open Living room and no second
    line.
- **Scans on this phone (A17f)** becomes a 0002 page in place of today's `openScanList` dialog, opened from A17e, from
  Settings (0005's row) and from Home's room rows that are waiting. Its line: "A scan stays on this phone until beta-red
  has it. It's sent again when it can be. Nothing here is deleted unless you delete it." Each row: the scan's room (or
  "Scan" with none) and when it was saved ("today at 21:20", "yesterday at 9:05", "9 Dec at 21:20"), then its state in
  the design's words: "Waiting to send. beta-red refused it (500).", "Waiting to send.", "Sending." and "Too large to
  send.", with Try again and Delete. Delete asks "Delete this scan?", "This phone holds the only copy of it. This can't
  be undone.", Delete and Keep it (focus on Keep it). A scan the server took leaves the list.
- **Home's room rows**: a room whose outbox scan is sending shows the Sending pill (info); one waiting shows Waiting to
  send (warning), as 0004 counts it.
- Gone: "Stop scanning?" and its tally lines, the Finish button's Save now, End now? and Saving… words, "Still saving",
  "The model was not saved" and "The server did not take it" with End anyway. So do the status lines a save wrote
  ("✓ Saved to the server" and the rest). The tests that pinned them change with them (decision 12).
- ADR 0001: no new type, field, config or connection. A room is a `PlaceArea`; the place is a `Project` written through
  the routes 0004 and 0005 use; the upload is the outbox's.

## Before implementation

- The kit: `screens/A15*.html`, `A17*.html`, `assets/scan-ds.css` (`.sheet`, `.field`, `.chip`, `.progress`, `.row`).
- `src/main.ts`: `stopScan`, `saveBeforeEnding`, `waitForReading`, `captureRoomForScan`, `scanTally`,
  `ensureSessionScanEntry`, `rememberSavedScan`, `discardScan`, `runWay`, `walkServerName`, `verdictShown`.
- `src/ar/reanchor-host.ts` (`finishScan`), `src/export/gltf.ts` (`uploadToServer`, the outbox's `capture`).
- `src/capture/scan-outbox.ts`, `src/capture/scan-outbox-page.ts` (`sendScan`), `src/ui/scan-outbox-ui.ts`.
- `src/project/place-list.ts` (`createPlace`), `src/ui/fp/home-screen.ts` (`putPlaceChange`, the switcher),
  `src/project/home-model.ts` (rooms, waiting).
- `src/ui/fp/footprint.ts` and `footprint-rooms.ts` (0006), `src/ui/fp/camera.ts` (the panel the hero grows from).

## Open questions & answers

- Q: The Room page (A17c, A17d) isn't built yet. A: Home on the place, with the toast or the line, until 0011. Decided
  here, 2026-12-15.
- Q: A queued save waiting for a sign-in has no words in the design. A: "It goes to beta-red once you sign in.", ours.
  OPEN for the owner.
- Q: Offline with no place, Home (new) can't be created. A: The scan saves with no place, as a walk with no place does
  today. It is listed under Not in a place. A server that doesn't answer is given 10 s to create it, because the walk is
  only in memory until then. OPEN for the owner: create Home when the phone is back online.
- Q: On the Fold7 (2026-12-16) a walk saved offline into a new room lost the name typed for it and took about 50 s to
  reach the outbox. A: The room was written to the server before the export, so a failed write gave the scan no room and
  one with no answer held the save. The room now goes with the scan (Sending the room, above). Fixed 2026-12-16.
- Q: Upload bytes need `XMLHttpRequest` (fetch has no upload progress). A: Only for the send a Finish starts, with the
  same request. Decided here, 2026-12-15.
- Q: The chips under Room name: the design draws Office, Bedroom and Other under Living room. A: Two names from Office,
  Bedroom, Kitchen and Living room other than the field's, in that order, then Other. Decided here, 2026-12-15.
- Q: Stop's question carried the LiDAR line (how many depth points were kept and where), which PRIVACY.md section 10
  names as one of the layer's consent words. The design's A15 has no such line. A: The Finish sheet keeps it, under the
  3D line, in our words. OPEN for the owner.
- Q: A17e's Scans on this phone opens a page, but the Finish sheet is a modal dialog and a page can't show over it.
  A: The walk has ended by then (the scan is kept), so the button closes the sheet and opens the page. The page's Back
  goes to Home. Decided here, 2026-12-15.
- Q: Stop's question said how many frames were still waiting to send. A15 has no such line. A: The Finish sheet drops
  it; the camera's Sending pill and its sheet still say it. OPEN for the owner.
- Q: The browser spec's "nothing scanned yet" and "photos being read". A: The mock walk fills its tiles within a second
  and never has photos waiting, so neither state can be reached in the browser. The unit suite covers both pinned
  states. The Fold7 run checks them on a phone. Decided here, 2026-12-15.
- Q: Saved (`uploaded`) goes to Home with the toast, but Home still shows the card a save leaves ("Scan saved to your
  server" with Past scans and View in 3D). A: The design cuts the card ("Saving lands on the Room page"), so it went once
  the Room page was there. A saved room opens its page with "Living room saved" (A17c) and Open Living room on a scan
  kept on the phone opens the page too (A17d), a room the server doesn't have yet included. An Object walk's scan is in
  no room, so it lands on Home with the toast. So does one whose place took no room. Decided here, 2026-12-15.
- Q: The card also said how many photos for 3D were still on the phone and that closing the app deletes them. A: The toast
  says it, as a warning: "Living room saved. 3 photos for 3D are waiting to send. They're deleted if you close the app
  first." Our words: the design has none for it. OPEN for the owner.
- Q: The card's Past scans was the last way to the sessions this phone keeps (`src/ui/history.ts`), where one could be
  loaded or deleted. A: The design moves Past scans to the Room page's Scans, which lists the server's scans. The phone
  deletes its own copy of a walk once the server has the scan. A scan not yet sent stays. Decided by the owner,
  2026-12-15 (`src/capture/walk-records.ts`, ADR 0019). The copy stays while any finished save of the walk waits, while
  it holds things or photos from before the app was closed mid-walk and never saved and while the walk is still going.
  Delete on Scans on this phone takes the copy too, as A17e says ("until it's sent or you delete it"). Copies left by
  earlier builds stay, since nothing on the phone says the server has them. The drawer's code can go with the old scan
  sheet's, in a PR of its own.
- Q: 0004 says the walk saves each room's footprint with the room here, for Home's 48 px thumbnails, the place's plan
  and the Room page's plan. A: Nothing is saved. Each is worked out from the scan's own model, so a walk's upload stays
  as it is, rooms scanned before this have a plan too and every device draws the same one. The Room page came first
  (0011). Home's plan, its rows' footprints and the plans on Your places' cards followed on 2026-12-16
  (`src/project/home-plan.ts`). Home reads one model a room each time it is opened, about 100 to 500 KB each on the
  rooms tried. A scan still on the phone (Scans on this phone) keeps its empty tile.
- Q: Two rooms' walks saw the same floor, through a doorway or because one room was walked twice. How is it drawn? A:
  Once. Rooms that share floor are put on one grid, which moves each by a quarter of a metre at most. The room that saw
  a spot well has it, or the one listed first (`roomsApart`, also on Home in 3D's Plan). Decided here, 2026-12-16.
- Q: Do photos go on while the Finish sheet is open? A: No. They stop at the tap on Finish, so the count of photos still
  being read can only fall and Keep scanning starts them again. Decided here, 2026-12-15.
- Q: A walk in a place moved by the switcher. A: The place's calibration was for the other place, so it is dropped
  before the save and the scan saves uncalibrated into the new place. Decided here, 2026-12-15.

## Files impacted

- New: `src/ui/fp/finish-copy.ts`, `src/ui/fp/finish-sheet.ts` (A15 and A17), `src/ui/fp/room-name.ts`
  (`suggestRoomName`, the chips), `src/ui/fp/scans-on-phone.ts` (A17f), `tests/unit/node/footprint_finish.test.ts`,
  `tests/mock-footprint-finish.spec.ts`.
- Changed: `src/main.ts`, `src/capture/scan-outbox.ts` and `scan-outbox-page.ts` (the progress callback),
  `src/export/gltf.ts` (passes it), `src/ui/scan-outbox-ui.ts` (its dialog goes), `src/ui/fp/home*.ts` (the pills,
  the toast), `src/ui/fp/settings*.ts` (Scans on this phone opens A17f), `public/styles/app.css`, `package.json`
  (`test:footprint`), the tests that pinned Stop's question and the save's status lines, `README.md`,
  `docs/testing/DEVICE_TESTING.md`, this wave's README.

## Schema required

On the phone only. `ScanEntry.newArea?: PlaceArea` (`src/world/types.ts`) is the area `areaId` names while its place may
not have it yet. The scan's outbox row gets `newRoom`, `filedIn` and `roomTries` (`src/capture/scan-outbox.ts`). ADR 0001:
a room stays an area of its place and waits in the outbox its scan is in. Both stores take the fields with no version
bump. A row an older build wrote has none and is sent as before. The `/upload-scan` request keeps its shape.

## Definition of Done

- [x] Finish opens A15 over the running camera with the hero, the verdict, trouble lines, Room name with its suggestion
  and chips, the place row and the 3D line; Keep scanning loses nothing.
- [x] Photos still being read and nothing scanned yet show their pinned areas.
- [x] Save room names the room (an existing one or a new area), creates Home on a first save and saves into the place.
- [x] Saving shows the bytes, Still sending after 20 s and each ending: saved, on this phone, refused and kept, too
  large, no copy kept, kept as a model.
- [x] Scans on this phone is A17f's page with Try again and Delete behind its confirm.
- [x] Stop's question, End anyway and the save's status lines are gone.
- [x] Run on the Fold7 (the wave's rule for 0007 to 0010). Done on 2026-12-15 with a server on the laptop: Finish, the
  suggested name, "Wait, then save" and a save as a new room in a new place Home, which opened the room's page. It found
  two faults, both fixed: the app went on taking photos under the open Finish sheet and one photo still to read was "1
  photos". A second walk that day took no photo under the open Finish sheet and went on taking them after Keep
  scanning. Its scan was saved as a new room and sent, the server confirmed it and the phone deleted its own copy of the
  walk. The saved toast showed on three more walks. "1 photo" has not come up on the phone; the unit test holds it.

## Tests

- [x] Unit (`tests/unit/node/footprint_finish.test.ts`): the words against the design; the verdict and trouble lines;
  `suggestRoomName` for each rule and its synonyms; the chips; the room an entered name saves into (existing, new,
  case); the place row with and without a place and after lining up; the 3D line's three cases; the pinned states; the
  saving line in bytes; each ending's words and buttons; Scans on this phone's rows and dates; the XHR send's request
  matches the fetch's.
- [x] Unit (`tests/unit/node/new_room.test.ts`, `scan_outbox.test.ts`, `footprint_home.test.ts`): the room a name saves into
  with no request, adding it to the place once, what each answer does to the scan and the places Home lists.
- [x] Browser (`tests/mock-footprint-finish.spec.ts`) at 411 x 960: Finish with things (suggested name), Keep scanning,
  nothing scanned yet, photos being read, a new room saved (the place gets the area and Home shows it with the toast),
  offline (Saved on this phone, in a new room and in one the place has), a server that doesn't answer, refused (500,
  Details, Scans on this phone, Delete with its confirm); screenshots of each state.
- [x] The specs and unit tests that pinned "Stop scanning?", End anyway and the save's status lines, changed.
- [x] `npm run verify`.

## Acceptance Criteria

- [x] Given a walk that found a bed, Finish suggests Bedroom with "Suggested from the things found." Save room
  saves the scan into a new room Bedroom that Home then lists.
- [x] Given a server that answers 500, the scan is kept on the phone and A17e says so; Scans on this phone lists it
  with "Waiting to send. beta-red refused it (500)." and Try again.
- [x] Given no connection, Save room ends on "Saved on this phone" and the scan sends when the connection is back.
- [x] Given no connection and a name the place doesn't have, the sheet's button opens that room, Home lists it with Waiting
  to send and the server gets the room and then the scan in it.
- [x] Given a server that doesn't answer, the scan is in the outbox before the server is asked anything and the sheet says
  "Saved on this phone" in about 5 s.
- [x] The first of those two on the Fold7 (2026-12-17, Wi-Fi and data off): a new name, two restarts offline and then the
  scan in that room on the server.
- [x] The second on the Fold7 (2026-12-17, the server paused so that it took connections and answered nothing): "Saved on
  this phone" after 5.2 s, and the scan sent 7 s after the server answered again.
- [x] Given a server that was away while the phone said it was online, the scan goes within about 15 s of the server
  answering again, however long it was away (ADR 0019, 2026-12-17).
- [x] That on the Fold7 (2026-12-17, Tailscale on, Wi-Fi and data off for 4 min 48 s): sent 4 s after the network was back.
- [x] Given a walk six seconds old with nothing in it, Save room is unavailable and says why.

## Risks / potential issues

- **Risk:** the XHR send could differ from the fetch it stands in for (headers, the service worker's queue). **Mitigation:**
  a unit test compares the two requests; the service worker sees both with `noQueueHeaders()`.
- **Risk:** adding a room writes the whole place (`PUT`). **Mitigation:** 0005's `putPlaceChange` sends the place as the
  server last returned it, with the one change.
- **Risk:** about 20 specs end a walk through Stop's question. **Mitigation:** a support helper finishes a walk through
  the sheet. The specs move to it.

## Subtasks

1. [x] This ticket.
2. [x] The words, `suggestRoomName` and their tests.
3. [x] The Finish sheet (A15) and its states.
4. [x] Naming the room and the place; Home created on a first save.
5. [x] Saving (A17): the progress callback and XHR send, the endings.
6. [x] Scans on this phone (A17f) and Home's pills.
7. [x] Wiring in `src/main.ts`; Stop's question and End anyway out; the old tests changed; the browser spec; `verify`.
8. [x] The Fold7 run.
