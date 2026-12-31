/**
 * A walk that began with no server names its own session, and the phone has it opened later, before it sends the photos it
 * kept (src/capture/held-frames.ts). So the server has to tell a walk it has not met yet from one whose scan was deleted, open
 * it only for the account that took it, and mend a record it was cut short in writing.
 *
 *   node --test tests/unit/server/offline_walk_sessions.test.ts
 */
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { emptyGlb } from './georef_server_support.ts'
import { companionSession, type JobRecord, type Reply, type RunningServer, SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'

const walkId = (n: number): string => `sess-${String(n).repeat(8)}-1111-4111-8111-111111111111`
const NOT_FOUND = [404, { error: 'Session not found' }]
const answer = (reply: Reply): unknown[] => [reply.status, reply.json()]

const open = (server: RunningServer, sessionId: string, bearer?: string, headers?: Record<string, string>): Promise<Reply> =>
  server.post('/sessions', { sessionId }, { ...(bearer ? { bearer } : {}), ...(headers ? { headers } : {}) })

function photo(server: RunningServer, sessionId: string, index: number, bearer?: string): Promise<Reply> {
  const body = new FormData()
  body.append('image', new Blob([new Uint8Array(500 + index)], { type: 'image/jpeg' }), `kf-${index}.jpg`)
  body.append('meta', JSON.stringify({ index, pose: { position: { x: index, y: 0, z: 0 } } }))
  return server.request('POST', `/sessions/${sessionId}/keyframes`, { body, ...(bearer ? { bearer } : {}) })
}

async function saveScan(server: RunningServer, sessionId: string, more: object = {}, bearer?: string): Promise<string> {
  const body = new FormData()
  body.append('file', new Blob([emptyGlb()], { type: 'model/gltf-binary' }), 'room.glb')
  body.append('metadata', JSON.stringify({ sessionId, ...more }))
  const saved = await server.request('POST', '/upload-scan', { body, ...(bearer ? { bearer } : {}) })
  assert.equal(saved.status, 200, saved.text)
  const { filename, job } = saved.json<{ filename: string, job: string }>()
  // As a person's delete does, one here comes after the optimizer has written beside the scan.
  await until(async () => ['done', 'error'].includes((await server.get(`/jobs/${job}`, bearer ? { bearer } : {})).json<{ status: string }>().status))
  return filename
}

async function until(check: () => Promise<boolean>, ms = 60_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await check()) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return false
}

/** A server that is started again on the same folders by `again`. */
async function restartable(t: TestContext, env: Record<string, string> = {}) {
  const appDir = await fs.mkdtemp(join(tmpdir(), 'scan-offline-walks-'))
  const it = { server: await startServer(env, undefined, { appDir }), again: async () => {
    await it.server.stop()
    it.server = await startServer(env, undefined, { appDir })
  } }
  t.after(async () => {
    await it.server.stop()
    await fs.rm(appDir, { recursive: true, force: true })
  })
  return it
}

test('a walk is opened only for the account its phone names', async (t) => {
  const other = 'other@example.com'
  const server = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: `${TEST_EMAIL},${other}` })
  t.after(() => server.stop())
  const a = await companionSession()
  const b = await companionSession(other)
  const taker = { 'X-Scan-Owner': encodeURIComponent(`sub-${TEST_EMAIL}`) }
  assert.equal((await open(server, walkId(1), b, taker)).status, 403)
  assert.deepEqual(await fs.readdir(server.sessionsDir), [], 'and nothing is made for it')
  const opened = await open(server, walkId(1), a, taker)
  assert.deepEqual([opened.status, opened.json<{ owner: { sub: string } }>().owner.sub], [201, `sub-${TEST_EMAIL}`])
  assert.equal((await open(server, walkId(1), a, taker)).status, 200, 'asked again')
  assert.equal((await open(server, walkId(2), b)).status, 201, 'a phone app from before says nothing of it, and opens as it did')
})

test('photos that waited on the phone do not open a walk again whose scan was deleted, after a restart too', async (t) => {
  const it = await restartable(t)
  // One whose photos were all still on the phone, and one that had some of them on the server.
  const [waiting, begun, other] = [walkId(1), walkId(2), walkId(3)]
  assert.equal((await open(it.server, begun)).status, 201)
  assert.equal((await photo(it.server, begun, 0)).status, 200)
  for (const walk of [waiting, begun]) {
    const deleted = await it.server.request('DELETE', `/scans/${await saveScan(it.server, walk)}`)
    assert.equal(deleted.status, 200, deleted.text)
  }
  for (const restarted of [false, true]) {
    if (restarted) await it.again()
    // In these words, at which the phone lets go of the photos (answerOf).
    for (const walk of [waiting, begun]) assert.deepEqual(answer(await open(it.server, walk)), NOT_FOUND, `${walk}, restarted: ${restarted}`)
    assert.deepEqual(await fs.readdir(it.server.sessionsDir), [])
  }
  assert.equal((await open(it.server, other)).status, 201, 'another walk begins as before')
})

test('a walk stays open to its photos while another scan of it is there, and that scan is still taken after them', async (t) => {
  const server = await startServer()
  t.after(() => server.stop())
  assert.equal((await open(server, walkId(1))).status, 201)
  const [first, second] = [await saveScan(server, walkId(1), { scanName: 'One' }), await saveScan(server, walkId(1), { scanName: 'Two' })]
  assert.notEqual(first, second)
  assert.equal((await server.request('DELETE', `/scans/${first}`)).status, 200)
  assert.equal((await photo(server, walkId(1), 0)).status, 200)
  assert.equal((await open(server, walkId(1))).status, 200)
  assert.equal((await server.request('DELETE', `/scans/${second}`)).status, 200)
  assert.deepEqual(answer(await open(server, walkId(1))), NOT_FOUND)
  // Deleting a scan says nothing of one the phone has yet to send.
  await saveScan(server, walkId(1), { scanName: 'Three' })
})

test('deleting a copy saved in the middle of a walk leaves the walk open to the photos of its finished scan', async (t) => {
  const server = await startServer()
  t.after(() => server.stop())
  const copy = await saveScan(server, walkId(1), { autoSaved: true })
  assert.equal((await server.request('DELETE', `/scans/${copy}`)).status, 200)
  // The finished scan and the photos still wait on the phone.
  assert.equal((await open(server, walkId(1))).status, 201)
  assert.equal((await photo(server, walkId(1), 0)).status, 200)
  const finished = await saveScan(server, walkId(1))
  assert.equal((await server.request('DELETE', `/scans/${finished}`)).status, 200)
  assert.deepEqual(answer(await open(server, walkId(1))), NOT_FOUND, 'and with the finished scan the walk is closed')
})

test('sign-in on: deleting a scan keeps only the walks of the account that deleted it from opening', async (t) => {
  const other = 'other@example.com'
  const server = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: `${TEST_EMAIL},${other}` })
  t.after(() => server.stop())
  const a = await companionSession()
  const b = await companionSession(other)
  // A scan of b's that names a walk nobody has opened: what b deletes says nothing of a's walks.
  const scan = await saveScan(server, walkId(1), {}, b)
  assert.equal((await server.request('DELETE', `/scans/${scan}`, { bearer: a })).status, 403)
  assert.equal((await server.request('DELETE', `/scans/${scan}`, { bearer: b })).status, 200)
  assert.deepEqual(answer(await open(server, walkId(1), b)), NOT_FOUND)
  assert.equal((await open(server, walkId(1), a)).status, 201)
})

for (const [signIn, env] of [['off', {}], ['on', SIGN_IN_ON]] as const) {
  test(`sign-in ${signIn}: a walk whose record was cut short as it was opened is opened anew, and takes its photos`, async (t) => {
    const server = await startServer(env)
    t.after(() => server.stop())
    const bearer = signIn === 'on' ? await companionSession() : undefined
    for (const [n, left] of [[1, ''], [2, '{\n  "sessionId": "sess-2222'], [3, 'null']] as const) {
      await fs.mkdir(join(server.sessionsDir, walkId(n)))
      await fs.writeFile(join(server.sessionsDir, walkId(n), 'session.json'), left)
      if (n === 2) await fs.writeFile(join(server.sessionsDir, walkId(n), 'session.json.1.tmp'), '{')
      const opened = await open(server, walkId(n), bearer)
      assert.equal(opened.status, 201, `${JSON.stringify(left)}: ${opened.text}`)
      assert.equal((await photo(server, walkId(n), 0, bearer)).status, 200, JSON.stringify(left))
      const { keyframeCount } = JSON.parse(await fs.readFile(join(server.sessionsDir, walkId(n), 'session.json'), 'utf8')) as { keyframeCount: number }
      assert.equal(typeof keyframeCount, 'number')
    }
  })
}

test('a damaged record of a walk that has photos is not written over: nothing says whose they are', async (t) => {
  const server = await startServer(SIGN_IN_ON)
  t.after(() => server.stop())
  const bearer = await companionSession()
  assert.equal((await open(server, walkId(1), bearer)).status, 201)
  assert.equal((await photo(server, walkId(1), 0, bearer)).status, 200)
  const record = join(server.sessionsDir, walkId(1), 'session.json')
  await fs.writeFile(record, '{')
  assert.equal((await open(server, walkId(1), bearer)).status, 503)
  assert.equal(await fs.readFile(record, 'utf8'), '{')
})

test('a walk whose scan or photos waited on the phone is built by itself once both are here, whichever comes last', async (t) => {
  const any = process.execPath // asked only which walks are queued, so any program does for a trainer
  const server = await startServer({ SCAN_BUILD_AFTER_MIN: '0.01', SPLAT_BACKEND: 'brush', BRUSH_BIN: any, LINGBOT_MAP_PYTHON: 'missing-interpreter' })
  t.after(() => server.stop())
  const built = async (): Promise<string[]> => (await server.get('/worlds/default/jobs')).json<JobRecord[]>()
    .filter((job) => job.type === 'splat-train' && job.payload?.['source'] === 'auto-build').map((job) => String(job.scanId))
  const scanOf = async (filename: string): Promise<string> =>
    (await server.get('/worlds/default')).json<{ scans: Array<{ scanId: string, filename: string }> }>().scans.find((scan) => scan.filename === filename)!.scanId
  const photos = async (walk: string, count: number): Promise<void> => {
    assert.equal((await open(server, walk)).status, 201)
    for (let index = 0; index < count; index++) assert.equal((await photo(server, walk, index)).status, 200)
    // Closed with no scan to name: the phone knows a scan's file name only once it has been uploaded.
    assert.equal((await server.post(`/sessions/${walk}/finalize`, {})).status, 200)
  }
  await photos(walkId(1), 8)
  const photosFirst = await saveScan(server, walkId(1))
  const scanFirst = await saveScan(server, walkId(2))
  await photos(walkId(2), 8)
  // Too few photos, and a copy saved in the middle of a walk.
  await photos(walkId(3), 3)
  await saveScan(server, walkId(3))
  await photos(walkId(4), 8)
  await saveScan(server, walkId(4), { autoSaved: true })
  assert.ok(await until(async () => (await built()).length >= 2), server.log())
  await new Promise((resolve) => setTimeout(resolve, 2500))
  assert.deepEqual((await built()).sort(), [await scanOf(photosFirst), await scanOf(scanFirst)].sort())
})
