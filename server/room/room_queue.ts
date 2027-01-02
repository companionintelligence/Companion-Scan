/** One memory-intensive build at a time per server process. An interactive
 * rebuild may pass automatic work, but never twice in a row while it waits.
 * The job pump owns durable state. Do not retain cancelled sessions here. */
export class RoomQueue {
  private busy = false
  private readonly waiting: Array<{ background: boolean; start: () => void }> = []
  private readonly capacity: number
  private passed = false

  constructor(capacity = 8) {
    if (!Number.isSafeInteger(capacity) || capacity < 0) throw Error('Invalid room queue capacity')
    this.capacity = capacity
  }

  private acquire(signal: AbortSignal | undefined, background: boolean): Promise<void> {
    signal?.throwIfAborted()
    if (!this.busy) {
      this.busy = true
      return Promise.resolve()
    }
    if (this.waiting.length >= this.capacity) throw Error('Room reconstruction is busy. Try again shortly.')
    return new Promise<void>((resolve, reject) => {
      const job = { background, start: () => {
        signal?.removeEventListener('abort', abort)
        resolve()
      } }
      const abort = () => {
        const index = this.waiting.indexOf(job)
        if (index !== -1) this.waiting.splice(index, 1)
        reject(signal?.reason)
      }
      this.waiting.push(job)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  async run<T>(work: () => Promise<T>, signal?: AbortSignal, background = false): Promise<T> {
    await this.acquire(signal, background)
    try {
      signal?.throwIfAborted()
      return await work()
    } finally {
      const index = this.passed ? 0 : Math.max(0, this.waiting.findIndex(job => !job.background))
      this.passed = index > 0
      const [next] = this.waiting.splice(index, 1)
      if (next) next.start()
      else this.busy = false
    }
  }
}
