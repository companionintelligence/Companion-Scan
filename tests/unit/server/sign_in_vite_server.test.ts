/**
 * C-02 of the 2026-12-02 iOS review, end to end: the real API server (server_core_harness.ts) with sign-in on and
 * APP_BASE_URL unset, behind the real Vite from the repo's vite.config.ts, on a free port, as `vite` (npm start) and as
 * `vite preview` (the cscan-web unit). A stand-in CI-Portal on a loopback port answers discovery, the token exchange and
 * userinfo, so nothing leaves the machine.
 *
 * The phone is a request to Vite over HTTPS for the host the API knows as its tailnet name (scan.test, the harness's
 * TAILSCALE_HOSTNAME), on Vite's port, from ::1, so it is told apart from Vite's own connection to the API, which comes
 * from 127.0.0.1. Through Vite, the device sign-in address, the OIDC redirect_uri and the share links are that HTTPS
 * page origin, the cookies are Secure, and the approval page names the phone's address. X-Forwarded-* headers the phone
 * sends itself change none of it: Vite drops them before it writes its own. Nor does a copy of the header Vite moves its
 * X-Forwarded-For into (CALLER_FORWARDED_FOR), which Vite keeps apart in one the API never reads for an address. From
 * ::1 the phone also stands in for a tunnel or a relay on this machine in front of Vite, whose client chooses neither its
 * budget nor the address the page names.
 *
 * With sign-in off and SCAN_REQUIRE_AUTH=public, the same proxy is how a tunnel on this machine (Tailscale Funnel, ngrok,
 * Caddy) reaches Vite: the gate refuses the internet client it names and a request Funnel marks. A machine on the LAN is
 * stood in for by this machine's own non-loopback IPv4 address, as forwarded_server.test.ts does: such a caller is the
 * address Vite saw. What it writes in X-Forwarded-For or X-Real-IP is read only to refuse. So is the list the desktop
 * app's phone server in front of Vite moves its own caller's X-Forwarded-For into, on this machine or on one listed in
 * HUB_TRUSTED_PROXY_CIDRS.
 *
 *   node --test tests/unit/server/sign_in_vite_server.test.ts
 */
import { after, before, test, type TestContext } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request } from 'node:https'
import { type AddressInfo, createServer as createNetServer } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, loadConfigFromFile, preview, type InlineConfig } from 'vite'
import { CALLER_FORWARDED_FOR } from '../../../server/forwarded.ts'
import { isPrivateAddress, PUBLIC_REFUSAL } from '../../../server/public_gate.ts'
import { assert, assertEquals, assertMatch } from './assert.ts'
import { emptyGlb } from './georef_server_support.ts'
import { serveFetch, type TestServer } from './http_server.ts'
import { SESSION_COOKIE } from '../../../server/portal_auth.ts'
import { companionSession, defaultWorldTokens, type RunningServer, SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
/** The header Vite keeps a moved list its own caller sent in (forwarded.ts RELAYED_FORWARDED_FOR), spelled out as Vite spells it. */
const RELAYED = 'x-scan-relayed-forwarded-for'
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'sign-in-vite-')))
/** The API's tailnet name in the harness, which the phone opens Vite by. */
const PAGE_HOST = 'scan.test'
/** What a phone could send to pass for another host, another address, or plain HTTP. */
const FORGED = {
  'X-Forwarded-Host': 'localhost:9',
  'X-Forwarded-For': '203.0.113.9',
  [CALLER_FORWARDED_FOR]: '198.51.100.4',
  [RELAYED]: '198.51.100.5',
  'X-Forwarded-Proto': 'http',
  Forwarded: 'for=203.0.113.9;proto=http',
}

let portal: TestServer
let api: RunningServer
/** The redirect_uri of each token exchange the stand-in Portal saw. */
const exchanged: string[] = []

before(async () => {
  portal = await serveFetch(async (req) => {
    const url = new URL(req.url)
    if (url.pathname === '/api/auth/.well-known/openid-configuration') {
      return Response.json({
        issuer: url.origin,
        authorization_endpoint: `${url.origin}/api/auth/oauth2/authorize`,
        token_endpoint: `${url.origin}/api/auth/oauth2/token`,
        userinfo_endpoint: `${url.origin}/api/auth/oauth2/userinfo`,
        jwks_uri: `${url.origin}/api/auth/jwks`,
      })
    }
    if (url.pathname === '/api/auth/oauth2/token' && req.method === 'POST') {
      exchanged.push(new URLSearchParams(await req.text()).get('redirect_uri') ?? '')
      return Response.json({ access_token: 'stand-in-access', token_type: 'Bearer' })
    }
    if (url.pathname === '/api/auth/oauth2/userinfo') {
      return Response.json({ sub: 'portal-user-1', email: TEST_EMAIL, email_verified: true, name: 'Test' })
    }
    return new Response('not found', { status: 404 })
  })
  api = await startServer({ ...SIGN_IN_ON, OIDC_ISSUER_URL: portal.url })
  // The config reads these when it is evaluated: a host name given, so no tailscale CLI is asked and no machine's own
  // certificate is found (Vite serves a self-signed one), and the API server above as the proxy's target.
  process.env.TAILSCALE_HOSTNAME = PAGE_HOST
  process.env.API_TARGET = `http://127.0.0.1:${api.port}`
})
after(async () => {
  await api?.stop()
  await portal?.close()
  rmSync(SCRATCH, { recursive: true, force: true })
})

/** A scratch stand-in for the repo root, with a page, so nothing is written into this checkout. */
function standIn(name: string): string {
  const root = join(SCRATCH, name)
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>stand-in</title>\n')
  return root
}

/** The repo's vite.config.ts, evaluated with `cwd` as the working folder. */
async function repoConfigIn(cwd: string): Promise<InlineConfig> {
  const before = process.cwd()
  process.chdir(cwd)
  try {
    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, join(ROOT, 'vite.config.ts'), ROOT, 'silent')
    assert(loaded, 'vite.config.ts loads')
    return loaded.config
  } finally {
    process.chdir(before)
  }
}

interface Answer { status: number; headers: Record<string, string | string[] | undefined>; body: string }

/** A phone's request to Vite on [::1]:`port`, or `at`, over HTTPS (the certificate is self-signed), for PAGE_HOST on that port. */
function phone(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string, at = '::1'): Promise<Answer> {
  return new Promise((done, fail) => {
    const req = request({
      host: at,
      port,
      method,
      path,
      servername: PAGE_HOST,
      headers: { Host: `${PAGE_HOST}:${port}`, ...headers },
      rejectUnauthorized: false,
    }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { text += chunk })
      res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers, body: text }))
    })
    req.on('error', fail)
    req.end(body)
  })
}

function setCookies(answer: Answer): string[] {
  const value = answer.headers['set-cookie']
  return Array.isArray(value) ? value : value ? [value] : []
}

function cookieValue(answer: Answer, name: string): string {
  const line = setCookies(answer).find((cookie) => cookie.startsWith(`${name}=`))
  assert(line, `${name} is set: ${setCookies(answer).join(' | ')}`)
  return (line.split(';')[0] ?? '').slice(name.length + 1)
}

/**
 * A port nothing listens on now at `host`: the one the system hands out for port 0, given back at once. Vite's dev server
 * cannot be given port 0 itself: it reads 0 as no port and takes 5173 (`startServer` in Vite's node chunk), the port the
 * Mac's own Scan server serves on. So the dev server gets this port, with strictPort, and fails rather than move.
 */
async function freePort(host = '127.0.0.1'): Promise<number> {
  const probe = createNetServer()
  await new Promise<void>((done, fail) => {
    probe.once('error', fail)
    probe.listen(0, host, () => done())
  })
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((done) => probe.close(() => done()))
  return port
}

/** Listens on [::1] when this machine has IPv6 loopback, and says so when it has not. */
async function listenOnLoopback6(t: TestContext, start: (host: string) => Promise<number>): Promise<number | null> {
  try {
    return await start('::1')
  } catch (error) {
    t.skip(`this machine has no IPv6 loopback address to stand for the phone (${(error as Error).message})`)
    return null
  }
}

/**
 * The checks both servers must pass. `port` is Vite's; the page the phone opened is https://scan.test:<port>, which the
 * API knows from the X-Forwarded-Host Vite writes, and from nothing the phone sent itself.
 */
async function signsInAtThePageOrigin(port: number, what: string): Promise<void> {
  const page = `https://${PAGE_HOST}:${port}`

  // The device sign-in address, which the Unity app shows as a QR and a link to open on this phone.
  const code = await phone(port, 'POST', '/authenticate/device/code', { 'Content-Type': 'application/json', ...FORGED },
    JSON.stringify({ client_id: 'companion-unity-scan', device_name: 'Quest 3' }))
  assertEquals(code.status, 200, `${what}: ${code.body}`)
  const grant = JSON.parse(code.body) as { verification_uri: string; verification_uri_complete: string; user_code: string }
  assertEquals(grant.verification_uri, `${page}/authenticate/device`, `${what}: the device sign-in address is the page the phone opened`)
  assertEquals(grant.verification_uri_complete, `${page}/authenticate/device?user_code=${grant.user_code}`, what)

  // The approval page names the phone's address: ::1 here, not Vite's 127.0.0.1, and not what the phone wrote.
  const approval = await phone(port, 'GET', `/authenticate/device?user_code=${grant.user_code}`, {
    Cookie: `cs_session=${encodeURIComponent(await companionSession())}`, ...FORGED,
  })
  assertEquals(approval.status, 200, `${what}: ${approval.body.slice(0, 300)}`)
  assertMatch(approval.body, /<dt>Asked from<\/dt><dd>::1<br>/, `${what}: the approval page names the phone`)

  // The web sign-in: Secure handshake cookies, and a redirect_uri on the page origin.
  const start = await phone(port, 'GET', '/authenticate/oidc?redirect=/editor', FORGED)
  assertEquals(start.status, 302, `${what}: ${start.body}`)
  const authorize = new URL(String(start.headers.location))
  assertEquals(authorize.searchParams.get('redirect_uri'), `${page}/authenticate/oidc/callback`, `${what}: the OIDC redirect_uri`)
  const handshake = setCookies(start).filter((line) => !line.includes('Max-Age=0'))
  assertEquals(handshake.length, 3, `${what}: state, PKCE and the redirect`)
  for (const line of handshake) assertMatch(line, /; Secure$/, `${what}: ${line}`)

  // The Portal sends the browser back; the session cookie it gets is Secure.
  const state = authorize.searchParams.get('state') ?? ''
  const back = await phone(port, 'GET', `/authenticate/oidc/callback?code=c1&state=${state}`, {
    Cookie: `oidc_state=${cookieValue(start, 'oidc_state')}; oidc_pkce=${cookieValue(start, 'oidc_pkce')}`, ...FORGED,
  })
  assertEquals(back.status, 302, `${what}: ${back.body}`)
  const session = setCookies(back).find((line) => line.startsWith('cs_session=') && !line.includes('Max-Age=0'))
  assert(session, `${what}: a session cookie`)
  assertMatch(session, /; HttpOnly; SameSite=Lax; Secure$/, `${what}: ${session}`)
  assertEquals(exchanged.at(-1), `${page}/authenticate/oidc/callback`, `${what}: the token exchange names the same redirect_uri`)

  // Share links, for a request with no Origin (a page's own GET sends none).
  const tokens = await defaultWorldTokens(api)
  const share = await phone(port, 'GET', `/worlds/default/share?token=${encodeURIComponent(tokens['editor'] ?? '')}`, FORGED)
  assertEquals(share.status, 200, `${what}: ${share.body}`)
  const links = (JSON.parse(share.body) as { links: Record<string, string> }).links
  assert(Object.keys(links).length > 0, `${what}: some links`)
  for (const [role, link] of Object.entries(links)) assert(link.startsWith(`${page}/`), `${what}: the ${role} link is on the page origin: ${link}`)
}

test('`vite`: the device sign-in address, the redirect_uri and the share links are the HTTPS page origin, and the cookies are Secure', async (t) => {
  const root = standIn('dev')
  const config = await repoConfigIn(root)
  let close: (() => Promise<void>) | null = null
  const port = await listenOnLoopback6(t, async (host) => {
    const server = await createServer({
      ...config,
      configFile: false,
      root,
      cacheDir: join(SCRATCH, 'cache-dev'),
      logLevel: 'silent',
      clearScreen: false,
      optimizeDeps: { ...config.optimizeDeps, noDiscovery: true, include: [] },
      server: { ...config.server, host, port: await freePort(host), strictPort: true, watch: null, hmr: false },
    })
    close = () => server.close()
    await server.listen()
    return (server.httpServer!.address() as AddressInfo).port
  })
  try {
    if (port !== null) await signsInAtThePageOrigin(port, '`vite`')
  } finally {
    await (close as (() => Promise<void>) | null)?.()
  }
})

test('`vite` in front of the API on its own PORT, as npm start runs them: the share links are still the page origin', async (t) => {
  // Under npm start the API listens on PORT and Vite's proxy reaches it as localhost:PORT, which is the request
  // clientBaseUrl (server/main.ts) answers with its guess from the env (ALLOWED_ORIGIN_PREFIX, or TAILSCALE_HOSTNAME on
  // VITE_PORT, 5173 here) when nothing better is known. The origin Vite forwards comes before that guess.
  const own = await startServer({ PORT: String(await freePort()) })
  const target = process.env.API_TARGET
  process.env.API_TARGET = `http://localhost:${own.port}`
  const root = standIn('dev-own-port')
  let close: (() => Promise<void>) | null = null
  try {
    const config = await repoConfigIn(root)
    const port = await listenOnLoopback6(t, async (host) => {
      const server = await createServer({
        ...config,
        configFile: false,
        root,
        cacheDir: join(SCRATCH, 'cache-dev-own-port'),
        logLevel: 'silent',
        clearScreen: false,
        optimizeDeps: { ...config.optimizeDeps, noDiscovery: true, include: [] },
        server: { ...config.server, host, port: await freePort(host), strictPort: true, watch: null, hmr: false },
      })
      close = () => server.close()
      await server.listen()
      return (server.httpServer!.address() as AddressInfo).port
    })
    if (port === null) return
    const tokens = await defaultWorldTokens(own)
    const share = await phone(port, 'GET', `/worlds/default/share?token=${encodeURIComponent(tokens['editor'] ?? '')}`, FORGED)
    assertEquals(share.status, 200, share.body)
    const links = (JSON.parse(share.body) as { links: Record<string, string> }).links
    assert(Object.keys(links).length > 0, 'some links')
    for (const [role, link] of Object.entries(links)) {
      assert(link.startsWith(`https://${PAGE_HOST}:${port}/`), `the ${role} link is on the page origin, not the guess from the env: ${link}`)
    }
  } finally {
    await (close as (() => Promise<void>) | null)?.()
    process.env.API_TARGET = target
    await own.stop()
  }
})

test('`vite preview` (cscan-web): the same, through the proxy the preview server takes from the config', async (t) => {
  const root = standIn('preview')
  const outDir = join(SCRATCH, 'preview-dist')
  mkdirSync(outDir)
  writeFileSync(join(outDir, 'index.html'), '<!doctype html><title>built</title>\n')
  const config = await repoConfigIn(root)
  let close: (() => Promise<void>) | null = null
  const port = await listenOnLoopback6(t, async (host) => {
    const server = await preview({
      ...config,
      configFile: false,
      root,
      logLevel: 'silent',
      build: { ...config.build, outDir },
      preview: { ...config.preview, host, port: 0, strictPort: false },
    })
    close = () => server.close()
    return (server.httpServer.address() as AddressInfo).port
  })
  try {
    if (port !== null) await signsInAtThePageOrigin(port, '`vite preview`')
  } finally {
    await (close as (() => Promise<void>) | null)?.()
  }
})

/** Vite from the repo's config, as `vite` or `vite preview`, on `host`, in front of the API at API_TARGET. */
async function startVite(kind: 'vite' | 'vite preview', host: string, name: string): Promise<{ port: number; close: () => Promise<void> }> {
  const root = standIn(name)
  const config = await repoConfigIn(root)
  if (kind === 'vite') {
    const server = await createServer({
      ...config,
      configFile: false,
      root,
      cacheDir: join(SCRATCH, `cache-${name}`),
      logLevel: 'silent',
      clearScreen: false,
      optimizeDeps: { ...config.optimizeDeps, noDiscovery: true, include: [] },
      server: { ...config.server, host, port: await freePort(host), strictPort: true, watch: null, hmr: false },
    })
    try {
      await server.listen()
    } catch (error) {
      await server.close()
      throw error
    }
    return { port: (server.httpServer!.address() as AddressInfo).port, close: () => server.close() }
  }
  const outDir = join(SCRATCH, `${name}-dist`)
  mkdirSync(outDir)
  writeFileSync(join(outDir, 'index.html'), '<!doctype html><title>built</title>\n')
  const server = await preview({
    ...config,
    configFile: false,
    root,
    logLevel: 'silent',
    build: { ...config.build, outDir },
    preview: { ...config.preview, host, port: 0, strictPort: false },
  })
  return { port: (server.httpServer.address() as AddressInfo).port, close: () => server.close() }
}

/** The status a WebSocket opening request to Vite on [::1]:`port` gets: 101 when the API takes it up. */
function socketStatus(port: number, path: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((done, fail) => {
    const req = request({
      host: '::1',
      port,
      path,
      servername: PAGE_HOST,
      headers: {
        Host: `${PAGE_HOST}:${port}`,
        Origin: `https://${PAGE_HOST}:${port}`,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        ...headers,
      },
      rejectUnauthorized: false,
    })
    req.on('upgrade', (_res, socket) => {
      socket.destroy()
      done(101)
    })
    req.on('response', (res) => {
      res.resume()
      done(res.statusCode ?? 0)
    })
    req.on('error', fail)
    req.end()
  })
}

/** This machine's first IPv4 address other than loopback, or null: forwarded_server.test.ts's stand-in for another machine. */
function otherAddress(): string | null {
  return Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .find((entry) => entry.family === 'IPv4' && !entry.internal)?.address ?? null
}

for (const kind of ['vite', 'vite preview'] as const) {
  test(`SCAN_REQUIRE_AUTH=public behind \`${kind}\`: a tunnel on this machine that names an internet client is refused, as is a Funnel request`, async (t) => {
    const gated = await startServer({ SCAN_REQUIRE_AUTH: 'public' })
    const target = process.env.API_TARGET
    process.env.API_TARGET = `http://127.0.0.1:${gated.port}`
    let close: (() => Promise<void>) | null = null
    try {
      // A request from ::1 is what a tunnel on this machine sends Vite: Tailscale Funnel, ngrok or Caddy.
      const port = await listenOnLoopback6(t, async (host) => {
        const vite = await startVite(kind, host, `gate-${kind.replace(' ', '-')}`)
        close = vite.close
        return vite.port
      })
      if (port === null) return
      const status = async (headers: Record<string, string>) => {
        const answer = await phone(port, 'GET', '/scans', headers)
        if (answer.status === 403) assertEquals(JSON.parse(answer.body), { error: PUBLIC_REFUSAL }, answer.body)
        return answer.status
      }
      assertEquals(await status({}), 200, 'this machine')
      assertEquals(await status({ 'X-Forwarded-For': '192.168.1.50' }), 200, 'a tunnel, for a LAN visitor')
      assertEquals(await status({ 'X-Forwarded-For': '100.101.102.103' }), 200, '`tailscale serve`, for a tailnet visitor')
      assertEquals(await status({ 'X-Forwarded-For': '203.0.113.7' }), 403, 'a tunnel, for an internet client')
      assertEquals(await status({ 'X-Forwarded-For': '2001:db8::7' }), 403, 'the same, for an IPv6 client')
      assertEquals(await status({ 'X-Forwarded-For': '127.0.0.1, 203.0.113.7' }), 403, 'an internet client that wrote 127.0.0.1, through a tunnel that appends')
      assertEquals(await status({ 'X-Real-IP': '203.0.113.7' }), 403, 'nginx here, naming its client in X-Real-IP alone')
      assertEquals(await status({ 'X-Real-IP': '192.168.1.50' }), 200, 'the same, for a LAN visitor')
      assertEquals(await status({ 'Tailscale-Funnel-Request': '?1', 'X-Forwarded-For': '100.101.102.103' }), 403, 'a request Funnel marks')
      assertEquals(await status({ 'Tailscale-Funnel-Request': '?1' }), 403, 'the mark alone')
      assertEquals(await status({ 'Cf-Connecting-Ip': '203.0.113.7' }), 403, 'cloudflared on this machine')
      // The desktop app's phone server in front of Vite: a tunnel on this machine reaches it from loopback. It writes
      // X-Forwarded-For as that address and moves the list the tunnel sent to the header Vite moves X-Forwarded-For into.
      // Vite keeps that copy apart, where the API reads it only to refuse.
      assertEquals(await status({ 'X-Forwarded-For': '127.0.0.1', [CALLER_FORWARDED_FOR]: '203.0.113.7' }), 403, 'the phone server, for an internet client')
      assertEquals(await status({ 'X-Forwarded-For': '127.0.0.1', [CALLER_FORWARDED_FOR]: '127.0.0.1, 203.0.113.7' }), 403, 'one that wrote 127.0.0.1')
      assertEquals(await status({ 'X-Forwarded-For': '127.0.0.1', [CALLER_FORWARDED_FOR]: '192.168.1.50' }), 200, 'the phone server, for a LAN visitor')
      assertEquals(await status({ [CALLER_FORWARDED_FOR]: '203.0.113.7' }), 403, 'a copy sent with no X-Forwarded-For')
      assertEquals(await status({ [RELAYED]: '203.0.113.7' }), 403, 'a copy of the one Vite keeps it in')
      assertEquals(await status({ [CALLER_FORWARDED_FOR]: '192.168.1.50', [RELAYED]: '10.0.0.4' }), 200, 'copies for a LAN visitor')
      // The event socket, through the proxy's WebSocket route.
      assertEquals(await socketStatus(port, '/events'), 101, 'the event socket, from this machine')
      assertEquals(await socketStatus(port, '/events', { 'X-Forwarded-For': '203.0.113.7' }), 403, 'the event socket, for an internet client')
      assertEquals(await socketStatus(port, '/events', { 'X-Forwarded-For': '127.0.0.1', [CALLER_FORWARDED_FOR]: '203.0.113.7' }), 403, 'the event socket, through the phone server')
    } finally {
      await (close as (() => Promise<void>) | null)?.()
      process.env.API_TARGET = target
      await gated.stop()
    }
  })
}

test('SCAN_REQUIRE_AUTH=public behind `vite preview`: a caller on another address is that address; what it writes is read to refuse', async (t) => {
  const address = otherAddress()
  if (address === null) {
    t.skip('this machine has no address but loopback: no caller from another address to try')
    return
  }
  const gated = await startServer({ SCAN_REQUIRE_AUTH: 'public' })
  const target = process.env.API_TARGET
  process.env.API_TARGET = `http://127.0.0.1:${gated.port}`
  let close: (() => Promise<void>) | null = null
  try {
    const vite = await startVite('vite preview', address, 'gate-other-address')
    close = vite.close
    // Vite writes the address it saw and moves what the caller wrote aside. A private address passes and an internet
    // one is refused, even when the caller wrote 127.0.0.1. What the caller wrote is read only to refuse, as from a proxy
    // in front of the server that is not listed. Such a caller stands in for a proxy on the LAN, or for Caddy or ngrok
    // on this machine opening Vite by its LAN or tailnet name.
    const own = isPrivateAddress(address) ? 200 : 403
    const claims: [Record<string, string>, number][] = [
      [{}, own],
      [{ 'X-Forwarded-For': '127.0.0.1' }, own],
      [{ 'X-Forwarded-For': '10.0.0.1, ::1' }, own],
      [{ 'X-Forwarded-For': '203.0.113.7' }, 403],
      [{ 'X-Real-IP': '203.0.113.7' }, 403],
    ]
    for (const [headers, expected] of claims) {
      const answer = await phone(vite.port, 'GET', '/scans', headers, undefined, address)
      assertEquals(answer.status, expected, `from ${address} with ${JSON.stringify(headers)}: ${answer.body.slice(0, 200)}`)
    }
  } finally {
    await (close as (() => Promise<void>) | null)?.()
    process.env.API_TARGET = target
    await gated.stop()
  }
})

test('SCAN_REQUIRE_AUTH=public behind `vite preview`: a proxy listed in HUB_TRUSTED_PROXY_CIDRS in front of Vite is read', async (t) => {
  const address = otherAddress()
  if (address === null || !isPrivateAddress(address)) {
    t.skip('this machine has no private address but loopback: no listed proxy to stand in for')
    return
  }
  const gated = await startServer({ SCAN_REQUIRE_AUTH: 'public', HUB_TRUSTED_PROXY_CIDRS: `${address}/32` })
  const target = process.env.API_TARGET
  process.env.API_TARGET = `http://127.0.0.1:${gated.port}`
  let close: (() => Promise<void>) | null = null
  try {
    const vite = await startVite('vite preview', address, 'gate-listed-proxy')
    close = vite.close
    // The caller at the listed address is a proxy the operator vouched for, so the API reads on into what it wrote.
    // It may be a desktop running the desktop app's phone server for a tunnel there, which reaches the phone server from
    // the desktop's loopback: the walk stops at that address, and the tunnel's client is in the list the phone server
    // moved aside, which is read to refuse.
    const claims: [Record<string, string>, number][] = [
      [{}, 200],
      [{ 'X-Forwarded-For': '192.168.1.50' }, 200],
      [{ 'X-Forwarded-For': '203.0.113.7' }, 403],
      [{ 'X-Forwarded-For': '192.168.1.50, 203.0.113.7' }, 403],
      [{ 'X-Forwarded-For': '127.0.0.1', [CALLER_FORWARDED_FOR]: '203.0.113.7' }, 403],
      [{ 'X-Forwarded-For': '127.0.0.1', [CALLER_FORWARDED_FOR]: '2001:db8::7' }, 403],
      [{ 'X-Forwarded-For': '127.0.0.1', [CALLER_FORWARDED_FOR]: '192.168.1.50' }, 200],
    ]
    for (const [headers, expected] of claims) {
      const answer = await phone(vite.port, 'GET', '/scans', headers, undefined, address)
      assertEquals(answer.status, expected, `from ${address} with ${JSON.stringify(headers)}: ${answer.body.slice(0, 200)}`)
    }
  } finally {
    await (close as (() => Promise<void>) | null)?.()
    process.env.API_TARGET = target
    await gated.stop()
  }
})

/** A phone on the LAN that opened Vite's plain http port by its address. */
const LAN_PAGE_HOST = '192.168.1.50'

/** A multipart scan upload from that phone to Vite on 127.0.0.1:`port`, with the Host it opened and `headers`. */
async function lanUpload(port: number, headers: Record<string, string>): Promise<Answer> {
  const form = new FormData()
  form.append('file', new Blob([emptyGlb()], { type: 'model/gltf-binary' }), 'lan-page.glb')
  const encoded = new Request('http://form.invalid/', { method: 'POST', body: form })
  const body = Buffer.from(await encoded.arrayBuffer())
  return await new Promise((done, fail) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/upload-scan',
      headers: {
        Host: `${LAN_PAGE_HOST}:${port}`,
        'Content-Type': encoded.headers.get('content-type') ?? '',
        'Content-Length': String(body.length),
        ...headers,
      },
    }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { text += chunk })
      res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers, body: text }))
    })
    req.on('error', fail)
    req.end(body)
  })
}

test('`vite` on plain http (vite.http.config.ts): a LAN page uploads with its cookie but a page on another port cannot', async () => {
  // Over plain http a browser sends no Fetch Metadata, only Origin. Vite's proxy rewrites Host to the API's
  // (changeOrigin) and writes the page's host in X-Forwarded-Host, which the API believes from this machine, so the
  // origin the request reached is the page's: http://<LAN address>:<Vite's port> (server/forwarded.ts).
  const root = standIn('dev-http')
  const config = await repoConfigIn(root)
  const host = '127.0.0.1'
  const server = await createServer({
    ...config,
    configFile: false,
    root,
    cacheDir: join(SCRATCH, 'cache-dev-http'),
    logLevel: 'silent',
    clearScreen: false,
    optimizeDeps: { ...config.optimizeDeps, noDiscovery: true, include: [] },
    // `https: false`, as vite.http.config.ts sets it, so the basic-ssl plugin leaves the server plain. Vite's type has no
    // `false` for it.
    server: { ...config.server, https: false, host, port: await freePort(host), strictPort: true, watch: null, hmr: false } as unknown as InlineConfig['server'],
  })
  await server.listen()
  try {
    const port = (server.httpServer!.address() as AddressInfo).port
    const cookie = `${SESSION_COOKIE}=${await companionSession()}`
    const own = await lanUpload(port, { Origin: `http://${LAN_PAGE_HOST}:${port}`, Cookie: cookie })
    assertEquals(own.status, 200, own.body)
    const filename = (JSON.parse(own.body) as { filename: string }).filename
    assert(existsSync(join(api.scansDir, filename)), `${filename} is stored`)
    const sibling = await lanUpload(port, { Origin: `http://${LAN_PAGE_HOST}:18999`, Cookie: cookie })
    assertEquals(sibling.status, 403, sibling.body)
    assertEquals((JSON.parse(sibling.body) as { code?: string }).code, 'cross-origin-write')
    // What the phone sends as X-Forwarded-Host is dropped before Vite writes its own, so it cannot name the sibling.
    const forged = await lanUpload(port, { Origin: `http://${LAN_PAGE_HOST}:18999`, Cookie: cookie, 'X-Forwarded-Host': `${LAN_PAGE_HOST}:18999` })
    assertEquals(forged.status, 403, forged.body)
  } finally {
    await server.close()
  }
})
