/**
 * When the scans that Companion Memory did not take are tried again (memory_keep.ts).
 *
 * A try sends every scan a Place has due, so one try waits for each Place, however many of its scans failed. A wait of its
 * own for each scan sends them all again as many times, and the failed pushes fill the Place's job list.
 *
 * What waits here is kept in memory. A server that starts again sends what is due (`keepMemoryOnBoot`, main.ts).
 *
 * tests/unit/server/memory_keep_retries.test.ts
 */
import { timer } from './auto_build.ts'

/** Minutes before the first try after a push that failed. Each later wait is twice as long, up to a day. */
const FIRST_RETRY_MIN = 10
const LONGEST_RETRY_MIN = 24 * 60

export class KeepRetries {
  private readonly send: (slug: string) => void
  private readonly later: typeof timer
  /** Each Place's last wait, in minutes, until a push of it arrives. */
  private readonly waited = new Map<string, number>()
  /** What cancels the try that waits for a Place. */
  private readonly waiting = new Map<string, () => void>()

  constructor(send: (slug: string) => void, later: typeof timer = timer) {
    this.send = send
    this.later = later
  }

  /** A push of the Place failed. */
  failed(slug: string): void {
    if (this.waiting.has(slug)) return
    const last = this.waited.get(slug)
    const minutes = last === undefined ? FIRST_RETRY_MIN : Math.min(last * 2, LONGEST_RETRY_MIN)
    this.waited.set(slug, minutes)
    this.wait(slug, minutes)
  }

  /** A push of the Place arrived, so Memory is back: what it did not take is not left to the rest of a long wait. */
  arrived(slug: string): void {
    this.waited.delete(slug)
    const cancel = this.waiting.get(slug)
    if (!cancel) return
    cancel()
    this.wait(slug, FIRST_RETRY_MIN)
  }

  private wait(slug: string, minutes: number): void {
    this.waiting.set(slug, this.later(() => {
      this.waiting.delete(slug)
      this.send(slug)
    }, minutes * 60_000))
  }
}
