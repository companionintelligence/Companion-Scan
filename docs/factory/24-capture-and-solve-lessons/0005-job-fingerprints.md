> **Type:** Backend
> **Wave:** 24-capture-and-solve-lessons
> **Branch:** `feat/job-fingerprints`
> **Commit style:** `feat(jobs): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** None. It shares `server/run_with_deadline.ts` and the runners with 0004, so the two land one at a
> time.

## Goal

When a heavy job runs again and nothing it reads has changed, it finishes at once as "up to date" instead of redoing
minutes or hours of GPU work. Nothing it reads means its inputs, its settings, the results it builds on, the tool's
version and the models.

A crash or a half-written output can never pass for a finished run. Scan3D keeps a fingerprint per stage, made from
its parameters, inputs and earlier stages. This does the same, and also hashes tool and model versions, which Scan3D
leaves out.

## Non-goals

- Do not fingerprint light jobs. Only these five: `colmap-poses`, `lingbot-map-reconstruct`, `splat-train`,
  `floor-plan` and `panoptic-scan`.
- Do not share results between sessions or scans, or cache anything beyond the run's own manifest and outputs.
- Do not change how queued jobs are de-duplicated (`dedupeKeyFor`, `server/world/job_request.ts`, FN-148), the
  single-flight pump, or crash recovery (ADR 0003).
- Do not hash file contents. Stat data is enough, as in Scan3D's input signature.
- Do not add an editor control. The job's result text says "up to date", and `payload.force` reruns.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies.
  - `PipelineManifestBase` (`src/world/manifests.ts`, lines 39–50) gains `fingerprint?` and `outputs?`. Every
    pipeline manifest extends it.
  - The rerun request is `payload.force === true` on the existing five job types.
  - The tool's identity reuses the capability table's `VersionProbe` (`server/capabilities.ts`, line 245) and the
    runner lookups (`server/exec_probe.ts`, `runnerToolLookups`), so one probe defines each tool.
  - No new environment variable, job type or file.
- **Module.** `server/run_fingerprint.ts`, pure apart from `stat`, with:
  - `FINGERPRINT_VERSION = 1`;
  - `canonicalJson`, with keys sorted recursively and arrays kept in order;
  - `runFingerprint(spec)`, the sha256 hex of `canonicalJson` of
    `{ kind: 'run-fingerprint', version, jobType, settings, inputs, upstream, tool, models }`;
  - `fileStamp(path)`, giving `{ path, bytes, mtimeMs }`;
  - `upToDate(manifest, fingerprint)`.
- **What each job hashes.**
  - Input paths are relative to the session folder or to `SCANS_DIR`.
  - `settings` lists only the values that change the output, each named in a comment by the code that resolves it.
  - A device pin, such as `BRUSH_DEVICE` or `SPIRULA_DEVICE`, changes where a run happens, not what it makes, so it is
    left out.

  | Job | Inputs | Settings | Upstream | Tool | Models |
  |---|---|---|---|---|---|
  | `colmap-poses` | `keyframes.jsonl`, `kf-*.jpg` | the resolved feature type, matcher type, max image size and the rest of the runner's params | none | `colmap` | none |
  | `lingbot-map-reconstruct` | `keyframes.jsonl`, `kf-*.jpg` | the runner's resolved params | none | the Python interpreter, and `scripts/lingbot_map_worker.py` | the `LINGBOT_MAP_MODEL_PATH` checkpoint |
  | `splat-train` | `keyframes.jsonl`, `kf-*.jpg`, the poses file used, the seed cloud | the backend, its resolved `params`, `useRefinedPoses` and `evalHoldout` (0002) | the fingerprint of whichever of `colmap-poses`, `lingbot-map-reconstruct` and `pose-refine` supplied the poses or seed | `brush`, `spirula` or `splatkit` | none |
  | `floor-plan` | the cloud or the scan's sidecar (scene-planes), `keyframes.jsonl` | `minWallM` and the fit's params | `lingbot-map-reconstruct` and `panoptic-scan`, when used | the Python interpreter, and `scripts/floor_plan_worker.py` | none |
  | `panoptic-scan` | `keyframes.jsonl`, `kf-*.jpg` | the device kind and model id | none | the Python interpreter and its worker | the Mask2Former checkpoint |

- **Tool identity.** `{ id, path, bytes, mtimeMs, version }`.
  - `version` is the probe's parsed string when the tool has a real version: Brush `--version`, Spirula `--version`,
    COLMAP `help`.
  - Otherwise it is null. SplatKit's `--check` answers `ready`, which is not a version.
  - A binary's size and mtime catch an upgrade in place.
  - Probes are cached per process, keyed by path, size and mtime.
- **The skip.** Each of the five `_run*Job` functions (`server/main.ts`, lines 4682, 4881, 4976, 5144 and 5540)
  computes the fingerprint before it calls its driver. The job skips the run when all of these hold:
  - `payload.force !== true`;
  - the manifest's `status` is `'ok'`;
  - its `fingerprint.sha256` matches;
  - every `outputs` entry still exists with the same `bytes` and `mtimeMs`.

  The job then completes with the result "Up to date: nothing this job reads has changed since `<createdAt>`." It lists
  the same artifacts, rebuilt from the manifest, and fires no auto-chain. For `splat-train` that means no `splat-finish`.
  A manifest without a fingerprint, written before this ticket, never matches, so it reruns once.
- **A crash never looks done.**
  - Today each driver writes its manifest only at the end (`finishRun` and `writeRunnerManifest`,
    `server/run_with_deadline.ts`, lines 245–273), and never removes the old one first. A rerun that dies part-way
    leaves the previous run's `ok` manifest beside half-written outputs.
  - Each driver now unlinks its own manifest before it writes any output. It records `outputs`, with each written
    file's bytes and mtime, and writes the manifest last, as now.
  - Crash recovery requeues the job at boot (`server/main.ts`, line 4291), it finds no manifest, and it reruns.
- **`world-hand-over`** covers `server/main.ts`, so its check runs.

## Before implementation

- The five `_run*Job` functions, `claimSessionJob` (line 6110), `commitWorldJob` and the auto-chain code in
  `_runSplatTrainJob`.
- Each driver's manifest writing, and the paths it writes.
- `server/capabilities.ts` (`VersionProbe`, `ToolSpec` and the probes), and `server/exec_probe.ts`
  (`runnerToolLookups`, `locateTool`).
- `server/world/job_request.ts` (`dedupeKeyFor`), and ADR 0003's crash-recovery steps.

## Open questions & answers

- Q: Why stat data and not content hashes? — A (proposed): hashing hundreds of JPEGs costs seconds per job. A file that
  is touched but unchanged makes the job rerun, which is the safe mistake, and Scan3D signs its inputs the same way.
- Q: Should a job's own code version count? — A (proposed): yes, through `FINGERPRINT_VERSION` per job type. Raise it in
  any change that alters what the job makes. Hashing the server's source would rerun everything on every deploy.
- Q: Settings read from the environment, such as `BRUSH_TRAIN_ITERS`? — A (proposed): the resolved value is what is
  hashed, wherever it came from, through each driver's `resolveParams`.
- Q: Should an up-to-date skip re-list artifacts? — A (proposed): yes, rebuilt from the manifest, so the editor shows
  the same links. It fires no chained job.
- Q: Should anything outside these five be fingerprinted? — A (proposed): not now. The rest are fast, or have no
  external tool.

## Files impacted

- New:
  - `server/run_fingerprint.ts`;
  - `tests/unit/server/run_fingerprint.test.ts`, `tests/unit/server/job_fingerprint_skip.test.ts`.
- Changed:
  - `server/main.ts`, the five runners;
  - `server/colmap/colmap_poses.ts`, `server/lingbot-map/lingbot_map.ts`, `server/splat/splat_train.ts`,
    `server/splat/spirula_train.ts`, `server/splat/splatkit_train.ts`, `server/floor_plan.ts`,
    `server/panoptic/panoptic_scan.ts`: unlink at start, and `outputs`;
  - `server/capabilities.ts`, to export the version probe for reuse;
  - `src/world/manifests.ts`;
  - `docs/architecture.md`, its job section;
  - `docs/factory/atlas.html`.

## Schema required

```ts
// src/world/manifests.ts, PipelineManifestBase gains:
  fingerprint?: RunFingerprint
  /** The files this run wrote, as they were when it finished. */
  outputs?: RunOutput[]

export interface RunFingerprint {
  sha256: string
  version: number
  /** How many input files went in, for a reader; the hash covers them all. */
  inputs: number
  tool: { id: string; version: string | null } | null
  models: string[]
}
export interface RunOutput { path: string; bytes: number; mtimeMs: number }

// server/run_fingerprint.ts
export const FINGERPRINT_VERSION = 1
export interface FingerprintSpec {
  jobType: WorldJobType
  settings: Record<string, unknown>
  inputs: Array<{ path: string; bytes: number; mtimeMs: number }>
  upstream: string[]
  tool: { id: string; path: string; bytes: number; mtimeMs: number; version: string | null } | null
  models: Array<{ id: string; bytes?: number; mtimeMs?: number }>
}
export function canonicalJson(value: unknown): string
export function runFingerprint(spec: FingerprintSpec): RunFingerprint
export function upToDate(manifest: PipelineManifestBase | null, fingerprint: RunFingerprint, stat: (path: string) => Promise<RunOutput | null>): Promise<boolean>
```

## Definition of Done

- [ ] A second `splat-train` on an unchanged session completes as up to date in under a second, lists the same
  artifacts, and chains no `splat-finish`.
- [ ] Changing an input, a setting, an upstream result, the tool's binary or a model makes it run again, and so does
  `payload.force`.
- [ ] A run that dies part-way leaves no `ok` manifest, and its requeued job reruns.
- [ ] The other four job types behave the same way.

## Tests

- [ ] `canonicalJson`: key order doesn't matter, array order does, and `undefined` is left out.
- [ ] `runFingerprint` changes for each of: an input's bytes, an input's mtime, a setting, an upstream fingerprint, the
  tool's version, the tool's binary mtime, and a model file. It stays the same when the device pin changes.
- [ ] `upToDate`:
  - false with no manifest, or with an `error` manifest;
  - false with no fingerprint, or a different one;
  - false when an output is missing or has a different size or mtime;
  - true otherwise.
- [ ] `job_fingerprint_skip`, through the drivers' `_spawn` test seams:
  - run twice, and the second run spawns nothing and chains nothing;
  - `force` spawns again;
  - a truncated `.splat.ply` makes it rerun;
  - a driver that throws part-way leaves no manifest.
- [ ] `world-hand-over` passes.

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/run_fingerprint.test.ts tests/unit/server/job_fingerprint_skip.test.ts
npm run test:splat:unit
npm run spec:install && npm run spec:world
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given a session whose splat trained yesterday, when someone queues `splat-train` again with nothing changed, then
  the job finishes at once with "Up to date …" and the editor shows the same splat.
- [ ] Given the same session after a Brush upgrade, then the job trains again, and the new manifest names the new
  version.

## Risks / potential issues

- **Risk:** a setting that changes the output is left out of `settings`, so a real change is skipped.
  — **Mitigation:** each runner lists its settings beside `resolveParams`, a test fails when a resolved param is not
  hashed, and `force` is always there.
- **Risk:** a file system with coarse mtimes (FAT, exFAT: 2 s) misses a rewrite of the same size within the same
  window. — **Mitigation:** sizes usually differ, the window is small, and `force` reruns.
- **Risk:** unlinking the manifest at start leaves the editor showing no splat while the rerun trains.
  — **Mitigation:** the outputs stay until they are overwritten. The splat row reads the PLY and shows "training" from
  the job, and only the manifest's stats are missing for the length of the run.
- **Risk:** version probes add a spawn per job. — **Mitigation:** they are cached per binary stamp. A cold probe costs
  well under a second.

## Subtasks

1. [ ] `run_fingerprint.ts`, with tests.
2. [ ] Unlink at start, and `outputs`, in the seven drivers, with the crash test.
3. [ ] The skip in the five runners, with the artifact rebuild, no chaining, and `force`.
4. [ ] The version probe exported from capabilities, and its cache.
5. [ ] `world-hand-over`, the docs and the atlas.
