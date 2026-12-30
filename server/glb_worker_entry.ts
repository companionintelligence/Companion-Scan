/**
 * The worker server/glb_worker.ts starts: does the one task it was given (`workerData`, a GlbWorkerTask), answers once
 * and has nothing left to do. The modules a task needs are loaded here, on this thread, so the optimizer's libraries
 * are never loaded on the server's.
 */
import { parentPort, workerData } from 'node:worker_threads'
import { type GlbWorkerReply, type GlbWorkerTask, transferable } from './glb_worker.ts'

async function run(task: GlbWorkerTask): Promise<{ value: unknown; transfer: ArrayBuffer[] }> {
  if (task.task === 'optimize-scan') {
    const { optimizeScan } = await import('./pipeline.ts')
    const result = await optimizeScan(task.glb, task.options)
    return { value: result, transfer: transferable([result.optimized.bytes, ...result.lods.map((lod) => lod.bytes)]) }
  }
  const { tagFramesOfJsonChunk } = await import('./world/scan_tag_frames.ts')
  return { value: tagFramesOfJsonChunk(task.json), transfer: [] }
}

try {
  const { value, transfer } = await run(workerData as GlbWorkerTask)
  parentPort!.postMessage({ ok: true, value } satisfies GlbWorkerReply<unknown>, transfer)
} catch (error) {
  const reply: GlbWorkerReply<never> = error instanceof Error
    ? { ok: false, name: error.name, message: error.message }
    : { ok: false, name: 'Error', message: String(error) }
  parentPort!.postMessage(reply)
}
