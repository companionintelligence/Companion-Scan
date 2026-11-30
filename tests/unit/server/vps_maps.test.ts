/**
 * A Place's visual map revisions, the pure half (wave 22 ticket 0004, ADR 0018 decision 3): the rules every reader shares
 * (src/world/vps-maps.ts), the writers that are the only code that changes `Project.vpsMaps` (server/vps/vps_map_write.ts),
 * the stale marking the frame write runs in its own step (`applySpatialFrameWrite`), and the whole-record PUT carrying both
 * fields over (`placeFromBody`).
 *
 * What is pinned:
 *  - every answer of the three writers: a job's add and update, and the owner's status write, with the replay rule (asking for
 *    the status a revision has is the same write, whatever version is named) and one active revision per Place;
 *  - a new frame generation makes every building, qualified and active revision of the old one stale, in the same step, with
 *    one version raise, and a frame written again within its generation (its photos and names added) changes nothing;
 *  - a deletion's two registry steps: the revocation names the version unless the revision is revoked already, and the record
 *    goes once;
 *  - the whole-record PUT neither writes nor erases the maps.
 *
 * The same rules over HTTP are in vps_map_routes.test.ts, and the deletion's other steps in vps_map_deletion.test.ts.
 */
import { assert, assertEquals, assertThrows } from './assert.ts'
import {
  answeringRevision,
  isCurrentRevision,
  isVpsMapsVersion,
  isVpsRevisionId,
  markStaleVpsMaps,
  MAX_VPS_MAPS_PER_PLACE,
  placeVpsMapsVersion,
  VPS_REVISION_ID_RE,
  vpsRevisionIdForJob,
} from '../../../src/world/vps-maps.ts'
import {
  addVpsMapRevision,
  applyVpsMapStatusWrite,
  removeVpsMapRecord,
  revokeVpsMapForDeletion,
  updateVpsMapRevision,
  type VpsMapStatusWriteReply,
} from '../../../server/vps/vps_map_write.ts'
import { applySpatialFrameWrite, placeFromBody } from '../../../server/wp-a-projects.ts'
import type {
  Project,
  ProjectSpatialFrame,
  VpsMapBuild,
  VpsMapCoverage,
  VpsMapFit,
  VpsMapRevision,
  VpsMapStatus,
} from '../../../src/world/types.ts'
import { test } from 'node:test'

// ── Fixtures ─────────────────────────────────────────────────────────────────────────────────────

function frame(createdAt: string, separationM: number, extra: Record<string, unknown> = {}): ProjectSpatialFrame {
  return {
    version: 1,
    createdAt,
    method: 'two-point-ground',
    landmark: { x: 0, y: 0, z: 0 },
    headingMarker: { x: 0, y: 0, z: separationM },
    separationM,
    toleranceM: 0.15,
    anchorBearingDeg: null,
    ...extra,
  } as ProjectSpatialFrame
}

const GEN_A = frame('2026-11-16T08:00:00.000Z', 2, { frameId: 'gen-a' })
const GEN_B = frame('2026-11-16T09:00:00.000Z', 3, { frameId: 'gen-b' })
const NOW = Date.parse('2026-11-29T12:00:00.000Z')
const S1 = 'sess-11111111-1111-4111-8111-111111111111'

const jobIdOf = (n: number) => `job-1764417600000-${String(n).padStart(8, '0')}`
const revisionIdOf = (n: number) => vpsRevisionIdForJob(jobIdOf(n))!

function build(n: number): VpsMapBuild {
  return {
    upstream: { openvps: 'dd8df87d756e1417a66d4ea76c19c18cb02d8812', hloc: 'hloc-pin' },
    patches: ['inliers', 'no-anchor-no-geopose'],
    jobId: jobIdOf(n),
    features: 'superpoint_aachen',
    matcher: 'superpoint+lightglue',
    retrieval: 'netvlad',
    pairs: 'from_poses',
    preprocessing: null,
    counts: null,
    files: [],
  }
}

/** Revision `n` of proj-1, fitted in gen-a, as a build adds it. */
function revision(n: number, extra: Partial<VpsMapRevision> = {}): VpsMapRevision {
  return {
    revisionId: revisionIdOf(n),
    projectId: 'proj-1',
    frameId: 'gen-a',
    sources: [{ scanId: 'scan-kitchen', sessionId: S1, epoch: 0, frameFingerprint: 'fingerprint-1' }],
    build: build(n),
    fit: null,
    coverage: null,
    status: 'building',
    createdAt: '2026-11-29T10:00:00.000Z',
    ...extra,
  }
}

const FIT: VpsMapFit = {
  mapToPlace: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 0, -1, 1],
  scale: 1.02,
  residualM: 0.03,
  correspondenceCount: 40,
  heldOutResidualM: 0.08,
  heldOutHeadingDeg: 1.5,
  heldOutCount: 8,
}
const COVERAGE: VpsMapCoverage = { min: { x: -2, y: 0, z: -3 }, max: { x: 2, y: 2.5, z: 3 }, areaIds: ['area-kitchen'] }

/** A fitted revision, at `status`. */
const fitted = (n: number, status: VpsMapStatus, extra: Partial<VpsMapRevision> = {}) =>
  revision(n, { fit: FIT, coverage: COVERAGE, status, ...extra })

function place(extra: Partial<Project> = {}): Project {
  return {
    projectId: 'proj-1',
    name: 'House',
    createdAt: 1,
    updatedAt: 2,
    floors: [],
    spatialFrame: GEN_A,
    spatialFrameRevision: 1,
    ...extra,
  }
}

const statusOf = (target: Project, n: number) => target.vpsMaps?.find((item) => item.revisionId === revisionIdOf(n))?.status
const write = (projects: Project[], n: number, body: unknown) => applyVpsMapStatusWrite(projects, 'proj-1', revisionIdOf(n), body, NOW)
const body = (reply: { result: VpsMapStatusWriteReply }) => reply.result.body as Record<string, unknown>

// ── The shared rules ──────────────────────────────────────────────────────────────────────────

test('a revision id is vpsrev- and the job id without its prefix, inside the worker\'s :rev pattern, with no dot', () => {
  assertEquals(vpsRevisionIdForJob('job-1764417600000-ab12cd34'), 'vpsrev-1764417600000-ab12cd34')
  assertEquals(vpsRevisionIdForJob('task-1'), null, 'a job id of another shape mints none')
  assertEquals(vpsRevisionIdForJob('job-a.b'), null, 'a dot would end the map id MapLocalizer reads')
  const workerRev = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/
  const longest = `vpsrev-${'a'.repeat(80)}`
  assert(VPS_REVISION_ID_RE.test(longest) && workerRev.test(longest), 'the longest revision id is a worker map id')
  for (const bad of ['vpsrev-', `vpsrev-${'a'.repeat(81)}`, 'vpsrev-a.b', 'vpsrev-a/b', 'job-1', 'VPSREV-1', ' vpsrev-1']) {
    assertEquals(isVpsRevisionId(bad), false, bad)
  }
  assertEquals(isVpsRevisionId(7), false)
})

test('the version: absent and anything that is not a count of at least 1 reads as 0, and a write names a whole number', () => {
  assertEquals(placeVpsMapsVersion({}), 0)
  assertEquals(placeVpsMapsVersion(null), 0)
  assertEquals(placeVpsMapsVersion({ vpsMapsVersion: 3 }), 3)
  for (const broken of [Number.NaN, 2.5, -1, 0]) assertEquals(placeVpsMapsVersion({ vpsMapsVersion: broken }), 0, String(broken))
  assertEquals([0, 4].map(isVpsMapsVersion), [true, true])
  assertEquals(['1', -1, 0.5, Number.NaN, null].map(isVpsMapsVersion), [false, false, false, false, false])
})

test('a revision is current only while the Place holds the frame it is fitted in, and a frame with no id is none', () => {
  assertEquals(isCurrentRevision(place(), revision(1)), true)
  assertEquals(isCurrentRevision(place({ spatialFrame: GEN_B }), revision(1)), false)
  assertEquals(isCurrentRevision(place({ spatialFrame: undefined }), revision(1)), false)
  assertEquals(isCurrentRevision(place({ spatialFrame: { ...GEN_A, frameId: undefined } as ProjectSpatialFrame }), revision(1)), false)
})

test('the answering revision is the one active revision while it is current, and none when two are active', () => {
  assertEquals(answeringRevision(place({ vpsMaps: [fitted(1, 'qualified'), fitted(2, 'active')] }))?.revisionId, revisionIdOf(2))
  assertEquals(answeringRevision(place({ vpsMaps: [fitted(1, 'qualified')] })), null, 'qualified does not answer')
  assertEquals(answeringRevision(place({ vpsMaps: [fitted(1, 'active')], spatialFrame: GEN_B })), null, 'nor does an active map of another frame')
  assertEquals(answeringRevision(place({ vpsMaps: [fitted(1, 'active'), fitted(2, 'active')] })), null, 'two are ambiguous: refused, not guessed')
  assertEquals(answeringRevision(place()), null)
})

// ── The jobs' writers ─────────────────────────────────────────────────────────────────────────

test('add: added at building, exists for its own revision, gone for a revoked or stale one and for another frame, limit at the bound', () => {
  const projects = [place()]
  const added = addVpsMapRevision(projects, 'proj-1', revision(1), NOW)
  assertEquals(added, { result: 'added', save: true })
  assertEquals(projects[0]!.vpsMaps, [revision(1)])
  assertEquals(projects[0]!.vpsMapsVersion, 1, 'an accepted write raises the version')
  assertEquals(projects[0]!.updatedAt, NOW)

  // A requeued job finds the revision its job id names and re-attaches: nothing is written.
  assertEquals(addVpsMapRevision(projects, 'proj-1', revision(1), NOW + 1), { result: 'exists', save: false })
  assertEquals(projects[0]!.vpsMapsVersion, 1)

  // A revision that is revoked or stale is gone for good, and so is one whose Place has left the registry.
  projects[0]!.vpsMaps![0]!.status = 'revoked'
  assertEquals(addVpsMapRevision(projects, 'proj-1', revision(1), NOW).result, 'gone')
  projects[0]!.vpsMaps![0]!.status = 'stale'
  assertEquals(addVpsMapRevision(projects, 'proj-1', revision(1), NOW).result, 'gone')
  assertEquals(addVpsMapRevision([], 'proj-1', revision(1), NOW).result, 'gone')

  // Only while the Place's frame has an id, and it is the revision's.
  for (const spatialFrame of [GEN_B, undefined, { ...GEN_A, frameId: undefined } as ProjectSpatialFrame]) {
    const other = [place({ spatialFrame })]
    assertEquals(addVpsMapRevision(other, 'proj-1', revision(2), NOW), { result: 'gone', save: false })
    assertEquals(other[0]!.vpsMaps, undefined, 'nothing is written')
  }

  // The bound counts every revision, whatever its status.
  const full = [place({ vpsMaps: Array.from({ length: MAX_VPS_MAPS_PER_PLACE }, (_, i) => fitted(100 + i, 'revoked')), vpsMapsVersion: 30 })]
  assertEquals(addVpsMapRevision(full, 'proj-1', revision(1), NOW), { result: 'limit', save: false })
  assertEquals(full[0]!.vpsMaps!.length, MAX_VPS_MAPS_PER_PLACE)
  assertEquals(full[0]!.vpsMapsVersion, 30)
})

test('add: a revision a build may not add is a mistake in the caller, and throws', () => {
  for (const [what, bad] of [
    ['a fitted revision', revision(1, { fit: FIT })],
    ['another status', revision(1, { status: 'qualified' })],
    ['an id that is not one', revision(1, { revisionId: 'vpsrev-a.b' })],
    ['another Place', revision(1, { projectId: 'proj-2' })],
    ['no frame id', revision(1, { frameId: '' })],
    ['a revoked one', revision(1, { revokedAt: '2026-11-29T10:00:00.000Z' })],
  ] as const) {
    assertThrows(() => addVpsMapRevision([place()], 'proj-1', bad, NOW), TypeError, undefined, what)
  }
})

test('update: only while building and current; the same change twice is one write; qualify needs a fit and a coverage', () => {
  const projects = [place({ vpsMaps: [revision(1)], vpsMapsVersion: 1 })]
  const done = { ...build(1), counts: { images: 120, registered: 118, points3D: 40_000 }, files: [{ name: 'features.h5', bytes: 10, sha256: 'a'.repeat(64) }] }
  assertEquals(updateVpsMapRevision(projects, 'proj-1', revisionIdOf(1), { build: done }, NOW), { result: 'updated', save: true })
  assertEquals(projects[0]!.vpsMaps![0]!.build, done)
  assertEquals(projects[0]!.vpsMapsVersion, 2)
  assertEquals(updateVpsMapRevision(projects, 'proj-1', revisionIdOf(1), { build: done }, NOW), { result: 'updated', save: false }, 'a replay')
  assertEquals(projects[0]!.vpsMapsVersion, 2)

  assertThrows(() => updateVpsMapRevision(projects, 'proj-1', revisionIdOf(1), { qualify: true }, NOW), TypeError)
  assertThrows(() => updateVpsMapRevision(projects, 'proj-1', revisionIdOf(1), { fit: FIT, qualify: true }, NOW), TypeError)
  assertEquals(projects[0]!.vpsMaps![0]!.status, 'building', 'a refused qualification changes nothing')

  // The register job's fit that missed a target: recorded, and the revision stays building for a later run.
  assertEquals(updateVpsMapRevision(projects, 'proj-1', revisionIdOf(1), { fit: FIT, coverage: COVERAGE }, NOW).result, 'updated')
  assertEquals(projects[0]!.vpsMaps![0]!.status, 'building')
  assertEquals(updateVpsMapRevision(projects, 'proj-1', revisionIdOf(1), { qualify: true }, NOW).result, 'updated', 'with the fit stored')
  assertEquals(projects[0]!.vpsMaps![0]!.status, 'qualified')
  assertEquals(projects[0]!.vpsMapsVersion, 4)

  // Once qualified, or stale, revoked or gone, a job writes nothing more.
  assertEquals(updateVpsMapRevision(projects, 'proj-1', revisionIdOf(1), { fit: { ...FIT, scale: 2 } }, NOW), { result: 'gone', save: false })
  for (const status of ['stale', 'revoked'] as const) {
    const held = [place({ vpsMaps: [revision(1, { status })] })]
    assertEquals(updateVpsMapRevision(held, 'proj-1', revisionIdOf(1), { fit: FIT }, NOW).result, 'gone', status)
  }
  assertEquals(updateVpsMapRevision(projects, 'proj-1', revisionIdOf(9), { fit: FIT }, NOW).result, 'gone')
  assertEquals(updateVpsMapRevision([], 'proj-1', revisionIdOf(1), { fit: FIT }, NOW).result, 'gone')

  // A frame replaced during the job: the revision is not current, and the fit of the old frame is not written into it.
  const moved = [place({ vpsMaps: [revision(1)], spatialFrame: GEN_B })]
  assertEquals(updateVpsMapRevision(moved, 'proj-1', revisionIdOf(1), { fit: FIT, coverage: COVERAGE, qualify: true }, NOW), { result: 'gone', save: false })
  assertEquals(moved[0]!.vpsMaps![0], revision(1))
})

// ── The owner's status write ──────────────────────────────────────────────────────────────────

test('status: a body that is not a write is a 400, and a Place or revision that is not there a 404, and nothing changes', () => {
  const projects = [place({ vpsMaps: [fitted(1, 'qualified')], vpsMapsVersion: 2 })]
  for (const [what, bad] of [
    ['not an object', [1]],
    ['no status', { expectedVersion: 2 }],
    ['a status the owner does not write', { status: 'qualified', expectedVersion: 2 }],
    ['no version', { status: 'active' }],
    ['a version as text', { status: 'active', expectedVersion: '2' }],
    ['a fractional version', { status: 'active', expectedVersion: 1.5 }],
  ] as const) {
    const reply = write(projects, 1, bad)
    assertEquals([reply.result.status, reply.save], [400, false], what)
  }
  assertEquals(applyVpsMapStatusWrite(projects, 'proj-1', 'not-a-revision', { status: 'active', expectedVersion: 2 }, NOW).result.status, 400)
  assertEquals(applyVpsMapStatusWrite(projects, 'proj-2', revisionIdOf(1), { status: 'active', expectedVersion: 2 }, NOW).result.status, 404)
  assertEquals(write(projects, 9, { status: 'active', expectedVersion: 2 }).result.status, 404)
  assertEquals([statusOf(projects[0]!, 1), projects[0]!.vpsMapsVersion], ['qualified', 2])
})

test('status: activate a qualified current revision; the one active before goes back to qualified; the replay and the 409s', () => {
  const projects = [place({ vpsMaps: [fitted(1, 'qualified'), fitted(2, 'qualified'), revision(3)], vpsMapsVersion: 5 })]

  // A write from an older read is told what the Place holds, and nothing changes.
  const stale = write(projects, 1, { status: 'active', expectedVersion: 4 })
  assertEquals([stale.result.status, stale.save], [409, false])
  assertEquals(body(stale)['current'], { vpsMaps: projects[0]!.vpsMaps, vpsMapsVersion: 5 })
  assertEquals(body(stale)['code'], undefined, 'a lost race carries no code')

  const first = write(projects, 1, { status: 'active', expectedVersion: 5 })
  assertEquals([first.result.status, first.save], [200, true])
  assertEquals(body(first)['vpsMapsVersion'], 6)
  assertEquals((body(first)['revision'] as VpsMapRevision).status, 'active')
  assertEquals(answeringRevision(projects[0]!)?.revisionId, revisionIdOf(1))
  assertEquals(projects[0]!.updatedAt, NOW)

  // The same write again, from the read before it: the same write, not a conflict.
  const replay = write(projects, 1, { status: 'active', expectedVersion: 5 })
  assertEquals([replay.result.status, replay.save], [200, false])
  assertEquals(body(replay), { vpsMapsVersion: 6, revision: projects[0]!.vpsMaps![0], unchanged: true })

  // One active revision per Place.
  assertEquals(write(projects, 2, { status: 'active', expectedVersion: 6 }).result.status, 200)
  assertEquals([statusOf(projects[0]!, 1), statusOf(projects[0]!, 2)], ['qualified', 'active'])
  assertEquals(projects[0]!.vpsMaps!.filter((item) => item.status === 'active').length, 1)
  assertEquals(answeringRevision(projects[0]!)?.revisionId, revisionIdOf(2))
  assertEquals(projects[0]!.vpsMapsVersion, 7)

  // A building revision has not passed its check.
  const building = write(projects, 3, { status: 'active', expectedVersion: 7 })
  assertEquals([building.result.status, body(building)['code']], [409, 'not-qualified'])
  assertEquals(body(building)['current'], { vpsMaps: projects[0]!.vpsMaps, vpsMapsVersion: 7 })
  assertEquals(projects[0]!.vpsMapsVersion, 7)
})

test('status: revoke any status but revoked, with revokedAt; a revoked or stale revision is never activated again', () => {
  const projects = [place({ vpsMaps: [fitted(1, 'active'), fitted(2, 'stale'), fitted(3, 'qualified', { frameId: 'gen-0' })], vpsMapsVersion: 1 })]
  const revoked = write(projects, 1, { status: 'revoked', expectedVersion: 1 })
  assertEquals(revoked.result.status, 200)
  assertEquals(projects[0]!.vpsMaps![0]!.revokedAt, new Date(NOW).toISOString())
  assertEquals(answeringRevision(projects[0]!), null, 'queries stop')
  assertEquals(body(write(projects, 1, { status: 'revoked', expectedVersion: 0 }))['unchanged'], true, 'whatever the version')

  const again = write(projects, 1, { status: 'active', expectedVersion: 2 })
  assertEquals([again.result.status, body(again)['code']], [409, 'revoked'])
  const old = write(projects, 2, { status: 'active', expectedVersion: 2 })
  assertEquals([old.result.status, body(old)['code']], [409, 'stale'])
  // A qualified revision of a frame the Place no longer holds is stale too, whatever it still says.
  const elsewhere = write(projects, 3, { status: 'active', expectedVersion: 2 })
  assertEquals([elsewhere.result.status, body(elsewhere)['code']], [409, 'stale'])
  assertEquals(projects[0]!.vpsMapsVersion, 2)

  assertEquals(write(projects, 2, { status: 'revoked', expectedVersion: 2 }).result.status, 200, 'a stale revision can be revoked')
  assertEquals(statusOf(projects[0]!, 2), 'revoked')
  assertEquals(projects[0]!.vpsMapsVersion, 3)
})

// ── The frame write ───────────────────────────────────────────────────────────────────────────

test('a new frame generation makes building, qualified and active revisions stale in the same step, with one version raise', () => {
  const vpsMaps = [revision(1), fitted(2, 'qualified'), fitted(3, 'active'), fitted(4, 'revoked', { revokedAt: '2026-11-29T09:00:00.000Z' }), fitted(5, 'stale', { frameId: 'gen-0' })]
  const projects = [place({ vpsMaps, vpsMapsVersion: 7 })]

  // Within one generation (the frame written again, with the names of its points): every revision is still current.
  const named = applySpatialFrameWrite(projects, 'proj-1', { frame: { ...GEN_A, pointLabels: ['door', 'corner'] }, expectedRevision: 1 }, NOW)
  assertEquals(named.result.status, 200, JSON.stringify(named.result.body))
  assertEquals(projects[0]!.vpsMaps!.map((item) => item.status), ['building', 'qualified', 'active', 'revoked', 'stale'])
  assertEquals(projects[0]!.vpsMapsVersion, 7)
  assertEquals(answeringRevision(projects[0]!)?.revisionId, revisionIdOf(3))

  // A new generation: the frame and the staleness are one write, and the answer is the frame's, as it always was.
  const replaced = applySpatialFrameWrite(projects, 'proj-1', { frame: GEN_B, expectedRevision: 2, replaces: { frameId: 'gen-a', reason: 'override' } }, NOW)
  assertEquals(replaced, { result: { status: 200, body: { revision: 3, frame: GEN_B } }, save: true })
  assertEquals(projects[0]!.vpsMaps!.map((item) => item.status), ['stale', 'stale', 'stale', 'revoked', 'stale'])
  assertEquals(projects[0]!.vpsMaps![3]!.revokedAt, '2026-11-29T09:00:00.000Z', 'a revoked revision stays revoked, as it was')
  assertEquals(projects[0]!.vpsMapsVersion, 8)
  assertEquals(answeringRevision(projects[0]!), null)

  // And it cannot be activated again: its frame never comes back.
  const back = write(projects, 3, { status: 'active', expectedVersion: 8 })
  assertEquals([back.result.status, body(back)['code']], [409, 'stale'])

  // Nothing left to mark: no second raise.
  assertEquals(markStaleVpsMaps(projects[0]!), 0)
  assertEquals(projects[0]!.vpsMapsVersion, 8)
})

test('a refused frame write marks nothing, and a Place with no maps gets no field from a frame write', () => {
  const projects = [place({ vpsMaps: [fitted(1, 'active')], vpsMapsVersion: 2 })]
  const refused = applySpatialFrameWrite(projects, 'proj-1', { frame: GEN_B, expectedRevision: 1 }, NOW)
  assertEquals([refused.result.status, refused.save], [409, false], 'a new generation must say what it replaces')
  assertEquals([statusOf(projects[0]!, 1), projects[0]!.vpsMapsVersion], ['active', 2])

  const bare = [place()]
  assertEquals(applySpatialFrameWrite(bare, 'proj-1', { frame: GEN_B, expectedRevision: 1, replaces: { frameId: 'gen-a', reason: 'upgrade' } }, NOW).result.status, 200)
  assertEquals(['vpsMaps' in bare[0]!, 'vpsMapsVersion' in bare[0]!], [false, false])
})

// ── A deletion's registry steps ───────────────────────────────────────────────────────────────

test('deletion: the revocation names the version unless the revision is revoked already, and the record goes once', () => {
  const projects = [place({ vpsMaps: [fitted(1, 'active'), fitted(2, 'qualified')], vpsMapsVersion: 4 })]
  const conflict = revokeVpsMapForDeletion(projects, 'proj-1', revisionIdOf(1), 3, NOW)
  assertEquals(conflict, { result: { kind: 'conflict', current: { vpsMaps: projects[0]!.vpsMaps!, vpsMapsVersion: 4 } }, save: false })
  assertEquals(statusOf(projects[0]!, 1), 'active')

  assertEquals(revokeVpsMapForDeletion(projects, 'proj-1', revisionIdOf(1), 4, NOW), { result: { kind: 'revoked', vpsMapsVersion: 5 }, save: true })
  assertEquals([statusOf(projects[0]!, 1), projects[0]!.vpsMaps![0]!.revokedAt], ['revoked', new Date(NOW).toISOString()])
  // A retry, whatever version it names, does not write the revocation again.
  assertEquals(revokeVpsMapForDeletion(projects, 'proj-1', revisionIdOf(1), 0, NOW + 5), { result: { kind: 'revoked', vpsMapsVersion: 5 }, save: false })
  assertEquals(projects[0]!.vpsMaps![0]!.revokedAt, new Date(NOW).toISOString())
  // A deletion that names no version (a session's): revoked as it stands.
  assertEquals(revokeVpsMapForDeletion(projects, 'proj-1', revisionIdOf(2), null, NOW).result, { kind: 'revoked', vpsMapsVersion: 6 })
  assertEquals(revokeVpsMapForDeletion(projects, 'proj-1', revisionIdOf(9), null, NOW).result, { kind: 'absent' })
  assertEquals(revokeVpsMapForDeletion([], 'proj-1', revisionIdOf(1), null, NOW).result, { kind: 'absent' })

  assertEquals(removeVpsMapRecord(projects, 'proj-1', revisionIdOf(1), NOW), { result: { kind: 'removed', vpsMapsVersion: 7 }, save: true })
  assertEquals(projects[0]!.vpsMaps!.map((item) => item.revisionId), [revisionIdOf(2)])
  assertEquals(removeVpsMapRecord(projects, 'proj-1', revisionIdOf(1), NOW), { result: { kind: 'removed', vpsMapsVersion: 7 }, save: false }, 'already gone')
  assertEquals(removeVpsMapRecord([], 'proj-1', revisionIdOf(1), NOW).result, { kind: 'place-gone' })
})

// ── The whole-record PUT ──────────────────────────────────────────────────────────────────────

test('the whole-record PUT keeps the stored maps and their version, and ignores the body\'s', () => {
  const stored = place({ vpsMaps: [fitted(1, 'active')], vpsMapsVersion: 4 })
  const body = { ...place(), name: 'Renamed', vpsMaps: [], vpsMapsVersion: 99 } as unknown as Record<string, unknown>
  const rebuilt = placeFromBody(body, 'proj-1', NOW, stored)
  assertEquals(rebuilt.name, 'Renamed', 'the rest is the body\'s')
  assertEquals([rebuilt.vpsMaps, rebuilt.vpsMapsVersion], [stored.vpsMaps, 4])

  // A copy from a build that never knew the fields does not erase them.
  const older = { ...place(), name: 'Older build' } as unknown as Record<string, unknown>
  assertEquals(placeFromBody(older, 'proj-1', NOW, stored).vpsMaps, stored.vpsMaps)

  // A body cannot give a Place maps it has none of.
  const claim = placeFromBody({ ...place(), vpsMaps: [fitted(1, 'active')], vpsMapsVersion: 3 } as unknown as Record<string, unknown>, 'proj-1', NOW, place())
  assertEquals(['vpsMaps' in claim, 'vpsMapsVersion' in claim], [false, false])
})
