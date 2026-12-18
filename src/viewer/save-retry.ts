/**
 * Sends the editor's edits again when one didn't reach the server (wave 30, docs/factory/30-editor-redesign/0009): after a
 * wait that grows, or at once when the server or the network is back. Which edits those are is PendingSaves' (./editor.ts),
 * which never sends a refused one again.
 */

/** How long after a save that didn't reach the server the next try is. The last wait repeats. */
export const SAVE_RETRY_WAITS_MS: readonly number[] = [2_000, 5_000, 15_000, 30_000, 60_000]

export interface SaveRetry {
  /** The saves have run. `waiting` says whether one of them can still reach the server. */
  ran(waiting: boolean): void
  /** The server or the network is back: the waiting edits go now. */
  now(): void
  /** Another Place opened: nothing of the last one waits, and its next wait is the first. */
  reset(): void
}

export function createSaveRetry(
  send: () => void,
  later: (run: () => void, ms: number) => unknown = (run, ms) => setTimeout(run, ms),
  cancel: (timer: unknown) => void = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
): SaveRetry {
  let tries = 0
  let next: { timer: unknown } | null = null
  const stop = (): boolean => {
    const was = next !== null
    if (next) cancel(next.timer)
    next = null
    return was
  }
  return {
    ran(waiting) {
      stop()
      if (!waiting) {
        tries = 0
        return
      }
      const ms = SAVE_RETRY_WAITS_MS[Math.min(tries++, SAVE_RETRY_WAITS_MS.length - 1)]!
      next = { timer: later(() => { next = null; send() }, ms) }
    },
    now() {
      if (stop()) send()
    },
    reset() {
      stop()
      tries = 0
    },
  }
}
