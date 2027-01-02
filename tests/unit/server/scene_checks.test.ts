import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { companionSession, defaultWorldTokens, SIGN_IN_ON, TEST_EMAIL } from './server_core_harness.ts'
import { startSceneFixture, startQueuedSceneFixture } from './scene_agent_fixture.ts'

const path = '/worlds/default/scene-checks'
const list = { action: 'list' }
type Task = {
  id: string; version: string; checkpoint: string; confirmedAt: string | null; unavailable?: true
  review: { state: string; start: {reference: string}; later?: { reference: string; fromReference: string; distanceM: number } }
}

test('account checks survive a new browser, bind exact visits, isolate confirmations and allow only spatial MCP rereads', async t => {
  const second = 'another@example.org'
  const { server, requests, stop } = await startQueuedSceneFixture({
    ...SIGN_IN_ON, AGENT_MCP: '1', PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL + ',' + second,
  }, async ({ scansDir }) => {
    for (const [i, model] of ['iPhone 17', 'Quest 3', 'PICO 4'].entries()) {
      const name = scansDir + '/180000000000' + i + '_living'
      await fs.writeFile(name + '.glb', new Uint8Array(2048))
      await fs.writeFile(name + '.json', JSON.stringify({
        capturedAt: '2026-11-1' + i + 'T18:00:00.000Z', scaleKind: 'metric', device: { model },
        calibrationMethod: 'two-point-ground', calibrationStatus: 'verified',
        projectTransform: [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],
        detections: [{ label: 'lamp', confidence: 0.95, worldPos: { x: 3 + i * .2, y: .4, z: 1 }, placement: 'depth' }],
      }))
    }
  })
  t.after(stop)
  const tokens = await defaultWorldTokens(server)
  const ownerHeaders = (email: string) => ({ 'X-Scan-Owner': encodeURIComponent('sub-' + email) })
  const auth = { bearer: await companionSession(), headers: ownerHeaders(TEST_EMAIL) }
  let spatialId = ''
  const connect = async (scope: string) => {
    const made = await server.post('/worlds/default/members', { scope, label: 'Example', days: 1 }, { bearer: tokens.owner })
    assert.equal(made.status, 201, made.text)
    const { token } = made.json<{token:string}>()
    if (scope === 'spatial') spatialId = made.json<{member:{memberId:string}}>().member.memberId
    const client = new Client({ name: 'simulated-handoff', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + server.port + '/api/mcp'),
      { requestInit: { headers: { Authorization: 'Bearer ' + token } } }))
    t.after(() => client.close())
    return client
  }
  const facts = await connect('facts')
  assert.ok(!(await facts.listTools()).tools.some(t => t.name === 'resume_check'))
  const agent = await connect('spatial')
  assert.ok((await agent.listTools()).tools.some(t => t.name === 'resume_check' && t.annotations?.readOnlyHint))
  const file = server.worldsDir + '/default.json'
  const world = JSON.parse(await fs.readFile(file, 'utf8'))
  for (const scan of world.scans) Object.assign(scan, { areaId: 'living', calibrationFrameId: 'room-1' })
  await fs.writeFile(file, JSON.stringify(world))
  const scanIds = [world.scans.find((s: {capturedAt: string}) => s.capturedAt.startsWith('2026-11-10')).scanId]
  const source = await server.post('/worlds/default/ask', { question: 'Where is my lamp?', scanIds }, auth)
  assert.equal(source.status, 200, source.text)
  const reference = source.json<{ citations: {reference:string}[] }>().citations[0]!.reference
  const save = { action: 'save', reference, intent: 'compare' }
  const act = async (command: object, ids?: string[], status = 200, who = auth) => {
    const response = await server.post(path, { command, scanIds: ids }, who)
    assert.equal(response.status, status, response.text)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    return response.json<{ checks: Task[] }>().checks
  }
  assert.equal((await server.post(path, { command: list }, { bearer: tokens.editor })).status, 403)
  await act({ ...save, owner: 'forged' }, scanIds, 400)
  await act(save, undefined, 409)
  const [saved] = await act(save, scanIds)
  assert.equal(saved?.review.state, 'pending')
  assert.deepEqual(await act(save, scanIds), [saved])
  const other = await companionSession(second)
  await act(list, undefined, 403, { bearer: other, headers: auth.headers })
  await act(save, scanIds, 403, { bearer: other, headers: auth.headers })
  assert.equal((await server.post(path, { command: list }, { bearer: auth.bearer })).status, 403)
  assert.deepEqual(await act(list, undefined, 200, { bearer: other, headers: ownerHeaders(second) }), [])
  const [after] = await act(list, undefined, 200, { ...auth, bearer: await companionSession() })
  assert.equal(after?.review.state, 'compare')
  assert.equal(after?.review.later?.fromReference, after?.review.start.reference)
  assert.equal(after?.review.later?.distanceM, .4)
  assert.equal(after?.confirmedAt, null)
  const update = (action: string, { id, version }: Task) => ({ action, id, version })
  await act(update('confirm', saved!), undefined, 409)
  const results = await Promise.all([1, 2].map(() => server.post(path, { command: update('confirm', after!) }, auth)))
  assert.deepEqual(results.map(r => r.status).sort(), [200,409])
  const [checked] = await act(list)
  assert.ok(checked?.confirmedAt)
  const data = server.worldsDir + '/.scene-checks'
  const record = await fs.readFile(data + '/' + (await fs.readdir(data))[0], 'utf8')
  assert.doesNotMatch(record, /lamp|owner@example|living|worldPos|2026-11/)
  const resume = (place: string) => agent.callTool({ name: 'resume_check', arguments: { place, checkpoint: after!.checkpoint } })
  assert.equal((await resume('def')).isError, true)
  const partial = await server.post(path, { command: list, scanIds }, auth)
  const { walks, agentAvailable } = partial.json<{ walks: string[]; agentAvailable: boolean }>()
  assert.equal(agentAvailable, true)
  assert.equal(walks.length, 1)
  const scoped = (walks: string[]) => agent.callTool({ name: 'resume_check',
    arguments: { place: 'default', checkpoint: after!.checkpoint, walks } })
  assert.equal(((await scoped(walks)).structuredContent as { state: string }).state, 'pending')
  assert.equal((await scoped([...walks, ...walks])).isError, true)
  assert.equal((await scoped(['0'.repeat(32)])).isError, true)
  const answer = await resume('default')
  assert.ok(!answer.isError, JSON.stringify(answer.content))
  assert.equal((answer.structuredContent as { state: string }).state, 'compare')
  assert.doesNotMatch(JSON.stringify(answer), /confirmedAt|reference"|worldPos|area"|checkpoint"|reviewed"/)
  assert.equal((await act(update('reopen', checked!)))[0]!.confirmedAt, null)
  const fresh = JSON.parse(await fs.readFile(file, 'utf8'))
  for (const scan of fresh.scans) if (scan.capturedAt.startsWith('2026-11-12')) scan.calibrationFrameId = 'room-2'
  await fs.writeFile(file, JSON.stringify(fresh))
  const [changed] = await act(list)
  assert.equal(changed?.review.state, 'pending')
  assert.equal(changed?.review.later, undefined)
  assert.equal(((await resume('default')).structuredContent as { state: string }).state, 'pending')
  await act(update('remove', checked!), undefined, 409)
  assert.deepEqual(await act(update('remove', changed!)), [])
  assert.equal((await fs.readdir(data)).length, 0)
  assert.equal((await server.post('/worlds/default/members/' + spatialId + '/revoke', {}, { bearer: tokens.owner })).status, 200)
  await assert.rejects(resume('default'))
  assert.equal(requests.length, 0)
})

test('a saved check refuses anonymous, query-token and non-JSON writes', async t => {
  const { server, stop, bearer } = await startSceneFixture()
  t.after(stop)
  await defaultWorldTokens(server)
  assert.equal((await server.post(path, { command: list })).status, 401)
  assert.equal((await server.post(path, { command: list }, { bearer, token: 'no' })).status, 403)
  assert.equal((await fetch('http://127.0.0.1:' + server.port + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'X-Scan-Owner': encodeURIComponent('sub-' + TEST_EMAIL) }, body: '{}',
  })).status, 415)
})
