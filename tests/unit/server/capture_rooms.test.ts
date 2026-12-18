import assert from 'node:assert/strict'
import test from 'node:test'
import { companionSession, SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'

test('a room code selects an existing area once, under the same account, without issuing a session', async (t) => {
  const other = 'second@example.com'
  const s = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: [TEST_EMAIL, other].join(',') })
  t.after(() => s.stop())
  const owner = { bearer: await companionSession() }
  const second = { bearer: await companionSession(other) }
  const project = (await s.get('/projects', owner)).json<Array<{ projectId: string; name: string }>>()[0]!
  const projectId = project.projectId
  const route = '/capture/rooms'
  const join = route + '/join'
  assert.equal((await s.post(route, { projectId })).status, 401)
  assert.equal((await s.post(route, { projectId, areaId: 'no-such-area' }, owner)).status, 404)
  const reply = await s.post(route, { projectId, sessionLabel: 'Mark the threshold' }, owner)
  assert.equal(reply.status, 201, reply.text)
  const issued = reply.json<{ code: string; expiresAt: string }>()
  assert.match(issued.code, /^[0-9]{8}$/)
  assert.ok(Date.parse(issued.expiresAt) > Date.now())
  const body = { code: issued.code }
  assert.equal((await s.post(join, body)).status, 401)
  assert.equal((await s.post(join, body, second)).status, 404)
  const attempts = await Promise.all([s.post(join, body, owner), s.post(join, body, owner)])
  assert.deepEqual(attempts.map((a) => a.status).sort(), [200, 404])
  assert.deepEqual(attempts.find((a) => a.status === 200)!.json(), {
    projectId,
    areaId: null,
    projectName: project.name,
    areaName: null,
    sessionLabel: 'Mark the threshold',
  })
  assert.equal((await s.post(join, body, owner)).status, 404)
})

test('discovery gives local links without private inventory or implicit sign-in', async (t) => {
  const s = await startServer()
  t.after(() => s.stop())
  const discover = await s.get('/api/scan/v1')
  assert.equal(discover.status, 200)
  const d = discover.json<{ links: Record<string, string>; loginMethods: string[]; version: number }>()
  assert.equal(d.version, 1)
  assert.deepEqual(d.loginMethods, [])
  assert.ok(!d.links.mcp)
  for (const href of Object.values(d.links)) assert.match(href, /^\/[a-z]/)
  assert.equal((await s.get(d.links.openapi!)).json<{ openapi: string }>().openapi, '3.1.0')
  for (const path of ['/capture/status', '/capture/receipts', '/capture/admin'])
    assert.equal((await s.get(path)).status, 401)
  assert.equal((await s.post('/capture/rooms', { projectId: 'proj-default' })).status, 401)
})

test('a signed-in capture has owner-only durable receipts and an operator-only compute view', async (t) => {
  const other = 'colleague@example.com'
  const config = {
    ...SIGN_IN_ON,
    PORTAL_OIDC_ALLOWED_EMAILS: [TEST_EMAIL, other].join(','),
    KEYFRAME_RETENTION_DAYS: '21',
  }
  const s = await startServer(config)
  t.after(() => s.stop())
  const me = { bearer: await companionSession() }
  const stranger = { bearer: await companionSession(other) }
  const get = async (path: string) => s.get(path, me)
  assert.equal((await get('/capture/console')).status, 200)
  assert.equal((await get('/capture/status')).json<{ retentionDays: number }>().retentionDays, 21)
  assert.equal((await s.get('/capture/admin', stranger)).status, 403)
  const admin = await get('/capture/admin')
  assert.equal(admin.status, 200)
  assert.doesNotMatch(admin.text, /example\.com|127\.0\.0|https?:|\.pem|[\\/]Users[\\/]/i)
  const { sessionId } = (await s.post('/sessions', {}, me)).json<{ sessionId: string }>()
  const url = '/capture/receipts/' + sessionId
  assert.equal((await get(url)).status, 200)
  assert.equal((await s.get(url, stranger)).status, 404)
  assert.deepEqual((await s.get('/capture/receipts', stranger)).json(), [])
  const { readFile, writeFile } = await import('node:fs/promises')
  const { meta, finalize } = JSON.parse(
    await readFile(new URL('../../fixtures/quest-room.json', import.meta.url), 'utf8'),
  )
  const body = new FormData()
  body.append('image', new Blob([new Uint8Array(600)], { type: 'image/jpeg' }), 'frame.jpg')
  body.append('meta', JSON.stringify(meta))
  const base = '/sessions/' + sessionId
  assert.equal((await s.request('POST', base + '/keyframes', { ...stranger, body })).status, 403)
  assert.equal(
    (await s.post(base + '/finalize', { source: 'quest-passthrough', registerScan: true }, stranger)).status,
    403,
  )
  assert.equal((await s.request('POST', base + '/keyframes', { ...me, body })).status, 200)
  finalize.room.syncAnchor = {
    label: 'Sync point',
    epoch: 7,
    position: { x: 0.5, y: 0, z: -0.5 },
    forward: { x: 1, y: 0, z: 0 },
  }
  assert.equal((await s.post(base + '/finalize', finalize, me)).status, 200)
  const unmarked = (await s.post('/sessions', {}, me)).json<{ sessionId: string }>().sessionId
  const before = '/sessions/' + unmarked
  assert.equal((await s.request('POST', before + '/keyframes', { ...me, body })).status, 200)
  finalize.room.syncAnchor.epoch++
  const reply = await s.post(before + '/finalize', finalize, me)
  assert.equal(reply.json<{ syncPointStatus: string }>().syncPointStatus, 'rejected')
  const rejected = await get('/capture/receipts/' + unmarked)
  assert.equal(rejected.json<{ syncPoint: string }>().syncPoint, 'rejected')
  const read = async () => {
    const result = await get(url)
    assert.equal(result.status, 200, result.text)
    assert.match(result.headers.get('cache-control') ?? '', /no-store/)
    assert.doesNotMatch(result.text, /example\.com|\.glb|owner|\.jpg|position|forward|\.json|\bpayload\b/i)
    return result.json<{
      photos: number
      planes: number
      registered: boolean
      direction: boolean
      planMark: boolean
      measuredEpoch: number
    }>()
  }
  let proof = await read()
  for (let n = 0; n < 100 && !proof.planMark; n++) {
    await new Promise((resolve) => setTimeout(resolve, 75))
    proof = await read()
  }
  assert.equal(proof.registered, true)
  assert.equal(proof.photos, 1)
  assert.ok(proof.planes > 0)
  assert.equal(proof.measuredEpoch, 7)
  assert.equal(proof.direction, true)
  assert.equal(proof.planMark, true)
  const attempt = { jobId: 'job-123456-test' }
  assert.equal((await s.post(url + '/retry', attempt, stranger)).status, 404)
  assert.equal((await s.post(url + '/retry', attempt, me)).status, 409)
  const worldFile = s.worldsDir + '/default.json'
  const world = JSON.parse(await readFile(worldFile, 'utf8'))
  const target = world.scans.find((scan: { sessionId: string }) => scan.sessionId === sessionId)
  const planFile = s.scansDir + '/' + target.filename.replace(/\.glb$/, '.floor-plan.json')
  const plan = JSON.parse(await readFile(planFile, 'utf8'))
  for (const measuredEpoch of [undefined, 8]) {
    await writeFile(planFile, JSON.stringify({ ...plan, measuredEpoch }))
    const stale = await read()
    assert.equal(stale.direction, true)
    assert.equal(stale.planMark, false, 'A saved arrow cannot certify a different or unknown plan segment')
  }
  await writeFile(planFile, JSON.stringify(plan))
  const previous = world.jobs.find(
    (j: { type: string; scanId: string }) => j.type === 'floor-plan' && j.scanId === target.scanId,
  )
  assert.ok(previous)
  previous.status = 'failed'
  previous.error = 'private detail'
  await writeFile(worldFile, JSON.stringify(world))
  const retry = () => s.post(url + '/retry', { jobId: previous.jobId, payload: { source: 'forged' } }, me)
  const retried = await Promise.all([retry(), retry()])
  assert.deepEqual(retried.map((r) => r.status).sort(), [202, 409])
  const saved = JSON.parse(await readFile(worldFile, 'utf8'))
  assert.equal(
    saved.jobs.filter((j: { type: string; scanId: string }) => j.type === 'floor-plan' && j.scanId === target.scanId)
      .length,
    2,
  )
  assert.ok(!JSON.stringify(saved).includes('forged'))
})

test('codes expire and become unusable when the reference frame changes', async () => {
  const { Hono } = await import('hono')
  const { registerCaptureRooms } = await import('../../../server/capture_rooms.ts')
  const app = new Hono()
  let now = 1,
    revision = 1
  registerCaptureRooms(app, {
    now: () => now,
    owner: async () => ({ sub: 'account', email: TEST_EMAIL }),
    projects: async () => [
      {
        projectId: 'here',
        name: 'Home',
        spatialFrameRevision: revision,
        createdAt: 0,
        updatedAt: 0,
        floors: [],
        areas: [{ areaId: 'a', name: 'Room', kind: 'room' }],
      },
    ],
  })
  const post = (path: string, body: unknown) =>
    app.request('/capture/rooms' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  const start = async () => (await post('', { projectId: 'here', areaId: 'a' })).json() as Promise<{ code: string }>
  const first = await start()
  now += 600000
  assert.equal((await post('/join', { code: first.code })).status, 410)
  const second = await start()
  revision++
  assert.equal((await post('/join', { code: second.code })).status, 410)
  const third = await start()
  assert.equal((await post('/join', { code: third.code })).status, 200)
  for (let i = 0; i < 25; i++) await post('/join', { code: '12345678' })
  assert.equal((await post('/join', { code: '00000000' })).status, 429)
})
