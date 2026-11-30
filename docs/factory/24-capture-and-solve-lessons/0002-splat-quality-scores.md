> **Type:** Backend
> **Wave:** 24-capture-and-solve-lessons
> **Branch:** `feat/splat-holdout-scores`
> **Commit style:** `feat(splat): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** None

## Goal

Let a `splat-train` run hold out every 8th frame and record how well the splat draws the frames it never saw. The
scores are PSNR, SSIM and LPIPS, wherever the trainer can compute them. They go on the run's manifest, and the editor
shows them on the splat's row.

Today no run records a score. That leaves 0003's benchmark, and any change to a default, with nothing to compare.

## Non-goals

- Do not change any training default. Holding frames out happens only when a job asks for it.
- Do not render splats on the server. Scores come from the trainer, or from renders the trainer writes to disk.
- Do not add an LPIPS network to the server. LPIPS is recorded only where a trainer computes it.
- Do not add a control to the editor for asking. 0003's harness and the job API ask; the editor only shows.
- Do not change `splat_quality.ts`'s verdict (`quality`). That judges the splat's shape, and this judges its pictures.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies. This extends existing records:
  - **`SplatTrainManifest`** (`src/world/manifests.ts`, lines 579–601) gains `holdout?` and `holdoutError?`. They follow
    the pattern of `quality` and `qualityError`: one or the other, never both.
    - `SpirulaTrainManifest` (`server/splat/spirula_train.ts`) and `SplatKitTrainManifest`
      (`server/splat/splatkit_train.ts`) are built from it with `Omit<…, 'tool' | 'params'>`, so they get both
      fields with no edit.
    - The Brush manifest is `SplatTrainManifestWithQuality` (`server/splat/splat_train.ts`), which gets them too.
  - **The request** is `payload.evalHoldout === true` on the existing `splat-train` job. `_runSplatTrainJob`
    (`server/main.ts`, line 5540) reads it beside `useRefinedPoses` and passes `evalHoldout` into `trainOpts`.
  - No environment variable is added.
- **Module.** `server/splat/splat_holdout.ts`, pure. It holds:
  - `SPLAT_HOLDOUT_EVERY = 8`;
  - one parser per trainer;
  - `holdoutRecord()`, which builds the manifest field.
- **How each trainer is asked, and where its scores come out.**
  - **SplatKit** (`scan-splat-solve`). The args gain `--holdout 8`
    (`mobile/ios/SplatKit/Sources/SplatSolveCLI/main.swift`, line 125, which takes 2 to 1000).
    - The `done` event on stdout then carries `holdout.heldOut.{psnr, ssim}` and `holdout.training.{psnr, ssim}`
      (main.swift, lines 272–290 and 490). `splatkit_train.ts` already reads the `done` event.
    - There is no LPIPS: record `lpips: null`, with `missing: ['lpips']`.
  - **Spirula.** The args gain Spirula's interval eval mode, which holds out every 8th view. Scan3D passes
    `--eval-mode interval` (`app/pipeline.py`, lines 1040–1068 at `ba2def0`, MIT) and reads the scores Spirula writes
    (lines 1097–1102).
    - Pin the exact flag, the interval, and the scores file's path and format from `spirula train --help-all` and one
      run on beta-glass, before coding. Record them in this ticket.
    - The driver already waits for Spirula to exit, so the evaluation that runs after training finishes.
  - **Brush.** It is asked with its eval split flag. `--eval-every` stays at `trainIters`, so eval runs once, at the
    end.
    - Pin the flag name (expected `--eval-split-every 8`) and where the scores come out, from `brush-cli --help` and one
      run.
    - **Path A, if Brush prints held-out PSNR and SSIM:** parse them.
    - **Path B, if it can only save its eval renders** (expected `--eval-save-to-disk`): compute PSNR and SSIM in a new
      pure module, `server/splat/image_scores.ts`.
      - Compare each render with its ground-truth frame, both decoded with `sharp` at the render's size.
      - PSNR is over RGB, capped at 100 dB.
      - SSIM is on luma, with an 11×11 Gaussian window, σ 1.5, K1 0.01, K2 0.03 and L 255 (Wang et al. 2004).
    - Either way, `lpips: null`.
    - If neither path is open, the manifest says so (below).
- **Recording.**
  - PSNR is rounded to 0.01. SSIM and LPIPS are rounded to 0.001.
  - `computedBy` is `'trainer'` or `'server'`.
  - `heldOutFrames` and `trainingFrames` are counts.
  - `heldOutFiles` lists the keyframe files when the trainer names them.
  - `colourCorrected: false`: Scan3D reports colour-corrected scores, so the numbers do not compare.
  - The trainer's version string comes from its version probe (`server/capabilities.ts`).
- **Asked, but not measured.** `holdoutError` is one sentence, for example: "Brush 0.3.0 printed no held-out scores and
  saved no eval renders." The run's `status` stays `'ok'`, because training succeeded.
- **Editor.**
  - `formatHoldoutScores(manifest)` goes in `src/viewer/splat-layer.ts`, shown where `formatFinishStats` (line 293) is
    shown. For example: "Held out 1 in 8 frames (12): PSNR 24.10 dB · SSIM 0.812".
  - It shows `holdoutError` when the run asked and could not measure, and nothing when the run did not ask.
- **Docs.** `docs/pipelines/splat-train.md` gains a section, "Held-out scores", with the request, each trainer's flags,
  and the colour-correction caveat.

## Before implementation

- `server/splat/splat_train.ts`: `resolveParams`, `buildBrushArgs` (lines 196–227), `defaultSpawn` and the `ok`
  manifest. Also `server/splat/spirula_train.ts` (`buildSpirulaArgs`) and `server/splat/splatkit_train.ts` (the `done`
  event).
- `mobile/ios/SplatKit/Sources/SplatSolveCLI/main.swift`: `--holdout`, `Quality`, and the `done` fields.
- On beta-glass, read-only and with the owner's go-ahead: `brush-cli --help` and `~/opt/spirula/spirula train --help-all`.
  Record what they say here.
- Scan3D's `app/pipeline.py`, lines 1040–1102 at `ba2def0`, through the GitHub API. Do not clone.
- `src/viewer/splat-layer.ts`, and the code that draws the splat row.

## Open questions & answers

- Q: Why opt in, and not score every run? — A (proposed): a held-out run trains on 7 frames in 8, so its splat is not
  the one a person would otherwise get. Scan3D keeps it off by default too.
- Q: Does Brush give scores at all? — OPEN. Answer it from `brush-cli --help` and one run, then choose path A or B. If it
  gives neither, Brush runs record `holdoutError`, and 0003 scores only Spirula and SplatKit.
- Q: Should the server compute scores for every trainer? — A (proposed): only from renders a trainer writes (path B). A
  splat renderer in Node is a separate project.
- Q: Which frames are held out? — A (proposed): whatever each trainer's own split takes, every 8th view. Record the
  files when the trainer names them.
- Q: Neighbouring video frames inflate held-out scores (Scan3D keeps test frames ±10 frames from training ones). Does
  that apply here? — A (proposed): less so. Live keyframes are spaced by movement, at least 0.30 m or 20°. 0003 notes
  any scene where that does not hold.

## Files impacted

- New:
  - `server/splat/splat_holdout.ts`;
  - `server/splat/image_scores.ts`, on path B only;
  - `tests/unit/server/splat_holdout.test.ts`.
- Changed:
  - `server/splat/splat_train.ts`, `server/splat/spirula_train.ts`, `server/splat/splatkit_train.ts`;
  - `server/main.ts`, for the payload;
  - `src/world/manifests.ts`;
  - `src/viewer/splat-layer.ts`, and the file that draws the splat row;
  - `docs/pipelines/splat-train.md`, `docs/factory/atlas.html`.

## Schema required

These extend `SplatTrainManifest`, so every backend's manifest gets them:

```ts
export interface SplatHoldoutScores {
  /** One frame in `every` was kept out of training. */
  every: number
  heldOutFrames: number
  trainingFrames: number
  /** The keyframe files held out, when the trainer names them. */
  heldOutFiles?: string[]
  /** On the held-out frames. Null when the trainer gives none (then `missing` names it). */
  psnr: number | null
  ssim: number | null
  lpips: number | null
  /** On the training frames, when the trainer reports them (SplatKit does). A wide gap means overfitting. */
  training?: { psnr: number | null; ssim: number | null }
  missing?: Array<'psnr' | 'ssim' | 'lpips'>
  computedBy: 'trainer' | 'server'
  /** Raw scores. Scan3D reports colour-corrected ones, so the two do not compare. */
  colourCorrected: false
  trainerVersion: string | null
}
// SplatTrainManifest gains:
  holdout?: SplatHoldoutScores
  /** Asked for and not measured: why. Present instead of `holdout`, never beside it. */
  holdoutError?: string
```

`SplatTrainRunOptions`, `SpirulaTrainRunOptions` and `SplatKitTrainRunOptions` each gain `evalHoldout?: boolean`.

## Definition of Done

- [ ] A SplatKit run with `evalHoldout` records held-out and training PSNR and SSIM. A Spirula run records the scores
  Spirula gives. A Brush run records scores, or a `holdoutError` that names what Brush lacks.
- [ ] A run without `evalHoldout` has the same arguments and manifest as before.
- [ ] The editor shows the scores, or the reason, on the splat's row.
- [ ] `splat-train.md` documents the request and each trainer's flags.

## Tests

- [ ] Parsers, on recorded text:
  - SplatKit's `done` event, with and without `holdout`;
  - Spirula's scores file, once it is pinned;
  - Brush's eval lines, or path B's render set;
  - a malformed or partial input gives `missing`, not a throw.
- [ ] Args. Each driver adds its split flag only when `evalHoldout` is true. Without it, its argument list is
  byte-identical to today's, against each driver's existing test.
- [ ] Manifest. `holdout` or `holdoutError`, never both, and `status` stays `'ok'` when scoring failed.
- [ ] `image_scores`, on path B only:
  - PSNR of an image against itself is capped at 100;
  - a known noise level gives the expected PSNR within 0.05 dB;
  - SSIM of identical images is 1.000, and SSIM falls as blur grows.
- [ ] Payload. `_runSplatTrainJob` passes `evalHoldout` through. Test it beside `useRefinedPoses`'s test.
- [ ] `world-hand-over` passes, because `server/main.ts` changed.

```
npm run typecheck:server && npx tsc --noEmit
node --test --test-concurrency=1 tests/unit/server/splat_holdout.test.ts tests/unit/server/splat_train.test.ts tests/unit/server/spirula_train.test.ts
npm run test:splat:unit
npm run spec:install && npm run spec:world
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given a SplatKit server on a Mac and a session of at least 40 keyframes, when `splat-train` is queued with
  `payload.evalHoldout: true`, then its manifest has `holdout.psnr` and `holdout.ssim` for the held-out frames, and the
  editor's splat row shows them.
- [ ] Given a Brush server whose Brush gives no scores, when the same job runs, then the splat trains as before and the
  row says why it has no score.

## Risks / potential issues

- **Risk:** a trainer update changes its output format, and the parser silently finds nothing.
  — **Mitigation:** parsers test against recorded output, an unparsable result becomes `missing` with the trainer's
  version, and the version is on the record.
- **Risk:** an exposure shift between frames lowers PSNR when the picture looks fine.
  — **Mitigation:** SSIM is recorded beside PSNR, and 0003 compares only within one scene.
- **Risk:** path B's renders and ground truth differ in size or crop. — **Mitigation:** compare at the render's size,
  and refuse with a reason when the aspect ratios differ.
- **Risk:** a scored splat is mistaken for the production one. — **Mitigation:** the row says "held out 1 in 8 frames"
  every time it shows a score.

## Subtasks

1. [ ] Pin the flags and output of Brush and Spirula on beta-glass, and record them here.
2. [ ] `splat_holdout.ts`, its parsers and tests.
3. [ ] Driver arguments and manifest fields for the three trainers. Path B's `image_scores.ts`, if Brush needs it.
4. [ ] The payload in `_runSplatTrainJob`, and `world-hand-over`.
5. [ ] The editor's splat row, the docs and the atlas.
