/** A fixed-size window, scoped to this process. Never collect a request, an
 * account, a host name, a filename, an error message or a model response. */
export class StageWindow {
  private samples: number[] = []
  private cursor = 0
  private failed = 0
  private complete = 0
  private inFlight = 0

  begin() {
    const start = performance.now()
    this.inFlight++
    let done = false
    return (ok: boolean) => {
      if (done) return
      done = true
      this.inFlight--
      if (ok) this.complete++
      else this.failed++
      this.samples[this.cursor] = Math.round(performance.now() - start)
      this.cursor = (this.cursor + 1) % 256
    }
  }
  async measure<T>(work: () => Promise<T>): Promise<T> {
    const end = this.begin()
    try {
      const value = await work()
      end(true)
      return value
    } catch (error) {
      end(false)
      throw error
    }
  }
  stats() {
    const rows = [...this.samples].sort((a, b) => a - b)
    const at = (p: number) => rows[Math.ceil(rows.length * p) - 1] ?? null
    return {
      inFlight: this.inFlight,
      complete: this.complete,
      failed: this.failed,
      samples: rows.length,
      p50Ms: at(0.5),
      p95Ms: at(0.95),
    }
  }
}
export const detectionReplies = { filtered: 0, malformed: 0, incomplete: 0 }
