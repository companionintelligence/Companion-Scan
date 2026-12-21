/**
 * A write that another origin makes in a signed-in browser, with the session cookie as its only credential, is refused.
 *
 * The cookie is SameSite=Lax. Every app on a Companion Hub is a subdomain of one parent domain that is not on the Public
 * Suffix List, so another Hub owner's app is the same site as this Scan. Its page could make the browser of a person
 * signed in here upload a scan as that person: a multipart or empty POST needs no CORS preflight. The browser says where
 * such a request came from in `Sec-Fetch-Site`, over https and to localhost. To a plain http address (an app opened on a
 * Hub's LAN port) it sends only Origin. server/portal_auth.ts `refuseCrossOriginCookieWrites` refuses such a write on
 * every route, by the one header or the other. The first part checks the rule on a small app; the second spawns the real
 * server/main.ts, where the reproduced upload was stored as the victim's scan before. The plain-http page behind Vite's
 * proxy is in sign_in_vite_server.test.ts.
 */
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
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
/** Two apps opened on a Hub's LAN address over plain http: the Scan and another app on another port. */
const OWN_HTTP = 'http://scan.hub.test:18573'
const SIBLING_HTTP = 'http://evil.hub.test:18999'
/** The Scan's public address (APP_BASE_URL), which its CORS layer admits. */
const PUBLIC = 'https://scan.hub.example'
/** ALLOWED_ORIGIN_PREFIX for the spawned server, over plain http and with no port: the CORS layer admits every port of it. */
const HTTP_PREFIX = 'http://scan.test'
/** Another app on the LAN, on its own port: with ALLOW_DEV_ORIGINS=1 the CORS layer admits it. */
const LAN_SIBLING = 'http://192.168.1.50:18999'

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

/**
 * Shaped like main.ts: the refusal on every route, then the session guard on a data route. One route has no guard. The
 * Scan's own origins stand in for what main.ts answers with (the origin the request reached and the CORS allowlist).
 */
function app(): Hono {
  const app = new Hono()
  app.use(refuseCrossOriginCookieWrites((origin) => origin === OWN_HTTP || origin === PUBLIC))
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

test('a same-site write with the cookie is refused whatever Bearer comes with it: the session lookup reads the cookie first', async () => {
  // An origin the CORS layer admits (another port of the tailnet host) passes the preflight for Authorization, so it
  // could send any value there. The guard would then read the cookie, not the header, as the person. Only `cross-site`,
  // an app's page, where the Lax cookie never rides, lets a Bearer through.
  const cookie = await cookieHeader()
  const bearer = await signSession({ sub: 'user-1', email: EMAIL, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET)
  for (const site of ['same-site', 'something-new']) {
    for (const authorization of ['Bearer junk', `Bearer ${bearer}`]) {
      const res = await app().request('/upload-scan', {
        method: 'POST',
        headers: { cookie, authorization, 'sec-fetch-site': site, origin: 'https://scan.hub.example:8443' },
        body: scanForm(),
      })
      assert.equal(res.status, 403, `${site}, ${authorization}`)
      assert.equal((await res.json() as { code?: string }).code, 'cross-origin-write', `${site}, ${authorization}`)
    }
  }
})

test('with no Sec-Fetch-Site (a plain http page), a write with the cookie and another origin\'s Origin is refused', async () => {
  const cookie = await cookieHeader()
  for (const origin of [SIBLING_HTTP, SIBLING, 'http://scan.hub.test:18574', 'not an origin']) {
    const res = await app().request('/upload-scan', { method: 'POST', headers: { cookie, origin }, body: scanForm() })
    assert.equal(res.status, 403, `Origin: ${origin}`)
    assert.equal((await res.json() as { code?: string }).code, 'cross-origin-write', `Origin: ${origin}`)
  }
})

test('with no Sec-Fetch-Site, Origin: null with the cookie is refused (a sandboxed frame, a redirect from elsewhere)', async () => {
  const res = await app().request('/upload-scan', { method: 'POST', headers: { cookie: await cookieHeader(), origin: 'null' }, body: scanForm() })
  assert.equal(res.status, 403)
})

test('with no Sec-Fetch-Site, the Scan\'s own Origin and its public origin still write with the cookie', async () => {
  const cookie = await cookieHeader()
  for (const origin of [OWN_HTTP, PUBLIC]) {
    const res = await app().request('/upload-scan', { method: 'POST', headers: { cookie, origin }, body: scanForm() })
    assert.equal(res.status, 200, `Origin: ${origin}`)
  }
})

test('with neither Sec-Fetch-Site nor Origin (a script, the 4D service), a write with the cookie is not refused', async () => {
  const res = await app().request('/upload-scan', { method: 'POST', headers: { cookie: await cookieHeader() }, body: scanForm() })
  assert.equal(res.status, 200)
})

test('Sec-Fetch-Site decides when it is there: a same-origin write passes whatever Origin says (a tunnel rewrites Host)', async () => {
  const headers = { cookie: await cookieHeader(), 'sec-fetch-site': 'same-origin', origin: 'https://scan-x.companionintelligence.com' }
  assert.equal((await app().request('/upload-scan', { method: 'POST', headers, body: scanForm() })).status, 200)
})

test('with no Sec-Fetch-Site, a Bearer does not get a cookie write from another origin in, while the Scan\'s own page needs none', async () => {
  // A plain http page the CORS layer admits (with ALLOW_DEV_ORIGINS=1, any private-network address) passes the preflight
  // for Authorization and could send any value there, while the guard reads the cookie first.
  const cookie = await cookieHeader()
  const bearer = await signSession({ sub: 'user-1', email: EMAIL, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET)
  for (const authorization of ['Bearer junk', `Bearer ${bearer}`]) {
    const sibling = await app().request('/upload-scan', { method: 'POST', headers: { cookie, authorization, origin: SIBLING_HTTP }, body: scanForm() })
    assert.equal(sibling.status, 403, `another origin, ${authorization}`)
    const own = await app().request('/upload-scan', { method: 'POST', headers: { cookie, authorization, origin: OWN_HTTP }, body: scanForm() })
    assert.equal(own.status, 200, `the Scan's own origin, ${authorization}`)
  }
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

/**
 * The routes main.ts registers before the refusal, by the text of its source up to that line: the route methods and
 * `app.route()` on `app`, and the `register...(app, ...)` helpers that add routes of their own.
 */
function routesBeforeRefusal(main: string): string[] | null {
  const installed = main.indexOf('app.use(refuseCrossOriginCookieWrites(')
  if (installed < 0) return null
  const before = main.slice(0, installed)
  return [...before.matchAll(/^[ \t]*(?:app\.(?:get|post|put|patch|delete|all|on|route|mount)\(|register\w+\(\s*app\b).*$/gm)]
    .map((match) => match[0].trim())
}

test('server/main.ts installs the refusal before it registers any route, so it runs ahead of every handler', async () => {
  // Hono runs handlers and middleware in the order they are added. A route registered above the refusal would answer
  // first, and a cookie write to it from another origin would get through.
  const main = await fs.readFile(new URL('../../../server/main.ts', import.meta.url), 'utf8')
  assert.deepEqual(routesBeforeRefusal(main), [])
  // The check reads what it is meant to: a route moved above the line is found.
  const moved = main.replace('app.use(refuseCrossOriginCookieWrites(', "app.post('/upload-scan', handler)\napp.use(refuseCrossOriginCookieWrites(")
  assert.deepEqual(routesBeforeRefusal(moved), ["app.post('/upload-scan', handler)"])
})

// ── The real server ──────────────────────────────────────────────────────────

async function storedScans(scansDir: string): Promise<string[]> {
  return (await fs.readdir(scansDir)).filter((name) => name.endsWith('.glb')).sort()
}

/**
 * A POST straight to the server with the Host header given, which fetch does not let a caller set: a browser on plain
 * http names the host it opened. The server reads its own origin from that.
 */
async function postWithHost(port: number, path: string, headers: Record<string, string>, form: FormData): Promise<Reply> {
  const encoded = new Request('http://form.invalid/', { method: 'POST', body: form })
  const body = Buffer.from(await encoded.arrayBuffer())
  return await new Promise((done, fail) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path,
      headers: { ...headers, 'Content-Type': encoded.headers.get('content-type') ?? '', 'Content-Length': String(body.length) },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        const bytes = new Uint8Array(Buffer.concat(chunks))
        const text = new TextDecoder().decode(bytes)
        done({ status: res.statusCode ?? 0, headers: new Headers(), body: bytes, text, json: <T>() => JSON.parse(text) as T })
      })
    })
    req.on('error', fail)
    req.end(body)
  })
}

test('server/main.ts: the reproduced cross-origin upload stores nothing while the Scan\'s own writes still work', async (t) => {
  // ALLOW_DEV_ORIGINS=1 as the README's quick setup has it, with an http prefix: the CORS layer then admits other apps
  // on the LAN, which must still not count as this Scan's page.
  const server = await startServer({ ...SIGN_IN_ON, APP_BASE_URL: PUBLIC, ALLOW_DEV_ORIGINS: '1', ALLOWED_ORIGIN_PREFIX: HTTP_PREFIX })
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
    // A Bearer value of its own does not get it in: the session guard would read the cookie first.
    const junk = await upload({ 'Sec-Fetch-Site': 'same-site', Origin: SIBLING }, 'not-a-session')
    assert.equal(junk.status, 403, junk.text)
    assert.deepEqual(await storedScans(server.scansDir), [])
  })

  await t.test('the same upload from a plain http page, which sends Origin and no Fetch Metadata, is refused too', async () => {
    for (const origin of [SIBLING_HTTP, 'null']) {
      const res = await upload({ Origin: origin })
      assert.equal(res.status, 403, `Origin: ${origin}: ${res.text}`)
      assert.equal(res.json<{ code?: string }>().code, 'cross-origin-write')
    }
    assert.deepEqual(await storedScans(server.scansDir), [])
  })

  await t.test('another app on the LAN that the CORS layer admits is refused on plain http, with a junk Bearer too', async () => {
    // Every private-network address on any port (ALLOW_DEV_ORIGINS=1) plus every port of the prefix's host.
    for (const origin of [LAN_SIBLING, `http://127.0.0.1:${server.port + 1}`, `${HTTP_PREFIX}:18999`]) {
      for (const bearer of [undefined, 'not-a-session']) {
        const res = await upload({ Origin: origin }, bearer)
        assert.equal(res.status, 403, `Origin: ${origin}, Bearer: ${bearer ?? 'none'}: ${res.text}`)
        assert.equal(res.json<{ code?: string }>().code, 'cross-origin-write')
      }
    }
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

  await t.test('an upload with neither Sec-Fetch-Site nor Origin is stored', async () => {
    await assertStored(await upload({}), 'no Sec-Fetch-Site, no Origin')
  })

  await t.test('a plain http page whose Origin is the address it reached (Host) uploads with the cookie', async () => {
    await assertStored(await upload({ Origin: `http://127.0.0.1:${server.port}` }), 'Origin = Host')
    // A host name, then the default port: Origin leaves it out and a Host header may name it.
    const lan = `192.168.1.50:${server.port}`
    for (const [host, origin] of [['scan.test', 'http://scan.test'], ['scan.test:80', 'http://scan.test'], ['scan.test', 'http://scan.test:80'], [lan, `http://${lan}`]]) {
      await assertStored(await postWithHost(server.port, '/upload-scan', { Host: host, Origin: origin, Cookie: cookie }, scanForm()), `Host ${host}, Origin ${origin}`)
    }
    const other = await postWithHost(server.port, '/upload-scan', { Host: 'scan.test', Origin: 'http://scan.test:8080', Cookie: cookie }, scanForm())
    assert.equal(other.status, 403, 'another port of the same name is another origin')
  })

  await t.test('an older browser over the tunnel, with no Fetch Metadata: the public origin (APP_BASE_URL) uploads', async () => {
    await assertStored(await upload({ Origin: PUBLIC }), 'Origin = APP_BASE_URL')
  })

  await t.test('a page at ALLOWED_ORIGIN_PREFIX itself, through a proxy that names another Host, uploads', async () => {
    await assertStored(await upload({ Origin: HTTP_PREFIX }), 'Origin = ALLOWED_ORIGIN_PREFIX')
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
