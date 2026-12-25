import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as turn } from 'node:timers/promises'
import { manualPairInvite, otherSignIns, pairPhone, scannedPairInvite } from '../../../src/ui/scan-pair.ts'
import { phonePairInvite } from '../../../src/shared/shell-sign-in.ts'
import { SCAN_SERVER_KEY } from '../../../src/shared/storage-keys.ts'

const server = 'https://scan.example.invalid:18443'
const invite = 'C'.repeat(43)
const deviceCode = 'D'.repeat(43)
const joined = () => Response.json({ deviceCode, match: '034567', expiresIn: 45 })

test('phone accepts only exact Scan invitations, never credentials, paths, queries or a different origin', () => {
  const path = '/pair.html#' + invite
  assert.deepEqual(scannedPairInvite(server + path, server), { origin: server, invite })
  assert.deepEqual(scannedPairInvite(server + path, ''), { origin: server, invite })
  for (const value of [
    server + path + '=', server + path.slice(0, -1), server + '/foo/..' + path, server + '/pair.html?x#' + invite,
    server.replace('https:', 'http:') + path, server.replace('://', '://u:p@') + path, 'https://localhost' + path,
    server + '/?token=' + invite, 'com.companionintelligence.scan://pair#' + invite,
  ]) assert.equal(scannedPairInvite(value, '', 'https://localhost'), null, value)
  assert.equal(scannedPairInvite(server + path, 'https://other.invalid'), null)
})

test('manual input follows the web code alphabet, with or without a hyphen', () => {
  for (const code of ['abcdEfgh', ' ABCD-EFGH ']) assert.equal(manualPairInvite(code), 'ABCD-EFGH')
  for (const code of ['abcdefgi', 'ABCD-EFG1', 'ABC-DEFGH', 'ABCDEFG', 'ABCDEFGL']) assert.equal(manualPairInvite(code), null)
})

test('only the installed phone scheme and the pair host accept an invitation', t => {
  const link = (suffix: string) => 'com.companionintelligence.scan' + suffix + '://pair#' + invite
  assert.equal(phonePairInvite(link('')), null)
  let platform = 'ios'
  const cap = { isNativePlatform: () => true, getPlatform: () => platform }
  Object.assign(globalThis, { Capacitor: cap, document: { querySelector: () => ({ getAttribute: () => '8thwall' }) } })
  t.after(() => { Reflect.deleteProperty(globalThis, 'Capacitor'); Reflect.deleteProperty(globalThis, 'document') })
  assert.equal(phonePairInvite(link('')), invite)
  assert.equal(phonePairInvite(link('.eighthwall')), null)
  platform = 'android'
  const android = link('.eighthwall')
  assert.equal(phonePairInvite(android), invite)
  for (const value of [link(''), link('.webxr'), android + 'X', android.replace('pair', 'auth'), android.replace('#', '?invite=')]) {
    assert.equal(phonePairInvite(value), null)
  }
})

test('a phone can pair only where its server says so, asked with no sign-in and no redirect followed', async t => {
  const calls: Array<{ url: string, method: string, headers: Record<string, string>, disableRedirects?: boolean }> = []
  const saved = new Map([[SCAN_SERVER_KEY, server]])
  let reply: { status: number, data: unknown } | null = null
  const request = async (call: (typeof calls)[number]) => {
    calls.push(call)
    if (!reply) throw new Error('No network')
    return reply
  }
  Object.assign(globalThis, {
    Capacitor: { isNativePlatform: () => true, Plugins: { CapacitorHttp: { request } } },
    localStorage: { getItem: (key: string) => saved.get(key) ?? null },
  })
  t.after(() => { Reflect.deleteProperty(globalThis, 'Capacitor'); Reflect.deleteProperty(globalThis, 'localStorage') })

  const both = { pair: true, server: true }
  assert.deepEqual(await otherSignIns(), both, 'no answer says nothing of the server')
  reply = { status: 200, data: { enabled: true } }
  assert.deepEqual(await otherSignIns(), both)
  // Sign-in off or a server from before sign-in codes, a proxy whose server is away, and a page in place of the answer.
  for (const other of [{ status: 404, data: { error: 'Not Found' } }, { status: 502, data: '' }, { status: 200, data: '<!doctype html>' }]) {
    reply = other
    assert.deepEqual(await otherSignIns(), { pair: false, server: true }, String(other.status))
  }
  // A Companion Hub's login in front, which turns away the server's own sign-in too.
  reply = { status: 302, data: '' }
  assert.deepEqual(await otherSignIns(), { pair: false, server: false })
  assert.equal(calls.length, 6)
  for (const { url, method, headers, disableRedirects } of calls) {
    assert.deepEqual({ url, method, headers, disableRedirects }, { url: server + '/authenticate/pair/status', method: 'GET', headers: {}, disableRedirects: true })
  }

  // With no server yet a QR names its own. A browser has no such choice.
  calls.length = 0
  saved.clear()
  assert.deepEqual(await otherSignIns(), both)
  Reflect.deleteProperty(globalThis, 'Capacitor')
  assert.deepEqual(await otherSignIns(server), both)
  assert.deepEqual(calls, [])
})

test('pending and 429 slow down polling before one approval is saved', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 })
  const times: number[] = []
  const kept: string[] = []
  const statuses = [202, 429, 200]
  const paired = pairPhone({
    server, invite, deviceName: 'Scan for iPhone', signal: new AbortController().signal,
    onMatch: (match, end) => { assert.equal(match, '034567'); assert.equal(end, 46_000) },
    keep: async token => { kept.push(token); return true },
  }, async (url, init) => {
    assert.equal(init?.credentials, 'omit')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.cache, 'no-store')
    assert.ok(!String(url).includes(invite))
    if (String(url).endsWith('/join')) return joined()
    assert.equal(String(url), server + '/authenticate/pair/token')
    assert.equal(init?.body, JSON.stringify({ deviceCode }))
    times.push(Date.now())
    const status = statuses.shift()
    return status === 200 ? Response.json({ token: 'new-session' }) : new Response(null, { status })
  })
  await turn()
  for (const delay of [2_000, 2_000, 4_000]) { t.mock.timers.tick(delay); await turn() }
  assert.equal(await paired, 'done')
  assert.deepEqual(times, [3_000, 5_000, 9_000])
  assert.deepEqual(kept, ['new-session'])
})

test('a cancelled approval cannot write a late token, even if the network ignores cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stop = new AbortController()
  const actions: string[] = []
  let saves = 0
  const paired = pairPhone({
    server, invite, deviceName: 'Scan for Android', signal: stop.signal,
    onMatch() {}, keep: async () => { saves++; return true },
  }, async url => {
    actions.push(String(url).split('/').at(-1)!)
    if (String(url).endsWith('/join')) return joined()
    if (String(url).endsWith('/cancel')) return new Response(null, { status: 204 })
    stop.abort()
    return Response.json({ token: 'late-token' })
  })
  await turn()
  t.mock.timers.tick(2_000)
  assert.equal(await paired, 'cancelled')
  assert.deepEqual(actions, ['join', 'token', 'cancel'])
  assert.equal(saves, 0)
})

const portal = 'https://hub.ci.computer'
const audience = 'urn:ci:device:tests'
const grantSecret = 'Z'.repeat(43)
type DirectMode = 'portal' | 'server'

/** Two independent codes, one for cancellation on the Scan server and one for the actual issuer. */
async function direct(t: import('node:test').TestContext, mode: DirectMode, options: {
  advertisedPortal?: string; wrongHub?: boolean; check?: number; finish?: number
  cancelled?: boolean; denied?: boolean; busy?: boolean; cannotSave?: boolean
} = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  const issuer = mode === 'server' ? server : portal
  const endpoint = issuer + (mode === 'server' ? '/authenticate/device/' : '/api/auth/device/')
  const urls: string[] = []
  const links: unknown[] = []
  const polls: number[] = []
  const writes: unknown[] = []
  const claims = Buffer.from(JSON.stringify({ aud: ['scan', options.wrongHub ? 'urn:ci:device:other' : audience], name: 'Ada' })).toString('base64url')
  const token = mode === 'server' ? 'scan-session' : 'test.' + claims + '.test'
  const response = (url: string, body?: string, auth?: string | null): { status: number; body: unknown } => {
    urls.push(url)
    const ok = (data: object) => ({ status: 200, body: data })
    if (url === server + '/authenticate/pair/join') {
      assert.equal(JSON.parse(body!).routes, true)
      return ok({ deviceCode, mode, portal: options.advertisedPortal ?? portal, audience, expiresIn: 90 })
    }
    if (url === endpoint + 'code') {
      const request = JSON.parse(body!)
      assert.equal(request.client_id, 'companion-unity-scan')
      assert.equal(request.scope, 'openid profile email')
      return ok({ device_code: grantSecret, user_code: 'ABCDEFGH', verification_uri: issuer + '/device', expires_in: 60, interval: 2 })
    }
    if (url === server + '/authenticate/pair/link') {
      links.push(JSON.parse(body!))
      return { status: 204, body: null }
    }
    if (url === server + '/authenticate/pair/token') {
      assert.deepEqual(JSON.parse(body!), { deviceCode })
      return { status: options.cancelled ? 410 : 202, body: null }
    }
    if (url === endpoint + 'token') {
      polls.push(Date.now())
      assert.deepEqual(JSON.parse(body!), { device_code: grantSecret, client_id: 'companion-unity-scan', grant_type: 'urn:ietf:params:oauth:grant-type:device_code' })
      if (options.denied) return { status: 400, body: { error: 'access_denied' } }
      if (options.busy && polls.length === 1) return { status: 400, body: { error: 'slow_down' } }
      if (options.busy && polls.length === 2) return { status: 400, body: { error: 'authorization_pending' } }
      return ok({ access_token: token, token_type: 'Bearer', expires_in: 3600, ...(mode === 'portal' ? { refresh_token: 'rotate' } : {}) })
    }
    if (url === server + '/authenticate/whoami') {
      assert.equal(auth, 'Bearer ' + token)
      return { status: options.check ?? 200, body: { sub: 'person' } }
    }
    if (url === server + '/authenticate/pair/finish') {
      assert.deepEqual(JSON.parse(body!), { deviceCode })
      return { status: options.finish ?? 204, body: null }
    }
    if (url === server + '/authenticate/logout') assert.equal(auth, 'Bearer ' + token)
    if (url === portal + '/api/auth/oauth2/revoke') assert.equal(new URLSearchParams(body).get('token'), 'rotate')
    return { status: 204, body: null }
  }
  const done = pairPhone({
    server, invite, signal: new AbortController().signal, deviceName: 'Scan for iPhone',
    onMatch(code, expiry, route) {
      assert.equal(code, 'ABCD-EFGH')
      assert.equal(expiry, 60_000)
      assert.equal(route, mode)
    },
    keep: async value => { writes.push(value); return !options.cannotSave },
    keepPortal: async value => { writes.push(value); return !options.cannotSave },
    portalTransport: async ({ url, body }) => response(url, body),
  }, async (input, init) => {
    assert.equal(init?.credentials, 'omit')
    assert.equal(init?.redirect, 'error')
    const reply = response(String(input), init?.body as string, new Headers(init?.headers).get('Authorization'))
    return reply.body ? Response.json(reply.body, { status: reply.status }) : new Response(null, { status: reply.status })
  })
  await turn()
  for (const ms of [2000, 7000, 7000]) { t.mock.timers.tick(ms); await turn() }
  return { outcome: await done, urls, polls, writes, links, token }
}

for (const mode of ['server', 'portal'] as const) {
  test(mode + ' grant polls the chosen issuer and honors slow_down until approval', async t => {
    const result = await direct(t, mode, { busy: true })
    assert.equal(result.outcome, 'done')
    assert.deepEqual(result.links, [{ deviceCode, userCode: 'ABCD-EFGH' }])
    assert.deepEqual(result.polls, [2_000, 9_000, 16_000])
    assert.equal(result.urls.filter(url => url.endsWith('/pair/token')).length, 3)
    assert.equal(result.urls.at(-1), server + '/authenticate/pair/finish')
    assert.deepEqual(result.writes, [mode === 'server' ? result.token : {
      portal, device: audience, scan: server, scanCheck: 'accepted', accessToken: result.token,
      refreshToken: 'rotate', expiresAt: 3_616_000, account: 'Ada',
    }])
  })

  test(mode + ' grant never polls an issuer after the browser has cancelled', async t => {
    const result = await direct(t, mode, { cancelled: true })
    assert.equal(result.outcome, 'expired')
    assert.deepEqual(result.polls, [])
    assert.deepEqual(result.writes, [])
  })

  test(mode + ' refusal ends pairing without falling back', async t => {
    const result = await direct(t, mode, { denied: true })
    assert.equal(result.outcome, 'denied')
    assert.deepEqual(result.polls, [2_000])
    assert.deepEqual(result.writes, [])
    assert.ok(!result.urls.some(url => url.endsWith('/finish')))
  })

  test(mode + ' late cancellation revokes the unusable grant instead of saving it', async t => {
    const result = await direct(t, mode, { finish: 410 })
    assert.equal(result.outcome, 'expired')
    assert.deepEqual(result.writes, [])
    assert.ok(result.urls.includes(mode === 'server' ? server + '/authenticate/logout' : portal + '/api/auth/oauth2/revoke'))
  })

  test(mode + ' storage failure revokes the grant and reports an error', async t => {
    const result = await direct(t, mode, { cannotSave: true })
    assert.equal(result.outcome, 'storage')
    assert.equal(result.writes.length, 1)
    assert.ok(result.urls.includes(mode === 'server' ? server + '/authenticate/logout' : portal + '/api/auth/oauth2/revoke'))
  })

  test(mode + ' grant rejected by whoami is revoked and never stored', async t => {
    const result = await direct(t, mode, { check: 403 })
    assert.equal(result.outcome, mode === 'portal' ? 'portal' : 'refused')
    assert.deepEqual(result.writes, [])
    assert.ok(!result.urls.some(url => url.endsWith('/finish')))
    assert.ok(result.urls.includes(mode === 'server' ? server + '/authenticate/logout' : portal + '/api/auth/oauth2/revoke'))
  })
}

test('a different Portal is refused before any grant request', async t => {
  const result = await direct(t, 'portal', { advertisedPortal: 'https://other.invalid' })
  assert.equal(result.outcome, 'portal')
  assert.deepEqual(result.urls, [server + '/authenticate/pair/join', server + '/authenticate/pair/cancel'])
})

test('a Portal token for another appliance is revoked before it can reach Scan', async t => {
  const result = await direct(t, 'portal', { wrongHub: true })
  assert.equal(result.outcome, 'portal')
  assert.deepEqual(result.writes, [])
  assert.ok(!result.urls.includes(server + '/authenticate/whoami'))
  assert.ok(result.urls.includes(portal + '/api/auth/oauth2/revoke'))
})
