> **Type:** Frontend
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design: A18 (with A18b, A18c1 and A18c2), section 5's Top bar, Pill, Row, Menu, Bottom sheet,
> Text field and Confirm sheet. The kit's screens (`screens/A18*.html`) are the reference markup.
> **Dependencies:** 0004, 0006, 0009

## Goal

A tap on a room on Home opens that room's page, as the design draws it: its name, when it was scanned and how many
things it has, whether it is lined up, news only when there is some, the plan, Look around in 3D and Scan again, its
things with the unsure ones to check, what else the server can make from it, its scans by date and its notes. Today
the tap opens the editor on the room's newest scan (`openEditorOn`, `src/main.ts`); that moves to Look around in 3D.

## Non-goals

- Do not change how a walk is recorded, processed or built (the wave's rule). Make it on the page queues the jobs the
  server already runs, through the route the editor queues them with.
- Do not build the 3D view (A19 to A22, 0012), Things in Home (A23, 0013), Share Home (A29, 0015) or a failed job's
  page (A33, 0016). A room from a video or photos (A18b) comes with their import (A28, 0014).
- Do not save the room's footprint (0009's open question). Do not add a duration or a capture method to a scan.
- Do not add a server route. Every write on the page uses a route the server has today.

## Pinned conventions

- Words on screen are the design's, word for word, in `src/ui/fp/room-copy.ts`: A18's copy list. "beta-red" is the
  server's name as Home and Settings say it (`serverName`). "Home" is the place's name.
- **Opening it**: Home's `openRoom` handler opens the page over Home with `openPage` (`src/ui/fp/page.ts`), so Android
  Back and the top bar's Back (labelled with the place's name, "Home" in the design) close it. The top bar gets More
  through `fpTopBar`'s `actions`. Share comes with 0015, which builds what it opens.
- **The head**: the title is the room's name. The meta line is "Scanned today at 21:20. 18 things." from the room's
  newest scan's `capturedAt` ("today", "yesterday", else "9 Dec") and Home's thing count for the room; either sentence
  is left out when it isn't known. The pill under it: Lined up (the newest scan's calibration verified or
  provisional, as Home's `scanLinedUp`), Placed by hand (moved by hand in the editor, `isHandPlaced`) or Not lined up.
- **News**, each line only when it is true, in this order:
  - "Building the 3D model on beta-red." while one of Home's `MODEL_BUILD_JOBS` for a scan of the room is queued or
    running. No minutes are given: a job carries no time left.
  - "Saved on this phone. Waiting to send to beta-red." while the phone keeps a scan of the room it hasn't sent.
  - "Not lined up with Home's other rooms." with Line up, when the room is not lined up and the place has another
    room. Line up is Home's (`lineUp`: the editor's Edit tab on the room's newest scan).
- **The plan**: the room's footprint at the `plan` size (240 px tall), as 0006 draws it. No footprint is saved yet, so
  the plan is the empty plan Home's rooms show, with no caption and no scale bar until one is.
- **Look around in 3D** (primary) opens the editor on the room's newest scan, as the tap did. It is not there offline,
  as on Home. Add a thing, Place it, Line up and a scan's Open open the editor too, so offline they are left out. A
  signed-out page, which couldn't read the room either, leaves them out until Sign in
  (`tests/unit/node/footprint_upload.test.ts`). While the phone is online the can't-reach line has Home's Try again,
  which reads the server again, so they come back once it answers without leaving the page
  (`tests/unit/node/footprint_hub_login.test.ts`). **Scan again**
  (secondary, footprints icon) starts a walk in the place with Finish's Room name filled with this room's name, so the
  scan saves into it (0009).
- **Things** come from the place's inventory (`GET /worlds/:slug/inventory`, `server/inventory.ts`), the rows one of
  the room's scans saw. A thing a person named or that is at least 60% sure (`LOW_CONFIDENCE`) is listed under Things:
  its photo (the row's first keyframe, cropped round the thing), its name and its description. Three show, then "Show
  all 18 things", which lists the rest in place. A row with no position is listed under Check these as A18's "Spot
  not found" ("Named from a photo. Its place in the room wasn't found.") with no Place it, which is the 3D view's
  (0012). A find under 60% that no person named is a Check these row: "Is this a toy?", "Not sure (54%)", Yes, Rename
  and Remove.
- **Check these' writes** go through the scan's tag edit (`POST /scans/:filename/tag-edits`, `src/scene/uploaded-tags.ts`),
  as the walk's edits do after an upload: Yes sends the label as it is, Rename the new name, Remove `visible: false`.
  The row's `objectId` is the middle of its id (`<scanId>:<objectId>:lod`). A refusal keeps the row and says so in a
  toast.
- **Make more from this room**: the rows `serverStages` knows (`src/shared/server-capabilities.ts`), in the design's
  order: 3D model (`models`), Photo-real 3D (`photoReal`), Floor plan (`floorPlans`) and Deeper analysis (`deeper`).
  Room description and Things report have no stage on the server and are left out, as the build note says ("Make
  more lists only what beta-red reports"). Each row reads Make it, Building (a job of its type for the room's newest
  scan is queued or running), Ready with Open (3D model only, when the model is built) or "Not on beta-red. Whoever
  set up beta-red can add it." Floor plan reads "Needs the 3D model first" until the model is ready. Make it queues the
  job for the newest scan (`POST /worlds/:slug/jobs`, the editor's route): `lingbot-map-reconstruct` for the model,
  `splat-train` for photo-real, `floor-plan` for the plan and, for deeper analysis, `panoptic-scan` or `splat-detect`
  (whichever the server has ready). With no scan sent, Make it is
  not offered.
- **Scans**: the room's scans newest first. Each row: the date as the meta line says it ("Today at 21:20") and the
  things it found ("18 things."), Open (the editor on that scan) and More: Download (the scan's GLB,
  `GET /scans/:filename`) and Delete scan, which asks first and then deletes it (`DELETE /scans/:filename`).
- **Notes**: the place's comments on this room (`ReviewComment` with the room's `areaId`, from the world Home reads),
  newest first, or the empty state "No notes yet." and "Notes are for you and the people you share Home with." Add a
  note opens a sheet with a text field and Add, which posts the comment (`POST /worlds/:slug/comments`).
- **More** offers Rename, Download and Remove room. Removing the room only removes its area. Its scans and notes
  remain available under “No room set”. A conflicting edit stops the removal without a retry.
  Delete scan names one file and checks the latest room before sending the global delete. A pending deletion
  has its own status (`tests/mock-footprint-room.spec.ts`).
- **States**: offline (no world: the head, the plan and the empty lists' words; the rest says it can't be read now),
  signed out (the same, but it says "beta-red asks you to sign in again." with Sign in), just saved (Building), not
  lined up, a room with no scans yet and the light theme (the page follows the phone, as every page does since 0001).
- Every id the page sets starts with `room-page-`. Home's rows keep theirs.
- ADR 0001: no new type, field, config or route. A room is a `PlaceArea` and its scans the `ScanManifest`s with its
  `areaId`; things are the inventory's rows; notes are `ReviewComment`s; jobs are `WorldJob`s.

## Before implementation

- The kit: `screens/A18-room-page.html`, `A18-room-page-2-check-these-and-make-more.html`, `A18-room-page-3-scans-and-notes.html`,
  `A18-light-room-page.html`.
- `src/ui/fp/home-screen.ts` (the handlers, `rooms()`, `addRoom`), `src/project/home-model.ts` (`HomeRoom`, `homeModel`,
  `scanLinedUp`, `MODEL_BUILD_JOBS`), `src/ui/fp/place-settings.ts` (a page with a view and handlers),
  `src/ui/fp/scans-on-phone.ts` (rows with photos and a confirm), `src/ui/fp/page.ts`, `topbar.ts`, `menu.ts`,
  `confirm.ts`, `footprint.ts`.
- `server/inventory.ts` (`InventoryRow`), `server/world/scan_tag_edit.ts`, `server/world/job_request.ts`.

## Open questions & answers

- Q: The design's meta and scan rows give the walk's length ("Walk, 1 min 52 s."). A: No scan records how long it took
  or how it was made, so the rows give the date and the things. OPEN for the owner.
- Q: Roughly lined up. A: Nothing on the phone tells a rough line-up from a sure one: Home counts provisional as lined
  up. The page uses Home's rule, so the two agree. OPEN for the owner.
- Q: "About 6 minutes left." and "Finding things in 3 more photos." A: Neither is known after the walk: a job has no time
  left and the server counts no photos still to read. Not shown. OPEN for the owner.
- Q: The plan has no saved footprint. A: The page works it out from the scan's own model: the points as 0.5 m tiles, by
  the 3D view's rule (`tilesFromPoints`), with up as the way the walk began and the inventory's things on it
  (`src/project/room-plan.ts`). It reads the optimizer's full model, or the scan's own file until there is one. A room
  from a video, photos or a tripod, a model over 6 MB and one that can't be read keep the empty plan. On the Fold7 a real
  office drew 133 seen tiles and 43 seen a little. Decided here, 2026-12-15. The thresholds are the 3D view's, so the
  plan can differ a little from the map the walk drew.
- Q: Move to another place. A: No route moves a room. Not in More until there is one. OPEN for the owner.
- Q: Room description and Things report. A: Left out of Make more: the server reports no stage for either.
- Q: "This scan didn't send photos for 3D. Turn on Photos for 3D, then scan the room again." with Turn on. A: Over the
  Make more list when the walk the room stands on has no photo session on the server, which is the check the server makes
  before it refuses the job. 3D model and Photo-real 3D then have no Make it. Turn on asks with A04's words
  (Send photos for 3D or Not now), as More does, since nothing beside it says where the photos go. With them on already
  the line reads "This scan didn't send photos for 3D. Scan the room again." (our words). A job that failed for
  want of photos says so on its own row (0016), without this line. The question itself moved from the old dialog to the
  kit's sheet, here and under More. Added after a check of the design's copy list,
  2026-12-15.
- Q: "Photo-real 3D runs on gpu-host.example, outside your server." before a job that leaves the server. A: Not built.
  All four jobs on this page run on the Scan server. The two that leave it, a person's recording and a thing's
  interactive asset, aren't started here and the server's report doesn't say where a stage runs. It is needed once one
  of these can run elsewhere. OPEN for the owner.
- Q: The photos from one scan (A18c1) and one photo with its things (A18c2). A: Built if the frames route answers the
  phone (`GET /worlds/:slug/frames/:scanId`); else Photos is left out of a scan's More. At build time no route lists a
  scan's photos for the phone (`GET /sessions/:id/keyframes/:file` serves one photo by name), so neither screen is
  built and a scan's More has Download and Delete scan. OPEN for the owner.
- Q: "Show all 18 things" counts what? A: The list it opens: the things placed in the room and sure. The meta counts
  every thing the inventory files in the room, so the two differ by what is under Check these ("8 things." over "Show
  all 4 things"). OPEN for the owner.
- Q: The meta, Home's lines and the delete confirm counted `world.things`, as 0004 first said. A walk saved on the mock
  server said "0 things." over a list of four: the server fills `world.things` only when its matching job has run. A:
  They count the place's inventory, which the lists are drawn from and say nothing about things until it is read
  (`homeModel`'s `known`). Offline the phone's copy of it counts. Decided here, 2026-12-15.
- Q: Place it on a row Spot not found. A: Placing a thing is the 3D view's (0012), so the row has no button yet.
- Q: Share in the top bar. A: Sharing is 0015's; the bar has More alone until then.
- Q: Zooming the plan. A: Two fingers zoom the plan and not the page (0012). While the whole plan shows, one finger on
  it scrolls the page.
- Q: Can look and Can comment. A: `GET /projects` never says either today (0004's open question), so every page is an
  editor's. OPEN for the owner.

## Files impacted

- New: `src/ui/fp/room-page.ts` (the page), `src/ui/fp/room-copy.ts` (the words), `src/project/room-model.ts` (what
  the page shows, from the place, its world, its inventory and the server's stages; pure),
  `tests/unit/node/footprint_room.test.ts`, `tests/mock-footprint-room.spec.ts`.
- Changed: `src/main.ts` (`openRoom`, Scan again's name), `src/ui/fp/home-screen.ts`, `src/ui/fp/finish-sheet.ts` (a
  name to start with), `public/styles/app.css`, `package.json` (`test:footprint`), the tests that pin `openRoom`
  opening the editor, this wave's README.

## Schema required

None.

## Definition of Done

- [x] A tap on a room opens its page; Back closes it.
- [x] The head, the news, the plan, Look around in 3D and Scan again as pinned.
- [x] Things, Check these and Spot not found from the inventory, with Yes, Rename and Remove.
- [x] Make more from what the server reports, with Make it queuing the job.
- [x] Scans with Open, Download and Delete scan; Notes with Add a note.
- [x] More offers Rename, Download and Remove room.

## Tests

- [x] Unit (`tests/unit/node/footprint_room.test.ts`): the words against the design; the meta's dates; which news
  shows; the pill; the things' split; Make more's states; the delete sentence's counts.
- [x] Browser (`tests/mock-footprint-room.spec.ts`) at 411 x 960, dark and light: the page from a tap on Home, Check
  these' writes, Make it, Delete scan, Add a note, Rename and Remove room.
- [x] The tests that pinned the room tap opening the editor, changed. None did: Home's and Finish's specs pass as
  they were.
- [x] `npm run verify`.

## Acceptance Criteria

- [x] Given a place with a room of two scans, a tap on the room opens "Living room" with "Scanned today at 21:20. 18
  things." and its pill; Back returns to Home.
- [x] Given an unsure find, Yes sends its label and the row moves to Things.
- [x] Given a server whose report has floor plans ready and no model built, Floor plan reads "Needs the 3D model first".
- [x] Remove room preserves scans and notes after reload (`tests/mock-footprint-room.spec.ts`).

## Risks / potential issues

- **Risk:** the inventory reads every scan's sidecar and keyframe log; a place with many scans is slow. **Mitigation:**
  the page draws the head, the plan and the scans from the world Home already read. The things follow when they come.
- **Risk:** a tag edit on a scan another phone took is refused by the scans' session guard. **Mitigation:** the row
  stays and the toast says it couldn't be changed from this phone.

## Subtasks

1. [x] This ticket.
2. [x] The words and the model, with their tests.
3. [x] The page: head, news, plan, buttons, scans, More.
4. [x] Things and Check these; Make more; Notes.
5. [x] The old tests changed; the browser spec; `verify`.
