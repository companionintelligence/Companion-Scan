/** Run the bounded room reconstruction outside the HTTP process. The job pump
 * owns cancellation and session deletion. Only the final GLB survives. */
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { link, lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { REPO_ROOT } from '../repo-root.ts'
import { runWithDeadline } from '../run_with_deadline.ts'
import { RoomQueue } from './room_queue.ts'

const queue = new RoomQueue()
export const ROOM_SUFFIX = '.room-model.bin'
export function roomFile(filename: string): string {
  if (!/^[^./\\\x00-\x1f\x7f][^/\\\x00-\x1f\x7f]*\.glb$/.test(filename)) throw Error('Invalid scan file')
  return filename.slice(0, -4) + ROOM_SUFFIX
}

type RoomStats = {
  version: 1
  source: 'mesh' | 'planes' | 'points' | 'field'
  scale: string
  poseSource: string
  pointSource: string
  surfaceAreaM2?: number
  planePatchTriangles: number
  planePatchAreaM2: number
  pairedEstimateFraction: number
  field: boolean
  fusedDepth?: { triangles: number }
  depthFallback?: 'checkpoint' | 'samples'
  fieldNote: string
  points: number
  triangles: number
  cameras: number
  excludedPhotos?: number
  photo: number
  estimated: number
  missing: number
}
/** What a finished room job says it built. A count of one is said in the singular: "1 camera view", "1 triangle". */
export function roomBuiltNote(stats: Pick<RoomStats, 'cameras' | 'triangles' | 'points' | 'fieldNote' | 'depthFallback' | 'fusedDepth'>): string {
  const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
  const result = stats.depthFallback ? 'Room preview' : 'Room built'
  return `${result} from ${count(stats.cameras, 'camera view')}. ${count(stats.triangles + (stats.fusedDepth?.triangles ?? 0), 'triangle')}, ${count(stats.points, 'point')}. ${stats.fieldNote}`
}

type RoomOptions = {
  background?: boolean
  scansDir: string
  filename: string
  sessionDir?: string
  metadata: Record<string, unknown>
  beforePublish?: () => Promise<void>
  signal?: AbortSignal
}

export async function reconstructRoom(options: RoomOptions): Promise<RoomStats> {
  return queue.run(() => buildRoom(options), options.signal, options.background)
}

/** Both files are on the same volume. Link-if-absent avoids racing an
 * already completed reconstruction when a new refinement falls back. */
export async function publishRoom(file: string, target: string, fallback: boolean): Promise<void> {
  if (!fallback) return rename(file, target)
  try {
    await link(file, target)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST')
      throw Error('Depth refinement did not finish. Kept the previous model. Try again.')
    throw err
  }
}

async function buildRoom(options: RoomOptions): Promise<RoomStats> {
  const { scansDir, filename, sessionDir, metadata, signal } = options
  const target = join(scansDir, roomFile(filename))
  signal?.throwIfAborted()
  const workspace = await mkdtemp(join(scansDir, '.room-work-'))
  try {
    // No user supplied paths, commands or arbitrary sidecar fields in the worker's input.
    const { sceneGraph, roomMesh, frameEpochs, qualitySummary, detections, frameTags, arRunId, walk, scaleKind } =
      metadata
    await writeFile(
      join(workspace, 'input.json'),
      JSON.stringify({
        filename,
        sessionDir,
        sceneGraph,
        roomMesh,
        frameEpochs,
        qualitySummary,
        detections,
        frameTags,
        arRunId,
        scaleKind: typeof scaleKind === 'string' ? scaleKind.slice(0, 40) : undefined,
        walk: { arRunId: (walk as { arRunId?: unknown } | undefined)?.arRunId },
      }),
      { mode: 0o600 },
    )
    const child = await runWithDeadline(
      process.execPath,
      {
        args: [fileURLToPath(new URL('scripts/reconstruct-room.mjs', REPO_ROOT)), workspace],
        stdout: 'piped',
        stderr: 'piped',
        processGroup: true,
      },
      45 * 60_000,
      undefined,
      signal,
    )
    signal?.throwIfAborted()
    if (!child.success || child.timeoutReason) {
      const reason = await readFile(join(workspace, 'problem.txt'), 'utf8').catch(() => null)
      if (reason) throw Error(reason)
      if (child.timeoutReason) throw Error('Room reconstruction timed out. Try a shorter capture.')
      throw Error('Room reconstruction could not finish. Check the scan geometry and camera data.')
    }
    const result = JSON.parse(await readFile(join(workspace, 'summary.json'), 'utf8')) as RoomStats
    const file = join(workspace, 'room.glb')
    const stat = await lstat(file)
    if (result.version !== 1 || !stat.isFile() || stat.size < 40 || stat.size > 96 * 1024 * 1024)
      throw Error('The room model is too large or incomplete. Try a shorter walk.')
    signal?.throwIfAborted()
    await options.beforePublish?.()
    signal?.throwIfAborted()
    await publishRoom(file, target, !!result.depthFallback)
    return result
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
}
