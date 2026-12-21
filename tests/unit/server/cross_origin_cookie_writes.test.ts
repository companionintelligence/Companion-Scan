/**
 * A write that another origin makes in a signed-in browser, with the session cookie as its only credential, is refused.
 *
 * The cookie is SameSite=Lax. Every app on a Companion Hub is a subdomain of one parent domain that is not on the Public
 * Suffix List, so another Hub owner's app is the same site as this Scan. Its page could make the browser of a person
 * signed in here upload a scan as that person: a multipart or empty POST needs no CORS preflight. The browser says where
 * such a request came from in `Sec-Fetch-Site`. server/portal_auth.ts `refuseCrossOriginCookieWrites` refuses it on every
 * route. The first part checks the rule on a small app; the second spawns the real server/main.ts, where the
 * reproduced upload was stored as the victim's scan before.
 */
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { Hono } from 'hono'
import {
  refuseCrossOriginCookieWrites,
  requireScanSession,
  SESSION_COOKIE,
  signSession,
  type PortalAuthConfig,
} from '../../../server/portal_auth.ts'
import { emptyGlb } from './georef_server_support.ts'
import { companionSession, type Reply, SIGN_IN_ON, startServer, worldTokens } from './server_core_harness.ts'

const SECRET = 'cross-origin-cookie-writes-secret'
const EMAIL = 'owner@example.com'
const SIBLING = 'https://evil-x.companionintelligence.com'

function config(): PortalAuthConfig {
  return {
    enabled: true,
    issuerUrl: 'https://portal.example',
    clientId: 'ci-web-xr-scan',
    publicBaseUrl: 'https://scan.example',
    allowedEmails: [EMAIL],
    jwksUri: '',
    audience: ['ci-web-xr-scan'],
    sessionSecret: SECRET,
    sessionTtlSec: 3600,
  }
}

/** Shaped like main.ts: the refusal on every route, then the session guard on a data route. One route has no guard. */
function app(): Hono {
  const app = new Hono()
  app.use(refuseCrossOriginCookieWrites())
  const guard = requireScanSession(config())
  app.use('/upload-scan', guard)
  app.use('/scans/*', guard)
  app.post('/upload-scan', (c) => c.json({ stored: true }))
  app.get('/scans/:name', (c) => c.json({ name: c.req.param('name') }))
  app.on(['PUT', 'PATCH', 'DELETE'], '/scans/:name', (c) => c.json({ changed: c.req.param('name') }))
  // A route that reads no session of its own, as a world's routes do on an open install.
  app.post('/worlds/:slug/jobs', (c) => c.json({ queued: c.req.param('slug') }, 202))
  return app
}

async function cookieHeader(): Promise<string> {
  const token = await signSession({ sub: 'user-1', email: EMAIL, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET)
  return `${SESSION_COOKIE}=${token}`
}

function scanForm(): FormData {
  const form = new FormData()
  form.append('file', new Blob([emptyGlb()], { type: 'model/gltf-binary' }), 'planted.glb')
  return form
}

test('a multipart POST from a sibling origin, carried by the session cookie, is refused with 403', async () => {
  const cookie = await cookieHeader()
  for (const site of ['same-site', 'cross-site', 'Same-Site', 'something-new']) {
    const res = await app().request('/upload-scan', {
      method: 'POST',
      headers: { cookie, 'sec-fetch-site': site, origin: SIBLING },
      body: scanForm(),
    })
    assert.equal(res.status, 403, `Sec-Fetch-Site: ${site}`)
    assert.equal((await res.json() as { code?: string }).code, 'cross-origin-write', `Sec-Fetch-Site: ${site}`)
  }
})

test('every method that can change something is refused the same way, on a route with no guard of its own too', async () => {
  const cookie = await cookieHeader()
  const headers = { cookie, 'sec-fetch-site': 'same-site' }
  for (const method of ['PUT', 'PATCH', 'DELETE']) {
    assert.equal((await app().request('/scans/a.glb', { method, headers })).status, 403, method)
  }
  assert.equal((await app().request('/worlds/default/jobs', { method: 'POST', headers })).status, 403, 'an empty POST to a world route')
})

test('the Scan\'s own page and a request a person started still write with the cookie', async () => {
  const cookie = await cookieHeader()
  for (const site of ['same-origin', 'none']) {
    const res = await app().request('/upload-scan', { method: 'POST', headers: { cookie, 'sec-fetch-site': site }, body: scanForm() })
    assert.equal(res.status, 200, `Sec-Fetch-Site: ${site}`)
  }
})

test('a request with its own Bearer credential is not refused, wherever it came from', async () => {
  const cookie = await cookieHeader()
  const bearer = await signSession({ sub: 'user-1', email: EMAIL, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET)
  const res = await app().request('/upload-scan', {
    method: 'POST',
    headers: { cookie, authorization: `Bearer ${bearer}`, 'sec-fetch-site': 'cross-site', origin: 'capacitor://localhost' },
    body: scanForm(),
  })
  assert.equal(res.status, 200)
})

test('an Authorization a browser can add by itself (Basic) and a world token in the URL do not stand in for a Bearer', async () => {
  const cookie = await cookieHeader()
  const headers = { cookie, 'sec-fetch-site': 'same-site' }
  const basic = await app().request('/upload-scan', { method: 'POST', headers: { ...headers, authorization: 'Basic dXNlcjpwYXNz' }, body: scanForm() })
  assert.equal(basic.status, 403, 'Basic')
  const empty = await app().request('/upload-scan', { method: 'POST', headers: { ...headers, authorization: 'Bearer ' }, body: scanForm() })
  assert.equal(empty.status, 403, 'an empty Bearer')
  const query = await app().request('/worlds/default/jobs?token=any-link-token', { method: 'POST', headers })
  assert.equal(query.status, 403, '?token=')
})

test('a request with no Sec-Fetch-Site (an app\'s native HTTP, a script) is not refused', async () => {
  const res = await app().request('/upload-scan', { method: 'POST', headers: { cookie: await cookieHeader(), origin: SIBLING }, body: scanForm() })
  assert.equal(res.status, 200)
})

test('a cross-origin write with no session cookie is left to the guards: a phone pairing with credentials omitted', async () => {
  const headers = { 'sec-fetch-site': 'cross-site' }
  assert.equal((await app().request('/worlds/default/jobs', { method: 'POST', headers })).status, 202, 'no guard: the route answers')
  assert.equal((await app().request('/upload-scan', { method: 'POST', headers, body: scanForm() })).status, 401, 'the guard answers')
  const blank = await app().request('/upload-scan', { method: 'POST', headers: { ...headers, cookie: `${SESSION_COOKIE}=` }, body: scanForm() })
  assert.equal(blank.status, 401, 'a cleared cookie is no cookie')
})

test('a GET from a sibling origin with the cookie is not refused: a Lax cookie rides a link but a read changes nothing', async () => {
  const res = await app().request('/scans/a.glb', { headers: { cookie: await cookieHeader(), 'sec-fetch-site': 'same-site' } })
  assert.equal(res.status, 200)
})

// ── The real server ──────────────────────────────────────────────────────────

async function storedScans(scansDir: string): Promise<string[]> {
  return (await fs.readdir(scansDir)).filter((name) => name.endsWith('.glb')).sort()
}

test('server/main.ts: the reproduced cross-origin upload stores nothing while the Scan\'s own writes still work', async (t) => {
  const server = await startServer(SIGN_IN_ON)
  t.after(() => server.stop())
  const session = await companionSession()
  const cookie = `${SESSION_COOKIE}=${session}`
  const upload = (headers: Record<string, string>, bearer?: string) =>
    server.request('POST', '/upload-scan', { cookie, bearer, headers, body: scanForm() })

  // First, on a server that holds no scan yet, so no job of an earlier upload can be writing one meanwhile.
  await t.test('a multipart POST /upload-scan from a sibling Hub app is refused and stores no scan', async () => {
    assert.deepEqual(await storedScans(server.scansDir), [])
    const res = await upload({ 'Sec-Fetch-Site': 'same-site', Origin: SIBLING })
    assert.equal(res.status, 403, res.text)
    assert.equal(res.json<{ code?: string }>().code, 'cross-origin-write')
    assert.deepEqual(await storedScans(server.scansDir), [])
  })

  const assertStored = async (res: Reply, what: string) => {
    assert.equal(res.status, 200, `${what}: ${res.text}`)
    const { filename } = res.json<{ filename: string }>()
    assert.ok((await storedScans(server.scansDir)).includes(filename), `${what}: ${filename} is stored`)
  }

  await t.test('the same upload from the Scan\'s own page is stored', async () => {
    await assertStored(await upload({ 'Sec-Fetch-Site': 'same-origin' }), 'same-origin')
  })

  await t.test('an app\'s upload with its Bearer session is stored, from another origin too', async () => {
    await assertStored(await upload({ 'Sec-Fetch-Site': 'cross-site', Origin: 'capacitor://localhost' }, session), 'Bearer')
  })

  await t.test('an upload with no Sec-Fetch-Site is stored', async () => {
    await assertStored(await upload({}), 'no Sec-Fetch-Site')
  })

  await t.test('a GET with the cookie from a sibling origin still reads', async () => {
    assert.equal((await server.get('/scans', { cookie, headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 200)
  })

  await t.test('a world route, which reads the cookie as the owner\'s account: an empty POST cannot revoke a share link', async () => {
    assert.equal((await server.get('/worlds/default', { bearer: session })).status, 200)
    const world = JSON.parse(await fs.readFile(`${server.worldsDir}/default.json`, 'utf8')) as {
      members: Array<{ memberId: string; role: string; revokedAt?: string }>
    }
    const viewer = world.members.find((member) => member.role === 'viewer')
    assert.ok(viewer, 'the default world has a viewer link')
    const path = `/worlds/default/members/${encodeURIComponent(viewer.memberId)}/revoke`
    const refused = await server.request('POST', path, { cookie, headers: { 'Sec-Fetch-Site': 'same-site', Origin: SIBLING } })
    assert.equal(refused.status, 403, refused.text)
    assert.ok((await worldTokens(server, 'default'))['viewer'], 'the viewer link is still there')
    const after = JSON.parse(await fs.readFile(`${server.worldsDir}/default.json`, 'utf8')) as typeof world
    assert.equal(after.members.find((member) => member.memberId === viewer.memberId)?.revokedAt, undefined, 'and not revoked')
  })

  await t.test('sign-out from a sibling origin is refused and the session still works', async () => {
    const res = await server.request('POST', '/authenticate/logout', { cookie, headers: { 'Sec-Fetch-Site': 'same-site', Origin: SIBLING } })
    assert.equal(res.status, 403, res.text)
    assert.equal((await server.get('/scans', { cookie })).status, 200)
  })
})
