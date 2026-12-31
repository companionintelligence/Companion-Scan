> **Type:** Frontend, with one server field
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design: A27 (with A27b, A27c1 to A27c3, A27d1 to A27d3, A27e1 to A27e3 and A27f), A28 (with
> A28b and A28c), A18's "from a video or photos" state and A21's "no true size" state; section 5's Page, Bottom sheet,
> List row, Text field, Progress and Toast. The kit's screens (`screens/A27*.html`, `screens/A28*.html`) are the
> reference markup. Decisions 5, 12 and 21.
> **Dependencies:** 0004 (Home's ways to scan), 0009 (naming the room and the place on a save), 0011 (the Room page)

## Goal

Two pages for the ways to scan that make a room's shape without a live walk. Tripod takes a room from 3 to 8 spots,
one turn of the phone at each, then asks how far apart spots 1 and 2 are and sends the photos. Video and Photos say up
front what the server builds and what it doesn't, film or pick the video (or the photos), name the room and the place
and send with the bytes and a Cancel. Both land on the room's page, which says the server is building its shape and,
for a room with no true size, shows its photo instead of a plan.

Today Tripod is the old `#tripod-sheet` dialog written as an HTML string in `src/main.ts` (`mountTripodCapture`).
Video and Photos open the hidden `#upload-video-input` picker from Home and post straight away with no room
(`wireContentUpload`, `homeWays.upload`), with "Uploading… N%" under Home's ways. Nothing records a video in the app,
nothing can be cancelled and nothing marks a room made from an upload.

## Non-goals

- Do not change how a turn takes its photos: `sweep-cadence.ts` (its thresholds, its 64 photos and 150 s a spot) and
  `station-capture.ts`'s phases and limits stay as they are, and `src/capture/sweep-camera.ts` only gains a preview
  that takes none. The page draws them.
- Do not change the ingest routes (`POST /ingest-video`, `POST /ingest-photos`), their limits, their jobs or the
  station-dome pipeline. The one server change is a field on the world's scan entries (Schema required).
- Do not change Person: on a phone that can't record a person it opens the Video page, as it opened the picker.
- Do not change the gimbal client's `POST /sessions/:id/station-capture`.
- Do not change the desktop editor.

## Pinned conventions

- Words on screen are the design's, word for word, in `src/ui/fp/tripod-copy.ts` (A27) and `src/ui/fp/upload-copy.ts`
  (A28). "beta-red" is the server's name (`serverName`), "Home" the place's and "Living room" the room's.
- Both are pages (`.fp-page`) over Home, opened as Settings is: a back-stack layer, so Android Back closes them. The
  top bar is Back "Home". They follow the phone's light or dark setting (decision 4); Film now's stage is Night.
- ADR 0001: no new route, job, queue or config variable. A tripod capture is `station-capture.ts`'s `StationCapture`,
  kept in `'ci-xr-scan'`'s `tripod` store as today (`tripod-persistence.ts`); the room and the place are `PlaceArea`
  and `Project`, made as Finish makes them (0009's `roomForSave` and `placeForSave`, moved out of Finish's wiring so
  all three share them); the uploads are today's multipart bodies on today's routes. The scan's `source` is the field
  the server already stores in the scan's meta (`registerSessionScan`), now carried on `ScanManifest`.

### A27 Tripod

- **Opens** from Home's Tripod row and its pinned Use a tripod (`runWay('tripod')`) and from Home's Carry on row. With
  no server it goes to Connect, as today. The page is `src/ui/fp/tripod.ts` over Home; `mountTripodCapture` and
  `#tripod-sheet` go, with their styles.
- **Head**: "Tripod", then "Spot 2 of 5" and the stepper: one footprint tile a spot, filled for done, outline for to
  do, a 2 px sage ring on the current one. Five tiles until a fifth spot is done, then eight (`STATION_RECOMMENDED`,
  `STATION_MAX`). The send step shows the stepper without the step line.
- **How this works** (A27b): a disclosure under the head, open until the first spot is done on this phone and closed
  after (`'companion-scan-tripod-seen'` in localStorage, added to `src/shared/storage-keys.ts`): "A phone on a tripod
  scans the room from a few spots. It needs no live scanning, so it works on phones that can't scan as you walk.
  beta-red builds the room's shape from the photos but names nothing in it. Its size is known only if you measure one
  distance. 3 spots is the least that works. 5 is what we test with."
- **Ready** (`phase 'ready'`): "Stand the tripod where it sees most of the room" / "Spread the spots around the room and
  keep them off one straight line. Step out of view, then start." / the live preview / Start turning (primary) /
  Continue later (text).
- **The preview** is how you aim the tripod, so Ready, Nothing taken and Move show it too, taking no photos
  (`SweepCamera.aim`). It is a box with `--radius-xl` that takes the height the step leaves, 146 px at least. The
  camera opens once a kept capture has been read and stays open between spots; it closes on the send step, with the
  page and while the app is in the background. Refused, the steps go without the preview and Start turning asks again.
- **Turning** (`'sweeping'`): "Turning. Stay out of view." / "Turn the phone a little at a time, all the way round, or
  let a motorised head turn it. A photo is taken each time it stops." / the live preview / "6 photos from this spot" with the photos icon / Add photos from the gallery
  (secondary, images only) / Spot done (primary, pinned) / Continue later. The cadence's own notices (the stillness
  warning, a camera refused) show as the page's toast.
- **Nothing taken** (`lastSweepEmpty`): the turn's own words and the preview stay, its headline goes. In the count's
  place, with the warning icon: "That turn took no photos" / "Spot 3 isn't done yet. Turn it again and stop now and
  then." Then Add photos from the gallery (which starts the turn again with them) and Turn again (pinned).
- **Move** (`'move'`, fewer than 3 spots): "Spot 2 done. Move the tripod." / "Carry it a few steps to where it sees
  the room from another side." / "2 of 3 spots. 1 more before you can send." / a row a spot, its first photo, "Spot 1.
  5 photos." and Discard (secondary, small) / Start spot 3, which starts that spot's turn at once (the preview has
  aimed it) / Continue later.
- **Distance** (A27d1, after spot 2, once): a sheet "How far apart are spot 1 and spot 2?" / "Measure the floor
  between them. That one length gives the room its true size." / Distance, one field in metres with "m" inside it
  (decimal keyboard; a comma reads as a point) / "Metres and centimetres. Feet would make the room about three times
  too big." / "A tape is best. A normal step is about three quarters of a metre." / Save distance / Skip. Save
  distance stays off until the field reads a distance `readSpotDistance` takes (0.5 to 25 m). Back and the scrim are
  Skip.
- **Skipped** (A27d3): "Right shape, size not known. Measuring spot 1 to spot 2 changes that." / Add a distance, which
  opens the sheet again. **Measured** (A27d2): "The room comes back at its true size. Spot 1 to spot 2 is 2.40 m." with
  the check icon.
- **Ready to send** (A27e1, 3 spots or more done): "3 spots ready to send" / "17 photos from 3 spots." / the distance
  line / the spots' rows (Discard on each while more than 3) / Room name (a field, empty with its label as the
  placeholder; the room Tripod was carried on for fills it) / Place: Home and Change (0009's place switcher) / Send to
  beta-red (primary; off while Room name is empty) / Add another spot (secondary). At 8 spots: "8 spots is as far as
  this goes. Send it." and no Add another spot.
- **Sending** (A27e2): "Sending 17 photos to beta-red. 9 of 24 MB" over a progress bar, in place of the buttons. The
  bytes are the request's own (`XMLHttpRequest.upload` progress).
- **Refused** (a 422 from `/ingest-photos`): "beta-red couldn't build a room from these spots. Add a spot that sees the
  room from another side, then send again." The spots stay.
- **Not answering** (A27e3; no answer, or a 502 to 504): "beta-red isn't answering. Scans save on this phone and send
  when it's back." with Try again and Details (the error, as A33's Details). The spots are kept with the room and the
  place; the page sends again by itself when the phone comes back online while it is open. The second sentence is left
  out while the phone hasn't stored the scan.
- **Sign-in ended**, in an app at a login in front of the server: "beta-red asks you to sign in again." with Sign in, in
  Send's place. The spots stay. Send is back after the sign-in.
- **Discard** (A27c3): the confirm sheet "Discard spot 2?" / "Its 6 photos are deleted from this phone." / Discard spot
  / Keep it (`dropSpot`).
- **Continue later** (Back and Android Back too): a turn under way ends first as Spot done does when it took photos.
  The capture is kept (`tripod-persistence.ts`), the page closes and Home says "Saved. Open Tripod to carry on." once
  the phone has stored all of it. Home shows "Tripod scan, 2 of 3 spots" with Carry on (A27f) under Look around in 3D
  while a capture is kept, and "Tripod scan, 4 spots" once it has enough to send.
- **Not stored** (the phone's storage is full, blocked or silent for 10 seconds, or another tab has the scanner): "This
  scan isn't saved on this phone. Send it before you close this page or the app, or it is lost." (or "Part of this
  scan") stands on the page until a later write stores everything. Continue later, Back and Sign in then ask "Leave
  without saving?" / "This scan isn't saved on this phone. Leaving deletes it." / Leave / Stay here, and so does the
  browser when the tab is closed. Home doesn't say Saved.
- **Server can't build**: when the server's report says its `colmap-poses` stage isn't ready (`serverStages`), "beta-red
  can't build rooms from tripod photos yet." under the head and Start turning is off. Not known: as ready.
- **Sent**: the kept capture is cleared and the room's page opens (A18) with "Building the room's shape on beta-red."

### A28 Video and photos

- **Opens** from Home's Video and Photos rows (`runWay('video' | 'photos')`); `homeWays.upload`, the shared
  `#upload-video-input` and `#upload-video-open` go. `#upload-video-progress` stays: the start screen says there that the
  page is read only and what became of held frames. The page is `src/ui/fp/upload-page.ts`.
- A tap before the boot has read the place is kept and opens the page once it has. On a page that isn't secure there are
  no places to read, so the page opens with none and the server files the scan without one.
- **Head**: "Video" / "Film the room on this phone, or choose a video you already have." / Film now (primary, video
  icon) / Choose a video (secondary, images icon). Photos: "Photos" / "Choose 20 or more photos from all round the
  room." / Choose photos (primary).
- **Before you send it** (Photos: "Before you send them"): three rows with icons: check "beta-red builds the room's
  shape from it." (Photos: "from them."), x "Nothing in the room gets named or placed and its size isn't measured.",
  footprints "To get the things in it, scan the room as you walk. Both end up in the same room." On a phone that
  can't scan as you walk the last reads "This phone can't scan as you walk, so a video is the most it can give."
- **Saves as**: a row "Living room in Home" with Change. Change opens a sheet with Finish's Room name field and its
  chips with the Place row and its Change (0009). With no room named yet the row reads the place alone and Send opens
  the sheet first.
- **Picker closed** with nothing chosen (the input's `cancel` event): "No video chosen." / "No photos chosen."
- **Chosen**: Video: its first frame, blurred, "living-room.mp4" and "1 min 48 s. 310 MB." with Change; Photos: "32
  photos chosen." with Change. Then Send to beta-red (primary, pinned).
- **Sending**: "Sending to beta-red. 120 of 310 MB" over a progress bar with Cancel, which aborts the request and goes
  back to Chosen.
- **Offline** (the phone says it is offline, at Send or when the request fails): "Waiting for a connection. It sends by
  itself when you're back online." It sends when the page sees the phone online again. A send that fails while the phone
  says it is online shows "beta-red isn't answering." with Try again and Details.
- **Sign-in ended**, in an app at a login in front of the server: "beta-red asks you to sign in again." with Sign in, in
  Send's place. What was chosen stays. Send is back after the sign-in.
- **Refused**: "beta-red couldn't build a room from this video." ("these photos") with Details; **busy** (a 503): "is
  busy" with Try again.
- **Too big** (a 413): "This video is bigger than beta-red takes. Choose a shorter one or trim it first."
- **Film now** (video only): the Night stage over the page: the rear camera's preview (`getUserMedia`, no sound), a red
  Record button, a tabular timer "0:48" and "Walk slowly round the room. Keep the phone level." Record turns into
  Stop. Stopped: the video plays back with Use this video (primary) and Film again. Use this video makes it the
  chosen video, named after the room (`living-room.webm`, or `.mp4` where the phone records that). Back on the stage
  closes it without a video, and asks "Discard this video?" first when there is one. So does the browser when the tab is
  closed before a filmed video is sent. A recording that ends without Stop (the phone gave the camera to another app)
  plays back too, under "The recording stopped by itself. This is what was filmed." With nothing recorded: "Nothing was
  filmed. Film again." and the camera opens again. A camera the phone took before Record is opened again by Record.
- **Server can't build**: when the report says no stage of `RECONSTRUCTION_STAGES` is ready (`serverBuilds3d() === 'no'`),
  "beta-red can't build rooms from a video yet." and Film now and Choose a video are off (Photos: "from photos"). Before
  you send it and Saves as are left out: nothing can be sent and the first line wouldn't be true.
- **Sent** (202): the room's page opens with "Building the room's shape on beta-red." and, when the server skipped
  some, "3 blurry photos skipped." (`droppedBlurry`). With no place, or when the place can't be read back, there is no
  page to open and a toast says "Building the room's shape on beta-red."

### The room afterwards (A18, A21)

- A room is **shape only** when every scan in it came from a video, photos or a tripod without a distance
  (`ScanManifest.source` is `video-ingest`, `photo-ingest`, or `station-dome` without `measured`). Its page shows the
  room's photo (its newest scan's first keyframe, `frameSetUrl`) instead of the plan, with "Shape only, size not
  measured." under it. Its Things say "No things. Things are named only on a live walk." The 3D view's Plan says the
  same in place of a plan (A21's no true size state).
- `UPLOAD_RESULT_NOTE` becomes "Things are named only on a live walk." (decision 12), with the check in
  `tests/unit/node/upload_expectation.test.ts` that pins it.
- A tripod room with a measured distance has its true size, so decision 5 gives it a plan; the plan comes from the
  server's floor plan once built and the page shows today's empty plan until then (decision 21). Its news, its Things and
  Scan again at the foot are those of any room made from pictures.
- A shape-only room has no Lined up pill and no "Not lined up" news, as A18b draws it and it isn't in Home's tray. Look
  around in 3D, Make more and a scan's Open and Download come once the server has built something to open.
- A room **stands on** its newest scan whose size is known, else its newest built one, else its newest (`leadScan` in
  `src/project/home-model.ts`). Look around in 3D, Make more, Line up and the Lined up pill are for that scan, so a video
  sent to a room that has been walked doesn't turn it "Not lined up" or open on a shape that isn't built.

## Before implementation

- The kit: `screens/A27*.html`, `screens/A28*.html` with A18's and A21's states.
- `src/main.ts` (`mountTripodCapture`, `wireContentUpload`, `homeWays`, `runWay`, `requestPlaceSelection`, Finish's
  `roomForSave` and `placeForSave`), `src/capture/station-capture.ts`, `station-upload.ts`, `sweep-camera.ts`,
  `sweep-cadence.ts`, `spot-distance.ts`, `tripod-persistence.ts`, `upload-expectation.ts`, `src/scene/store.ts`
  (the `tripod` store), `src/shared/server-capabilities.ts`.
- `src/ui/fp/home.ts`, `home-screen.ts`, `home-copy.ts`, `finish-sheet.ts` (the room field and chips), `room-page.ts`,
  `settings-screen.ts` (a page over Home), `confirm.ts`, `toast.ts`.
- `server/main.ts`: `/ingest-video`, `/ingest-photos`, `finalizeStationCapture`, `registerSessionScan`,
  `scanManifestFromStored`.

## Open questions & answers

- Q: Uploads queue offline (A28). A: Not in the scan outbox: the ingest routes take no `Idempotency-Key`, so a retry
  whose first try reached the server would make a second scan. A send that never reached the server waits on the
  page and sends when the phone is back online; a tripod capture stays kept either way. Queueing uploads with the
  outbox needs the server to replay a repeated upload. OPEN for the owner.
- Q: Saves as before a room is named (A28 draws one already named). A: The row names the place and Send asks for the
  room first. OPEN for the owner.
- Q: The words the design gives only for Video: Photos' can't-build line, its too-big line and the can't-walk line.
  A: "beta-red can't build rooms from photos yet." and "These photos are bigger than beta-red takes. Choose fewer."
  Photos keeps the walk line. OPEN for the owner.
- Q: Continue later while turning. A: The turn ends as Spot done when it took photos, so nothing is lost; a running
  turn was never stored before.
- Q: The words the design doesn't give for a scan the phone didn't store, and for a film that stops by itself. A: As
  written above. OPEN for the owner.
- Q: A tripod room with a measured distance (decision 21). A: As written above. OPEN for the owner.
- Q: The room's photo for a shape-only room. A: The first keyframe of the scan it stands on. OPEN for the owner.
- Q: A shape-only room once its shape is built (A18b draws it being built). A: Look around in 3D, Make more and the
  scan's Open come back; the photo, "Shape only, size not measured." and Scan again at the foot stay. OPEN for the owner.
- Q: A scan's line for a video (A18b draws photos). A: "From a video." OPEN for the owner.
- Q: The words the design doesn't give: the filmed video's leave confirm, no answer, busy and refused. A: "Discard this
  video?" with Keep it and Tripod's words for the other three. OPEN for the owner.
- Q: A room with a walk and a built video opened in 3D. A: Both are drawn, as any room with two scans and the video's
  shape has no true size beside the walk. OPEN for the owner.
- Q: The Carry on row for a capture with 3 spots or more (A27f draws 2 of 3). A: "Tripod scan, 4 spots". OPEN for the
  owner.
- Q: The preview asks for the camera as Tripod opens, on a first visit too (A27b). A: As the design draws it. The
  phone's own prompt appears over the page with no words before it. OPEN for the owner.
- Q: The old sheet's words that nothing on screen uses now (`station-capture.ts`'s prompts and summaries,
  `tripod-persistence.ts`'s recovery words, `spotDistanceEcho`, `sweepCountLine`). A: Left with their tests, for a
  cleanup of their own.

## Files impacted

- New: `src/ui/fp/tripod.ts`, `tripod-copy.ts`, `upload-page.ts`, `upload-copy.ts`, `film-stage.ts` (Film now);
  `src/capture/ingest-send.ts` (the multipart body and its XHR with bytes, abort and the answer's kinds; pure but for
  the XHR it is given); `tests/unit/node/footprint_tripod.test.ts`, `footprint_upload.test.ts`;
  `tests/mock-footprint-tripod.spec.ts`, `tests/mock-footprint-upload.spec.ts`.
- Changed: `src/main.ts` (the ways, the old sheet and picker removed, the save helpers shared); `index.html` (the
  old upload elements); `src/ui/fp/home.ts`, `home-screen.ts`, `home-copy.ts` (the Carry on row), `room-page.ts`,
  `room-copy.ts`; `src/project/room-model.ts` (shape only); `src/viewer/room-view.ts` (Plan's no true size);
  `src/capture/upload-expectation.ts`; `src/shared/storage-keys.ts`; `src/world/types.ts` (`ScanManifest.source`,
  `measured`, `keyframeCount`, `droppedBlurry`); `src/project/home-model.ts` (`leadScan`);
  `server/scan_source_fields.ts` (new); `server/main.ts` (`scanManifestFromStored`, `registerSessionScan`'s meta for a measured tripod);
  `public/styles/app.css`; `package.json` (`test:footprint`); tests that pin the old sheet or picker; this wave's
  README.

## Schema required

`ScanManifest` gains `source?: 'video-ingest' | 'photo-ingest' | 'station-dome' | 'person-capture' |
'session-stream' | 'quest-passthrough'` (read from the stored meta's `source`, which the server already writes) and
`measured?: true` (a tripod capture sent with a distance; written into the scan's meta by `finalizeStationCapture`).
It also gains `keyframeCount?` (the photos a scan came from) and `droppedBlurry?` (those the server skipped), which the
Scans row says. All four extend the existing type (ADR 0001) and are read by `server/scan_source_fields.ts`. A scan stored
before this keeps its `source` when its meta has one; one with none reads as walked.

## Definition of Done

- [x] Tripod: ready, turning, nothing taken, move, distance (asked, skipped, measured), ready to send, sending,
  refused, not answering, discard, continue later with Home's Carry on, can't build; the old sheet removed.
- [x] Video and Photos: nothing chosen, picker closed, chosen, Film now, sending with Cancel, offline, too big,
  can't build; the old picker removed.
- [x] Both open the room's page when sent. A shape-only room shows its photo and "Shape only, size not measured."
- [x] `UPLOAD_RESULT_NOTE` and its test changed.

## Tests

- [x] Unit (`footprint_tripod.test.ts`): the words; the stepper's tiles; the step line and the counts; the distance
  field's reading; what Continue later keeps, and what it says and asks when the phone stored none or part of it.
- [x] Unit (`footprint_upload.test.ts`): the words; the chosen line ("1 min 48 s. 310 MB."); the multipart body; the
  answer's kinds (sent, refused, too big, busy, not answering); a film that stops by itself; shape only.
- [x] Server unit: the world's scan entries carry `source` and a measured tripod's `measured`.
- [x] Browser at 411 x 960: Tripod through three spots with a fake camera, the distance, Discard, Continue later and
  Carry on, Send to the Room page, refused and not answering; Video chosen, Cancel, too big, offline, Film now with a
  fake camera; Photos chosen and sent; the Room page's shape only.
- [x] The specs that drove the old sheet and picker changed to the pages.
- [x] `npm run verify`.

## Acceptance Criteria

- [x] Given Tripod with three spots of 5, 6 and 6 photos and 2.40 m between spots 1 and 2, Send to beta-red with Room
  name Living room posts 17 photos with `areaId` Living room's, shows "Sending 17 photos to beta-red. 9 of 24 MB" and
  opens Living room's page with "Building the room's shape on beta-red."
- [x] Given Continue later after spot 2, Home shows "Saved. Open Tripod to carry on." and "Tripod scan, 2 of 3 spots";
  Carry on opens spot 3.
- [x] Given a 310 MB video chosen, Sending shows "Sending to beta-red. 120 of 310 MB" and Cancel stops it with nothing
  sent.
- [x] Given a room whose only scan came from a video, its page shows its photo and "Shape only, size not measured."

## Risks / potential issues

- **Risk:** a 300 MB video held in memory while it waits for a connection. **Mitigation:** the page keeps the `File`
  the picker gave (a handle, not its bytes); a filmed video is a `Blob` the recorder already holds.
- **Risk:** MediaRecorder writes WebM on Android Chrome and MP4 on iOS. **Mitigation:** `/ingest-video` hands the file
  to ffmpeg, which reads both; the name's extension follows the recorder's type.
- **Risk:** removing the old sheet breaks tests that read `main.ts`'s source. **Mitigation:** those tests change with
  it (decision 12).

## Subtasks

1. [x] This ticket.
2. [x] A27: the Tripod page, Home's Carry on row and the shared save helpers, with their tests; the old sheet removed.
3. [x] A28: the Video and Photos page, Film now, the Room page's shape only and the server's `source`, with their
   tests; the old picker removed.
4. [x] The browser specs; `verify`.
