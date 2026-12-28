import type { WorldJob } from '../world/types.ts'

export interface Receipt { jobId: string; scanId: string; revision: string }

/** The job can be completed even when the service is disabled. Only the matching event is a receipt. */
export function visitReceipt(receipt: Receipt, jobs: WorldJob[]) {
  const job = jobs.find(j => j.jobId === receipt.jobId && j.type === 'memory-push' && j.scanId === receipt.scanId)
  if (!job) return 'unconfirmed'
  if (job.status === 'processing' || job.status === 'queued') return 'waiting'
  const metadata = job.artifacts?.find(a => a.type === 'memory-event')?.metadata
  if (job.status !== 'completed' || job.outcome === 'skipped' || metadata?.roomVisitRevision !== receipt.revision ||
      !metadata?.sourceId || (metadata.ingested !== 1 && metadata.duplicate !== 1)) return 'unconfirmed'
  if (metadata.duplicate === 1) return 'already in Memory'
  return metadata.glbFileId ? 'received' : 'received without a 3D file'
}
