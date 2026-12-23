import { Hono } from 'hono'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerPortalAuth, SESSION_COOKIE, signSession, verifySession } from '../../../server/portal_auth.ts'
import { revokeSession } from '../../../server/session_revocations.ts'
import { generateDeviceCode, generateUserCode } from '../../../server/device_sign_in.ts'

const base = 'https://scan.example'
const secret = 'isolated-qr-test'
const email = 'tester@example.test'
const exp = Math.floor(Date.now() / 1000) + 3600

async function harness(enabled = true) {
  const app = new Hono()
  let now = Date.now()
  registerPortalAuth(app, {
    enabled, issuerUrl: 'https://portal.invalid', clientId: 'ci-web-xr-scan', publicBaseUrl: base,
    allowedEmails: [email], jwksUri: '', audience: ['ci-web-xr-scan'], sessionSecret: secret, sessionTtlSec: 604800,
  }, { now: () => now, fetch: async () => new Response(null, { status: 404 }) })
  const sid = crypto.randomUUID()
  const cookie = async (id: string, user = email) => SESSION_COOKIE + '=' + await signSession({ sid: id, sub: 'tester', exp, email: user }, secret)
  const owner = await cookie(sid)
  const post = (action: string, body: object = {}, session = '', origin = base, marker = '1') =>
    app.request(base + '/authenticate/pair/' + action, {
      method: 'POST', body: JSON.stringify(body),
      headers: { Cookie: session, 'Content-Type': 'application/json', Origin: origin, 'X-Scan-Pair': marker },
    })
  const start = async () => {
    const res = await post('start', {}, owner)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    const data = await res.json()
    assert.match(data.invite, /^[A-Za-z0-9_-]{43}$/)
    assert.match(data.userCode, /^[A-Z]{4}-[A-Z]{4}$/)
    assert.equal(data.expiresIn, 180)
    assert.equal(data.email, email)
    return data
  }
  return { app, post, owner, sid, cookie, start, advance: (ms: number) => { now += ms } }
}

test('only a signed-in, allowed browser on this origin can create and approve a QR', async () => {
  const { post, owner, cookie, start } = await harness()
  assert.equal((await post('start')).status, 401)
  assert.equal((await post('start', {}, await cookie('guest', 'guest@example.test'))).status, 401)
  assert.equal((await post('start', {}, owner, 'https://elsewhere.invalid')).status, 403)
  assert.equal((await post('start', {}, owner, base, '')).status, 403)
  const { invite } = await start()
  const other = await cookie('other-browser')
  assert.equal((await post('status', { invite }, other)).status, 410)
  assert.equal((await post('approve', { invite }, owner)).status, 409)
  const { match } = await (await post('join', { invite, client: 'phone' })).json()
  assert.equal((await post('approve', { invite, match }, other)).status, 410)
  assert.equal((await post('approve', { invite, match: 'wrong' }, owner)).status, 409)
  assert.equal((await post('approve', { invite, match }, owner, 'https://elsewhere.invalid')).status, 403)
})

for (const client of ['phone', 'quest', 'browser']) {
  test(client + ' claims once, waits for approval and collects an independent session only once', async () => {
    const { post, owner, sid, start } = await harness()
    const { invite, userCode } = await start()
    const typed = userCode.replace('-', '').toLowerCase()
    const results = await Promise.all([invite, typed].map(code => post('join', { invite: code, client })))
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
    const { match, deviceCode } = await results.find(r => r.status === 200)!.json()
    assert.match(match, /^\d{6}$/)
    assert.notEqual(deviceCode, invite)
    const status = await (await post('status', { invite }, owner)).json()
    assert.equal(status.match, match)
    assert.equal(status.state, 'claimed')
    assert.equal(status.deviceCode, undefined)
    assert.equal((await post('token', { deviceCode: invite })).status, 410)
    assert.equal((await post('token', { deviceCode })).status, 202)
    assert.equal((await post('approve', { invite, match }, owner)).status, 200)
    if (client === 'browser') assert.equal((await post('token', { deviceCode }, '', 'null')).status, 403)
    const tokens = await Promise.all([post('token', { deviceCode }), post('token', { deviceCode })])
    assert.deepEqual(tokens.map(r => r.status).sort(), [200, 410])
    const response = tokens.find(r => r.status === 200)!
    const data = await response.json()
    const cookie = response.headers.get('set-cookie')
    if (client === 'browser') {
      assert.deepEqual(data, { ok: true })
      assert.match(cookie!, /HttpOnly; SameSite=Lax; Secure/)
    } else {
      assert.equal(cookie, null)
      assert.equal(data.email, email)
    }
    const token = cookie ? cookie.split(';')[0].split('=')[1] : data.token
    const issued = await verifySession(token, secret)
    assert.ok(issued?.sid && issued.sid !== sid)
    assert.equal(issued.exp, exp)
    assert.equal((await (await post('status', { invite }, owner)).json()).state, 'done')
    assert.equal((await post('token', { deviceCode })).status, 410)
  })
}

for (const reason of ['expired', 'denied', 'cancelled', 'signed out', 'replaced']) {
  test(reason + ' pairing cannot issue a session', async () => {
    const { post, owner, sid, start, advance } = await harness()
    const { invite, userCode } = await start()
    const joined = await post('join', { invite: userCode, client: 'quest' })
    assert.equal(joined.status, 200)
    const { deviceCode, match } = await joined.json()
    if (reason === 'denied') assert.equal((await post('deny', { invite }, owner)).status, 204)
    if (reason === 'cancelled') assert.equal((await post('cancel', { deviceCode })).status, 204)
    if (reason === 'replaced') await start()
    if (reason === 'signed out' || reason === 'expired') {
      assert.equal((await post('approve', { invite, match }, owner)).status, 200)
      if (reason === 'signed out') await revokeSession(sid, exp)
      else advance(180000)
    }
    assert.equal((await post('token', { deviceCode })).status, 410)
    assert.notEqual((await post('join', { invite, client: 'phone' })).status, 200)
  })
}

test('no route with auth off, no oversized requests or unlimited manual guesses', async () => {
  assert.equal((await (await harness(false)).post('start')).status, 404)
  const { post, start } = await harness()
  assert.equal((await post('join', { invite: 'A'.repeat(5000) })).status, 413)
  const { invite } = await start()
  assert.equal((await post('join', { invite, client: 'unknown' })).status, 400)
  for (let i = 0; i < 19; i++) assert.equal((await post('join', { invite: 'IIII-IIII', client: 'phone' })).status, 410)
  assert.equal((await post('join', { invite, client: 'phone' })).status, 429)
})

test('direct native login links a public code to a known approval URL, never returns a token', async () => {
  const { post, owner } = await harness()
  assert.equal((await post('start', { mode: 'portal' }, owner)).status, 403)
  assert.equal((await post('start', { mode: 'xyz' }, owner)).status, 400)
  const { invite } = await (await post('start', { mode: 'server' }, owner)).json()
  assert.equal((await post('join', { client: 'phone', invite })).status, 426)
  const joined = await (await post('join', { client: 'quest', invite, routes: true })).json()
  const { deviceCode } = joined
  assert.equal(joined.mode, 'server')
  assert.equal(joined.match, undefined)
  assert.equal((await post('approve', { invite }, owner)).status, 409)
  assert.equal((await post('finish', { deviceCode })).status, 409)
  assert.equal((await post('link', { deviceCode, userCode: 'https://evil.example' })).status, 400)
  assert.equal((await post('link', { deviceCode, userCode: 'ABCD-EFGH', verificationUri: 'https://evil.example' })).status, 204)
  assert.equal((await post('link', { deviceCode, userCode: 'EFGH-ABCD' })).status, 409)
  const visible = await (await post('status', { invite }, owner)).json()
  assert.equal(visible.verificationUriComplete, base + '/authenticate/device?user_code=ABCDEFGH')
  assert.equal(visible.deviceCode, undefined)
  assert.equal((await post('token', { deviceCode })).status, 202)
  assert.equal((await post('finish', { deviceCode })).status, 204)
  assert.equal((await post('token', { deviceCode })).status, 410)
  assert.equal((await post('finish', { deviceCode })).status, 410)
})

test('legacy quick sign-in cannot be switched to a device grant by the scanning party', async () => {
  const { start, post } = await harness()
  const { invite } = await start()
  const { deviceCode, mode } = await (await post('join', { client: 'phone', invite, mode: 'portal', routes: true })).json()
  assert.equal(mode, undefined)
  assert.equal((await post('link', { deviceCode, userCode: 'ABCDEFGH' })).status, 409)
  assert.equal((await post('finish', { deviceCode })).status, 409)
})

for (const standalone of [false, true]) {
  test('browser uses actual Scan server grant, cookie only, standalone=' + standalone, async () => {
    const { app, post, owner, advance } = await harness()
    assert.equal((await post('browser', { mode: 'server' }, '', 'null')).status, 403)
    const { invite } = await (await post('start', { mode: 'server' }, owner)).json()
    const grant = standalone ? await post('browser', { mode: 'server' })
      : await post('join', { invite, client: 'browser', routes: true })
    assert.equal(grant.status, 200)
    const { deviceCode, userCode, verificationUriComplete, interval, mode } = await grant.json()
    assert.equal(mode, 'server')
    assert.equal(interval, 5)
    assert.equal(verificationUriComplete, base + '/authenticate/device?user_code=' + userCode)
    assert.equal((await post('token', { deviceCode })).status, 202)
    assert.equal((await post('finish', { deviceCode })).status, 409)
    if (!standalone) {
      const status = await (await post('status', { invite }, owner)).json()
      assert.equal(status.userCode, userCode)
      assert.equal(status.verificationUriComplete, verificationUriComplete)
    }
    const html = await (await app.request(verificationUriComplete, { headers: { Cookie: owner } })).text()
    const formToken = html.match(/name="form_token" value="([^"]+)"/)?.[1]
    assert.ok(formToken)
    const consent = await app.request(base + '/authenticate/device', {
      method: 'POST', headers: { Origin: base, Cookie: owner },
      body: new URLSearchParams({ user_code: userCode, form_token: formToken, decision: 'approve', i_started: 'yes', on_my_device: 'yes' }),
    })
    assert.equal(consent.status, 200)
    advance(5100)
    const response = await post('token', { deviceCode })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true })
    const cookie = response.headers.get('set-cookie')
    assert.match(cookie!, /HttpOnly; SameSite=Lax; Secure/)
    assert.notEqual(cookie!.split(';')[0], owner)
    assert.equal((await app.request(base + '/authenticate/whoami', { headers: { Cookie: cookie!.split(';')[0] } })).status, 200)
    assert.equal((await post('token', { deviceCode })).status, 410)
  })
}

// POST /authenticate/pair/browser needs no session. Its sign-ins share one pool of 64 with every QR a signed-in browser
// shows. One address that keeps asking used to fill it (20 a minute, each kept five minutes). Then no phone or headset
// could sign in until they expired. Now it holds a quarter of the pool at most.
test('one address cannot fill the pool with browser sign-ins: past a quarter it gets 429 while another address still gets in', async () => {
  const { app, advance } = await harness()
  const from = (address: string) => app.request(base + '/authenticate/pair/browser', {
    method: 'POST', body: JSON.stringify({ mode: 'server' }),
    headers: { 'Content-Type': 'application/json', Origin: base, 'X-Scan-Pair': '1' },
  }, { incoming: { socket: { remoteAddress: address } } })
  const statuses: number[] = []
  for (let i = 0; i < 64; i++) {
    // Past the per-minute budget, which alone let one address fill the pool.
    if (i > 0 && i % 20 === 0) advance(61_000)
    statuses.push((await from('10.3.3.3')).status)
  }
  assert.ok(statuses.slice(16).every(status => status === 429), 'the address is refused once it holds its share: ' + statuses.join(','))
  assert.equal((await from('10.4.4.4')).status, 200, 'another address still starts a sign-in')
})

const browserFrom = (app: Hono, address: string, mode: 'server' | 'portal' = 'server') => app.request(base + '/authenticate/pair/browser', {
  method: 'POST', body: JSON.stringify({ mode }),
  headers: { 'Content-Type': 'application/json', Origin: base, 'X-Scan-Pair': '1' },
}, { incoming: { socket: { remoteAddress: address } } })

// A browser sign-in whose code is refused gives its place in the pool back at once. Before, it stayed until it expired:
// each address past its device-code budget (8) left 8 more refused entries, up to its 16. Four addresses filled the pool
// of 64, so no signed-in browser could show a phone or headset its QR.
test('a refused browser sign-in holds no place in the pool, so a signed-in browser still shows a QR', async () => {
  const { app, start } = await harness()
  for (let a = 0; a < 4; a++) {
    const statuses: number[] = []
    for (let i = 0; i < 20; i++) statuses.push((await browserFrom(app, '10.5.5.' + a)).status)
    assert.deepEqual(statuses, [...Array(8).fill(200), ...Array(12).fill(429)], 'the device-code budget refuses past 8')
  }
  await start()
})

// Where CI-Portal issues the codes, this server's device-code budget never sees them. The browser limiter is what keeps
// one address to a quarter of the pool there.
test('a Portal browser sign-in: one address gets a quarter of the pool, then 429, while another address still gets in', async () => {
  const app = new Hono()
  let now = Date.now()
  const portal = 'https://portal.example'
  registerPortalAuth(app, {
    enabled: true, issuerUrl: portal, clientId: 'ci-web-xr-scan', publicBaseUrl: base, applianceAudience: 'urn:ci:device:qr-test',
    allowedEmails: [email], jwksUri: '', audience: ['ci-web-xr-scan'], sessionSecret: secret, sessionTtlSec: 604800,
  }, {
    now: () => now,
    fetch: async (input) => String(input) === portal + '/api/auth/device/code'
      ? Response.json({ user_code: generateUserCode(), device_code: generateDeviceCode(), expires_in: 300, interval: 5 })
      : new Response(null, { status: 404 }),
  })
  const statuses: number[] = []
  for (let i = 0; i < 64; i++) {
    // Past the per-minute budget, which alone let one address fill the pool.
    if (i > 0 && i % 20 === 0) now += 61_000
    statuses.push((await browserFrom(app, '10.6.6.6', 'portal')).status)
  }
  assert.deepEqual(statuses, [...Array(16).fill(200), ...Array(48).fill(429)])
  assert.equal((await browserFrom(app, '10.6.6.7', 'portal')).status, 200, 'another address')
})
