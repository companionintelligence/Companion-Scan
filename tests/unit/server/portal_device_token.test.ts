/**
 * portal_device_token.test.ts — the data routes take a CI-Portal access token as Bearer, with no exchange (the PORTAL
 * SIGN-IN CONTRACT, LOGIN-02; server/portal_auth.ts portalDeviceVerdict). Run: node --test portal_device_token.test.ts
 *
 * Every token here is made by the test with an EdDSA key it generates, never a real one. The Portal's keys are given to
 * the server with usePortalKeys, except in the last test, which serves them from a stub Portal on a loopback port, so
 * nothing leaves the machine.
 */
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto'
import { Hono } from 'hono'
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWK, type JWTPayload, type JWTVerifyGetKey, type KeyLike, SignJWT } from 'jose'
import { test } from 'node:test'
import {
  applianceAudienceFrom,
  bearerClaimsFor,
  configFromEnv,
  DEFAULT_DEVICE_CLIENTS,
  portalDeviceTokensLine,
  portalDeviceVerdict,
  registerPortalAuth,
  requireScanSession,
  SESSION_COOKIE,
  signSession,
  usePortalKeys,
  verifyUrlToken,
  type PortalAuthConfig,
} from '../../../server/portal_auth.ts'
import { forgetSessionRevocations, isSessionRevoked, revokeSession } from '../../../server/session_revocations.ts'
import { ML_DSA_65 } from '../../../server/portal_ml_dsa.ts'
import { assert, assertEquals } from './assert.ts'
import { serveFetch } from './http_server.ts'
import { completion, startQueuedSceneFixture } from './scene_agent_fixture.ts'
import { SIGN_IN_ON } from './server_core_harness.ts'

const ISSUER = 'https://portal.example'
const APPLIANCE = 'urn:ci:device:hub-test-1'
const EMAIL = 'owner@example.com'
const CLIENT = 'companion-unity-scan'
const SECRET = 'device-token-test-secret'
const BASE = 'https://scan.example'

const portalKeys = await generateKeyPair('EdDSA')
const strangerKeys = await generateKeyPair('EdDSA')
const KID = 'test-key-1'
const publicJwk = { ...(await exportJWK(portalKeys.publicKey)), kid: KID, alg: 'EdDSA', use: 'sig' }

/** The Portal's keys, counting how often the server asks for one. */
let keyLookups = 0
const localKeys = createLocalJWKSet({ keys: [publicJwk] })
const countingKeys: JWTVerifyGetKey = (header, token) => {
  keyLookups += 1
  return localKeys(header, token)
}

function config(overrides: Partial<PortalAuthConfig> = {}): PortalAuthConfig {
  return {
    enabled: true,
    issuerUrl: ISSUER,
    clientId: 'ci-web-xr-scan',
    publicBaseUrl: BASE,
    allowedEmails: [EMAIL],
    jwksUri: '',
    audience: ['ci-web-xr-scan'],
    sessionSecret: SECRET,
    sessionTtlSec: 3600,
    applianceAudience: APPLIANCE,
    deviceClients: [CLIENT],
    ...overrides,
  }
}

// The Portal's post-quantum key, published beside the other (ML-DSA-65, RFC 9964).
const mlDsaKeys = generateKeyPairSync('ml-dsa-65')
const otherMlDsaKeys = generateKeyPairSync('ml-dsa-65')
const ML_DSA_KID = 'test-ml-dsa-1'
const mlDsaJwk = { ...mlDsaKeys.publicKey.export({ format: 'jwk' }), kid: ML_DSA_KID, alg: ML_DSA_65, use: 'sig' } as JWK

usePortalKeys(config(), countingKeys, [mlDsaJwk])

interface TokenOptions {
  aud?: string | string[]
  iss?: string
  sub?: string
  /** Seconds since the epoch; null leaves exp out. */
  exp?: number | null
  /** null leaves the jti out. */
  jti?: string | null
  /** Claims to set or, with undefined, to leave out. */
  claims?: Record<string, unknown>
  signer?: KeyLike
}

/** An access token shaped like the one CI-Portal issues a device app (jwtAccessToken.ts), signed by the test's key. */
async function portalToken(options: TokenOptions = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const payload: JWTPayload = {
    azp: CLIENT,
    client_id: CLIENT,
    scope: 'openid email profile',
    email: EMAIL,
    email_verified: true,
    name: 'Test Owner',
    ci_appliance_binding: 2,
  }
  for (const [key, value] of Object.entries(options.claims ?? {})) {
    if (value === undefined) delete payload[key]
    else payload[key] = value
  }
  const jwt = new SignJWT(payload)
    .setProtectedHeader({ alg: 'EdDSA', kid: KID, typ: 'JWT' })
    .setIssuer(options.iss ?? ISSUER)
    .setSubject(options.sub ?? 'portal-user-1')
    .setAudience(options.aud ?? [CLIENT, APPLIANCE])
    .setIssuedAt(now)
  if (options.exp !== null) jwt.setExpirationTime(options.exp ?? now + 3600)
  if (options.jti !== null) jwt.setJti(options.jti ?? crypto.randomUUID())
  return await jwt.sign(options.signer ?? portalKeys.privateKey)
}

/** `token`'s claims signed ML-DSA-65, as the Portal does it: the same payload under another header (mlDsaTokens.ts). */
function mlDsaToken(token: string, key: KeyObject = mlDsaKeys.privateKey, header: Record<string, unknown> = {}): string {
  const head = Buffer.from(JSON.stringify({ alg: ML_DSA_65, kid: ML_DSA_KID, ...header })).toString('base64url')
  const input = `${head}.${token.split('.')[1]}`
  return `${input}.${sign(null, Buffer.from(input), key).toString('base64url')}`
}

// ── Configuration ───────────────────────────────────────────────────────────

test('applianceAudienceFrom: PORTAL_APPLIANCE_AUDIENCE wins, a bare id becomes a URN, else HUB_DEVICE_ID, else none', () => {
  assertEquals(applianceAudienceFrom('urn:ci:device:sh-1234', 'hub-1'), 'urn:ci:device:sh-1234', 'a URN as it is')
  assertEquals(applianceAudienceFrom('sh-1234', undefined), 'urn:ci:device:sh-1234', 'a bare id made into one')
  assertEquals(applianceAudienceFrom(undefined, 'hub-1'), 'urn:ci:device:hub-1', "the Hub's device id")
  assertEquals(applianceAudienceFrom('  ', ' hub-1 '), 'urn:ci:device:hub-1', 'blank is unset, and both are trimmed')
  assertEquals(applianceAudienceFrom(undefined, undefined), null, 'neither')
  assertEquals(applianceAudienceFrom('urn:ci:device:', undefined), null, 'a URN that names nothing')
  assertEquals(applianceAudienceFrom('a b', 'hub-1'), null, 'a set value that cannot be an audience is none, never the Hub id')
  assertEquals(applianceAudienceFrom('a,b', undefined), null, 'not a list')
})

test('configFromEnv: the appliance and the device clients, with companion-unity-scan by default', () => {
  const env = (values: Record<string, string>) => (k: string) => values[k]
  const hub = configFromEnv(env({ PORTAL_OIDC_ENABLED: '1', OIDC_ISSUER_URL: ISSUER, HUB_DEVICE_ID: 'hub-9' }))
  assertEquals(hub.applianceAudience, 'urn:ci:device:hub-9')
  assertEquals(hub.deviceClients, [...DEFAULT_DEVICE_CLIENTS])
  assertEquals(DEFAULT_DEVICE_CLIENTS, ['companion-unity-scan'])
  const own = configFromEnv(env({ PORTAL_APPLIANCE_AUDIENCE: 'sh-5', PORTAL_DEVICE_CLIENTS: ' companion-unity-scan , companion-scan-quest ' }))
  assertEquals(own.applianceAudience, 'urn:ci:device:sh-5')
  assertEquals(own.deviceClients, ['companion-unity-scan', 'companion-scan-quest'])
  const none = configFromEnv(env({ PORTAL_DEVICE_CLIENTS: ' , ' }))
  assertEquals(none.applianceAudience, null, 'no appliance: no Portal token on the data routes')
  assertEquals(none.deviceClients, ['companion-unity-scan'], 'a list with no entries is the default')
})

test('the boot line says which tokens the data routes take, or why none', () => {
  assert(portalDeviceTokensLine(config()).includes(APPLIANCE), 'names the appliance')
  assert(portalDeviceTokensLine(config()).includes(CLIENT), 'names the client')
  assert(portalDeviceTokensLine(config({ applianceAudience: null })).includes('PORTAL_APPLIANCE_AUDIENCE'), 'says what to set')
  // Outside a Hub the value is the Portal's: a Scan server entry's resource value (README "Portal device tokens").
  assert(portalDeviceTokensLine(config({ applianceAudience: null })).includes('as a Companion Scan server'), 'says where the value comes from')
  // A CI-Portal without Companion Scan servers can neither pair nor add one by hand (README "A server outside a Hub").
  assert(portalDeviceTokensLine(config({ applianceAudience: null })).includes('with a CI-Portal that has Companion Scan servers'), 'says what the Portal needs')
  assert(portalDeviceTokensLine(config({ applianceAudience: null })).includes('/authenticate/device works either way'), 'and the way in until then')
  assert(portalDeviceTokensLine(config({ enabled: false })).includes('sign-in is off'), 'sign-in off')
  assert(portalDeviceTokensLine(config({ allowedEmails: [] })).includes('admits nobody'), 'an empty allowlist')
})

// ── The verdict ─────────────────────────────────────────────────────────────

test('a token that names this appliance is taken: the person, its own expiry, and a session id from its jti', async () => {
  const exp = Math.floor(Date.now() / 1000) + 1800
  const verdict = await portalDeviceVerdict(await portalToken({ exp, jti: 'jti-1' }), config())
  assert(verdict !== null && 'claims' in verdict, JSON.stringify(verdict))
  assertEquals(verdict.claims, { sub: 'portal-user-1', email: EMAIL, name: 'Test Owner', exp, sid: 'portal:jti-1', via: 'portal-device' })
  const bare = await portalDeviceVerdict(await portalToken({ aud: APPLIANCE }), config())
  assert(bare !== null && 'claims' in bare, 'an aud that is the appliance alone')
  const authIssuer = await portalDeviceVerdict(await portalToken({ iss: `${ISSUER}/api/auth` }), config())
  assert(authIssuer !== null && 'claims' in authIssuer, "the Better-Auth jwt plugin's issuer, as whoami takes it")
})

test('not a token for this server: no appliance named, another appliance, expired, another issuer or key, no expiry', async () => {
  const cfg = config()
  const cases: Array<[string, Promise<string>]> = [
    ['no appliance named', portalToken({ aud: [CLIENT] })],
    ['another appliance', portalToken({ aud: [CLIENT, 'urn:ci:device:hub-other'] })],
    ['an appliance that only starts the same', portalToken({ aud: [CLIENT, `${APPLIANCE}0`] })],
    ['expired', portalToken({ exp: Math.floor(Date.now() / 1000) - 60 })],
    ['another issuer', portalToken({ iss: 'https://evil.example' })],
    ['signed by another key', portalToken({ signer: strangerKeys.privateKey })],
    ['no expiry', portalToken({ exp: null })],
  ]
  for (const [what, token] of cases) assertEquals(await portalDeviceVerdict(await token, cfg), null, what)
  for (const junk of ['', 'not-a-jwt', 'a.b', 'a.b.c', await signSession({ sub: 's', email: EMAIL, exp: 9e9 }, SECRET)]) {
    assertEquals(await portalDeviceVerdict(junk, cfg), null, `junk ${junk.slice(0, 12)}`)
  }
})

test('an ML-DSA-65 token is taken as an Ed25519 one is, with the same checks on its claims', async () => {
  const exp = Math.floor(Date.now() / 1000) + 1800
  const verdict = await portalDeviceVerdict(mlDsaToken(await portalToken({ exp, jti: 'jti-pq' })), config())
  assert(verdict !== null && 'claims' in verdict, JSON.stringify(verdict))
  assertEquals(verdict.claims, { sub: 'portal-user-1', email: EMAIL, name: 'Test Owner', exp, sid: 'portal:jti-pq', via: 'portal-device' })

  const good = mlDsaToken(await portalToken())
  const [head, , signature] = good.split('.')
  const cases: Array<[string, string]> = [
    ['expired', mlDsaToken(await portalToken({ exp: Math.floor(Date.now() / 1000) - 60 }))],
    ['no expiry', mlDsaToken(await portalToken({ exp: null }))],
    ['another issuer', mlDsaToken(await portalToken({ iss: 'https://evil.example' }))],
    ['another appliance', mlDsaToken(await portalToken({ aud: [CLIENT, 'urn:ci:device:hub-other'] }))],
    ['another key', mlDsaToken(await portalToken(), otherMlDsaKeys.privateKey)],
    ['a key id the Portal does not publish', mlDsaToken(await portalToken(), mlDsaKeys.privateKey, { kid: 'unknown' })],
    ['a critical header', mlDsaToken(await portalToken(), mlDsaKeys.privateKey, { crit: ['b64'], b64: false })],
    ['other claims under a good signature', `${head}.${(await portalToken({ sub: 'someone-else' })).split('.')[1]}.${signature}`],
    ['a signature cut short', good.slice(0, -8)],
    ['no signature', `${good.split('.').slice(0, 2).join('.')}.`],
    ['an Ed25519 signature under its header', `${good.split('.').slice(0, 2).join('.')}.${(await portalToken()).split('.')[2]}`],
  ]
  for (const [what, token] of cases) assertEquals(await portalDeviceVerdict(token, config()), null, what)
  const refused = await portalDeviceVerdict(mlDsaToken(await portalToken({ claims: { email_verified: false } })), config())
  assert(refused !== null && 'refused' in refused, 'an unverified email')
})

test('no Ed25519 token is taken unless PORTAL_ML_DSA_REQUIRED=off, and the log says why once', async () => {
  const setting = (value?: string) => configFromEnv((k) => k === 'PORTAL_ML_DSA_REQUIRED' ? value : undefined).requireMlDsa
  assertEquals([undefined, '', 'on', 'false', ' OFF '].map(setting), [true, true, true, true, false])
  const cfg = config({ requireMlDsa: true })
  const lines: string[] = []
  const warn = console.warn
  console.warn = (line: string) => { lines.push(line) }
  try {
    for (let i = 0; i < 3; i++) assertEquals(await portalDeviceVerdict(await portalToken(), cfg), null)
  } finally {
    console.warn = warn
  }
  assertEquals(lines.length, 1)
  assert(lines[0].includes('PORTAL_ML_DSA_REQUIRED'), lines[0])
  const taken = await portalDeviceVerdict(mlDsaToken(await portalToken()), cfg)
  assert(taken !== null && 'claims' in taken, 'an ML-DSA-65 one')
})

test('a token for this appliance is refused for its client, an unverified email, or an email off the allowlist', async () => {
  const cases: Array<[string, Promise<string>]> = [
    ['another client', portalToken({ claims: { azp: 'ci-web-xr-scan' } })],
    ['no azp', portalToken({ claims: { azp: undefined } })],
    ['email_verified false', portalToken({ claims: { email_verified: false } })],
    ['email_verified absent', portalToken({ claims: { email_verified: undefined } })],
    ['email_verified as a string', portalToken({ claims: { email_verified: 'true' } })],
    ['no email', portalToken({ claims: { email: undefined } })],
    ['off the allowlist', portalToken({ claims: { email: 'someone@example.com' } })],
  ]
  for (const [what, token] of cases) {
    const verdict = await portalDeviceVerdict(await token, config())
    assert(verdict !== null && 'refused' in verdict, `${what}: ${JSON.stringify(verdict)}`)
  }
  const listed = await portalDeviceVerdict(await portalToken({ claims: { azp: 'companion-scan-quest' } }), config({ deviceClients: ['companion-scan-quest'] }))
  assert(listed !== null && 'claims' in listed, 'a client PORTAL_DEVICE_CLIENTS lists')
})

test('the allowlist stays a second check, fail-closed: with it empty no Portal token gets in, as no session does', async () => {
  const empty = config({ allowedEmails: [] })
  const verdict = await portalDeviceVerdict(await portalToken(), empty)
  assert(verdict !== null && 'refused' in verdict, `an empty list admits nobody: ${JSON.stringify(verdict)}`)
  assertEquals(await bearerClaimsFor(await portalToken(), empty), null, 'the guard reads it so too')
  const session = await signSession({ sub: 's', email: EMAIL, exp: Math.floor(Date.now() / 1000) + 60 }, SECRET)
  assertEquals(await bearerClaimsFor(session, empty), null, 'nor an HMAC session, as before')
})

test('with no appliance, or sign-in off, no Portal token is taken, and the keys are never asked', async () => {
  const token = await portalToken()
  keyLookups = 0
  assertEquals(await portalDeviceVerdict(token, config({ applianceAudience: null })), null, 'no appliance')
  assertEquals(await portalDeviceVerdict(token, config({ applianceAudience: undefined })), null, 'a config from before')
  assertEquals(await portalDeviceVerdict(token, config({ enabled: false })), null, 'sign-in off')
  assertEquals(await portalDeviceVerdict(token, config({ issuerUrl: '' })), null, 'no issuer')
  assertEquals(await portalDeviceVerdict(await portalToken({ aud: [CLIENT, 'urn:ci:device:hub-other'] }), config()), null)
  assertEquals(keyLookups, 0, 'a token that names another appliance never makes the server fetch keys')
})

test('a Portal token signed out on this server is not taken until it expires', async () => {
  try {
    const exp = Math.floor(Date.now() / 1000) + 600
    const token = await portalToken({ exp, jti: 'jti-signed-out' })
    await revokeSession('portal:jti-signed-out', exp)
    assertEquals(await portalDeviceVerdict(token, config()), null)
    const another = await portalDeviceVerdict(await portalToken({ jti: 'jti-other' }), config())
    assert(another !== null && 'claims' in another, 'another token of the same person')
  } finally {
    forgetSessionRevocations()
  }
})

test("bearerClaimsFor: this server's session first, then a Portal device token", async () => {
  const session = await signSession({ sub: 's-1', email: EMAIL, exp: Math.floor(Date.now() / 1000) + 60 }, SECRET)
  assertEquals((await bearerClaimsFor(session, config()))?.sub, 's-1')
  assertEquals((await bearerClaimsFor(await portalToken(), config()))?.via, 'portal-device')
  assertEquals(await bearerClaimsFor('junk', config()), null)
})

// ── The guard ───────────────────────────────────────────────────────────────

function guarded(cfg: PortalAuthConfig): Hono {
  const app = new Hono()
  const guard = requireScanSession(cfg)
  app.use('/scans', guard)
  app.use('/scans/*', guard)
  app.use('/events', guard)
  app.get('/scans', (c) => c.json([]))
  app.get('/scans/:name', (c) => c.json({ name: c.req.param('name') }))
  app.get('/events', (c) => c.text('upgrade'))
  return app
}

test('guard: a Portal device token as Bearer reaches a data route; in the cookie or the URL it does not', async () => {
  const token = await portalToken()
  const app = guarded(config())
  assertEquals((await app.request('/scans', { headers: { authorization: `Bearer ${token}` } })).status, 200, 'Bearer')
  assertEquals((await app.request('/scans', { headers: { cookie: `${SESSION_COOKIE}=${token}` } })).status, 401, "the cookie is this server's session only")
  assertEquals((await app.request(`/scans?token=${token}`)).status, 401, 'a token in the URL is a URL token or nothing (A-03)')
  const refused = await portalToken({ claims: { email_verified: false } })
  assertEquals((await app.request('/scans', { headers: { authorization: `Bearer ${refused}` } })).status, 401, 'refused')
  const none = guarded(config({ applianceAudience: null }))
  assertEquals((await none.request('/scans', { headers: { authorization: `Bearer ${token}` } })).status, 401, 'no appliance')
})

// ── The sign-in routes ──────────────────────────────────────────────────────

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

/** The sign-in routes and a guarded data route, as main.ts puts them together. */
function signInApp(cfg: PortalAuthConfig): Hono {
  const app = guarded(cfg)
  registerPortalAuth(app, cfg, { fetch: metadataOnly(cfg.issuerUrl) })
  return app
}

test('whoami: a Portal device token answers via portal-device; a refused one is 403', async () => {
  const app = signInApp(config())
  const ok = await app.request(`${BASE}/authenticate/whoami`, { headers: { authorization: `Bearer ${await portalToken()}` } })
  assertEquals(ok.status, 200)
  assertEquals(await ok.json(), { sub: 'portal-user-1', email: EMAIL, name: 'Test Owner', via: 'portal-device' })
  for (const claims of [{ azp: 'someone-else' }, { email_verified: false }, { email: 'someone@example.com' }]) {
    const res = await app.request(`${BASE}/authenticate/whoami`, { headers: { authorization: `Bearer ${await portalToken({ claims })}` } })
    assertEquals(res.status, 403, JSON.stringify(claims))
  }
})

test('url-token: one made from a Portal device token ends no later than it, and opens only while its account is allowlisted and Portal tokens are taken', async () => {
  const cfg = config()
  const app = signInApp(cfg)
  const exp = Math.floor(Date.now() / 1000) + 90
  const res = await app.request(`${BASE}/authenticate/url-token`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await portalToken({ exp, jti: 'jti-url' })}`, 'content-type': 'application/json' },
    body: JSON.stringify({ path: '/scans/shot-1.', use: 'get' }),
  })
  assertEquals(res.status, 200)
  const { token, expiresIn } = await res.json() as { token: string; expiresIn: number }
  assert(expiresIn <= 90, `never past the Portal token: ${expiresIn}`)
  const claims = await verifyUrlToken(token, SECRET)
  assertEquals(claims?.via, 'portal-device')
  assertEquals(claims?.sid, 'portal:jti-url')
  assertEquals((await app.request(`/scans/shot-1.las?token=${token}`)).status, 200, 'at the guard')
  assertEquals((await guarded(config({ applianceAudience: null })).request(`/scans/shot-1.las?token=${token}`)).status, 401,
    'not once the server stops taking Portal tokens')
  assertEquals((await guarded(config({ allowedEmails: ['someone@example.com'] })).request(`/scans/shot-1.las?token=${token}`)).status, 401,
    'not once its account is off the allowlist')
})

test('logout: signing out with a Portal device token ends it here, and the URL tokens made from it', async () => {
  try {
    const app = signInApp(config())
    const token = await portalToken({ jti: 'jti-logout' })
    const bearer = { authorization: `Bearer ${token}` }
    const url = await app.request(`${BASE}/authenticate/url-token`, {
      method: 'POST',
      headers: { ...bearer, 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/scans', use: 'get' }),
    })
    const urlToken = (await url.json() as { token: string }).token
    assertEquals((await app.request(`/scans?token=${urlToken}`)).status, 200, 'before')
    const out = await app.request(`${BASE}/authenticate/logout`, { method: 'POST', headers: bearer })
    assertEquals(out.status, 200)
    assertEquals(await out.json(), { ok: true, revoked: true })
    assert(isSessionRevoked('portal:jti-logout'), 'listed by its jti')
    assertEquals((await app.request('/scans', { headers: bearer })).status, 401, 'the guard')
    assertEquals((await app.request(`${BASE}/authenticate/whoami`, { headers: bearer })).status, 401, 'whoami')
    assertEquals((await app.request(`/scans?token=${urlToken}`)).status, 401, 'a URL token made from it')
  } finally {
    forgetSessionRevocations()
  }
})

// ── Against a Portal's published keys ───────────────────────────────────────

test('Scan Unity needs the selected appliance for session creation, model discovery and live Ask', async t => {
  const portal = await serveFetch(req => new URL(req.url).pathname === '/jwks'
    ? Response.json({ keys: [mlDsaJwk] }) : new Response(null, { status: 404 }))
  t.after(portal.close)
  const fx = await startQueuedSceneFixture({
    ...SIGN_IN_ON, OIDC_ISSUER_URL: portal.url, PORTAL_OIDC_JWKS_URI: portal.url + '/jwks',
    PORTAL_APPLIANCE_AUDIENCE: APPLIANCE, SCAN_AGENT_MODELS: 'chat:9b',
  })
  t.after(fx.stop)
  const tokenFor = async (aud: string) => ({
    bearer: mlDsaToken(await portalToken({ iss: portal.url, aud: [CLIENT, aud] })),
  })
  const other = await tokenFor('urn:ci:device:other')
  const selected = await tokenFor(APPLIANCE)
  const question = {
    modelId: 'chat:9b', question: 'Tell me a short poem about this room.',
    live: { observations: [], truncated: false, tracking: true, photos: 0, planes: null },
  }
  assertEquals((await fx.server.post('/sessions', {}, other)).status, 401)
  assertEquals((await fx.server.get('/capture/ask/models', other)).status, 401)
  assertEquals((await fx.server.post('/capture/ask', question, other)).status, 401)
  assertEquals(fx.requests.length, 0)
  assertEquals((await fx.server.post('/sessions', {}, selected)).status, 201)
  assertEquals((await fx.server.get('/capture/ask/models', selected)).json(), {
    defaultModel: 'chat:4b', models: ['chat:4b', 'chat:9b'],
  })
  fx.replies.push(async () => ({ data: completion('Light can tell a quiet story.') }))
  assertEquals((await fx.server.post('/capture/ask', question, selected)).status, 200)
  assertEquals(fx.requests.map(r => r.body.model), ['chat:9b'])
})

test('the keys come from the JWKS the Portal publishes, found through its metadata', async () => {
  let jwksReads = 0
  const portal = await serveFetch((req) => {
    const u = new URL(req.url)
    if (u.pathname === '/api/auth/.well-known/openid-configuration') {
      return Response.json({
        issuer: u.origin,
        authorization_endpoint: `${u.origin}/api/auth/oauth2/authorize`,
        token_endpoint: `${u.origin}/api/auth/oauth2/token`,
        userinfo_endpoint: `${u.origin}/api/auth/oauth2/userinfo`,
        jwks_uri: `${u.origin}/api/auth/jwks`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
      })
    }
    if (u.pathname === '/api/auth/jwks') {
      jwksReads += 1
      return Response.json({ keys: [publicJwk, mlDsaJwk] })
    }
    return new Response('not found', { status: 404 })
  })
  try {
    const cfg = config({ issuerUrl: portal.url })
    const good = await portalDeviceVerdict(await portalToken({ iss: portal.url }), cfg)
    assert(good !== null && 'claims' in good, JSON.stringify(good))
    assertEquals(await portalDeviceVerdict(await portalToken({ iss: portal.url, signer: strangerKeys.privateKey }), cfg), null, 'not its key')
    // A second server that has read no key yet: an ML-DSA-65 token makes it fetch them, once.
    const fresh = config({ issuerUrl: portal.url, jwksUri: `${portal.url}/api/auth/jwks` })
    const readsBefore = jwksReads
    for (let i = 0; i < 2; i++) {
      const postQuantum = await portalDeviceVerdict(mlDsaToken(await portalToken({ iss: portal.url })), fresh)
      assert(postQuantum !== null && 'claims' in postQuantum, JSON.stringify(postQuantum))
    }
    assertEquals(jwksReads, readsBefore + 1)
    // whoami's own check, of a token for this app rather than its appliance.
    const app = new Hono()
    registerPortalAuth(app, fresh, {})
    const asApp = await portalToken({ iss: portal.url, aud: 'ci-web-xr-scan' })
    const whoami = async (token: string) => (await app.request(`${BASE}/authenticate/whoami`, { headers: { Authorization: `Bearer ${token}` } })).status
    assertEquals([await whoami(asApp), await whoami(mlDsaToken(asApp))], [200, 200])
    fresh.requireMlDsa = true
    assertEquals([await whoami(asApp), await whoami(mlDsaToken(asApp))], [401, 200])
    assert(jwksReads >= 1, 'read from the published JWKS')
  } finally {
    await portal.close()
  }
})

for (const alg of ['EdDSA', ML_DSA_65]) test(`Portal browser device approval (${alg}) is audience-bound, single use, and cannot approve a second session`, async () => {
  const cfg = config({ requireMlDsa: alg === ML_DSA_65 })
  let time = Date.now()
  let polls = 0
  let revoked = false
  const ed25519 = await portalToken()
  const grant = alg === ML_DSA_65 ? mlDsaToken(ed25519) : ed25519
  const app = new Hono()
  registerPortalAuth(app, cfg, {
    now: () => time,
    fetch: async (input, init) => {
      const path = String(input)
      if (path === ISSUER + '/api/auth/device/code') {
        assertEquals(init?.redirect, 'error')
        assertEquals(JSON.parse(String(init?.body)).client_id, CLIENT)
        return Response.json({ user_code: 'ABCDEFGH', device_code: 'A'.repeat(43), expires_in: 300, interval: 5,
          verification_uri_complete: 'https://untrusted.invalid/' })
      }
      if (path === ISSUER + '/api/auth/device/token') {
        polls++
        if (polls === 1) return Response.json({ error: 'slow_down' }, { status: 400 })
        return Response.json({ access_token: grant, refresh_token: 'should-never-reach-the-browser' })
      }
      if (path === ISSUER + '/api/auth/oauth2/revoke') {
        revoked = new URLSearchParams(String(init?.body)).get('token') === grant
        return Response.json({})
      }
      return new Response(null, { status: 404 })
    },
  })
  app.use('/private', requireScanSession(cfg))
  app.get('/private', c => c.text('ok'))
  const post = (path: string, body: object, cookie = '') => app.request(BASE + '/authenticate/pair/' + path, {
    method: 'POST', headers: { Origin: BASE, 'X-Scan-Pair': '1', 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(body),
  })
  const owner = SESSION_COOKIE + '=' + await signSession({ sid: 'qr-owner', sub: 'person', email: EMAIL, exp: Math.floor(time / 1000) + 3600 }, SECRET)
  const { invite } = await (await post('start', { mode: 'portal' }, owner)).json()
  const native = await (await post('join', { invite, client: 'quest', routes: true })).json()
  assertEquals(native.portal, ISSUER)
  assertEquals(native.audience, APPLIANCE)
  assertEquals((await post('cancel', { deviceCode: native.deviceCode })).status, 204)
  const { deviceCode, verificationUriComplete } = await (await post('browser', { mode: 'portal' })).json()
  assertEquals(verificationUriComplete, ISSUER + '/device?user_code=ABCDEFGH')
  assert(deviceCode !== 'A'.repeat(43), 'Portal polling secret stays at the server')
  time += 5000
  assertEquals((await post('token', { deviceCode })).status, 202)
  time += 5000
  assertEquals((await post('token', { deviceCode })).status, 202)
  assertEquals(polls, 1)
  time += 5000
  const res = await post('token', { deviceCode })
  assertEquals(res.status, 200)
  assertEquals(await res.json(), { ok: true })
  const cookie = res.headers.get('set-cookie')!.split(';')[0]
  assert(!cookie.includes('should-never-reach-the-browser'), 'no refresh secret in the cookie')
  // Browsers drop a cookie over 4,096 bytes, and an ML-DSA-65 token alone is longer than that.
  assert(cookie.length < 2000, `the cookie is ${cookie.length} bytes`)
  const sealed = Buffer.from(decodeURIComponent(cookie).split('device:')[1].split('.')[0], 'base64url').toString()
  assert(!sealed.includes(grant.split('.')[2]), 'the token itself stays at the server')
  assertEquals((await post('token', { deviceCode })).status, 410)
  const auth = (path: string, method = 'GET') => app.request(BASE + path, { method, headers: { Cookie: cookie } })
  assertEquals((await auth('/private')).status, 200)
  assertEquals((await (await auth('/authenticate/whoami')).json()).via, 'portal-device')
  assertEquals((await post('start', {}, cookie)).status, 401)
  cfg.applianceAudience = 'urn:ci:device:other'
  assertEquals((await auth('/private')).status, 401)
  cfg.applianceAudience = APPLIANCE
  // Each check a token gets, the cookie's claims get again, and the server's switch reaches it too.
  cfg.allowedEmails = []
  assertEquals((await auth('/private')).status, 401)
  cfg.allowedEmails = [EMAIL]
  cfg.issuerUrl = 'https://other-portal.example'
  assertEquals((await auth('/private')).status, 401)
  cfg.issuerUrl = ISSUER
  cfg.requireMlDsa = true
  assertEquals((await auth('/private')).status, alg === ML_DSA_65 ? 200 : 401)
  cfg.requireMlDsa = alg === ML_DSA_65
  const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)]
  const altered = await app.request(BASE + '/private', { headers: { Cookie: `${name}=${value.slice(0, -4)}AAAA` } })
  assertEquals(altered.status, 401)
  assertEquals((await auth('/authenticate/logout', 'POST')).status, 200)
  assert(revoked, 'revoked at Portal')
  assertEquals((await auth('/private')).status, 401)
})
