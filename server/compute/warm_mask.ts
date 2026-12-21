import { basename, dirname, resolve } from 'node:path'
import { REPO_WORKER, spawnCommand, type SpawnedCommand } from '../subprocess.ts'

export const maskEnv = { HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', PYTHONDONTWRITEBYTECODE: '1' }

interface Resident {
  child: SpawnedCommand
  engine: string
  jobs: number
}

/** One single-flight worker. Only a matching fixed model may survive a batch.
 * All photos and mask output remain in the usual per-request scratch directory. */
export class WarmMask {
  private resident?: Resident
  private expiry?: NodeJS.Timeout
  private stopping?: Promise<unknown>
  private retryAt = 0
  private readonly idle: number

  constructor(idle = 60_000) { this.idle = idle }

  async stop() {
    clearTimeout(this.expiry)
    const current = this.resident
    if (current) {
      this.resident = undefined
      current.child.kill('SIGKILL')
      this.stopping = current.child.status.catch(() => {})
    }
    await this.stopping
  }

  /** False requests the original one-shot path (missing helper, unsupported
   * interpreter, failed first load). A cancellation or timeout never retries. */
  async run(root: string, engine: string, frames: string[], threshold: number, signal: AbortSignal) {
    signal.throwIfAborted()
    if (Date.now() < this.retryAt) return false
    clearTimeout(this.expiry)
    if (this.resident?.engine !== engine) await this.stop()
    const first = !this.resident
    try {
      if (!this.resident) {
        const child = await spawnCommand(resolve('bin/mask-python'), {
          ...REPO_WORKER, stdout: 'piped', stderr: 'null', env: maskEnv,
          args: [resolve('scripts/warm_mask_worker.py'), engine, process.env.SCAN_TAGS_DEVICE || 'auto'],
        })
        this.resident = { child, engine, jobs: 0 }
        // Forget an idle child promptly if the host evicts it. Never send a
        // delayed kill to a process group after the worker has already exited.
        const exited = () => {
          if (this.resident?.child !== child) return
          clearTimeout(this.expiry)
          this.resident = undefined
        }
        void child.status.then(exited, exited)
      }
      const current = this.resident
      const { child } = current
      const abort = () => child.kill('SIGKILL')
      signal.addEventListener('abort', abort, { once: true })
      const writer = child.stdin.getWriter()
      const reader = child.stdout.getReader()
      try {
        signal.throwIfAborted()
        const message = [basename(dirname(root)), frames, threshold]
        await writer.write(new TextEncoder().encode(JSON.stringify(message) + '\n'))
        const { value } = await reader.read()
        signal.throwIfAborted()
        if (value?.length !== 1 || value[0] !== 75) throw Error('Fixed model unavailable')
      } finally {
        signal.removeEventListener('abort', abort)
        writer.releaseLock()
        reader.releaseLock()
      }
      if (++current.jobs >= 16) await this.stop()
      else if (this.resident === current) this.expiry = setTimeout(() => void this.stop(), this.idle).unref()
      return true
    } catch (error) {
      await this.stop()
      signal.throwIfAborted()
      if (!first) throw error
      this.retryAt = Date.now() + this.idle
      return false
    }
  }
}
