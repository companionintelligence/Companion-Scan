/**
 * memory_keep.ts: which of a Place's scans go to Companion Memory by themselves.
 *
 * A person says yes once for a Place (`POST /worlds/:slug/memory-keep`). From then on each scan of it is sent by the same
 * `memory-push` job a person can ask for, once nothing else is waiting to work on that scan. This file only decides which
 * scans are due. main.ts queues them after each job and when the yes is given.
 *
 * What it never sends: a scan another account made, which that account alone may send (the jobs API's own rule), anything
 * once the account that said yes has left the server, and a version of a scan that was sent already.
 */
import { createHash } from 'node:crypto'
import { scanObjectEdits } from '../src/shared/scan-object-edits.ts'
import type { ScanManifest, WorldJob, WorldProject } from '../src/world/types.ts'
import { memorySourceId } from './memory_push.ts'
import { isAnotherAccounts, type ScanOwner } from './scan_owner.ts'

/** The payload field of a push nobody asked for by hand. It holds the version of the scan it was queued for. */
export const KEEP_VERSION = 'keepVersion'

export type MemoryKeep = NonNullable<WorldProject['memoryKeep']>

/** The files a later job makes of a scan that a push sends too: its floor plan and its trained splat. */
export const MADE_LATER = ['.floor-plan.json', '.splat.ply', '.compressed.ply', '.sog'] as const

/**
 * What names the version of a scan Memory would get now: its capture, what people changed, the room it is in, and what was
 * made of it since (`made`, its MADE_LATER files), so a plan or a splat finished after the first push goes too.
 */
export function keepVersion(world: WorldProject, scan: ScanManifest, sidecar: Record<string, unknown> | null, made: readonly string[] = []): string {
  const count = sidecar?.['replacements']
  const replacements = typeof count === 'number' && Number.isInteger(count) && count > 0 ? count : 0
  const source = memorySourceId(scan.scanId, replacements, scanObjectEdits(world, scan).scanRevision)
  return createHash('sha256').update(JSON.stringify([source, scan.areaId ?? null, made])).digest('hex').slice(0, 16)
}

/** The scan `job` works on. An `optimize-scan` names its file in the payload. */
function worksOn(job: WorldJob, scan: ScanManifest): boolean {
  return [job.scanId, job.payload?.['filename']].some((target) => target === scan.scanId || target === scan.filename)
}

export interface KeepFacts {
  /** Jobs filed under another world that may work on this Place's scans. */
  elsewhere: readonly WorldJob[]
  sidecar(scan: ScanManifest): Record<string, unknown> | null
  /** The MADE_LATER files the scan has, each with what tells one making of it from the next. */
  made(scan: ScanManifest): readonly string[]
  /** The record that names who made the scan, or 'unknown' when it can't be read. */
  owner(scan: ScanManifest): Record<string, unknown> | null | 'unknown'
  /** The scan or its walk is being deleted. */
  going(scan: ScanManifest): boolean
  /** Nothing will run this job, so nothing waits on it. */
  lost(job: WorldJob): boolean
  /** Sign-in is on, so a scan can be one account's. */
  accounts: boolean
  /** The account may still use this server. */
  allowed(account: ScanOwner): boolean
}

/** The scans to send now, each with the version it would be sent as. */
export function scansDue(world: WorldProject, facts: KeepFacts): { scan: ScanManifest; version: string }[] {
  const keep = world.memoryKeep
  if (!keep || (keep.by && !facts.allowed(keep.by))) return []
  const waiting = [...world.jobs, ...facts.elsewhere].filter((job) => (job.status === 'queued' || job.status === 'processing') && !facts.lost(job))
  return world.scans.flatMap((scan) => {
    if (facts.going(scan) || waiting.some((job) => worksOn(job, scan))) return []
    if (facts.accounts) {
      const record = facts.owner(scan)
      if (record === 'unknown' || isAnotherAccounts(record, keep.by)) return []
    }
    const version = keepVersion(world, scan, facts.sidecar(scan), facts.made(scan))
    return keep.sent[scan.scanId] === version ? [] : [{ scan, version }]
  })
}

/** Notes a push that reached Memory, so the same version is not sent again. True when there was something to note. */
export function noteSent(world: WorldProject, job: WorldJob): boolean {
  const version = job.payload?.[KEEP_VERSION]
  if (!world.memoryKeep || typeof version !== 'string' || !job.scanId || job.status !== 'completed' ||
    !job.artifacts?.some((artifact) => artifact.type === 'memory-event')) return false
  world.memoryKeep.sent[job.scanId] = version
  return true
}
