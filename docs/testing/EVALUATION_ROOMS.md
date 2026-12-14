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

The harness does not register a prediction to the truth: both must be in one frame. A prediction in another frame is scored as
the mismatch it is. The scale error is the exception: it compares two distances read in the prediction's own frame.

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
  "points": { "wall-start": [0, 0, 0], "wall-end": [3.2, 0, 0] },
  "scale": [{ "name": "window wall, floor level", "a": "wall-start", "b": "wall-end", "distanceM": 3.2 }]
}
```

- `boxes`: labelled objects. `id` is unique in the file. `label` goes through Scan's capture canon (`normalizeThingLabel`), so
  a couch and a sofa are one kind here as in Scan. `yawDeg` is optional (0).
- `planes`: `kind` is `floor`, `ceiling`, `wall`, `door` or `window`. For a wall, door or window `size` is `[length, height]` and
  the length runs along the yawed local x axis; for a floor or ceiling `size` is the extent along the yawed local x and z.
  `center` is the middle of the rectangle. A floor that is not a rectangle is several planes.
- `relations`: `supported-by` (the subject rests on the object) or `inside`, between box ids. Optional.
- `points` and `scale`: named points and a distance somebody measured between two of them. A prediction answers with the same
  point names (or a measured distance directly). Optional; `points` in the truth are only for people reading it and for the
  synthetic rooms.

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
  "points": { "wall-start": [0, 0, 0], "wall-end": [3.17, 0, 0] },
  "measurements": [{ "a": "wall-start", "b": "wall-end", "distanceM": 3.17 }]
}
```

`size` and `yawDeg` are optional (a point prediction has neither), and so is `score`. What an adapter set aside or assumed (a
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
a scan registered well off it depicts nothing.

**Scale (`scale%`).** For each truth pair of named points, the relative error `(predicted - measured) / measured` of the distance
the prediction gives, from its `measurements` or else from its `points`. The table prints the mean absolute error in percent;
the report has the signed mean too (positive when the prediction is too large) and the rows.

**Relations (`rel`).** The share of the truth's relations that the matched predicted boxes still satisfy, as `held/truth` over
scans. `supported-by` holds when the subject's bottom is within 0.1 m of the object's top and its centre is over the object's
footprint, to 0.1 m; `inside` when at least half of the subject's volume is within the object. A relation whose two boxes were
not both matched (at the lowest `--iou`) does not hold.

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
other pair, or when the two boxes overlap; with either box missing it is the fixed 0.75 m, against where the Thing stands, as before
(`sameObjectBySize` and `thingCandidates` in `server/thing_match.ts`; `tests/unit/server/thing_match.test.ts` has the cases in metres). A
Thing whose sightings spread over more than 1.5 times its representative's longest side carries `review`.

`--thing-sizes` gives the matcher each synthetic box as a sidecar's `obb`, so two runs differ in nothing else:

```bash
node scripts/eval-rooms.mjs --synthetic --seed 1 --noise all --thing-sizes
```

The synthetic boxes are estimates, which the rule never matches nearer than the fixed radius, and nothing in the synthetic noise moves an
object's boxes by a share of its size (a sofa seen from two sides is not modelled here), so the ladder this prints is the baseline's,
to the character; `tests/unit/node/eval_rooms_doc.test.ts` holds it to that. A big object that the fixed radius split, and one measured
chair kept apart from its neighbour, show in the unit tests and not in this table. No Thing of these rooms has `review`: their
sightings never spread wider than the size of the object.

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
medium      33    0.85   0.58
high        35    0.30   0.07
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
   height). Write `truth/<roomId>.json` in the format above.
4. **Capture and export.** Run each pipeline on the room and write what it found in the truth's frame as
   `pred/<pipeline>/<roomId>.<scanId>.json`, in one of the shapes above. Capture a second scan of the room to get identity.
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
| `--help` | print the usage |

## Exit codes

`0` scored; `1` a file was wrong, a path was missing, or no prediction was for a truth room (the message is on stderr and names
the file and the field); `2` a mistake in the arguments (the usage follows the message).
