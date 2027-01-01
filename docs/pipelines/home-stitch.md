# Check a whole-home walk

Use a short loop through adjoining rooms on the same level. Start with two views of a fixed, textured wall from different positions. Keep the floor and both door frames visible when crossing. Repeat the first two views on return. If a doorway is uncertain, inspect the approach and record missing evidence when safe.

## Reading the estimate

The [crossing tests](../../tests/unit/node/home_stitch.test.ts) exercise two rooms, a return through the same opening and a return through a different opening. Room numbers identify segments in this walk. A second visit can refer to an earlier room number. The sketch uses separate camera tracks and marks checked thresholds with rings. A ring records a past crossing. It cannot establish present accessibility, unseen obstacles, stair connections or a safe route.

- [Door checks](../../src/capture/home-door.ts) consider labelled vertical openings and narrow gaps between measured wall ends. They check the camera passed between the jambs, both sides have measured floor at matching heights and recorded surfaces or points do not obstruct the passage. A manually selected room boundary alone leaves an unconfirmed link.
- [Image checks](../../src/capture/home-loop.ts) require calibrated photos, spatial support from registered depth, tracked points or measured wall polygons, distinctive corresponding image patches and agreement on image features withheld from fitting. Two camera positions must match on each visit. Tracking coordinates alone cannot confirm a visual return. [Keyframe tests](../../tests/unit/node/wp-c-keyframes.test.ts) verify the live upload callback waits for acknowledgement.
- [Joint refinement](../../src/capture/home-graph.ts) estimates rotation and translation on the floor, keeping the initial segment fixed. A proposal fails if any fitted jamb pair differs by over 5 cm, an image pair by over 9.5 cm, or a correction exceeds the motion limits in the solver. Those are internal disagreement limits. A consistent tracking error could pass them. The [tests](../../tests/unit/node/home_stitch.test.ts) use synthetic planes and generated JPEGs.
- [Session state](../../src/capture/home-stitch.ts) keeps image descriptors in memory. The report contains camera tracks and should stay private. The fit applies to the preview. Source images, captured surfaces and saved calibrations remain unchanged. Restarting the walk, a tracking epoch change or an observation gap longer than three seconds clears the estimate. Missing depth, poor texture, repeated decoration or unavailable image decoding can prevent a return match.

## Verification

Run `node tests/unit/node/home_stitch.test.ts` and `node tests/unit/node/wp-c-keyframes.test.ts`. On a physical phone, compare the doorway endpoints and a third independent landmark with measurements, return in reverse order, and repeat with changed lighting. Record rejected crossings and incorrect room merges separately. Test a pause at the threshold, a nearby window, an obstructed entry and a tracking reset. Keep photos, room geometry and camera paths out of public reports.
