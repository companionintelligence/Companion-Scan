> **Type:** Frontend
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design: A16 (with A16a and A16b1 to A16b5), A25 (with A25b1 to A25b3 and A25c1 to A25c3) and
> A11c2 (the coach plate in marks mode), section 5's Coach plate, Glass card, Bottom sheet, Text field and Pill. The
> kit's screens (`screens/A16*.html`, `A25*.html`) are the reference markup.
> **Dependencies:** 0007, 0009

## Goal

Lining up a walk with its place reads as the design draws it: two marks left on the floor as a walk begins in a place
that has none. A later walk begins by finding them again. Today's "Project alignment" card, with its Ground, Landmark,
Heading and Check steps and its "Set this project's world frame" words, goes. So do the re-anchor banner's "Tracking
was interrupted" and "Re-anchor here" words: a frame shift asks in a sheet. Check it lines up answers in a card.

## Non-goals

- Do not change how a walk is recorded, processed or built, or how a place's frame is made, checked or replaced (the
  wave's rule). The marks are today's calibration (`runProjectCalibration`, `src/ar/project-calibration.ts`): the
  same ground gate, taps, reference photos, commit, tolerances and frame writes, in the same order
  (`calibrateScan()` before `reanchor.arm()`, `src/main.ts`). The re-anchor flow (`src/ar/reanchor-flow.ts`) keeps
  its phases and choices.
- Do not build Line up by hand (A26) or the Not lined up badge's page (0011, 0012).
- Do not save the room's footprint (0009's open question).

## Pinned conventions

- Words on screen are the design's, word for word, in `src/ui/fp/marks-copy.ts`: A16's and A25's copy lists. The
  numbers in them follow the measurement: "That's 1.8 m from mark 1." is the separation to one decimal, "That spot is
  3.2 m away." the hit's distance, "Your tap landed 6 cm from mark 1." the closure's distance (`checkAnswer`, whole
  centimetres under a metre and metres to one place from there). "3 m or more" follows `RECOMMENDED_BASELINE_M`. "Kitchen in Home" is the coach's
  context line ("New room in Home" until Finish names the room, 0007). "Home" is the place's name.
- **The offer (A16)**: a walk in a place with no marks (no `spatialFrame`) opens on a glass card under the top bar,
  in place of the coach plate: the context line, "Line up the rooms in Home?", "Leave two marks now and later rooms
  line up with this one.", Leave marks (primary, map-pin) and Not now. Not now is today's Continue uncalibrated: the
  coach starts at once and the offer comes back on the next walk. Not now and Skip lining up write the status line
  only, with no toast. `runProjectCalibration`'s `offerMarks` option asks for the offer; `calibrateScan()` passes it,
  and a caller without it starts in marks mode. A walk with no place (Home (new), 0009) has no offer,
  as today's calibration needs a place.
- **Marks mode (A16a to A16b5)**: the coach plate carries the step ("Mark 1 of 2"), the sentence and a hint line (the
  kit's 15/21 Muted `.coach-hint`). A 48 px sage ring sits on the floor under the centre of the view. The footprint
  panel and the well hide. Cancel fills the well's place, full width; it goes back to the offer, with nothing kept.
  A card at the foot (glass, over where the well was) asks what each step needs:
  - Mark 1 of 2: "Tap the floor at the foot of something that won't move." Hint: "A door frame you pass from other
    rooms works well."
  - After the tap (today's landmark placed): "Mark 1 set. Name it so you can find it again.", a text field
    (placeholder "Door frame by the hall", today's label input, 60 characters) and Next (today's Confirm landmark). The
    photo is taken at the tap, before the name is typed. An
    empty name saves as "Mark 1".
  - Mark 2 of 2: "Walk 3 m or more, about four steps, then tap a second spot." After the tap, as mark 1, with Next
    (`#project-calibration-named`). A name is read at its Next.
  - Too close (under `MIN_POINT_SEPARATION_M` or the stage's own limit): "That's 1.8 m from mark 1. Walk a bit
    further." Hint: "3 m or more works best." The distance is rounded down, so a pair just under the minimum never
    reads as the minimum ("0.9 m", not "1.0 m").
  - Out of reach (today's refusal of a far tap): "That spot is 3.2 m away. Move closer and tap again."
  - Done (today's review): "Both marks are set. Later rooms in Home line up with them.", Start the walk (today's Use
    this alignment) and Add a third mark (today's check point). Leaving marks, the check step never opens by itself:
    Add a third mark opens it.
  - Third mark (today's check stage): "Mark 3 (optional)" and "It helps later rooms check they line up.", then as
    mark 2.
  - No floor after 20 s (today's `GROUND_WAIT_TIMEOUT_MS`): "The floor isn't found yet. Point the phone at the floor
    or set the mark anyway." with Set the mark anyway (today's Place anchor without floor check).
- **A later room (A25)**: no offer. The coach plate reads "Kitchen in Home" and "Find the marks first." and waits. A
  glass card under it shows the mark's reference photo (96 px, today's stored photo) and "Find mark 1: Door frame by
  the hall. Tap the floor at its foot." (the stored label; "Find mark 1. Tap the floor at its foot." with none), then
  Skip lining up and "Skipped rooms save as Not lined up. You can line them up by hand later." The footprint panel and
  the well stay.
  - After mark 1: "Mark 1 found. Now find mark 2: Corner of the hall cupboard." The tap is enough; there is no Next.
  - The tap on the last mark checks the marks; there is no Start the walk between. Both found and matching: a success pill "Lined up with Home" with circle-check for 4 s, then the coach "Now walk
    slowly along the walls." Matching is `linedUpWithStoredMarks` (`src/ar/alignment-status.ts`): verified, or two marks
    inside the spacing tolerance, since two marks are never verified. A floor-check bypass, a mismatch kept or a fit
    the check could not rely on is not lined up, and says so on the status line as today.
  - Mismatch: "These marks don't match last time's. Check you tapped the same spots.", the two reference photos with
    their names, Try again (today's Re-place points) and Skip lining up.
- **The frame-shift sheet (A25c1)**: today's interruption prompt is a 0002 sheet: "Your phone lost its place for a
  moment", "Parts after this may be shifted. Nothing is added until you choose.", Keep going and "Save this part, then
  line up again" (today's Re-anchor here). Recording stays held while it is open, as today.
- **After a tracking loss** (today's re-anchor tap step): the card reads "Find mark 1 again so the rest of the walk
  lines up."
- **Check it lines up (A25c2, A25c3)**: More's row (0008) starts today's drift check. The card asks "Tap the floor at
  mark 1 again." Its answer: "Your tap landed 6 cm from mark 1. It's lined up." inside the check's own limits, or "Your
  tap landed 42 cm from mark 1. Parts of this walk have shifted." with "Save this part, then line up again" and Keep
  going. The verdict is today's (`FrameClosureRecord.exceeded`, `src/ar/closure.ts`); the design's 15 cm is not applied.
- Today's other controls stay where today's flow shows them, as the card's text buttons in today's words: Replace the
  reference, Improve the reference, Keep the reference, Wrong place, the one-point fallback, Adjust a point and Skip
  heading. The design draws none of them (see Open questions).
- Every element id the flow and its tests read stays (`#project-calibration`, `#project-calibration-skip`,
  `#project-calibration-confirm`, `#project-calibration-commit` and the rest, `#reanchor-banner`).
- ADR 0001: no new type, field, config or connection. A mark is a `CalibrationReferencePhoto` and a point of the
  place's `ProjectSpatialFrame`, as today.

## Before implementation

- The kit: `screens/A16*.html`, `A25*.html`, `assets/scan-ds.css` (`.coach`, `.coach-hint`, `.glass`, `.sheet`,
  `.field`, `.pill`).
- `src/ar/project-calibration.ts` (the card, its stages and `renderStage`), `src/ar/constellation-copy.ts`,
  `src/world/baseline-guidance.ts`, `src/ar/calibration-commit.ts` (`mismatchCopy`), `src/ar/alignment-status.ts`.
- `src/ar/reanchor-flow.ts`, `src/ar/reanchor-banner.ts`, `src/ar/reanchor-copy.ts`.
- `src/ui/fp/camera.ts` (the coach plate, its hint, `setAdding`'s mode), `src/main.ts` (`calibrateScan`).

## Open questions & answers

- Q: The design draws no Replace, Improve or Keep the reference, Wrong place, one-point fallback, Adjust a point or
  Skip heading. A: They stay as the card's text buttons in today's words, so no way of making or replacing a frame is
  lost (the wave's rule). Replace's question (wave 08c) takes the card's place under the plate, in its own words and
  buttons. OPEN for the owner.
- Q: "The first room never gets it: it's walked before the place exists." A place made with New place exists before
  its first walk. A: The offer shows on any walk in a place with no marks; a walk with no place has none. OPEN for the
  owner.
- Q: Out of reach today takes the same spot on a second tap. A: It still does; the design's line is the first
  refusal's. Decided here, 2026-12-15.
- Q: The design has no place for today's readouts: the separation and its estimate, the fit's lines, the floor and
  tracking diagnostics. A: The separation and fit readouts stay in small type under the card, except on the mismatch,
  which shows the sentence and the photos alone. A later room hides the floor and tracking lines and the name field. OPEN
  for the owner.
- Q: "Lined up with Home" was to follow a verified commit, and two marks are never verified (`src/world/frame-fit.ts`).
  A: The pill follows `linedUpWithStoredMarks`: verified, or two marks matched inside the spacing tolerance. Decided
  here, 2026-12-15.
- Q: The mismatch sentence ("Measured 40 cm further apart than the recorded pair...") and the closure's figures are
  not in the design. A: Both go from the card. The gap is in the small readout under Adjust a point and the closure's
  figures are in its record and the probe line. Decided here, 2026-12-15.
- Q: Words the design does not have. A: Ours, in its voice: picking a mark up ("Mark 1 selected. Tap where it should
  go."), the last mark found ("Mark 2 found."), mark 2 in the check ("Tap the floor at mark 2 again." with "It's about
  3.0 m from mark 1. Skip it to check mark 1 alone: the turn is then not measured."), the re-anchor's saving lines
  ("Saving this part…"), a disturbed placement ("Your phone lost its place for a moment. Tap mark 1 again.", "That
  took over 90 seconds. Tap mark 1 again.") and two marks at different heights ("That mark measured 30 cm above mark
  1. One of the two is probably not on the floor."). OPEN for the owner.
- Q: A later room's mark 1: the design goes from the tap straight to "Mark 1 found." A: So does the card. Next stood
  there until a Fold7 run on 2026-12-15: after the tap the card still read "Find mark 1" and a second tap only picked the
  mark up, ten taps went by and the walk was saved as not lined up. Next shows there only while the map is not steady.
- Q: After mark 2 the design goes straight to "Lined up with Home". Ours said "Mark 2 found." and waited for Start the
  walk and on the Fold7 a mark 2 that did not match read "Not the stored distance yet. 2.19 m apart. Stored pair: 1.83 m.
  Estimate: two scans would place a spot 5 m away up to about 32.9 cm apart (95 of 100 times)." A: As the design. The tap
  on the last mark checks the marks: the walk is lined up and starts, or the card says "These marks don't match last
  time's. Check you tapped the same spots." with both photos. A wrong tap is put right with Try again. The owner's
  decision, 2026-12-16.
- Q: When does a later room still show Start the walk? A: When there is something to read or wait for first: a mark
  measured above or below the other, a map that is not steady yet, marks under 1 m apart, a third mark skipped or in a
  place it can't be used and Adjust a point, where marks are moved one at a time with the figures on the card. Decided
  here, 2026-12-16.
- Q: When is mark 1 photographed? A: At its tap, as mark 2 is. It was at Next, after the name: on the Fold7 the phone had
  been lowered to type for 18 s, the photo did not show the mark and Start the walk asked for it again in old words ("Point
  A is not in the camera view."). Those lines now say "Mark 1 isn't in view. Point the phone at it, then tap Start the
  walk again." and "The camera gave no photo of mark 1." (ours). Decided here, 2026-12-15.
- Q: Cancel on mark 3 loses marks 1 and 2 as well. A: As the design says, every Cancel goes back to the offer with
  nothing kept. OPEN: whether Cancel on mark 3 should drop mark 3 only.
- Q: A mark picked up and moved: is it named again? A: No. It keeps the name its Next gave it, and the card stays where
  it was (the done card, or mark 3's step). A mark taken away (Try again, a frame shift before the commit, Cancel) is
  asked for again with its Next. Decided here, 2026-12-15.
- Q: A place whose frame is one point has no second mark to find. A: Its walk is offered the marks like a place with
  none (before wave 29 its card asked it to walk 3 m or more, as a first visit). Decided here, 2026-12-15.
- Q: The first run on the Fold7 (2026-12-15) stopped at mark 1: "When i tap nothing happens". A: Two faults. The page
  listed a touch that had already ended, on the bare page, so each tap counted as two fingers and was dropped. The
  canvas now counts its own fingers alone (`oneFinger` in `src/ar/canvas-taps.ts`), for the marks, Add tag, the
  re-anchor and the probe log. What left that touch behind is not known. And a tap before the floor is found got no
  answer until the 20 s card. It now says "The floor isn't found yet. Move the phone slowly from side to side."; before
  tracking starts, its second sentence alone; while tracking is lost, the words the camera already has for that. The
  sentences are the design's, their pairing is ours. OPEN for the owner.
- Q: A25b3's note says the footprint waits for the marks. A: Not built: the footprint panel draws as today while the
  card is open. OPEN for the owner.

## Files impacted

- New: `src/ui/fp/marks-copy.ts`, `tests/unit/node/footprint_marks.test.ts`, `tests/mock-footprint-marks.spec.ts`.
  The card's markup stays in `src/ar/project-calibration.ts` and the sheet's in `src/ar/reanchor-banner.ts`, beside
  the code that drives them.
- Changed: `src/ar/project-calibration.ts` (markup and words), `src/ar/reanchor-banner.ts` (the sheet and the card),
  `src/ar/reanchor-copy.ts`, `src/ar/reanchor-flow.ts`, `src/ar/alignment-status.ts`, `src/ar/tracking-quality.ts`
  (a disturbed placement's words), `src/ar/replace-reference.ts` (the question in the card's place),
  `src/ar/return-visit-aids.ts` (no photo panel over the card), `src/ui/fp/camera.ts` (marks mode), `src/main.ts`,
  `public/styles/app.css`, `package.json` (`test:footprint`), the specs and unit tests that pin the card's and the
  banner's words, `docs/testing/DEVICE_TESTING.md` (the A-origin rows and Procedures 2 and 3), wave 12's
  ticket 0001 (two quoted labels), `docs/operations/AR_DEVICE_SUPPORT.md`, this wave's README.

## Schema required

None.

## Definition of Done

- [x] A walk in a place with no marks opens on the offer; Leave marks runs the marks with the design's words, ring,
  naming and Cancel; Not now goes straight to the walk.
- [x] A later walk finds the marks with their photos. It says Lined up with Home or the mismatch, with Skip lining up.
- [x] The frame-shift sheet and Check it lines up's card replace the banner's words.
- [x] Today's card and banner words are gone; the tests that pinned them change with them.
- [x] Run on the Fold7 (the wave's rule for 0007 to 0010). Done on 2026-12-15. The first try stopped at mark 1 on
  the two faults above. The second left two marks 1.83 m apart, named "Cupboard" and "Door frame", with both photos and
  saved the walk in the place's frame. The next walk was not lined up (mark 1's Next, above). With that fixed a later walk
  said "Lined up with Home" and was saved in the same frame: 1.86 m between the marks, 4 cm off where 17 cm is allowed. It
  took three tries at mark 2 (36 cm, 29 cm and 34 cm off) and 1 min 33 s from the start of the walk. The mismatch screen
  was seen on 2026-12-16 in a second home: a wrong spot for mark 2 brought it up with both photos and after Try again
  the walk was lined up, 6 cm off. The frame-shift sheet has not been seen on the phone.

## Tests

- [x] Unit (`tests/unit/node/footprint_marks.test.ts`): the words against the design; the numbers in them; which step
  says what; the offer's rule.
- [x] Browser (`tests/mock-footprint-marks.spec.ts`) at 411 x 960: the offer, Not now, mark 1 and its name, too
  close, done, a later walk lined up, a mismatch, the frame-shift sheet; screenshots of each state.
- [x] Unit: a tap with a touch left over elsewhere on the page (`wp-capture-core-ui-plumbing.test.ts`); a tap before the
  floor is found and while tracking is lost (`wp-calibration-modal.test.ts`); mark 1's photo at its tap with the phone
  lowered afterwards and a later room going from the tap on mark 1 to mark 2 (`wp-return-visit-aids.test.ts`).
- [x] The specs that drive the card (`mock-two-point-calibration`, `mock-reanchor`, `mock-frame-generation`,
  `mock-offline-queue`) and the unit tests that read its words, changed.
- [x] `npm run verify`.

## Acceptance Criteria

- [x] Given a place with no marks, a walk opens on "Line up the rooms in Home?"; Leave marks, two taps 3 m apart and
  Start the walk save the place's frame as today.
- [x] Given a place with marks, a walk opens on "Find the marks first." with mark 1's photo; tapping both spots says
  "Lined up with Home".
- [x] Given a frame shift mid-walk, the sheet asks and recording waits until Keep going or Save this part.

## Risks / potential issues

- **Risk:** about 60 browser tests drive the card by its words. **Mitigation:** the ids stay; the words move to one
  copy file the tests import.
- **Risk:** a card under the coach could cover the footprint or the well (A25's build note). **Mitigation:** the spec
  measures it at 411 x 960.

## Subtasks

1. [x] This ticket.
2. [x] The words and their tests.
3. [x] The offer and marks mode (A16).
4. [x] A later room (A25) and the lined-up pill.
5. [x] The frame-shift sheet and Check it lines up's card.
6. [x] The old tests changed; the browser spec; `verify`.
7. [x] The Fold7 run.
