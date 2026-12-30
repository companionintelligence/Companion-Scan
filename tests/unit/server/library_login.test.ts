import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createChatBridge, CHATGPT_CLIENT, CHATGPT_CALLBACK } from '../../../server/agent_mcp/chatgpt_bridge.ts'
import { createLibraryLogin } from '../../../server/agent_mcp/library_login.ts'

const origin = 'https://chat.example'
const scanOrigin = 'https://scan.example:18443'
const loopback = 'http://127.0.0.1:18231'
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
const request = {
  state: 'test',
  client_id: CHATGPT_CLIENT,
  redirect_uri: CHATGPT_CALLBACK,
  response_type: 'code',
  code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  code_challenge_method: 'S256',
  resource: origin + '/mcp',
  scope: 'scan.library',
}
const jump = (res: Response) => new URL(res.headers.get('location')!)
const alice = 'cs_session=alice'
const bob = 'cs_session=bob'
const formRequest = (url: string | URL, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(url, { method: 'POST', headers, body: new URLSearchParams(fields) })
async function fixture(t: TestContext, enablePhotos = true, enableSplats = false) {
  let now = 10
  const scansDir = await mkdtemp(join(tmpdir(), 'mcp-login-'))
  t.after(() => rm(scansDir, { recursive: true, force: true }))
  const users = new Map([
    [alice, 'alice'],
    [bob, 'bob'],
  ])
  const files = new Map<string, string>()
  const events = { outage: false, beforeWhoami: async () => {}, beforeScans: () => {} }
  async function add(name: string, sub: string, label: string) {
    const owner = { sub, email: 'same@example.org' }
    await writeFile(join(scansDir, name + '.glb'), 'fixture')
    await writeFile(join(scansDir, name + '.json'), JSON.stringify({ owner, detections: [{ objectId: name, label }] }))
    files.set(name + '.glb', sub)
  }
  await add('one', 'alice', 'stove')
  await add('two', 'bob', 'sofa')
  const fetchFn: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers)
    assert.equal(init?.redirect, 'error')
    assert.equal(headers.has('authorization'), false)
    const cookie = headers.get('cookie')!
    const sub = users.get(cookie)
    if (events.outage) return new Response(null, { status: 503 })
    if (!sub) return new Response(null, { status: 401 })
    if (input === loopback + '/authenticate/whoami') {
      await events.beforeWhoami()
      return Response.json({ sub, via: 'session', email: 'same@example.org' })
    }
    if (input === loopback + '/sessions?mine=1') return Response.json([])
    assert.equal(input, loopback + '/scans?mine=1')
    events.beforeScans()
    return Response.json([...files].map(([filename, sub]) => ({ filename, owner: { sub } })))
  }
  const settings = { origin, scanOrigin, loopback, scansDir, enablePhotos, enableSplats, now: () => now, fetchFn }
  const { account, handlePrivate } = createLibraryLogin(settings)
  const bridge = createChatBridge({ origin, account, now: settings.now })
  const web = bridge.handle
  const token = (body: Record<string, string>) =>
    web(formRequest(origin + '/token', { client_id: CHATGPT_CLIENT, ...body }))
  const exchange = (code: string) =>
    token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: CHATGPT_CALLBACK })
  const refresh = (value: string) => token({ grant_type: 'refresh_token', refresh_token: value })
  async function start(cookie = alice) {
    const init = await web(new Request(origin + '/authorize?' + new URLSearchParams(request)))
    assert.equal(init.status, 303)
    assert.equal(bridge.pending().length, 0)
    assert.equal(bridge.approve(''), false)
    const key = init.headers.get('set-cookie')!.split(';')[0]!
    const url = jump(init)
    assert.equal(url.origin, scanOrigin)
    assert.equal(url.pathname, '/authenticate/scan-library/')
    const visit = (value: string) => handlePrivate(new Request(url, { headers: { cookie: value } }))
    const page = await visit(cookie)
    assert.equal(page.headers.get('vary'), '*')
    const html = await page.text()
    assert.ok(html.includes('same@example.org') && !html.includes(cookie))
    const form = /name="form" value="([^"]+)"/.exec(html)![1]!
    const decide = (fields: Record<string, string> = {}, who = cookie, site = scanOrigin) =>
      handlePrivate(formRequest(url, { form, choice: 'allow', ...fields }, { cookie: who, origin: site }))
    const redeem = (location: URL, keyCookie = key) => web(new Request(location, { headers: { cookie: keyCookie } }))
    return { key, visit, html, decide, redeem, attributes: init.headers.get('set-cookie')! }
  }
  async function code(who = alice, photos = false, splats = false) {
    const p = await start(who)
    const allowed = await p.decide({ ...(photos ? { photos: 'yes' } : {}), ...(splats ? { splats: 'yes' } : {}) })
    assert.equal(allowed.status, 303)
    const location = jump(allowed)
    assert.equal(location.origin, origin)
    assert.ok(!location.href.includes('cs_session'))
    const result = await p.redeem(location)
    assert.equal(result.status, 303)
    assert.equal((await p.redeem(location)).status, 403)
    const returned = jump(result)
    assert.equal(returned.origin + returned.pathname, CHATGPT_CALLBACK)
    return returned.searchParams.get('code')!
  }
  async function login(who = alice, photos = false, splats = false) {
    const value = await code(who, photos, splats)
    const res = await exchange(value)
    assert.equal(res.status, 200)
    const pair = await res.json()
    assert.equal(pair.scope, 'scan.library')
    assert.equal((await exchange(value)).status, 400)
    return pair
  }
  async function send(access: string, name?: string, args: object = {}) {
    const method = name ? 'tools/call' : 'tools/list'
    return web(
      new Request(origin + '/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: 'Bearer ' + access,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: name ? { name, arguments: args } : {} }),
      }),
    )
  }
  const read = async (access: string, name = 'list_scans', args: object = {}) =>
    (await (await send(access, name, args)).json()).result
  return {
    settings,
    login,
    add,
    send,
    read,
    users,
    files,
    start,
    web,
    token,
    code,
    exchange,
    refresh,
    bridge,
    events,
    tick: (ms: number) => {
      now += ms
    },
  }
}

test('library uses the private Scan origin and binds the decision to both browser sessions', async (t) => {
  const f = await fixture(t)
  const a = await f.start(),
    b = await f.start(bob)
  const landing = jump(await a.visit(''))
  assert.equal(landing.origin + landing.pathname, scanOrigin + '/authenticate/oidc')
  assert.ok(landing.searchParams.get('redirect')!.startsWith('/authenticate/scan-library/?request='))
  assert.equal((await a.visit(alice + '; ' + bob)).status, 403)
  assert.equal((await a.decide({}, bob)).status, 403)
  assert.equal((await a.decide({}, alice, origin)).status, 403)
  assert.equal((await a.decide({ form: 'wrong' })).status, 403)
  const handoff = jump(await a.decide())
  assert.equal((await a.decide()).status, 403)
  assert.equal((await b.redeem(handoff)).status, 403)
  assert.equal((await a.redeem(handoff)).status, 303)
  const cancel = jump(await b.decide({ choice: 'deny' }))
  assert.equal(jump(await b.redeem(cancel)).searchParams.get('error'), 'access_denied')
  const page = await f.start()
  f.events.outage = true
  assert.equal((await page.visit(alice)).status, 503)
  assert.equal(
    (await f.web(new Request(origin + '/authorize?' + new URLSearchParams({ ...request, scope: 'scan.evidence' }))))
      .status,
    400,
  )
  assert.equal((await f.web(formRequest(origin + '/decision', {}))).status, 404)
})

test('concurrent Library receipts only consume and clear their own browser links', async (t) => {
  const f = await fixture(t)
  const a = await f.start()
  const b = await f.start(bob)
  const nameA = a.key.split('=')[0]!
  const nameB = b.key.split('=')[0]!
  assert.notEqual(nameA, nameB)
  assert.match(a.attributes, /^__Host-ScanLink-[a-zA-Z0-9_-]+=.+; Secure; HttpOnly; SameSite=Lax; Path=\/; Max-Age=300$/)
  const first = jump(await a.decide())
  const second = jump(await b.decide({ choice: 'deny' }))
  const jar = b.key + '; unrelated=test; ' + a.key
  const bad = new URL(first)
  bad.searchParams.set('receipt', 'unknown')
  for (const refused of [
    await a.redeem(bad, jar),
    await a.redeem(first, b.key),
    await a.redeem(first, jar + '; ' + a.key),
    await a.redeem(first, nameA + '=' + b.key.split('=')[1]),
    await a.redeem(second, a.key),
  ]) {
    assert.equal(refused.status, 403)
    assert.equal(refused.headers.has('set-cookie'), false)
  }
  const cancelled = await b.redeem(second, jar)
  assert.equal(jump(cancelled).searchParams.get('error'), 'access_denied')
  assert.equal(cancelled.headers.get('set-cookie'), nameB + '=; Secure; HttpOnly; Path=/; Max-Age=0')
  const approved = await a.redeem(first, jar)
  assert.equal(approved.headers.get('set-cookie'), nameA + '=; Secure; HttpOnly; Path=/; Max-Age=0')
  assert.ok(jump(approved).searchParams.has('code'))
  assert.equal((await a.redeem(first, jar)).status, 403)
  assert.equal((await b.redeem(second, jar)).status, 403)
})

test('Library starts are bounded per browser and a full jar does not invalidate an existing approval', async (t) => {
  const f = await fixture(t)
  const keys: string[] = []
  const start = () => f.web(new Request(origin + '/authorize?' + new URLSearchParams(request), {
    headers: { cookie: keys.join('; ') },
  }))
  const a = await f.start()
  keys.push(a.key)
  for (let i = 1; i < 8; i++) {
    const init = await start()
    assert.equal(init.status, 303)
    keys.push(init.headers.get('set-cookie')!.split(';')[0]!)
  }
  const full = await start()
  assert.equal(full.status, 429)
  assert.equal(full.headers.has('set-cookie'), false)
  assert.equal((await a.redeem(jump(await a.decide()), keys.join('; '))).status, 303)
  keys.shift()
  assert.equal((await start()).status, 303)
})

test('expired or missing Library links give a private retry instruction without changing the time limits', async (t) => {
  const f = await fixture(t)
  const a = await f.start()
  const first = jump(await a.decide())
  const missingCookie = await f.web(new Request(first, { headers: { accept: 'text/html' } }))
  assert.equal(missingCookie.status, 403)
  assert.match(missingCookie.headers.get('content-type')!, /^text\/plain/)
  assert.equal(missingCookie.headers.get('cache-control'), 'no-store')
  assert.match(await missingCookie.text(), /same browser/)
  f.tick(60_001)
  const dead = await a.redeem(first)
  assert.equal(dead.status, 403)
  assert.match(await dead.text(), /same browser/)
  const b = await f.start()
  f.tick(300_001)
  const late = await b.decide()
  assert.equal(late.status, 403)
  assert.match(await late.text(), /same browser/)
})

test('two subjects with the same email see separate scans and photos require consent', async (t) => {
  const f = await fixture(t)
  const a = (await f.login()).access_token,
    b = (await f.login(bob, true)).access_token
  const tools = async (token: string) =>
    (await (await f.send(token)).json()).result.tools.map((tool: { name: string }) => tool.name)
  assert.ok(!(await tools(a)).includes('photo'))
  assert.ok((await tools(b)).includes('photo'))
  const scan = (await f.read(a)).structuredContent
  assert.equal(scan.total, 1)
  assert.deepEqual(scan.scans[0].types, ['stove'])
  assert.deepEqual((await f.read(b)).structuredContent.scans[0].types, ['sofa'])
  assert.equal((await f.read(b, 'inventory', { scan: scan.scans[0].scan })).isError, true)
  await f.add('three', 'alice', 'chair')
  assert.equal((await f.read(a)).structuredContent.total, 2)
  f.files.delete('one.glb')
  assert.equal((await f.read(a)).structuredContent.total, 1)
  assert.equal((await f.read(a, 'inventory', { scan: scan.scans[0].scan })).isError, true)
  assert.ok(!JSON.stringify(scan).includes('alice'))
  const off = await fixture(t, false)
  const noPhotos = (await off.login(alice, true)).access_token
  assert.ok(!(await (await off.send(noPhotos)).text()).includes('"name":"photo"'))
})

test('account sign-out, revocation during dispatch, expiry and a cleared in-flight exchange fail closed', async (t) => {
  const f = await fixture(t)
  const pair = await f.login()
  f.users.delete(alice)
  assert.equal((await f.send(pair.access_token)).status, 401)
  f.users.set(alice, 'alice')
  assert.equal((await f.refresh(pair.refresh_token)).status, 400)
  const other = await f.login()
  f.events.beforeScans = () => f.bridge.clear()
  assert.equal((await f.send(other.access_token, 'list_scans')).status, 401)
  const code = await f.code()
  f.events.beforeWhoami = async () => f.bridge.clear()
  assert.equal((await f.exchange(code)).status, 400)
  f.events.beforeWhoami = async () => {}
  const slow = await f.start()
  f.tick(301000)
  assert.equal((await slow.decide()).status, 403)
})

test('a read overtaken by token rotation does not revoke the replacement grant', async (t) => {
  const f = await fixture(t)
  const pair = await f.login()
  let fresh = ''
  f.events.beforeWhoami = async () => {
    f.events.beforeWhoami = async () => {}
    fresh = (await (await f.refresh(pair.refresh_token)).json()).access_token
  }
  assert.equal((await f.send(pair.access_token)).status, 401)
  assert.ok(fresh)
  assert.equal((await f.send(fresh)).status, 200)
})

test('a temporary identity outage returns no data and permits safe retries without reconnecting', async (t) => {
  const f = await fixture(t)
  const code = await f.code()
  f.events.outage = true
  assert.equal((await f.exchange(code)).status, 503)
  f.events.outage = false
  const pair = await (await f.exchange(code)).json()
  f.events.beforeScans = () => {
    f.events.outage = true
  }
  const result = await f.send(pair.access_token, 'list_scans')
  assert.equal(result.status, 503)
  assert.ok(!(await result.text()).includes('stove'))
  assert.equal((await f.send(pair.access_token)).status, 503)
  assert.equal((await f.refresh(pair.refresh_token)).status, 503)
  f.events.beforeScans = () => {}
  f.events.outage = false
  assert.equal((await f.read(pair.access_token)).structuredContent.total, 1)
  assert.equal((await f.refresh(pair.refresh_token)).status, 200)
})

test('the private cookie must not share a hostname with the public listener', async (t) => {
  const f = await fixture(t)
  assert.throws(() => createLibraryLogin({ ...f.settings, origin: 'https://scan.example' }))
})

test('an account link applies the label filter to all authorized walks and reports plan totals', async (t) => {
  const f = await fixture(t, false)
  const pair = await f.login()
  await f.add('later', 'alice', 'sink')
  const result = await f.read(pair.access_token, 'list_scans', { label: 'Sink', limit: 1 })
  assert.equal(result.structuredContent?.total, 1)
  assert.equal(result.structuredContent?.withFloorPlan, 0)
  assert.deepEqual(result.structuredContent?.scans[0].types, ['sink'])
})

test('3D consent is independent, disabled by default and never implied by photo consent', async (t) => {
  for (const enabled of [true, false]) {
    const f = await fixture(t, true, enabled)
    const page = await f.start()
    assert.equal(page.html.includes('name="splats"'), enabled)
    assert(!page.html.includes('checked'))
    for (const splats of [true, false]) {
      const a = await f.login(alice, !splats, splats)
      const names = (await (await f.send(a.access_token)).json()).result.tools.map((t: { name: string }) => t.name)
      assert.equal(names.includes('photo'), !splats)
      for (const name of ['render_view', 'scene_cameras']) assert.equal(names.includes(name), enabled && splats)
    }
  }
})
