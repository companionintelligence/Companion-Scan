/**
 * Deleting a Place's visual map wherever it lives (server/vps/vps_map_deletion.ts, wave 22 ticket 0004, ADR 0018 decision
 * 10), on real temporary folders: a registry file written through `saveRegistry`, world files under the real world lock, the
 * map folders in the Place's own data folder, and a stub of the VPS worker that holds maps.
 *
 * The first test is the OpenVPS pilot's deletion test (docs/pipelines/openvps.md, stage 4): after an owner's delete, no file,
 * derived feature, partial download, queued job, loaded map or record of the map is left. Then:
 *  - a running job refuses the deletion with 409 and leaves the map revoked, so it answers no query; the caller's own job
 *    (`ownJobId`) does not;
 *  - a worker that fails is a 500 that keeps the revoked record, and the same request finishes the job;
 *  - a stale version is a 409 that changes nothing;
 *  - the session hook deletes every map built from the session, in any Place, and throws while a job runs on one, so the
 *    session is kept; the retention purge's `deleteSessionDirectories` reaches it;
 *  - `releaseVpsMapsOfPlace` takes out the queued jobs and asks the worker, and refuses while a job runs.
 *
 * The routes over HTTP, with the real server, are in vps_map_routes.test.ts.
 */
import { assert, assertEquals, assertFalse, assertRejects } from './assert.ts'
import {
  deleteVpsMapRevision,
  deleteVpsMapsOfSession,
  jobWorksOnRevision,
  releaseVpsMapsOfPlace,
  UNCONFIGURED_VPS_WORKER,
  type VpsMapDeletionDeps,
  VpsMapDeletionError,
  vpsMapDirPath,
  VpsMapJobRunningError,
  vpsMapPartialDirPath,
  type VpsWorkerMaps,
} from '../../../server/vps/vps_map_deletion.ts'
import { answeringRevision, vpsRevisionIdForJob } from '../../../src/world/vps-maps.ts'
import { readRegistry, saveRegistry } from '../../../server/wp-a-projects.ts'
import { deleteSessionDirectories } from '../../../server/session_deletion.ts'
import { purgeExpiredKeyframeSessions } from '../../../server/keyframe_retention.ts'
import { removePlaceMedia } from '../../../server/place_deletion.ts'
import { withWorldLock } from '../../../server/world/world_lock.ts'
import { isNotFound, makeTempDir } from '../../../server/fs_util.ts'
import type { Project, ProjectSpatialFrame, VpsMapRevision, VpsMapStatus, WorldProject } from '../../../src/world/types.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

// ── Fixtures ─────────────────────────────────────────────────────────────────────────────────────

const S1 = 'sess-11111111-1111-4111-8111-111111111111'
const S2 = 'sess-22222222-2222-4222-8222-222222222222'
const S3 = 'sess-33333333-3333-4333-8333-333333333333'
const FRAME: ProjectSpatialFrame = {
  version: 1,
  createdAt: '2026-11-16T08:00:00.000Z',
  method: 'two-point-ground',
  landmark: { x: 0, y: 0, z: 0 },
  headingMarker: { x: 0, y: 0, z: 2 },
  separationM: 2,
  toleranceM: 0.15,
  anchorBearingDeg: null,
  frameId: 'gen-a',
} as ProjectSpatialFrame
const NOW = Date.parse('2026-11-29T12:00:00.000Z')

const jobIdOf = (n: number) => `job-1764417600000-${String(n).padStart(8, '0')}`
const rev = (n: number) => vpsRevisionIdForJob(jobIdOf(n))!

/** Revision `n` of `projectId`, built from `sessions`, at `status`. */
function revision(n: number, projectId: string, sessions: string[], status: VpsMapStatus): VpsMapRevision {
  return {
    revisionId: rev(n),
    projectId,
    frameId: 'gen-a',
    sources: sessions.map((sessionId, i) => ({ scanId: `scan-${i}`, sessionId, epoch: 0, frameFingerprint: `fingerprint-${i}` })),
    build: {
      upstream: { openvps: 'dd8df87d756e1417a66d4ea76c19c18cb02d8812', hloc: 'hloc-pin' },
      patches: ['inliers'],
      jobId: jobIdOf(n),
      features: 'superpoint_aachen',
      matcher: 'superpoint+lightglue',
      retrieval: 'netvlad',
      pairs: 'from_poses',
      preprocessing: null,
      counts: null,
      files: [],
    },
    fit: null,
    coverage: null,
    status,
    createdAt: '2026-11-29T10:00:00.000Z',
  }
}

function place(projectId: string, vpsMaps: VpsMapRevision[], vpsMapsVersion: number): Project {
  return { projectId, name: projectId, createdAt: 1, updatedAt: 2, floors: [], spatialFrame: FRAME, spatialFrameRevision: 1, vpsMaps, vpsMapsVersion }
}

/** The files a built map leaves beside its Place, and a download that has not been published. */
const MAP_FILES = ['config.yaml', 'transform.json', 'build.json', 'cameras.bin', 'images.bin', 'points3D.bin', 'features.h5', 'global_features.h5']

/** The VPS worker, as a deletion sees it: the maps it holds, what it was asked, and a failure to give. */
class StubWorker implements VpsWorkerMaps {
  readonly held = new Set<string>()
  readonly asked: string[] = []
  failures = 0

  removeMap(mapId: string): Promise<'removed' | 'absent'> {
    this.asked.push(mapId)
    if (this.failures > 0) {
      this.failures -= 1
      return Promise.reject(new Error('the worker did not answer'))
    }
    return Promise.resolve(this.held.delete(mapId) ? 'removed' : 'absent')
  }
}

type StoredJob = { jobId: string; type: string; status: string; payload?: Record<string, unknown> }

function job(jobId: string, status: string, payload?: Record<string, unknown>, type = 'vps-map-register'): StoredJob {
  return { jobId, type, status, ...(payload ? { payload } : {}) }
}

interface Rig {
  media: string
  sessions: string
  scans: string
  worker: StubWorker
  deps: VpsMapDeletionDeps
  /** How many times a deletion opened a world. */
  worldReads: () => number
  registry(): Promise<Project[]>
  revisionsOf(projectId: string): Promise<VpsMapRevision[]>
  jobsOf(projectId: string): Promise<StoredJob[]>
  writeWorld(projectId: string, jobs: StoredJob[]): Promise<void>
  /** Writes a built map's folder and a partial download beside it. */
  writeMap(projectId: string, revisionId: string): Promise<void>
  mapFolders(projectId: string, revisionId: string): Promise<{ map: boolean; partial: boolean }>
}

async function exists(path: string): Promise<boolean> {
  return await fs.lstat(path).then(() => true, () => false)
}

async function withRig(places: Project[], run: (rig: Rig) => Promise<void>): Promise<void> {
  const root = await makeTempDir({ prefix: 'vps-map-deletion-' })
  const scans = `${root}/scans`
  const media = `${scans}/projects`
  const sessions = `${scans}/sessions`
  const worlds = `${root}/worlds`
  const registryPath = `${root}/projects.json`
  await fs.mkdir(media, { recursive: true })
  await fs.mkdir(sessions, { recursive: true })
  await fs.mkdir(worlds, { recursive: true })
  await saveRegistry(registryPath, places)

  // The registry's one-writer step, as server/main.ts runs it: one queue, read, mutate, save.
  let queue: Promise<void> = Promise.resolve()
  const mutateProjects = <T>(mutator: (projects: Project[]) => { result: T; save: boolean } | Promise<{ result: T; save: boolean }>): Promise<T> => {
    const step = queue.then(async () => {
      const projects = (await readRegistry(registryPath)) ?? []
      const { result, save } = await mutator(projects)
      if (save) await saveRegistry(registryPath, projects)
      return result
    })
    queue = step.then(() => undefined, () => undefined)
    return step
  }
  const worldPath = (projectId: string) => `${worlds}/project-${projectId}.json`
  let reads = 0
  const worker = new StubWorker()
  const deps: VpsMapDeletionDeps = {
    mutateProjects,
    loadProjects: async () => (await readRegistry(registryPath)) ?? [],
    // main.ts's mutatePlaceWorldFile: the world file as it is held, under the world's lock, written back only when changed.
    mutatePlaceWorld: (projectId, mutator) =>
      withWorldLock(`project-${projectId}`, async () => {
        reads += 1
        let world: WorldProject
        try {
          world = JSON.parse(await fs.readFile(worldPath(projectId), 'utf8'))
        } catch (error) {
          if (isNotFound(error)) return
          throw error
        }
        if (mutator(world)) await fs.writeFile(worldPath(projectId), JSON.stringify(world, null, 2))
      }),
    mediaDir: media,
    worker,
    now: () => NOW,
  }
  const rig: Rig = {
    media,
    sessions,
    scans,
    worker,
    deps,
    worldReads: () => reads,
    registry: async () => (await readRegistry(registryPath)) ?? [],
    revisionsOf: async (projectId) => (await rig.registry()).find((item) => item.projectId === projectId)?.vpsMaps ?? [],
    jobsOf: async (projectId) => (JSON.parse(await fs.readFile(worldPath(projectId), 'utf8')) as { jobs: StoredJob[] }).jobs,
    writeWorld: async (projectId, jobs) => {
      const world = { worldId: `world-project-${projectId}`, shareSlug: `project-${projectId}`, projectId, scans: [], members: [], jobs }
      await fs.writeFile(worldPath(projectId), JSON.stringify(world, null, 2))
    },
    writeMap: async (projectId, revisionId) => {
      const dir = vpsMapDirPath(media, projectId, revisionId)!
      await fs.mkdir(`${dir}/hloc_reconstruction`, { recursive: true })
      for (const name of MAP_FILES) await fs.writeFile(`${dir}/hloc_reconstruction/${name}`, `camera-derived ${name}`)
      const partial = vpsMapPartialDirPath(media, projectId, revisionId)!
      await fs.mkdir(partial, { recursive: true })
      await fs.writeFile(`${partial}/features.h5`, 'half a download')
      worker.held.add(revisionId)
    },
    mapFolders: async (projectId, revisionId) => ({
      map: await exists(vpsMapDirPath(media, projectId, revisionId)!),
      partial: await exists(vpsMapPartialDirPath(media, projectId, revisionId)!),
    }),
  }
  try {
    await run(rig)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

// ── One revision ──────────────────────────────────────────────────────────────────────────────

test('the pilot\'s deletion test: files, derived features and the partial download gone, queued jobs out of the world, the worker asked, the record gone', async () => {
  await withRig([place('proj-1', [revision(1, 'proj-1', [S1], 'active'), revision(2, 'proj-1', [S2], 'qualified')], 6)], async (rig) => {
    await rig.writeMap('proj-1', rev(1))
    await rig.writeMap('proj-1', rev(2))
    await rig.writeWorld('proj-1', [
      job('job-register-1', 'queued', { revisionId: rev(1) }),
      job('job-register-2', 'queued', { revisionId: rev(2) }),
      job(jobIdOf(1), 'completed', undefined, 'vps-map-build'),
      job('job-export', 'queued', undefined, 'export-world'),
    ])
    assert((await rig.mapFolders('proj-1', rev(1))).map, 'the premise: the map is on disk')

    const reply = await deleteVpsMapRevision(rig.deps, 'proj-1', rev(1), { expectedVersion: 6 })
    assertEquals(reply, {
      status: 200,
      body: { vpsMapsVersion: 8, removed: { revisionId: rev(1), jobsCancelled: 1, worker: 'removed', files: 2 } },
    })

    assertEquals(await rig.mapFolders('proj-1', rev(1)), { map: false, partial: false }, 'no file, derived feature or partial download is left')
    assertEquals(await rig.mapFolders('proj-1', rev(2)), { map: true, partial: true }, 'another map of the Place is not touched')
    assertEquals((await rig.jobsOf('proj-1')).map((item) => item.jobId), ['job-register-2', jobIdOf(1), 'job-export'], 'only its queued job left the world')
    assertEquals(rig.worker.asked, [rev(1)])
    assertFalse(rig.worker.held.has(rev(1)), 'no loaded map is left on the worker')
    assert(rig.worker.held.has(rev(2)))

    const held = (await rig.registry())[0]!
    assertEquals(held.vpsMaps!.map((item) => item.revisionId), [rev(2)], 'the record is gone')
    assertEquals(held.vpsMapsVersion, 8, 'revoked, then removed: two writes')
    assertEquals(answeringRevision(held), null, 'the map that answered is gone, and the other one is not active')
    assertEquals(held.updatedAt, NOW)
  })
})

test('a running job refuses the deletion with 409, its id and type, and leaves the map revoked; once it has finished the retry finishes', async () => {
  await withRig([place('proj-1', [revision(1, 'proj-1', [S1], 'active')], 3)], async (rig) => {
    await rig.writeMap('proj-1', rev(1))
    await rig.writeWorld('proj-1', [job('job-register-1', 'processing', { revisionId: rev(1) }), job('job-register-2', 'queued', { revisionId: rev(1) })])

    const refused = await deleteVpsMapRevision(rig.deps, 'proj-1', rev(1), { expectedVersion: 3 })
    assertEquals(refused.status, 409)
    assertEquals(refused.body, {
      error: (refused.body as { error: string }).error,
      code: 'job-running',
      jobs: [{ jobId: 'job-register-1', type: 'vps-map-register' }],
    })
    const kept = (await rig.revisionsOf('proj-1'))[0]!
    assertEquals([kept.status, kept.revokedAt], ['revoked', new Date(NOW).toISOString()], 'it answers no query from the first step')
    assertEquals(answeringRevision((await rig.registry())[0]!), null)
    assertEquals(await rig.mapFolders('proj-1', rev(1)), { map: true, partial: true }, 'its files stay while the job may write them')
    assertEquals(rig.worker.asked, [], 'the worker is not asked')
    assertEquals((await rig.jobsOf('proj-1')).length, 2, 'and nothing is cancelled while a job runs')

    // The job finishes; the same request, naming the version it read before, finishes the deletion: one more write.
    await rig.writeWorld('proj-1', [job('job-register-1', 'completed', { revisionId: rev(1) }), job('job-register-2', 'queued', { revisionId: rev(1) })])
    const retried = await deleteVpsMapRevision(rig.deps, 'proj-1', rev(1), { expectedVersion: 3 })
    assertEquals(retried, { status: 200, body: { vpsMapsVersion: 5, removed: { revisionId: rev(1), jobsCancelled: 1, worker: 'removed', files: 2 } } })
    assertEquals(await rig.revisionsOf('proj-1'), [])
  })
})

test('the build that minted a revision is working on it even with no revision in its payload, and its own job id lets it delete its own', async () => {
  assert(jobWorksOnRevision({ jobId: jobIdOf(1) }, new Set([rev(1)])), 'the build job, by its id')
  assert(jobWorksOnRevision({ jobId: 'job-other', payload: { revisionId: rev(1) } }, new Set([rev(1)])), 'a job that names it')
  assertFalse(jobWorksOnRevision({ jobId: jobIdOf(2), payload: { revisionId: rev(3) } }, new Set([rev(1)])))
  assertFalse(jobWorksOnRevision({ jobId: 'task-1', payload: { revisionId: 7 } }, new Set([rev(1)])))

  await withRig([place('proj-1', [revision(1, 'proj-1', [S1], 'building')], 1)], async (rig) => {
    await rig.writeMap('proj-1', rev(1))
    await rig.writeWorld('proj-1', [job(jobIdOf(1), 'processing', undefined, 'vps-map-build')])
    const other = await deleteVpsMapRevision(rig.deps, 'proj-1', rev(1), { expectedVersion: 1 })
    assertEquals([other.status, (other.body as { code?: string }).code], [409, 'job-running'], 'the owner waits for the build')

    // A build that failed removes what it made: its own job is not a job in the way.
    const own = await deleteVpsMapRevision(rig.deps, 'proj-1', rev(1), { expectedVersion: null, ownJobId: jobIdOf(1) })
    assertEquals(own.status, 200, JSON.stringify(own.body))
    assertEquals(await rig.mapFolders('proj-1', rev(1)), { map: false, partial: false })
    assertEquals(await rig.revisionsOf('proj-1'), [])
    assertEquals((await rig.jobsOf('proj-1')).map((item) => item.status), ['processing'], 'and the job itself is left to finish')
  })
})

test('a worker that fails is a 500 that keeps the record, revoked, and the same request finishes the job', async () => {
  await withRig([place('proj-1', [revision(1, 'proj-1', [S1], 'active')], 2)], async (rig) => {
    await rig.writeMap('proj-1', rev(1))
    await rig.writeWorld('proj-1', [job('job-register-1', 'queued', { revisionId: rev(1) })])
    rig.worker.failures = 1

    const failed = await deleteVpsMapRevision(rig.deps, 'proj-1', rev(1), { expectedVersion: 2 })
    assertEquals(failed.status, 500)
    assertFalse(JSON.stringify(failed.body).includes(rig.media), 'the answer names no path')
    assertEquals((await rig.revisionsOf('proj-1')).map((item) => item.status), ['revoked'], 'kept, revoked: it answers no query')
    assertEquals(await rig.mapFolders('proj-1', rev(1)), { map: true, partial: true }, 'nothing is reported done that is not')

    // The retry names the version it read before; the revision is revoked, so that is not a conflict.
    const retried = await deleteVpsMapRevision(rig.deps, 'proj-1', rev(1), { expectedVersion: 2 })
    assertEquals(retried, { status: 200, body: { vpsMapsVersion: 4, removed: { revisionId: rev(1), jobsCancelled: 0, worker: 'removed', files: 2 } } })
    assertEquals(rig.worker.asked, [rev(1), rev(1)])
    assertEquals(await rig.mapFolders('proj-1', rev(1)), { map: false, partial: false })
    assertEquals(await rig.jobsOf('proj-1'), [], 'its queued job went with the first try')
  })
})

test('a stale version is a 409 that changes nothing; a revision or a Place that is not there is a 404; no worker says unconfigured', async () => {
  await withRig([place('proj-1', [revision(1, 'proj-1', [S1], 'active')], 5)], async (rig) => {
    await rig.writeMap('proj-1', rev(1))
    await rig.writeWorld('proj-1', [job('job-register-1', 'queued', { revisionId: rev(1) })])
    const stale = await deleteVpsMapRevision(rig.deps, 'proj-1', rev(1), { expectedVersion: 4 })
    assertEquals(stale.status, 409)
    assertEquals((stale.body as { current: unknown }).current, { vpsMaps: await rig.revisionsOf('proj-1'), vpsMapsVersion: 5 })
    assertEquals((await rig.revisionsOf('proj-1'))[0]!.status, 'active', 'not revoked')
    assertEquals([rig.worker.asked, (await rig.jobsOf('proj-1')).length], [[], 1])
    assertEquals((await rig.mapFolders('proj-1', rev(1))).map, true)

    assertEquals((await deleteVpsMapRevision(rig.deps, 'proj-1', rev(9), { expectedVersion: 5 })).status, 404)
    assertEquals((await deleteVpsMapRevision(rig.deps, 'proj-2', rev(1), { expectedVersion: null })).status, 404)
    assertEquals((await deleteVpsMapRevision(rig.deps, 'proj-1', 'not-a-revision', { expectedVersion: null })).status, 404)

    // With no worker configured (wave 22 ticket 0001 not built), the deletion says so instead of claiming the worker's copy gone.
    const unconfigured = { ...rig.deps, worker: UNCONFIGURED_VPS_WORKER }
    const reply = await deleteVpsMapRevision(unconfigured, 'proj-1', rev(1), { expectedVersion: 5 })
    assertEquals(reply.status, 200)
    assertEquals((reply.body as { removed: { worker: string } }).removed.worker, 'unconfigured')
    assertEquals(await rig.mapFolders('proj-1', rev(1)), { map: false, partial: false })
  })
})

// ── A session's maps ──────────────────────────────────────────────────────────────────────────

test('the session hook deletes every map built from the session, in any Place, naming no version, and leaves the others', async () => {
  await withRig([
    place('proj-1', [revision(1, 'proj-1', [S1], 'active'), revision(2, 'proj-1', [S2], 'qualified')], 4),
    place('proj-2', [revision(3, 'proj-2', [S3, S1], 'stale')], 9),
  ], async (rig) => {
    for (const [projectId, n] of [['proj-1', 1], ['proj-1', 2], ['proj-2', 3]] as const) await rig.writeMap(projectId, rev(n))
    await rig.writeWorld('proj-2', [job('job-register-3', 'queued', { revisionId: rev(3) })])

    assertEquals(await deleteVpsMapsOfSession(rig.deps, S1), 2)
    assertEquals((await rig.revisionsOf('proj-1')).map((item) => item.revisionId), [rev(2)])
    assertEquals(await rig.revisionsOf('proj-2'), [])
    assertEquals(await rig.mapFolders('proj-1', rev(1)), { map: false, partial: false })
    assertEquals(await rig.mapFolders('proj-2', rev(3)), { map: false, partial: false })
    assertEquals(await rig.mapFolders('proj-1', rev(2)), { map: true, partial: true })
    assertEquals(await rig.jobsOf('proj-2'), [])
    assertEquals(rig.worker.asked.sort(), [rev(1), rev(3)].sort())
    assertEquals(await deleteVpsMapsOfSession(rig.deps, S1), 0, 'a second removal finds nothing to do')
  })
})

test('the session hook throws while a job runs on one of its maps, so the session is kept, and the map stays revoked', async () => {
  await withRig([place('proj-1', [revision(1, 'proj-1', [S1], 'active'), revision(2, 'proj-1', [S1], 'qualified')], 2)], async (rig) => {
    await rig.writeMap('proj-1', rev(1))
    await rig.writeMap('proj-1', rev(2))
    await rig.writeWorld('proj-1', [job('job-register-1', 'processing', { revisionId: rev(1) })])
    const error = await assertRejects(() => deleteVpsMapsOfSession(rig.deps, S1), VpsMapJobRunningError)
    assertEquals(error.jobs, [{ jobId: 'job-register-1', type: 'vps-map-register' }])
    assertEquals((await rig.revisionsOf('proj-1')).map((item) => [item.revisionId, item.status]), [[rev(1), 'revoked']], 'the other map went')

    // Through the removal every route and the purge share: the session's folder stays, and the failure is named.
    const session = `${rig.sessions}/${S1}`
    await fs.mkdir(session, { recursive: true })
    await fs.writeFile(`${session}/session.json`, JSON.stringify({ sessionId: S1 }))
    await fs.writeFile(`${session}/kf-00000.jpg`, 'a photograph of a room')
    const report = await deleteSessionDirectories(rig.sessions, [S1], { removeCopies: (id) => deleteVpsMapsOfSession(rig.deps, id) })
    assertEquals(report.failed, [{ sessionId: S1, reason: 'VpsMapJobRunningError' }])
    assert(await exists(`${session}/kf-00000.jpg`), 'the frames are kept with the map they made')

    // A map that cannot be removed from the worker keeps the session too.
    await rig.writeWorld('proj-1', [])
    rig.worker.failures = 1
    await assertRejects(() => deleteVpsMapsOfSession(rig.deps, S1), VpsMapDeletionError)
    assertEquals(await deleteVpsMapsOfSession(rig.deps, S1), 1, 'and asking again finishes')
    assertEquals(await rig.revisionsOf('proj-1'), [])
  })
})

test('the retention purge\'s deleteSessionDirectories reaches the hook: an expired session takes its maps with it', async () => {
  await withRig([place('proj-1', [revision(1, 'proj-1', [S1], 'active'), revision(2, 'proj-1', [S2], 'active')], 2)], async (rig) => {
    await rig.writeMap('proj-1', rev(1))
    await rig.writeMap('proj-1', rev(2))
    await rig.writeWorld('proj-1', [job('job-register-1', 'queued', { revisionId: rev(1) })])
    const session = `${rig.sessions}/${S1}`
    await fs.mkdir(session, { recursive: true })
    await fs.writeFile(`${session}/session.json`, JSON.stringify({ sessionId: S1, startedAt: '2026-01-01T00:00:00.000Z' }))
    await fs.writeFile(`${session}/keyframes.jsonl`, '{}\n')
    await fs.writeFile(`${session}/kf-00000.jpg`, 'a photograph of a room')

    const report = await purgeExpiredKeyframeSessions({
      sessionsDir: rig.sessions,
      scansDir: rig.scans,
      retentionDays: 30,
      dryRun: false,
      // A year on: every date in the session, its files' times included, is older than the period.
      now: Date.now() + 365 * 24 * 60 * 60 * 1000,
      removeCopies: (id) => deleteVpsMapsOfSession(rig.deps, id),
    })
    assertEquals([report.expired, report.deleted, report.failed], [1, 1, 0])
    assertFalse(await exists(session))
    assertEquals((await rig.revisionsOf('proj-1')).map((item) => item.revisionId), [rev(2)], 'the map built from it went with it')
    assertEquals(await rig.mapFolders('proj-1', rev(1)), { map: false, partial: false })
    assertEquals(await rig.jobsOf('proj-1'), [])
    assertEquals(rig.worker.asked, [rev(1)])
  })
})

// ── A Place's maps ────────────────────────────────────────────────────────────────────────────

test('releaseVpsMapsOfPlace takes out the queued jobs of every map of the Place and has the worker remove each; the folder goes with the Place', async () => {
  await withRig([place('proj-1', [revision(1, 'proj-1', [S1], 'active'), revision(2, 'proj-1', [S2], 'revoked')], 3)], async (rig) => {
    await rig.writeMap('proj-1', rev(1))
    await rig.writeMap('proj-1', rev(2))
    await rig.writeWorld('proj-1', [
      job('job-register-1', 'queued', { revisionId: rev(1) }),
      job('job-register-2', 'queued', { revisionId: rev(2) }),
      job('job-export', 'queued', undefined, 'export-world'),
    ])
    const held = (await rig.registry())[0]!
    assertEquals(await releaseVpsMapsOfPlace(rig.deps, held), { maps: 2, jobsCancelled: 2 })
    assertEquals((await rig.jobsOf('proj-1')).map((item) => item.jobId), ['job-export'])
    assertEquals(rig.worker.asked, [rev(1), rev(2)], 'a revoked map is asked for too: revoking does not unload it')
    assertEquals(rig.worker.held.size, 0)
    assertEquals((await rig.registry())[0]!.vpsMaps!.length, 2, 'the records go with the Place, in the caller\'s step')

    // The caller then removes the Place's folder, and every map file and partial download in it goes too.
    assert(await removePlaceMedia(rig.media, 'proj-1'))
    assertEquals(await rig.mapFolders('proj-1', rev(1)), { map: false, partial: false })
    assertEquals(await rig.mapFolders('proj-1', rev(2)), { map: false, partial: false })
  })
})

test('releaseVpsMapsOfPlace refuses while a job runs on one of the maps, and changes nothing; a Place with no maps is not looked at', async () => {
  await withRig([place('proj-1', [revision(1, 'proj-1', [S1], 'active')], 1), place('proj-2', [], 0)], async (rig) => {
    await rig.writeMap('proj-1', rev(1))
    await rig.writeWorld('proj-1', [job(jobIdOf(1), 'processing', undefined, 'vps-map-build'), job('job-register-1', 'queued', { revisionId: rev(1) })])
    const [busy, bare] = await rig.registry()
    const error = await assertRejects(() => releaseVpsMapsOfPlace(rig.deps, busy!), VpsMapJobRunningError)
    assertEquals(error.jobs, [{ jobId: jobIdOf(1), type: 'vps-map-build' }])
    assertEquals((await rig.jobsOf('proj-1')).length, 2)
    assertEquals(rig.worker.asked, [])

    // A worker that fails is thrown, so the caller's step keeps the Place.
    await rig.writeWorld('proj-1', [])
    rig.worker.failures = 1
    await assertRejects(() => releaseVpsMapsOfPlace(rig.deps, busy!), Error, 'the worker did not answer')

    const before = rig.worldReads()
    assertEquals(await releaseVpsMapsOfPlace(rig.deps, bare!), { maps: 0, jobsCancelled: 0 })
    assertEquals(rig.worldReads(), before, 'no world was opened for a Place with no maps')
  })
})

test('a map\'s folders are in the Place\'s own data folder, and a Place or revision id that is not one names none', () => {
  assertEquals(vpsMapDirPath('/data/projects', 'proj-1', rev(1)), `/data/projects/proj-1/vps-maps/${rev(1)}`)
  assertEquals(vpsMapPartialDirPath('/data/projects', 'proj-1', rev(1)), `/data/projects/proj-1/vps-maps/.${rev(1)}.partial`)
  for (const [projectId, revisionId] of [['../proj-1', rev(1)], ['proj-1', '../x'], ['proj-1', 'vpsrev-a.b'], ['', rev(1)]]) {
    assertEquals(vpsMapDirPath('/data/projects', projectId!, revisionId!), null, `${projectId} ${revisionId}`)
    assertEquals(vpsMapPartialDirPath('/data/projects', projectId!, revisionId!), null)
  }
})
