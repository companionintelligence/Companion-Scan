# Evaluation rooms

A harness that scores what a pipeline says about a room (its objects as boxes, its walls, floor and ceiling as planes, a few
distances) against what a person checked by hand. It prints F1 and AP at overlap thresholds, identity across two scans of one
room, layout, relations and scale error, per room and overall.

```bash
node scripts/eval-rooms.mjs --synthetic --seed 1 --noise all                 # the harness on three synthetic rooms
node scripts/eval-rooms.mjs --truth <file|folder> --pred <file|folder>       # your own rooms
npm run eval:rooms -- --help
```

The code is in `scripts/lib/eval-rooms/` (TypeScript with erasable syntax, no dependencies). Its tests are
`tests/unit/node/eval_rooms_*.test.ts`, run by `npm run test:eval-rooms` and by `npm run verify`.

## What the synthetic rooms show, and what they do not

The harness ships with three synthetic rooms and a noise model (below). Their ground truth is exact, so they check **the
harness**: a prediction equal to the truth scores 1 everywhere, more noise scores lower, a scale factor shows in the scale
error, dropping objects lowers recall and leaves precision alone, and one seed always gives the same numbers. The tests assert
each of these.

They say **nothing about how any pipeline does on a real sensor**. No camera, depth map or pose has been through them. The noise
is Gaussian draws and rates chosen by hand, and real errors are not like that: they are correlated, they depend on the room,
and they are systematic. The baseline table below is Scan's Thing matcher (`server/thing_match.ts`) run on synthetic detections;
it says how that matcher copes with this noise model, not how well Scan finds objects in a room. Every accuracy figure for a
pipeline on real rooms waits for real rooms with hand-checked labels, which this repository does not have yet.

## Frame, units and angles

Every file is in metres, in a right-handed frame with **+Y up**, and says so (`"units": "m"`, `"frame": {"up": "y",
"handedness": "right"}`; a prediction file may leave both out and then means exactly this). A source with +Z up converts with
`(x, y, z) -> (x, z, -y)`. A file that declares anything else is refused, not guessed.

A box is gravity-aligned and turned about +Y by `yawDeg`, the right-hand rotation about +Y: it turns the box's local +x toward
-z, so a box 2 m long in x with `yawDeg: 90` is 2 m long in z. A box has a centre (its middle, so a table 0.75 m tall standing on
the floor has `y: 0.375`) and a full size along its own x, y (vertical) and z.

By default the harness does not register a prediction to the truth: both must be in one frame, and a prediction in another
frame is scored as the mismatch it is. `--register` puts a prediction in the truth's frame first, from named points (see
[Registration](#registration)). The scale error is the exception: it compares two distances read in the prediction's own frame,
and registration does not change it.

## The ground-truth format (version 1)

One file per room, `"format": "companion-scan/eval-room"`, `"version": 1`.

<!-- eval-rooms-example: truth -->
```json
{
  "format": "companion-scan/eval-room",
  "version": 1,
  "roomId": "study",
  "title": "Study, 3.2 by 4 m",
  "units": "m",
  "frame": { "up": "y", "handedness": "right", "note": "Origin on the floor at the door jamb; +x along the window wall." },
  "boxes": [
    { "id": "desk-1", "label": "desk", "center": [1.2, 0.375, 0.4], "size": [1.4, 0.75, 0.7], "yawDeg": 0 },
    { "id": "lamp-1", "label": "lamp", "center": [1.5, 0.95, 0.4], "size": [0.25, 0.4, 0.25] },
    { "id": "chair-1", "label": "chair", "center": [1.2, 0.45, 1.2], "size": [0.5, 0.9, 0.5], "yawDeg": 20 }
  ],
  "planes": [
    { "id": "wall-north", "kind": "wall", "center": [1.6, 1.3, 0], "size": [3.2, 2.6], "yawDeg": 0 },
    { "id": "floor-1", "kind": "floor", "center": [1.6, 0, 2], "size": [3.2, 4] },
    { "id": "ceiling-1", "kind": "ceiling", "center": [1.6, 2.6, 2], "size": [3.2, 4] }
  ],
  "relations": [{ "kind": "supported-by", "subject": "lamp-1", "object": "desk-1" }],
  "points": { "wall-start": [0, 0, 0], "wall-end": [3.2, 0, 0], "far-corner": [0, 0, 4] },
  "scale": [{ "name": "window wall, floor level", "a": "wall-start", "b": "wall-end", "distanceM": 3.2 }]
}
```

- `boxes`: labelled objects. `id` is unique in the file. `label` goes through Scan's capture canon (`normalizeThingLabel`), so
  a couch and a sofa are one kind here as in Scan. `yawDeg` is optional (0).
- `planes`: `kind` is `floor`, `ceiling`, `wall`, `door` or `window`. For a wall, door or window `size` is `[length, height]` and
  the length runs along the yawed local x axis; for a floor or ceiling `size` is the extent along the yawed local x and z.
  `center` is the middle of the rectangle. A floor that is not a rectangle is several planes.
- `relations`: `supported-by` (the subject rests on the object) or `inside`, between box ids. Optional.
- `points` and `scale`: named points, with their positions in the truth's frame, and a distance somebody measured between two
  of them. A prediction answers with the same point names (or a measured distance directly). Optional, except that `--register`
  needs at least 3 named points in the truth (see [Registration](#registration)).

A wrong file is refused with the file and the field named (`study.json.boxes[2].size[1]: must be greater than zero`).

## Predictions

A prediction is one scan of one room. The room and the scan come from the file: `<roomId>.json` or `<roomId>.<scanId>.json`,
split at the first dot, unless the file names them or `--room` does. Two scans of a room give identity; the matcher takes them
oldest first by `capturedAt`, else in file-name order.

The harness reads four shapes, told apart by what is in the file:

| Shape | What it is | How it is read |
|---|---|---|
| plain boxes (`companion-scan/eval-predictions`) | the format below | as written |
| Scan world file (`worldId` and `things`) | `worlds/<slug>.json`, or a folder of them | one box per Thing: its `position` is the centre; the size and turn are those of the box of its representative observation (the sighting that made it, `thingObservations[].box`, as a detection's `obb` has them) when it has one, else the size is `lengthMm` x `heightMm` x `widthMm` from its facts when all three are there, with yaw 0. The score is its best sighting's confidence |
| Scan sidecar (`detections`) | `<base>.json` beside a scan | through the server's own reader: the oriented box (`obb`) when a detection has one, else the facts, else only a point. `aiLabel` names the kind, as the Thing matcher does |
| `openxr_list_spatial_entities` | `{base_space, entity_count, entities: [{name, semantic_label, bounding_box_2d, bounding_box_3d}]}` | structure (floor, ceiling, wall face, door frame, window frame) with a 2D box becomes a plane; an object with a 3D box becomes a box. A 3D box's local axes are not assumed: the one most aligned with up is its vertical (Meta's scene volumes have +Z up, see [Using the Scene Model](https://developers.meta.com/vr/documentation/unity/unity-scene-use-scene-anchors/)). Labels go through `normalizeSceneLabel`; an `OTHER` volume is `unknown` and matches no label unless `--labels ignore` |

<!-- eval-rooms-example: predictions -->
```json
{
  "format": "companion-scan/eval-predictions",
  "version": 1,
  "roomId": "study",
  "scanId": "scan-a",
  "capturedAt": "2026-03-01T10:00:00Z",
  "pipeline": "my pipeline, run 12",
  "boxes": [
    { "id": "p1", "label": "desk", "center": [1.19, 0.38, 0.43], "size": [1.38, 0.74, 0.71], "yawDeg": 2, "score": 0.91 },
    { "id": "p2", "label": "lamp", "center": [1.5, 0.9, 0.4], "score": 0.6 }
  ],
  "planes": [{ "kind": "wall", "center": [1.6, 1.3, 0.02], "size": [3.2, 2.6] }],
  "points": { "wall-start": [0, 0, 0], "wall-end": [3.17, 0, 0], "far-corner": [0.02, 0, 3.97] },
  "measurements": [{ "a": "wall-start", "b": "wall-end", "distanceM": 3.17 }]
}
```

`size` and `yawDeg` are optional (a point prediction has neither), and so is `score`. `points` are the truth's point names placed in the prediction's own frame, for the scale
error and for `--register`. What an adapter set aside or assumed (a
Thing with no size, an entity with only a 2D box, a box that leans) is counted and printed under the table, not dropped
silently.

**Files from a simulator or a device stay private.** The room data of Meta's XR Simulator is Meta's synthetic environment data
under Meta's SDK licence, and a real room shows where someone lives. Put such files in the private folder below and never
commit them or anything made from them. The tests use a small file written by hand with invented numbers.

## The metrics

Counts are pooled over scans and rooms, never averaged. A ratio with nothing to divide by prints as `-`, not 0 or 1.

**Overlap F1 (`F1@.25`, `F1@.5`).** The overlap of two boxes is the 3D intersection over union of two gravity-aligned boxes
turned about the vertical: the footprints are clipped against each other as convex polygons and the clipped area is multiplied
by the overlap in height. This is exact for such boxes. Boxes are matched one to one by the Hungarian method (written from its
definition in `assignment.ts`): among the pairs at or above the threshold, the assignment with the most pairs wins, and among
those the one with the largest overlap sum. A matched pair is a true positive, an unmatched prediction a false positive, an
unmatched truth box a false negative. With labels counting (the default) a pair needs the same label; `--labels ignore` drops
that. `--iou` sets the thresholds (default `0.25,0.5`).

*Boxes that lean.* A box given with a full rotation (an oriented box from a sidecar or a scene volume) is used upright when its
most vertical axis leans 10 degrees or less. Past that it is replaced by the axis-aligned box around its eight corners, which
only ever overstates its volume; it is counted and printed.

*Predictions with no size* (a Thing whose representative observation has no box carries a position, and a size only when its facts have
one) have no box to overlap and are left out of F1 and AP, counted apart (`unsizedPredictions` in the report). They still count for
identity.

**AP (`AP@.25`, `AP@.5`).** Predictions are ranked by score; within a scan each is matched greedily, highest score first, to the
free truth box of its label with the best overlap at or above the threshold (the COCO way). The area under the precision-recall
curve uses the all-points interpolation, per label, and AP is the mean over the labels the truth has. It is **skipped** (printed
as an absence, with the reason in the report) when any sized prediction has no score.

**Layout (`lay@.25`, `lay@.5`).** The same F1 over planes, each turned into a thin box of 0.3 m through it
(`--layout-thickness`), matched by kind. Left out when the truth has no planes or a scan has none.

**Identity (`idP`, `idR`).** Needs two or more scans of a room. Their sightings go through Scan's own matcher
(`runThingCorrespondence` in `server/thing_match.ts`, from a world with no Things, oldest scan first), as it stands. A sighting
*depicts* the truth box it overlaps most, at least the lowest `--iou` (`--identity-iou` changes it), whatever the labels; a
sighting with no size depicts the box that holds its centre, to 0.1 m. A pair of sightings from different scans is a *true
pair* when both depict one truth object, and a *predicted pair* when the matcher filed both under one Thing. Precision is
correct pairs over predicted pairs, recall correct pairs over true pairs. A sighting that depicts nothing is in no true pair,
and a Thing that holds it with a sighting from another scan makes a wrong pair. So identity is scored against the truth frame:
a scan registered well off it depicts nothing, which is what `--register` is for.

**Scale (`scale%`).** For each truth pair of named points, the relative error `(predicted - measured) / measured` of the distance
the prediction gives, from its `measurements` or else from its `points`. The table prints the mean absolute error in percent;
the report has the signed mean too (positive when the prediction is too large) and the rows.

**Relations (`rel`).** The share of the truth's relations that the matched predicted boxes still satisfy, as `held/truth` over
scans. `supported-by` holds when the subject's bottom is within 0.1 m of the object's top and its centre is over the object's
footprint, to 0.1 m; `inside` when at least half of the subject's volume is within the object. A relation whose two boxes were
not both matched (at the lowest `--iou`) does not hold.

## Registration

By default a prediction is scored as it comes, so it must already be in the truth's frame. `--register` puts it there first,
from named points: the points the truth names with a position, and the prediction places in its own frame under the same name.

**What each side provides.** The truth: `points` with at least 3 named points, positions in the truth's frame. They need not be
objects: the corners of the floor, the ends of a wall at floor level and a door jamb are good, and the ones the scale pairs use
can be the same. The prediction: `points` with the same names, placed in its own frame (read off the scan, tapped in a viewer,
or written by whatever produced the file). Only the plain prediction format carries `points` today: a Scan world file, a scan
sidecar and `openxr_list_spatial_entities` output give none, so a prediction read from one of them is refused until its output
is written as a plain file with the points added. Only the names both sides give are used; the others are listed in the JSON
report (`truthOnly`, `predictionOnly`). Each scan has its own fit.

**The fit.** A turn about the vertical axis and a shift, `q = R_y(yaw) p + shift`, and with `--register-scale` also one uniform
scale, `q = s R_y(yaw) p + shift`, where `p` is a point in the prediction's frame and `q` its place in the truth's. It is found in
closed form by least squares (Umeyama's solution restricted to turns about the vertical; the formulas are in
`scripts/lib/eval-rooms/registration.ts`), with no iteration and no dependency. The yaw has the sign a box's `yawDeg` has: it
turns local +x toward -z.

**Why a turn about the vertical and not a full rotation.** Both frames are +Y up (the formats say so), and a box is
gravity-aligned and turned only about +Y. A rigid transform leaves such a box a box of the same kind only if it keeps +Y pointing
up, and that leaves a turn about +Y and a shift: a tilt could not be written into a box. So a full 3D fit would not be more
general, it would produce boxes the metrics cannot represent. A prediction whose up axis is not gravity (an arbitrary
structure-from-motion frame, say) has to be levelled first. Its points then agree with no turn and shift, and the fit is refused
with the disagreement in height named. `tests/unit/node/eval_rooms_registration.test.ts` fits each of the 360 whole-degree yaws
from -179 to 180 to within 1e-7 degrees, with a residual under 1e-9 m, and refuses a prediction leaned 8 degrees.

**What is applied.** The turn, the scale (if fitted) and the shift to every box centre, plane and named point; the turn to every
yaw; the scale to every size. Then the prediction is scored as usual. Its named points and measured distances stay as it gave
them, so `scale%` is the prediction's own and registration does not change it, with or without `--register-scale`.

**What it refuses**, before anything is scored, with a message that says what to change. Every refused prediction is listed with
its room and scan, so one run shows them all (exit 1).

| When | Why |
|---|---|
| the truth has no named points, or the prediction none, or they share no name | nothing to fit; the message lists the names each side has |
| fewer than 3 shared names | a mirror image cannot be told from the real thing |
| the shared points are all within 0.5 m of one another, horizontally | a turn cannot be read from so short a baseline |
| the shared points lie within 0.25 m of one line in the horizontal plane | a turn cannot be told from its mirror image; the message names the line |
| the prediction's points are one above another | no turn can be read from them |
| the points fit better as a mirror image of the prediction | its frame is left-handed or has an axis flipped; convert it to a right-handed frame with +Y up |
| the residual is above the limit, 0.10 m rms by default (`--register-max-residual`) | the message names the worst point, and says when a uniform scale would make the points agree (use `--register-scale`), when most of the disagreement is in height (the prediction is not level), or else to check that point |
| with a scale asked for, the fitted scale is not above 0 | the points do not follow the truth's: not a scaled copy of the room |

**What is printed.** Under the scores, one row per scan: the points used, the yaw in degrees (the turn applied to the prediction),
the shift in metres, the scale when it was fitted, and the residual, rms and largest, in metres: the distance left between a
point and its place in the truth after the fit. The JSON report has the same under `runs[].registration`, and the options under
`register`. Without `--register` nothing about registration is printed or written.

**What it does and does not fix.** It undoes a scan that is in the wrong place or turned, such as one placed at the origin of its
own session. It does not fix:

- *a wrong scale*, unless asked: without `--register-scale` it is a residual, and a fit above the limit is refused. With it the
  fitted factor is printed and the boxes are scaled to the truth's lengths, and `scale%` still shows the prediction's own error,
  so a pipeline that gets the scale wrong still shows it;
- *a different model of the room*: points on different things (a wall's inner face in the truth, its middle in the prediction)
  agree to no better than the difference, and an object the prediction does not have stays missing;
- *a frame that is not level*, or a distortion that is not rigid (a long walk that drifts and bends): the residual rises, and a
  fit above the limit is refused;
- *the pipeline's own registration*. The fit reads the truth's points, so identity after `--register` scores the matcher on
  scans registered through the truth, not on how well a pipeline registers its own. Score with and without to see the cost of
  that.

**An example.** The synthetic scans of seed 1 at low noise, in the truth's frame, then moved 0.6 m and 20 degrees
(`applyTransform` in `registration.ts`, with a shift of 0.36 m and -0.48 m on the floor), then registered with `--register`:

```text
scans                      F1@.25  F1@.5   idP   idR  lay@.25    rel
-------------------------  ------  -----  ----  ----  -------  -----
in the truth's frame         1.00   1.00  1.00  1.00     1.00  12/12
0.6 m and 20 degrees off     0.21   0.12  0.19  1.00     0.24   1/12
the same, with --register    1.00   1.00  1.00  1.00     1.00  12/12
```

Off the truth's frame the boxes no longer overlap their truth boxes, and the matcher's pairs are mostly wrong: its sightings
depict no truth object. Registered, the scan scores as the aligned one does: exactly when the points are exact, and, with 1 cm of
noise on the points, with the boxes within 5 cm and 1 degree of the aligned scan's and the scores within 0.1 (a box at the edge of
a threshold can cross it).

`--synthetic --register` registers the synthetic scans, whose points carry the noise model's `pointSigmaM` and whose scan error
(`scanOffsetM`, `scanYawSigmaDeg`, `scaleFactor`) is what the fit removes. A rigid fit cannot undo a scale factor: the `high`
step is refused,

```text
registration refused for 6 predictions, so nothing was scored:
```

followed by one line for each scan, naming the residual and the scale that would make its points agree. With a scale asked for,
`node scripts/eval-rooms.mjs --synthetic --seed 1 --noise all --register --register-scale` runs all four steps:

```text
noise   F1@.25  F1@.5  AP@.25  AP@.5   idP   idR  scale%
------  ------  -----  ------  -----  ----  ----  ------
none      1.00   1.00    1.00   1.00  1.00  1.00     0.0
low       1.00   1.00    1.00   1.00  1.00  1.00     0.2
medium    0.79   0.67    0.79   0.64  1.00  0.82     2.2
high      0.41   0.27    0.35   0.25  0.60  0.90     6.6
```

Compare it with the baseline above: `scale%` does not change (it is the prediction's own), and the overlap and identity columns
are those of scans put in the truth's frame with the scale taken out. It removes the offsets and the scale, not the rest of the
noise, so a column can move either way.

## The synthetic rooms and the noise model

`living-rect` (a 5 by 4 m rectangle), `office-l` (an L-shaped office in two floor rectangles) and `bedroom-narrow` (2.8 by 6.4 m,
turned 25 degrees off the axes). Each has walls, a door, windows, a floor, a ceiling, eight or nine furniture boxes, and two
relations (a lamp on a table, a screen on a stand, a plant on a nightstand). The layout is fixed by hand and moved a little by
the seed (objects within 4 cm and 4 degrees of their place; what rests on another object moves with it), so two seeds are two
layouts and one seed is always the same one. `--synthetic --out DIR` writes the three truth rooms and the scans as files in the
formats above, to read as examples or to score back with `--truth` and `--pred`.

`degrade` turns one room into one scan, from a seed and a scan number, with these knobs (`NoiseModel` in `synthetic.ts`):

| Knob | Does |
|---|---|
| `positionSigmaM`, `sizeSigmaFraction`, `yawSigmaDeg` | Gaussian error on each coordinate of an object's centre, a relative error on each side, an error on its yaw |
| `dropRate` | an object or a plane is missed |
| `labelConfusionRate` | an object takes a confusable label (a sofa becomes a chair or a bed) |
| `splitRate`, `duplicateRate` | an object comes out as two half boxes along its longer side, or with a second slightly moved copy |
| `clutterRate` | spurious boxes, per object, at random places |
| `scaleFactor` | every coordinate and size is multiplied about the origin |
| `scanOffsetM`, `scanYawSigmaDeg` | the whole scan is moved by a rigid error, as two scans of one room are never registered perfectly |
| `pointSigmaM` | error on the named points |
| `scores` | confidences: a box that is right scores 0.6 to 1, a split half, a duplicate, a confused or a spurious one lower, so a higher score is a better bet |

The scan's registration, the objects, the spurious boxes, the planes and the points each draw from a random stream of their own,
so changing one rate changes that kind of thing and leaves the rest as it was. The presets (`--noise none|low|medium|high`) are
steps of these numbers; they are choices, not measurements of any sensor.

### Baseline

`node scripts/eval-rooms.mjs --synthetic --seed 1 --noise all`, today's Thing matcher on the synthetic scans (two scans of each
room). The pooled ladder, from no noise to the most:

```text
noise   F1@.25  F1@.5  AP@.25  AP@.5   idP   idR  scale%
------  ------  -----  ------  -----  ----  ----  ------
none      1.00   1.00    1.00   1.00  1.00  1.00     0.0
low       1.00   1.00    1.00   1.00  1.00  1.00     0.2
medium    0.79   0.58    0.79   0.55  1.00  0.90     2.2
high      0.33   0.14    0.28   0.15  0.53  0.89     6.6
```

and the medium step by room:

```text
room            scans  truth  pred  F1@.25  F1@.5  AP@.25  AP@.5   idP   idR  scale%  lay@.25  lay@.5   rel
--------------  -----  -----  ----  ------  -----  ------  -----  ----  ----  ------  -------  ------  ----
living-rect         2     18    18    0.83   0.61    0.88   0.59  1.00  1.00     2.4     1.00    0.44   2/4
office-l            2     18    17    0.80   0.69    0.78   0.64  1.00  1.00     2.0     1.00    0.81   3/4
bedroom-narrow      2     16    17    0.73   0.42    0.75   0.43  1.00  0.71     2.2     0.93    0.67   1/4
--------------  -----  -----  ----  ------  -----  ------  -----  ----  ----  ------  -------  ------  ----
overall             6     52    52    0.79   0.58    0.79   0.55  1.00  0.90     2.2     0.98    0.67  6/12
```

`tests/unit/node/eval_rooms_doc.test.ts` fails when these blocks differ from what the command prints, so the figures here cannot
drift from the code. What they mean is the section above.

### Things with sizes

A scan's detection can carry an oriented box (the sidecar's `obb`), and the matcher stores it on the sighting (`ThingObservation.box`). A
sighting with a box is the same object as a Thing when the centres of its box and of the box of the Thing's representative (the sighting
that made it) are closer than 0.6 of the mean of their longest sides, never nearer than 0.15 m for two measured boxes or 0.75 m for any
other pair across scans, or when the two boxes overlap. With either box missing the matcher uses the fixed 0.75 m across scans.
Within one scan the first view anchors the size test, with 0.4 m as the estimated floor and the fallback for missing boxes
(`sameObjectBySize` and `thingCandidates` in `server/thing_match.ts`; `tests/unit/server/thing_match.test.ts` has the cases in metres). A
Thing whose sightings spread over more than 1.5 times its representative's longest side carries `review`.

`--thing-sizes` gives the matcher each synthetic box as a sidecar's `obb`, so two runs differ in nothing else:

```bash
node scripts/eval-rooms.mjs --synthetic --seed 1 --noise all --thing-sizes
```

With seed 1, giving the matcher the estimated boxes raises identity recall from 0.90 to 0.95 at medium noise
and from 0.89 to 1.00 at high noise. Reserving cross-visit matches before assigning duplicate sightings
lets the matcher recognize a repeated view in the narrow bedroom.
The other displayed metrics match the baseline. The estimates can also merge distinct objects. The five-seed
comparison in [ticket 0001](../factory/21-spatial-map-agent-tools/0001-size-relative-thing-merge.md) shows a small
precision loss at medium noise. `tests/unit/node/eval_rooms_doc.test.ts` checks the table below against the command.

```text
noise   F1@.25  F1@.5  AP@.25  AP@.5   idP   idR  scale%
------  ------  -----  ------  -----  ----  ----  ------
none      1.00   1.00    1.00   1.00  1.00  1.00     0.0
low       1.00   1.00    1.00   1.00  1.00  1.00     0.2
medium    0.79   0.58    0.79   0.55  1.00  0.95     2.2
high      0.33   0.14    0.28   0.15  0.53  1.00     6.6
```

`--out DIR` also writes the Things the matcher makes of each room's scans, given their boxes, as world files, which the harness scores
for overlap like any prediction (the adapter reads each Thing's size and turn from its representative observation's box):

```bash
node scripts/eval-rooms.mjs --synthetic --seed 1 --noise all --out DIR
node scripts/eval-rooms.mjs --truth DIR/truth --pred DIR/worlds/medium
```

```text
noise   Things  F1@.25  F1@.5
------  ------  ------  -----
none        26    1.00   1.00
low         26    1.00   1.00
medium      31    0.88   0.63
high        31    0.32   0.07
```

There are 26 truth objects. Before a Thing had a box none of these Things could be matched to one: the overlap metrics left all of them
out (`unsizedPredictions`). `tests/unit/node/eval_rooms_doc.test.ts` fails when this table differs from what the commands print.

## Adding a real room

1. **Make the folder.** `test-data/eval-rooms/` is the private data folder: it is git-ignored (`.gitignore`), so a room, its
   photographs and its predictions stay on the machine that made them. Use `truth/` for the hand-checked files and
   `pred/<pipeline>/` for what a pipeline said.
2. **Choose the frame.** Pick an origin and axes that someone can find again (a floor corner under a door jamb; +x along a
   named wall), with +Y up, and write them in `frame.note`.
3. **Measure and write the truth.** For each object that matters: its kind, the middle of its box, the three sides, and its
   turn about the vertical. For the room: its walls, doors, windows, floor and ceiling as planes. A few relations (the lamp on
   the table). Two or three distances between named points, measured with a tape (a wall end to end at floor level, the room's
   height). If a pipeline's output will not be in this frame, name 3 or more points to register by (the corners of the floor are
   good) and give their positions in `points`. Write `truth/<roomId>.json` in the format above.
4. **Capture and export.** Run each pipeline on the room and write what it found as `pred/<pipeline>/<roomId>.<scanId>.json`,
   in one of the shapes above: in the truth's frame, or in its own with the named points placed in it, for `--register` to fit.
   Capture a second scan of the room to get identity.
5. **Score.** `node scripts/eval-rooms.mjs --truth test-data/eval-rooms/truth --pred test-data/eval-rooms/pred/<pipeline> --json test-data/eval-rooms/report-<pipeline>.json`.
   The JSON holds every number and the options, and names no path of the machine.
6. **Keep the result with the build it scored**: the pipeline's version and settings, and the harness's version (`"version"` of
   the report), beside the JSON.

## Options

| Option | Does |
|---|---|
| `--synthetic` | run the three synthetic rooms (no files needed) |
| `--seed N` | seed of the synthetic rooms and noise (default 1) |
| `--noise none\|low\|medium\|high\|all` | noise preset of the synthetic run (default `medium`); `all` runs each in turn and prints the pooled ladder |
| `--scans N` | scans per synthetic room, 1 to 26 (default 2; identity needs 2 or more) |
| `--out DIR` | write the synthetic truth to `DIR/truth/` and the scans to `DIR/pred/<noise>/` as files in the formats above, and the Things the matcher makes of them to `DIR/worlds/<noise>/` as Scan world files |
| `--truth <file\|folder>` | the ground-truth room file, or a folder of them (its `.json` files, in name order) |
| `--pred <file\|folder>` | the predictions: a file, or a folder of files, in any of the shapes above (a folder's files that are none of them are skipped and named) |
| `--room ID` | the room of a prediction file whose name does not give it |
| `--iou 0.25,0.5` | overlap thresholds, each above 0 and at most 1 |
| `--labels aware\|ignore` | whether a match needs the same label (default `aware`) |
| `--identity-iou X` | overlap at which a sighting depicts a truth object (default: the lowest `--iou`) |
| `--thing-sizes` | give the Thing matcher each sighting's box (size and turn), as a scan's sidecar does (see *Things with sizes*) |
| `--layout-thickness M` | thickness given to planes for the layout overlap, metres |
| `--json FILE` | also write the report as JSON |
| `--register` | first fit each prediction to the truth's frame from the named points both give: a turn about the vertical axis and a shift (see [Registration](#registration)) |
| `--register-scale` | with `--register`, also fit one uniform scale (without it a wrong scale is a residual) |
| `--register-max-residual M` | with `--register`, refuse a fit that leaves more than M metres rms (default 0.1) |
| `--help` | print the usage |

## Exit codes

`0` scored; `1` a file was wrong, a path was missing, no prediction was for a truth room, or a registration was refused (the
message is on stderr and names the file and the field, or each refused room and scan); `2` a mistake in the arguments (the usage
follows the message).
