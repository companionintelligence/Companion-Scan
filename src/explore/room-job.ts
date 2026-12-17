import type { WorldJob } from '../world/types.ts'
export type RoomJob = Pick<
  WorldJob,
  'jobId' | 'type' | 'scanId' | 'status' | 'outcome' | 'artifacts' | 'createdAt' | 'result' | 'error'
>
export interface RoomSource {
  primary: string
  model: string
  jobs: string
  latest?: RoomJob
  built: boolean
}

export function roomSource(
  slug: string,
  scanId: string,
  filename: string,
  jobs: RoomJob[] = [],
): RoomSource | undefined {
  if (
    !scanId ||
    !slug ||
    /[\\/]/.test(slug) ||
    slug === '.' ||
    slug === '..' ||
    !/^[^./\\\x00-\x1f\x7f][^/\\\x00-\x1f\x7f]*\.glb$/.test(filename)
  )
    return
  const primary = '/scans/' + encodeURIComponent(filename)
  const model = primary + '/room.glb'
  const relevant = jobs.filter((job) => job.scanId === scanId && job.type === 'room-reconstruct')
  const latest = relevant.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
  const built = relevant.some((j) => roomArtifact(j, model))
  return { primary, model, jobs: '/worlds/' + encodeURIComponent(slug) + '/jobs', latest, built }
}
export function roomArtifact(job: RoomJob, model: string) {
  if (job.status === 'completed' && job.outcome !== 'skipped')
    return job.artifacts?.find((a) => a.type === 'room-model' && a.url === model)
}
export function roomPending(job?: RoomJob) {
  return job?.status === 'queued' || job?.status === 'processing'
}
export function roomStatus(job: RoomJob | undefined, model: string) {
  if (!job) return ''
  if (job.status === 'queued') return 'Waiting for the Scan server…'
  if (job.status === 'processing') return 'Building the room…'
  if (job.status === 'failed')
    return 'Room build failed. ' + (job.error ?? 'Check the processing details in the editor.')
  if (job.outcome === 'skipped')
    return 'No model was created. ' + (job.result ?? 'Check the processing details in the editor.')
  const file = roomArtifact(job, model)
  if (!file) return 'Could not verify the room file. Check processing in the editor.'
  const note = file.metadata?.fieldNote
  return typeof note === 'string' ? note : ''
}
