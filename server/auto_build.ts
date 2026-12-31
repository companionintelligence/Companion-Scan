/**
 * What the server makes of a saved walk by itself: the 3D model, from which a floor plan follows, then photo-real 3D.
 *
 * Someone who scans their home once should not have to find a page of things to make. But the job queue runs one long job
 * at a time (ADR 0003), so a build started as the first room is saved would hold up the map of the second. These wait
 * until nobody has scanned for a while and nothing is queued, and go in one at a time, so a room saved meanwhile waits for
 * one build at most.
 *
 * What waits here is kept in memory. A restart forgets it, and Make it on the Room page makes the same things.
 *
 * tests/unit/server/auto_build.test.ts
 */
import type { WorldJobType } from '../src/world/types.ts'

/** Minutes with no scanning before the first build, unless SCAN_BUILD_AFTER_MIN says otherwise. */
export const AUTO_BUILD_AFTER_MIN = 5
/** How often the queue is looked at while builds wait and something else runs. */
const LOOK_AGAIN_MS = 30_000
/** The most walks that wait: well past the rooms of a home. The oldest is let go. */
const MAX_WAITING = 64

export type AutoBuildType = Extract<WorldJobType, 'lingbot-map-reconstruct' | 'splat-train'>

/** `SCAN_BUILD_AFTER_MIN` in milliseconds, or null when it is 0: nothing is made without being asked for. */
export function autoBuildAfterMs(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return AUTO_BUILD_AFTER_MIN * 60_000
  const minutes = Number(raw)
  if (minutes === 0) return null
  return Number.isFinite(minutes) && minutes > 0 ? Math.min(minutes, 24 * 60) * 60_000 : AUTO_BUILD_AFTER_MIN * 60_000
}

/**
 * The app saved this scan in the middle of a walk (`autoSaved`, src/export/gltf.ts), after a photo or a tag. The finished
 * walk comes as a scan of its own. Only that one is built here, and sent to Memory (memory_keep.ts), without being asked for.
 */
export const savedMidWalk = (sidecar: Record<string, unknown> | null): boolean => sidecar?.['autoSaved'] === true

export interface AutoBuildDeps {
  afterMs: number
  /** Whether a job is running or waits. */
  busy(): boolean
  /** What this server can make now, in the order to make it. */
  makes(): Promise<readonly AutoBuildType[]>
  /** Queues the job unless the scan has one of that type, or is gone. Resolves to whether it was queued. */
  queue(filename: string, type: AutoBuildType): Promise<boolean>
  now?: () => number
  /** Calls `run` after `ms`; the answer cancels it. */
  later?: (run: () => void, ms: number) => () => void
}

/** Calls `run` after `ms`; the answer cancels it. */
export const timer = (run: () => void, ms: number): (() => void) => {
  const set = setTimeout(run, ms)
  // A server that has nothing else to do may end.
  set.unref()
  return () => clearTimeout(set)
}

export class AutoBuild {
  private readonly deps: AutoBuildDeps
  private readonly now: () => number
  private readonly later: (run: () => void, ms: number) => () => void
  private waiting: Array<{ filename: string, types: AutoBuildType[] | null }> = []
  private last = 0
  private cancel: (() => void) | null = null
  private looking = false

  constructor(deps: AutoBuildDeps) {
    this.deps = deps
    this.now = deps.now ?? (() => Date.now())
    this.later = deps.later ?? timer
  }

  /** Someone is scanning: what waits, waits longer. */
  scanning(): void {
    this.last = this.now()
  }

  /** A walk is saved with its photos. */
  saved(filename: string): void {
    this.scanning()
    if (!this.waiting.some((walk) => walk.filename === filename)) this.waiting.push({ filename, types: null })
    if (this.waiting.length > MAX_WAITING) this.waiting.shift()
    this.arm(this.deps.afterMs)
  }

  /** Whether something is still to be made of this walk. */
  waits(filename: string): boolean {
    return this.waiting.some((walk) => walk.filename === filename)
  }

  private arm(ms: number): void {
    if (this.cancel || this.looking || this.waiting.length === 0) return
    this.cancel = this.later(() => {
      this.cancel = null
      void this.look()
    }, ms)
  }

  private async look(): Promise<void> {
    const quiet = this.now() - this.last
    if (quiet < this.deps.afterMs) return this.arm(this.deps.afterMs - quiet)
    if (this.deps.busy()) return this.arm(Math.min(LOOK_AGAIN_MS, this.deps.afterMs))
    this.looking = true
    try {
      const walk = this.waiting[0]
      if (walk) {
        walk.types ??= [...await this.deps.makes()]
        let queued = false
        while (!queued && walk.types.length > 0) queued = await this.deps.queue(walk.filename, walk.types.shift()!)
        if (walk.types.length === 0) this.waiting = this.waiting.filter((other) => other !== walk)
      }
    } catch (error) {
      console.warn('[auto-build] could not queue a build:', error)
      this.waiting.shift()
    } finally {
      this.looking = false
      this.arm(Math.min(LOOK_AGAIN_MS, this.deps.afterMs))
    }
  }
}
