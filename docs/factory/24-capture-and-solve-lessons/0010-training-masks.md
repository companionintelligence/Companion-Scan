> **Type:** Backend
> **Wave:** 24-capture-and-solve-lessons
> **Branch:** `feat/splat-train-masks`
> **Commit style:** `feat(splat): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** 0002, for the held-out scores, and 0003, for the corpus. Step 2 also needs the owner's yes to a
> download.

## Goal

Keep the scanner's own hands, and people walking past, out of trained splats. Quest frames show the user's hands, and
phone walks catch passers-by. Today both are trained into the splat as smears and floaters.

With `payload.maskPeople: true`, `splat-train` gives each frame a mask that hides people and hands, and records what
it masked.
- **Step 1** uses boxes from the Grounding DINO service we already run. It needs no download.
- **Step 2** is SAM 2.1 masks inside those boxes. It needs the owner's yes, because the weights are a download.

## Non-goals

- Do not mask anything but people and hands: no sky, no mirrors, no screens.
- Do not delete or change keyframes. Masks live only in the training dataset.
- Do not use SAM 3, or any model under the SAM or DINOv3 licences. Scan3D measured SAM 2.1 with Grounding DINO as
  equal to SAM 3 on its people scene.
- Do not mask in the scanner, or before the vision model labels objects. Detection keeps seeing people; this is only
  for training.
- Do not make masking the default. It stays off until 0003's corpus shows it helps.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies:
  - **Detection.** Detection is the existing Grounding DINO client and service: `detectWithGroundingDino` and
    `GDINO_URL` in `server/grounding_dino.ts`, and `POST /detect` in `scripts/grounding_dino_server.py`. There is no
    second detection path.
  - **The switch.** `payload.maskPeople`, parsed beside `useRefinedPoses` in `server/main.ts`. No environment variable.
  - **The record.** A new optional `masks` field on `SplatTrainManifest` (`src/world/manifests.ts`).
  - **What counts as a person.** The agent MCP's list, `NOT_PLACE_CONTENTS`: person, people, man, woman, child, hand,
    arm, finger, face. It moves from `server/agent_mcp/place_facts.ts` to `src/shared/scene-labels.ts`, and
    `place_facts.ts` re-exports it, so the two lists can never drift.
- **Step 1: box masks.**
  - Each dataset frame goes to `/detect` with the prompt `MASK_PROMPT = 'person, hand, arm'` and the threshold
    `MASK_DETECT_THRESHOLD = 0.3`.
  - A box is kept when `normalizeThingLabel(label)` is in `NOT_PLACE_CONTENTS`.
  - Each box is padded by `MASK_BOX_PAD_SHARE = 0.05` of its own width and height on every side.
  - The mask is a single-channel 8-bit PNG at the JPEG's own size: 0 means ignore the pixel and 255 means train on it.
    That is Nerfstudio's `mask_path` convention, written with `sharp`.
  - A frame with more than `MAX_MASKED_SHARE = 0.6` masked is left out of training, and counted.
  - Detection runs one frame at a time on the one job slot. Its time is recorded.
- **Step 2: SAM 2.1.** Only after the owner agrees to the download. The ask names the variant, the file, its source,
  its size and its Apache-2.0 licence. Scan3D's download was 430 MB.
  - It extends the same service: `scripts/grounding_dino_server.py` gains `POST /segment`, which takes boxes and gives
    masks, behind the same `GDINO_URL`. This is not a new service.
  - The box masks above become SAM's prompts, and its masks replace them.
  - When `/segment` answers 404, because the service has no SAM, the run falls back to box masks and says so.
- **The dataset.** Per frame, `mask_path` is `masks/kf-NNNNN.png` in `transforms.json`.
- **Per trainer.** Each fact below is checked before it is pinned:
  - **Spirula.** `buildSpirulaArgs` (`server/splat/spirula_train.ts`) passes `--load-masks 1`, the flag Scan3D passes
    to Spirula v2026.11.12. Our documented release is v2026.8.28. If it lacks the flag, the run records
    `masks.used: false` with reason `'trainer-has-no-mask-flag'`.
  - **Brush.** Used only if its Nerfstudio loader (`brush-dataset/src/formats/nerfstudio.rs`) reads `mask_path`, or it
    treats an alpha channel as a mask. If it takes alpha, the dataset gets RGBA PNG copies instead of the symlinked
    JPEGs, only for the frames that have a mask. Otherwise it records `'trainer-has-no-mask-input'`.
  - **SplatKit.** Used only if the vendored trainer has a per-pixel loss mask. `TrainView.surfaceMask` marks measured
    surfaces and is not a loss mask. Otherwise it records `'trainer-has-no-mask-input'`.
- **Scoring.** Held-out views contain hands too. A score that counts masked pixels would rate masking as a loss.
  - So compare with 0002's scores (`SplatTrainManifest.holdout`) computed over unmasked pixels only, when the trainer
    evaluates with masks.
  - Otherwise label the scores "unmasked evaluation" in `docs/benchmarks/splat-train.md`, and add a visual check of
    the same held-out views.

## Before implementation

- Read these:
  - `server/grounding_dino.ts` (`detectRequestBody`, `detectionsFromReply`, `detectWithGroundingDino`);
  - `scripts/grounding_dino_server.py`, for its request fields and limits;
  - `NOT_PLACE_CONTENTS` and `measuredSightings` in `server/agent_mcp/place_facts.ts`;
  - `server/splat/splat_train_dataset.ts` and `server/splat/spirula_train.ts`.
- Run `spirula train --help-all` on the installed release, and record its mask flag and format here.
- Read Brush's Nerfstudio loader for `mask_path` or alpha.
- Confirm that the corpus (0003) has a Quest scan with hands in view, and a phone walk with a passer-by.
- Check the GPU budget on beta-glass with the owner before step 2. Grounding DINO uses 1.9 GB and a 4B Ollama model
  3.3 GB, of 8 GB.

## Open questions & answers

- Q: Boxes are coarse, since a hand's box hides the table under it. Is step 1 worth landing alone? — A (proposed): yes,
  behind the opt-in. Its record shows the share it hid, and 0003's corpus decides. Step 2 is the fix for coarseness.
- Q: Should masked frames still feed COLMAP or LingBot-Map poses? — A (proposed): yes, unchanged. Masks are only for
  training here, as with the blur filter (`docs/pipelines/splat-train.md`, "Blurred keyframes").
- Q: Does the trainer's own evaluation honour masks? — OPEN. Check Spirula's eval with `--load-masks`. The answer
  decides how the scores are read (see Scoring).

## Files impacted

- New:
  - `server/splat/splat_masks.ts` (detection calls, box masks, PNGs, the frame drop);
  - `tests/unit/server/splat_masks.test.ts`.
- Changed:
  - `server/splat/splat_train_dataset.ts`, `server/splat/spirula_train.ts`, `server/splat/splat_train.ts`,
    `server/splat/splatkit_train.ts` (skip reasons);
  - `server/main.ts`, `src/world/manifests.ts`;
  - `src/shared/scene-labels.ts`, `server/agent_mcp/place_facts.ts` (re-export);
  - `scripts/grounding_dino_server.py` (step 2), `tests/unit/python/` (step 2: its `/segment` test);
  - `docs/pipelines/splat-train.md`, `docs/operations/GPU_BACKENDS.md`, `docs/factory/atlas.html`.

## Schema required

```ts
// src/world/manifests.ts — on SplatTrainManifest (optional, present when payload.maskPeople was set)
export type SplatMaskSkip =
  | 'no-detection-service' | 'trainer-has-no-mask-flag' | 'trainer-has-no-mask-input'
export interface SplatMaskRecord {
  asked: true
  used: boolean
  reason?: SplatMaskSkip
  engine: 'gdino-box' | 'sam2.1'
  /** True when SAM was asked for but the service had no /segment, so boxes were used. */
  fellBack?: boolean
  framesChecked: number
  framesMasked: number
  /** Frames left out because more than MAX_MASKED_SHARE of them was masked. */
  framesDropped: number
  /** Mean masked share over the masked frames, 0 to 1. */
  meanMaskedShare: number
  elapsedMs: number
}
// server/splat/splat_masks.ts
export const MASK_PROMPT = 'person, hand, arm'
export const MASK_DETECT_THRESHOLD = 0.3
export const MASK_BOX_PAD_SHARE = 0.05
export const MAX_MASKED_SHARE = 0.6
```

`NerfstudioFrame` gains `mask_path?: string`.

## Definition of Done

- [ ] With `maskPeople`, every dataset frame is checked, masks are written for those with people or hands, and the
  manifest's `masks` says what was masked and dropped.
- [ ] Spirula trains with the masks, if its release takes them, and Brush and SplatKit record why not, if they cannot.
- [ ] Without `maskPeople`, the dataset is byte-identical to today's.
- [ ] Corpus figures with and without masks are recorded, labelled by how they were scored.
- [ ] Step 2 lands only after the owner's yes to the download.

## Tests

- [ ] Box masks from a canned `/detect` reply: the padding, a box clipped at the frame's edge, and an unknown label
  ignored.
- [ ] The frame drop over 0.6, and the counts.
- [ ] The PNG: 0 inside the boxes and 255 elsewhere, at the JPEG's size.
- [ ] No `GDINO_URL`: the run trains without masks and records `'no-detection-service'`.
- [ ] `NOT_PLACE_CONTENTS` is imported from `src/shared/scene-labels.ts` by both callers, and the agent MCP's tests
  still pass.
- [ ] `buildSpirulaArgs` adds `--load-masks 1` only with masks.
- [ ] Step 2: a `/segment` 404 falls back to boxes with `fellBack: true`.
- [ ] `world-hand-over` passes, since `server/main.ts` changed.

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/splat_masks.test.ts tests/unit/server/spirula_train.test.ts tests/unit/server/agent_mcp_place_facts.test.ts
npm run test:splat:unit
npm run spec:install && npm run spec:world
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given a Quest scan whose frames show the user's hands, when `splat-train` runs on Spirula with `maskPeople`, then
  the manifest counts the masked frames. The splat shows no hand smears where the frames did.
- [ ] Given a box with no Grounding DINO service, then the run still trains, and says why it did not mask.

## Risks / potential issues

- **Risk:** box masks hide real surfaces under a hand or a person. — **Mitigation:** the padding is small, frames that
  are mostly masked are dropped, and step 2 tightens the masks.
- **Risk:** Grounding DINO misses a hand, or names a doll a person. — **Mitigation:** the threshold is a constant to
  tune on the corpus, and the record shows the masked share.
- **Risk:** detection adds about 0.25 s per frame to the job slot (measured on the RTX 3070, `server/grounding_dino.ts`).
  — **Mitigation:** opt-in, and the time is in the record.
- **Risk:** SAM 2.1 does not fit in VRAM beside Grounding DINO and Ollama. — **Mitigation:** the owner checks the
  budget before step 2, with a smaller variant if needed.
- **Risk:** our Spirula release lacks the flag. — **Mitigation:** the skip reason, and a version bump only with the
  owner's OK and a checked sha256.

## Subtasks

1. [ ] Read the trainers' mask inputs, and record the flags and formats here.
2. [ ] Move `NOT_PLACE_CONTENTS` to `src/shared/scene-labels.ts`, with a re-export.
3. [ ] `splat_masks.ts`: detection, box masks, PNGs and the drop, with tests.
4. [ ] Dataset `mask_path`, the Spirula flag, and the skip reasons.
5. [ ] Corpus runs with and without masks, recorded.
6. [ ] Step 2, after the owner's yes: `/segment` in the service, the fallback, its tests.
7. [ ] Docs and the atlas.
