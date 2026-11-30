/**
 * The writers of a Place's visual map revisions (`Project.vpsMaps`, ADR 0018 decision 3, wave 22 ticket 0004), and the only
 * code that changes them:
 *
 *  - the map jobs add a revision and fill it in (`addVpsMapRevision`, `updateVpsMapRevision`: wave 22 tickets 0002 and 0003);
 *  - the owner activates or revokes one (`applyVpsMapStatusWrite`, `PUT /projects/:id/vps-maps/:revisionId/status`,
 *    ./vps_map_routes.ts);
 *  - the frame write marks the revisions of a replaced frame stale (`markStaleVpsMaps`, re-exported here from
 *    src/world/vps-maps.ts, which `applySpatialFrameWrite` calls in its own step);
 *  - a deletion revokes one and then removes its record (`revokeVpsMapForDeletion`, `removeVpsMapRecord`:
 *    ./vps_map_deletion.ts holds the order).
 *
 * No client body writes the field: a whole-record PUT carries it over and ignores the body's (`placeFromBody`,
 * server/wp-a-projects.ts).
 *
 * Node-API-free (ADR 0004: server/main.ts cannot be imported by a test), and the shape of `applyGeoreferenceWrite`
 * (server/world/georef_write.ts), which it copies on purpose (ADR 0001): each writer runs inside `mutateProjects`
 * (server/main.ts), which makes its read and its write one step, changes the registry's Places in place, and returns
 * `{ result, save }`. Every write it accepts raises `Project.vpsMapsVersion` by one and moves the Place's `updatedAt`.
 *
 * ## The jobs' answers
 *
 *     addVpsMapRevision      'added' | 'exists' | 'limit' | 'gone'
 *     updateVpsMapRevision   'updated' | 'gone'
 *
 * `gone` is a Place that is not in the registry, a revision that is absent, revoked or stale, or a Place that no longer holds
 * the frame the revision is fitted in: the job then completes as skipped. `exists` is the revision a job added before (boot
 * recovery requeues a job that was running), which it re-attaches to. `limit` is a Place that holds `MAX_VPS_MAPS_PER_PLACE`.
 *
 * ## The owner's answers (`PUT /projects/:id/vps-maps/:revisionId/status`, body `{ status, expectedVersion }`)
 *
 *     200 { vpsMapsVersion, revision }                     stored, and the version went up by one
 *     200 { vpsMapsVersion, revision, unchanged: true }    the revision already has that status: nothing changed
 *     400 { error }                                        the body is not a status write
 *     404 { error }                                        there is no such Place, or no such revision of it
 *     409 { error, current: { vpsMaps, vpsMapsVersion } }  the Place's maps changed since they were read: nothing changed
 *     409 { error, code, current }                         the revision cannot take that status: `not-qualified`, `stale`, `revoked`
 *
 * Asking for the status a revision already has is not a conflict, whatever version is named: a retry after a reply that never
 * arrived is the same write. `active` is for a `qualified` revision fitted in the frame the Place holds now, and the Place's
 * active revision before it goes back to `qualified`, so a Place has at most one. `revoked` is for any status but `revoked`,
 * and sets `revokedAt`.
 */
import type { Project, VpsMapBuild, VpsMapCoverage, VpsMapFit, VpsMapRevision, VpsMapStatus } from '../../src/world/types.ts'
import { frameIdOf } from '../../src/world/frame-generations.ts'
import { isFrameId, sameSpatialFrame } from '../../src/world/spatial-frame.ts'
import {
  isCurrentRevision,
  isVpsMapsVersion,
  isVpsRevisionId,
  MAX_VPS_MAPS_PER_PLACE,
  placeVpsMapsVersion,
  vpsMapsOf,
} from '../../src/world/vps-maps.ts'

export { markStaleVpsMaps } from '../../src/world/vps-maps.ts'

/** What a writer returns to `mutateProjects`: its answer, and whether to save the registry. */
export interface VpsMapWrite<T> {
  result: T
  save: boolean
}

/** A Place's maps, as a conflict answers them: what the writer would have to have read. */
export interface VpsMapsCurrent {
  vpsMaps: VpsMapRevision[]
  vpsMapsVersion: number
}

export function vpsMapsCurrent(place: Project): VpsMapsCurrent {
  return { vpsMaps: vpsMapsOf(place), vpsMapsVersion: placeVpsMapsVersion(place) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function placeOf(projects: readonly Project[], projectId: string): Project | null {
  return projects.find((candidate) => candidate.projectId === projectId) ?? null
}

function revisionOf(place: Project, revisionId: string): VpsMapRevision | null {
  return vpsMapsOf(place).find((revision) => revision.revisionId === revisionId) ?? null
}

/** A revision nothing may build on or bring back. */
function isFinal(status: VpsMapStatus): boolean {
  return status === 'stale' || status === 'revoked'
}

/** One accepted write: the version goes up by one and the Place's modification time moves to `now`. Returns the new version. */
function accept(place: Project, now: number): number {
  const version = placeVpsMapsVersion(place) + 1
  place.vpsMapsVersion = version
  place.updatedAt = now
  return version
}

/** Why `revision` is not a revision a build may add to `projectId`, or null when it is one. */
function newRevisionProblem(revision: VpsMapRevision, projectId: string): string | null {
  if (!isRecord(revision)) return 'it is not an object'
  if (!isVpsRevisionId(revision.revisionId)) return 'revisionId is not a revision id'
  if (revision.projectId !== projectId) return 'projectId names another Place'
  if (!isFrameId(revision.frameId)) return 'frameId is not a frame id'
  if (revision.status !== 'building') return 'status is not building'
  if (revision.fit !== null || revision.coverage !== null) return 'fit and coverage are not null'
  if (revision.revokedAt !== undefined) return 'it carries revokedAt'
  if (!Array.isArray(revision.sources) || !isRecord(revision.build)) return 'sources or build is missing'
  return null
}

// ── The jobs' writers (wave 22 tickets 0002 and 0003) ───────────────────────────────────────────

export type AddVpsMapResult = 'added' | 'exists' | 'limit' | 'gone'

/**
 * Adds the revision a build has just started, at `building` with no fit and no coverage, as the Place's newest. Only while the
 * Place holds a frame with an id, and that id is the revision's `frameId`: a map is bound to one generation from its first
 * write. Throws a TypeError for a revision that is not one a build may add, which is a mistake in the caller, not an answer.
 */
export function addVpsMapRevision(
  projects: Project[],
  projectId: string,
  revision: VpsMapRevision,
  now: number,
): VpsMapWrite<AddVpsMapResult> {
  const problem = newRevisionProblem(revision, projectId)
  if (problem) throw new TypeError(`Not a new visual map revision: ${problem}`)
  const place = placeOf(projects, projectId)
  if (!place) return { result: 'gone', save: false }
  const held = revisionOf(place, revision.revisionId)
  if (held) return { result: isFinal(held.status) ? 'gone' : 'exists', save: false }
  if (frameIdOf(place.spatialFrame) !== revision.frameId) return { result: 'gone', save: false }
  if (vpsMapsOf(place).length >= MAX_VPS_MAPS_PER_PLACE) return { result: 'limit', save: false }
  place.vpsMaps = [...vpsMapsOf(place), structuredClone(revision)]
  accept(place, now)
  return { result: 'added', save: true }
}

/** What a job changes on a revision it is building. Each field given replaces the stored one whole. */
export interface VpsMapChange {
  build?: VpsMapBuild
  fit?: VpsMapFit
  coverage?: VpsMapCoverage
  /** Makes the revision `qualified`: only with a fit and a coverage, given here or already stored. */
  qualify?: true
}

export type UpdateVpsMapResult = 'updated' | 'gone'

/**
 * Changes a revision while it is `building` and fitted in the frame the Place holds now (the build's files and counts, the
 * register job's fit and coverage, and its qualification when its evaluation passed). Anything else is `gone`, and nothing is
 * written: a frame replaced during the job leaves the revision as the frame write left it. The same change made twice is one
 * write. Throws a TypeError for `qualify` with no fit or coverage to qualify, which is a mistake in the caller.
 */
export function updateVpsMapRevision(
  projects: Project[],
  projectId: string,
  revisionId: string,
  change: VpsMapChange,
  now: number,
): VpsMapWrite<UpdateVpsMapResult> {
  const place = placeOf(projects, projectId)
  const revision = place ? revisionOf(place, revisionId) : null
  if (!place || !revision || revision.status !== 'building' || !isCurrentRevision(place, revision)) {
    return { result: 'gone', save: false }
  }
  const next: VpsMapRevision = { ...revision }
  if (change.build !== undefined) next.build = change.build
  if (change.fit !== undefined) next.fit = change.fit
  if (change.coverage !== undefined) next.coverage = change.coverage
  if (change.qualify === true) {
    if (next.fit === null || next.coverage === null) throw new TypeError('A visual map revision is qualified only with a fit and a coverage')
    next.status = 'qualified'
  }
  if (sameSpatialFrame(next, revision)) return { result: 'updated', save: false }
  Object.assign(revision, structuredClone(next))
  accept(place, now)
  return { result: 'updated', save: true }
}

// ── The owner's status write ────────────────────────────────────────────────────────────────────

/** Why a revision cannot take the status asked for. */
export type VpsMapStatusRefusal = 'not-qualified' | 'stale' | 'revoked'

/** What `PUT /projects/:id/vps-maps/:revisionId/status` answers. */
export type VpsMapStatusWriteReply =
  | { status: 200; body: { vpsMapsVersion: number; revision: VpsMapRevision; unchanged?: true } }
  | { status: 400 | 404; body: { error: string } }
  | { status: 409; body: { error: string; code?: VpsMapStatusRefusal; current: VpsMapsCurrent } }

const REFUSALS: Record<VpsMapStatusRefusal, string> = {
  'not-qualified': 'This map has not passed its check yet, so it cannot answer queries.',
  stale: 'This map was made for a reference this Place has replaced, so it can never answer again. Build a new one.',
  revoked: 'This map was revoked, and a revoked map stays revoked. Build a new one.',
}

/** The words of a 404 for a revision the Place does not hold. */
export const NO_SUCH_VPS_MAP = 'This Place has no such visual map'

/** The words of a 409 for a write that names a version the Place no longer holds. */
export const VPS_MAPS_CHANGED = 'The visual maps of this Place changed since they were read'

/**
 * Applies one `{ status, expectedVersion }` write by the Place's owner to the registry's Places, in place (see the header for
 * the answers). The body is checked before the Place is looked for, as the georeference route's is.
 */
export function applyVpsMapStatusWrite(
  projects: Project[],
  projectId: string,
  revisionId: string,
  body: unknown,
  now: number,
): VpsMapWrite<VpsMapStatusWriteReply> {
  const refuse = (status: 400 | 404, error: string): VpsMapWrite<VpsMapStatusWriteReply> => ({ result: { status, body: { error } }, save: false })
  if (!isRecord(body)) return refuse(400, 'Body must be a JSON object')
  const asked = body['status']
  if (asked !== 'active' && asked !== 'revoked') return refuse(400, "status must be 'active' or 'revoked'")
  if (!isVpsMapsVersion(body['expectedVersion'])) return refuse(400, 'expectedVersion must be a whole number, 0 or more')
  if (!isVpsRevisionId(revisionId)) return refuse(400, 'Not a visual map revision id')

  const place = placeOf(projects, projectId)
  if (!place) return refuse(404, 'Not found')
  const revision = revisionOf(place, revisionId)
  if (!revision) return refuse(404, NO_SUCH_VPS_MAP)

  const version = placeVpsMapsVersion(place)
  if (revision.status === asked) {
    return { result: { status: 200, body: { vpsMapsVersion: version, revision, unchanged: true } }, save: false }
  }
  if (body['expectedVersion'] !== version) {
    return { result: { status: 409, body: { error: VPS_MAPS_CHANGED, current: vpsMapsCurrent(place) } }, save: false }
  }

  if (asked === 'active') {
    const code: VpsMapStatusRefusal | null = revision.status === 'revoked'
      ? 'revoked'
      : revision.status === 'stale' || !isCurrentRevision(place, revision)
        ? 'stale'
        : revision.status !== 'qualified'
          ? 'not-qualified'
          : null
    if (code) return { result: { status: 409, body: { error: REFUSALS[code], code, current: vpsMapsCurrent(place) } }, save: false }
    // One active revision per Place: the one before it goes back to qualified, still current, so it can be activated again.
    for (const other of vpsMapsOf(place)) if (other.status === 'active') other.status = 'qualified'
    revision.status = 'active'
  } else {
    revision.status = 'revoked'
    revision.revokedAt = new Date(now).toISOString()
  }
  const vpsMapsVersion = accept(place, now)
  return { result: { status: 200, body: { vpsMapsVersion, revision } }, save: true }
}

// ── A deletion's two registry steps (./vps_map_deletion.ts) ────────────────────────────────────

/** What the first step of a deletion found. */
export type VpsMapRevokeForDeletion =
  | { kind: 'revoked'; vpsMapsVersion: number }
  | { kind: 'absent' }
  | { kind: 'conflict'; current: VpsMapsCurrent }

/**
 * The first step of a deletion: the revision is revoked, so no query reaches it from here on. `expectedVersion` is the version
 * the owner read (null for a deletion that names none: a session's and a Place's). An already revoked revision is deleted
 * whatever version is named, and is not written again, so a retry is one write.
 */
export function revokeVpsMapForDeletion(
  projects: Project[],
  projectId: string,
  revisionId: string,
  expectedVersion: number | null,
  now: number,
): VpsMapWrite<VpsMapRevokeForDeletion> {
  const place = placeOf(projects, projectId)
  const revision = place ? revisionOf(place, revisionId) : null
  if (!place || !revision) return { result: { kind: 'absent' }, save: false }
  if (revision.status === 'revoked') return { result: { kind: 'revoked', vpsMapsVersion: placeVpsMapsVersion(place) }, save: false }
  if (expectedVersion !== null && expectedVersion !== placeVpsMapsVersion(place)) {
    return { result: { kind: 'conflict', current: vpsMapsCurrent(place) }, save: false }
  }
  revision.status = 'revoked'
  revision.revokedAt = new Date(now).toISOString()
  return { result: { kind: 'revoked', vpsMapsVersion: accept(place, now) }, save: true }
}

/** What the last step of a deletion did: the record is gone (now or before), or its Place is. */
export type VpsMapRecordRemoval = { kind: 'removed'; vpsMapsVersion: number } | { kind: 'place-gone' }

/** The last step of a deletion: the record goes, once the map's files and its worker copy have. A record already gone is done. */
export function removeVpsMapRecord(
  projects: Project[],
  projectId: string,
  revisionId: string,
  now: number,
): VpsMapWrite<VpsMapRecordRemoval> {
  const place = placeOf(projects, projectId)
  if (!place) return { result: { kind: 'place-gone' }, save: false }
  const kept = vpsMapsOf(place).filter((revision) => revision.revisionId !== revisionId)
  if (kept.length === vpsMapsOf(place).length) return { result: { kind: 'removed', vpsMapsVersion: placeVpsMapsVersion(place) }, save: false }
  place.vpsMaps = kept
  return { result: { kind: 'removed', vpsMapsVersion: accept(place, now) }, save: true }
}
