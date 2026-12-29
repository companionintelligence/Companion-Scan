/**
 * What Share (A29) and Ask an AI (A30) read of a place (wave 29's 0015): its links by role, the link another phone scans
 * into it with, the files there are to download, and the keys in force. No new kind of any of them (ADR 0001): the
 * links are `GET /worlds/:slug/share`'s, a key is a member of the world that ends (server/world/world_members.ts).
 */
import type { MemberRole, ScanManifest, WorldJob, WorldMember, WorldProject } from '../world/types.ts'
import { HELPER_PARAM } from '../shared/place-link.ts'
import { scanArtifactBaseOf } from '../shared/place-scan-files.ts'
import { phoneScanLink } from '../viewer/device-link.ts'
import { scanBuilt, scanFileNeverMade } from './home-model.ts'

export interface PlaceShare {
  /** Older servers do not advertise URL keys. Only an explicit opt-in permits copying a token URL. */
  agentUrlKeys?: boolean
  /** A private listener accepts only scoped bearer grants to named Places. */
  agentPrivate?: boolean
  /** The world routes take a request with no token (sign-in off, no strict flag). Older servers do not say. */
  openInstall?: boolean
  role: MemberRole | null
  links: Partial<Record<MemberRole, string>>
}

/** The world a place's scans are filed in. */
export function placeWorld(projectId: string): string {
  return `project-${projectId}`
}

/** A role's link, opening on the scan of the room it was shared from. Null when the caller has none for that role. */
export function roleLink(share: PlaceShare, role: MemberRole, scanId: string | null): string | null {
  const link = share.links[role]
  if (!link) return null
  if (!scanId) return link
  try {
    const url = new URL(link)
    url.searchParams.set('scan', scanId)
    return url.toString()
  } catch {
    return link
  }
}

/** The key a role's link carries. */
export function linkToken(share: PlaceShare | null, role: MemberRole): string {
  try {
    return new URL(share?.links[role] ?? '').searchParams.get('token') ?? ''
  } catch {
    return ''
  }
}

/** The server's address as its own links give it, or null when there are none. */
export function serverBase(share: PlaceShare): string | null {
  try {
    const url = new URL(share.links.viewer ?? share.links.editor ?? share.links.scanner ?? '')
    return `${url.origin}${url.pathname.replace(/\/(editor|scanner\.html)\/?$/, '')}`.replace(/\/+$/, '')
  } catch {
    return null
  }
}

/**
 * What another phone opens to scan into the place: the scanner with the place named, no key (src/viewer/device-link.ts)
 * and `helper=1`. `fallbackBase` is the server's address where no link names it.
 */
export function helperLink(share: PlaceShare, projectId: string, fallbackBase: string, world = placeWorld(projectId)): string {
  const named = share.links.scanner ?? share.links.editor ?? share.links.viewer
  const search = `?${new URLSearchParams({ world, project: projectId }).toString()}`
  const link = new URL(phoneScanLink(named, search, fallbackBase))
  link.searchParams.set(HELPER_PARAM, '1')
  return link.toString()
}

/** Neither revoked nor past its end. A stopped member (its account is no longer let in) is neither, yet opens nothing. */
const isCurrent = (member: WorldMember, now: number): boolean =>
  !member.revokedAt && (!member.expiresAt || Date.parse(member.expiresAt) > now)

const isActive = (member: WorldMember, now: number): boolean => isCurrent(member, now) && !member.stopped

export interface PlaceKey {
  memberId: string
  name: string
  endsAt: number
}

/** The keys among `members` that `pick` keeps, the one that ends first at the top. */
function placeKeys(members: readonly WorldMember[], pick: (member: WorldMember) => boolean): PlaceKey[] {
  return members
    .filter((member) => member.expiresAt && pick(member))
    .map((member) => ({ memberId: member.memberId, name: member.label?.trim() || 'Key', endsAt: Date.parse(member.expiresAt!) }))
    .sort((a, b) => a.endsAt - b.endsAt)
}

/** The keys in force, the one that ends first at the top. */
export function keysInForce(members: readonly WorldMember[], now: number): PlaceKey[] {
  return placeKeys(members, (member) => isActive(member, now))
}

/**
 * The keys the server refuses only because the account that made them is no longer let in (`stopped`, which a world
 * read sets). Nothing turns them off from here: they come back if the account is let in again.
 */
export function stoppedKeys(members: readonly WorldMember[], now: number): PlaceKey[] {
  return placeKeys(members, (member) => isCurrent(member, now) && !!member.stopped)
}

/** The member a role's link belongs to: the first of its role that never ends and isn't revoked, as the server picks it. */
export function linkMember(members: readonly WorldMember[], role: MemberRole): string | null {
  return members.find((member) => member.role === role && !member.expiresAt && !member.revokedAt)?.memberId ?? null
}

export type DownloadKind = 'room' | 'place' | 'summary' | 'floorPlan'

export interface DownloadFile {
  kind: DownloadKind
  /** Null for the whole place, which is made when it is asked for. */
  path: string | null
}

/**
 * The files there are, in the design's order. `scanId` is the scan of the room Share was opened from, or null from the
 * place. The whole place is asked of someone who may queue its export. Things report is in the design and left out:
 * nothing makes one yet. `worldSlug` is the world the sheet shows, which for scans in no place is not the place's own.
 */
export function downloadFiles(world: Pick<WorldProject, 'scans' | 'jobs'>, projectId: string, scanId: string | null, canEdit: boolean, worldSlug = placeWorld(projectId)): DownloadFile[] {
  if (world.scans.length === 0) return []
  const slug = encodeURIComponent(worldSlug)
  const scan = scanId ? world.scans.find((candidate) => candidate.scanId === scanId) : undefined
  // A stale room selection must never widen a summary to the whole Place.
  if (scanId !== null && !scan) return []
  const files: DownloadFile[] = []
  if (scan && scanBuilt(scan, world.jobs) && !scanFileNeverMade(scan, world.jobs)) files.push({ kind: 'room', path: `/scans/${encodeURIComponent(scan.filename)}` })
  if (canEdit) files.push({ kind: 'place', path: null })
  files.push({
    kind: 'summary',
    path: `/worlds/${slug}/summary.md${scan ? `?scan=${encodeURIComponent(scan.scanId)}` : ''}`,
  })
  const planned = scan && world.jobs.some((job) => job.type === 'floor-plan' && job.scanId === scan.scanId && job.status === 'completed' && job.outcome !== 'skipped')
  if (planned) {
    const name = `${scanArtifactBaseOf(scan.filename)}.floor-plan.svg`
    files.push({ kind: 'floorPlan', path: `/scans/${encodeURIComponent(name)}` })
  }
  return files
}

// ── Sending to Memory ────────────────────────────────────────────────────────

/** A job as its list reads, for knowing when it has ended and what came of it. */
export type WatchedJob = Pick<WorldJob, 'jobId' | 'status' | 'outcome' | 'artifacts'>

/** Reads in a row that get no answer before the jobs watched are taken for lost: one is the network, four the server gone. */
export const WATCH_MISSES = 4

export interface JobWatch {
  /** Waits for a job to end: true when it completed with something made, false otherwise. */
  watch(jobId: string): Promise<boolean>
  /** Waits for a job to end: its row when it completed with something made, null otherwise. */
  ended(jobId: string): Promise<WatchedJob | null>
}

/**
 * Follows any number of jobs with one read of their world's job list per `wait`, however many are watched. A job settles
 * true when it completed and was not skipped. It settles false when it failed, was skipped or is no longer listed, when
 * `stopped` says to leave it, or when WATCH_MISSES reads in a row get no answer. The reads stop while nothing is watched.
 */
export function jobWatcher(
  read: () => Promise<readonly WatchedJob[] | null>,
  wait: () => Promise<void>,
  stopped: () => boolean = () => false,
): JobWatch {
  const watched = new Map<string, Array<(job: WatchedJob | null) => void>>()
  let reading = false
  const settle = (jobId: string, job: WatchedJob | null): void => {
    for (const done of watched.get(jobId) ?? []) done(job)
    watched.delete(jobId)
  }
  const follow = async (): Promise<void> => {
    reading = true
    let misses = 0
    while (watched.size > 0) {
      await wait()
      if (stopped()) {
        for (const jobId of [...watched.keys()]) settle(jobId, null)
        break
      }
      const jobs = await read().catch(() => null)
      if (!jobs) {
        misses += 1
        if (misses >= WATCH_MISSES) for (const jobId of [...watched.keys()]) settle(jobId, null)
        continue
      }
      misses = 0
      for (const jobId of [...watched.keys()]) {
        const job = jobs.find((candidate) => candidate.jobId === jobId)
        if (job && job.status !== 'completed' && job.status !== 'failed') continue
        settle(jobId, job?.status === 'completed' && job.outcome !== 'skipped' ? job : null)
      }
    }
    reading = false
  }
  const ended = (jobId: string): Promise<WatchedJob | null> => new Promise((resolve) => {
    watched.set(jobId, [...(watched.get(jobId) ?? []), resolve])
    if (!reading) void follow()
  })
  return {
    ended,
    watch: async (jobId) => await ended(jobId) !== null,
  }
}

/** Why a Memory push went without the scan's 3D model: too big to send, gone, refused by Memory, or not sent. */
export type ModelLeftOut = 'too-big' | 'missing' | 'refused' | 'failed'

/**
 * Why a Memory push went without the scan's 3D model, from the reason the server gives (server/memory_push.ts
 * `glbSkippedReason`, which main.ts keeps in the job's `memory-event` artifact): the model was over the size the server
 * sends (MEMORY_PUSH_MAX_UPLOAD_BYTES), its file was gone, Memory refused the upload, or the server could not read or
 * send it. Null when the model went with the push or the job is not a push. Null too for a `scan` with no GLB of its own:
 * a scan made from a video, photos or a tripod is named `<sessionId>.glb`, a file that never lands on disk
 * (server/world/world_prune.ts isFileBackedScan), so its push always says the GLB was not found and leaves nothing out.
 */
export function modelLeftOut(job: WatchedJob, scan?: Pick<ScanManifest, 'filename' | 'sessionId'>): ModelLeftOut | null {
  if (scan?.sessionId && scan.filename === `${scan.sessionId}.glb`) return null
  const metadata = job.artifacts?.find((artifact) => artifact.type === 'memory-event')?.metadata
  const reason = metadata?.['glbSkippedReason']
  if (typeof reason !== 'string' || reason === '' || metadata?.['glbFileId']) return null
  if (/^glb is \d+ bytes, over the \d+ limit$/.test(reason)) return 'too-big'
  if (reason === 'glb not found on disk') return 'missing'
  if (/^upload failed \(HTTP \d+\)$/.test(reason)) return 'refused'
  return 'failed'
}

/**
 * How long to wait before asking again when the server answered that a world has as many jobs waiting as it takes (503
 * with code `queue-full` and a Retry-After in seconds, server/main.ts), or null for any other answer. A minute at most,
 * and a minute when the server named no wait that reads as one.
 */
export function queueFullWaitMs(status: number, body: unknown, retryAfter: string | null): number | null {
  if (status !== 503 || !body || typeof body !== 'object' || (body as { code?: unknown }).code !== 'queue-full') return null
  const seconds = Number(retryAfter)
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 60) * 1000 : 60_000
}
