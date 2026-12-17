/**
 * Agent keys over HTTP against the real server (server_core_harness.ts): `POST /worlds/:slug/members` makes one,
 * `POST /worlds/:slug/members/:memberId/revoke` takes a member back, and `/api/mcp` (AGENT_MCP=1) stops taking a key on
 * the request after it is revoked. The agent's side is the SDK's own client over the real Streamable HTTP transport.
 * The rules themselves are tested in agent_mcp_keys.test.ts.
 */
import { assert, assertEquals } from './assert.ts'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

import { defaultWorldTokens, worldTokens, type RunningServer, startServer } from './server_core_harness.ts'

const DAY = 24 * 60 * 60 * 1000

type MemberReply = { memberId: string; role: string; label?: string; createdAt: string; expiresAt: string | null; revokedAt: string | null; kind: string }
type KeyReply = { member: MemberReply; token: string }
type RevokeReply = { status: string; member: MemberReply; replacement?: MemberReply }
type ShareReply = { links: Record<string, string> }

/** The status the agent endpoint answers an MCP `initialize` with, holding `key`. */
async function initializeStatus(server: RunningServer, key: string): Promise<number> {
  const reply = await server.request('POST', '/api/mcp', {
    bearer: key,
    headers: { Accept: 'application/json, text/event-stream' },
    json: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-agent', version: '1' } } },
  })
  return reply.status
}

/** What list_places tells an agent holding `key`, through the SDK client. */
async function listPlaces(server: RunningServer, key: string): Promise<Array<{ place: string; keyExpiresAt: string | null }>> {
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/api/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  })
  const client = new Client({ name: 'test-agent', version: '1.0.0' })
  await client.connect(transport)
  try {
    await client.listTools()
    const result = await client.callTool({ name: 'list_places', arguments: {} }) as unknown as { structuredContent: { places: Array<{ place: string; keyExpiresAt: string | null }> } }
    return result.structuredContent.places
  } finally {
    await client.close()
  }
}

/** The default world's members as its file holds them. */
async function members(server: RunningServer): Promise<Array<{ memberId: string; role: string; token: string; expiresAt?: string | null; revokedAt?: string | null }>> {
  return (JSON.parse(await fs.readFile(`${server.worldsDir}/default.json`, 'utf8')) as { members: Array<{ memberId: string; role: string; token: string }> }).members
}

test('an agent key: an editor makes it, it is never the view-only link, and it is refused once the owner revokes it', async () => {
  const server = await startServer({ AGENT_MCP: '1' })
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const tokens = await defaultWorldTokens(server)
    assertEquals((await server.post('/worlds/default/members', { days: 7 }, { bearer: tokens['viewer'] })).status, 403, why('a viewer makes no key'))
    assertEquals((await server.post('/worlds/default/members', { days: 0 }, { bearer: tokens['editor'] })).status, 400, why('0 days'))
    assertEquals((await server.post('/worlds/default/members', { role: 'editor' }, { bearer: tokens['editor'] })).status, 400, why('an editor key'))

    const made = await server.post('/worlds/default/members', { days: 7, label: 'Claude Desktop' }, { bearer: tokens['editor'] })
    assertEquals(made.status, 201, why('make a key'))
    const key = made.json<KeyReply>()
    assertEquals([key.member.role, key.member.label, key.member.kind, key.member.revokedAt], ['viewer', 'Claude Desktop', 'agent-key', null])
    assert(Math.abs(Date.parse(key.member.expiresAt!) - (Date.now() + 7 * DAY)) < 5 * 60_000, key.member.expiresAt!)
    assert(!('token' in key.member), 'the record carries no token')

    const share = (await server.get('/worlds/default/share', { bearer: tokens['editor'] })).json<ShareReply>()
    assert(share.links['viewer']!.endsWith(`token=${encodeURIComponent(tokens['viewer']!)}`), 'the view-only link is still the link')
    assert(!(await server.get('/worlds/default', { bearer: tokens['editor'] })).text.includes(key.token), 'an editor does not see it again')
    assert((await server.get('/worlds/default', { bearer: tokens['owner'] })).text.includes(key.token), 'the owner does')

    const places = await listPlaces(server, key.token)
    assertEquals(places.map((p) => [p.place, p.keyExpiresAt]), [['default', key.member.expiresAt]])
    assertEquals(await initializeStatus(server, tokens['editor']!), 401, why('an editor token is no agent key'))

    const revoke = `/worlds/default/members/${encodeURIComponent(key.member.memberId)}/revoke`
    assertEquals((await server.post(revoke, {})).status, 401, why('no token: an open install lets it act as an editor, never as the owner'))
    assertEquals((await server.post(revoke, {}, { bearer: tokens['editor'] })).status, 403, why('an editor does not revoke'))
    const revoked = await server.post(revoke, {}, { bearer: tokens['owner'] })
    assertEquals(revoked.status, 200, why('the owner revokes'))
    assertEquals([revoked.json<RevokeReply>().status, revoked.json<RevokeReply>().replacement], ['revoked', undefined])
    assertEquals(await initializeStatus(server, key.token), 401, why('refused on the next request'))
    assertEquals((await server.post(revoke, {}, { bearer: tokens['owner'] })).json<RevokeReply>().status, 'already-revoked')
  } finally {
    await server.stop()
  }
})

test("revoking the view-only link's token gives the Place a new link; an owner cannot be revoked", async () => {
  const server = await startServer({ AGENT_MCP: '1' })
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const tokens = await defaultWorldTokens(server)
    const link = (await members(server)).find((m) => m.role === 'viewer' && !m.expiresAt)!
    assertEquals(await initializeStatus(server, link.token), 200, why('the view-only link works before'))
    const rotated = await server.post(`/worlds/default/members/${encodeURIComponent(link.memberId)}/revoke`, {}, { bearer: tokens['owner'] })
    assertEquals(rotated.status, 200, why('revoke the view-only link'))
    const replacement = rotated.json<RevokeReply>().replacement
    assertEquals([replacement?.role, replacement?.kind, replacement?.expiresAt], ['viewer', 'link', null])
    const fresh = (await members(server)).find((m) => m.memberId === replacement?.memberId)!
    const share = (await server.get('/worlds/default/share', { bearer: tokens['owner'] })).json<ShareReply>()
    assert(share.links['viewer']!.endsWith(`token=${encodeURIComponent(fresh.token)}`), 'the Share menu gives the new link')
    assertEquals(await initializeStatus(server, link.token), 401, why('the old link no longer opens it'))
    assertEquals(await initializeStatus(server, fresh.token), 200, why('the new one does'))
    assertEquals((await server.get('/worlds/default/frames/none', { bearer: link.token })).status, 403, why('nor any other world route'))

    const owner = (await members(server)).find((m) => m.role === 'owner')!
    assertEquals((await server.post(`/worlds/default/members/${encodeURIComponent(owner.memberId)}/revoke`, {}, { bearer: tokens['owner'] })).status, 400)
    assertEquals((await server.post('/worlds/default/members/nobody/revoke', {}, { bearer: tokens['owner'] })).status, 404)
    assertEquals((await server.post('/worlds/never-made/members', {}, { bearer: tokens['editor'] })).status, 404, why('no world, no key'))
  } finally {
    await server.stop()
  }
})

test('with strict world auth, making a key needs an editor token', async () => {
  const server = await startServer({ AGENT_MCP: '1', WORLD_STRICT_AUTH: '1' })
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const tokens = await defaultWorldTokens(server)
    assertEquals((await server.post('/worlds/default/members', {})).status, 401, why('no token'))
    const made = await server.post('/worlds/default/members', {}, { bearer: tokens['editor'] })
    assertEquals(made.status, 201, why('an editor token'))
    const expires = Date.parse(made.json<KeyReply>().member.expiresAt!)
    assert(Math.abs(expires - (Date.now() + 30 * DAY)) < 5 * 60_000, 'thirty days when the request does not say')
  } finally {
    await server.stop()
  }
})

test('scoped keys are MCP-only, restricted across mixed requests, and revocable independently', async () => {
  const server = await startServer({ AGENT_MCP: '1', AGENT_MCP_PHOTOS: '1', AGENT_MCP_VALUES: '1', AGENT_MCP_URL_KEYS: '1' })
  try {
    const access = await defaultWorldTokens(server)
    const endpoint = '/worlds/default/members'
    const admin = { bearer: access['owner'] }
    const share = (await server.get('/worlds/default/share', admin)).json<{ agentUrlKeys: boolean, agentPrivate: boolean }>()
    assertEquals([share.agentPrivate, share.agentUrlKeys], [false, true])
    const make = async (scope: string) => server.post(endpoint, { scope, label: 'Hermes', days: 2 }, admin)
    assertEquals((await make('invalid')).status, 400)
    assertEquals((await server.post(endpoint, { scope: 'facts' })).status, 401)
    const first = await make('facts')
    assertEquals(first.status, 201)
    const facts = first.json<KeyReply>()
    const spatial = (await make('spatial')).json<KeyReply>()
    assert(facts.token.startsWith('viewer-facts-') && spatial.token.startsWith('viewer-spatial-'))
    const stored = (await members(server)).find(m => m.memberId === facts.member.memberId)!
    assert(stored.token.startsWith('sha256-'))
    assertEquals(await initializeStatus(server, stored.token), 401)
    assertEquals(await initializeStatus(server, facts.token), 200)
    for (const path of ['/worlds/default', '/sessions/sess-test/keyframes/kf-00000.jpg', '/scans/demo.glb', '/worlds/default/share']) {
      assertEquals((await server.get(path, { bearer: facts.token })).status, 403, path)
      assertEquals((await server.get(path, { bearer: spatial.token })).status, 403, path)
    }
    assertEquals((await server.get('/api/mcp/models/default/place.glb', { bearer: facts.token })).status, 403)
    assertEquals((await server.get('/api/mcp', { token: facts.token })).status, 403)
    const names = async (key: string) => {
      const client = new Client({ name: 'scope-test', version: '1' })
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/api/mcp`),
          { requestInit: { headers: { Authorization: 'Bearer ' + key } } }))
        return (await client.listTools()).tools.map(t => t.name)
      } finally { await client.close() }
    }
    for (const key of [facts.token, spatial.token+','+facts.token]) {
      const tools = await names(key)
      assert(tools.includes('search_sightings'))
      for (const method of ['get_scan_photo','get_3d_model','get_spatial_map','query_scene_graph','get_object_tracks','route']) assert(!tools.includes(method),method)
    }
    const layout = await names(spatial.token)
    assert(layout.includes('get_spatial_map') && layout.includes('query_scene_graph') && layout.includes('get_object_tracks') && layout.includes('get_3d_model') && !layout.includes('get_scan_photo'))
    const list = await server.get(endpoint, admin)
    assertEquals(list.status, 200)
    assert(!list.text.includes(facts.token) && !list.text.includes(stored.token))
    assertEquals((await server.post(endpoint+'/'+facts.member.memberId+'/revoke', {}, admin)).status, 200)
    assertEquals(await initializeStatus(server, facts.token), 401)
    assertEquals(await initializeStatus(server, spatial.token), 200)
  } finally { await server.stop() }
})

test('private-only installations require explicit scoped access to one named Place', async () => {
  const server = await startServer({ AGENT_MCP_PRIVATE: 'true', AGENT_MCP_URL_KEYS: '1' }, async ({ projectsFile }) => {
    await fs.writeFile(projectsFile, JSON.stringify([{ projectId: 'home', name: 'Home', createdAt: 1, updatedAt: 1, floors: [] }]))
  })
  try {
    const input = { scope: 'facts', days: 1, label: 'OpenCode' }
    const defaults = await defaultWorldTokens(server)
    assertEquals((await server.post('/worlds/default/members', input, { bearer: defaults['owner'] })).status, 409)
    const slug = 'project-home'
    const endpoint = '/worlds/' + slug + '/members'
    assertEquals((await server.get('/worlds/' + slug)).status, 200)
    const access = await worldTokens(server, slug)
    const editor = { bearer: access['editor'] }
    const share = (await server.get('/worlds/' + slug + '/share', editor)).json<{ agentUrlKeys: boolean, agentPrivate: boolean }>()
    assertEquals([share.agentPrivate, share.agentUrlKeys], [true, false])
    assertEquals((await server.post(endpoint, input)).status, 401)
    assertEquals((await server.post(endpoint, {}, editor)).status, 400)
    assertEquals(await initializeStatus(server, access['viewer']!), 401)
    const made = await server.post(endpoint, input, editor)
    assertEquals(made.status, 201)
    const key = made.json<KeyReply>()
    assertEquals((await listPlaces(server, key.token)).map(place => place.place), [slug])
    const status = await server.get(endpoint, editor)
    assert(!status.text.includes(key.token))
    assert(status.json<{members: {lastUsedAt: string}[]}>().members[0]?.lastUsedAt)
    assertEquals((await server.post(endpoint + '/' + key.member.memberId + '/revoke', {}, { bearer: access['owner'] })).status, 200)
    assertEquals(await initializeStatus(server, key.token), 401)
  } finally { await server.stop() }
})
