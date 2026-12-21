/**
 * device_sign_in.test.ts — sign in with a code (server/device_sign_in.ts). Run: node --test device_sign_in.test.ts
 *
 * The routes are driven through registerPortalAuth with app.request(), a clock the test moves, and a stub that serves
 * only the Portal's metadata, so nothing leaves the machine. The approving browser's session is a signed session
 * cookie, made the way the web sign-in makes one.
 */
import { Hono } from 'hono'
import { test } from 'node:test'
import {
  cleanDeviceText,
  CODE_REQUESTS_PER_WINDOW,
  DEVICE_CLIENTS,
  DEVICE_CODE_TTL_MS,
  DEVICE_GRANT_TYPE,
  formatUserCode,
  generateDeviceCode,
  generateUserCode,
  hashDeviceCode,
  MAX_PENDING_CODES,
  normalizeUserCode,
  USER_CODE_ALPHABET,
  USER_CODE_LENGTH,
} from '../../../server/device_sign_in.ts'
import {
  registerPortalAuth,
  SESSION_COOKIE,
  signSession,
  verifySession,
  type PortalAuthConfig,
} from '../../../server/portal_auth.ts'
import { forgetSessionRevocations } from '../../../server/session_revocations.ts'

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`assertion failed: ${msg}`)
}
function assertEquals<T>(a: T, b: T, msg?: string) {
  if (a !== b) throw new Error(`${msg ?? 'assertEquals'}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`)
}

const BASE = 'https://scan.example'
const ISSUER = 'https://portal.example'
const SECRET = 'device-test-secret'
const OWNER = 'owner@example.com'
const CLIENT = 'companion-unity-scan'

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
  /** The test's clock, in ms. Starts at the real time so signed tokens verify against the real clock too. */
  clock: { ms: number }
}

function makeApp(opts: { enabled?: boolean; allowed?: string[] } = {}): TestApp {
  const clock = { ms: Date.now() }
  const cfg: PortalAuthConfig = {
    enabled: opts.enabled ?? true,
    issuerUrl: ISSUER,
    clientId: 'ci-web-xr-scan',
    publicBaseUrl: BASE,
    allowedEmails: opts.allowed ?? [OWNER],
    jwksUri: '',
    audience: ['ci-web-xr-scan'],
    sessionSecret: SECRET,
    sessionTtlSec: 7 * 24 * 3600,
  }
  const app = new Hono()
  registerPortalAuth(app, cfg, {
    fetch: metadataOnly(ISSUER),
    now: () => clock.ms,
  })
  return { app, clock }
}

function envFrom(address: string) {
  return { incoming: { socket: { remoteAddress: address } } }
}

interface CodeResponse {
  device_code: string
  user_code: string
  verification_uri: string
  verification_uri_complete: string
  expires_in: number
  interval: number
}

function requestCode(t: TestApp, body: unknown = { client_id: CLIENT, device_name: 'Quest 3', device_platform: 'Android 14' },
  address = '10.0.0.1'): Promise<Response> {
  return Promise.resolve(t.app.request(`${BASE}/authenticate/device/code`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }, envFrom(address)))
}

async function newCode(t: TestApp, body?: unknown): Promise<CodeResponse> {
  const res = await requestCode(t, body)
  assertEquals(res.status, 200, 'code request')
  return await res.json() as CodeResponse
}

function poll(t: TestApp, deviceCode: string, clientId = CLIENT, grantType = DEVICE_GRANT_TYPE): Promise<Response> {
  return Promise.resolve(t.app.request(`${BASE}/authenticate/device/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant_type: grantType, device_code: deviceCode, client_id: clientId }),
  }, envFrom('10.0.0.1')))
}

async function pollError(t: TestApp, deviceCode: string, clientId = CLIENT): Promise<string> {
  const res = await poll(t, deviceCode, clientId)
  assertEquals(res.status, 400, 'a poll that is not approved is a 400')
  return ((await res.json()) as { error: string }).error
}

async function sessionCookie(email = OWNER): Promise<string> {
  const token = await signSession({ sub: 'portal-user-1', email, name: 'Test User', exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET)
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}`
}

function approvalPage(t: TestApp, query: string, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(t.app.request(`${BASE}/authenticate/device${query}`, { headers }, envFrom('10.0.0.2')))
}

function formTokenIn(html: string): string {
  const match = html.match(/name="form_token" value="([^"]+)"/)
  assert(match, 'the consent page carries a form token')
  return match[1]
}

function decide(t: TestApp, cookie: string, fields: Record<string, string>, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(t.app.request(`${BASE}/authenticate/device`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, 'sec-fetch-site': 'same-origin', ...headers },
    body: new URLSearchParams(fields).toString(),
  }, envFrom('10.0.0.2')))
}

/** Opens the consent page for a code as the owner and approves it with both boxes ticked. */
async function approve(t: TestApp, code: CodeResponse): Promise<Response> {
  const cookie = await sessionCookie()
  const pageRes = await approvalPage(t, `?user_code=${code.user_code}`, { cookie })
  assertEquals(pageRes.status, 200, 'consent page')
  const token = formTokenIn(await pageRes.text())
  return await decide(t, cookie, {
    user_code: code.user_code, form_token: token, decision: 'approve', on_my_device: 'yes', i_started: 'yes',
  })
}

// ── Codes ───────────────────────────────────────────────────────────────────

test('user codes: 8 letters from the 22-letter alphabet, no digits and no I, L, O or U', () => {
  assertEquals(USER_CODE_ALPHABET.length, 22)
  for (const banned of 'ILOU0123456789') assert(!USER_CODE_ALPHABET.includes(banned), `alphabet leaves out ${banned}`)
  const seen = new Set<string>()
  for (let i = 0; i < 500; i++) {
    const code = generateUserCode()
    assertEquals(code.length, USER_CODE_LENGTH, 'length')
    for (const ch of code) assert(USER_CODE_ALPHABET.includes(ch), `letter ${ch} is in the alphabet`)
    seen.add(code)
  }
  assert(seen.size > 495, 'codes do not repeat in practice')
})

test('user codes: shown grouped, and folded back from whatever was typed', () => {
  assertEquals(formatUserCode('WDJBMJHT'), 'WDJB-MJHT')
  assertEquals(normalizeUserCode(' wdjb-mjht '), 'WDJBMJHT')
  assertEquals(normalizeUserCode('WDJB MJHT'), 'WDJBMJHT')
  // Letters outside the alphabet are dropped, so a typo reads as an invalid code rather than a different valid one.
  assertEquals(normalizeUserCode('WDJ0-OMJHT'), 'WDJMJHT')
  assertEquals(normalizeUserCode(''), '')
})

test('device codes: 43 base64url characters, kept only as a SHA-256 hex digest', async () => {
  const code = generateDeviceCode()
  assert(/^[A-Za-z0-9_-]{43}$/.test(code), `shape: ${code}`)
  assert(generateDeviceCode() !== code, 'unique')
  const hash = await hashDeviceCode(code)
  assert(/^[0-9a-f]{64}$/.test(hash), 'hex digest')
  assertEquals(await hashDeviceCode(code), hash, 'stable')
})

test('device text: invisible and reordering characters go, and it is cut to 64 code points', () => {
  const rlo = String.fromCodePoint(0x202e)
  const zwsp = String.fromCodePoint(0x200b)
  const lineSep = String.fromCodePoint(0x2028)
  assertEquals(cleanDeviceText(`Quest${zwsp}3${rlo}evil${lineSep}\n\tok`), 'Quest 3 evil ok')
  assertEquals(cleanDeviceText(42), '')
  assertEquals(cleanDeviceText(undefined), '')
  const long = 'x'.repeat(80)
  assertEquals(cleanDeviceText(long).length, 64)
  const emoji = String.fromCodePoint(0x1f600)
  const cut = cleanDeviceText(emoji.repeat(70))
  assertEquals(Array.from(cut).length, 64, 'counted in code points, never splitting one')
})

// ── Asking for a code ───────────────────────────────────────────────────────

test('code: the answer has the RFC 8628 shape and points at this server’s approval page', async () => {
  const t = makeApp()
  const res = await requestCode(t)
  assertEquals(res.status, 200)
  assertEquals(res.headers.get('cache-control'), 'no-store')
  const body = await res.json() as CodeResponse
  assert(/^[A-Za-z0-9_-]{43}$/.test(body.device_code), 'device code shape')
  assertEquals(body.user_code.length, 8)
  assertEquals(body.verification_uri, `${BASE}/authenticate/device`)
  assertEquals(body.verification_uri_complete, `${BASE}/authenticate/device?user_code=${body.user_code}`)
  assertEquals(body.expires_in, 300)
  assertEquals(body.interval, 5)
})

test('code: only the known apps may ask, and a form-encoded body works like JSON', async () => {
  const t = makeApp()
  for (const body of [{ client_id: 'something-else' }, {}, { client_id: 'constructor' }, { client_id: '__proto__' }]) {
    const res = await requestCode(t, body)
    assertEquals(res.status, 400, `refused: ${JSON.stringify(body)}`)
    assertEquals((await res.json() as { error: string }).error, 'invalid_client')
  }
  for (const clientId of Object.keys(DEVICE_CLIENTS)) {
    const res = await t.app.request(`${BASE}/authenticate/device/code`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId }).toString(),
    }, envFrom(`10.0.1.${clientId.length}`))
    assertEquals(res.status, 200, `${clientId} may ask`)
  }
})

test('code: with sign-in off on this server, there is no code route', async () => {
  const t = makeApp({ enabled: false })
  const res = await requestCode(t)
  assertEquals(res.status, 404)
  const status = await t.app.request(`${BASE}/authenticate/status`)
  assertEquals(((await status.json()) as { enabled: boolean }).enabled, false)
})

test('code: an address past its budget gets 429 with Retry-After, and other addresses are untouched', async () => {
  const t = makeApp()
  for (let i = 0; i < CODE_REQUESTS_PER_WINDOW; i++) assertEquals((await requestCode(t, undefined, '10.9.9.9')).status, 200, `request ${i + 1}`)
  const over = await requestCode(t, undefined, '10.9.9.9')
  assertEquals(over.status, 429)
  assert(over.headers.get('retry-after'), 'Retry-After')
  assertEquals((await requestCode(t, undefined, '10.9.9.10')).status, 200, 'another address')
})

// The pool of waiting codes is the whole server's. One address that keeps asking must leave the rest of it to other
// devices: before the budget was a code's lifetime long, one address held 20 of the 32 and two filled it.
test('code: one address holds at most a quarter of the codes that may wait, so other devices still get theirs', async () => {
  const t = makeApp()
  let held = 0
  for (let i = 0; i < MAX_PENDING_CODES; i++) if ((await requestCode(t, undefined, '10.7.7.7')).status === 200) held++
  assertEquals(held, MAX_PENDING_CODES / 4, 'codes one address holds')
  for (let i = 0; i < MAX_PENDING_CODES - held; i++) {
    assertEquals((await requestCode(t, undefined, `10.8.${i}.1`)).status, 200, `another device, code ${i + 1}`)
  }
  t.clock.ms += DEVICE_CODE_TTL_MS
  assertEquals((await requestCode(t, undefined, '10.7.7.7')).status, 200, 'its budget comes back as its codes expire')
})

test('code: past the cap of waiting sign-ins the answer is 503, until old codes expire', async () => {
  const t = makeApp()
  for (let i = 0; i < MAX_PENDING_CODES; i++) {
    assertEquals((await requestCode(t, undefined, `10.1.${Math.floor(i / 10)}.${i % 10}`)).status, 200, `code ${i + 1}`)
  }
  const full = await requestCode(t, undefined, '10.2.0.1')
  assertEquals(full.status, 503)
  assertEquals((await full.json() as { error: string }).error, 'temporarily_unavailable')
  t.clock.ms += 5 * 60_000
  assertEquals((await requestCode(t, undefined, '10.2.0.1')).status, 200, 'expired codes free their places')
})

// ── Polling ─────────────────────────────────────────────────────────────────

test('poll: a wrong grant type, an unknown code and a malformed code are refused', async () => {
  const t = makeApp()
  const code = await newCode(t)
  const wrongType = await poll(t, code.device_code, CLIENT, 'authorization_code')
  assertEquals(wrongType.status, 400)
  assertEquals((await wrongType.json() as { error: string }).error, 'unsupported_grant_type')
  assertEquals(await pollError(t, generateDeviceCode()), 'invalid_grant')
  assertEquals(await pollError(t, 'short'), 'invalid_grant')
})

test('poll: pending until approved; an early poll slows down by 5 s, and the third burns the code', async () => {
  const t = makeApp()
  const code = await newCode(t)
  assertEquals(await pollError(t, code.device_code), 'authorization_pending', 'the first poll may come at once')
  t.clock.ms += 1_000
  assertEquals(await pollError(t, code.device_code), 'slow_down', 'one second later is too early')
  t.clock.ms += 5_000 // 6 s after the accepted poll, but the wait is now 10 s
  assertEquals(await pollError(t, code.device_code), 'slow_down', 'the early poll did not reset the clock, and the wait grew')
  t.clock.ms += 5_000 // 11 s after the accepted poll, and the wait is now 15 s
  assertEquals(await pollError(t, code.device_code), 'access_denied', 'the third early poll burns the code')
  t.clock.ms += 20_000
  assertEquals(await pollError(t, code.device_code), 'invalid_grant', 'a burned code is gone')
})

test('poll: waiting the interval keeps a code alive, and a code for another app is refused without using it up', async () => {
  const t = makeApp()
  const code = await newCode(t)
  for (let i = 0; i < 5; i++) {
    assertEquals(await pollError(t, code.device_code), 'authorization_pending', `poll ${i + 1}`)
    t.clock.ms += 5_000
  }
  assertEquals(await pollError(t, code.device_code, 'companion-unity-compass'), 'invalid_grant', 'another app’s poll')
  assertEquals(await pollError(t, code.device_code), 'authorization_pending', 'the code is still live for its own app')
})

test('poll: a code past its five minutes is expired_token, then unknown', async () => {
  const t = makeApp()
  const code = await newCode(t)
  t.clock.ms += 5 * 60_000
  assertEquals(await pollError(t, code.device_code), 'expired_token')
  assertEquals(await pollError(t, code.device_code), 'invalid_grant')
})

// ── The approval page ───────────────────────────────────────────────────────

test('page: a browser without a session goes to sign in, and comes back to the same code', async () => {
  const t = makeApp()
  const code = await newCode(t)
  const res = await approvalPage(t, `?user_code=${formatUserCode(code.user_code).toLowerCase()}`)
  assertEquals(res.status, 302)
  const location = res.headers.get('location') ?? ''
  assert(location.startsWith('/authenticate/oidc?redirect='), `to the web sign-in, got ${location}`)
  assertEquals(new URL(location, BASE).searchParams.get('redirect'), `/authenticate/device?user_code=${code.user_code}`)
  const bare = await approvalPage(t, '')
  assertEquals(new URL(bare.headers.get('location') ?? '', BASE).searchParams.get('redirect'), '/authenticate/device')
})

test('page: only the session cookie counts; a session in a Bearer header or ?token= is not a sign-in here', async () => {
  const t = makeApp()
  const token = decodeURIComponent((await sessionCookie()).split('=')[1])
  const viaHeader = await approvalPage(t, '', { authorization: `Bearer ${token}` })
  assertEquals(viaHeader.status, 302, 'Bearer is ignored')
  const viaQuery = await approvalPage(t, `?token=${encodeURIComponent(token)}`)
  assertEquals(viaQuery.status, 302, '?token= is ignored')
})

test('page: a session for an account off the allowlist is sent to sign in, not shown the code', async () => {
  const t = makeApp()
  const code = await newCode(t)
  const res = await approvalPage(t, `?user_code=${code.user_code}`, { cookie: await sessionCookie('stranger@example.com') })
  assertEquals(res.status, 302)
})

test('page: signed in, it asks for a code; an unknown code says so; a live one shows the consent screen', async () => {
  const t = makeApp()
  const cookie = await sessionCookie()
  const empty = await approvalPage(t, '', { cookie })
  assertEquals(empty.status, 200)
  const emptyHtml = await empty.text()
  assert(emptyHtml.includes('name="user_code"'), 'a field for the code')
  assert(emptyHtml.includes(OWNER), 'names the account')

  const unknown = await approvalPage(t, '?user_code=BBBB-CCCC', { cookie })
  assertEquals(unknown.status, 200)
  assert((await unknown.text()).includes('isn’t valid now'), 'an unknown code is explained')

  const name = '<script>alert(1)</script> "Quest"'
  const code = await newCode(t, { client_id: CLIENT, device_name: name, device_platform: 'Horizon OS' })
  const res = await approvalPage(t, `?user_code=${code.user_code}`, { cookie })
  assertEquals(res.status, 200)
  const html = await res.text()
  assert(html.includes(formatUserCode(code.user_code)), 'the grouped code')
  assert(html.includes(DEVICE_CLIENTS[CLIENT]), 'the app')
  assert(!html.includes('<script>'), 'the device’s own words are escaped')
  assert(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &quot;Quest&quot;'), 'escaped, not dropped')
  assert(html.includes('10.0.0.1'), 'the address the code was asked from')
  assert(html.includes('7 days'), 'how long the device stays signed in')
  assert(!html.includes(code.device_code), 'never the device code')
  assertEquals(res.headers.get('x-frame-options'), 'DENY')
  assert((res.headers.get('content-security-policy') ?? '').includes("frame-ancestors 'none'"), 'not frameable')
  assertEquals(res.headers.get('cache-control'), 'no-store')
})

// ── Approving and denying ───────────────────────────────────────────────────

test('approve: the device’s next poll gets a session token, the same kind a shell exchange hands out, once', async () => {
  const t = makeApp()
  const code = await newCode(t)
  assertEquals(await pollError(t, code.device_code), 'authorization_pending')
  const approved = await approve(t, code)
  assertEquals(approved.status, 200)
  assert((await approved.text()).includes('Device connected'), 'confirmation')

  t.clock.ms += 5_000
  const res = await poll(t, code.device_code)
  assertEquals(res.status, 200)
  assertEquals(res.headers.get('cache-control'), 'no-store')
  const body = await res.json() as { access_token: string; token_type: string; expires_in: number; email: string; name: string | null }
  assertEquals(body.token_type, 'Bearer')
  assertEquals(body.expires_in, 7 * 24 * 3600)
  assertEquals(body.email, OWNER)
  assertEquals(body.name, 'Test User')
  const claims = await verifySession(body.access_token, SECRET)
  assertEquals(claims?.email, OWNER, 'a signed session for the approving account')

  const who = await t.app.request(`${BASE}/authenticate/whoami`, { headers: { authorization: `Bearer ${body.access_token}` } })
  assertEquals(who.status, 200)
  assertEquals((await who.json() as { via: string }).via, 'shell-token', 'read exactly like a shell token')

  t.clock.ms += 5_000
  assertEquals(await pollError(t, code.device_code), 'invalid_grant', 'single use')
})

test("approve: the device's session has an id of its own, and the device signing out ends that session alone (LOGIN-06)", async () => {
  try {
    const t = makeApp()
    const code = await newCode(t)
    await approve(t, code)
    t.clock.ms += 5_000
    const token = (await (await poll(t, code.device_code)).json() as { access_token: string }).access_token
    const deviceSid = (await verifySession(token, SECRET))?.sid
    assert(deviceSid && /^[0-9a-f]{32}$/.test(deviceSid), `the device's own id: ${deviceSid}`)

    // The approving browser's session, with an id of its own as a web sign-in now makes one.
    const browser = await signSession({ sub: 'portal-user-1', email: OWNER, exp: Math.floor(Date.now() / 1000) + 3600, sid: 'browser-sid' }, SECRET)
    const out = await t.app.request(`${BASE}/authenticate/logout`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })
    assertEquals((await out.json() as { revoked: boolean }).revoked, true)
    const deviceWho = await t.app.request(`${BASE}/authenticate/whoami`, { headers: { authorization: `Bearer ${token}` } })
    assertEquals(deviceWho.status, 401, 'the device is signed out on this server')
    const browserWho = await t.app.request(`${BASE}/authenticate/whoami`, { headers: { cookie: `${SESSION_COOKIE}=${browser}` } })
    assertEquals(browserWho.status, 200, 'the browser that approved it is not')
  } finally {
    forgetSessionRevocations()
  }
})

test('approve: nothing is connected until both boxes are ticked', async () => {
  const t = makeApp()
  const code = await newCode(t)
  const cookie = await sessionCookie()
  const token = formTokenIn(await (await approvalPage(t, `?user_code=${code.user_code}`, { cookie })).text())
  const tickSets: Record<string, string>[] = [{}, { on_my_device: 'yes' }, { i_started: 'yes' }]
  for (const ticks of tickSets) {
    const res = await decide(t, cookie, { user_code: code.user_code, form_token: token, decision: 'approve', ...ticks })
    assertEquals(res.status, 400, `ticks ${JSON.stringify(ticks)}`)
    assert((await res.text()).includes('Tick both boxes'), 'says why')
  }
  assertEquals(await pollError(t, code.device_code), 'authorization_pending', 'still waiting')
})

test('approve: a forged form token, a token for another code, or a cross-site post approves nothing', async () => {
  const t = makeApp()
  const code = await newCode(t)
  const other = await newCode(t)
  const cookie = await sessionCookie()
  const token = formTokenIn(await (await approvalPage(t, `?user_code=${code.user_code}`, { cookie })).text())
  const otherToken = formTokenIn(await (await approvalPage(t, `?user_code=${other.user_code}`, { cookie })).text())
  const fields = { user_code: code.user_code, decision: 'approve', on_my_device: 'yes', i_started: 'yes' }

  assertEquals((await decide(t, cookie, { ...fields, form_token: 'forged' })).status, 403, 'forged token')
  assertEquals((await decide(t, cookie, { ...fields, form_token: otherToken })).status, 403, 'a token made for another code')
  assertEquals((await decide(t, cookie, { ...fields, form_token: token }, { 'sec-fetch-site': 'cross-site' })).status, 403,
    'cross-site, by Fetch Metadata')
  const otherOrigin = await t.app.request(`${BASE}/authenticate/device`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie, origin: 'https://evil.example' },
    body: new URLSearchParams({ ...fields, form_token: token }).toString(),
  }, envFrom('10.0.0.2'))
  assertEquals(otherOrigin.status, 403, 'cross-site, by Origin, when Fetch Metadata is absent')
  assertEquals(await pollError(t, code.device_code), 'authorization_pending', 'still waiting after every refusal')

  // The same post from this page goes through.
  assertEquals((await decide(t, cookie, { ...fields, form_token: token })).status, 200)
})

test('approve: a form token is bound to the account that opened the page', async () => {
  const t = makeApp({ allowed: [OWNER, 'other@example.com'] })
  const code = await newCode(t)
  const ownerToken = await signSession({ sub: 'owner-sub', email: OWNER, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET)
  const otherToken = await signSession({ sub: 'other-sub', email: 'other@example.com', exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET)
  const ownerCookie = `${SESSION_COOKIE}=${encodeURIComponent(ownerToken)}`
  const otherCookie = `${SESSION_COOKIE}=${encodeURIComponent(otherToken)}`
  const ownerForm = formTokenIn(await (await approvalPage(t, `?user_code=${code.user_code}`, { cookie: ownerCookie })).text())
  const res = await decide(t, otherCookie, {
    user_code: code.user_code, form_token: ownerForm, decision: 'approve', on_my_device: 'yes', i_started: 'yes',
  })
  assertEquals(res.status, 403, 'another account cannot post the owner’s form')
  assertEquals(await pollError(t, code.device_code), 'authorization_pending')
})

test('approve: a post without a session goes back to the page, and approves nothing', async () => {
  const t = makeApp()
  const code = await newCode(t)
  const res = await t.app.request(`${BASE}/authenticate/device`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' },
    body: new URLSearchParams({ user_code: code.user_code, form_token: 'x', decision: 'approve' }).toString(),
  }, envFrom('10.0.0.2'))
  assertEquals(res.status, 303)
  assertEquals(await pollError(t, code.device_code), 'authorization_pending')
})

test('deny: the device hears access_denied, and the code is gone', async () => {
  const t = makeApp()
  const code = await newCode(t)
  const cookie = await sessionCookie()
  const token = formTokenIn(await (await approvalPage(t, `?user_code=${code.user_code}`, { cookie })).text())
  const res = await decide(t, cookie, { user_code: code.user_code, form_token: token, decision: 'deny' })
  assertEquals(res.status, 200)
  assert((await res.text()).includes('Denied'), 'confirmation')
  assertEquals(await pollError(t, code.device_code), 'access_denied')
  t.clock.ms += 5_000
  assertEquals(await pollError(t, code.device_code), 'invalid_grant')
})

test('approve: a code already decided, or past its five minutes, cannot be approved again', async () => {
  const t = makeApp()
  const code = await newCode(t)
  const cookie = await sessionCookie()
  const token = formTokenIn(await (await approvalPage(t, `?user_code=${code.user_code}`, { cookie })).text())
  const fields = { user_code: code.user_code, form_token: token, decision: 'approve', on_my_device: 'yes', i_started: 'yes' }
  assertEquals((await decide(t, cookie, fields)).status, 200)
  assertEquals((await decide(t, cookie, fields)).status, 410, 'already approved')

  const late = await newCode(t)
  const lateToken = formTokenIn(await (await approvalPage(t, `?user_code=${late.user_code}`, { cookie })).text())
  t.clock.ms += 5 * 60_000
  const res = await decide(t, cookie, { ...fields, user_code: late.user_code, form_token: lateToken })
  assertEquals(res.status, 410, 'expired')
  assertEquals(await pollError(t, late.device_code), 'expired_token')
})
