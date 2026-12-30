import type { InferMode } from '../inference/router.ts'

/**
 * Keep several server requests in flight when the server offers capacity. Each
 * result can place its objects as soon as it arrives, even if an older request is
 * retrying. Placement, merges and writes still take turns on the shared scene.
 * The WebGPU worker always has exclusive use of the queue.
 */
export class PhotoRecognition {
  private waiting: Array<{ engine: InferMode | 'nanodet', run: () => Promise<void> }> = []
  private running = 0
  private onDevice = false
  private limit = 1
  private writing = Promise.resolve()

  /** A late capability reply can start another request without delaying the first. */
  set serverSlots(count: number) {
    this.limit = Number.isSafeInteger(count) && count > 0 ? Math.min(count, 4) : 1
    this.startReady()
  }

  run<T>(engine: InferMode | 'nanodet', identify: () => Promise<T>, place: (result: T) => Promise<void>): Promise<void> {
    return new Promise((resolve, reject) => {
      this.waiting.push({
        engine,
        run: async () => {
          try {
            const result = await identify()
            const write = this.writing.then(() => place(result))
            // The caller handles this photo's failure. Let the next photo write either way.
            this.writing = write.catch(() => {})
            await write
            resolve()
          } catch (error) {
            reject(error)
          }
        },
      })
      this.startReady()
    })
  }

  private startReady(): void {
    while (this.waiting.length && this.running < this.limit && !this.onDevice) {
      if (this.waiting[0].engine !== 'server' && this.running > 0) return
      const job = this.waiting.shift()!
      this.running++
      this.onDevice = job.engine !== 'server'
      void job.run().finally(() => {
        this.running--
        this.onDevice = false
        this.startReady()
      })
    }
  }
}
