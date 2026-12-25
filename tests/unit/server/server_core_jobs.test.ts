/**
 * The job plumbing fixes of wave 14 ticket 0001:
 *
 *   F-24   sensenova-vision, panoptic-scan and panoptic-lift need a scan, and fail by name without one.
 *   F-27   The pump's deadline signal reaches the runners that can stop on it.
 *   F-28   A panoptic-scan that found objects queues the lift; the request-only types are named.
 *   F-29   splat-train names the trainer that ran; memory-push says whether the GLB went, and is a skip with no
 *          Companion Memory.
 *   F-30   /process-scan files its job in the scan's own Place world, with no newest-GLB fallback; `.lingbot.glb` is
 *          not a scan; a frames `limit` that is not a number is the default.
 *   FN-148 Whole-world jobs dedupe per world, and a dry-run purge never stands in for a real one.
 *   G16    An export asked for its layers or GeoPose is not served by one that was not asked for them.
 */
import { assert, assertEquals, assertFalse, assertMatch } from './assert.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { dedupeKeyFor, jobNeedsScan, panopticLiftFollowsScan, reuseWorldJob, WORLD_JOB_RULES } from '../../../server/world/job_request.ts'
import { deleteSessionDirectories } from '../../../server/session_deletion.ts'
import { configFromEnv as memoryConfig, pushScanToMemory } from '../../../server/memory_push.ts'
import type { ScanManifest, WorldJob } from '../../../src/world/types.ts'
import { defaultWorldTokens, type JobRecord, type RunningServer, startServer, waitForJob } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { makeTempDir } from '../../../server/fs_util.ts'
import { serveFetch } from './http_server.ts'

const read = (rel: string) => fs.readFile(fileURLToPath(new URL(rel, REPO_ROOT)), 'utf8')

// ── Units ────────────────────────────────────────────────────────────────────

test('F-24: the rules table says these three need a scan', () => {
  for (const type of ['sensenova-vision', 'panoptic-scan', 'panoptic-lift', 'splat-train', 'memory-push'] as const) {
    assert(jobNeedsScan(type), type)
  }
  // align-scan works on the whole Place (server/register/align_scan.ts), so it no longer needs one either.
  for (const type of ['export-world', 'thing-correspondence', 'keyframe-purge', 'ingest', 'optimize-scan', 'align-scan'] as const) {
    assertFalse(jobNeedsScan(type), type)
  }
})

test('F-24: the editor\'s scan-required list, once it exists, is the server\'s', async () => {
  // The editor's branch (wave 14 ticket 0005) adds SCAN_REQUIRED_JOB_TYPES to src/world/job-types.ts for its Advanced
  // queue. One list (ADR 0001): when both branches are in, the two must agree type for type. The module is imported by
  // a computed name, so this branch, which does not have it yet, still type-checks and skips the comparison.
  const path = ['..', '..', '..', 'src', 'world', 'job-types.ts'].join('/')
  let editorList: readonly string[] | null = null
  try {
    editorList = ((await import(path)) as { SCAN_REQUIRED_JOB_TYPES?: readonly string[] }).SCAN_REQUIRED_JOB_TYPES ?? null
  } catch { /* not merged yet */ }
  if (editorList === null) return
  const serverList = Object.keys(WORLD_JOB_RULES).filter((type) => jobNeedsScan(type as never)).sort()
  assertEquals([...editorList].sort(), serverList, 'src/world/job-types.ts and server/world/job_request.ts disagree')
})

test('F-28: a lift follows a panoptic-scan that found objects, and nothing else', () => {
  assert(panopticLiftFollowsScan({ status: 'ok', thingCount: 3 }))
  assertFalse(panopticLiftFollowsScan({ status: 'ok', thingCount: 0 }), 'only surfaces: nothing to lift')
  assertFalse(panopticLiftFollowsScan({ status: 'ok' }))
  assertFalse(panopticLiftFollowsScan({ status: 'skipped', thingCount: 3 }))
  assertFalse(panopticLiftFollowsScan({ status: 'error', thingCount: 3 }))
})

test('FN-148: whole-world jobs are one per world; a real purge and a dry run are two', () => {
  const key = (type: string, scanId?: string, payload?: Record<string, unknown>) =>
    dedupeKeyFor({ type: type as never, scanId, payload })
  assertEquals(key('thing-correspondence', 'scan-a'), key('thing-correspondence', 'scan-b'))
  assertEquals(key('export-world', 'scan-a'), key('export-world'))
  assert(key('keyframe-purge', undefined, { dryRun: false }) !== key('keyframe-purge', undefined, { dryRun: true }))
  assertEquals(key('keyframe-purge'), key('keyframe-purge', undefined, { dryRun: 'false' }), 'anything but false is a dry run')
  assert(key('splat-train', 'scan-a') !== key('splat-train', 'scan-b'), 'a scan job is one per scan')
  assertEquals(key('optimize-scan', undefined, { filename: 'a.glb' }), 'target:a.glb')
  assertEquals(key('ingest'), undefined, 'a job with no target is never deduped')
})

test('G16: an export asked for its layers is the waiting export, asked for them too, or a new one after a running one; a GeoPose is another job', async () => {
  // main.ts's createWorldJob, through which every job is queued (ADR 0003), asks it first.
  const main = await read('server/main.ts')
  const start = main.indexOf('function createWorldJob(')
  const create = main.slice(start, main.indexOf('world.jobs.unshift(job)', start))
  assert(create.includes('const existing = reuseWorldJob(world.jobs, { type, scanId, payload }, (job) => isLostWorldJob(job, worldJobPump))\n  if (existing) return { job: existing, created: false }'), create)

  const job = (jobId: string, status: WorldJob['status'], payload?: Record<string, unknown>, type: WorldJob['type'] = 'export-world'): WorldJob => ({
    jobId, worldId: 'w-1', type, status, payload, capabilities: [], createdAt: '2026-12-06T10:00:00.000Z', updatedAt: '2026-12-06T10:00:00.000Z',
  })
  const layers = { includeLayers: true }

  // ADR 0003 as it was: a request that asks nothing more is the job of its kind already there, waiting or running.
  const plainWaiting = job('job-plain', 'queued')
  assertEquals(reuseWorldJob([plainWaiting], { type: 'export-world' }), plainWaiting)
  assertEquals(plainWaiting.payload, undefined, 'nothing asked, nothing added')
  const running = job('job-running', 'processing')
  assertEquals(reuseWorldJob([running], { type: 'export-world', scanId: 'scan-a' }), running)
  assertEquals(reuseWorldJob([job('job-done', 'completed')], { type: 'export-world' }), undefined)

  // A waiting plain export is asked for the layers: its one run makes both requests' file.
  assertEquals(reuseWorldJob([plainWaiting], { type: 'export-world', payload: { ...layers, label: 'x' } }), plainWaiting)
  assertEquals(plainWaiting.payload, { includeLayers: true }, 'the flag only: the request\'s other keys are its own')
  // A GeoPose puts a position in the file, so it is another job (dedupeKeyFor): nobody who asked for an export without
  // one is handed it.
  assertEquals(reuseWorldJob([plainWaiting], { type: 'export-world', payload: { includeGeoPose: true } }), undefined)
  assertEquals(plainWaiting.payload, { includeLayers: true })
  // A job nothing will run is not handed back, nor asked for more.
  const lost = job('job-lost', 'queued')
  assertEquals(reuseWorldJob([lost], { type: 'export-world', payload: layers }, () => true), undefined)
  assertEquals(lost.payload, undefined)
  // Anything but true asks for nothing.
  const other = job('job-other', 'queued', { source: 'editor' })
  assertEquals(reuseWorldJob([other], { type: 'export-world', payload: { includeLayers: 'true' } }), other)
  assertEquals(other.payload, { source: 'editor' })

  // A running export without the layers cannot be asked for more: the request is a new job, queued after it, and the
  // next such request is that one.
  assertEquals(reuseWorldJob([running], { type: 'export-world', payload: layers }), undefined)
  const after = job('job-after', 'queued', layers)
  assertEquals(reuseWorldJob([after, running], { type: 'export-world', payload: layers }), after)
  // A plain request is served by either; the one with the layers running serves a request for them.
  assertEquals(reuseWorldJob([after, running], { type: 'export-world' }), after)
  const runningWithLayers = job('job-running-layers', 'processing', layers)
  assertEquals(reuseWorldJob([runningWithLayers], { type: 'export-world', payload: layers }), runningWithLayers)
  // Neither a running export with the layers nor a waiting plain one is the job of a request for a GeoPose. A waiting
  // one with a GeoPose is asked for the layers as any other is.
  const waiting = job('job-waiting', 'queued')
  assertEquals(reuseWorldJob([waiting, runningWithLayers], { type: 'export-world', payload: { includeGeoPose: true } }), undefined)
  assertEquals(waiting.payload, undefined)
  const geoPose = job('job-geo', 'queued', { includeGeoPose: true })
  assertEquals(reuseWorldJob([geoPose], { type: 'export-world', payload: { includeGeoPose: true, ...layers } }), geoPose)
  assertEquals(geoPose.payload, { includeGeoPose: true, includeLayers: true })

  // Only an export's flags count: another type's keys are not asked of a job.
  const correspondence = job('job-things', 'queued', undefined, 'thing-correspondence')
  assertEquals(reuseWorldJob([correspondence], { type: 'thing-correspondence', payload: layers }), correspondence)
  assertEquals(correspondence.payload, undefined)
  // Another kind of job is never this one.
  assertEquals(reuseWorldJob([correspondence], { type: 'export-world' }), undefined)
})

test('F-27: a session removal stops at the deadline, before the next session', async () => {
  const dir = await makeTempDir({ prefix: 'server-core-jobs-' })
  try {
    for (const id of ['sess-a', 'sess-b']) {
      await fs.mkdir(`${dir}/${id}`)
      await fs.writeFile(`${dir}/${id}/session.json`, '{}')
    }
    const stopped = new AbortController()
    stopped.abort()
    const report = await deleteSessionDirectories(dir, ['sess-a', 'sess-b'], { signal: stopped.signal })
    assertEquals(report.deleted, [])
    const kept: string[] = []
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) kept.push(entry.name)
    assertEquals(kept.sort(), ['sess-a', 'sess-b'])
    assertEquals((await deleteSessionDirectories(dir, ['sess-a', 'sess-b'])).deleted.sort(), ['sess-a', 'sess-b'])
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

test('F-27: every request a memory push makes ends with the deadline', async () => {
  const cfg = memoryConfig((name) => ({ CI_SERVER_URL: 'http://memory.invalid', CI_SERVER_TOKEN: 'token' } as Record<string, string>)[name])
  const stopped = new AbortController()
  stopped.abort()
  const seen: boolean[] = []
  const fetchStub = ((_input: unknown, init?: RequestInit) => {
    seen.push(init?.signal?.aborted === true)
    return Promise.reject(new DOMException('aborted', 'AbortError'))
  }) as typeof fetch
  const scan = { scanId: 'scan-a', filename: 'a.glb', name: 'A' } as unknown as ScanManifest
  const outcome = await pushScanToMemory(cfg, scan, {
    scansDir: '/nonexistent',
    readFile: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    readTextFile: () => Promise.reject(Object.assign(new Error('none'), { code: 'ENOENT' })),
    statFile: () => Promise.reject(Object.assign(new Error('none'), { code: 'ENOENT' })),
    fetch: fetchStub,
    signal: stopped.signal,
  }).then(() => 'resolved', () => 'rejected')
  assert(seen.length > 0, 'it made a request')
  assert(seen.every(Boolean), 'each request carried the aborted signal')
  assertEquals(outcome, 'rejected', 'the push does not report success')
})

test('F-27 / F-28: main.ts forwards the signal and chains the lift, in the source', async () => {
  const main = await read('server/main.ts')
  assert(main.includes('(slug, jobId, signal) => _dispatchWorldJob(slug, jobId, signal)'), 'the pump forwards it')
  for (const call of ['_runKeyframePurgeJob(slug, jobId, signal)', '_runMemoryPushJob(slug, jobId, signal)', '_runThingCorrespondenceJob(slug, jobId, signal)', '_runExportWorldJob(slug, jobId, signal)', '_runOptimizeScanJob(slug, jobId, signal)']) {
    assert(main.includes(call), call)
  }
  assert(main.includes('const RUNNERS_WITHOUT_SIGNAL'), 'the runners that cannot take it are named')
  const scanJob = main.slice(main.indexOf('async function _runPanopticScanJob'), main.indexOf('async function _runPanopticLiftJob'))
  assert(scanJob.includes('panopticLiftFollowsScan(result)'))
  assert(scanJob.includes("createWorldJob(current, 'panoptic-lift'"))
  assert(scanJob.includes('completeJobSoon(slug, chainedLiftJobId)'))
})

// ── Over HTTP ───────────────────────────────────────────────────────────────

const FRAMES_SESSION = 'sess-frames-0001'
const FRAMES_SCAN = '1700000000001_frames.glb'
const LINGBOT_GLB = '1700000000001_frames.lingbot.glb'

function glb(padTo = 0): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, extras: { pad: 'x'.repeat(padTo) } }))
  const padded = new Uint8Array(json.length + ((4 - (json.length % 4)) % 4)).fill(0x20)
  padded.set(json)
  const bytes = new Uint8Array(20 + padded.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46546C67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, bytes.length, true)
  view.setUint32(12, padded.length, true)
  view.setUint32(16, 0x4E4F534A, true)
  bytes.set(padded, 20)
  return bytes
}

async function seedFrames(dirs: { scansDir: string; sessionsDir: string }): Promise<void> {
  await fs.mkdir(`${dirs.sessionsDir}/${FRAMES_SESSION}`, { recursive: true })
  await fs.writeFile(`${dirs.sessionsDir}/${FRAMES_SESSION}/session.json`, JSON.stringify({ sessionId: FRAMES_SESSION }))
  // Frame 0 carries a whole pose and a later tracking epoch, frame 1 half a pose, the rest none.
  const extra: Record<number, object> = {
    0: { epoch: 2, pose: { position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } },
    1: { epoch: -1, pose: { position: { x: 1, y: 2, z: 3 } } },
  }
  const lines = Array.from({ length: 2100 }, (_, i) => JSON.stringify({ index: i, file: `kf-${String(i).padStart(5, '0')}.jpg`, timestamp: i, ...extra[i] }))
  await fs.writeFile(`${dirs.sessionsDir}/${FRAMES_SESSION}/keyframes.jsonl`, lines.join('\n') + '\n')
  await fs.writeFile(`${dirs.scansDir}/${FRAMES_SCAN}`, glb())
  await fs.writeFile(`${dirs.scansDir}/${FRAMES_SCAN.replace(/\.glb$/, '.json')}`, JSON.stringify({ sessionId: FRAMES_SESSION, name: 'Frames' }))
  // LingBot-Map's point cloud for that scan: large enough that the world's size rule would take it for a scan.
  await fs.writeFile(`${dirs.scansDir}/${LINGBOT_GLB}`, glb(4096))
}

async function queue(server: RunningServer, slug: string, body: unknown, token?: string): Promise<JobRecord> {
  const reply = await server.post(`/worlds/${slug}/jobs`, body, { token })
  assertEquals(reply.status, 202, `${JSON.stringify(body)}: ${reply.text}\n${server.log()}`)
  return reply.json<JobRecord>()
}

type Row = { scanId: string; filename: string; sessionId: string | null }

test('jobs over HTTP, an install open by design', async (t) => {
  const server = await startServer({}, seedFrames)
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const tokens = await defaultWorldTokens(server)
    const rows = (await server.get('/worlds/default')).json<{ scans: Row[] }>().scans
    const frames = rows.find((row) => row.filename === FRAMES_SCAN)
    assert(frames, why(`the seeded scan is a row: ${JSON.stringify(rows)}`))

    await t.test('F-30: .lingbot.glb is not a scan, in GET /scans or in a world', async () => {
      const listed = (await server.get('/scans')).json<Array<{ filename: string }>>().map((entry) => entry.filename)
      assert(listed.includes(FRAMES_SCAN), why('the scan is listed'))
      assertFalse(listed.includes(LINGBOT_GLB), 'its LingBot-Map cloud is not')
      assertFalse(rows.some((row) => row.filename === LINGBOT_GLB), 'and no world takes it for a scan')
    })

    await t.test('FN-123: a frames limit that is not a number is the default, not every line', async () => {
      const count = async (limit: string) =>
        (await server.get(`/worlds/default/frames/${frames.scanId}${limit}`)).json<{ count: number }>().count
      assertEquals(await count(''), 2000)
      assertEquals(await count('?limit=abc'), 2000)
      assertEquals(await count('?limit='), 2000)
      assertEquals(await count('?limit=10'), 10)
      assertEquals(await count('?limit=0'), 1)
      assertEquals(await count('?limit=99999'), 2000, 'capped at 2000, and this session has 2100')
    })

    await t.test('the frame list says how many frames there are, and when it left some out', async () => {
      const read = async (scanId: string, limit: string) => {
        const { count, total, truncated } = (await server.get(`/worlds/default/frames/${scanId}${limit}`)).json<{ count: number; total: number; truncated: boolean }>()
        return { count, total, truncated }
      }
      assertEquals(await read(frames.scanId, ''), { count: 2000, total: 2100, truncated: true })
      assertEquals(await read(frames.scanId, '?limit=10'), { count: 10, total: 2100, truncated: true })
    })

    await t.test('a frame says whether its pose is whole, and which tracking epoch it is in', async () => {
      const reply = (await server.get(`/worlds/default/frames/${frames.scanId}?limit=3`)).json<{ frames: Array<{ posed: boolean; epoch: number }> }>()
      assertEquals(reply.frames.map((frame) => [frame.posed, frame.epoch]), [[true, 2], [false, 0], [false, 0]])
    })

    await t.test('F-24: the three types fail by name without a scan', async () => {
      for (const type of ['sensenova-vision', 'panoptic-scan', 'panoptic-lift']) {
        const job = await waitForJob(server, 'default', (await queue(server, 'default', { type })).jobId)
        assertEquals(job.status, 'failed', type)
        assertEquals(job.error, `${type} requires a selected scan.`, why(type))
      }
    })

    await t.test('F-29: memory-push with no Companion Memory is a skip with the fix', async () => {
      const job = await waitForJob(server, 'default', (await queue(server, 'default', { type: 'memory-push', scanId: frames.scanId }, tokens.editor)).jobId)
      assertEquals(job.status, 'completed', why('memory-push'))
      assertMatch(job.result ?? '', /^Memory push skipped: Companion Memory is not connected/)
      assertEquals(job.artifacts?.map((artifact) => artifact.type), ['memory-push-skip'])
      assertEquals(job.workerId, 'companion-memory')
    })

    await t.test('F-29: splat-train\'s worker is the backend SPLAT_BACKEND names (Brush by default)', async () => {
      const job = await waitForJob(server, 'default', (await queue(server, 'default', { type: 'splat-train', scanId: frames.scanId })).jobId)
      assertEquals(job.workerId, 'brush')
    })

    await t.test('FN-148: whole-world jobs dedupe per world, and a dry-run purge is not the real one', async () => {
      // Two placeholders hold the single-flight pump, so the jobs below stay queued while they are asked for again.
      await queue(server, 'default', { type: 'ingest' })
      await queue(server, 'default', { type: 'ingest' })
      const first = await queue(server, 'default', { type: 'thing-correspondence', scanId: frames.scanId })
      const again = await queue(server, 'default', { type: 'thing-correspondence', scanId: 'scan-some-other' })
      assertEquals(again.jobId, first.jobId, 'the same whole-world job, whatever scan the editor had selected')
      const dry = await queue(server, 'default', { type: 'keyframe-purge', payload: { dryRun: true } })
      const real = await queue(server, 'default', { type: 'keyframe-purge', payload: { dryRun: false } }, tokens.editor)
      assert(real.jobId !== dry.jobId, 'a dry run does not stand in for the purge that deletes')
      const realAgain = await queue(server, 'default', { type: 'keyframe-purge', payload: { dryRun: false } }, tokens.editor)
      assertEquals(realAgain.jobId, real.jobId)
      for (const job of [first, dry, real]) await waitForJob(server, 'default', job.jobId)
    })

    await t.test('F-30: /process-scan files its job in the scan\'s Place world, and names its scan', async () => {
      const place = (await server.post('/projects', { name: 'A Place' })).json<{ projectId: string }>().projectId
      const form = new FormData()
      form.append('file', new Blob([glb()], { type: 'model/gltf-binary' }), 'placed.glb')
      // A point count, so the world's membership rule takes this tiny test GLB for a scan (shouldIncludeInWorld).
      form.append('metadata', JSON.stringify({ projectId: place, name: 'Placed', pointCount: 10 }))
      const uploaded = await server.request('POST', '/upload-scan', { body: form })
      assertEquals(uploaded.status, 200, why('upload'))
      const filename = uploaded.json<{ filename: string }>().filename
      const processed = await server.post('/process-scan', { filename, action: 'object-count' })
      assertEquals(processed.status, 200, why('process-scan'))
      const jobId = processed.json<{ jobId: string }>().jobId
      const job = await waitForJob(server, `project-${place}`, jobId)
      assertEquals(job.status, 'completed', why(`the job is the Place's, and found its scan: ${JSON.stringify(job)}`))
      assertFalse((await server.get('/worlds/default/jobs')).json<JobRecord[]>().some((item) => item.jobId === jobId), 'not in the default world')

      const nameless = await server.post('/process-scan', { action: 'object-count' })
      assertEquals(nameless.status, 400, 'no newest-scan fallback')
      assertEquals((await server.post('/process-scan', { action: 'object-count', sessionId: 'sess-no-scan' })).status, 400)
    })
  } finally {
    await server.stop()
  }
})

test('F-29: with SPLAT_BACKEND=spirula the splat-train worker is spirula', async () => {
  const server = await startServer({ SPLAT_BACKEND: 'spirula' }, seedFrames)
  try {
    await defaultWorldTokens(server)
    const frames = (await server.get('/worlds/default')).json<{ scans: Row[] }>().scans.find((row) => row.filename === FRAMES_SCAN)!
    const job = await waitForJob(server, 'default', (await queue(server, 'default', { type: 'splat-train', scanId: frames.scanId })).jobId)
    assertEquals(job.workerId, 'spirula')
    // The source's own result line names the trainer its run's manifest names.
    assert((await read('server/main.ts')).includes('currentJob.result = splatTrainResult(result.manifest.tool)'))
  } finally {
    await server.stop()
  }
})

test('F-29: with SPLAT_BACKEND=splatkit and no solver on the machine, splat-train is a skip that says how to build it', async () => {
  // The harness points SPLATKIT_BIN at nothing, so this holds on a Mac that has built the solver into its checkout too.
  const server = await startServer({ SPLAT_BACKEND: 'splatkit' }, seedFrames)
  try {
    await defaultWorldTokens(server)
    const frames = (await server.get('/worlds/default')).json<{ scans: Row[] }>().scans.find((row) => row.filename === FRAMES_SCAN)!
    // Asked for refined poses and held-out scores too. A run that does not start gives neither, and says why it did not start.
    const queued = await queue(server, 'default', { type: 'splat-train', scanId: frames.scanId, payload: { useRefinedPoses: true, evalHoldout: true } })
    const job = await waitForJob(server, 'default', queued.jobId)
    assertEquals(job.workerId, 'splatkit')
    assertEquals(job.status, 'completed', server.log())
    assertMatch(job.result ?? '', /^Splat train skipped: SplatKit solver \(scan-splat-solve\) not found/)
    assertEquals(job.artifacts?.map((artifact) => artifact.type), ['splat-skip'])
    assertMatch(String(job.artifacts?.[0]?.metadata?.['remediation']), /build-splat-solver\.mjs/)
    const manifest = (await server.get(`/scans/${FRAMES_SCAN.replace(/\.glb$/, '')}.splat-train.manifest.json`)).json<Record<string, unknown>>()
    assertEquals([manifest['tool'], manifest['status']], ['splatkit', 'skipped'])
  } finally {
    await server.stop()
  }
})

test('a retrain on a server with no trainer is a skip that says why and the previous splat stays', async () => {
  const base = FRAMES_SCAN.replace(/\.glb$/, '')
  const previous = JSON.stringify({ status: 'ok', tool: 'brush' })
  const server = await startServer({ SPLAT_BACKEND: 'splatkit' }, async (dirs) => {
    await seedFrames(dirs)
    // What an earlier training left beside the walk.
    await fs.writeFile(`${dirs.scansDir}/${base}.splat.ply`, 'trained')
    await fs.writeFile(`${dirs.scansDir}/${base}.splat-train.manifest.json`, previous)
  })
  try {
    await defaultWorldTokens(server)
    const frames = (await server.get('/worlds/default')).json<{ scans: Row[] }>().scans.find((row) => row.filename === FRAMES_SCAN)!
    const job = await waitForJob(server, 'default', (await queue(server, 'default', { type: 'splat-train', scanId: frames.scanId })).jobId)
    assertEquals(job.status, 'completed', server.log())
    assertMatch(job.result ?? '', /^Splat train skipped: SplatKit solver \(scan-splat-solve\) not found/)
    // The skip links no manifest: the one beside the scan is the earlier training's.
    assertEquals(job.artifacts?.map((artifact) => [artifact.type, artifact.url]), [['splat-skip', undefined]])
    assertEquals(await fs.readFile(`${server.scansDir}/${base}.splat.ply`, 'utf8'), 'trained')
    assertEquals(await fs.readFile(`${server.scansDir}/${base}.splat-train.manifest.json`, 'utf8'), previous)
  } finally {
    await server.stop()
  }
})

test('F-27: past the pump\'s deadline a job that can stop does, and says why', async () => {
  const server = await startServer({ WORLD_JOB_DEADLINE_MS: '50' })
  try {
    await defaultWorldTokens(server)
    // A placeholder sleeps 650 ms. With the signal forwarded it is cut short at the 50 ms deadline and fails by name;
    // without it, it would have completed with its No-op result.
    const job = await waitForJob(server, 'default', (await queue(server, 'default', { type: 'ingest' })).jobId)
    assertEquals(job.status, 'failed', server.log())
    assertEquals(job.error, 'Stopped after it ran past its time limit.')
  } finally {
    await server.stop()
  }
})

test('F-29: memory-push says whether the GLB went with the event', async () => {
  // A stand-in Companion Memory on loopback: it takes any file and any event.
  const seen: string[] = []
  const memory = await serveFetch(async (req) => {
    const path = new URL(req.url).pathname
    seen.push(`${req.method} ${path}`)
    await req.body?.cancel()
    if (req.method === 'POST' && path === '/files/upload') return Response.json([{ id: `file-${seen.length}` }])
    if (req.method === 'POST' && path === '/v1/events') return Response.json({ ingested: 1, duplicate: 0 })
    return new Response('not found', { status: 404 })
  })
  const base = memory.url
  const server = await startServer({ CI_SERVER_URL: base, CI_SERVER_TOKEN: 'memory-test-token' }, seedFrames)
  try {
    const tokens = await defaultWorldTokens(server)
    const frames = (await server.get('/worlds/default')).json<{ scans: Row[] }>().scans.find((row) => row.filename === FRAMES_SCAN)!
    const push = async () =>
      await waitForJob(server, 'default', (await queue(server, 'default', { type: 'memory-push', scanId: frames.scanId }, tokens.editor)).jobId)

    const attached = await push()
    assertEquals(attached.status, 'completed', server.log())
    assertEquals(attached.result, 'Scan pushed to Companion Memory as a capture.scan event with the GLB attached.')
    assert(seen.includes('POST /files/upload') && seen.includes('POST /v1/events'), `the stand-in saw both: ${seen}`)

    // The GLB gone from disk: the event still goes, and the result says the GLB did not.
    await fs.rm(`${server.scansDir}/${FRAMES_SCAN}`)
    const without = await push()
    assertEquals(without.status, 'completed', server.log())
    assertMatch(without.result ?? '', /^Scan pushed to Companion Memory as a capture\.scan event, without the GLB: glb not found on disk\.$/)
    assertFalse((without.result ?? '').includes(server.root), 'no server path in it')
  } finally {
    await server.stop()
    await memory.close()
  }
})

test('F-30: a world that already lists a .lingbot.glb row drops it, and prunes as it would without it', async () => {
  const server = await startServer({}, seedFrames)
  try {
    await defaultWorldTokens(server)
    const path = `${server.worldsDir}/default.json`
    const world = JSON.parse(await fs.readFile(path, 'utf8')) as { scans: Array<Record<string, unknown>> }
    const real = world.scans.find((row) => row.filename === FRAMES_SCAN)!
    // What an earlier build left: a row for the LingBot-Map cloud, and a row for a scan whose file has since gone.
    world.scans.push({ ...real, scanId: 'scan-phantom-lingbot', filename: LINGBOT_GLB, name: 'phantom' })
    world.scans.push({ ...real, scanId: 'scan-gone', filename: '1700000000002_gone.glb', name: 'gone', sessionId: null })
    await fs.writeFile(path, JSON.stringify(world, null, 2))
    // A new scan on disk, so the listing is as long as the manifest once the phantom is gone.
    await fs.writeFile(`${server.scansDir}/1700000000003_new.glb`, glb())
    await fs.writeFile(`${server.scansDir}/1700000000003_new.json`, JSON.stringify({ name: 'New', pointCount: 10 }))

    const rows = (await server.get('/worlds/default')).json<{ scans: Row[] }>().scans.map((row) => row.filename).sort()
    assertEquals(rows, [FRAMES_SCAN, '1700000000003_new.glb'].sort(), server.log())
  } finally {
    await server.stop()
  }
})

test('FN-148: the retention timer queues its real pass even when a dry run is already waiting', async () => {
  const at = new Date().toISOString()
  const server = await startServer({ KEYFRAME_RETENTION_DAYS: '30' }, async ({ worldsDir }) => {
    // The default world as a previous run left it: a dry-run purge still queued, which boot recovery requeues.
    await fs.writeFile(`${worldsDir}/default.json`, JSON.stringify({
      worldId: 'world-default',
      name: 'Default World Scan',
      shareSlug: 'default',
      projectId: null,
      originGeoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
      localFrame: { type: 'ENU_Y_UP', origin: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
      scans: [],
      things: [],
      thingObservations: [],
      members: ['owner', 'editor', 'commenter', 'viewer', 'scanner'].map((role) => ({ memberId: `${role}-m`, role, token: `${role}-t`, createdAt: at, expiresAt: null })),
      comments: [],
      editPatches: [],
      jobs: [{ jobId: 'job-dry-waiting', worldId: 'world-default', type: 'keyframe-purge', status: 'queued', payload: { dryRun: true }, capabilities: [], progress: 0, createdAt: at, updatedAt: at }],
      createdAt: at,
      updatedAt: at,
    }, null, 2))
  })
  try {
    let purges: JobRecord[] = []
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      purges = (await server.get('/worlds/default/jobs')).json<JobRecord[]>().filter((job) => job.type === 'keyframe-purge')
      if (purges.some((job) => job.payload?.['dryRun'] === false)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert(purges.some((job) => job.jobId === 'job-dry-waiting'), 'the dry run is still there')
    assert(purges.some((job) => job.payload?.['dryRun'] === false), `the timer queued its real pass: ${JSON.stringify(purges)}\n${server.log()}`)
  } finally {
    await server.stop()
  }
})

test('Memory summary needs editor access and sends counts for retained frames without any file upload', async () => {
  const requests: string[] = []
  const bodies: string[] = []
  const memory = await serveFetch(async req => {
    requests.push(new URL(req.url).pathname)
    bodies.push(await req.text())
    return Response.json({ ingested: 1, duplicate: 0 })
  })
  const server = await startServer({ CI_SERVER_URL: memory.url, CI_SERVER_TOKEN: 'memory-test-token' }, async dirs => {
    await seedFrames(dirs)
    const tag = { label: 'chair', confidence: 0.7, bbox: [0, 0, 1, 1] }
    await fs.writeFile(`${dirs.scansDir}/${FRAMES_SCAN.replace(/\.glb$/, '.json')}`, JSON.stringify({
      name: 'Private bedroom', sessionId: FRAMES_SESSION, source: 'quest-passthrough',
      frameTags: [{ index: 1, detections: [tag] }, { index: 3, detections: [tag, tag] }],
    }))
    await fs.writeFile(`${dirs.sessionsDir}/${FRAMES_SESSION}/kf-00003.jpg`, 'private photo')
  })
  try {
    const tokens = await defaultWorldTokens(server)
    const scan = (await server.get('/worlds/default')).json<{ scans: Row[] }>().scans.find(row => row.filename === FRAMES_SCAN)!
    const request = { type: 'memory-summary', scanId: scan.scanId, payload: { source: 'viewer' } }
    assertEquals((await server.post('/worlds/default/jobs', request)).status, 401)
    assertEquals(requests, [])
    const queued = await queue(server, 'default', request, tokens.editor)
    const job = await waitForJob(server, 'default', queued.jobId)
    assertEquals(job.status, 'completed', server.log())
    assertEquals(job.artifacts?.map(artifact => artifact.type), ['memory-summary'])
    assertEquals(requests, ['/v1/events'])
    const event = JSON.parse(bodies[0]!).events[0]
    assertEquals(event.payload.labels, [{ label: 'chair', capture_tags: 0, user_tags: 0, photo_sightings: 2 }])
    assertFalse(/private|sess-frames|bbox|file_ids|geo_pose|world_pos/i.test(bodies[0]!))
  } finally {
    await server.stop()
    await memory.close()
  }
})
