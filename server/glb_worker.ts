/**
 * The work that reads a stored scan's GLB whole, run on a worker thread of its own so the server's one thread keeps
 * answering while it runs. A GLB's JSON chunk is read with one JSON.parse, which holds whatever thread runs it for as
 * long as it takes: a 60 MB chunk held the server about 2 s on a workstation. An upload's chunk may be most of the
 * upload cap. The optimizer (server/pipeline.ts) parses it more than once, then quantizes and compresses in the
 * same thread.
 *
 * Each call starts a worker (glb_worker_entry.ts) and ends it once it has answered. The file's bytes are handed over,
 * not copied, so they are empty here afterwards; so are the result's bytes in the worker. Only the result comes back:
 * the parsed JSON stays in the worker, as reading it back here would cost this thread what the worker saved it.
 */
import { Worker } from 'node:worker_threads'
import type { PipelineOptions, PipelineResult } from './pipeline.ts'
import type { ScanTagFrames } from './world/scan_tag_frames.ts'

/** What a worker is asked to do (glb_worker_entry.ts). */
export type GlbWorkerTask =
  | { task: 'optimize-scan'; glb: Uint8Array; options: PipelineOptions }
  | { task: 'scan-tag-frames'; json: Uint8Array }

/** What a worker answers: its result, or the name and message of what it threw. */
export type GlbWorkerReply<T> = { ok: true; value: T } | { ok: false; name: string; message: string }

/**
 * The ArrayBuffers behind `arrays` that can be handed to another thread rather than copied: each one a view covers
 * whole. A view of part of a buffer (a pooled Node Buffer, say) is copied instead, as a transfer would empty the rest
 * of the buffer for whoever else holds it.
 */
export function transferable(arrays: Iterable<Uint8Array>): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>()
  for (const array of arrays) {
    if (array.buffer instanceof ArrayBuffer && array.byteOffset === 0 && array.byteLength === array.buffer.byteLength) buffers.add(array.buffer)
  }
  return [...buffers]
}

/** Thrown when the caller's signal ended the worker before it answered. */
export class GlbWorkerStopped extends Error {
  constructor() {
    super('The worker was stopped before it finished.')
    this.name = 'GlbWorkerStopped'
  }
}

/**
 * Whether a message from a worker is its reply. Node posts messages of its own on the same port: under `node --watch`
 * (`npm run server`) it reports each module the worker loads, as `{ 'watch:require': [<file>] }`, before the task runs.
 */
function isReply(message: unknown): message is GlbWorkerReply<unknown> {
  return typeof message === 'object' && message !== null && typeof (message as { ok?: unknown }).ok === 'boolean'
}

function onWorker<T>(task: GlbWorkerTask, transferList: ArrayBuffer[], signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(new GlbWorkerStopped())
  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(new URL('./glb_worker_entry.ts', import.meta.url), { workerData: task, transferList })
    let settled = false
    const settle = (done: () => void) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', stop)
      done()
      void worker.terminate()
    }
    const stop = () => settle(() => reject(new GlbWorkerStopped()))
    signal?.addEventListener('abort', stop, { once: true })
    worker.on('message', (message: unknown) => {
      if (!isReply(message)) return
      const reply = message as GlbWorkerReply<T>
      settle(() => {
        if (reply.ok) {
          resolve(reply.value)
          return
        }
        const error = new Error(reply.message)
        error.name = reply.name
        reject(error)
      })
    })
    worker.once('error', (error) => settle(() => reject(error)))
    worker.once('exit', (code) => settle(() => reject(new Error(`The worker ended (exit code ${code}) before it answered.`))))
  })
}

/**
 * `optimizeScan(glb, options)` (server/pipeline.ts), run on a worker. `glb` is handed over, so it is empty afterwards
 * when it was a whole buffer (readBytes in server/fs_util.ts gives one). When `signal` aborts the worker is ended at
 * once and this rejects with GlbWorkerStopped: nothing it made is kept.
 */
export function optimizeScanOnWorker(glb: Uint8Array, options: PipelineOptions, signal?: AbortSignal): Promise<PipelineResult> {
  return onWorker<PipelineResult>({ task: 'optimize-scan', glb, options }, transferable([glb]), signal)
}

/**
 * `tagFramesOfJsonChunk(json)` (server/world/scan_tag_frames.ts), run on a worker. The chunk is copied first, so the
 * caller's bytes are left as they are.
 */
export function tagFramesOnWorker(json: Uint8Array): Promise<Map<string, ScanTagFrames>> {
  const copy = json.slice()
  return onWorker<Map<string, ScanTagFrames>>({ task: 'scan-tag-frames', json: copy }, [copy.buffer])
}
