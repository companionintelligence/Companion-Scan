> **Type:** Backend tooling and Docs
> **Wave:** 24-capture-and-solve-lessons
> **Branch:** `test/splat-bench`
> **Commit style:** `test(splat): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** 0002, for the held-out scores

## Goal

A harness, `npm run bench:splat`, trains each variant of our splat defaults on each scene of a local corpus of the
owner's scans, with 0002's held-out scores. It writes `docs/benchmarks/splat-train.md`, numbers only, listing the
variants that lose.

Defaults then change only on evidence, which is Scan3D's rule. This run's figures are also the "before" that 0006,
0007, 0008 and 0010 are judged against.

## Non-goals

- Do not change any default here. A variant that wins gets its own small ticket, citing the table.
- Do not commit scan data, frames, splats or local paths. The doc names scenes by neutral ids only.
- Do not queue jobs or touch a world. The harness calls the drivers directly, on copies of the sessions.
- Do not stop or restart services on beta-glass, or unload its models. The run sheet says what an operator may do,
  with the owner's yes.
- Do not average across scenes, or compare with Scan3D's or anyone else's numbers.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies.
  - The harness reuses the three drivers and their existing options: `runSplatTrain` (`trainIters`, `shDegree`),
    `runSpirulaTrain` (`quality`), and `runSplatKitTrain` (`quality`).
  - It also reuses the dataset builder's `minSharpness` (`server/splat/splat_train_dataset.ts`, line 169).
  - One option is added: `BuildDatasetOptions.seed?: boolean`, default true. When it is false, the seed cloud is not
    copied (the block at lines 404–422). It exists only to compare "seed" against "no seed".
  - No environment variable is added. Knobs are command-line flags, like `scripts/bench-models.mjs`'s run shape.
- **The script.** `scripts/bench-splat.ts`, run with `node scripts/bench-splat.ts` (Node 26 strips the types). The
  `package.json` script is `"bench:splat": "node scripts/bench-splat.ts"`.
  - Flags:
    - `--corpus <file>` (default `test-data/splat-bench/corpus.json`);
    - `--variants <id,…>`;
    - `--scenes <id,…>`;
    - `--repeat <n>`, for baselines, default 2;
    - `--dry-run`;
    - `--write-doc`.
  - Pure parts go in `scripts/lib/splat-bench-core.ts`, so node can test them: the variant table, the verdict rule and
    the doc renderer.
- **The corpus.** `test-data/splat-bench/corpus.json` is git-ignored by `.gitignore`'s `test-data/*` (line 98).
  - Each entry is `{ id, sessionDir, capturedWith, notes? }`. `capturedWith` is one of `'ios-app' | 'android-app' |
    'unity-quest' | 'webxr' | 'eighth-wall' | 'video-ingest' | 'photo-ingest'`.
  - At least 3 scenes, from at least 2 capture clients.
  - Ids are neutral, such as `room-a` or `walk-b`: never an address, a name or a scan's own title.
- **Work copies.** Each scene's session is copied once to `test-data/splat-bench/work/<id>/session/`. The JPEGs are
  hard-linked where the file system allows, and copied otherwise; `keyframes.jsonl` and the poses files are copied. So
  the builder's `brush-dataset/` and `spirula-dataset/` folders never land in the real session.
- **Variants.** Each changes one thing from its backend's baseline. Every run has `evalHoldout: true` (0002).

  | Id | Backend | Change from its baseline |
  |---|---|---|
  | `brush-base` | Brush | none: 15,000 iterations, SH 2, max resolution 1280, seed on, filter off |
  | `brush-30k` | Brush | `trainIters: 30000` |
  | `brush-sh3` | Brush | `shDegree: 3` |
  | `brush-noseed` | Brush | `seed: false` |
  | `brush-blur60` | Brush | `minSharpness: 60` |
  | `spirula-base` | Spirula | none: `3dgs`, quality medium, 15,000, SH 2 |
  | `spirula-low` | Spirula | `quality: 'low'` |
  | `splatkit-standard` | SplatKit | `quality: 'standard'` (the baseline, on a Mac only) |
  | `splatkit-high` | SplatKit | `quality: 'high'` |

  A variant whose tool is missing on the host is recorded as skipped, with the driver's own `skippedReason`.
- **Noise and verdicts.**
  - Each baseline runs `--repeat` times, 2 by default. Per scene and metric, the noise is the largest difference
    between the baseline's runs.
  - A variant **wins** on a scene when its PSNR beats the baseline mean by more than twice the noise, and neither SSIM
    nor LPIPS is worse by more than twice their noise.
  - It **loses** when its PSNR is worse by more than twice the noise.
  - Otherwise there is **no clear change**.
  - When a metric is missing, the verdict uses the metrics that are present, and the table says which.
- **Outputs.**
  - Each run writes `test-data/splat-bench/results/<yyyy-mm-dd>-<host>.json`, local only.
  - `--write-doc` regenerates `docs/benchmarks/splat-train.md`. It holds:
    - a header with the date, the commit, the GPU's name and VRAM, and each trainer's version;
    - one table per scene: variant, PSNR, SSIM, LPIPS, Gaussians, PLY MB, minutes and verdict;
    - each scene's noise;
    - a section, "Variants that lost".

    It holds no frames, no paths and no splats.
- **GPU share on beta-glass.** Runs there need the owner's go-ahead first. Its RTX 3070 (8 GB) is shared with
  `cscan-gdino`, about 1.9 GB, and Ollama's resident vision model, about 3.3 GB.
  - Before each run, the harness reads free VRAM with
    `nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits`.
  - Below `MIN_FREE_MB = 4096`, it stops with a message that names what holds the memory.
  - The run sheet in the doc's header tells an operator what they may do, with the owner's yes:
    `ollama stop <model>`, `systemctl --user stop cscan-gdino`, and how to start both again afterwards. It also says to
    run while the server's queue holds no GPU job.
- **Time.** Before starting, `--dry-run` lists the runs and estimates the total, from each scene's last baseline minutes
  or 10 minutes when there are none.

## Before implementation

- `scripts/bench-models.mjs`, which is this repo's benchmark convention.
- The three drivers' option types, and `buildBrushDataset`'s seed and blur logic (`server/splat/splat_train_dataset.ts`).
- 0002's `SplatHoldoutScores`.
- Scan3D's `docs/benchmarks.md` at `ba2def0`, for its habits: compare within one scene, measure noise, and list the
  losers.
- With the owner: which scans make the corpus, and when beta-glass's GPU may be used.

## Open questions & answers

- Q: Queue `splat-train` jobs on the server, or call the drivers? — A (proposed): call the drivers. The variants are
  driver options that a job does not expose, and the worlds stay untouched.
- Q: Which scenes? — A (proposed), owner to confirm:
  - the 2026-11-29 Quest room walk, 182 keyframes, `unity-quest`;
  - an iPhone walk, `ios-app`;
  - one video ingest, COLMAP-solved, `video-ingest`.
- Q: Quest scans read as session units. Does that matter for splats? — A (proposed): no. Held-out scores need no metres.
- Q: Are two baseline runs enough? — A (proposed): two is the minimum. Add a third for any scene whose PSNR noise is over
  0.5 dB, and note it.
- Q: Should the blur filter be measured at all, when Scan3D found that dropping blurred photos hurt? — A (proposed): yes.
  Our filter keeps a sharp frame per direction (`splat_frame_selection.ts`), which Scan3D's test did not, and our docs
  say it has never been measured.

## Files impacted

- New:
  - `scripts/bench-splat.ts`, `scripts/lib/splat-bench-core.ts`;
  - `tests/unit/node/splat_bench_core.test.ts`;
  - `docs/benchmarks/splat-train.md`, generated and committed with numbers only.
- Changed:
  - `server/splat/splat_train_dataset.ts`, for the `seed` option;
  - `package.json`, for `bench:splat` and a `test:splat-bench` script added to `verify`;
  - `docs/pipelines/splat-train.md`, a link to the benchmark;
  - `docs/factory/atlas.html`.

## Schema required

No stored schema. Types in `scripts/lib/splat-bench-core.ts`:

```ts
export type BenchBackend = 'brush' | 'spirula' | 'splatkit'
export interface BenchScene { id: string; sessionDir: string; capturedWith: string; notes?: string }
export interface BenchVariant { id: string; backend: BenchBackend; options: Record<string, unknown>; baseline: boolean }
export interface BenchRun {
  sceneId: string; variantId: string; repeat: number
  status: 'ok' | 'skipped' | 'error'; reason?: string
  psnr: number | null; ssim: number | null; lpips: number | null
  gaussians: number | null; plyBytes: number | null; minutes: number
  trainerVersion: string | null
}
export type Verdict = 'wins' | 'loses' | 'no-clear-change' | 'not-measured'
export const MIN_FREE_MB = 4096
export function verdictFor(variant: BenchRun[], baseline: BenchRun[]): { verdict: Verdict; noise: { psnr: number | null; ssim: number | null; lpips: number | null } }
export function renderBenchDoc(runs: BenchRun[], header: { date: string; commit: string; gpu: string; vramMb: number | null; trainers: Record<string, string | null> }): string
```

## Definition of Done

- [ ] `npm run bench:splat -- --dry-run` lists every run and its estimated time, with no GPU used.
- [ ] A real run on the owner's corpus fills `docs/benchmarks/splat-train.md`. Every scene has noise and verdicts, and
  the variants that lost are listed.
- [ ] No scan data, path or private name reaches the committed doc.
- [ ] 0006, 0007, 0008 and 0010 can cite this run's baselines as their "before".

## Tests

- [ ] `verdictFor`:
  - a gain over twice the noise wins;
  - a loss over twice the noise loses;
  - within the noise is no clear change;
  - a missing metric falls back to the others and says so.
- [ ] The variant table: each variant differs from its backend's baseline by exactly one option.
- [ ] `renderBenchDoc` is stable for fixed runs (a snapshot of a small table), and it rejects a scene id that holds a
  path separator or an `@`.
- [ ] The `seed: false` builder option leaves `sparse_pc.ply` and `ply_file_path` out (`splat_train.test.ts`).
- [ ] The VRAM check refuses below 4096 MB with the message that names what to free. Test it with a stubbed `nvidia-smi`
  output.

```
npm run typecheck:server
node --experimental-strip-types --no-warnings --test tests/unit/node/splat_bench_core.test.ts
node --test --test-concurrency=1 tests/unit/server/splat_train.test.ts
npm run bench:splat -- --dry-run
```

## Acceptance Criteria

- [ ] Given the owner's corpus of three scenes and a free GPU, when the harness runs every variant, then the doc gives
  each scene's table with PSNR, SSIM, LPIPS where present, Gaussians, size and time, and verdicts measured against that
  scene's own noise.
- [ ] Given a host without SplatKit, then the SplatKit variants are listed as skipped, with the driver's reason, and
  everything else still runs.

## Risks / potential issues

- **Risk:** a full run takes hours of shared GPU time on beta-glass, and blocks the Quest testing that depends on it.
  — **Mitigation:** the owner's go-ahead, `--scenes` and `--variants` to split the run, the time estimate, and the VRAM
  check.
- **Risk:** Brush gives no scores (0002's open question), so the Brush variants have no verdict. — **Mitigation:** they
  are recorded as not measured, with time, Gaussians and size still compared.
- **Risk:** three scenes say little in general. — **Mitigation:** verdicts are per scene, and the doc says how many
  scenes each verdict rests on. A default changes only on wins with no losses.
- **Risk:** hard links into a session let a trainer that writes beside its images change the originals.
  — **Mitigation:** the builder only symlinks, links or copies images into its dataset folder. The harness checks the
  originals' sizes and modification times before and after each scene, and fails loudly if any changed.

## Subtasks

1. [ ] The `seed` builder option, with its test.
2. [ ] `splat-bench-core.ts`: variants, verdicts and the doc renderer, with tests.
3. [ ] `bench-splat.ts`: corpus, work copies, VRAM check, runs, results JSON, `--dry-run` and `--write-doc`.
4. [ ] A real run on the owner's corpus, with the owner's go-ahead. Write the doc.
5. [ ] Docs links and the atlas.
