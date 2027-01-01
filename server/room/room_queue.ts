/** Bound peak RAM across Places in this server process. Only the job pump owns
 * durable state. Never keep a cancelled camera session in this wait list. */
export class RoomQueue {
  private busy = false
  private readonly waiting: Array<() => void> = []
  private readonly capacity: number

  constructor(capacity = 8) {
    if (!Number.isSafeInteger(capacity) || capacity < 0) throw Error('Invalid room queue capacity')
    this.capacity = capacity
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    if (!this.busy) {
      this.busy = true
      return Promise.resolve()
    }
    if (this.waiting.length >= this.capacity) throw Error('Room reconstruction is busy. Try again shortly.')
    return new Promise<void>((resolve, reject) => {
      const start = () => {
        signal?.removeEventListener('abort', abort)
        resolve()
      }
      const abort = () => {
        const index = this.waiting.indexOf(start)
        if (index !== -1) this.waiting.splice(index, 1)
        reject(signal?.reason)
      }
      this.waiting.push(start)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal)
    try {
      signal?.throwIfAborted()
      return await work()
    } finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.busy = false
    }
  }
}
