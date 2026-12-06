/**
 * scan_session_guard.test.ts — the Scan's API refuses a request without an allowlisted Companion
 * session, which comes as the browser cookie or a Bearer token. A `token` query parameter carries a
 * URL token, for one path and one use, never the session (A-03). Public routes stay open. Runs with
 * the rest of the unit suite: npm run test:server
 */
import { Hono } from 'hono'
import {
  configFromEnv,
  requireScanSession,
  SESSION_COOKIE,
  signSession,
  signUrlToken,
  URL_TOKEN_TTL_SEC,
  urlTokenCovers,
  urlTokenPath,
  type PortalAuthConfig,
  type UrlTokenUse,
} from '../../../server/portal_auth.ts'
import { forgetSessionRevocations, revokeSession } from '../../../server/session_revocations.ts'
import { test } from 'node:test'

const SECRET = 'test-session-secret'
const ALLOWED = 'demo-1@lifescope.io'

function assertEquals<T>(a: T, b: T, msg?: string) {
  if (a !== b) throw new Error(`${msg ?? 'assertEquals'}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`)
}

function config(): PortalAuthConfig {
  return {
    enabled: true,
    issuerUrl: 'https://portal.example',
    clientId: 'ci-web-xr-scan',
    publicBaseUrl: 'https://scan.example',
    allowedEmails: [ALLOWED],
    jwksUri: '',
    audience: ['ci-web-xr-scan'],
    sessionSecret: SECRET,
    sessionTtlSec: 3600,
  }
}

/** A tiny app shaped like the real one: the guard sits in front of a data route and a public route. */
function appWithGuard(cfg: PortalAuthConfig): Hono {
  const app = new Hono()
  const guard = requireScanSession(cfg)
  app.use('/scans', guard)
  app.use('/scans/*', guard)
  app.use('/events', guard)
  app.get('/scans', (c) => c.json({ scans: [] }))
  app.get('/scans/:name', (c) => c.json({ name: c.req.param('name') }))
  app.delete('/scans/:name', (c) => c.json({ deleted: c.req.param('name') }))
  // The socket route answers the upgrade GET; a test can only see that the guard let it through.
  app.get('/events', (c) => c.text('upgrade'))
  app.get('/health', (c) => c.json({ status: 'ok' }))
  return app
}

async function sessionFor(email: string, exp = Math.floor(Date.now() / 1000) + 3600): Promise<string> {
  return await signSession({ sub: 'user-1', email, exp }, SECRET)
}

test('no session: a data route answers 401', async () => {
  const res = await appWithGuard(config()).request('/scans')
  assertEquals(res.status, 401, 'status')
})

test('no session: a nested data path is guarded too', async () => {
  const res = await appWithGuard(config()).request('/scans/shot-1.json')
  assertEquals(res.status, 401, 'status')
})

test('a session cookie for an allowlisted account reaches the route', async () => {
  const token = await sessionFor(ALLOWED)
  const res = await appWithGuard(config()).request('/scans', {
    headers: { cookie: `${SESSION_COOKIE}=${token}` },
  })
  assertEquals(res.status, 200, 'status')
})

test('a Bearer token for an allowlisted account reaches the route (the app)', async () => {
  const token = await sessionFor(ALLOWED)
  const res = await appWithGuard(config()).request('/scans', {
    headers: { authorization: `Bearer ${token}` },
  })
  assertEquals(res.status, 200, 'status')
})

test('a session in the token query parameter is refused: a URL carries a URL token, never the session (A-03)', async () => {
  const token = await sessionFor(ALLOWED)
  assertEquals((await appWithGuard(config()).request(`/scans?token=${token}`)).status, 401, 'a GET')
  const socket = await appWithGuard(config()).request(`/events?token=${token}`, { headers: { upgrade: 'websocket' } })
  assertEquals(socket.status, 401, 'a socket')
})

test('a session for an account off the allowlist is refused', async () => {
  const token = await sessionFor('someone-else@example.com')
  const res = await appWithGuard(config()).request('/scans', {
    headers: { authorization: `Bearer ${token}` },
  })
  assertEquals(res.status, 401, 'status')
})

test('an expired session is refused', async () => {
  const token = await sessionFor(ALLOWED, Math.floor(Date.now() / 1000) - 60)
  const res = await appWithGuard(config()).request('/scans', {
    headers: { authorization: `Bearer ${token}` },
  })
  assertEquals(res.status, 401, 'status')
})

test('a tampered session is refused', async () => {
  const token = await sessionFor(ALLOWED)
  const forged = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA')
  const res = await appWithGuard(config()).request('/scans', {
    headers: { authorization: `Bearer ${forged}` },
  })
  assertEquals(res.status, 401, 'status')
})

test('a token that is not a Companion session is refused', async () => {
  const res = await appWithGuard(config()).request('/scans', {
    headers: { authorization: 'Bearer not-a-session' },
  })
  assertEquals(res.status, 401, 'status')
})

test('the public health route needs no session', async () => {
  const res = await appWithGuard(config()).request('/health')
  assertEquals(res.status, 200, 'status')
})

test('configs built without SESSION_SECRET in one process share a key, so sign-in and the guard agree', async () => {
  const env = (k: string) => (k === 'PORTAL_OIDC_ALLOWED_EMAILS' ? ALLOWED : undefined)
  const signing = configFromEnv(env)
  const guarding = configFromEnv(env)
  const token = await signSession({ sub: 'user-1', email: ALLOWED, exp: Math.floor(Date.now() / 1000) + 3600 }, signing.sessionSecret)
  const res = await appWithGuard(guarding).request('/scans', {
    headers: { authorization: `Bearer ${token}` },
  })
  assertEquals(res.status, 200, 'status')
})

// ── URL tokens (A-03) ──────────────────────────────────────────────────────────────────────────

/** A URL token for `path` and `use`, made from a session of `email`, as POST /authenticate/url-token makes one. */
async function urlTokenFor(path: string, use: UrlTokenUse, email = ALLOWED, exp = Math.floor(Date.now() / 1000) + URL_TOKEN_TTL_SEC): Promise<string> {
  return await signUrlToken({ typ: 'url', sub: 'user-1', email, path, use, exp }, SECRET)
}

/** A socket's opening GET, as a browser sends it. */
const UPGRADE = { headers: { upgrade: 'websocket', connection: 'Upgrade' } }

test('a URL token reaches the path it was made for and the paths below it, and no other', async () => {
  const app = appWithGuard(config())
  const token = await urlTokenFor('/scans/shot-1.json', 'get')
  assertEquals((await app.request(`/scans/shot-1.json?token=${token}`)).status, 200, 'its own path')
  assertEquals((await app.request(`/scans/shot-2.json?token=${token}`)).status, 401, 'a sibling')
  assertEquals((await app.request(`/scans?token=${token}`)).status, 401, 'the folder above')
  const folder = await urlTokenFor('/scans', 'get')
  assertEquals((await app.request(`/scans?token=${folder}`)).status, 200, 'a folder token, on the folder')
  assertEquals((await app.request(`/scans/shot-1.json?token=${folder}`)).status, 200, 'and below it')
  const prefix = await urlTokenFor('/scan', 'get')
  assertEquals((await app.request(`/scans?token=${prefix}`)).status, 401, 'a scope covers whole segments, not the start of a name')
})

test("a URL token whose path ends in '.' opens every file of that name, so one token opens a scan's files", async () => {
  const app = appWithGuard(config())
  const token = await urlTokenFor('/scans/shot-1.', 'get')
  for (const name of ['shot-1.las', 'shot-1.json', 'shot-1.floorplan.dxf']) {
    assertEquals((await app.request(`/scans/${name}?token=${token}`)).status, 200, name)
  }
  assertEquals((await app.request(`/scans/shot-10.las?token=${token}`)).status, 401, 'another scan')
  assertEquals((await app.request(`/scans/shot-1.las/../shot-2.las?token=${token}`)).status, 401, 'a dot segment is resolved first')
})

test('a URL token is for one use: a GET token opens no socket, a socket token serves no GET, and neither writes', async () => {
  const app = appWithGuard(config())
  const get = await urlTokenFor('/events', 'get')
  const socket = await urlTokenFor('/events', 'socket')
  assertEquals((await app.request(`/events?token=${socket}`, UPGRADE)).status, 200, 'a socket token opens the socket')
  assertEquals((await app.request(`/events?token=${get}`, UPGRADE)).status, 401, 'a GET token does not')
  assertEquals((await app.request(`/events?token=${socket}`)).status, 401, 'a socket token is not a GET')
  const scan = await urlTokenFor('/scans/shot-1.json', 'get')
  assertEquals((await app.request(`/scans/shot-1.json?token=${scan}`, { method: 'HEAD' })).status, 200, 'a HEAD is a GET')
  assertEquals((await app.request(`/scans/shot-1.json?token=${scan}`, { method: 'DELETE' })).status, 401, 'a DELETE is neither')
})

test('a URL token past its minutes, or of an account since taken off the allowlist, is refused', async () => {
  const app = appWithGuard(config())
  const expired = await urlTokenFor('/scans', 'get', ALLOWED, Math.floor(Date.now() / 1000) - 1)
  assertEquals((await app.request(`/scans?token=${expired}`)).status, 401, 'expired')
  const removed = await urlTokenFor('/scans', 'get', 'someone-else@example.com')
  assertEquals((await app.request(`/scans?token=${removed}`)).status, 401, 'off the allowlist')
})

test('a URL token is never a session, and a session is never a URL token', async () => {
  const app = appWithGuard(config())
  const token = await urlTokenFor('/scans', 'get')
  assertEquals((await app.request('/scans', { headers: { authorization: `Bearer ${token}` } })).status, 401, 'as Bearer')
  assertEquals((await app.request('/scans', { headers: { cookie: `${SESSION_COOKIE}=${token}` } })).status, 401, 'as the cookie')
  // The claims of a URL token, signed with the session key: the URL token key is derived from it, never the same.
  const withSessionKey = await signSession({ typ: 'url', sub: 'user-1', email: ALLOWED, path: '/scans', use: 'get', exp: Math.floor(Date.now() / 1000) + 60 } as never, SECRET)
  assertEquals((await app.request(`/scans?token=${withSessionKey}`)).status, 401, 'signed with the session key')
  const otherKey = await signUrlToken({ typ: 'url', sub: 'user-1', email: ALLOWED, path: '/scans', use: 'get', exp: Math.floor(Date.now() / 1000) + 60 }, 'another-secret')
  assertEquals((await app.request(`/scans?token=${otherKey}`)).status, 401, "another server's key")
})

test('urlTokenPath: a server path as a URL carries it, normalised, with no query, fragment or sign-in route', () => {
  for (const ok of ['/scans/shot-1.', '/scans/a%20b.json', '/events', '/sessions/sess-1/', '/rtc-signal']) {
    assertEquals(urlTokenPath(ok), ok, ok)
  }
  for (const bad of [
    undefined, '', '/', 'scans', '//evil.example/x', '/scans?x=1', '/scans#f', '/scans\\x', '/scans/a b', '/scans/\tx',
    '/scans/../worlds', '/scans/./x', '/scans/%2e%2e/worlds', '/authenticate/whoami', '/authenticate', `/${'a'.repeat(512)}`,
  ]) {
    assertEquals(urlTokenPath(bad), null, String(bad))
  }
})

test('urlTokenCovers: the path itself, whole segments below it, and names after a trailing dot or slash', () => {
  assertEquals(urlTokenCovers('/scans/a.', '/scans/a.las'), true)
  assertEquals(urlTokenCovers('/scans/a.', '/scans/ab.las'), false)
  assertEquals(urlTokenCovers('/scans/', '/scans/anything'), true)
  assertEquals(urlTokenCovers('/events', '/events'), true)
  assertEquals(urlTokenCovers('/events', '/events/x'), true)
  assertEquals(urlTokenCovers('/events', '/eventsx'), false)
  assertEquals(urlTokenCovers('/events', '/event'), false)
})

// ── Signing out, and URL tokens made from a Portal device token ──────────────────────────────────

test('a session signed out on this server is refused, and so is a URL token made from it; another session is not', async () => {
  try {
    const exp = Math.floor(Date.now() / 1000) + 3600
    const device = await signSession({ sub: 'user-1', email: ALLOWED, exp, sid: 'sid-device' }, SECRET)
    const browser = await signSession({ sub: 'user-1', email: ALLOWED, exp, sid: 'sid-browser' }, SECRET)
    const urlToken = await signUrlToken({ typ: 'url', sub: 'user-1', email: ALLOWED, path: '/scans', use: 'get', exp: exp - 3000, sid: 'sid-device' }, SECRET)
    const app = appWithGuard(config())
    assertEquals((await app.request(`/scans?token=${urlToken}`)).status, 200, 'the URL token, before')
    await revokeSession('sid-device', exp)
    assertEquals((await app.request('/scans', { headers: { authorization: `Bearer ${device}` } })).status, 401, 'the signed-out session')
    assertEquals((await app.request(`/scans?token=${urlToken}`)).status, 401, 'a URL token made from it')
    assertEquals((await app.request('/scans', { headers: { authorization: `Bearer ${browser}` } })).status, 200, 'another session')
  } finally {
    forgetSessionRevocations()
  }
})

test('a URL token made from a Portal device token needs its account allowlisted, and opens only while the server takes Portal tokens', async () => {
  const takes = { ...config(), applianceAudience: 'urn:ci:device:hub-1' }
  const exp = Math.floor(Date.now() / 1000) + URL_TOKEN_TTL_SEC
  const fromDevice = await signUrlToken({ typ: 'url', sub: 'portal-user-1', email: ALLOWED, path: '/scans', use: 'get', exp, via: 'portal-device' }, SECRET)
  assertEquals((await appWithGuard(takes).request(`/scans?token=${fromDevice}`)).status, 200, 'allowlisted, Portal tokens taken')
  assertEquals((await appWithGuard({ ...takes, applianceAudience: null }).request(`/scans?token=${fromDevice}`)).status, 401, 'no appliance')
  assertEquals((await appWithGuard({ ...takes, allowedEmails: [] }).request(`/scans?token=${fromDevice}`)).status, 401,
    'an empty allowlist admits nobody, a Portal token as any other (fail-closed)')
})
