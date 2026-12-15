/**
 * One exception to GLB-based filing. A finalized Quest walk can be useful before it has geometry.
 * Match only the registered row and its two records, never a directory listing or a guessed scan.
 * The caller holds the session record and Place registry locks. Both world locks are non-waiting.
 */
import type { ScanManifest, WorldProject } from '../../src/world/types.ts'
import { ownerFromRecord, type ScanOwner } from '../scan_owner.ts'
import { adoptBundle, bundleScan, dropBundle } from './scan_carry.ts'
import { tryWithWorldLock } from './world_lock.ts'

type RecordData = Record<string, unknown>

export interface QuestDestination {
  projectId: string
  floorId: string | null
  roomId: string | null
  areaId: string | null
}

interface FilingStore {
  projectSlug(id: string): string
  // For a missing target only, initialize an ordinary Place world.
  readWorld(slug: string, createFor?: string): Promise<WorldProject | null>
  writeWorld(world: WorldProject): Promise<void>
  writeRecord(record: RecordData): Promise<void>
  writeSidecar(meta: RecordData): Promise<void>
  unavailable(): Promise<boolean>
  place(row: ScanManifest, meta: RecordData, target: WorldProject): ScanManifest
}

export type FilingResult = { status: 200 } | { status: 404 | 409; error: string }
const missing = { status: 404, error: 'Scan not found' } as const
const conflict = { status: 409, error: 'The scan or Place has changed. Refresh before filing.' } as const
const busy = { status: 409, error: 'Wait for processing to finish, then file the scan again.' } as const

export async function fileQuestSession(
  sessionId: string, record: RecordData, meta: RecordData, caller: ScanOwner | null,
  destination: QuestDestination, store: FilingStore,
): Promise<FilingResult> {
  const filename = `${sessionId}.glb`
  const scanId = `scan-${sessionId}`
  const owner = ownerFromRecord(record)
  const sidecarOwner = ownerFromRecord(meta)
  if (record.sessionId !== sessionId || meta.sessionId !== sessionId || record.glbFilename !== filename ||
      record.registeredScanId !== scanId || record.source !== 'quest-passthrough' || meta.source !== record.source ||
      typeof record.finalizedAt !== 'string' || !Number.isFinite(Date.parse(record.finalizedAt)) ||
      typeof record.keyframeCount !== 'number' || record.keyframeCount < 1 ||
      (owner && owner.sub !== caller?.sub) || (sidecarOwner && sidecarOwner.sub !== owner?.sub) ||
      (record.owner != null && !owner) || (meta.owner != null && !sidecarOwner)) return missing
  const from = meta.projectId ?? null
  if (from !== null && from !== 'proj-default') return missing
  if ((record.projectId ?? null) !== from || meta.projectTransform != null || meta.calibrationFrameId != null ||
      meta.calibration != null || meta.calibrationMethod != null) return conflict
  const src = from === null ? 'default' : store.projectSlug(from)
  const dst = store.projectSlug(destination.projectId)
  if (src === dst || destination.projectId === 'proj-default') return conflict
  const sourceLock = await tryWithWorldLock(src, async (): Promise<FilingResult> => {
    const source = await store.readWorld(src)
    if (!source || source.shareSlug !== src || source.projectId !== from) return missing
    const matches = (row: ScanManifest) => row.scanId === scanId || row.filename === filename || row.sessionId === sessionId
    const rows = source.scans.filter(matches)
    const scan = rows[0]
    if (rows.length !== 1 || scan.scanId !== scanId || scan.filename !== filename || scan.sessionId !== sessionId ||
        scan.projectId !== from || scan.calibrationFrameId != null) return conflict
    const referenced = (world: WorldProject) => world.thingObservations.some(o => o.scanId === scanId || o.sessionId === sessionId)
    // dropBundle removes every job bearing this id, whereas only terminal jobs can travel.
    if (source.jobs.some(j => j.scanId === scanId && j.status !== 'completed' && j.status !== 'failed')) return busy
    if (referenced(source) || source.jobs.some(j => j.payload?.sessionId === sessionId && j.scanId !== scanId)) return conflict
    const bundle = bundleScan(source, scan, false)
    if (bundle.kept.length > 0) return conflict // An absolute placement cannot travel between unrelated origins.
    const targetLock = await tryWithWorldLock(dst, async (): Promise<FilingResult> => {
      const target = await store.readWorld(dst, destination.projectId)
      if (!target || target.projectId !== destination.projectId || target.shareSlug !== dst ||
          target.scans.some(matches) || referenced(target) ||
          target.jobs.some(j => j.scanId === scanId || j.payload?.sessionId === sessionId || bundle.jobs.some(b => b.jobId === j.jobId)) ||
          target.editPatches.some(p => p.scanId === scanId || p.targetId === filename || bundle.patches.some(b => b.patchId === p.patchId)) ||
          target.comments?.some(c => c.scanId === scanId || bundle.comments.some(b => b.commentId === c.commentId))) return conflict
      if (await store.unavailable()) return missing

      const nextMeta = { ...meta, ...destination, ...(owner ? { owner } : {}) }
      const nextWorld = structuredClone(target)
      nextWorld.scans.push(store.place(scan, nextMeta, nextWorld))
      adoptBundle(nextWorld, bundle, destination.projectId)
      dropBundle(source, bundle)
      source.scans = source.scans.filter(row => row !== scan)

      // Save the destination before dropping the source (ADR 0011). Roll back prior atomic replacements on I/O failure.
      // Readers of evidence must match the sidecar and Place. Write that boundary first and restore it last.
      const undo: Array<() => Promise<void>> = []
      try {
        await store.writeSidecar(nextMeta)
        undo.push(() => store.writeSidecar(meta))
        await store.writeRecord({ ...record, ...destination })
        undo.push(() => store.writeRecord(record))
        await store.writeWorld(nextWorld)
        undo.push(() => store.writeWorld(target))
        await store.writeWorld(source)
      } catch (error) {
        for (const restore of undo.reverse()) await restore()
        throw error
      }
      return { status: 200 }
    })
    return targetLock.ran ? targetLock.value : busy
  })
  return sourceLock.ran ? sourceLock.value : busy
}
