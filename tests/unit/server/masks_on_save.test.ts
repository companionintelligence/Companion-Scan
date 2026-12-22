/** Save routes exercise the actual queue without downloading weights or contacting peers. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { emptyGlb } from './georef_server_support.ts'
import { companionSession, SIGN_IN_ON, startServer, TEST_EMAIL, waitForJob, type JobRecord, type RunningServer } from './server_core_harness.ts'

const enabled = {
  ...SIGN_IN_ON, SCAN_MASK_AUTO: '1', SCAN_MASK_POOL: '1', SCAN_COMPUTE_DIR: 'unused-fixture',
  GROUNDED_SAM2_PYTHON: 'missing-mask-interpreter', SCAN_TAGS_PYTHON: 'missing-mask-interpreter',
}
type Auth = { bearer?: string }

async function capture(server: RunningServer, auth: Auth, frames = 3, take = false) {
  const opened = await server.post('/sessions', take ? { takeId: 'take-room', clientId: 'camera-a' } : {}, auth)
  assert.equal(opened.status, 201)
  const { sessionId } = opened.json<{ sessionId: string }>()
  const dir = join(server.sessionsDir, sessionId)
  let lines = ''
  for (let index = 0; index < frames; index++) {
    const file = 'kf-' + String(index).padStart(5, '0') + '.jpg'
    await writeFile(join(dir, file), new Uint8Array([255, 216, 255, 217]))
    lines += JSON.stringify({ file, index }) + '\n'
  }
  await writeFile(join(dir, 'keyframes.jsonl'), lines)
  const finish = (body: Record<string, unknown>) => server.post('/sessions/' + sessionId + '/finalize', body, auth)
  return { sessionId, dir, finish }
}

async function upload(server: RunningServer, auth: Auth) {
  const body = new FormData()
  body.append('file', new Blob([emptyGlb()]), 'room.glb')
  const sent = await server.request('POST', '/upload-scan', { body, ...auth })
  assert.equal(sent.status, 200)
  return sent.json<{ filename: string }>().filename
}

async function masks(server: RunningServer, auth: Auth) {
  const reply = await server.get('/worlds/default/jobs', auth)
  assert.equal(reply.status, 200)
  return reply.json<JobRecord[]>().filter(job => job.type === 'grounded-sam2')
}

for (const kind of ['quest', 'phone', 'session']) {
  test(kind + ' save queues one indoor pass, including concurrent and settled retries', async t => {
    const server = await startServer(enabled)
    t.after(() => server.stop())
    const auth = { bearer: await companionSession() }
    const walk = await capture(server, auth)
    const body = kind === 'phone' ? { glbFilename: await upload(server, auth) } :
      { registerScan: true, source: kind === 'quest' ? 'quest-passthrough' : 'session-stream' }
    const [one, two] = await Promise.all([walk.finish(body), walk.finish(body)])
    assert.equal(one.status, 200)
    assert.equal(two.status, 200)
    const jobs = await masks(server, auth)
    assert.equal(jobs.length, 1)
    const job = jobs[0]!
    assert.equal(job.payload?.engine, 'room-crosscheck')
    assert.equal(job.payload?.maxFrames, 16)
    for (const response of [one, two]) assert.equal(response.json<{ maskJobId: string }>().maskJobId, job.jobId)
    const done = await waitForJob(server, 'default', job.jobId, auth)
    assert.equal(done.artifacts?.[0]?.type, 'grounded-sam2-skip', done.result ?? 'no result')
    assert.equal((await walk.finish(body)).status, 200)
    assert.equal((await masks(server, auth)).length, 1)
  })
}

test('no automatic transfer for a tail, a take, an empty or pre-enrollment walk, or a different uploader', async t => {
  const other = 'second@example.com'
  const server = await startServer({ ...enabled, PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL + ',' + other })
  t.after(() => server.stop())
  const auth = { bearer: await companionSession() }
  const filename = await upload(server, { bearer: await companionSession(other) })
  const legacy = await capture(server, auth)
  const path = join(legacy.dir, 'session.json')
  const record = JSON.parse(await readFile(path, 'utf8'))
  delete record.maskAutoEligible
  await writeFile(path, JSON.stringify(record))
  assert.equal((await legacy.finish({ registerScan: true, maskAutoEligible: true })).status, 200)
  assert.equal((await (await capture(server, auth)).finish({ glbFilename: filename })).status, 200)
  // A tail of this account's own scan: finalize leaves out a name of another account's scan, so that would be no tail.
  const tail = await capture(server, auth)
  assert.equal((await tail.finish({ followsGlbFilename: await upload(server, auth) })).status, 200)
  assert.equal((await tail.finish({ registerScan: true })).status, 200)
  assert.equal((await (await capture(server, auth, 0)).finish({ registerScan: true })).status, 200)
  assert.equal((await (await capture(server, auth, 2, true)).finish({ registerScan: true })).status, 200)
  assert.deepEqual(await masks(server, auth), [])
})

test('both auto and pool require opt-in and an authenticated session', async t => {
  for (const option of ['SCAN_MASK_AUTO', 'SCAN_MASK_POOL', 'PORTAL_OIDC_ENABLED']) {
    await t.test(option + ' off', async sub => {
      const env = { ...enabled, [option]: '0' }
      const server = await startServer(env)
      sub.after(() => server.stop())
      const auth = option === 'PORTAL_OIDC_ENABLED' ? {} : { bearer: await companionSession() }
      const walk = await capture(server, auth)
      assert.equal((await walk.finish({ registerScan: true })).status, 200)
      assert.deepEqual(await masks(server, auth), [])
    })
  }
})

test('automatic masks stay in the selected Place and the internal trigger is reserved', async t => {
  const server = await startServer(enabled)
  t.after(() => server.stop())
  const auth = { bearer: await companionSession() }
  const { projectId } = (await server.post('/projects', { name: 'Kitchen' }, auth)).json<{ projectId: string }>()
  assert.ok(projectId)
  const walk = await capture(server, auth)
  const saved = await walk.finish({ projectId, registerScan: true, source: 'quest-passthrough' })
  assert.equal(saved.status, 200)
  const id = saved.json<{ maskJobId: string }>().maskJobId
  assert.ok(id)
  const slug = 'project-' + projectId
  const job = await waitForJob(server, slug, id, auth)
  assert.equal(job.status, 'completed')
  assert.deepEqual(await masks(server, auth), [])
  const forged = await server.post('/worlds/' + slug + '/jobs', {
    type: 'grounded-sam2', scanId: job.scanId, payload: { source: 'scan-save' },
  }, auth)
  assert.equal(forged.status, 400)
})

test('a lost save reply survives restart without running the masks again', async t => {
  const appDir = await mkdtemp(join(tmpdir(), 'mask-restart-'))
  const start = () => startServer(enabled, undefined, { appDir })
  let server = await start()
  t.after(async () => {
    await server.stop()
    await rm(appDir, { recursive: true, force: true })
  })
  const auth = { bearer: await companionSession() }
  const walk = await capture(server, auth)
  const body = { registerScan: true }
  const id = (await walk.finish(body)).json<{ maskJobId: string }>().maskJobId
  assert.ok(id)
  const job = await waitForJob(server, 'default', id, auth)
  await server.stop()
  server = await start()
  const saved = await server.post('/sessions/' + walk.sessionId + '/finalize', body, auth)
  assert.equal(saved.json<{ maskJobId: string }>().maskJobId, id)
  assert.deepEqual((await masks(server, auth)).map(row => row.jobId), [job.jobId])
})
