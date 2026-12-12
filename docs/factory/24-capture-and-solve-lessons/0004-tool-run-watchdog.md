> **Type:** Backend
> **Wave:** 24-capture-and-solve-lessons
> **Branch:** `fix/tool-run-watchdog`
> **Commit style:** `fix(runner): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** None. It shares `server/run_with_deadline.ts` with 0005, so the two land one at a time.

## Goal

Two changes to how the server runs its tools:

- A tool that stops printing is stopped after a set quiet time, instead of holding the one job slot until its deadline
  (2 to 3 hours for the trainers).
- Every stop takes the whole process tree, so a launcher's children can no longer keep running, or keep its pipes open.

The manifest says which of the three stops happened: the deadline, the watchdog, or the job's abort.

Today `runWithDeadline` (`server/run_with_deadline.ts`, lines 84–137) sends SIGKILL to the one process it started, and
only when the deadline fires. Its own header says a launcher's children survive that kill and can hold the pipes open.

> **Since this was written:** `processGroup` and the POSIX group kill in `server/subprocess.ts` landed with S-11 of the
> 2026-12-02 iOS review, as pinned below, for the Python runners only: panoptic, LingBot-Map, floor plan, splat-detect
> and SenseNova, not PhysAg3D (its `defaultSpawn` says why). The server also stops those groups when it is stopped,
> and at boot stops the ones a killed server left running, before it requeues their jobs (`stopProcessGroupsOnExit`,
> `stopLeftoverProcessGroups`, the records in `WORKER_GROUPS_DIR`; `tests/unit/server/process_groups.test.ts`,
> `tests/unit/server/worker_groups_server.test.ts`). Any runner given `processGroup` gets both. Each of those five
> workers also stops its own group when the server's end of its stdin pipe closes, so the workers of a server that is
> killed outright stop then, not at the next boot: the repo's three through `scripts/_exit_with_parent.py`, splat-detect
> and SenseNova, which are not this repo's code, under `server/exit_with_parent.ts`
> (`tests/unit/python/test_exit_with_parent.py`, `tests/unit/server/process_groups.test.ts`).
> The native tools (COLMAP, Brush, Spirula, splat-transform) are in a group of their own too now, and the server stops
> them when it stops and its next boot stops them, before it requeues their job, if it was killed:
> `server/run_with_deadline.ts` starts every deadline-bounded child as one once `server/main.ts` has called
> `groupRunsByDefault()` at boot, PhysAg3D's `execute.py` aside (`tests/unit/server/native_tool_stop.test.ts`,
> `tests/unit/server/run_groups_default.test.ts`). Still to do here: Windows (`taskkill`), an exit with the server for
> the native tools, which have no stdin watcher, so that one of a server killed outright stops at once and not at the
> next boot, the watchdog and `stopReason`.

## Non-goals

- Do not change any deadline or its `<TOOL>_TIMEOUT_MS` setting.
- Do not add an environment variable. The quiet times are constants in each runner, changed by editing them after a
  measurement.
- Do not add a Windows job object, which would need a native addon, or any other way to kill children if the server
  itself dies.
- Do not change what a finished run returns. `stdout` and `stderr` keep every byte, as now.
- Do not add a kill after a "done" marker. Spirula already exits on its own with `--keep-viewer-alive 0`
  (`server/splat/spirula_train.ts`).

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies. `runWithDeadline` is the one path
  every runner takes to a child, as its header and `server/subprocess.ts`'s header say. This extends it, and
  `Spawned` beneath it, and adds no second spawn helper.
- **The process tree.** `CommandOptions` (`server/subprocess.ts`) gains `processGroup?: boolean`. When it is true:
  - **POSIX.** `startChild` spawns with `detached: true`, so the child leads a new process group. `Spawned.kill(sig)`
    sends `process.kill(-pid, sig)`, falling back to the child alone when that throws `ESRCH`.
  - **Windows.** `detached` is not used, because it opens a console. `Spawned.kill()` runs
    `runCommandSync('taskkill', { args: ['/T', '/F', '/PID', String(pid)] })`, and falls back to `child.kill()` when
    taskkill is missing or fails.
  - Every kill takes the group: the deadline, the job's abort signal (today a SIGTERM to the child alone,
    `Spawned`'s constructor), and the watchdog.
- **Activity.** `Spawned` gains `lastOutputAt: number`, a `Date.now()` value set at start and on every `'data'` chunk
  from a piped stdout or stderr. `collect()` already listens for those chunks.
  - Any byte counts, so `\r` progress lines count too.
  - A stream that is not piped cannot be watched. Asking for a watchdog with neither stream piped throws a `TypeError`.
- **The watchdog.** `runWithDeadline` gains a sixth, optional parameter, `watch?: { noOutputMs?: number }`.
  - When `noOutputMs` is set, a timer checks every `min(noOutputMs / 4, WATCH_TICK_MAX_MS)`, where
    `WATCH_TICK_MAX_MS = 5_000`.
  - When `Date.now() - lastOutputAt > noOutputMs`, it kills the group with SIGKILL, waits `KILL_GRACE_MS` as the
    deadline path does, and returns.
- **The reason.**
  - `DeadlineOutput` gains `stopReason: 'deadline' | 'no-output' | 'aborted' | null`.
  - `timeoutReason` keeps its text. A watchdog stop reads `no output for 30 min`, from `describeBudget`.
  - Runners already put `timeoutReason` in the manifest's `error`. For example, Brush gives
    `brush no output for 30 min and was stopped`.
  - `PipelineManifestBase` (`src/world/manifests.ts`, lines 39–50) gains `stoppedBy?: 'deadline' | 'no-output' |
    'aborted'`.
  - A watchdog stop's `remediation` says: the tool printed nothing for `<n>`; check the GPU for a hang; re-run.
- **Defaults.** Every runner passes `processGroup: true`. These quiet times are untuned. The figures in brackets are
  Scan3D's `app/settings.json` values at `ba2def0`.

  | Runner | File | Deadline today | `noOutputMs` |
  |---|---|---|---|
  | Brush | `server/splat/splat_train.ts` | 3 h | 30 min (Scan3D train: 1800 s) |
  | Spirula | `server/splat/spirula_train.ts` | 3 h | 30 min |
  | SplatKit | `server/splat/splatkit_train.ts` | 45 min | 30 min |
  | COLMAP steps | `server/colmap/colmap_poses.ts`, `pose_refine.ts`, `colmap_joint.ts` | 2 h | 20 min (Scan3D COLMAP: 1200 s) |
  | LingBot-Map | `server/lingbot-map/lingbot_map.ts` | 2 h | 30 min (no Scan3D figure) |
  | Floor plan | `server/floor_plan.ts` | 10 min | off |
  | Panoptic scan | `server/panoptic/panoptic_scan.ts` | 1 h | 15 min (Scan3D masks: 900 s) |

  The floor-plan worker prints only once, at the end (`scripts/floor_plan_worker.py`, line 913), so a watchdog would
  stop a healthy run, and the 10-minute deadline already bounds it. If any other tool turns out to print nothing for
  long healthy stretches, its watchdog is off too, and this ticket says why.
- **Unchanged:** `runCapture`, the capability probes, which are short and keep today's behaviour, and every other caller
  of `spawnCommand`.

## Before implementation

- `server/run_with_deadline.ts` and `server/subprocess.ts`, all of each.
- The tests `tests/unit/server/wp-a2-run-with-deadline.test.ts` and `wp-j-run-with-deadline.test.ts`. They use `sh` and
  `sleep`, and are skipped on Windows.
- Each runner's spawn helper and deadline constant: `defaultSpawn` in `splat_train.ts` and `floor_plan.ts`,
  `spawnSolver` in `splatkit_train.ts`, and the COLMAP `spawn` in `colmap_poses.ts` (line 782).
- How often each tool prints in a healthy run:
  - Brush logs training steps to stderr;
  - Spirula prints progress on stdout;
  - SplatKit emits `progress` events (`SplatSolveCLI/main.swift`);
  - COLMAP prints per step;
  - for LingBot-Map and panoptic, read their workers.

  Record the longest quiet gap of a real run here, where a log shows one.

## Open questions & answers

- Q: Should the quiet times be settings? — A (proposed): no (ADR 0001). The deadline settings stay the outer bound,
  and a quiet time changes in code once a measurement says so.
- Q: Should an abort from the job pump take the tree too? — A (proposed): yes. Leaving a GPU child behind a
  cancelled job is the same fault as leaving one behind a deadline.
- Q: What about children left behind when the server itself crashes? — A (proposed): not in this ticket. SplatKit
  already passes `--exit-with-parent`. A detached group survives the server's own death on POSIX, which is a Risk.
  (Since then S-11 has done it for the Python workers: see the note at the top. The native tools are still open.)
- Q: Should a "done marker" trigger a kill after a grace period, as Scan3D does? — A (proposed): not now. No tool here
  keeps running after it is done, once Spirula's viewer is off.

## Files impacted

- New: `tests/unit/server/run_with_deadline_watchdog.test.ts`.
- Changed:
  - `server/subprocess.ts`, `server/run_with_deadline.ts`;
  - `server/splat/splat_train.ts`, `server/splat/spirula_train.ts`, `server/splat/splatkit_train.ts`;
  - `server/colmap/colmap_poses.ts`, `server/colmap/pose_refine.ts`, `server/colmap/colmap_joint.ts`;
  - `server/lingbot-map/lingbot_map.ts`, `server/floor_plan.ts`, `server/panoptic/panoptic_scan.ts`;
  - `src/world/manifests.ts`;
  - `docs/pipelines/splat-train.md`, a Troubleshooting row;
  - `docs/factory/atlas.html`.

## Schema required

```ts
// server/subprocess.ts
export interface CommandOptions {
  // …existing fields…
  /** Start the child as the leader of its own process group (POSIX) and kill the whole tree (taskkill /T on Windows). */
  processGroup?: boolean
}
export interface SpawnedCommand {
  // …existing members…
  /** Date.now() of the child's start or of its latest output chunk on a piped stream. */
  readonly lastOutputAt: number
}

// server/run_with_deadline.ts
export const WATCH_TICK_MAX_MS = 5_000
export type StopReason = 'deadline' | 'no-output' | 'aborted'
export interface DeadlineOutput extends CommandOutput {
  timeoutReason: string | null
  stopReason: StopReason | null
}
export async function runWithDeadline(
  bin: string,
  options: CommandOptions,
  deadlineMs: number,
  killGraceMs?: number,
  signal?: AbortSignal,
  watch?: { noOutputMs?: number },
): Promise<DeadlineOutput>

// src/world/manifests.ts, PipelineManifestBase gains:
  stoppedBy?: StopReason
```

## Definition of Done

- [ ] A tool that prints nothing for its `noOutputMs` is stopped, and its manifest says `stoppedBy: 'no-output'`, with
  the reason in `error`.
- [ ] A stop by deadline, watchdog or abort leaves no child or grandchild running, on Linux and on Windows.
- [ ] A healthy run that prints `\r` progress is never stopped by the watchdog.
- [ ] Every runner passes its pinned quiet time, or is pinned off with the reason.

## Tests

Stub children are `node -e` scripts run through `process.execPath`, so every new test runs on Windows and on Linux:

- [ ] **Quiet hang:** prints once, then sleeps. With `noOutputMs: 300` it is stopped within 300 + 2 × the tick, with
  `stopReason: 'no-output'` and the reason text.
- [ ] **Grandchild:** starts a sleeping grandchild that inherits the pipes, then hangs.
  - After a watchdog stop, and after a deadline stop, the grandchild's pid is gone: `process.kill(pid, 0)` throws
    `ESRCH`.
  - Together with the timing check below, this proves the run returned without waiting for pipes the grandchild held.
- [ ] **Progress:** writes `\r`-terminated progress every 50 ms for 1 s, then exits 0. It is not stopped, it returns
  code 0, and `stdout` holds every byte.
- [ ] **Abort:** the job's signal takes the tree, with `stopReason: 'aborted'`.
- [ ] **No watch asked:** `stopReason` is null on a normal exit, and the existing deadline tests pass unchanged.
- [ ] **Neither stream piped:** asking for a watchdog throws a `TypeError`.
- [ ] **Each runner:** passes `processGroup: true` and its pinned `noOutputMs` (through each runner's existing `_spawn`
  test seam, or by asserting the call).

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/run_with_deadline_watchdog.test.ts tests/unit/server/wp-a2-run-with-deadline.test.ts tests/unit/server/wp-j-run-with-deadline.test.ts
npm run test:splat:unit
npm run test:server   # on Windows: compare failures by name with main
```

## Acceptance Criteria

- [ ] Given a Brush run whose GPU hangs with no output, when 30 minutes pass, then the job fails with "no output for 30
  min", the queue moves on, and no Brush process is left.
- [ ] Given a COLMAP launcher that starts a child, when its deadline fires, then both are gone, and the run returns
  without waiting on the child's pipes.

## Risks / potential issues

- **Risk:** a healthy tool goes quiet for longer than its quiet time, for example a long COLMAP step or LingBot-Map
  loading a model, and is killed. — **Mitigation:** each tool's longest gap is checked before coding, the floor plan
  is off, and the reason names the watchdog so a false stop is easy to see and the constant easy to raise.
- **Risk:** a detached process group on POSIX outlives the server when the server crashes. — **Mitigation:**
  SplatKit's `--exit-with-parent` covers the longest GPU run on a Mac. For the rest, crash recovery does not clean
  them up, and this ticket records that. (Since then S-11 covers the Python workers' groups, at once and again at the
  next boot: the note at the top. A native tool given a group here would still need it.)
- **Risk:** `taskkill` is missing, or refused, on a locked-down Windows host. — **Mitigation:** fall back to
  `child.kill()`, as today, and log the fallback once.
- **Risk:** `lastOutputAt` lives on a hot path. — **Mitigation:** one `Date.now()` per chunk, which costs nothing next
  to copying the chunk.

## Subtasks

1. [ ] `processGroup` and the tree kill in `server/subprocess.ts`, with the grandchild test on both platforms.
2. [ ] `lastOutputAt`, the watchdog, and `stopReason` in `runWithDeadline`, with tests.
3. [ ] Each runner's quiet time, `processGroup`, `stoppedBy` and remediation.
4. [ ] The troubleshooting row in the docs, and the atlas.
