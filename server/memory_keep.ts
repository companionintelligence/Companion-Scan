/**
 * memory_keep.ts: which of a Place's scans go to Companion Memory by themselves.
 *
 * A person says yes once for a Place (`POST /worlds/:slug/memory-keep`). From then on each scan of it is sent by the same
 * `memory-push` job a person can ask for, once nothing else is waiting to work on that scan. This file only decides which
 * scans are due. main.ts queues them after each job and when the yes is given.
 * What the app saves in the middle of a walk is never due: the person may still discard it, and the finished walk goes.
 *
 * What it never sends: a scan another account made, which that account alone may send (the jobs API's own rule), anything the
 * yes doesn't cover ({@link keepHolds}), and a version of a scan that was sent already.
 */
import { createHash } from 'node:crypto'
import { MEMORY_KEEP_TERMS } from '../src/shared/memory-keep.ts'
import { scanObjectEdits } from '../src/shared/scan-object-edits.ts'
import type { ScanManifest, WorldJob, WorldProject } from '../src/world/types.ts'
import { memorySourceId } from './memory_push.ts'
import { isAnotherAccounts, type ScanOwner } from './scan_owner.ts'
import { savedMidWalk } from './auto_build.ts'

/**
 * The payload field of a push nobody asked for by hand. It holds the version of the scan it was queued for. In what any push
 * made (its `memory-event`) it holds the version that went.
 */
export const KEEP_VERSION = 'keepVersion'

export type MemoryKeep = NonNullable<WorldProject['memoryKeep']>

/**
 * Names the Memory a server sends to by its address and the key it has there: a Hub gives every Memory the same address, and
 * a new key with each connection. Hashed, so the key can't be read from it.
 */
export function memoryId({ baseUrl, token }: { baseUrl: string; token: string }): string {
  return createHash('sha256').update(JSON.stringify([baseUrl, token])).digest('hex').slice(0, 16)
}

export interface KeepRule {
  /** The Memory this server sends to ({@link memoryId}). */
  to: string
  /** The account may say yes for this server's Memory. Null is a yes said with sign-in off. */
  allowed(account: ScanOwner | null): boolean
}

/**
 * Whether a yes still covers what a push sends: it was said to the words that name all of it, for the Memory the server has
 * now, by someone who may. Any other yes sends nothing until a person says it again.
 */
export function keepHolds(keep: MemoryKeep | undefined, rule: KeepRule): boolean {
  return !!keep && keep.terms === MEMORY_KEEP_TERMS && keep.to === rule.to && rule.allowed(keep.by)
}

/**
 * The files a later job makes of a scan that change what a push sends: its floor plan, its trained splat, what was
 * recognized in that and what gives it its size.
 */
export const MADE_LATER = ['.floor-plan.json', '.splat.ply', '.compressed.ply', '.sog', '.interactions.json', '.splat-align.manifest.json'] as const

/**
 * What names the version of a scan Memory would get now: its capture, what people changed, the room it is in and that room's
 * name, its address, where the Place is on the map, and what was made of it since (`made`, its MADE_LATER files), so a plan,
 * a splat or an address found after the first push goes too.
 */
export function keepVersion(
  world: WorldProject, scan: ScanManifest, sidecar: Record<string, unknown> | null, made: readonly string[] = [], room: string | null = null,
): string {
  const count = sidecar?.['replacements']
  const replacements = typeof count === 'number' && Number.isInteger(count) && count > 0 ? count : 0
  const source = memorySourceId(scan.scanId, replacements, scanObjectEdits(world, scan).scanRevision)
  return createHash('sha256').update(JSON.stringify([source, scan.areaId ?? null, room, scan.geoPose?.address ?? null, scan.geoPose?.displayAddress ?? null, world.georefVersion ?? 0, made])).digest('hex').slice(0, 16)
}

/** The scan `job` works on. An `optimize-scan` names its file in the payload. */
function worksOn(job: WorldJob, scan: ScanManifest): boolean {
  return [job.scanId, job.payload?.['filename']].some((target) => target === scan.scanId || target === scan.filename)
}

/** What is read beside the world to know a scan's version and whose it is. */
export interface KeptScans {
  sidecar(scan: ScanManifest): Record<string, unknown> | null
  /** The MADE_LATER files the scan has, each with what tells one making of it from the next. */
  made(scan: ScanManifest): readonly string[]
  /** The name of the room it is in. */
  room(scan: ScanManifest): string | null
  /** The record that names who made the scan, or 'unknown' when it can't be read. */
  owner(scan: ScanManifest): Record<string, unknown> | null | 'unknown'
}

export interface KeepFacts extends KeepRule, KeptScans {
  /** Jobs filed under another world that may work on this Place's scans. */
  elsewhere: readonly WorldJob[]
  /** The scan or its walk is being deleted. */
  going(scan: ScanManifest): boolean
  /** Nothing will run this job, so nothing waits on it. */
  lost(job: WorldJob): boolean
  /** Sign-in is on, so a scan can be one account's. */
  accounts: boolean
}

const versionNow = (world: WorldProject, scan: ScanManifest, kept: KeptScans): string =>
  keepVersion(world, scan, kept.sidecar(scan), kept.made(scan), kept.room(scan))

/** The scans to send now, each with the version it would be sent as. */
export function scansDue(world: WorldProject, facts: KeepFacts): { scan: ScanManifest; version: string }[] {
  const keep = world.memoryKeep
  if (!keep || !keepHolds(keep, facts)) return []
  const waiting = [...world.jobs, ...facts.elsewhere].filter((job) => (job.status === 'queued' || job.status === 'processing') && !facts.lost(job))
  return world.scans.flatMap((scan) => {
    if (facts.going(scan) || savedMidWalk(facts.sidecar(scan)) || waiting.some((job) => worksOn(job, scan))) return []
    if (facts.accounts) {
      const record = facts.owner(scan)
      if (record === 'unknown' || isAnotherAccounts(record, keep.by)) return []
    }
    const version = versionNow(world, scan, facts)
    const blocked = keep.incomplete?.[scan.scanId] === version && keep.retryFiles?.[scan.scanId] !== version
    return keep.sent[scan.scanId] === version || blocked ? [] : [{ scan, version }]
  })
}

/**
 * How many of the Place's scans went as they are now, how many of those went without one of their 3D files, and how many of
 * the others are another account's than `by`, whose yes never sends them. What the app saved in the middle of a walk goes only
 * when a person sends it, so it isn't counted.
 */
export function keepCounts(world: WorldProject, kept: KeptScans, by: ScanOwner | null): { sent: number; incomplete: number; retrying?: number; others: number; scans: number } {
  const scans = world.scans.filter((scan) => !savedMidWalk(kept.sidecar(scan)))
  let retrying = 0
  const counts = { sent: 0, incomplete: 0, others: 0, scans: scans.length }
  for (const scan of scans) {
    const version = versionNow(world, scan, kept)
    const owner = kept.owner(scan)
    if (world.memoryKeep?.sent[scan.scanId] === version) counts.sent += 1
    else if (world.memoryKeep?.incomplete?.[scan.scanId] === version) {
      counts.incomplete += 1
      if (world.memoryKeep.retryFiles?.[scan.scanId] === version && owner !== 'unknown' && !isAnotherAccounts(owner, by)) retrying += 1
    } else if (owner === 'unknown' || isAnotherAccounts(owner, by)) counts.others += 1
  }
  return retrying ? { ...counts, retrying } : counts
}

/** Notes a push that reached Memory, by hand or not, so the same version is not sent again. True when there was something to note. */
export function noteSent(world: WorldProject, job: WorldJob): boolean {
  const event = job.artifacts?.find((artifact) => artifact.type === 'memory-event')?.metadata
  const version = event?.[KEEP_VERSION]
  if (!world.memoryKeep || !event || typeof version !== 'string' || !job.scanId || job.status !== 'completed') return false
  const { sent, incomplete = {} } = world.memoryKeep
  delete sent[job.scanId]
  delete incomplete[job.scanId]
  delete world.memoryKeep.retryFiles?.[job.scanId]
  if (Array.isArray(event['leftOut']) && event['leftOut'].length > 0) {
    incomplete[job.scanId] = version
    if (event['retryFiles'] === true) {
      world.memoryKeep.retryFiles ??= {}
      world.memoryKeep.retryFiles[job.scanId] = version
    }
  } else sent[job.scanId] = version
  world.memoryKeep.incomplete = incomplete
  return true
}
