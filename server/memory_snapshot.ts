/** Read a single revision for an explicit Memory job and check it before each outbound request. */
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import type { PlaceArea, ScanManifest, WorldProject } from '../src/world/types.ts'
import { nameSaved } from '../src/world/scan-name.ts'
import { scanGeoPoseOf } from '../src/world/scan-geo.ts'
import { scanObjectEdits } from '../src/shared/scan-object-edits.ts'
import { retainedFrameTags } from '../src/shared/quest-frame-tags.ts'
import { photoSessionMatches } from './photo_session.ts'
import { isNotFound } from './fs_util.ts'
import { belongsToWorldProject, scanProjectId } from './world/world_membership.ts'

interface MemoryJob {
  scan: ScanManifest
  jobId: string
  summary: boolean
  roomReplay?: boolean
  scansDir: string
  readWorld(): Promise<WorldProject>
  /** The Place a world belongs to, for the name of the room a scan is filed under. Absent, the push names no room. */
  readPlace?(projectId: string): Promise<{ areas?: PlaceArea[] } | null>
  sessionDir(id: string): Promise<string | null>
  scanIsBeingDeleted(filename: string): boolean
  sessionIsBeingDeleted(id: string): boolean
}

const changed = () => new Error('The selected scan, its labels or its sharing request changed. Review it before sending again.')

async function readSnapshot(job: MemoryJob) {
  const world = await job.readWorld()
  const request = world.jobs.find(row => row.jobId === job.jobId)
  const scan = world.scans.find(row => row.scanId === job.scan.scanId && row.filename === job.scan.filename)
  if (!scan || scan.sessionId !== job.scan.sessionId || !/^[^./\\][^/\\]*\.glb$/i.test(scan.filename) ||
    !request || request.status !== 'processing' || request.type !== 'memory-push' ||
    (request.scanId !== scan.scanId && request.scanId !== scan.filename) ||
    request.payload?.['memoryMode'] !== (job.summary ? 'summary' : job.roomReplay ? 'room-visit' : undefined)) throw changed()

  const file = `${job.scansDir}/${scan.filename.replace(/\.glb$/i, '')}.json`
  const text = await fs.readFile(file, 'utf8').catch(error => {
    // A legacy unfiled scan can predate the sidecar.
    if (isNotFound(error) && !world.projectId) return '{}'
    throw changed()
  })
  const meta: unknown = JSON.parse(text)
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw changed()
  const capture = meta as Record<string, unknown>
  if (!belongsToWorldProject(world.projectId ?? null, scanProjectId(capture)) ||
    (capture['sessionId'] && capture['sessionId'] !== scan.sessionId)) throw changed()
  const session = job.summary && scan.sessionId && capture['source'] === 'quest-passthrough'
    ? await job.sessionDir(scan.sessionId) : null
  if (session && !await photoSessionMatches(session, scan, capture)) throw changed()
  // Listing retained names is enough. No photo is opened.
  const photos = session ? retainedFrameTags(capture, scan.sessionId, await fs.readdir(session)) : []
  if (job.scanIsBeingDeleted(scan.filename) || (session && scan.sessionId && job.sessionIsBeingDeleted(scan.sessionId))) throw changed()

  const place = { georeference: world.georeference ?? null, georefVersion: world.georefVersion ?? 0 }
  const edits = scanObjectEdits(world, scan)
  const geoPose = scanGeoPoseOf(world, scan)
  // The room it is filed under, by its name in the Place: a walk's own name is its file's (server/memory_push.ts memoryScanName).
  // A Places registry that cannot be read names no room. The scan then goes as it went before its room was read.
  const filedIn = scan.areaId && world.projectId && job.readPlace
    ? await job.readPlace(world.projectId).catch(() => null)
    : null
  // A room as the editor counts one (src/project/home-model.ts roomAreas): the Place's site is no room. An Area stored with
  // no name (placeBodyError lets one through, withTextNames drops one that is not text) names none either.
  const area = filedIn?.areas?.find(row => row.areaId === scan.areaId && row.kind !== 'site') ?? null
  const room = area && typeof area.name === 'string' && area.name.trim() !== '' ? { areaId: area.areaId, name: area.name } : null
  const revision = createHash('sha256').update(text).update(JSON.stringify([
    world.worldId, world.projectId, scan, place, edits.scanRevision, [...edits.byKey], edits.added, geoPose, photos, room,
  ])).digest('hex')
  // What the title calls the scan (src/world/scan-name.ts): the room above and whether a person saved its name.
  const nameAbout = { room: room ? room.name.trim() : null, saved: nameSaved(world.editPatches, scan) }
  return { scan, place, capture, edits, geoPose, photos, room, revision, nameAbout }
}

export async function memorySnapshot(job: MemoryJob) {
  const first = await readSnapshot(job)
  return {
    ...first,
    async assertCurrent() {
      if ((await readSnapshot(job)).revision !== first.revision) throw changed()
    },
  }
}
