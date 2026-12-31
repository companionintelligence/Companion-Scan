> **Type:** Frontend
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design: A09 to A12, section 5's Coach line, Status pill, Camera bottom well, AR names and
> dots, Camera HUD glass and the feature map's "Camera HUD and bottom bar" rows. The kit's camera pieces (sheets 10
> and 11, `BUILDING.md` "A camera screen" and "Where things sit on the camera") are the reference markup.
> **Dependencies:** 0002, 0006

## Goal

The camera during a walk shows one coach sentence, the live footprint and two buttons, Things and Finish, with the
Recording timer, the Sending pill and More along the top. Names on things keep today's live distance, three at a time,
with a question mark on a find the AI isn't sure of. Today's status panel and five-button bar go.

## Non-goals

- Do not change how a walk is recorded, processed or built (the wave's rule). The coach and the map read what the walk
  already records. The verdict is today's (`currentQualitySummary()` and `displayedStatus`); nothing new decides when
  a walk looks complete.
- Do not build the Things sheet, the dot card, a count bubble's list, Add a thing or More (A13, A14: 0008). Things
  opens today's side panel on its Objects tab, a tap on a dot or a bubble does nothing yet and More opens today's
  rail. Tag moves into that rail until 0008 makes it Add a thing.
- Do not build the Finish sheet (A15: 0009). Finish runs today's `stopScan()`, with its Save now and End now? labels
  while a save waits.
- Do not build the marks card (A11c2) or move the alignment card (0010). The re-anchor flow's held line shows under
  the coach sentence as the kit's `.coach-hint`, the marks-mode line.
- Do not build the Sending sheet or Photos paused (A14: 0008). A tap on the Sending pill opens today's rail, where the
  Stream switch is.
- Do not build Scan again's or a helper's context labels (0011, 0015) or Whole home's bigger map (0004 left it on
  today's walk).
- Do not rewrite the status line's event words (capture results, server and export problems). They keep today's text
  and move to a camera toast; A33 (0016) and A17 (0009) rewrite them.

## Pinned conventions

- Words on screen are the design's, word for word, in `src/ui/fp/camera-copy.ts`: the coach lines of A09 and A11 in
  section 5's order, the context label "New room in Home", Things, Finish, More, Sending, Not sending, Offline, the
  Recording pill's timer (0:04, 1:12) and its name "Recording, 4 seconds" / "Recording, 1 minute 12 seconds", the map
  sheet's Floor map, Close and the two legend lines, and the floor map button's name "Floor map, open larger".
- The coach line is picked by one pure function, `coachLine` in `src/capture/coach.ts`, which takes over from
  `motionHintText` (the function section 5 says it extends). Priority, highest first:
  1. Too dark to scan. Turn on a light. (blocking, moon): the lighting tier is `too-dark`.
  2. The phone lost its place. Hold still for a moment. (blocking, locate-off): tracking was lost after it started
     and has stayed lost for `TRACKING_LOST_HOLD_MS` (`trackingLostSustained` without `trackingNotStarted`).
  3. Getting the camera ready. The first time can take a minute. (a spinner): from the Scan a room tap until the AR
     session has started.
  4. Move the phone slowly from side to side: no pose yet.
  5. Slow down a little: drift risk `high`.
  6. Your server is catching up. Keep walking: Auto has held at `MAX_UNREAD_PHOTOS` unread photos for 10 s. Said for one
     4 s hold and then not again for a minute (the question below).
  7. Photos for 3D aren't reaching beta-red. Check the connection.: the Sending pill reads Not sending (below). It ends on
     Sign in after the walk. when the server, or in an app a login in front of it, wants a sign-in.
  8. Long walk. Finish soon so it stays accurate.: after 8 minutes of walking.
  9. The floor to your left isn't covered yet. (left, right, ahead, behind) or Walk to the outlined tiles on the map.
     (see the gap rule below).
  10. Mirrors and glass can fool the scan. Pass them slowly.: the last frame looked reflective. Said for one 4 s hold
      and then not again for a minute (the question below).
  11. It's a bit dark. More light helps.: the lighting tier is `dim`.
  12. Tracking slipped, so parts may be out of place.: once, after a recovery: tracking came back from a loss of item
      2, or the frame shifted under the walk (a frame shift counted by `src/ar/frame-epoch.ts`, less any a re-anchor
      held). A second recovery within 8 s of the line is the same slip.
  13. Progress: Now walk slowly along the walls. for the first 5 s after the first pose, then today's verdict in
      words, one for one: Sparse is Keep going. The floor is filling in., Review is Nearly there. and Ready is Looks
      complete. Finish when you're ready. (circle-check, sage).
  An object walk names no wall, floor or gap: lines 9 and 13 give way to If clear, move slowly around one object. Keep
  it centered. until the verdict is Review or Ready.
- Pace (`Coach` in `src/capture/coach.ts`): a line stays at least 4 s unless the new one blocks. In the walk's first 5 s (the Recording
  timer's) only the start lines (3, 4 and Now walk slowly along the walls.) show. A blocking line has no context
  label, starts with its 20 px icon, is `role="alert"` and greys the map with Paused. Every other line is announced
  politely, and only when it changes.
- The gap rule: a gap is named only while the verdict is Review, tracking is usable, the pose is trusted for a
  direction (not 8th Wall: the same `directionTrusted` the map's name uses) and `gapDirection` finds two outlined
  tiles or more one way. On 8th Wall the map line is used instead. In Sparse the floor is still filling and the
  coach says so; at Ready the gap is not named.
- The Sending pill follows the keyframe streamer (`StreamerStatus`): no pill while photos for 3D are not being sent;
  Offline (cloud-off) while the browser is offline; Not sending (warning) while it needs a sign-in, when a frame has
  failed and none has been sent since for 10 s, or when the server has given no answer for 10 s with none sent since;
  Sending (cloud-upload) otherwise (`SendingWatch`, `tests/unit/node/footprint_camera.test.ts`). The server's name in
  line 7 is `serverName` of the API address, as Home and Settings name it.
- The footprint is 0006's: `FootprintTiles` fed on each scanner tick (`observe` with the provider's pose, its
  `getCameraFovY()` and `getCameraAspect()` and `footprintFloorY(pointCloud.groundEstimate())`, `addPoints` with what
  `pointCloud.add()` inserted) and drawn by a `FootprintView` at the `panel` preset into the 136 px button, redrawn at
  most every 500 ms. Native AR's vertical planes become walls (`segmentOfOutline` on `NativeARProvider` planes). The
  panel is Paused (tiles at 50%) while a blocking line shows. Things on the panel are the walk's placed detections.
  New tiles fading in over 150 ms (0006 left the fade to here) is not built: see Open questions.
- The map sheet (A10b) is a 0002 sheet over the running camera: Floor map, Close, the footprint at the `map` preset
  and the legend from `footprintLegend`. The walk goes on under it.
- AR names (`src/ui/ar-marks.ts`, used by `src/ui/overlay.ts`): a 10 px sage dot with a 2 px Night ring per placed
  thing, a hollow ring and no distance for `placement: 'fallback'`. A name pill (glass, 32 px, 15/18 600) beside the
  dot: the label lower case, then the live distance as today (`80 cm` under 1 m, `2.8 m` from there on, 15/18 500
  Muted, tabular). At most three names, nearest the centre and newest first; each shrinks to its dot 3 s after it
  appeared. A find under `LOW_CONFIDENCE` (0.6, `src/viewer/scan-health.ts`) keeps its name with a question mark and
  a 1.5 px dashed outline; a thing placed by hand (`detectionSourceNote`) never does. No percentage on the camera.
  Dots closer than 24 px merge into a 24 px count bubble. Nothing is drawn in the top 150 px (or 8 px under the
  coach, whichever is lower), the bottom 200 px or over the footprint panel.
- Layout is the kit's, at 411 x 960 CSS px: the top row at y 48 to 96 (12 px left, 8 px right of the safe area), the
  coach from y 104, 232 to 360 px wide, the panel at x 12 to 148 over the well, the well 80 px plus the bottom inset,
  Finish 160 x 56, Things on the left with a tabular count. Everything on the feed is HUD glass (`--scan-hud-glass`,
  rgb(4 22 32 / 0.88) with a 16 px blur). The camera is a `.fp-stage`, so it is Night in both themes.
- Finish is an outline in Text colour until the verdict is Ready, then fills sage with a circle-check and one soft
  haptic (`navigator.vibrate(10)` where there is one). Its label never changes, except today's Save now and End now?
  while `stopScan()` waits for a save, until 0009.
- Today's status line (`#status-text`, `writeStatus` and its 4 s hold) stays the one place event words are written.
  On the camera a sticky write shows as one toast at the camera's toast spot (12 px above the footprint panel) for as
  long as it holds; ordinary writes are state, which the coach and the pills now say, and are not shown.
- Ids that tests and other modules use stay on what replaces them: `#stop-scan-btn` is Finish, `#panel-toggle` is
  Things, `#scan-more-btn` is More, `#capture-btn` is the shutter, `#status-text` the event line. The shutter shows
  only when Auto photos is off in Developer tools (decision 6). `#camera-hud` carries `data-verdict` and
  `data-points` for tests.
- Frame heading moves to Settings > About > Developer tools as a row, Frame heading, whose value is today's bearing
  with its north (`bearingWithNorth`: 235° magnetic). The device compass and the address chip go from the camera with
  the panel (feature map: Cut), and with the chip the `?debug=geo` flag that showed its coordinates.
- ADR 0001: nothing new is stored or sent. The coach reads `QualitySnapshot` (`src/capture/quality-monitor.ts`), the
  verdict, the unread count, `StreamerStatus` (`src/capture/keyframes.ts`) and 0006's `FootprintTiles`. Things are
  `StoredDetection`s; a fallback is `WorldDetection.placement`. No new type of place or thing, no config, no
  connection.

## Before implementation

- The kit: `screens/A09*.html` to `A12*.html`, `assets/scan-ds.css` (`.cam-top`, `.coach`, `.fp-panel`, `.well`,
  `.finish`, `.ar*`, `.pill.glass`), `assets/scan-kit.js` (`Kit.ar` and its zone checks), `BUILDING.md` "A camera
  screen".
- `src/main.ts`: `setupStatusOverlay`, `updateVerdictUI`, `updateQualityOverlay`, the scanner callback in section 6,
  `kfStreamer.onStatus`, `stopScan` and `setStopText`, `wireScanMore`, `disableCaptureControls`,
  `setFrameHeadingNeedle`, `settleFirstWalk`.
- `src/ui/overlay.ts`, `src/ui/pin-geometry.ts`, `src/ui/status-line.ts`.
- `src/capture/footprint-tiles.ts`, `src/ui/fp/footprint.ts` (`FootprintView`, `footprintLegend`).

## Open questions & answers

- Q: The priority puts a gap (9) above Keep going (13), but A10 shows Keep going over a map with outlined tiles, and
  without walls (WebXR, 8th Wall) every edge of the seen floor is outlined, so the gap line would never leave. When is
  a gap named? A: Only in Review, as above. Sparse says the floor is filling in; Review says where the rest is. Decided
  here, 2026-12-15. OPEN for the owner.
- Q: "Now walk slowly along the walls" is both the third start line and the first progress line. How long does it
  stay? A: 5 s from the first pose, then the verdict line. Decided here, 2026-12-15.
- Q: A09b's loading state needs the camera on screen before the AR session starts, but today Home waits with Starting
  AR… on its button. A: The camera shows from the Scan a room tap, over Home, in its loading state, with no timer and
  no Sending pill. If AR doesn't start, it goes and Home shows why, as today (A32 is 0016). Decided here, 2026-12-15.
- Q: Where do today's event lines go (a capture's result, Server unreachable, Export failed)? The design cuts the
  status panel and says nothing of them. A: A toast at the camera's toast spot (`.toast.at-cam`), for the 4 s a sticky
  line holds. Their words change in 0009 and 0016. Decided here, 2026-12-15. OPEN for the owner.
- Q: What does a tap on Sending do before 0008's Sending sheet? A: Opens today's rail, which holds the Stream switch.
- Q: "Photos for 3D aren't reaching beta-red": when? A: When the streamer needs a sign-in, or a frame failed and none
  was sent for 10 s. Offline is its own pill and says nothing on the coach (the design's A11b2 shows Offline with It's
  a bit dark). Decided here, 2026-12-15. A server that gives no answer while the phone is online is Not sending after
  10 s, not Offline. Offline is the phone's own network. Only Not sending says which server to check. Changed
  2026-12-25.
- Q: The context label with no place (a phone with no server keeps scans without one). A: New room, with no "in".
  Decided here, 2026-12-15.
- Q: Today's export links (View in 3D, Download .glb) and the autosave line sat in the status panel. A: They move to
  the side panel's Export tab, where an export is started. Share > Download (0015) and the Room page (0011) replace
  them later.
- Q: The LIVE badge of the experimental live feed (`WEBRTC_LIVE_ENABLED`)? A: A glass pill in the top row while it
  streams, tap to stop, as today.
- Q: Long walk "after 8 minutes": of walking or since the tap? A: Of the Recording timer.
- Q: Section 5 says Tracking slipped comes "once, after a recovery". Is a frame shift with tracking still normal (a
  relocalization) a recovery? The old HUD said "Tracking was interrupted: parts may be shifted" for it. A: Yes. Both a
  loss that ends and a frame shift owe the line, and one within 8 s of the other is the same slip. Decided here,
  2026-12-15.
- Q: Zooming the floor map (A10b). A: Two fingers zoom the map and not the page (0012). It goes on drawing the walk while
  zoomed. The map is fitted to the sheet again as the walk grows, so a zoomed map shifts a little then.
- Q: New tiles fade in over 150 ms. A: Not built. The panel's drawing is made whole every 500 ms, so every tile would
  fade each time; a fade needs the view to keep its tiles from one draw to the next. OPEN for the owner.
- Q: The redraw "only when the grid changed" (Risks)? A: Your arrow moves every frame, so the panel is drawn every
  500 ms while the walk runs, as section 5's footprint asks.
- Q: Taps on dots and pills ("Taps test dots and pills before anything behind them")? A: They open the dot card, which
  is 0008's. Until then the marks layer takes no taps.
- Q: The scanner's startup budget held the camera to 25% of the screen painted over. The design's camera (top row,
  coach plate, footprint panel and well) measures 34% at 375 x 812 with a two-line coach line. A: The spec now holds
  the camera to its own parts (nothing else paints over the feed) and a 36% ceiling. OPEN for the owner.
- Q: How long does the mirrors line stay? A: One hold, then not for a minute (`COACH_MIRRORS_EVERY_MS`). The sign for it
  (`LUMI_REFL` in `src/capture/quality-monitor.ts`) is only how much light and dark a photo has in it. Two walks of an
  office on 2026-12-15 set it off on 115 of 155 photos and the line covered the progress lines for 46% of the second
  walk. The sign itself is as `main` has it: it also keeps a photo that couldn't be named from being tried again and
  puts "Review reflective surfaces" in the summary. Making it mean mirrors is OPEN.
- Q: How long does "Your server is catching up" stay? A: As the mirrors line: one hold, then not for a minute
  (`COACH_CATCHING_UP_EVERY_MS`). A server that reads photos slower than the walk takes them stays behind to the end. On
  the second of those walks the line was up for 36% of the time, over the gaps and the progress lines. The owner's
  decision, 2026-12-16.
- Q: Frame heading is known only during the walk that committed the origin, and Settings can't be opened during a
  walk: the design's More (A14) has no Settings row. Where is the row read? A: Nowhere yet, so DEVICE_TESTING's O13
  can't be run. Keeping the bearing with the place, or a Developer tools row in More, would let it. OPEN for the
  owner.
- Q: The browser spec needs states the mock engine never reaches (Ready, a dark room) and things it never finds. A: Two
  test hooks under `?mock=` only, beside the two the page had: `holdCamera` and `placeThings`. A third,
  `qualitySummary`, lets the re-anchor spec see a frame shift counted: the coach says it once, and on the mock's walk
  the gap and mirror lines outrank it.

## Files impacted

- New: `src/capture/coach.ts` (the line, its pace, the Sending pill's state), `src/ui/fp/camera-copy.ts`,
  `src/ui/fp/camera.ts` (the HUD: top row, coach, panel, well, map sheet, event toast), `src/ui/ar-marks.ts` (the
  names' layout: zones, three names, shrink, bubbles), `tests/unit/node/footprint_camera.test.ts`,
  `tests/mock-footprint-camera.spec.ts`.
- Changed: `index.html` (the HUD panel and the scan bar go; the export links and autosave line move to the side
  panel's footer), `src/main.ts`, `src/ui/overlay.ts`, `src/ui/fp/settings.ts`, `settings-screen.ts` and
  `settings-copy.ts` (Frame heading), `src/ui/help-page.ts` (Things and Finish), `src/shared/debug-flags.ts`,
  `src/capture/quality-monitor.ts` (`motionHintText` goes), `public/styles/app.css`, `package.json`
  (`test:footprint`), the tests that pinned the old HUD, `README.md`, `docs/testing/DEVICE_TESTING.md`, this wave's
  README.

## Schema required

None.

## Definition of Done

- [x] The camera draws A09, A09b, A10, A10b, A11 (each coach state) and A12 from a live walk, with the kit's layout.
- [x] One function picks the coach line, in section 5's order and pace.
- [x] The footprint fills from the walk and pauses on a blocking line; the map sheet opens over the running camera.
- [x] Names follow the rule: three, nearest the centre, shrink after 3 s, question mark when unsure, hollow at the
  fallback, bubbles, zones.
- [x] Today's status panel, verdict chip, coverage bar, compass and five-button bar are gone; Frame heading is in
  Developer tools.
- [x] Run on the Fold7 (the wave's rule for 0007 to 0010). Done on 2026-12-15 with no server set: the camera and the
  walk start and the screen matches the design. A walk of an office the same day with a server: 2 min 12 s, 92 photos
  for 3D, 10 photos to name things from, 61 things, the tiles, the coach line and the names drawn and no page error. It
  found three faults, all fixed. "Capturing…" came as a toast for every photo the app took by itself; now only the
  shutter's does. "Low light" and "Reflective surface" came as toasts too, though the coach line says them. And
  "Capture failed" came when a photo was asked for while another was on its way; it now waits its turn
  (`captureWhenFree`). A second walk that evening (2 min 26 s, 63 photos for 3D, 36 things) had no toast, no failed
  capture and no page error. At each of its photos a name was drawn only for a thing in the camera's view. It found the
  mirrors line up for 46% of the walk, which is paced now and not yet run on a phone.

## Tests

- [x] Unit (`tests/unit/node/footprint_camera.test.ts`): each coach line's condition and its rank against the next;
  the first 5 s; the 4 s pace and blocking's exception; the gap rule; the Sending pill's states; the timer's words;
  the names' layout (three, order, shrink, unsure, hollow, bubbles, zones); the HUD's words against the design.
- [x] Browser (`tests/mock-footprint-camera.spec.ts`): a mock walk at 411 x 960 shows the HUD, the footprint fills,
  Finish fills at Ready, the map sheet opens and closes with Back, names show and shrink; screenshots of each state.
- [x] The specs and unit tests that pinned the old HUD, changed to the new one.
- [x] `npm run verify`.

```
npx tsc --noEmit -p .
npm run typecheck:tests
npm run test:footprint
node --experimental-strip-types --no-warnings --test tests/unit/node/*.test.ts
VITE_URL=https://localhost:5193 npx playwright test --project=chromium-mock mock-footprint-camera
```

## Acceptance Criteria

- [x] Given a mock walk that reaches Ready, the coach says Looks complete. Finish when you're ready. and Finish is
  filled with its circle-check.
- [x] Given a too-dark frame, the coach says Too dark to scan. Turn on a light. at once, with the moon, and the map
  reads Paused while the timer keeps running and Finish works.
- [x] Given 80 things, at most three names show and no name or dot sits in the top 150 px, the bottom 200 px or
  over the map.

## Risks / potential issues

- **Risk:** About 25 specs and unit tests read the old HUD's ids. **Mitigation:** the ids that keep a role stay on
  their replacement, and the rest are changed in this ticket.
- **Risk:** The tile thresholds and the gap rule are untested on a phone. **Mitigation:** the Fold7 run before the
  ticket is marked done (0006's thresholds wait on it too).
- **Risk:** Redrawing the panel's SVG each tick costs time on a slow phone. **Mitigation:** at most every 500 ms,
  and only when the grid changed.

## Subtasks

1. [x] This ticket.
2. [x] The coach selector and its tests.
3. [x] The HUD module, its styles and its tests.
4. [x] The names' layout and the overlay.
5. [x] Wiring in `src/main.ts`; the old HUD out; Frame heading to Developer tools.
6. [x] The old HUD's tests changed; the browser spec; `verify`.
7. [x] The Fold7 run.
