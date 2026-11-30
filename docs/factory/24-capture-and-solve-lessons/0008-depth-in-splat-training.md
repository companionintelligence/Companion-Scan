> **Type:** Backend
> **Wave:** 24-capture-and-solve-lessons
> **Branch:** `feat/splat-train-device-depth`
> **Commit style:** `feat(splat): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** 0002, for the held-out scores, and 0003, for the corpus and the before figures

## Goal

Give the splat trainers the depth that phones already measure. Opt-in builds store a depth map beside each keyframe
(`kf-NNNNN.depth`, `server/keyframe_depth.ts`), but no trainer reads it.

With `payload.useDepth: true`, `splat-train` turns each usable depth map into the trainer's depth input, and the
manifest records what was used and why the rest was not. The default changes only if 0003's corpus shows a win.

## Non-goals

- Do not change the default. Depth stays off unless the payload asks, until the measured figures say otherwise.
- Do not seed Gaussians from depth. Scan3D's dense seed cost 0.6 to 1.3 dB. Seeding is its own measured question.
- Do not use ARCore depth. Its registration is `'unverified'` (`src/shared/keyframe-depth.ts`), so the depth
  samples are not known to line up with the JPEG's pixels.
- Do not change how phones capture or upload depth, or the depth file format.
- Do not add a depth renderer to the server.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies:
  - The switch is a `splat-train` payload field, `useDepth`, parsed beside `useRefinedPoses` (`server/main.ts`,
    `payload?.['useRefinedPoses'] === true`). No environment variable.
  - The record is a new optional `depth` field on the existing `SplatTrainManifest` (`src/world/manifests.ts`).
  - The format is the one `src/shared/keyframe-depth.ts` declares. Nothing new is stored in the session.
- **Which depth maps are usable.** A frame's depth is used only when all of these hold:
  - its `kf-NNNNN.depth` exists, and its record's `depth` field passes `checkKeyframeDepth` again;
  - `registration` is `'color-frame'`, which today means `source` `'arkit'`;
  - the frame's scale mode is metric (`asScaleMode` on `KeyframeRecord.scaleMode` gives `'native-metric'` or
    `'webxr-metric'`), so millimetres and pose units agree;
  - the frame is in the dataset, after the blur filter and the refined-pose choice.
- **Samples.**
  - Drop samples beyond `DEPTH_MAX_RANGE_M = 5.0`, which is LiDAR's useful range.
  - Drop samples that sit on a depth jump: a neighbour differs by more than `DEPTH_EDGE_SHARE = 0.1` of the sample's
    depth.
  - `0` is "no depth", as in the format (`KEYFRAME_DEPTH_INVALID`).
- **The dataset.** Nerfstudio's own fields, which both trainers parse:
  - per frame, `depth_file_path` is `depths/kf-NNNNN.png`;
  - at the top of `transforms.json`, `depth_unit_scale_factor` is `0.001`;
  - the PNG is single-channel, 16-bit, in millimetres, written with `sharp`. It is resized to the training image's
    width and height with nearest-neighbour sampling, so a trainer never has to resize it and 0 stays 0.
- **Per trainer.** Each fact below is checked before it is pinned:
  - **Spirula.** `buildSpirulaArgs` (`server/splat/spirula_train.ts`) passes `--load-depths 1`. Scan3D passes the same
    flag as `--load-depths 0`, on Spirula v2026.11.12. Our documented release is v2026.8.28 (`docs/pipelines/splat-train.md`).
    If it lacks the flag, the run records `depth.used: false` with reason `'trainer-has-no-depth-flag'`. A version bump
    needs the owner's OK and the release's sha256.
  - **SplatKit.** The vendored trainer already takes LiDAR samples:
    - `CapturedFrame.lidarSamples` (`Sources/Capture/ARKitCaptureSession.swift`);
    - the surface mask (`TrainView.surfaceMask`);
    - the fused seed (`Sources/Trainer/Geometry/SeedFusion.swift`).

    But `SessionFolder.swift` notes that server sessions lack LiDAR depth. With `useDepth`, the driver
    (`server/splat/splatkit_train.ts`) passes the CLI a flag, `--use-depth`. Then `SessionFolder` reads each usable
    `.depth` into `lidarSamples`, at the trainer's own `lidarStride` (8). Our maps carry no confidence, so each sample
    takes the value medium (1).
  - **Brush.** It is used only if `brush-cli --help` or its Nerfstudio loader (`brush-dataset/src/formats/nerfstudio.rs`)
    takes a depth field. Otherwise the run records `depth.used: false` with reason `'trainer-has-no-depth-input'`, and
    training goes ahead without depth.
- **Measuring.**
  - Score with 0002's held-out PSNR, SSIM and LPIPS (`SplatTrainManifest.holdout`, a `SplatHoldoutScores`), on 0003's
    corpus, with depth on and off.
  - Splatify-Anything's figure, pixels more than 5% wrong, needs a depth render of each held-out view. The server
    cannot render splats, so we do not compute it.
  - In its place, `depthAgreement`: the share of held-out views' depth samples whose back-projected point has a
    Gaussian centre with opacity at least 0.5 within 5% of its depth. It is labelled a proxy everywhere it appears.
    Centres come from `readPlyCentres` (`server/splat/splat_ply_stats.ts`), extended with opacity.

## Before implementation

- Read these:
  - `server/splat/splat_train_dataset.ts`: `buildBrushDataset`, `KeyframeRecord`, `NerfstudioFrame`, `NerfstudioTransforms`;
  - `server/splat/spirula_train.ts`: `buildSpirulaArgs`;
  - `server/splat/splatkit_train.ts`, and `mobile/ios/SplatKit/Sources/SplatSolve/Core/SessionFolder.swift`;
  - `server/keyframe_depth.ts` and `src/shared/keyframe-depth.ts`;
  - `server/wp-a-keyframes.ts`, for how a frame's `depth` and `depthDropped` are recorded;
  - `src/world/scale-mode.ts`.
- Run `spirula train --help-all` on the installed release, and record its depth flags here. Then run one iteration on
  a dataset with `depth_file_path`, as `docs/pipelines/splat-train.md` did for camera models.
- Read Brush's Nerfstudio loader for a depth field.
- Find whether any corpus scan (0003) has ARKit depth. If none has, this ticket waits for one: an opt-in iPhone build,
  from `VITE_ENABLE_KEYFRAME_DEPTH`.

## Open questions & answers

- Q: Should ARCore depth be used, since a phone sends it? — A (proposed): no. Its registration is `'unverified'`, so
  its samples may not match the pixels they are trained against. A later ticket can verify it on a device and lift
  the rule.
- Q: Will Quest depth count? — A (proposed): yes, once a Quest source lands in `KEYFRAME_DEPTH_SOURCES` with
  `'color-frame'` registration, from the depth work in #330 and companion-unity#12 and #13. Nothing here is
  specific to ARKit.
- Q: Upsample the depth to the image size, or leave it on its own grid? — A (proposed): upsample with
  nearest-neighbour. Nerfstudio-format trainers differ on whether they resize, and nearest-neighbour adds no depth
  that was not measured.
- Q: Can we compute Splatify's metric? — OPEN. Only if a trainer writes depth renders of held-out views. Check
  Spirula's eval output and SplatKit's MVS depth path. Until then, `depthAgreement` is the proxy.

## Files impacted

- Changed:
  - `server/splat/splat_train_dataset.ts`, `server/splat/spirula_train.ts`, `server/splat/splatkit_train.ts`,
    `server/splat/splat_train.ts` (Brush skip reason);
  - `server/splat/splat_ply_stats.ts` (opacity);
  - `server/main.ts` (payload);
  - `src/world/manifests.ts`;
  - `mobile/ios/SplatKit/Sources/SplatSolve/Core/SessionFolder.swift`, `mobile/ios/SplatKit/Sources/SplatSolveCLI/`;
  - `docs/pipelines/splat-train.md`, `docs/factory/atlas.html`.
- New:
  - `server/splat/splat_depth_dataset.ts` (sample checks, PNG writing, `depthAgreement`);
  - `tests/unit/server/splat_depth_dataset.test.ts`.

## Schema required

```ts
// src/world/manifests.ts — on SplatTrainManifest (optional, present when payload.useDepth was set)
export type SplatDepthSkip =
  | 'not-asked' | 'no-depth-files' | 'trainer-has-no-depth-flag' | 'trainer-has-no-depth-input'
export interface SplatDepthRecord {
  asked: boolean
  used: boolean
  reason?: SplatDepthSkip
  trainer: 'brush' | 'spirula' | 'splatkit'
  /** Dataset frames that had a .depth file. */
  framesOffered: number
  /** Of those, frames whose depth went to the trainer. */
  framesUsed: number
  /** Frames left out, by why: 'unverified-registration' | 'not-metric' | 'failed-check' | 'no-valid-samples'. */
  framesRefused: Record<string, number>
  /** Samples kept of those read, over the used frames. */
  sampleShare: number
  /** Proxy, not Splatify's metric: see the ticket. Absent without held-out views. */
  depthAgreement?: { share: number; samples: number; toleranceShare: 0.05 }
}
// server/splat/splat_depth_dataset.ts
export const DEPTH_MAX_RANGE_M = 5.0
export const DEPTH_EDGE_SHARE = 0.1
export const DEPTH_UNIT_SCALE_FACTOR = 0.001
```

`NerfstudioFrame` gains `depth_file_path?: string`, and `NerfstudioTransforms` gains `depth_unit_scale_factor?: number`.

## Definition of Done

- [ ] `payload.useDepth: true` on an ARKit session with depth gives Spirula and SplatKit depth input. Brush gets it
  only if it has an input, and otherwise records why not.
- [ ] Every run with `useDepth` has a `depth` record. One without has none, and its dataset is byte-identical to
  today's.
- [ ] Before and after figures from 0003's corpus are recorded in `docs/benchmarks/splat-train.md`, whichever way they
  fall.

## Tests

- [ ] A synthetic 4×3 depth map: the 5 m cut, the edge drop and the 0 samples, and nearest-neighbour upsampling keeps
  0 as 0.
- [ ] Frame rules: an `'unverified'` map, a non-metric frame and a failed check are each refused and counted.
- [ ] `transforms.json` has `depth_file_path` and `depth_unit_scale_factor` only with `useDepth`. Without it, the
  file matches today's byte for byte.
- [ ] `buildSpirulaArgs` adds `--load-depths 1` only with depth, and Brush's skip reason is recorded.
- [ ] `depthAgreement` on a synthetic splat whose centres lie on a known plane.
- [ ] SplatKit: `SessionFolder` reads a `.depth` into `lidarSamples`. This is a package test on a Mac; this PC cannot
  run it.
- [ ] `world-hand-over` passes, since `server/main.ts` changed.

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/splat_depth_dataset.test.ts tests/unit/server/spirula_train.test.ts tests/unit/server/splat_train.test.ts
npm run test:splat:unit
npm run spec:install && npm run spec:world
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given an iPhone scan with depth from an opt-in build, when `splat-train` runs with `useDepth` on Spirula, then
  the manifest says how many frames gave depth. The held-out scores and `depthAgreement` sit beside those of the same
  run without depth.
- [ ] Given an ARCore scan with depth, then `framesUsed` is 0, and the reason says the registration is unverified.

## Risks / potential issues

- **Risk:** depth of the wrong scale or offset trains worse geometry than none. — **Mitigation:** only `'color-frame'`
  maps on metric frames, depth off by default, and the held-out scores decide.
- **Risk:** our release of Spirula has no depth flag. — **Mitigation:** the skip reason, and a version bump only
  with the owner's OK and a checked sha256.
- **Risk:** depth PNGs at full image size use disk. — **Mitigation:** they are written into the dataset folder, which
  is rebuilt per run, and the PNGs compress well. Record the size on the corpus.
- **Risk:** `depthAgreement` is mistaken for Splatify's metric. — **Mitigation:** it is called a proxy in the
  manifest docs, the benchmarks page and the answer text.
- **Risk:** SplatKit can only be checked on a Mac. — **Mitigation:** its part is a separate commit, and the ticket's
  boxes for it stay open until a Mac run.

## Subtasks

1. [ ] Read the trainers' depth inputs, and record the flags and formats here.
2. [ ] `splat_depth_dataset.ts`: frame rules, sample checks, PNG writing, with tests.
3. [ ] The dataset fields and the Spirula flag. Brush's input, or its skip.
4. [ ] SplatKit: the CLI flag and `SessionFolder` reading, tested on a Mac.
5. [ ] `depthAgreement`, and the manifest record.
6. [ ] Corpus runs with depth on and off. Record them, and the docs and the atlas.
