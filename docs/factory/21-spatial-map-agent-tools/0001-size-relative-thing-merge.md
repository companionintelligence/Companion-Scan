> **Type:** Backend
> **Wave:** 21-spatial-map-agent-tools
> **Branch:** `fix/thing-merge-size-relative`
> **Commit style:** `fix(things): summary`
> **Design:** this ticket is the spec. The rule is openreality's `deduplicate_detections`
> (`core/vggt_slam/object_detector.py`, lines 50 to 252 and 395 to 472, at `86f545d`), translated.
> **Dependencies:** None

> ## Status: PARTIAL 2026-12-14 — built in #466, but for the corpus counts
>
> Built: the three optional fields, the box carried into the Place frame, the rule in `thingCandidates` with its floors, strict
> comparisons and overlap test, the review flag, the credit, the agent answers (`needsReview`, the `low` count, the `METHODS`
> note, the merge note, the output schemas) and the tests below. Not built: the before and after counts on the local Quest room
> corpus (the last Definition of Done item and the last subtask), which is git-ignored and not in the repository. The remaining
> questions are under "Open questions & answers". `measuredSightings` is
> `sightingsOf` in `place_facts.ts` on main.

## Goal

Merge repeat sightings of one object by the object's size, not by one fixed radius.

- Two sightings of the same kind are one object when their centres are closer than 0.6 × the mean of their boxes'
  longest sides, or when their boxes overlap.
- A Thing whose sightings spread wider than its size allows is flagged for review, not hidden.
- Every count says it is provisional.

The goal is fewer big objects counted twice, such as sofas, beds and tables seen from several sides, with no new
merges of small objects.

## Non-goals

- Do not re-merge Things already stored. An observation already filed keeps its Thing, because the natural key
  `${scanId}:${targetId}` decides that first, as today.
- Do not change how labels are folded (`normalizeThingLabel`, `THING_ONLY_FOLDS`, `LEGACY_SYNONYMS`).
- Do not use rotation in the overlap test. openreality ignores it too (see `_detection_box`'s comment), and this ticket
  keeps that simplification.
- Do not change `THING_MOVED_MIN_M`, the moved rule, ambiguity artifacts or `Thing.position`.
- Do not add a setting. openreality's kill switch (`_FUSION_ENV`) is not ported. Reverting the commit is the way back.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies. This extends the existing Thing
  lineage, and adds no new record:
  - `ThingObservation` gains two optional fields, `box?: ObjectBox` and `placement?: ObjectPlacement`. Both types
    already exist in `src/world/types.ts`.
  - `Thing` gains `review?: ThingReview`.
  - `DetectionLike` and `ScanDetectionInput` (`server/thing_match.ts`) gain `box?` and `placement?`.
  - Searched first: `ObjectBox` (sidecar `obb`, `readObjectBox`), `MEASURED_BOX_BASES`
    (`server/world/sidecar_detections.ts`) and `ThingChangeKind`. `'ambiguous'` means two candidates, which is a
    different thing from a wide spread, so the new flag is not a change kind.
- **Where the box comes from.**
  - A sighting's box is its sidecar `obb`, read by `readSidecarDetections`.
  - `detectionsFromMeta` (`server/main.ts`) and `measuredSightings` (`server/agent_mcp/place_facts.ts`) pass `obb` as
    `box` and pass `placement` through.
  - `thingLikesForScan` carries the box into the Place frame: its centre goes through `localToWorld`, its rotation
    takes the matrix's rotation, and its size takes the matrix's uniform scale.
  - The box is stored on the observation in that frame.
- **The rule**, in `thingCandidates`:
  - A candidate Thing is tested against its **representative**: the observation whose `targetId` is
    `representativeTargetId`. Each candidate is tested on its own representative, never on a box grown from several
    sightings, so clusters cannot chain across a room, as in openreality.
  - **When both the sighting and the representative have a box:**
    - `reach = MERGE_CENTER_FRACTION × (longest(a) + longest(b)) / 2`, where `longest` is the largest of `size.x`,
      `size.y` and `size.z`.
    - The floor is `THING_MOVED_MIN_M` (0.15 m) when both bases are in `MEASURED_BOX_BASES`, and
      `THING_MATCH_RADIUS_M` (0.75 m) otherwise.
    - They are the same object when the distance between the box centres is less than `max(reach, floor)`, or when
      the axis-aligned boxes overlap. Overlap means `|Δc| < (size_a + size_b) / 2` on every axis, using each box's
      size as axis-aligned extents, with rotation ignored.
    - The comparison is strictly less-than: boxes that only touch do not merge.
  - **Otherwise** the rule is today's: the distance between positions is at most `THING_MATCH_RADIUS_M`.
  - Across scans the estimated floor stays at 0.75 m. Within one scan use its own first view of the object as the
    anchor for the size and overlap tests. Use the capture radius (`THING_SAME_SCAN_RADIUS_M`, 0.4 m) for the
    estimated floor and the position fallback. Two measured boxes still use 0.15 m. Preserve pinned observations
    and existing assignments that pass the original capture radius when boxes are added (`thing_match.test.ts`).
- **The review flag.** It is set after the run, for each Thing with at least two observations:
  - `spreadM` is the largest distance between any two of its observations' centres: the box centre when there is one,
    else `worldPos`.
  - `limitM = REVIEW_SPREAD_FACTOR × longest(representative box)`, or `REVIEW_SPREAD_FACTOR × THING_MATCH_RADIUS_M`
    when the representative has no box.
  - When `spreadM > limitM`, set `review = { reason: 'member-spread', spreadM, limitM }`. Otherwise delete the field.
- **Constants.** New exports in `server/thing_match.ts`: `MERGE_CENTER_FRACTION = 0.6` and
  `REVIEW_SPREAD_FACTOR = 1.5`.
- **Credit.**
  - `server/thing_match.ts` gains a header block above the rule's functions. It names openreality's
    `deduplicate_detections` and gives its BSD-2-Clause notice in full: "Copyright (c) 2026, Open Reality
    (reality-opened)", the two conditions and the disclaimer.
  - `THIRD_PARTY.md`'s hand-maintained "Not in any manifest" table gains a row: openreality's object merge rule,
    translated into `server/thing_match.ts`, BSD-2-Clause.
- **Stable ids for in-memory passes** landed on main in #334, so this ticket does not add them. Keep its ids stable:
  the new rule must not change which sighting creates a Thing for the same input.
- **Agent answers**, in main's answer contract (`server/agent_mcp/answer_contract.ts`).
  - Each `PlaceObject` gains `needsReview: boolean`.
  - A count figure (`'thing-count'`) drops to confidence `low` when any object it counts `needsReview`.
  - `METHODS['thing-count']` now reads "objects after repeat sightings of one kind were merged, by size or overlapping
    boxes". The note that said "repeat sightings merge only within 0.75 m" now gives the new rule: centres within 0.6
    of the boxes' mean longest side (at least 0.75 m for an estimated box), or boxes that overlap.
  - `describe_place`, `list_objects`, `find_object`, `count_objects` and `estimate_seating` show `needsReview` on each
    object that has it.
  - Their output schemas (`server/agent_mcp/tool_schemas.ts`) gain the field.

## Before implementation

- `server/thing_match.ts`, all of it, and `tests/unit/server/thing_match.test.ts`.
- `server/world/sidecar_detections.ts`: `readObjectBox`, `MEASURED_BOX_BASES`, and which fields
  `readSidecarDetections` keeps.
- `detectionsFromMeta` and `detectionLikesForWorld` in `server/main.ts`, and `_runThingCorrespondenceJob`.
- `measuredSightings` and `placeObjects` in `server/agent_mcp/place_facts.ts`, and `tests/unit/server/agent_mcp_place_facts.test.ts`.
- Which producers write `obb`: `src/export/gltf.ts`, and the Quest apps' exporters. Record the answer below. A
  producer that writes none keeps today's rule for its scans.
- openreality at `86f545d`: `core/vggt_slam/object_detector.py`, lines 50 to 252 and 395 to 472. Clone it again rather
  than look for the planning copy.
- `.agent-configs/specs.toml`: `world-hand-over` covers `server/main.ts`, so run its check.

## Open questions & answers

- Q: Should the stored Things job take the new rule, or only the agent's in-memory pass? — A (as proposed, built): both,
  through the one matcher (ADR 0001): `detectionsFromMeta` and `sightingsOf` both pass the box. Only new sightings are matched
  by it, so nothing stored changes. The wave README's decision 4 is still the owner's to confirm.
- Q: Strictly less-than or less-than-or-equal for overlap? — A (as proposed, built): strictly less-than, for the overlap and
  for the distance. openreality uses ≤ for the overlap, but two measured chairs whose boxes touch side by side are two chairs.
- Q: Does an estimated Quest box (`'bbox-at-distance'`) help at all? — OPEN, to be measured. Run the count before and
  after on the local Quest room corpus (2026-11-29), which is git-ignored, against a hand count of that room's objects by
  label. Record the table here and commit no data. Not done: the corpus is not in the repository. What is known is only
  from the harness's synthetic rooms (`docs/testing/EVALUATION_ROOMS.md`, seeds 1 to 5, two scans each, estimated boxes).
  Averaging unrounded identity scores across seeds, medium noise precision moves from 0.933 to 0.926 with recall at 0.927.
  At high noise precision moves from 0.383 to 0.386 and recall from 0.719 to 0.775. These figures cover synthetic noise only.
- Q: Which producers write `obb`? — A (answered 2026-12-14 from the code): in this repository, only the web scanner.
  `detectionWireFields` in `src/export/gltf.ts` writes a detection's `obb` into the sidecar's `detections` (and its GLB node)
  when it is usable: a finite centre, three sides above 0 and a rotation with a length. A detection has one when the scene
  tier placed it (`src/spatial/scene-raycast.ts`, through `src/spatial/resolver.ts`): it adopted a scene volume or mesh the
  runtime measured (basis `'scene-volume'` or `'scene-mesh'`; `src/scene/scene-objects.ts` does the same for Space Setup
  volumes), or its box was estimated from the 2D box at the ray's distance (basis `'bbox-at-distance'`). A detection placed by
  hit-test, depth, point cloud or fallback has none, and a scan whose detections have none keeps today's rule. The native
  Quest app (`meta/`), the Android XR probe (`android-xr/`), the iOS and Android shells (`mobile/`), the Unity capture
  package (`unity/`) and the desktop app write no `detections` of their own: a search for `obb`, `worldPos` and `detections`
  finds nothing outside `src/`, `server/` and `scripts/`. The Unity Quest app is in another repository, and
  `server/world/sidecar_detections.ts` says it writes `obb`; that cannot be checked from here.
- Q: Does the rule also apply within one scan? — Yes. `thing_match.test.ts` covers a sofa observed from three sides,
  replay, a second sofa overlapping a secondary view, four estimated chairs 0.55 m apart and two small measured objects.
  The first view in that scan anchors comparisons. Using the wider cross-scan floor here would merge the chairs.
- Q: A Thing with a box is tested on its representative, the sighting that made it, so it does not follow an object that
  drifts, as a Thing with no box does (`a chair that drifts 0.6 m between four scans is one Thing`). — OPEN, as the ticket
  wrote it: the anchor is what keeps sightings from chaining across a room, and what lets a sofa seen from three sides merge
  (the third view is 2.2 m from where the second left the Thing). An estimated box that drifts 0.6 m a scan is a second
  Thing at the third scan.

## Files impacted

- Changed:
  - `server/thing_match.ts`, `server/main.ts` (`detectionsFromMeta`), `server/world/world_origin.ts` (box placement and review, covered by `world_origin.test.ts`);
  - `server/agent_mcp/place_facts.ts`, `server/agent_mcp/place_queries.ts`, `server/agent_mcp/answer_contract.ts` and
    `server/agent_mcp/tool_schemas.ts` (`mcp_server.ts` needed no change: the tools pass the objects on);
  - `src/world/types.ts` (`ThingObservation`, `Thing`, `ThingReview`);
  - `tests/unit/server/thing_match.test.ts`, `tests/unit/server/agent_mcp_place_facts.test.ts`,
    `tests/unit/server/agent_mcp_server.test.ts`;
  - `THIRD_PARTY.md`, `docs/operations/AGENT_MCP.md`, `docs/factory/atlas.html`.
- Also changed, for the harness: `scripts/lib/eval-rooms/` (the world adapter reads a Thing's size from its representative
  observation's box; `--thing-sizes`; `--out` writes the Things), its tests and `docs/testing/EVALUATION_ROOMS.md`.
- New: none.

## Schema required

These extend `src/world/types.ts`. Every field is optional, so a world file from before this ticket still reads:

```ts
export interface ThingReview {
  /** Sightings spread wider than the object's size allows: the shape an over-merge takes. */
  reason: 'member-spread'
  spreadM: number
  limitM: number
}
// ThingObservation gains:
  /** The sighting's box, in the frame the observation was matched in (the Place frame for a placed scan). */
  box?: ObjectBox
  /** How the sighting's position was found. */
  placement?: ObjectPlacement
// Thing gains:
  /** Present only when the Thing's sightings spread too wide for one object. */
  review?: ThingReview
```

## Definition of Done

- [x] Big objects seen from several sides merge into one Thing. Small estimated objects merge as before. Measured
  objects that touch stay apart.
- [x] A widely spread Thing carries `review`. Agent answers show `needsReview`, and a count that includes it has
  confidence `low`.
- [x] Stored observations keep their Things on a re-run.
- [ ] The before and after counts on the local Quest corpus are recorded in this ticket. (Not done: the corpus is not in the
  repository.)

## Tests

- [x] `thing_match`: openreality's example, in metres. A desk sighting at the origin with box 1 × 1 × 1 and confidence
  0.8, and one at (0.5, 0, 0) with the same box, are one Thing.
- [x] Two 2.0 m sofa sightings 1.1 m apart, with estimated boxes, merge. With no boxes they stay two, as today.
- [x] Two measured 0.5 m chairs 0.55 m apart stay two. With estimated boxes they merge, as today.
- [x] Boxes that only touch do not merge. Boxes that overlap on every axis do.
- [x] No chaining: sightings at 0, 0.7 and 1.4 m with no boxes make two Things. Tested as a Thing seen at 0 and a later scan
  that saw 0.7 and 1.4 m: the nearer joins, and 1.4 m is another Thing though it is 0.7 m from the one that joined. Over three
  scans a Thing with no box still follows its object, as `a chair that drifts 0.6 m between four scans is one Thing` requires.
- [x] `review` is set when the spread is over 1.5 × the longest side, and cleared when it is not.
- [x] A re-run with the same detections keeps every `thingId`.
- [x] `placeObjects` called twice on the same scans still gives the same in-memory ids under the new rule, as #334's
  tests require.
- [x] `thingLikesForScan` carries a box through a turned, translated `localToWorld`.
- [x] `agent_mcp_place_facts`: `needsReview`, the `low` confidence of a count that includes it, and the new note.
- [x] Every changed tool's answer still passes its output schema.
- [x] `world-hand-over` passes, since `server/main.ts` changed. (`npm run spec:world`: 67 of 67 steps; `agentctl spec check --frozen`:
  16 ok, 6 warn, 0 error.)

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/thing_match.test.ts tests/unit/server/agent_mcp_*.test.ts
npm run spec:install && npm run spec:world
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [x] Given one scan in which a sofa was seen from three sides, with estimated 2 m boxes whose centres are up to 1.1 m
  from the first sighting's, when `describe_place` counts objects, then it counts one sofa. Tested in
  `agent_mcp_server.test.ts` through the MCP client and in `agent_mcp_place_facts.test.ts` through the label counts.
- [x] Given a world whose Things were stored before this ticket, when thing correspondence runs again, then no stored
  Thing changes its id, position or observations.

## Risks / potential issues

- **Risk:** two sofas side by side merge into one. — **Mitigation:** openreality takes the same risk, and the review
  flag names a spread cluster. The measured-box floor keeps Space Setup furniture apart.
- **Risk:** a Quest box guessed from the 2D box at an assumed distance is badly sized, so its reach is wrong.
  — **Mitigation:** the 0.75 m cross-scan floor and 0.4 m within-scan floor. The proposed pre-merge corpus measurement remains open.
- **Risk:** stored observations grow by a box each. — **Mitigation:** about 120 bytes of JSON per observation, under
  `MAX_THINGS_PER_WORLD`.
- **Risk:** the new fields are ignored by the editor's Things list. — **Mitigation:** that is a non-goal. A later
  ticket can show `review` in the editor.

## Subtasks

1. [x] Types, and passing `obb` and `placement` through `detectionsFromMeta` and `measuredSightings`.
2. [x] The box in `thingLikesForScan`, with a test.
3. [x] The rule in `thingCandidates`, with its tests.
4. [x] The review flag, with its tests.
5. [x] Agent answers in the answer contract, output schemas, notes, docs, credit and `THIRD_PARTY.md`.
6. [ ] The corpus measurement, recorded here.
