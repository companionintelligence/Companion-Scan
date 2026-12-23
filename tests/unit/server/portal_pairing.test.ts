/**
 * portal_pairing.test.ts — pairing a Scan server outside a Companion Hub with its owner's Companion Account (G8, the
 * SELF-HOSTED SCAN PAIRING CONTRACT; server/portal_pairing.ts). Run: node --test portal_pairing.test.ts
 *
 * The routes are driven through registerPortalAuth with app.request(), a clock the test moves, and a stub that serves only
 * the Portal's metadata, so nothing leaves the machine. CI-Portal's side is played by the test: it reads the state from the
 * link Pair sends the browser to, and comes back to the fixed callback with it, as CI-Portal's add page does
 * (selfHostedCallbackUrl). Every Portal token is made by the test with an EdDSA key it generates, never a real one.
 */
import { Hono } from 'hono'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { promises as fs, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  APPLIANCE_AUDIENCE_PREFIX,
  configFromEnv,
  portalDeviceAudience,
  portalDeviceTokensLine,
  portalDeviceVerdict,
  registerPortalAuth,
  requireScanSession,
  SESSION_COOKIE,
  signSession,
  usePortalKeys,
  type PortalAuthConfig,
} from '../../../server/portal_auth.ts'
import {
  currentPortalPairing,
  forgetPortalPairing,
  isSelfHostedDeviceId,
  keepPortalPairingIn,
  matchPendingState,
  MAX_PENDING_PAIRINGS,
  newPairingState,
  PAIRED_AUDIENCE_PREFIX,
  pairingAddress,
  pairingName,
  PAIRING_STATE_TTL_MS,
  parsePortalPairing,
  pendingEntryFor,
  PORTAL_PAIRING_FILE,
  PORTAL_PAIRING_PATH,
  PORTAL_REGISTRATION_CALLBACK_PATH,
  portalAddLink,
  removePortalPairing,
  savePortalPairing,
  type PortalPairing,
} from '../../../server/portal_pairing.ts'
import { assert, assertEquals, assertMatch, assertStringIncludes } from './assert.ts'

const BASE = 'https://scan.example'
const ISSUER = 'https://portal.example'
const SECRET = 'pairing-test-secret'
const OWNER = 'owner@example.com'
const CLIENT = 'companion-unity-scan'
/** Two ids of the shape CI-Portal mints for a self-hosted entry, `sh-${crypto.randomUUID()}`. */
const DEVICE_ID = 'sh-0b5f3c1e-8a4d-4c2b-9f6e-1d2c3b4a5f60'
const OTHER_DEVICE_ID = 'sh-11111111-2222-4333-8444-555555555555'
const PAIRED = `urn:ci:device:${DEVICE_ID}`
/** Every request comes from one LAN address, the per-address budget's key. */
const PEER = { incoming: { socket: { remoteAddress: '10.0.0.2' } } }

const portalKeys = await generateKeyPair('EdDSA')
const KID = 'pairing-test-key'
const publicJwk = { ...(await exportJWK(portalKeys.publicKey)), kid: KID, alg: 'EdDSA', use: 'sig' }
usePortalKeys({ issuerUrl: ISSUER, jwksUri: '' }, createLocalJWKSet({ keys: [publicJwk] }))

/** An access token shaped like the one CI-Portal issues the Scan apps, for the appliances in `aud`. */
async function portalToken(aud: string | string[]): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  return await new SignJWT({ azp: CLIENT, email: OWNER, email_verified: true, name: 'Test Owner' })
    .setProtectedHeader({ alg: 'EdDSA', kid: KID, typ: 'JWT' })
    .setIssuer(ISSUER)
    .setSubject('portal-user-1')
    .setAudience(aud)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .setJti(crypto.randomUUID())
    .sign(portalKeys.privateKey)
}

function config(overrides: Partial<PortalAuthConfig> = {}): PortalAuthConfig {
  return {
    enabled: true,
    issuerUrl: ISSUER,
    clientId: 'ci-web-xr-scan',
    publicBaseUrl: BASE,
    allowedEmails: [OWNER],
    jwksUri: '',
    audience: ['ci-web-xr-scan'],
    sessionSecret: SECRET,
    sessionTtlSec: 3600,
    applianceAudience: null,
    applianceSetting: null,
    onHub: false,
    deviceClients: [CLIENT],
    ...overrides,
  }
}

/** Serves the Portal's metadata and nothing else, so registerPortalAuth's boot-time read never reaches the network. */
function metadataOnly(origin: string): typeof fetch {
  return ((input: string | URL | Request) => {
    if (String(input) === `${origin}/api/auth/.well-known/openid-configuration`) {
      return Promise.resolve(Response.json({
        issuer: origin,
        authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
        token_endpoint: `${origin}/api/auth/oauth2/token`,
        userinfo_endpoint: `${origin}/api/auth/oauth2/userinfo`,
        jwks_uri: `${origin}/api/auth/jwks`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
      }))
    }
    return Promise.resolve(new Response('not found', { status: 404 }))
  }) as unknown as typeof fetch
}

interface TestApp {
  app: Hono
  cfg: PortalAuthConfig
  /** The test's clock, in ms: the state's ten minutes are counted on it. */
  clock: { ms: number }
}

/** The sign-in routes, the pairing among them, and one guarded data route, as main.ts puts them together. */
function makeApp(overrides: Partial<PortalAuthConfig> = {}): TestApp {
  const clock = { ms: Date.now() }
  const cfg = config(overrides)
  const app = new Hono()
  const guard = requireScanSession(cfg)
  app.use('/scans', guard)
  app.get('/scans', (c) => c.json([]))
  registerPortalAuth(app, cfg, {
    fetch: metadataOnly(ISSUER),
    now: () => clock.ms,
  })
  return { app, cfg, clock }
}

/** A browser's session cookie for `email`, signed as the web sign-in signs one. */
async function sessionCookie(email = OWNER, sub = 'portal-user-1'): Promise<string> {
  const token = await signSession({ sub, email, exp: Math.floor(Date.now() / 1000) + 3600, sid: `sid-${sub}` }, SECRET)
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}`
}

function get(t: TestApp, path: string, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(t.app.request(`${BASE}${path}`, { headers }, PEER))
}

function formTokenIn(html: string): string {
  const match = html.match(/name="form_token" value="([^"]+)"/)
  assert(match, 'the pairing page carries a form token')
  return match[1]
}

/** The owner page's form token, for `cookie`. */
async function formToken(t: TestApp, cookie: string): Promise<string> {
  const res = await get(t, PORTAL_PAIRING_PATH, { cookie })
  assertEquals(res.status, 200, 'the pairing page')
  return formTokenIn(await res.text())
}

/** A post of the pairing page's form, from that page unless `headers` say otherwise. */
function post(t: TestApp, fields: Record<string, string>, headers: Record<string, string> = {}, url = `${BASE}${PORTAL_PAIRING_PATH}`): Promise<Response> {
  return Promise.resolve(t.app.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', ...headers },
    body: new URLSearchParams(fields).toString(),
  }, PEER))
}

/** The owner presses Pair: the link to CI-Portal it answers with, and the state in it. */
async function pressPair(t: TestApp, cookie?: string): Promise<{ link: URL; state: string }> {
  const owner = cookie ?? await sessionCookie()
  const res = await post(t, { form_token: await formToken(t, owner), decision: 'pair' }, { cookie: owner })
  assertEquals(res.status, 303, 'Pair sends the browser to CI-Portal')
  const link = new URL(res.headers.get('location') ?? '')
  const state = link.searchParams.get('state')
  assert(state, 'the link carries a state')
  return { link, state }
}

/** CI-Portal sends the browser back to the fixed callback, as its add page does after Add or Cancel. */
function callback(t: TestApp, query: Record<string, string>, method = 'GET'): Promise<Response> {
  return Promise.resolve(t.app.request(`${BASE}${PORTAL_REGISTRATION_CALLBACK_PATH}?${new URLSearchParams(query)}`, { method }, PEER))
}

/** A data route, read with a Portal token addressed to `aud`. */
async function dataRoute(t: TestApp, aud: string | string[]): Promise<number> {
  return (await t.app.request(`${BASE}/scans`, { headers: { authorization: `Bearer ${await portalToken(aud)}` } }, PEER)).status
}

async function scratch(): Promise<string> {
  return await fs.mkdtemp(join(tmpdir(), 'portal-pairing-'))
}

async function readKept(dir: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(join(dir, PORTAL_PAIRING_FILE), 'utf8'))
}

async function exists(path: string): Promise<boolean> {
  return await fs.stat(path).then(() => true, () => false)
}

/** What the folder holds besides the pairing: a temporary file left behind would show here. */
async function leftovers(dir: string): Promise<string[]> {
  return (await fs.readdir(dir)).filter((name) => name !== PORTAL_PAIRING_FILE)
}

/** The owner's Portal user id: the `sub` of {@link sessionCookie}'s default session. */
const OWNER_SUB = 'portal-user-1'

function pairing(deviceId = DEVICE_ID, portal = ISSUER, pairedAt = new Date().toISOString(), pairedBy: string | null = OWNER_SUB): PortalPairing {
  return { deviceId, audience: `urn:ci:device:${deviceId}`, portal, pairedAt, pairedBy }
}

/** A Portal token for `email` (`sub`), addressed to `aud`: another account's apps. */
async function accountToken(email: string, sub: string, aud: string[]): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  return await new SignJWT({ azp: CLIENT, email, email_verified: true })
    .setProtectedHeader({ alg: 'EdDSA', kid: KID, typ: 'JWT' })
    .setIssuer(ISSUER)
    .setSubject(sub)
    .setAudience(aud)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .setJti(crypto.randomUUID())
    .sign(portalKeys.privateKey)
}

/** A data route, read with `token`. */
async function dataRouteWith(t: TestApp, token: string): Promise<number> {
  return (await t.app.request(`${BASE}/scans`, { headers: { authorization: `Bearer ${token}` } }, PEER)).status
}

/**
 * fs.promises as kept_file.ts sees it: it calls these by property, so a test can watch one or make it fail. The types call
 * the namespace read-only; the object itself is not.
 */
const patchable = fs as unknown as { rename: typeof fs.rename; unlink: typeof fs.unlink }

/** Node's FileHandle prototype, whose methods every handle kept_file.ts opens uses: a test makes one of them fail. */
async function fileHandlePrototype(dir: string): Promise<Record<'writeFile', (...args: unknown[]) => Promise<void>>> {
  const probe = await fs.open(join(dir, 'probe'), 'w')
  await probe.close()
  await fs.rm(join(dir, 'probe'))
  return Object.getPrototypeOf(probe)
}

async function quietly<T>(body: () => Promise<T>): Promise<T> {
  const { log, warn } = console
  console.log = () => {}
  console.warn = () => {}
  try {
    return await body()
  } finally {
    console.log = log
    console.warn = warn
  }
}

// ── The state, the id and the link ──────────────────────────────────────────

test('a state is 32 random bytes as base64url, new each time; the audience prefix is portal_auth.ts\'s', () => {
  const a = newPairingState()
  const b = newPairingState()
  assertMatch(a, /^[A-Za-z0-9_-]{43}$/)
  assertEquals(Buffer.from(a, 'base64url').length, 32)
  assert(a !== b, 'new each time')
  // portal_pairing.ts keeps its own copy so it needs nothing from portal_auth.ts at load (portal_auth.ts imports it).
  assertEquals(PAIRED_AUDIENCE_PREFIX, APPLIANCE_AUDIENCE_PREFIX)
})

test('device_id: sh- and a UUID\'s 36 characters, lower-case, as CI-Portal mints them, and nothing else', () => {
  assert(isSelfHostedDeviceId(DEVICE_ID), DEVICE_ID)
  assert(isSelfHostedDeviceId(`sh-${crypto.randomUUID()}`), 'a fresh one')
  const uuid = crypto.randomUUID()
  const refused: unknown[] = [
    `sh-${uuid.toUpperCase()}`, `SH-${uuid}`, uuid, `hub-${uuid}`, `sh-${uuid.slice(1)}`, `sh-${uuid}0`, `sh-${uuid}\n`,
    ` sh-${uuid}`, `sh-${uuid.slice(0, -2)}/x`, `urn:ci:device:sh-${uuid}`, 'sh-', '', undefined, null, 7, [`sh-${uuid}`],
  ]
  for (const value of refused) assert(!isSelfHostedDeviceId(value), `refused: ${JSON.stringify(value)}`)
})

test('pairingAddress: the addresses CI-Portal keeps, taken from APP_BASE_URL as CI-Portal will store them', () => {
  const taken: Array<[string, string]> = [
    ['https://scan.example.org', 'https://scan.example.org'],
    ['https://Scan.Example.ORG:443', 'https://scan.example.org'],
    ['https://box.tail1234.ts.net:5173', 'https://box.tail1234.ts.net:5173'],
    ['http://localhost:5173', 'http://localhost:5173'],
    ['http://127.0.0.1:8000', 'http://127.0.0.1:8000'],
    ['https://[::1]:8443', 'https://[::1]:8443'],
    ['https://bücher.example', 'https://xn--bcher-kva.example'],
  ]
  for (const [value, origin] of taken) {
    const address = pairingAddress(value, ISSUER)
    assert(address.ok, `${value}: ${JSON.stringify(address)}`)
    assertEquals(address.origin, origin, value)
  }
})

test('pairingAddress: what CI-Portal would refuse is refused here first, saying which setting to fix and how; a name under its domains is left to it', () => {
  const refused: Array<[string | null, string]> = [
    [null, 'APP_BASE_URL is not set'],
    ['', 'APP_BASE_URL is not set'],
    ['scan.example.org', 'not a web address'],
    ['ftp://scan.example.org', 'https://'],
    ['https://someone:secret@scan.example.org', 'user name or password'],
    ['https://scan.example.org/scan', 'origin alone'],
    ['https://scan.example.org/?a=1', 'origin alone'],
    // CI-Portal's own words for an IP address (selfHostedUrl.ts): a LAN address, a tailnet address, an IPv6 one.
    ['https://192.168.1.20:8000', 'Use a host name, not an IP address'],
    ['https://100.101.102.103', 'Use a host name, not an IP address'],
    ['https://[fd7a:115c:a1e0::5]', 'Use a host name, not an IP address'],
    ['http://scan.example.org', 'plain http only for this computer'],
    ['http://box.localhost:5173', 'plain http only for this computer'],
    ['https://under_score.example', 'letters, digits and hyphens'],
    ['https://scan.example.org.', 'no dot at the end'],
    ['https://scan.example.org:0', 'port 0'],
  ]
  for (const [value, says] of refused) {
    const address = pairingAddress(value, ISSUER)
    assert(!address.ok, `${value} is refused`)
    assertStringIncludes(address.problem, says, String(value))
    assertStringIncludes(address.problem, 'APP_BASE_URL', `${value}: names the setting to fix`)
  }
  // CI-Portal's own host, on any port; on this computer only its own origin, since another port is another server.
  for (const [value, portal] of [['https://portal.example', ISSUER], ['https://portal.example:8443', ISSUER], ['http://localhost:5174', 'http://localhost:5174']]) {
    const address = pairingAddress(value, portal)
    assert(!address.ok && address.problem.includes("CI-Portal's own address"), `${value} beside ${portal}`)
  }
  assert(pairingAddress('http://localhost:5173', 'http://localhost:5174').ok, 'another port on this computer')
  assert(pairingAddress('https://scan.portal.example', ISSUER).ok, 'a name under the Portal\'s is for CI-Portal to judge')
})

test('the link: CI-Portal\'s add page, kind=scan exactly, this server\'s origin, a name and the state, and nothing else', () => {
  const state = newPairingState()
  const link = new URL(portalAddLink(ISSUER, { origin: BASE, host: 'scan.example' }, state))
  assertEquals(link.origin, ISSUER)
  assertEquals(link.pathname, '/self-hosted/add')
  assertEquals([...link.searchParams.keys()], ['kind', 'url', 'name', 'state'])
  assertEquals(link.searchParams.get('kind'), 'scan')
  assertEquals(link.searchParams.get('url'), BASE)
  assertEquals(link.searchParams.get('name'), 'Companion Scan (scan.example)')
  assertEquals(link.searchParams.get('state'), state)
  // CI-Portal keeps 80 characters of a name; a longer host gives the app's name alone.
  assertEquals(pairingName(`${'a'.repeat(70)}.example`), 'Companion Scan')
})

// ── Pairing, end to end ─────────────────────────────────────────────────────

test('Pair sends the owner to CI-Portal with APP_BASE_URL\'s origin, whatever the request\'s Host says', async () => {
  const t = makeApp()
  const cookie = await sessionCookie()
  const page = await get(t, PORTAL_PAIRING_PATH, { cookie })
  assertEquals(page.status, 200)
  const html = await page.text()
  assertStringIncludes(html, 'Pair with Companion Account')
  assertStringIncludes(html, 'This server is not paired')
  // A CI-Portal from before Companion Scan servers offers a Memory: the page says to cancel there, that such a Portal can
  // neither pair this server nor add it by hand, and what the apps use until it can.
  assertStringIncludes(html, 'offers to add a Companion Memory instead, choose Cancel there')
  assertStringIncludes(html, 'it can neither pair this server nor add it by hand')
  assertStringIncludes(html, 'sign in with a code at /authenticate/device')
  assertStringIncludes(html, 'Or by hand, on a CI-Portal that has Companion Scan servers')
  // The post answers with a redirect to the Portal, which a browser holds to form-action as well.
  assertMatch(page.headers.get('content-security-policy') ?? '', /form-action 'self' https:\/\/portal\.example;/)

  const res = await post(t, { form_token: formTokenIn(html), decision: 'pair' },
    { cookie, host: 'elsewhere.example', 'x-forwarded-host': 'elsewhere.example' }, `https://elsewhere.example${PORTAL_PAIRING_PATH}`)
  assertEquals(res.status, 303)
  assertEquals(res.headers.get('cache-control'), 'no-store')
  const link = new URL(res.headers.get('location') ?? '')
  assertEquals(`${link.origin}${link.pathname}`, `${ISSUER}/self-hosted/add`)
  assertEquals([...link.searchParams.keys()], ['kind', 'url', 'name', 'state'])
  assertEquals(link.searchParams.get('kind'), 'scan')
  assertEquals(link.searchParams.get('url'), BASE, 'the setting, not the Host header')
  assertMatch(link.searchParams.get('state') ?? '', /^[A-Za-z0-9_-]{43}$/)
})

test('without APP_BASE_URL, Pair is refused and says which setting to set; it is never guessed from the request', async () => {
  try {
    // A pairing kept from before, so the page still offers Unpair, and its form token can be posted as Pair.
    await savePortalPairing(pairing())
    const t = makeApp({ publicBaseUrl: null })
    const cookie = await sessionCookie()
    const page = await get(t, PORTAL_PAIRING_PATH, { cookie })
    const html = await page.text()
    assertStringIncludes(html, 'APP_BASE_URL is not set')
    assert(!html.includes('value="pair"'), 'no Pair button')
    assertStringIncludes(html, 'value="unpair"')
    // From a perfectly good https Host: the address is still not taken from the request.
    const res = await post(t, { form_token: formTokenIn(html), decision: 'pair' }, { cookie, host: 'scan.example' })
    assertEquals(res.status, 409)
    assertEquals(res.headers.get('location'), null)
    assertStringIncludes(await res.text(), 'APP_BASE_URL is not set')
  } finally {
    forgetPortalPairing()
  }
})

test('a pairing CI-Portal sends back is kept, and the data routes take tokens addressed to it at once, with no restart', async () => {
  const dir = await scratch()
  try {
    await keepPortalPairingIn(dir)
    const t = makeApp()
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 401, 'before pairing')
    assert(portalDeviceTokensLine(t.cfg).includes(`${BASE}${PORTAL_PAIRING_PATH}`), 'the boot line names the pairing page')

    const { state } = await pressPair(t)
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 401, 'a pairing on its way is not one')
    const res = await quietly(() => callback(t, { state, device_id: DEVICE_ID }))
    assertEquals(res.status, 200)
    const html = await res.text()
    assertStringIncludes(html, '<h1>Paired</h1>')
    assertStringIncludes(html, 'Nothing needs a restart')

    assertEquals(currentPortalPairing(), pairing(DEVICE_ID, ISSUER, new Date(t.clock.ms).toISOString()))
    assertEquals(portalDeviceAudience(t.cfg), PAIRED)
    // The same app, the same config objects: no restart.
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 200, 'a token addressed to the pairing')
    assertEquals(await dataRoute(t, PAIRED), 200, 'the pairing alone in aud')
    assertEquals(await dataRoute(t, [CLIENT, `urn:ci:device:${OTHER_DEVICE_ID}`]), 401, 'a token addressed to another server')
    assertEquals(await dataRoute(t, [CLIENT, `${PAIRED}0`]), 401, 'an audience that only starts the same')
    assertEquals(await dataRoute(t, [CLIENT]), 401, 'a token addressed to no server')
    const who = await t.app.request(`${BASE}/authenticate/whoami`, { headers: { authorization: `Bearer ${await portalToken([CLIENT, PAIRED])}` } }, PEER)
    assertEquals((await who.json() as { via: string }).via, 'portal-device')

    // Kept as the contract says, { deviceId, audience, portal, pairedAt }, with the Portal user id of the account that
    // paired it (no email); the owner's file alone, nothing left beside it.
    const kept = await readKept(dir) as Record<string, unknown>
    assertEquals(Object.keys(kept), ['deviceId', 'audience', 'portal', 'pairedAt', 'pairedBy'])
    assertEquals(kept['pairedBy'], OWNER_SUB)
    assert(!JSON.stringify(kept).includes(OWNER), 'no email in the file')
    assertEquals(kept, { ...pairing(DEVICE_ID, ISSUER, new Date(t.clock.ms).toISOString()) })
    if (process.platform !== 'win32') assertEquals((await fs.stat(join(dir, PORTAL_PAIRING_FILE))).mode & 0o777, 0o600)
    assertEquals(await leftovers(dir), [])
    assert(portalDeviceTokensLine(t.cfg).includes(`${PAIRED} (paired with the Companion Account`), 'the boot line after a restart')
  } finally {
    forgetPortalPairing()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('pairing the same server again from the same account keeps its id: CI-Portal renames its entry and sends the same device_id back', async () => {
  try {
    const t = makeApp()
    await quietly(async () => callback(t, { state: (await pressPair(t)).state, device_id: DEVICE_ID }))
    const first = currentPortalPairing()
    t.clock.ms += 60_000
    const owner = await sessionCookie()
    const again = await (await get(t, PORTAL_PAIRING_PATH, { cookie: owner })).text()
    assertStringIncludes(again, 'This server is paired with your Companion Account')
    assertStringIncludes(again, 'Pair again')
    assert(!again.includes('another Companion Account'), 'no warning for the account that paired it')
    const res = await quietly(async () => callback(t, { state: (await pressPair(t, owner)).state, device_id: DEVICE_ID }))
    assertEquals(res.status, 200)
    assert(!(await res.text()).includes('takes the place of'), 'the same entry, so nothing is replaced')
    assertEquals(currentPortalPairing()?.audience, first?.audience)
    assertEquals(currentPortalPairing()?.pairedAt, new Date(t.clock.ms).toISOString())
    assertEquals(currentPortalPairing()?.pairedBy, OWNER_SUB)
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 200)
  } finally {
    forgetPortalPairing()
  }
})

test('another allowlisted account is told the server is paired with another account, and that Pair again moves the pairing and cuts that account off', async () => {
  const dir = await scratch()
  try {
    await keepPortalPairingIn(dir)
    const t = makeApp({ allowedEmails: [OWNER, 'second@example.com'] })
    const owner = await sessionCookie()
    const second = await sessionCookie('second@example.com', 'second-1')
    await quietly(async () => callback(t, { state: (await pressPair(t, owner)).state, device_id: DEVICE_ID }))
    assertEquals(currentPortalPairing()?.pairedBy, OWNER_SUB, 'the account that pressed Pair is kept with the pairing')
    assertEquals((await readKept(dir) as PortalPairing).pairedBy, OWNER_SUB, 'and in the file')
    const ownersApps = await accountToken(OWNER, OWNER_SUB, [CLIENT, PAIRED])
    assertEquals(await dataRouteWith(t, ownersApps), 200)

    // The second account's page: paired with another account, and what Pair again would do. Still allowed: any allowlisted
    // account owns the server.
    const html = await (await get(t, PORTAL_PAIRING_PATH, { cookie: second })).text()
    assertStringIncludes(html, '<p class="problem">This server is paired with another Companion Account.')
    assertStringIncludes(html, 'Only the apps of the account that paired it can use this server through CI-Portal.')
    assertStringIncludes(html, 'Pair again moves the pairing to your account')
    assertStringIncludes(html, 'the other account’s apps stop reaching this server through CI-Portal at once')
    assertStringIncludes(html, 'value="pair">Pair again<')
    assert(!html.includes('paired with your Companion Account'), 'not told it is theirs')
    assertStringIncludes((await (await get(t, PORTAL_PAIRING_PATH, { cookie: owner })).text()), 'This server is paired with your Companion Account')

    // CI-Portal keeps one entry per account and address, so the second account's Add mints an id of its own.
    const res = await quietly(async () => callback(t, { state: (await pressPair(t, second)).state, device_id: OTHER_DEVICE_ID }))
    assertEquals(res.status, 200)
    assertStringIncludes(await res.text(), 'It takes the place of the pairing another Companion Account made: that account’s apps no longer reach this server through CI-Portal.')
    assertEquals(currentPortalPairing()?.pairedBy, 'second-1')
    assertEquals(await dataRouteWith(t, ownersApps), 401, 'the first account\'s apps are cut off at once')
    assertEquals(await dataRouteWith(t, await accountToken('second@example.com', 'second-1', [CLIENT, `urn:ci:device:${OTHER_DEVICE_ID}`])), 200)
    assertStringIncludes(await (await get(t, PORTAL_PAIRING_PATH, { cookie: owner })).text(), 'This server is paired with another Companion Account.')
  } finally {
    forgetPortalPairing()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a pairing kept before the account was noted still loads and works; its page says it cannot tell whose it is', async () => {
  const dir = await scratch()
  try {
    // The file as the first build wrote it: { deviceId, audience, portal, pairedAt }, no pairedBy.
    const old = { deviceId: DEVICE_ID, audience: PAIRED, portal: ISSUER, pairedAt: '2026-12-05T10:00:00.000Z' }
    await fs.writeFile(join(dir, PORTAL_PAIRING_FILE), `${JSON.stringify(old)}\n`, { mode: 0o600 })
    const boot = await keepPortalPairingIn(dir)
    assertEquals(boot.warn, false)
    assertEquals(currentPortalPairing(), { ...old, pairedBy: null })
    const t = makeApp()
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 200, 'its tokens are taken as before')

    const owner = await sessionCookie()
    const html = await (await get(t, PORTAL_PAIRING_PATH, { cookie: owner })).text()
    assertStringIncludes(html, 'This server is paired with a Companion Account, from before it noted which one.')
    assertStringIncludes(html, 'If that was another account, Pair again moves the pairing to yours')
    assertStringIncludes(html, 'value="pair">Pair again<')
    // Pairing again from the same account: the same id, and now the account is noted.
    const res = await quietly(async () => callback(t, { state: (await pressPair(t, owner)).state, device_id: DEVICE_ID }))
    assertEquals(res.status, 200)
    assertEquals(currentPortalPairing()?.pairedBy, OWNER_SUB)
    assertEquals((await readKept(dir) as PortalPairing).pairedBy, OWNER_SUB)
    assertStringIncludes((await (await get(t, PORTAL_PAIRING_PATH, { cookie: owner })).text()), 'This server is paired with your Companion Account')
  } finally {
    forgetPortalPairing()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

// ── The state's life ────────────────────────────────────────────────────────

test('a state answers once: a second return with it pairs nothing, and an id the server refuses spends it too', async () => {
  try {
    const t = makeApp()
    const { state } = await pressPair(t)
    assertEquals((await quietly(() => callback(t, { state, device_id: DEVICE_ID }))).status, 200)
    const again = await callback(t, { state, device_id: OTHER_DEVICE_ID })
    assertEquals(again.status, 400)
    assertStringIncludes(await again.text(), 'Pairing not finished')
    assertEquals(currentPortalPairing()?.deviceId, DEVICE_ID, 'the second return changed nothing')

    const second = await pressPair(t)
    const refused = await callback(t, { state: second.state, device_id: 'sh-not-an-id' })
    assertEquals(refused.status, 400)
    const html = await refused.text()
    assertStringIncludes(html, 'an id this server does not take')
    assert(!html.includes('sh-not-an-id'), 'the id sent is not echoed')
    assertEquals((await callback(t, { state: second.state, device_id: OTHER_DEVICE_ID })).status, 400, 'spent by the refusal')
    assertEquals(currentPortalPairing()?.deviceId, DEVICE_ID)

    // A state this server never made, and none at all.
    assertEquals((await callback(t, { state: newPairingState(), device_id: OTHER_DEVICE_ID })).status, 400)
    assertEquals((await callback(t, { device_id: OTHER_DEVICE_ID })).status, 400)
    assertEquals((await callback(t, { state: '', device_id: OTHER_DEVICE_ID })).status, 400)
    assertEquals(currentPortalPairing()?.deviceId, DEVICE_ID)
  } finally {
    forgetPortalPairing()
  }
})

test('a state lasts ten minutes: one moment before, it pairs; at ten minutes it pairs nothing, and is spent', async () => {
  try {
    const t = makeApp()
    const early = await pressPair(t)
    t.clock.ms += PAIRING_STATE_TTL_MS - 1
    assertEquals((await quietly(() => callback(t, { state: early.state, device_id: DEVICE_ID }))).status, 200, 'just in time')

    const late = await pressPair(t)
    t.clock.ms += PAIRING_STATE_TTL_MS
    // Another press of Pair in between keeps the expired state: its late answer still says what happened.
    await quietly(() => pressPair(t))
    const res = await callback(t, { state: late.state, device_id: OTHER_DEVICE_ID })
    assertEquals(res.status, 400)
    assertStringIncludes(await res.text(), 'Pairing expired')
    assertEquals(currentPortalPairing()?.deviceId, DEVICE_ID, 'the late return changed nothing')
    const after = await callback(t, { state: late.state, device_id: OTHER_DEVICE_ID })
    assertStringIncludes(await after.text(), 'Pairing not finished')
  } finally {
    forgetPortalPairing()
  }
})

test('Cancel spends the state, says Pairing cancelled and pairs nothing, however late it comes while the server holds the state', async () => {
  const dir = await scratch()
  try {
    await keepPortalPairingIn(dir)
    const t = makeApp()
    const { state } = await pressPair(t)
    const res = await quietly(() => callback(t, { state, error: 'cancelled' }))
    assertEquals(res.status, 200)
    assertStringIncludes(await res.text(), '<h1>Pairing cancelled</h1>')
    assertEquals(currentPortalPairing(), null)
    assert(!(await exists(join(dir, PORTAL_PAIRING_FILE))), 'nothing kept')
    assertEquals((await callback(t, { state, device_id: DEVICE_ID })).status, 400, 'spent: Add cannot follow it')
    assertEquals(currentPortalPairing(), null)

    const late = await pressPair(t)
    t.clock.ms += PAIRING_STATE_TTL_MS + 60_000
    const lateCancel = await quietly(() => callback(t, { state: late.state, error: 'cancelled' }))
    assertStringIncludes(await lateCancel.text(), 'Pairing cancelled')

    // Late, and after another press of Pair and another answer: expired states are held until the list is full.
    const later = await pressPair(t)
    t.clock.ms += PAIRING_STATE_TTL_MS + 60_000
    const between = await pressPair(t)
    assertEquals((await quietly(() => callback(t, { state: between.state, error: 'cancelled' }))).status, 200)
    const laterCancel = await quietly(() => callback(t, { state: later.state, error: 'cancelled' }))
    assertEquals(laterCancel.status, 200)
    assertStringIncludes(await laterCancel.text(), '<h1>Pairing cancelled</h1>')
    assertEquals(currentPortalPairing(), null)

    // A cancel that came with an id as well, and any other error: nothing is paired either way.
    const both = await pressPair(t)
    assertStringIncludes(await (await quietly(() => callback(t, { state: both.state, error: 'cancelled', device_id: DEVICE_ID }))).text(), 'Pairing cancelled')
    const other = await pressPair(t)
    const denied = await callback(t, { state: other.state, error: 'access_denied', device_id: DEVICE_ID })
    assertEquals(denied.status, 400)
    assertStringIncludes(await denied.text(), 'Pairing not finished')
    assertEquals(currentPortalPairing(), null)
    assertEquals((await callback(t, { state: other.state, device_id: DEVICE_ID })).status, 400, 'spent')
  } finally {
    forgetPortalPairing()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('the state is checked in constant time: every waiting entry is compared, whatever matched, and a guess of any length alike', () => {
  const expiresAt = Date.now() + PAIRING_STATE_TTL_MS
  const states = Array.from({ length: MAX_PENDING_PAIRINGS }, () => newPairingState())
  let reads = 0
  const waiting = states.map((state) => {
    const entry = pendingEntryFor(state, expiresAt)
    return {
      state,
      expiresAt,
      get digest(): Buffer {
        reads++
        return entry.digest
      },
    }
  })
  for (const [i, state] of states.entries()) {
    reads = 0
    assertEquals(matchPendingState(waiting, state)?.state, state, `entry ${i}`)
    assertEquals(reads, waiting.length, `entry ${i}: every entry compared, not only those up to the match`)
  }
  // timingSafeEqual throws on two lengths, so a guess of any length getting an answer shows both sides are digests.
  for (const guess of ['x', states[0].slice(0, -1), `${states[0]}A`, states[0].toUpperCase(), 'a'.repeat(4096)]) {
    reads = 0
    assertEquals(matchPendingState(waiting, guess), null, `a guess of ${guess.length} characters`)
    assertEquals(reads, waiting.length)
  }
  // And the comparison is timingSafeEqual over SHA-256 digests, with no early way out of the loop.
  const source = readFileSync(new URL('../../../server/portal_pairing.ts', import.meta.url), 'utf8')
  const loop = /export function matchPendingState[\s\S]*?for \(const entry of waiting\) \{([\s\S]*?)\n {2}\}/.exec(source)?.[1]
  assert(loop, 'portal_pairing.ts no longer has matchPendingState in the shape this test reads')
  assertMatch(loop, /timingSafeEqual\(entry\.digest, presented\)/)
  assert(!/\b(return|break)\b/.test(loop), `no early exit: ${loop}`)
  assertMatch(source, /function digestOf\(state: string\): Buffer \{\s*return createHash\('sha256'\)/)
})

test('at most MAX_PENDING_PAIRINGS wait for CI-Portal at once: the oldest gives way', async () => {
  try {
    const t = makeApp()
    const owner = await sessionCookie()
    const token = await formToken(t, owner)
    const states: string[] = []
    for (let i = 0; i <= MAX_PENDING_PAIRINGS; i++) {
      const res = await quietly(() => post(t, { form_token: token, decision: 'pair' }, { cookie: owner }))
      states.push(new URL(res.headers.get('location') ?? '').searchParams.get('state') ?? '')
    }
    const oldest = await callback(t, { state: states[0], device_id: DEVICE_ID })
    assertEquals(oldest.status, 400, 'the oldest')
    const said = await oldest.text()
    assertStringIncludes(said, 'Pairing not finished')
    assertStringIncludes(said, `started ${MAX_PENDING_PAIRINGS} newer pairings`, 'the page names what dropped it')
    assertEquals((await quietly(() => callback(t, { state: states[MAX_PENDING_PAIRINGS], device_id: DEVICE_ID }))).status, 200, 'the newest')
  } finally {
    forgetPortalPairing()
  }
})

// ── The return page ─────────────────────────────────────────────────────────

test('the return page shows neither the state nor a token, sends the browser nowhere, and keeps its address to itself', async () => {
  try {
    const t = makeApp()
    const answers: Array<[string, Response, string]> = []
    const record = async (what: string, query: (state: string) => Record<string, string>, before?: () => void) => {
      const { state } = await pressPair(t)
      before?.()
      answers.push([what, await quietly(() => callback(t, query(state))), state])
    }
    await record('paired', (state) => ({ state, device_id: DEVICE_ID }))
    await record('cancelled', (state) => ({ state, error: 'cancelled' }))
    await record('refused id', (state) => ({ state, device_id: 'sh-x' }))
    await record('another error', (state) => ({ state, error: 'server_error' }))
    await record('unknown state', () => ({ state: newPairingState(), device_id: DEVICE_ID }))
    await record('expired', (state) => ({ state, device_id: DEVICE_ID }), () => { t.clock.ms += PAIRING_STATE_TTL_MS })
    for (const [what, res, state] of answers) {
      assert([200, 400].includes(res.status), `${what}: ${res.status}`)
      assertEquals(res.headers.get('location'), null, `${what}: no redirect`)
      assertEquals(res.headers.get('referrer-policy'), 'no-referrer', `${what}: the state in the address goes to no page`)
      assertEquals(res.headers.get('cache-control'), 'no-store', what)
      const csp = res.headers.get('content-security-policy') ?? ''
      assertMatch(csp, /default-src 'none'/, what)
      assertMatch(csp, /form-action 'self';/, `${what}: no form on it ends at the Portal`)
      const html = await res.text()
      assert(!html.includes(state), `${what}: the state is not on the page`)
      assert(!/http-equiv|<script|window\.location|eyJ/i.test(html), `${what}: no refresh, no script, no token`)
    }
  } finally {
    forgetPortalPairing()
  }
})

test('a HEAD of the return changes nothing: the browser\'s GET after it still pairs', async () => {
  try {
    const t = makeApp()
    const { state } = await pressPair(t)
    const head = await callback(t, { state, device_id: DEVICE_ID }, 'HEAD')
    assertEquals(head.status, 200)
    assertEquals(currentPortalPairing(), null, 'the HEAD paired nothing')
    assertEquals((await quietly(() => callback(t, { state, device_id: DEVICE_ID }))).status, 200, 'and did not spend the state')
    assertEquals(currentPortalPairing()?.deviceId, DEVICE_ID)
  } finally {
    forgetPortalPairing()
  }
})

// ── Who may pair ────────────────────────────────────────────────────────────

test('Pair and Unpair are refused without the owner: no session, an account off the allowlist, a Bearer or URL token, or a form from elsewhere', async () => {
  const dir = await scratch()
  try {
    await keepPortalPairingIn(dir)
    await savePortalPairing(pairing())
    const t = makeApp({ allowedEmails: [OWNER, 'second@example.com'] })
    const owner = await sessionCookie()
    const token = await formToken(t, owner)
    const sessionToken = decodeURIComponent(owner.slice(SESSION_COOKIE.length + 1))
    const stranger = await sessionCookie('stranger@example.com', 'stranger-1')
    const strangerToken = formTokenIn(await (await get(t, PORTAL_PAIRING_PATH, { cookie: await sessionCookie('second@example.com', 'second-1') })).text())

    // The page itself: a browser with no owner session is sent to sign in, and comes back here.
    const visitors: Array<Record<string, string>> = [{}, { cookie: stranger }, { authorization: `Bearer ${sessionToken}` }]
    for (const headers of visitors) {
      const res = await get(t, PORTAL_PAIRING_PATH, headers)
      assertEquals(res.status, 302, JSON.stringify(Object.keys(headers)))
      assertEquals(res.headers.get('location'), `/authenticate/oidc?redirect=${encodeURIComponent(PORTAL_PAIRING_PATH)}`)
    }

    const tries: Array<[string, () => Promise<Response>, number]> = []
    for (const decision of ['pair', 'unpair']) {
      const fields = { form_token: token, decision }
      tries.push(
        [`${decision}: no session`, () => post(t, fields), 303],
        [`${decision}: an account off the allowlist`, () => post(t, fields, { cookie: stranger }), 303],
        [`${decision}: the owner's session as Bearer`, () => post(t, fields, { authorization: `Bearer ${sessionToken}` }), 303],
        [`${decision}: a Portal token as Bearer`, async () => post(t, fields, { authorization: `Bearer ${await portalToken([CLIENT, PAIRED])}` }), 303],
        [`${decision}: the owner's session in the URL`, () => post(t, fields, {}, `${BASE}${PORTAL_PAIRING_PATH}?token=${sessionToken}`), 303],
        [`${decision}: no form token`, () => post(t, { decision }, { cookie: owner }), 403],
        [`${decision}: a forged form token`, () => post(t, { form_token: 'forged', decision }, { cookie: owner }), 403],
        [`${decision}: another account's form`, () => post(t, { form_token: strangerToken, decision }, { cookie: owner }), 403],
        [`${decision}: from another site`, () => post(t, fields, { cookie: owner, 'sec-fetch-site': 'cross-site' }), 403],
        [`${decision}: another origin, no fetch metadata`, () => post(t, fields, { cookie: owner, 'sec-fetch-site': '', origin: 'https://evil.example' }), 403],
      )
    }
    for (const [what, attempt, status] of tries) {
      const res = await attempt()
      assertEquals(res.status, status, what)
      const location = res.headers.get('location')
      assert(location === null || location === PORTAL_PAIRING_PATH, `${what}: sent nowhere but this page (${location})`)
      assertEquals(currentPortalPairing()?.deviceId, DEVICE_ID, `${what}: still paired`)
      assert(await exists(join(dir, PORTAL_PAIRING_FILE)), `${what}: the file is still there`)
    }
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 200, 'and its tokens still taken')

    // The owner, from the page: Unpair removes the file, and the data routes stop taking the tokens at once.
    const res = await quietly(() => post(t, { form_token: token, decision: 'unpair' }, { cookie: owner }))
    assertEquals(res.status, 200)
    assertStringIncludes(await res.text(), '<h1>Unpaired</h1>')
    assertEquals(currentPortalPairing(), null)
    assert(!(await exists(join(dir, PORTAL_PAIRING_FILE))), 'the file is removed')
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 401, 'no restart needed')
  } finally {
    forgetPortalPairing()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('Unpair also drops the pairings still on their way, so none lands behind the owner\'s back', async () => {
  try {
    const t = makeApp()
    const owner = await sessionCookie()
    const { state } = await pressPair(t, owner)
    await quietly(async () => post(t, { form_token: await formToken(t, owner), decision: 'unpair' }, { cookie: owner }))
    const res = await callback(t, { state, device_id: DEVICE_ID })
    assertEquals(res.status, 400)
    assertStringIncludes(await res.text(), 'was unpaired', 'the page names what dropped it')
    assertEquals(currentPortalPairing(), null)
  } finally {
    forgetPortalPairing()
  }
})

test('with sign-in off there is no pairing: neither the page nor the return exists', async () => {
  const t = makeApp({ enabled: false })
  assertEquals((await get(t, PORTAL_PAIRING_PATH, { cookie: await sessionCookie() })).status, 404)
  assertEquals((await callback(t, { state: newPairingState(), device_id: DEVICE_ID })).status, 404)
})

test('on a Companion Hub there is nothing to pair: the page says so, and Pair is refused', async () => {
  try {
    // A pairing kept from before the server moved onto a Hub: the page offers to remove it, and the Hub id wins over it.
    await savePortalPairing(pairing())
    const t = makeApp({ onHub: true, applianceAudience: 'urn:ci:device:hub-1', applianceSetting: 'HUB_DEVICE_ID' })
    const cookie = await sessionCookie()
    const html = await (await get(t, PORTAL_PAIRING_PATH, { cookie })).text()
    assertStringIncludes(html, 'runs on a Companion Hub')
    assert(!html.includes('value="pair"'), 'no Pair button')
    assertStringIncludes(html, 'value="unpair"')
    const res = await post(t, { form_token: formTokenIn(html), decision: 'pair' }, { cookie })
    assertEquals(res.status, 409)
    assertEquals(res.headers.get('location'), null)
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 401, 'the Hub id wins')
    assertEquals(await dataRoute(t, [CLIENT, 'urn:ci:device:hub-1']), 200)
  } finally {
    forgetPortalPairing()
  }
})

// ── Which audience wins ─────────────────────────────────────────────────────

test('an explicit PORTAL_APPLIANCE_AUDIENCE wins over the pairing, then HUB_DEVICE_ID; one set to nothing usable stops there', async () => {
  try {
    await savePortalPairing(pairing())
    const env = (values: Record<string, string>) => {
      const all: Record<string, string> = { PORTAL_OIDC_ENABLED: '1', OIDC_ISSUER_URL: ISSUER, PORTAL_OIDC_ALLOWED_EMAILS: OWNER,
        // The tokens here are signed Ed25519.
        PORTAL_ML_DSA_REQUIRED: 'off', ...values }
      return configFromEnv((k) => all[k])
    }
    const other = `urn:ci:device:${OTHER_DEVICE_ID}`
    const cases: Array<[string, Record<string, string>, string | null]> = [
      ['the pairing, with no setting', {}, PAIRED],
      ['PORTAL_APPLIANCE_AUDIENCE', { PORTAL_APPLIANCE_AUDIENCE: other }, other],
      ['PORTAL_APPLIANCE_AUDIENCE as a bare id', { PORTAL_APPLIANCE_AUDIENCE: OTHER_DEVICE_ID }, other],
      ['PORTAL_APPLIANCE_AUDIENCE over HUB_DEVICE_ID', { PORTAL_APPLIANCE_AUDIENCE: other, HUB_DEVICE_ID: 'hub-1' }, other],
      ['HUB_DEVICE_ID', { HUB_DEVICE_ID: 'hub-1' }, 'urn:ci:device:hub-1'],
      ['PORTAL_APPLIANCE_AUDIENCE set to nothing a token can name', { PORTAL_APPLIANCE_AUDIENCE: 'a b' }, null],
      ['PORTAL_APPLIANCE_AUDIENCE a URN that names nothing', { PORTAL_APPLIANCE_AUDIENCE: 'urn:ci:device:' }, null],
      ['PORTAL_APPLIANCE_AUDIENCE blank, which is unset', { PORTAL_APPLIANCE_AUDIENCE: '  ' }, PAIRED],
      ['another Portal than the pairing was made with', { OIDC_ISSUER_URL: 'https://another-portal.example' }, null],
      ['the same Portal named with a path', { OIDC_ISSUER_URL: `${ISSUER}/api/auth` }, PAIRED],
      ['sign-in off', { PORTAL_OIDC_ENABLED: '0' }, null],
    ]
    const pairedToken = await portalToken([CLIENT, PAIRED])
    for (const [what, values, audience] of cases) {
      const cfg = env(values)
      assertEquals(portalDeviceAudience(cfg), audience, what)
      if (cfg.issuerUrl !== ISSUER) continue
      const verdict = await portalDeviceVerdict(pairedToken, cfg)
      assertEquals(verdict !== null && 'claims' in verdict, audience === PAIRED, `${what}: a token addressed to the pairing`)
      if (audience !== null && audience !== PAIRED) {
        const setting = await portalDeviceVerdict(await portalToken([CLIENT, audience]), cfg)
        assert(setting !== null && 'claims' in setting, `${what}: a token addressed to the setting`)
      }
    }
    // The boot line says which one is in effect, and why none is.
    assertStringIncludes(portalDeviceTokensLine(env({})), `${PAIRED} (paired with the Companion Account`)
    assert(!portalDeviceTokensLine(env({ PORTAL_APPLIANCE_AUDIENCE: other })).includes('paired'), 'the setting')
    assertStringIncludes(portalDeviceTokensLine(env({ PORTAL_APPLIANCE_AUDIENCE: 'a b' })), 'PORTAL_APPLIANCE_AUDIENCE is set but names no appliance')
  } finally {
    forgetPortalPairing()
  }
})

test('with PORTAL_APPLIANCE_AUDIENCE set, a pairing is still kept, and the pages say the setting wins', async () => {
  try {
    const other = `urn:ci:device:${OTHER_DEVICE_ID}`
    const t = makeApp({ applianceAudience: other, applianceSetting: 'PORTAL_APPLIANCE_AUDIENCE' })
    const res = await quietly(async () => callback(t, { state: (await pressPair(t)).state, device_id: DEVICE_ID }))
    const html = await res.text()
    assertStringIncludes(html, 'It is kept, but not used yet')
    assertStringIncludes(html, 'PORTAL_APPLIANCE_AUDIENCE is set, and it wins over a pairing')
    assertEquals(currentPortalPairing()?.deviceId, DEVICE_ID)
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 401, 'the pairing is not read')
    assertEquals(await dataRoute(t, [CLIENT, other]), 200, 'the setting is')
    const page = await (await get(t, PORTAL_PAIRING_PATH, { cookie: await sessionCookie() })).text()
    assertStringIncludes(page, 'it wins over a pairing')
  } finally {
    forgetPortalPairing()
  }
})

test('a pairing made with another Portal is kept but not read, and the page says to pair again', async () => {
  try {
    await savePortalPairing(pairing(DEVICE_ID, 'https://another-portal.example'))
    const t = makeApp()
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 401)
    const html = await (await get(t, PORTAL_PAIRING_PATH, { cookie: await sessionCookie() })).text()
    assertStringIncludes(html, 'was paired with https://another-portal.example, but it signs in with https://portal.example now')
  } finally {
    forgetPortalPairing()
  }
})

// ── Kept in the worlds folder ───────────────────────────────────────────────

test('a kept pairing comes back after a restart, and Unpair keeps it gone', async () => {
  const dir = await scratch()
  try {
    assertEquals(await keepPortalPairingIn(dir), { note: null, warn: false }, 'nothing kept yet')
    const kept = pairing()
    await savePortalPairing(kept)
    forgetPortalPairing() // the restart
    const boot = await keepPortalPairingIn(dir)
    assertEquals(boot.warn, false)
    assertStringIncludes(boot.note ?? '', `Paired with the Companion Account at ${ISSUER} as ${PAIRED}`)
    assertEquals(currentPortalPairing(), kept)

    assertEquals(await removePortalPairing(), kept)
    assert(!(await exists(join(dir, PORTAL_PAIRING_FILE))), 'removed')
    forgetPortalPairing()
    assertEquals(await keepPortalPairingIn(dir), { note: null, warn: false })
    assertEquals(currentPortalPairing(), null)
    assertEquals(await removePortalPairing(), null, 'removing what is not there is no failure')
  } finally {
    forgetPortalPairing()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('the pairing is held in memory: the file removed by hand takes effect at the next start, Unpair on the page at once', async () => {
  const dir = await scratch()
  try {
    await keepPortalPairingIn(dir)
    const t = makeApp()
    await savePortalPairing(pairing())
    await fs.rm(join(dir, PORTAL_PAIRING_FILE))
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 200, 'removed by hand: still in effect until the next start')
    assertEquals(currentPortalPairing()?.deviceId, DEVICE_ID)
    forgetPortalPairing() // the restart
    assertEquals(await keepPortalPairingIn(dir), { note: null, warn: false })
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 401, 'at the next start it is gone')

    // Unpair on the page needs no restart.
    await savePortalPairing(pairing())
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 200)
    const owner = await sessionCookie()
    const res = await quietly(async () => post(t, { form_token: await formToken(t, owner), decision: 'unpair' }, { cookie: owner }))
    assertStringIncludes(await res.text(), '<h1>Unpaired</h1>')
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 401, 'Unpair: at once')
  } finally {
    forgetPortalPairing()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a kept file that holds no pairing is a warning at boot, takes no token, and pairing again writes over it', async () => {
  const dir = await scratch()
  const file = join(dir, PORTAL_PAIRING_FILE)
  try {
    const damaged = [
      '{ not json',
      JSON.stringify({ ...pairing(), audience: `urn:ci:device:${OTHER_DEVICE_ID}` }), // an audience its id does not give
      JSON.stringify([pairing()]),
    ]
    for (const text of damaged) {
      await fs.writeFile(file, text)
      const boot = await keepPortalPairingIn(dir)
      assertEquals(boot.warn, true, text)
      assertStringIncludes(boot.note ?? '', 'Could not read the pairing')
      assertEquals(currentPortalPairing(), null, text)
      assertEquals(portalDeviceAudience(config()), null, `${text}: no token is taken for it`)
    }
    await savePortalPairing(pairing())
    forgetPortalPairing()
    assertEquals((await keepPortalPairingIn(dir)).warn, false, 'written over')
    assertEquals(currentPortalPairing()?.deviceId, DEVICE_ID)

    if (process.platform !== 'win32') {
      // A link planted where the file goes is not followed, though it leads to a good pairing.
      const elsewhere = join(dir, 'elsewhere')
      await fs.writeFile(elsewhere, JSON.stringify(pairing(OTHER_DEVICE_ID)))
      await fs.rm(file)
      await fs.symlink(elsewhere, file)
      const boot = await keepPortalPairingIn(dir)
      assertEquals(boot.warn, true)
      assertEquals(currentPortalPairing(), null)
    }
  } finally {
    forgetPortalPairing()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('parsePortalPairing: only a pairing this module wrote', () => {
  const good = pairing()
  assertEquals(parsePortalPairing(JSON.stringify(good)), good)
  assertEquals(parsePortalPairing(`${JSON.stringify(good)}\n`), good)
  const bad: unknown[] = [
    null, [], 'text', { ...good, deviceId: 'hub-1', audience: 'urn:ci:device:hub-1' }, { ...good, audience: undefined },
    { ...good, portal: `${ISSUER}/path` }, { ...good, portal: 'not a url' }, { ...good, portal: 'ftp://portal.example' },
    { ...good, pairedAt: 'yesterday' }, { ...good, pairedAt: 0 },
    { ...good, pairedBy: 7 }, { ...good, pairedBy: '' }, { ...good, pairedBy: 'a\nb' }, { ...good, pairedBy: 'x'.repeat(257) },
  ]
  for (const value of bad) assertEquals(parsePortalPairing(JSON.stringify(value)), null, JSON.stringify(value))
  assertEquals(parsePortalPairing('{'), null)
  // A pairing kept before the account was noted, or noted as unknown, still loads, with no account.
  const { pairedBy: _, ...old } = good
  assertEquals(parsePortalPairing(JSON.stringify(old)), { ...old, pairedBy: null })
  assertEquals(parsePortalPairing(JSON.stringify({ ...good, pairedBy: null })), { ...good, pairedBy: null })
  assertEquals(parsePortalPairing(JSON.stringify({ ...good, pairedBy: 'x'.repeat(256) }))?.pairedBy, 'x'.repeat(256))
})

test('the pairing is written whole and then renamed into place, so a reader never sees half of one', async () => {
  const dir = await scratch()
  const renames: Array<[string, string]> = []
  const rename = patchable.rename
  patchable.rename = (async (from: string, to: string) => {
    renames.push([from, to])
    await rename.call(fs, from, to)
  }) as typeof fs.rename
  try {
    await keepPortalPairingIn(dir)
    await savePortalPairing(pairing())
    assertEquals(renames.length, 1)
    const [from, to] = renames[0]
    assertEquals(to, join(dir, PORTAL_PAIRING_FILE))
    assertMatch(from, new RegExp(`^${join(dir, PORTAL_PAIRING_FILE).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.\\d+-[0-9a-f]{8}\\.tmp$`))
    assertEquals(await leftovers(dir), [])
  } finally {
    patchable.rename = rename
    forgetPortalPairing()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a write that fails part way leaves no temporary file, keeps the pairing before it, and the page says it is not paired', async () => {
  const dir = await scratch()
  const handles = await fileHandlePrototype(dir)
  const writeFile = handles.writeFile
  try {
    await keepPortalPairingIn(dir)
    await savePortalPairing(pairing())
    handles.writeFile = async () => {
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    }
    const t = makeApp()
    const res = await quietly(async () => callback(t, { state: (await pressPair(t)).state, device_id: OTHER_DEVICE_ID }))
    handles.writeFile = writeFile
    assertEquals(res.status, 500)
    const html = await res.text()
    assertStringIncludes(html, 'Pairing not kept')
    assertStringIncludes(html, 'ENOSPC')
    assertEquals(currentPortalPairing()?.deviceId, DEVICE_ID, 'the pairing before it stays in effect')
    assertEquals((await readKept(dir) as PortalPairing).deviceId, DEVICE_ID, 'and on disk, whole')
    assertEquals(await leftovers(dir), [])
  } finally {
    handles.writeFile = writeFile
    forgetPortalPairing()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('an Unpair that cannot remove the file says so, and the pairing stays in effect rather than come back at the next start', async () => {
  const dir = await scratch()
  const unlink = patchable.unlink
  try {
    await keepPortalPairingIn(dir)
    await savePortalPairing(pairing())
    patchable.unlink = (async () => {
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
    }) as typeof fs.unlink
    const t = makeApp()
    const owner = await sessionCookie()
    const res = await quietly(async () => post(t, { form_token: await formToken(t, owner), decision: 'unpair' }, { cookie: owner }))
    patchable.unlink = unlink
    assertEquals(res.status, 500)
    assertStringIncludes(await res.text(), 'EACCES')
    assertEquals(currentPortalPairing()?.deviceId, DEVICE_ID)
    assertEquals(await dataRoute(t, [CLIENT, PAIRED]), 200)
  } finally {
    patchable.unlink = unlink
    forgetPortalPairing()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

// ── Wiring ──────────────────────────────────────────────────────────────────

test('main.ts reads the kept pairing at boot with sign-in on, before the sign-in routes log what they take; Vite forwards the return', () => {
  const main = readFileSync(new URL('../../../server/main.ts', import.meta.url), 'utf8')
  assertMatch(main, /const BOOT_PAIRING = signInEnabled\(portalAuthConfig\(\)\) \? await keepPortalPairingIn\(WORLDS_DIR\)/)
  const boot = main.indexOf('await keepPortalPairingIn(WORLDS_DIR)')
  const routes = main.indexOf('registerPortalAuth(app, portalAuthConfig(), {')
  assert(boot > 0 && routes > boot, 'the pairing is read before the routes are registered')
  // APP_BASE_URL is the HTTPS page origin on a source checkout (Vite's port), so CI-Portal's return comes to Vite.
  const vite = readFileSync(new URL('../../../vite.config.ts', import.meta.url), 'utf8')
  const proxied = /const PROXIED_ROUTES = \[([\s\S]*?)\]/.exec(vite)?.[1]
  assert(proxied, 'vite.config.ts no longer lists PROXIED_ROUTES in the shape this test reads')
  assertMatch(proxied, /^\s*'\/api\/portal-registration',/m)
  assertEquals(PORTAL_REGISTRATION_CALLBACK_PATH, '/api/portal-registration/callback')
})
