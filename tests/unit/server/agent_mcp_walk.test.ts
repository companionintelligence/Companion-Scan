/** The first signed-in walk, from the same upload calls as a headset to a private agent and back to the original JPEG. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import sharp from 'sharp'
import { companionSession, SIGN_IN_ON, startServer } from './server_core_harness.ts'
import { frameTagRevision, type QuestFrameTags } from '../../../src/shared/quest-frame-tags.ts'
import { keyframePath } from '../../../src/viewer/mac-splat-plan.ts'

test('a signed-in owner can file a photo-only Quest walk, connect one agent, inspect a citation and revoke it', async () => {
  const server = await startServer({ ...SIGN_IN_ON, AGENT_MCP_PRIVATE: '1', WORLD_STRICT_AUTH: '1' })
  const client = new Client({ name: 'fixture', version: '1' })
  try {
    const auth = { bearer: await companionSession() }
    const opened = await server.post('/sessions', {}, auth)
    const { sessionId } = opened.json<{ sessionId: string }>()
    assert.ok(sessionId?.startsWith('sess-'))
    const base = '/sessions/' + sessionId
    const frame: QuestFrameTags = { index: 3, detections: [{ label: 'chair', confidence: .87, bbox: [.1, .2, .5, .8] }] }
    const jpeg = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#207767' } }).jpeg().toBuffer()
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), 'test.jpg')
    form.append('meta', JSON.stringify({ index: frame.index, frameTags: frame.detections }))
    assert.equal((await server.request('POST', base + '/keyframes', { ...auth, body: form })).status, 200)
    const finalized = await server.post(base + '/finalize', { source: 'quest-passthrough', registerScan: true }, auth)
    const scanId = finalized.json<{ registeredScanId: string }>().registeredScanId
    assert.ok(scanId)
    const { projectId } = (await server.post('/projects', { name: 'My office' }, auth)).json<{ projectId: string }>()
    assert.ok(projectId)
    const place = 'project-' + projectId
    const moved = await server.request('PATCH', '/projects/' + projectId + '/scans/' + scanId, { ...auth, json: {} })
    assert.equal(moved.status, 200)
    const route = '/worlds/' + place + '/members'
    const preview = await server.get(route, auth)
    assert.equal(preview.status, 200)
    const data = preview.json<{ inventory: { taggedPhotos: number }[]; canRevoke: boolean }>()
    assert.equal(data.canRevoke, true)
    assert.deepEqual(data.inventory.map(x => x.taggedPhotos), [1])
    const made = await server.post(route, { scope: 'facts', label: 'Hermes', days: 1 }, auth)
    assert.equal(made.status, 201)
    const { token, member } = made.json<{ token: string; member: { memberId: string } }>()
    await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + server.port + '/api/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }))
    const result = await client.callTool({ name: 'search_sightings', arguments: { label: 'chair' } })
    assert.ok(!result.isError)
    const answer = result.structuredContent as { sightings: number; uniqueObjects: number | null; rows: { path: string }[] }
    assert.equal(answer.sightings, 1)
    assert.equal(answer.uniqueObjects, null)
    const link = new URL(answer.rows[0]!.path, 'https://fixture.invalid')
    assert.equal(link.searchParams.get('world'), place)
    assert.equal(link.searchParams.get('scan'), scanId)
    assert.equal(link.searchParams.get('frame'), '3')
    assert.equal(link.searchParams.get('revision'), await frameTagRevision(sessionId, frame))
    const photo = keyframePath(sessionId, 3)
    assert.equal((await server.get(photo, { bearer: token })).status, 403)
    assert.deepEqual((await server.get(photo, auth)).body, new Uint8Array(jpeg))
    assert.equal((await server.post(route + '/' + member.memberId + '/revoke', {}, auth)).status, 200)
    assert.equal((await server.get('/api/mcp', { bearer: token })).status, 401)
  } finally {
    await client.close().catch(() => {})
    await server.stop()
  }
})
