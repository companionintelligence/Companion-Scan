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
  priorities?: string
  downloads: RoomDownload[]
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
  return {
    primary,
    model,
    jobs: '/worlds/' + encodeURIComponent(slug) + '/jobs',
    latest,
    built,
    priorities: maskPriorities(scanId, jobs),
    downloads: roomDownloads(primary, scanId, jobs),
  }
}
function maskPriorities(scanId: string, jobs: RoomJob[]) {
  const job = jobs
    .filter((j) => j.type === 'grounded-sam2' && j.scanId === scanId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
  if (job?.status !== 'completed' || job.outcome === 'skipped') return
  const meta = job.artifacts?.find((a) => a.type === 'grounded-sam2-output')?.metadata
  const attention = meta?.attention as Record<string, unknown> | undefined
  const frames = meta?.frames
  if (!attention || typeof frames !== 'number' || !Number.isInteger(frames) || frames < 1 || frames > 16)
    return
  const { rare, weak, directions } = attention
  const remote = meta?.remoteFrames
  if (
    ![rare, weak, directions, remote].every(
      (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= frames,
    )
  )
    return
  return [
    remote ? 'Pool processed ' + remote + ' of ' + frames + ' frames.' : 'Processed locally.',
    'Priority views included ' + rare + ' with uncommon labels and ' + weak + ' with uncertain detections.',
    directions + (directions === 1 ? ' additional camera direction sampled.' : ' additional camera directions sampled.') + ' Counts may overlap.',
  ].join(' ')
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
  if (file.metadata?.depthFallback === 'checkpoint')
    return file.metadata.checkpointStage === 'detail'
      ? 'Detailed preview. Refinement timed out. Rebuild to finish the remaining surfaces.'
      : 'Preview only. Depth refinement timed out. Rebuild for the full mesh.'
  if (file.metadata?.depthFallback === 'samples')
    return 'Preview only. Depth fusion was unavailable. Review depth coverage and worker availability before rebuilding.'
  if (file.metadata?.mapAnything === 'unavailable')
    return 'Room saved. No photo estimate. Check the worker and capture three overlapping, calibrated views.'
  return typeof note === 'string' ? note : ''
}

export interface RoomDownload {
  type: string
  url: string
  label: string
  description: string
}

// A job may include links unrelated to this scan. Only offer the known
// first-party file paths from the latest successful job of each kind.
export function roomDownloads(primary: string, scanId: string, jobs: RoomJob[]): RoomDownload[] {
  const completed = jobs
    .filter((j) => j.scanId === scanId && j.status === 'completed' && j.outcome !== 'skipped')
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  const room = completed.find((j) => j.type === 'room-reconstruct' && roomArtifact(j, primary + '/room.glb'))
  // A build that did worse than the one there was has no file of its own: the splat is still an earlier job's.
  const train = completed.find((j) => j.type === 'splat-train' && j.artifacts?.some((file) => file.type === 'splat-ply'))
  const finish = completed.find((j) => j.type === 'splat-finish')
  const base = primary.slice(0, -4)
  const downloads: RoomDownload[] = []
  function offer(job: RoomJob | undefined, type: string, url: string, label: string, description: string) {
    if (job?.artifacts?.some((file) => file.type === type && file.url === url))
      downloads.push({ type, url, label, description })
  }
  offer(
    room,
    'room-estimate',
    primary + '/estimate.glb',
    'MapAnything · GLB',
    'Recorder only. Experimental points from photos. Use the measured room for dimensions.',
  )
  offer(room, 'room-obj', primary + '/room.obj.zip', 'OBJ · ZIP', 'Mesh and materials for 3D tools')
  offer(room, 'room-fbx', primary + '/room.fbx', 'FBX', 'Mesh for animation and game engines')
  offer(room, 'room-usdz', primary + '/room.usdz', 'USDZ', 'Preview the room on Apple devices')
  offer(train, 'splat-ply', base + '.splat.ply', 'Gaussian splat · PLY', 'Trained scene for a splat viewer')
  offer(finish, 'splat-sog', base + '.sog', 'Gaussian splat · SOG', 'Optimized for the web')
  offer(
    finish,
    'splat-compressed',
    base + '.compressed.ply',
    'Compressed splat · PLY',
    'Compact Gaussian scene',
  )
  offer(
    room,
    'room-capture',
    primary + '/capture.zip',
    'Calibrated capture · ZIP',
    'Recorder only. Private JPEG copies and camera poses. Images may be resized.',
  )
  return downloads
}
