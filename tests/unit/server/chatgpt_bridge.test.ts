/** The real OAuth handlers and Streamable HTTP transport. Only Scan's upstream inventory is a fixture. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  CHATGPT_CALLBACK, CHATGPT_CLIENT, createChatBridge, type ChatBridgeConfig,
} from '../../../server/agent_mcp/chatgpt_bridge.ts'

const origin = 'https://bridge.example'
const resource = origin + '/mcp'
const upstream = 'https://scan.example/api/mcp'
const viewer = 'viewer-facts-ff161235-65a9-4417-9198-a519389a1484'
const place = 'project-game-room'
const scope = 'scan.inventory'
// The public verifier and challenge pair from RFC 7636 Appendix B.
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
const state = 'demo + /%?&'
const auth = {
  redirect_uri: CHATGPT_CALLBACK, client_id: CHATGPT_CLIENT, response_type: 'code', state, resource, scope,
  code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256',
}
const payload = {
  place, address: '12 Example Road', privateNote: viewer,
  areas: [{ name: 'private area', objects: [
    { label: 'table', name: 'owner@example.test', facts: { value: 99 } },
    { label: 'chair', image: 'private.jpg' }, { label: 'chair' },
  ] }, { objects: [{ label: 'sofa' }, { label: 'lamp' }] }],
}
type Form = Record<string, string>
type Pair = { access_token: string, refresh_token: string, expires_in: number, scope: string }

function fixture(sessions?: ChatBridgeConfig['sessions']) {
  let now = 0
  const calls: Request[] = []
  const approvals: string[] = []
  const records: string[][] = []
  const source = { reply: () => Response.json({ jsonrpc: '2.0', id: 1, result: { structuredContent: payload } }) }
  const config: ChatBridgeConfig = {
    origin, upstream, viewer, place, sessions, now: () => now,
    onApproval: match => approvals.push(match),
    onInventory: names => records.push(names),
    fetchFn: async (url, init) => {
      calls.push(new Request(url, init))
      return source.reply()
    },
  }
  const bridge = createChatBridge(config)
  const get = (path: string) => bridge.handle(new Request(origin + path))
  const post = (path: string, body: Form | URLSearchParams, headers?: Form) => bridge.handle(
    new Request(origin + path, { method: 'POST', headers, body: new URLSearchParams(body) }),
  )
  const token = (params: Form) => post('/token', { client_id: CHATGPT_CLIENT, resource, ...params })
  const exchange = (code: string, changes: Form = {}) => token({
    grant_type: 'authorization_code', code, redirect_uri: CHATGPT_CALLBACK, code_verifier: verifier, ...changes,
  })
  const refresh = (key: string) => token({ grant_type: 'refresh_token', refresh_token: key })
  const probe = (key?: string, from = 'https://chatgpt.com') => bridge.handle(new Request(resource, {
    method: 'POST',
    headers: {
      origin: from, accept: 'application/json, text/event-stream', 'content-type': 'application/json',
      ...(key ? { authorization: 'Bearer ' + key } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }))
  async function start() {
    const response = await get('/authorize?' + new URLSearchParams(auth))
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control')!, /no-store/)
    assert.match(response.headers.get('content-security-policy')!, /frame-ancestors 'none'/)
    const cookieHeader = response.headers.get('set-cookie')!
    assert.match(cookieHeader, /Secure; HttpOnly; SameSite=Lax; Path=\//)
    const cookie = cookieHeader.split(';')[0]!
    const html = await response.text()
    assert.ok(!html.includes(viewer))
    const ticket = /name="ticket" value="([^"]+)"/.exec(html)![1]!
    const match = approvals.at(-1)!
    assert.ok(match && html.includes(match))
    const decide = (choice = 'allow', headers: Form = {}) =>
      post('/decision', { choice, ticket }, { cookie, origin, ...headers })
    return { cookie, match, decide }
  }
  async function consent() {
    const page = await start()
    assert.equal(bridge.approve(page.match), true)
    const response = await page.decide()
    assert.equal(response.status, 303)
    assert.match(response.headers.get('set-cookie')!, /Max-Age=0/)
    assert.equal((await page.decide()).status, 403)
    const callback = new URL(response.headers.get('location')!)
    assert.equal(callback.origin + callback.pathname, CHATGPT_CALLBACK)
    assert.equal(callback.searchParams.get('state'), state)
    assert.equal(callback.searchParams.get('iss'), origin)
    assert.ok(!callback.href.includes(viewer))
    const code = callback.searchParams.get('code')
    assert.ok(code)
    return code
  }
  async function connect() {
    const response = await exchange(await consent())
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control')!, /no-store/)
    const pair = await response.json() as Pair
    assert.equal(pair.scope, scope)
    assert.ok(pair.access_token && pair.refresh_token && !JSON.stringify(pair).includes(viewer))
    return pair
  }
  return { ...bridge, config, source, calls, approvals, records, get, post, probe, start, consent, connect,
    exchange, refresh, tick: (ms: number) => { now += ms } }
}

test('bridge configuration accepts one facts grant, one place and a separate trusted Scan endpoint', () => {
  const { config } = fixture()
  for (const invalid of [
    { origin: 'http://bridge.example' }, { origin: origin + '/path' }, { upstream: origin + '/api/mcp' },
    { upstream: 'http://scan.example/api/mcp' }, { upstream: upstream + '?place=elsewhere' },
    { upstream: 'https://scan.example/api' }, { viewer: viewer + ',' + viewer },
    { viewer: viewer.replace('facts', 'spatial') }, { viewer: 'owner' }, { place: '' }, { place: '../room' },
  ]) assert.throws(() => createChatBridge({ ...config, ...invalid }))
  assert.doesNotThrow(() => createChatBridge({ ...config, upstream: 'http://127.0.0.1:8123/api/mcp' }))
})

test('discovery pins the HTTPS resource and advertises one public-client PKCE scope', async () => {
  const f = fixture()
  const response = await f.probe()
  assert.equal(response.status, 401)
  assert.ok(response.headers.get('www-authenticate')!.includes(origin + '/.well-known/oauth-protected-resource/mcp'))
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    const doc = await (await f.get(path)).json()
    assert.deepEqual(doc, { resource, authorization_servers: [origin], scopes_supported: [scope], bearer_methods_supported: ['header'] })
  }
  const issuer = await (await f.get('/.well-known/oauth-authorization-server')).json() as Record<string, unknown>
  assert.equal(issuer.issuer, origin)
  assert.deepEqual(issuer.code_challenge_methods_supported, ['S256'])
  assert.deepEqual(issuer.token_endpoint_auth_methods_supported, ['none'])
  assert.deepEqual(issuer.scopes_supported, [scope])
  assert.equal((await f.probe(viewer)).status, 401)
  assert.equal((await f.get('/mcp?access_token=x')).status, 400)
  assert.equal((await f.handle(new Request('https://other.example/mcp'))).status, 400)
  assert.equal(f.calls.length, 0)
})

test('authorization rejects a mismatched client, redirect, resource, scope, state or challenge before consent', async () => {
  const f = fixture()
  for (const change of [
    { client_id: 'https://other.example/client.json' }, { redirect_uri: CHATGPT_CALLBACK + '/other' },
    { response_type: 'token' }, { code_challenge_method: 'plain' }, { code_challenge: 'short' },
    { state: '' }, { resource: origin + '/other' }, { scope: scope + ' write' },
  ]) {
    const r = await f.get('/authorize?' + new URLSearchParams({ ...auth, ...change }))
    assert.equal(r.status, 400)
    assert.equal(r.headers.has('location'), false)
  }
  assert.equal((await f.get('/authorize?' + new URLSearchParams(auth) + '&scope=write')).status, 400)
  assert.equal(f.approvals.length, 0)
})

test('browser consent requires the corresponding terminal approval, cookie and request origin', async () => {
  const f = fixture()
  const a = await f.start(), b = await f.start()
  assert.equal(f.approve('missing'), false)
  assert.equal(f.approve(b.match), true)
  assert.equal((await a.decide()).status, 403)
  assert.equal((await b.decide('allow', { cookie: a.cookie })).status, 403)
  assert.equal((await b.decide('allow', { origin: 'https://other.example' })).status, 403)
  const denied = await b.decide('deny')
  assert.equal(denied.status, 303)
  const q = new URL(denied.headers.get('location')!).searchParams
  assert.equal(q.get('state'), state)
  assert.equal(q.get('error'), 'access_denied')
  assert.equal(q.has('code'), false)
  assert.equal((await b.decide()).status, 403)
  assert.equal(f.approve(a.match), true)
  f.tick(180_000)
  assert.equal(f.approve(a.match), false)
  assert.equal((await a.decide()).status, 403)
})

test('code exchange verifies client, callback and S256, rejects ambiguous credentials and is single-use', async () => {
  const f = fixture(), code = await f.consent()
  const invalid: Form[] = [
    { client_id: 'some-app' }, { redirect_uri: 'https://other.example' }, { client_secret: 'unused' },
    { code_verifier: 'a'.repeat(43) }, { code_verifier: '' }, { resource: 'https://other.example' }, { scope: 'write' },
  ]
  for (const change of invalid) assert.equal((await f.exchange(code, change)).status, 400)
  assert.equal((await f.post('/token', new URLSearchParams('client_id=a&client_id=b'))).status, 400)
  assert.equal((await f.exchange(code)).status, 200)
  assert.equal((await f.exchange(code)).status, 400)
  const late = await f.consent()
  f.tick(60_000)
  assert.equal((await f.exchange(late)).status, 400)
})

test('access expiry, refresh rotation, revocation, and bridge shutdown respect each grant family', async () => {
  const f = fixture()
  const a = await f.connect(), b = await f.connect()
  assert.equal((await f.probe(a.access_token)).status, 200)
  assert.equal((await f.probe(a.access_token, 'https://other.example')).status, 403)
  assert.equal((await f.probe(a.refresh_token)).status, 401)
  assert.equal((await f.refresh(a.access_token)).status, 400)
  const rotated = await (await f.refresh(a.refresh_token)).json() as Pair
  assert.notEqual(rotated.refresh_token, a.refresh_token)
  assert.equal((await f.probe(a.access_token)).status, 401)
  assert.equal((await f.probe(rotated.access_token)).status, 200)
  assert.equal((await f.refresh(a.refresh_token)).status, 400)
  assert.equal((await f.probe(rotated.access_token)).status, 401)
  assert.equal((await f.post('/revoke', { client_id: CHATGPT_CLIENT, token: rotated.access_token })).status, 200)
  assert.equal((await f.refresh(rotated.refresh_token)).status, 400)
  assert.equal((await f.probe(rotated.access_token)).status, 401)
  assert.equal((await f.probe(b.access_token)).status, 200)
  f.tick(b.expires_in * 1000)
  assert.equal((await f.probe(b.access_token)).status, 401)
  const c = await (await f.refresh(b.refresh_token)).json() as Pair
  assert.equal((await f.probe(c.access_token)).status, 200)
  f.tick(86_400_000)
  assert.equal((await f.refresh(c.refresh_token)).status, 400)
  const d = await f.connect(), pending = await f.start(), code = await f.consent()
  f.clear()
  assert.equal(f.approve(pending.match), false)
  assert.equal((await f.exchange(code)).status, 400)
  assert.equal((await f.probe(d.access_token)).status, 401)
  assert.equal((await f.refresh(d.refresh_token)).status, 400)
})

async function connectedClient(f: ReturnType<typeof fixture>) {
  const { access_token } = await f.connect()
  const client = new Client({ name: 'consenting-client', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: { headers: { authorization: 'Bearer ' + access_token } },
    fetch: (url, init) => f.handle(new Request(url, init)),
  }))
  return client
}

test('a real MCP client discovers one read-only tool, with no arguments to select another place', async t => {
  const f = fixture()
  const client = await connectedClient(f)
  t.after(() => client.close())
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(tool => tool.name), ['inventory'])
  assert.equal(tools[0]!.annotations?.readOnlyHint, true)
  assert.equal(tools[0]!.annotations?.openWorldHint, false)
  assert.deepEqual(tools[0]!._meta?.securitySchemes, [{ type: 'oauth2', scopes: [scope] }])
  assert.ok(!JSON.stringify(tools).includes(viewer))
  assert.deepEqual(tools[0]!.inputSchema.properties, {})
  for (const request of [
    { name: 'inventory', arguments: { place: 'other-room' } },
    { name: 'inventory', arguments: { limit: 1000 } },
    { name: 'get_scan_photo', arguments: {} },
  ]) {
    const denied = await client.callTool(request)
    assert.equal(denied.isError, true)
  }
  assert.equal(f.calls.length, 0)
  const facts = { types: ['chair', 'lamp', 'sofa', 'table'], partial: false }
  const reply = await client.callTool({ name: 'inventory', arguments: {} })
  assert.deepEqual(reply.structuredContent, facts)
  assert.deepEqual(reply.content, [{ type: 'text', text: JSON.stringify(facts) }])
  assert.deepEqual(f.records, [facts.types])
  for (const withheld of [viewer, upstream, place, payload.address, 'owner@example.test', 'private.jpg', 'private area']) {
    assert.ok(!JSON.stringify(reply).includes(withheld))
  }
  assert.equal(f.calls.length, 1)
  const call = f.calls[0]!
  assert.equal(call.url, upstream)
  assert.equal(call.redirect, 'error')
  assert.equal(call.credentials, 'omit')
  assert.equal(call.headers.get('authorization'), 'Bearer ' + viewer)
  assert.equal(call.headers.has('cookie'), false)
  assert.deepEqual(await call.json(), {
    jsonrpc: '2.0', method: 'tools/call', id: 1,
    params: { name: 'inventory', arguments: { place, limit: 500 } },
  })
})

test('unknown labels, embedded personal text and upstream truncation make the public list partial', async t => {
  const f = fixture()
  const client = await connectedClient(f)
  t.after(() => client.close())
  const labels = ['lamp', 'chair', 'owner@example.test', viewer, 'chair at 12 Example Road', 'private notes']
  for (const data of [
    { areas: [{ objects: labels.map(label => ({ label })) }] },
    { truncated: 2, areas: [{ objects: [{ label: 'chair' }, { label: 'lamp' }] }] },
  ]) {
    f.source.reply = () => Response.json({ jsonrpc: '2.0', id: 1, result: { structuredContent: { place, ...data } } })
    const reply = await client.callTool({ name: 'inventory', arguments: {} })
    assert.deepEqual(reply.structuredContent, { types: ['chair', 'lamp'], partial: true })
    assert.deepEqual(reply.content, [{ type: 'text', text: JSON.stringify(reply.structuredContent) }])
  }
  assert.deepEqual(f.records, [['chair', 'lamp'], ['chair', 'lamp']])
})

test('a revoked upstream key or invalid inventory cannot reuse an earlier result or disclose error details', async t => {
  const f = fixture()
  const client = await connectedClient(f)
  t.after(() => client.close())
  const read = () => client.callTool({ name: 'inventory', arguments: {} })
  assert.ok((await read()).structuredContent)
  const reasons = [
    () => Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32001, message: viewer } }, { status: 401 }),
    () => Response.json({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: viewer }] } }),
    () => Response.json({ jsonrpc: '2.0', id: 1, result: { structuredContent: { ...payload, place: 'other-room' } } }),
    () => new Response(viewer, { status: 502 }),
    () => { throw Error(viewer) },
  ]
  for (const reply of reasons) {
    f.source.reply = reply
    const failure = await read()
    assert.equal(failure.isError, true)
    assert.equal(failure.structuredContent, undefined)
    assert.ok(!JSON.stringify(failure).includes(viewer))
    assert.ok(!JSON.stringify(failure).includes('chair'))
  }
  assert.equal(f.records.length, 1)
  assert.equal(f.calls.length, reasons.length + 1)
})

const modernVersion = '2026-07-28'
const envelope = {
  'io.modelcontextprotocol/protocolVersion': modernVersion,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'room-inventory', version: '1' },
}

function modernPost(
  token: string, method: string,
  options: { headers?: Form, meta?: Record<string, unknown>, args?: Form, name?: string } = {},
) {
  const name = options.name ?? 'inventory'
  const call = method === 'tools/call'
  return new Request(resource, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': modernVersion, 'mcp-method': method, ...(call ? { 'mcp-name': name } : {}),
      ...options.headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 9, method,
      params: { _meta: options.meta ?? envelope, ...(call ? { name, arguments: options.args ?? {} } : {}) },
    }),
  })
}

test('direct 2026 discovery, list and inventory work without initialization and preserve legacy JSON', async () => {
  const f = fixture()
  const { access_token } = await f.connect()
  // A new client may call the tool immediately, even before discovery or tools/list.
  const call = await f.handle(modernPost(access_token, 'tools/call'))
  assert.equal(call.status, 200)
  assert.equal(call.headers.get('cache-control'), 'private, no-store')
  const result = (await call.json()).result
  assert.equal(result.resultType, 'complete')
  assert.deepEqual(result.structuredContent, { types: ['chair', 'lamp', 'sofa', 'table'], partial: false })
  for (const secret of [viewer, upstream, place, payload.address, 'private.jpg']) {
    assert.ok(!JSON.stringify(result).includes(secret))
  }
  const info = await f.handle(modernPost(access_token, 'server/discover'))
  assert.equal(info.status, 200)
  assert.ok((await info.json()).result.supportedVersions.includes(modernVersion))
  const list = await f.handle(modernPost(access_token, 'tools/list'))
  assert.equal(list.status, 200)
  const tools = (await list.json()).result.tools
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, 'inventory')
  assert.equal(tools[0].annotations.readOnlyHint, true)
  assert.deepEqual(tools[0]._meta.securitySchemes, [{ type: 'oauth2', scopes: [scope] }])
  const legacy = await f.probe(access_token)
  assert.equal(legacy.status, 200)
  assert.match(legacy.headers.get('content-type')!, /^application\/json/)
  assert.equal((await legacy.json()).result.tools[0].name, 'inventory')
  assert.equal(f.calls.length, 1)
})

test('modern routing errors and unauthorized calls never fall back or read Scan', async () => {
  const f = fixture()
  const { access_token, refresh_token } = await f.connect()
  for (const token of [refresh_token, viewer]) {
    assert.equal((await f.handle(modernPost(token, 'tools/call'))).status, 401)
  }
  const mismatches: Form[] = [
    { 'mcp-method': 'tools/list' }, { 'mcp-name': 'other' }, { 'mcp-protocol-version': '2025-06-18' },
  ]
  for (const headers of mismatches) {
    const response = await f.handle(modernPost(access_token, 'tools/call', { headers }))
    assert.equal(response.status, 400)
    assert.equal((await response.json()).error.code, -32020)
  }
  const malformed = await f.handle(modernPost(access_token, 'tools/call', { meta: {} }))
  assert.equal(malformed.status, 400)
  assert.equal((await malformed.json()).error.code, -32602)
  const future = await f.handle(modernPost(access_token, 'tools/call', {
    headers: { 'mcp-protocol-version': '2099-01-01' },
    meta: { ...envelope, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' },
  }))
  assert.equal(future.status, 400)
  assert.equal((await future.json()).error.code, -32022)
  const crossRoom = await f.handle(modernPost(access_token, 'tools/call', { args: { place: 'other' } }))
  assert.equal((await crossRoom.json()).result.isError, true)
  const unknown = await f.handle(modernPost(access_token, 'tools/call', { name: 'get_scan_photo' }))
  assert.equal((await unknown.json()).error.code, -32602)
  assert.equal(f.calls.length, 0)
})


test('a service restart preserves only bound, unexpired session digests and spent-token detection', async () => {
  let disk: unknown
  const sessions = { load: () => disk, save: (value: unknown) => { disk = structuredClone(value) } }
  const f = fixture(sessions)
  const first = await f.connect()
  const pending = await f.start()
  assert.deepEqual(f.pending(), [pending.match])
  const snapshot = JSON.stringify(disk)
  for (const secret of [first.access_token, first.refresh_token, pending.match, viewer]) assert.ok(!snapshot.includes(secret))
  const g = fixture(sessions)
  assert.deepEqual(g.pending(), [])
  assert.equal((await g.probe(first.access_token)).status, 200)
  const next = await (await g.refresh(first.refresh_token)).json() as Pair
  const h = fixture(sessions)
  assert.equal((await h.probe(next.access_token)).status, 200)
  assert.equal((await h.refresh(first.refresh_token)).status, 400)
  assert.equal((await fixture(sessions).probe(next.access_token)).status, 401)
  const other = await h.connect()
  createChatBridge({ ...h.config, place: 'different' })
  assert.equal((await fixture(sessions).probe(other.access_token)).status, 401)
  const i = fixture(sessions)
  const last = await i.connect()
  i.clear()
  assert.equal((await fixture(sessions).probe(last.access_token)).status, 401)
})
