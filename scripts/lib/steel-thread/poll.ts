/**
 * Waits for a condition the server reaches on its own time (a job that runs in the background), by asking again at an
 * interval until the answer is settled or the time is up. There is no fixed sleep: each check says whether it is done.
 * The clock and the sleep are passed in, so a test can run the loop without waiting.
 */

export type Poll<T> = { done: true; value: T } | { done: false; detail: string }

export interface PollOptions<T> {
  check: () => Promise<Poll<T>>
  timeoutMs: number
  intervalMs: number
  /** What the wait is for, for the message when time runs out. */
  what: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export class PollTimeout extends Error {
  readonly detail: string
  constructor(what: string, timeoutMs: number, detail: string) {
    super(`${what} was not settled within ${timeoutMs} ms: ${detail}`)
    this.name = 'PollTimeout'
    this.detail = detail
  }
}

export interface Settled<T> {
  value: T
  attempts: number
  elapsedMs: number
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Checks until `check` is done, or throws PollTimeout with the last thing it said. A check that throws stops the wait. */
export async function pollUntil<T>(options: PollOptions<T>): Promise<Settled<T>> {
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? realSleep
  const started = now()
  let attempts = 0
  let detail = 'no answer yet'
  for (;;) {
    attempts++
    const poll = await options.check()
    if (poll.done) return { value: poll.value, attempts, elapsedMs: now() - started }
    detail = poll.detail
    const remaining = options.timeoutMs - (now() - started)
    if (remaining <= 0) throw new PollTimeout(options.what, options.timeoutMs, detail)
    await sleep(Math.min(options.intervalMs, remaining))
  }
}
