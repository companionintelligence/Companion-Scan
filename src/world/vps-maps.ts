/**
 * A Place's visual map revisions (ADR 0018 decision 3, wave 22 ticket 0004): the rules every reader and every writer of
 * `Project.vpsMaps` shares. Browser-safe, with no Node or DOM reference (ADR 0002), so the editor reads a revision by the
 * same rules the server writes it by (server/vps/vps_map_write.ts).
 *
 *  - A revision is fitted in one frame generation, its `frameId`, and is current only while the Place holds that frame
 *    (`isCurrentRevision`). A frame with no id is no generation a map can be bound to.
 *  - At most one revision of a Place is `active`, and it answers only while it is current (`answeringRevision`).
 *  - A new frame generation turns every `building`, `qualified` and `active` revision of the old one `stale`, in the same
 *    registry step as the frame write (`markStaleVpsMaps`, which `applySpatialFrameWrite` calls), so no read sees the new
 *    frame beside an active map of the old one. `stale` and `revoked` are final: a frame id names one reference for good
 *    (`frame-id-reused`), so the frame a stale map was fitted in never comes back.
 *  - `Project.vpsMapsVersion` counts every accepted write to `vpsMaps` (`placeVpsMapsVersion`).
 */
import type { Project, VpsMapRevision, VpsMapStatus } from './types.ts'
import { frameIdOf } from './frame-generations.ts'

/**
 * The shape of a revision id: `vpsrev-` and the id of the job that built it, without its `job-` prefix
 * (`vpsRevisionIdForJob`). Letters, digits and hyphens only, so it is inside the worker's `:rev` pattern and safe as a folder
 * name, and it has no dot: MapLocalizer names a map by its folder's stem, which stops at the first one.
 */
export const VPS_REVISION_ID_RE = /^vpsrev-[A-Za-z0-9-]{1,80}$/

/**
 * The most revisions a Place holds, whatever their status. **Adopted, not measured (ADR 0005 rule 5):** room for a few
 * rebuilds and the stale and revoked revisions they leave until the owner deletes them, while each revision's files are a few
 * hundred megabytes. Revisit when an owner is seen to need more.
 */
export const MAX_VPS_MAPS_PER_PLACE = 20

/** The statuses a new frame generation turns `stale`. */
const STALED_BY_A_NEW_FRAME: ReadonlySet<VpsMapStatus> = new Set<VpsMapStatus>(['building', 'qualified', 'active'])

export function isVpsRevisionId(value: unknown): value is string {
  return typeof value === 'string' && VPS_REVISION_ID_RE.test(value)
}

/**
 * The revision id a build job mints from its own id: `vpsrev-` and the job id without its `job-` prefix, so a requeued job
 * finds the revision it started, and the job that built a revision can be told from its id. null for an id of another shape.
 */
export function vpsRevisionIdForJob(jobId: string): string | null {
  if (!jobId.startsWith('job-')) return null
  const id = `vpsrev-${jobId.slice('job-'.length)}`
  return isVpsRevisionId(id) ? id : null
}

/** The revisions a Place holds, oldest first. A stored value that is not a list holds none. */
export function vpsMapsOf(place: Pick<Project, 'vpsMaps'>): VpsMapRevision[] {
  return Array.isArray(place.vpsMaps) ? place.vpsMaps : []
}

/**
 * How many writes to `vpsMaps` the server has accepted for a Place. Absent, and anything that is not a whole number of at
 * least 1, reads as 0, as `placeGeorefVersion` reads a georeference's.
 */
export function placeVpsMapsVersion(place: Pick<Project, 'vpsMapsVersion'> | null | undefined): number {
  const version: unknown = place?.vpsMapsVersion
  return typeof version === 'number' && Number.isSafeInteger(version) && version > 0 ? version : 0
}

/** Whether `value` can be the version a writer expects to find: a whole number, 0 or more. */
export function isVpsMapsVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** Whether `revision` is fitted in the frame generation the Place holds now. */
export function isCurrentRevision(place: Pick<Project, 'spatialFrame'>, revision: Pick<VpsMapRevision, 'frameId'>): boolean {
  const frameId = frameIdOf(place.spatialFrame)
  return frameId !== null && frameId === revision.frameId
}

/**
 * The revision that answers a query in this Place: its `active` one, while it is current. null when there is none, and when
 * more than one is: two active maps of one Place would make every answer ambiguous, and an ambiguous answer is refused.
 */
export function answeringRevision(place: Project): VpsMapRevision | null {
  const active = vpsMapsOf(place).filter((revision) => revision.status === 'active' && isCurrentRevision(place, revision))
  return active.length === 1 ? active[0]! : null
}

/**
 * Marks `stale` every `building`, `qualified` and `active` revision that is not fitted in the frame the Place holds now, and
 * raises `vpsMapsVersion` by one when it marked any: one write. Returns how many it marked. Within one generation (the frame
 * written again, with its photos attached) every revision is still current and nothing changes. A Place with no maps is left
 * exactly as it is: no field appears.
 */
export function markStaleVpsMaps(place: Project): number {
  let marked = 0
  for (const revision of vpsMapsOf(place)) {
    if (STALED_BY_A_NEW_FRAME.has(revision.status) && !isCurrentRevision(place, revision)) {
      revision.status = 'stale'
      marked += 1
    }
  }
  if (marked > 0) place.vpsMapsVersion = placeVpsMapsVersion(place) + 1
  return marked
}
