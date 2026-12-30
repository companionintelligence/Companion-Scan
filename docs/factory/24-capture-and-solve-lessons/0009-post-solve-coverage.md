> **Type:** Backend and Frontend
> **Wave:** 24-capture-and-solve-lessons
> **Branch:** `feat/capture-coverage`
> **Commit style:** `feat(coverage): summary`
> **Design:** this ticket is the spec. The algorithm is translated from Scan3D's `app/coverage.py` at `ba2def0` (MIT).
> **Dependencies:** None. It reads a trained splat when there is one.

## Goal

After a solve, show where a scan saw too little: too few photos, or photos from one direction only. Then say where to
stand to fix it.

A new `capture-coverage` job judges the scan's surfaces against the cameras that saw them and writes
`<base>.coverage.json`. The editor gets a Coverage layer that marks the weak regions on the splat and on the room
map, each with a "stand here" marker and a "nearest photo" jump. Scan3D's version of this was checked against real
scans: 20 of 30 tiles it rated weak were broken, against 3 of 30 rated strong.

## Non-goals

- Do not change capture, or the scanner's live coverage row.
- Do not rescan, re-solve or queue anything for the person. The answer says where to stand, and the person decides.
- Do not use lens distortion. Scan3D ignores it here, and our datasets are pinhole.
- Do not judge a scan that has no surfaces to judge. That gets a skip, with the job that would provide them.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies, so here is what was searched:
  - `splat-train`'s `quality` verdict (`server/splat/splat_quality.ts`) judges a splat's extent, not what each camera
    saw;
  - `floor-plan` and `panoptic-*` produce surfaces and labels, not view counts;
  - the scanner's coverage row counts missing areas live and stores nothing;
  - the training blur filter's coverage groups (`server/splat/splat_frame_selection.ts`) protect frames, but judge no
    surface.

  None answers "which surfaces were seen from where", so this adds one `WorldJobType`, `'capture-coverage'`, in
  `src/world/types.ts`. It is wired into both switches of the job pump in `server/main.ts`.
  - It is queued by hand: from the Coverage layer, or from the Queue-Job dropdown.
  - It is also queued by `splat-train` when that job's payload has `coverage: true`.
  - There is no auto-chain and no environment variable.
- **Module.** `server/splat/capture_coverage.ts`, pure apart from reading files.
  - Its header carries Scan3D's MIT notice, the copyright line copied from that repository's `LICENSE` at `ba2def0`.
  - `THIRD_PARTY.md`'s "Not in any manifest" table gains a row: Scan3D's capture coverage, translated into
    `server/splat/capture_coverage.ts`, MIT.
- **Surfaces**, from the first source that has any:
  1. **The trained splat** (`<base>.splat.ply`). Gaussian centres with opacity at least 0.05, where opacity is the
     sigmoid of the stored logit. Read with `readPlyCentres` (`server/splat/splat_ply_stats.ts`), extended to return
     opacity.
  2. **The LingBot-Map cloud** (`lingbot-map.point-cloud.ply`), each point at opacity 1.
  3. **The faces of the scan's object boxes**, from the sidecar's `obb` through `readSidecarDetections`, sampled at
     the voxel size. The answer then says it judged objects only.
- **Cameras.**
  - For a Brush or Spirula splat: the poses and intrinsics the trainer used, from its dataset's `transforms.json`. These
    are in the splat's own frame.
  - Otherwise: `keyframes.jsonl` through `readKeyframes` and `deriveIntrinsics` (`server/splat/splat_train_dataset.ts`).
  - A SplatKit splat stands turned 180° about Z (`docs/pipelines/splat-train.md`, "SplatKit on a Mac"), and the
    cameras are turned the same way.
  - At most `MAX_COVERAGE_CAMERAS = 400`, spread evenly in time. The answer says how many were dropped.
- **The algorithm**, translated, with its constants unchanged:
  - **Voxels.** 110 cells along the longest side. A cell with total opacity under 0.25 is dropped. A cell blocks the
    view when its total is at least 1, or when one Gaussian in it is at least 0.7.
  - **Aim point.** For each camera, the median depth of the nearest surfaces in an 8 × 8 grid over the middle 40% of
    its image.
  - **What is judged.** The box around the aim points from the 2nd to the 98th percentile, widened by half the subject
    distance. Anything outside it reads "not judged".
  - **Seen.** A voxel is seen when it is in the picture, and lies between 0.02 × the subject distance and 3 × the
    scene depth. It must also pass a per-camera z-buffer of at most 320 px, with a tolerance of
    max(pixel, voxel) / tan 10° plus one voxel.
  - **Angular bins.** 24: 8 compass sectors × 3 elevation bands.
  - **Levels.**
    - *strong*: at least 8 photos, from at least 3 bins;
    - *weak*: fewer than 3 photos (`'few'`), or all from one bin (`'one-side'`);
    - *not seen*: no photo (`'unseen'`);
    - everything else is *fair*.
  - **Regions.** Touching weak voxels, 26 neighbours, of at least 30 voxels. Keep the top 5 by opacity.
  - **Where to stand.**
    - Candidates sit on rings at the median camera height, 0.25 to 1.2 × the subject distance out, every 15°.
    - A candidate must be clear of surfaces, and have a clear line to at least half of 12 sampled voxels of the region.
    - The score favours a new direction for `'one-side'` and the already open side for `'few'`.
    - If no candidate qualifies, the higher rings are tried, and the result is marked as needing a raised position.
- **Our change to the candidates.** Our scans walk through rooms; Scan3D's circle round an object. So a candidate must
  also be inside the scan's known floor:
  - the floor-plan file's rooms, or the floor planes;
  - else the walk's footprint cells.

  The candidate must also lie at least 0.3 m from every wall segment. This is the one deviation from Scan3D, and the
  answer says the candidate was chosen on the floor the scan saw.
- **Units.** Every threshold is relative to voxel size and subject distance, so a frame in session units is judged
  the same way. Distances in the answer carry the frame's units.
- **The editor.** A **Coverage** row in the selected scan's **Advanced** > **Splat tools**:
  - a button that queues the job;
  - weak and unseen regions drawn as a `THREE.InstancedMesh` of voxel boxes over the splat, in vermillion for weak,
    yellow for fair and blue for strong. A cap of 20,000 instances, weakest first;
  - a sentence per region, a "stand here" camera frustum, and a "nearest photo" button that opens that keyframe in
    the existing scanned-images layer;
  - on the room map, each region's footprint drawn as a hatched polygon.

  Placement reuses the transform `src/viewer/splat-layer.ts` applies to the splat. It is shared, not derived again.

## Before implementation

- In Scan3D at `ba2def0`, read these with the GitHub tools: `app/coverage.py` all of it, `app/web/viewer3d.js`
  (lines 35 to 40, 171 to 208 and 565 to 630), `app/web/jobview.js` (lines 561 to 598) and `app/tests/test_coverage.py`.
- In our code: `server/splat/splat_ply_stats.ts`, `server/splat/splat_quality.ts`, `readKeyframes` and
  `deriveIntrinsics` in `server/splat/splat_train_dataset.ts`, the job pump's two switches in `server/main.ts`, and
  `src/viewer/splat-layer.ts`, `layer-rows.ts`, `map-panel.ts` and `schematic-map.ts`.
- If wave 21's 0005 has moved the schematic map's drawing to `src/shared/schematic-map.ts`, edit it there.

## Open questions & answers

- Q: Should coverage run after every `splat-train` on its own? — A (proposed): no. Only when asked, either from the
  layer or with `payload.coverage`. A run costs CPU time on the one job slot, and nothing yet reads the result
  automatically.
- Q: Room scans walk inside the room, unlike Scan3D's object circles. Do its aim-point and ring rules still hold?
  — OPEN. Measure on 0003's corpus, and record the share of suggested spots a person could actually stand on. If the
  rings fail indoors, candidates come from the walk's own footprint instead.
- Q: Recolour the Gaussians themselves, as Scan3D does? — A (proposed): no, voxel boxes over the splat. SparkJS
  recolouring per Gaussian is not in our viewer today, and the boxes work for a cloud or object-box source too.

## Files impacted

- New:
  - `server/splat/capture_coverage.ts`, `tests/unit/server/capture_coverage.test.ts`;
  - `src/viewer/coverage-layer.ts`, `tests/unit/node/coverage_layer.test.ts`.
- Changed:
  - `src/world/types.ts` (`WorldJobType`), `src/world/manifests.ts`;
  - `server/main.ts`, `server/splat/splat_ply_stats.ts`;
  - `src/viewer/viewer.ts`, `viewer.html`, `src/viewer/map-panel.ts`, and the schematic map;
  - `THIRD_PARTY.md`, `docs/pipelines/splat-toolbox.md`, `docs/product/UI_MANUAL.md`, `docs/factory/atlas.html`.

## Schema required

```ts
// src/world/manifests.ts
export type CoverageLevel = 'strong' | 'fair' | 'weak' | 'unseen' | 'not-judged'
export type CoverageReason = 'unseen' | 'few' | 'one-side'
export interface CoverageRegion {
  id: string
  reason: CoverageReason
  voxels: number
  /** Centre and size, in the surface source's frame and units. */
  center: [number, number, number]
  size: [number, number, number]
  sentence: string
  standAt: { position: [number, number, number]; lookAt: [number, number, number]; raised: boolean } | null
  /** The keyframe file nearest the region, to open from the editor. */
  nearestPhoto: string | null
}
export interface CaptureCoverageManifest extends PipelineManifestBase {
  tool: 'capture-coverage'
  surfaceSource: 'splat' | 'lingbot-map' | 'object-boxes'
  frame: 'splat' | 'scan'
  voxelSize: number
  camerasUsed: number
  camerasDropped: number
  /** Voxels per level. */
  levels: Record<CoverageLevel, number>
  regions: CoverageRegion[]
  /** Path of `<base>.coverage.json`, which holds the voxel grid and levels the editor draws. */
  coveragePath?: string
}
export const MAX_COVERAGE_CAMERAS = 400
```

`WorldJobType` gains `'capture-coverage'`.

## Definition of Done

- [ ] `capture-coverage` judges a splat, a LingBot-Map cloud or the object boxes, in that order, and writes the
  manifest and `<base>.coverage.json`.
- [ ] The Coverage layer draws the levels and regions, the "stand here" frustum and the "nearest photo" jump, at
  phone width as well as desktop.
- [ ] A scan with nothing to judge gets a skip with a remediation, never an error.

## Tests

- [ ] Scan3D's own synthetic cases, translated:
  - a wall hidden behind another comes out weak, and would be counted as seen without the z-buffer;
  - cameras bunched within 4° are never strong;
  - the suggested spot lands behind the wall;
  - an object in a large street is judged at its own scale;
  - NaN values are skipped.
- [ ] Room case: a synthetic room walked along one side marks the far wall `'one-side'`, and the spot lies inside the
  room, at least 0.3 m from the walls.
- [ ] The surface source order, and the object-box fallback note.
- [ ] The camera cap at 400, and its count of dropped cameras.
- [ ] Timing: a generated 1M-Gaussian splat with 400 cameras finishes in under 60 s on this PC. Log the time.
- [ ] Coverage layer helpers: instance colours, the 20,000 cap, and the region sentence.
- [ ] `world-hand-over` passes, since `server/main.ts` changed.

```
npm run typecheck:server && npx tsc --noEmit && npm run typecheck:tests
node --test --test-concurrency=1 tests/unit/server/capture_coverage.test.ts
node --experimental-strip-types --no-warnings --test tests/unit/node/coverage_layer.test.ts
npm run spec:install && npm run spec:world
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given a splat of a room walked along one side, when the owner opens the Coverage layer, then the far side is
  marked weak with "one direction only". It shows a spot to stand and the nearest photo of it.
- [ ] Given a Quest scan with only object boxes, then the answer says it judged objects only, and lists the objects
  seen from one side.

## Risks / potential issues

- **Risk:** Scan3D's thresholds were tuned on object captures, so they misjudge rooms. — **Mitigation:** the corpus
  measurement in the Open questions, and the floor-bound candidates.
- **Risk:** floaters behind the cameras count as surfaces. — **Mitigation:** the 0.25 total-opacity cut, and the judged
  box around the aim points.
- **Risk:** a large splat is slow on the one job slot. — **Mitigation:** the voxel grid, the camera cap, and the timing
  test.
- **Risk:** the overlay crowds a phone-width editor. — **Mitigation:** the layer is off until it is opened, and has the
  instance cap.
- **Risk:** porting Scan3D's code without its notice. — **Mitigation:** the header and the `THIRD_PARTY.md` row are
  subtasks, checked in review.

## Subtasks

1. [ ] Read Scan3D's coverage code and tests, and copy its notice.
2. [ ] Surface sources and cameras, with tests.
3. [ ] Voxels, the z-buffer, bins and levels, with Scan3D's synthetic tests.
4. [ ] Regions and "where to stand", with the floor rule.
5. [ ] The job type, the manifest and the pump wiring.
6. [ ] The Coverage layer and the room map marks.
7. [ ] Corpus check, docs, `THIRD_PARTY.md` and the atlas.
