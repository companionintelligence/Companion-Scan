/** Real session routes and world job pump, with the camera solver, trainer and Hub on local fixtures. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { scanIdFor } from '../../../server/scan_id.ts'
import { serveFetch } from './http_server.ts'
import { arkitGaussians, splatKitPly } from './layers_fixture.ts'
import { startServer, waitForJob, type JobRecord } from './server_core_harness.ts'

const quest = 'quest-passthrough'
const posix = { skip: process.platform === 'win32' }

async function fixture(t: TestContext, options: { disabled?: boolean; degenerate?: boolean } = {}) {
  const tools = await mkdtemp(join(tmpdir(), 'quest-chain-'))
  t.after(() => rm(tools, { recursive: true, force: true }))
  const cli = fileURLToPath(new URL('./fake_walk_colmap.ts', import.meta.url))
  const executable = { mode: 0o700 }
  await writeFile(join(tools, 'colmap'), `#!/bin/sh
if [ "$1" = mapper ] && [ "$2" != -h ] && [ -f '${tools}/fail' ]; then exit 1; fi
exec '${process.execPath}' '${cli}' "$@"
`, executable)
  // The trainer exports a known PLY. Its invocation count also catches work duplicated outside the job history.
  const [point] = arkitGaussians(1)
  const ply = splatKitPly(Array.from({ length: 1200 }, (_, i) => ({
    ...point!, position: [-(i % 400) * 0.01, (i % 7) * 0.1, -(i % 5) * 0.2] as [number, number, number],
  })), { degree: 0, comments: [] })
  await writeFile(join(tools, 'fixture.ply'), ply)
  await writeFile(join(tools, 'trains'), '')
  await writeFile(join(tools, 'brush'), `#!/bin/sh
while [ "$#" -gt 0 ]; do [ "$1" = --export-path ] && out="$2"; shift; done
[ -n "$out" ] || exit 0
echo train >> '${tools}/trains'
cp '${tools}/fixture.ply' "$out/splat_200.ply"
`, executable)
  // Exercise pool mode without any enrolled machines.
  await writeFile(join(tools, 'pool.json'), '[]')
  const hub = await serveFetch((request) => Response.json(request.url.endsWith('/api/tags')
    ? { models: [{ name: 'gemma4:e4b' }] } : { response: '[]' }))
  t.after(() => hub.close())
  const server = await startServer({
    SCAN_QUEST_ENRICH: '1', INFERENCE_MODE: 'ollama', OLLAMA_HOST: hub.url, OLLAMA_MODEL: 'gemma4:e4b',
    SCAN_COMPUTE_DIR: tools, SCAN_COMPUTE_SLOTS: '2', COLMAP_BIN: join(tools, 'colmap'),
    BRUSH_BIN: join(tools, 'brush'), BRUSH_TRAIN_ITERS: '200', SPLAT_BACKEND: 'brush', SPLAT_FINISH_AUTO: '0',
    ...(options.disabled ? {} : { SCAN_QUEST_SPLAT_AUTO: '1' }),
    ...(options.degenerate ? { COLMAP_MIN_POINTS3D: '500' } : {}),
  })
  t.after(() => server.stop())

  async function walk({ frames = 8, source = quest, legacy = false, finalized = false } = {}) {
    const created = await server.post('/sessions', {})
    assert.equal(created.status, 201, created.text)
    const id = created.json<{ sessionId: string }>().sessionId
    const path = '/sessions/' + id
    if (legacy) {
      // A pre-enrollment session has no server-issued eligibility flag.
      const file = join(server.sessionsDir, id, 'session.json')
      const record = JSON.parse(await readFile(file, 'utf8'))
      assert.equal(record.questEnrichmentEligible, true)
      delete record.questEnrichmentEligible
      await writeFile(file, JSON.stringify(record))
    }
    for (let index = 0; index < frames; index++) {
      const image = await sharp({ create: {
        width: 640, height: 480, channels: 3, background: { r: index * 20, g: 60, b: 160 },
      } }).jpeg().toBuffer()
      const body = new FormData()
      body.set('image', new Blob([new Uint8Array(image)], { type: 'image/jpeg' }), 'frame.jpg')
      body.set('meta', JSON.stringify({ index }))
      const upload = await server.request('POST', path + '/keyframes', { body })
      assert.equal(upload.status, 200, upload.text)
    }
    if (finalized) assert.equal((await server.post(path + '/finalize', { source })).status, 200)
    const save = async () => {
      const reply = await server.post(path + '/finalize', { registerScan: true, source })
      assert.equal(reply.status, 200, reply.text)
    }
    const jobs = async (type: string) => {
      const reply = await server.get('/worlds/default/jobs')
      assert.equal(reply.status, 200, reply.text)
      return reply.json<JobRecord[]>().filter(job => job.type === type && job.scanId === scanIdFor(id + '.glb'))
    }
    await save()
    const [solve] = await jobs('colmap-poses')
    assert.ok(solve, server.log())
    const solved = await waitForJob(server, 'default', solve.jobId)
    const trains = () => jobs('splat-train')
    return { id, solved, save, trains }
  }
  const invocations = () => readFile(join(tools, 'trains'), 'utf8')
  return { server, tools, walk, invocations, ply }
}

test('one opted-in Quest save with a ready model trains exactly once, including a repeated finalize', posix, async t => {
  const { server, walk, invocations, ply } = await fixture(t)
  const { id, solved, save, trains } = await walk()
  assert.equal(solved.status, 'completed', solved.error ?? server.log())
  assert.equal(solved.payload?.autoTrain, true)
  assert.equal(solved.artifacts?.[0]?.metadata?.reviewStatus, 'ready')
  const [queued] = await trains()
  assert.ok(queued, server.log())
  const trained = await waitForJob(server, 'default', queued.jobId)
  assert.equal(trained.status, 'completed', trained.error ?? server.log())
  assert.equal(trained.workerId, 'brush')
  assert.deepEqual(trained.payload, { source: 'quest-walk', sessionId: id, solveJobId: solved.jobId })
  assert.deepEqual(await readFile(join(server.scansDir, id + '.splat.ply')), Buffer.from(ply))
  await save()
  assert.deepEqual((await trains()).map(j => j.jobId), [trained.jobId])
  assert.equal(await invocations(), 'train\n')
})

test('a ready Quest solve stays manual when automatic training is unset', posix, async t => {
  const { walk, invocations } = await fixture(t, { disabled: true })
  const { solved, trains } = await walk()
  assert.equal(solved.artifacts?.[0]?.metadata?.reviewStatus, 'ready')
  assert.equal(solved.payload?.autoTrain, undefined)
  assert.deepEqual(await trains(), [])
  assert.equal(await invocations(), '')
})

test('a degenerate solve never trains even when the walk opted in', posix, async t => {
  const { walk, invocations } = await fixture(t, { degenerate: true })
  const { solved, trains } = await walk()
  assert.equal(solved.payload?.autoTrain, true)
  assert.equal(solved.artifacts?.[0]?.metadata?.degenerate, true)
  assert.deepEqual(await trains(), [])
  assert.equal(await invocations(), '')
})

test('pre-enrollment, previously finalized and non-Quest walks never opt in', posix, async t => {
  const { walk, invocations } = await fixture(t)
  for (const scenario of [{ legacy: true }, { finalized: true }, { source: 'session-stream' }]) {
    const { solved, trains } = await walk(scenario)
    assert.equal(solved.artifacts?.[0]?.metadata?.reviewStatus, 'ready')
    assert.equal(solved.payload?.autoTrain, undefined, JSON.stringify(scenario))
    assert.deepEqual(await trains(), [])
  }
  assert.equal(await invocations(), '')
})

test('a short walk and a failed solver never start a trainer', posix, async t => {
  const { tools, walk, invocations } = await fixture(t)
  const short = await walk({ frames: 7 })
  assert.equal(short.solved.artifacts?.[0]?.type, 'colmap-poses-skip')
  assert.deepEqual(await short.trains(), [])
  await writeFile(join(tools, 'fail'), 'mapper')
  const failed = await walk()
  assert.equal(failed.solved.payload?.autoTrain, true)
  assert.equal(failed.solved.status, 'failed', failed.solved.result ?? 'Expected the mapper to fail')
  assert.deepEqual(await failed.trains(), [])
  assert.equal(await invocations(), '')
})
