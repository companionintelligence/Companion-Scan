> **Type:** Frontend
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design, section 5 "The footprint", the canonical Living room (section 7's intro) and the
> screens that draw it: A07, A10, A15, A18 and A21. The design kit's `footprint.js` is the reference drawing.
> **Dependencies:** 0001, 0002

## Goal

Build the footprint once. A model fills half-metre tiles from a live walk. A drawing shows any footprint at every
size the design uses (the 136 px camera panel, the Finish hero, the Room page plan, row thumbnails and Home's place
plan) in each of its states. The screens that show it (0004, 0007, 0009, 0011, 0012) then only place it.

## Non-goals

- Do not put the footprint on any screen. The camera panel is 0007, the Finish hero 0009, the Room page 0011, Plan
  0012 and Home's place plan 0004. This ticket builds the module, its styles and its tests.
- Do not let the footprint decide anything. The verdict stays today's: the scan summary's status, read as
  `updateVerdictUI` reads it in `src/main.ts`. The coverage score and missing areas of
  `src/capture/quality-monitor.ts` stay as they are. The model only reads what the walk already records.
- Do not change how a walk is recorded: no new listener on the AR provider, no change to `PointCloud`, the pose
  history, the keyframes or the uploads.
- Do not draw the tiles in the 3D view (at 25%, 0012) or the spot stepper's tiles (A27, 0014).
- Do not print a room size from the tiles (decision 5). The scale bar is a 1 m reference, not a measurement.

## Pinned conventions

- Words are the design's, word for word: Paused; 1 m; N; the legend "Filled: seen.", "Small square: seen a
  little.", "Outline: not seen yet." and "Up is the way you faced when you started."; the screen-reader name "Floor
  map. Mostly seen. Some floor to your left isn't covered yet." with its parts "Looks complete.", "Partly seen.",
  "Some floor ahead isn't covered yet." and "Some floor behind you isn't covered yet." as the kit writes them; "Plan
  of Living room." for a finished room and "Plan of Home: Living room, Kitchen and Hall." for a place. On Finish the
  room's name follows the Room name field, and it is "Plan of this room." while that is empty (`footprint_finish.test.ts`).
- The grid is 50 cm (`FOOTPRINT_TILE_M`), laid in the walk's own frame. Its origin is where the phone stood as the
  walk began and up is the way the phone faced then, flattened onto the floor (a phone held flat faces the way the
  top of its screen points). The map never turns. Only the arrow does.
- A tile is seen when it was in the camera's view within 4 m (`FOOTPRINT_VIEW_MAX_M`) for 2 s or more in all
  (`FOOTPRINT_SEEN_SECONDS`) with surface points over it (`FOOTPRINT_SEEN_MIN_POINTS`). It is seen a little when it
  was in view but is under those thresholds. It is not seen yet (an outline) when it is a hole inside the seen floor,
  an open edge of it with no wall between or the floor under you. Where a wall closes an edge nothing is drawn.
  The thresholds are named constants, a starting point to tune on the Fold7 and an iPhone (design, work beyond the
  screens).
- In view means the tile's centre on the floor plane lies inside the camera's frustum and within 4 m of the camera.
  The floor plane is the point cloud's ground estimate once it is locked and not a fallback (`footprintFloorY`).
  Without one nothing is in view yet. Only the path, the arrow and the floor around you draw.
- ADR 0001, reused and not copied: the camera is `RayCamera` (`src/ar/ground-gate.ts`: pose, `fovYDeg`, `aspect`,
  the convention `floorRayPoint` already uses), the floor is `GroundReading` from `PointCloud.groundEstimate()`
  (`src/scene/pointcloud.ts`), the surface points are the ones `PointCloud.add()` returns as inserted, a pose is
  `Pose` (`src/ar/provider.ts`) and rotations go through `rotateVectorByQuat` and `conjugateQuat`
  (`src/shared/pose-math.ts`). Walls are plan segments in the session's x and z, the shape `segmentOfOutline`
  (`src/viewer/schematic-map.ts`) makes from a vertical `NativePlane`. A thing on the drawing (`FootprintThing`) is a
  view of a `WorldDetection` (its name, its spot on the floor, its size and whether the AI is sure) that the screen
  builds, not a new kind of thing. No new type of place or thing, no config, no connection.
- The drawing is SVG built from numbers. Colours are classes (`fp-seen`, `fp-little`, `fp-unseen`, `fp-casing`,
  `fp-trail`, `fp-wedge`, `fp-you`, `fp-dot`, `fp-dot-ring`, `fp-plate`, `fp-name`, `fp-room`, `fp-scale`,
  `fp-scale-t`, `fp-dash`, `fp-wall`, `fp-wall-end`, `fp-compass-*`, `fp-paused-*`, `fp-emptydot`) styled in
  `public/styles/app.css` under `.page-scan .fp-footprint-svg`, so the theme and `.fp-stage` colour them. Text a
  caller hands in is a text node. Nothing is parsed as markup.
- The geometry is the kit's `footprint.js`, ported line for line: tile gutters and corners by tile size, dot sizes,
  the 2 px trail on a casing, the 60 degree wedge at 30% clipped to the room, the arrow, the 1 m bar, the Paused
  plate, the dashed outline of a room not lined up, walls, the compass, the place plan and the empty plan of dots.
  Its presets are `panel` (136 x 136), `map`, `hero` (x 200), `plan` (x 240), `art` (22 px tiles) and `thumb` (48 x 48).
- Names: up to 8, biggest and surest first (a thing the AI isn't sure of is never named), never overlapping each
  other, a dot, you or the scale bar. One that can't fit is left out. Names are lower case on the camera and the
  Finish hero (as the AR pills write them) and Title case on plans.
- Text is measured by the canvas once Manrope has loaded, as the kit measures it. Before that and in Node it comes
  from a table of Manrope 600's advance widths (`src/ui/fp/text-width.ts`).
- The screen-reader name is the drawing's `aria-label` (role `img`), never a live region. A live map
  (`FootprintView`) keeps the name it has until 10 s have passed (`FOOTPRINT_LABEL_INTERVAL_MS`). "Looks complete."
  comes from the verdict the caller passes in (`verdictReady`, or the ready state), never from the tiles.

## Before implementation

- The kit: `mockups/assets/footprint.js` (rooms, presets, the drawing), `scan-ds.css` lines 635 to 676 (the
  classes and the legend glyphs), `BUILDING.md` "Plans and footprints" and the sheets `_kit-footprint-1` to `-4`.
- `src/scene/pointcloud.ts` (`add`, `groundEstimate`), `src/ar/ground-gate.ts` (`RayCamera`, `floorRayPoint`,
  `floorFitIsReliable`), `src/shared/pose-math.ts`, `src/capture/quality-monitor.ts` (what the verdict reads, so
  nothing here touches it), the scanner callback in `src/main.ts` (`scanner.start`, where points and poses arrive).
- `src/ui/fp/room-art.ts` (A01's still Living room from 0003) and `src/ui/fp/dom.ts`.

## Open questions & answers

- Q: Are 4 m, 2 s and one surface point the right thresholds? A: They are the design's starting point. The design
  asks for them to be tuned on the Fold7 and an iPhone so the picture agrees with the verdict. That needs the camera
  panel (0007) on a phone. OPEN until then.
- Q: "Surface points over it" with no count: how many? A: One point over the tile, from 15 cm under the floor up
  (`FOOTPRINT_POINT_BELOW_FLOOR_M`). A higher count would bring back the raw feature counts the design rules out
  (plain carpet has few). Decided here, 2026-12-14; tune with the rest.
- Q: Where do walls come from during a walk? A: Only native AR has them (vertical planes from ARCore and ARKit).
  The model takes wall segments (`setWalls`) and closes the edges they cross. On WebXR and 8th Wall there are none,
  so every edge of the seen floor stays outlined. Wiring the planes in is 0007's. Decided here, 2026-12-14.
- Q: The kit also outlines the tiles around you. Keep it? A: Yes. The floor under you is floor. It also keeps the
  drawing the same as the mockups. Decided here, 2026-12-14.
- Q: "Mostly seen" and "Partly seen" come from the share of tiles seen. Does that read as a verdict? A: No. "Looks
  complete." is said only when the verdict is Ready. The share only describes the picture: over 60% of the grid's
  tiles (the kit's number and the kit's denominator) is Mostly seen. With a verdict of Ready the gap is not named.
  When the pose can't be trusted for a direction (8th Wall, `directionTrusted: false`) the name leaves the direction
  out, as the coach does. Decided here, 2026-12-14.
- Q: Paused: the design says tiles at 50%; the kit's paused panel keeps the tiles at full strength and fades only
  the path and the dots. A: The design's words: tiles, path and dots at 50%. This is the one drawing that differs
  from the kit. Decided here, 2026-12-14.
- Q: The design's things are "6 px sage dots with a 2 px Night ring"; the kit draws a Night dot about 7 px with a
  1.5 px ring in the tile colour. Its brief says so too. A: The kit, so the drawings match the mockups. The owner
  chose it on 2026-12-14 and the design's words now describe the kit's dot (decision 26).
- Q: Which names do the hero and the plan show? A: By the design's rule: the 4 biggest on the hero ("names on the
  biggest things") and up to 8 on plans, biggest and surest first. The mockups hand-pick theirs (A15: tv, lamp, rug,
  cabinet; A18 and A21: TV, Desk, Lamp, Rug, Cabinet), so a screen that wants them passes the ids. The rule picks
  the desk over the lamp on the hero. The owner chose the rule on 2026-12-14 (the design's decision 27).
- Q: The panel fits "5 to 7 m across and then follows you". A: Tiles are never bigger than 10 across the panel
  (12 px). A walk wider than 14 tiles (7 m) is cropped to the 14 around you. At 14 tiles the 1 m bar's row leaves
  7.4 px tiles. Decided here, 2026-12-14.
- Q: New tiles fade in over 150 ms (design, motion). A: Not here. The drawing is redrawn whole each time, so the fade
  needs the previous tiles; 0007 owns the live redraw and adds it there.
- Q: Can A01's art be the renderer at the `art` preset? A: Yes. See Notes.
- Q: Should `src/ui/fp/index.ts` export the footprint? A: Not in this ticket. Screens import
  `src/ui/fp/footprint.ts` directly. The barrel is left alone while 0004 and 0005 change it.

## Files impacted

- New: `src/capture/footprint-tiles.ts` (the walk frame, the tile model, the outline rules and the gap direction),
  `src/ui/fp/footprint.ts` (the drawing, presets, place plan, empty plan, legend, screen-reader name and its 10 s
  refresh), `src/ui/fp/footprint-rooms.ts` (the design's canonical rooms, Home's layout and the scripted walk the
  mockups draw), `src/ui/fp/text-width.ts` (Manrope 600's widths), `tests/unit/node/footprint_drawing.test.ts`,
  `tests/mock-footprint-drawing.spec.ts`.
- Changed: `public/styles/app.css` (the footprint's classes in their own section, the A01-only rules folded in),
  `src/ui/fp/room-art.ts` (now the renderer), `package.json` (`test:footprint`), this wave's README.

## Schema required

None.

## Definition of Done

- [x] The model turns poses, a floor and points into seen, seen a little and not seen yet by the rules above, in the
  walk's frame.
- [x] The drawing draws every size and state the design lists: live, paused, ready, finished, not lined up and,
  for no true size, nothing (the caller shows a photo).
- [x] Each kit sheet's drawing, redrawn by the module, matches the mockups (see Notes).
- [x] The screen-reader name follows the rules and is refreshed at most every 10 s.
- [ ] The thresholds tuned on the Fold7 and an iPhone. Needs 0007.

## Tests

- [x] Unit (`tests/unit/node/footprint_drawing.test.ts`, 27 tests): the walk frame; each tile rule and threshold;
  walls closing an edge; holes; the gap direction and its two-tile minimum; the drawing's sizes per preset and the
  panel's crop; each state; the label rules (count, order, unsure things, no overlap, inside the frame); the
  screen-reader sentence and its 10 s refresh; the legend words; no caller text parsed as markup.
- [x] Browser (`tests/mock-footprint-drawing.spec.ts`): each preset and state, the place plan and the empty plan,
  dark and light, at 411 x 960, with a screenshot of the page and of each part.
- [x] `npm run verify`.

```
npx tsc --noEmit
npm run typecheck:tests
npm run test:footprint
VITE_URL=https://localhost:5195 npx playwright test --project=chromium-mock mock-footprint-drawing
```

## Acceptance Criteria

- [x] Given the canonical walk at 0.5, the 136 px panel matches A10's panel: tiles, path, wedge, arrow, dots and
  the 1 m bar.
- [x] Given the finished Living room, the hero, the plan and the thumbnail match A15, A18 and A07's rows. The
  place plan matches A07's plan.
- [x] Given a walk whose tiles to the left are outlined, the name says "Some floor to your left isn't covered yet."

## Risks / potential issues

- **Risk:** The view test uses the tile's centre, so a tile at the frame's edge counts only once its centre is in
  view. **Mitigation:** the 2 s threshold is summed over the walk. The tuning on phones sets the rest.
- **Risk:** On 8th Wall the pose is too rough to name a direction. **Mitigation:** the name takes the caller's
  `directionTrusted` and leaves the direction out when it is false.
- **Risk:** A drawing made before Manrope loads measures from the table, without kerning, so a plate can be up to a
  pixel wider than the kit's. **Mitigation:** a live map is redrawn on the next frame; A01's four names measure the
  same either way.
- **Risk:** Names in other scripts than Latin are measured with an average width. **Mitigation:** once Manrope has
  loaded the canvas measures them; before that a plate may be a little short.

## Subtasks

1. [x] This ticket.
2. [x] The tile model and its tests.
3. [x] The drawing, its presets, its styles and its tests.
4. [x] The canonical rooms; A01's art on the renderer.
5. [x] The browser spec and the comparison with the mockups.

## Notes

- A01's art is now the renderer at the `art` preset, drawing the canonical Living room with only its TV, lamp, rug
  and cabinet. It stayed pixel-identical: screenshots before and after at 411 px and 2.625 device pixels per CSS
  pixel differ in 0 pixels, dark and light. Its names measure the same from the table, so it is identical before
  Manrope loads too.
- Comparison with the mockups: every footprint on the kit's sheets `_kit-footprint-1` to `-4` (24 drawings) and on
  A07, A07 light, A10, A10b, A15, A18, A18 light, A21 and A21b (19 drawings) was redrawn by the module from the
  same options and compared with the kit's own SVG, shape by shape. Every shape is the same element with the same
  attributes in all 43. The 24 sheet drawings, rendered side by side in one page, differ in at most 654 faint
  antialiasing pixels of 850,000. The panel at 0.5 beside A10's panel crop is the same picture on a flat ground
  instead of glass.
- A live screen feeds `FootprintTiles` each frame (`observe` with the published camera and `footprintFloorY` of the
  ground estimate, `addPoints` with what `PointCloud.add()` inserted), reads `snapshot()`, adds its things and draws
  it with a `FootprintView`. Nothing in the app calls it yet.
