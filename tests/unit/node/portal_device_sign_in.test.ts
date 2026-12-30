/**
 * Companion Portal sign-in with a code in the phone and desktop apps (src/shared/portal-device-sign-in.ts), the tokens
 * it keeps and renews (src/shared/portal-session.ts), the server it finds, where its token is sent, and signing out
 * (src/shared/sign-out.ts). The Portal, the clock, web storage, the Keychain and Capacitor's HTTP plugin are stand-ins,
 * so this runs in Node. Every token here is made up.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/portal_device_sign_in.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apiBase, saveServerAddress, shellSessionReady, shellSessionToken } from '../../../src/shared/api-base.ts'
import { fetchTransport, type PortalReply, type PortalRequest, type PortalTransport } from '../../../src/shared/portal-http.ts'
import {
  checkScanServer,
  completeSignIn,
  DeviceGrant,
  formatUserCode,
  foundServerFetch,
  pendingCode,
  pollDeviceToken,
  portalAddress,
  rankApps,
  requestDeviceCode,
  savePendingCode,
  savePortalAddress,
  takeFoundServers,
  type DeviceCode,
  type GrantClock,
  type ListedApp,
  type ScanCheck,
} from '../../../src/shared/portal-device-sign-in.ts'
import {
  keepPortalSession,
  loadPortalSession,
  portalSession,
  portalSessionReady,
  renewPortalSession,
  type PortalSession,
} from '../../../src/shared/portal-session.ts'
import { installShellSession } from '../../../src/shared/shell-sign-in.ts'
import { keepShellSession, type KeychainPlugin } from '../../../src/shared/shell-session-store.ts'
import { signOut } from '../../../src/shared/sign-out.ts'
import {
  PORTAL_SESSION_KEY,
  PORTAL_SIGN_IN_PENDING_KEY,
  SCAN_SERVER_KEY,
  SHELL_SESSION_KEY,
  SHELL_SIGN_IN_PENDING_KEY,
  WALK_ACCOUNT_BOUNDARY_KEY,
} from '../../../src/shared/storage-keys.ts'

const PORTAL = 'https://portal.example.org'
const SCAN = 'https://scan.example.org'
const TYPED = 'https://typed.example.org'
const HUB = 'urn:ci:device:hub-1'

/** Replaces one global for the duration of a test. Returns the function that puts the original back. */
function stubGlobal(name: string, value: unknown): () => void {
  const had = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  return () => {
    if (had) Object.defineProperty(globalThis, name, had)
    else delete (globalThis as Record<string, unknown>)[name]
  }
}

/** A made-up access token: a JWT whose payload is `claims`, with no real signature. */
function jwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'EdDSA', typ: 'JWT' })}.${part(claims)}.bm90LWEtc2lnbmF0dXJl`
}

const ACCESS = jwt({ aud: ['companion-unity-scan', HUB], azp: 'companion-unity-scan', name: 'Ada', email: 'ada@example.org' })
const TOKENS = { accessToken: ACCESS, refreshToken: 'refresh-one', expiresIn: 3600 }

/** Answers the app's Portal requests with `answer`, and records them. `no-answer` is a request that got none. */
function portal(answer: (request: PortalRequest) => PortalReply | 'no-answer' | Promise<PortalReply | 'no-answer'>) {
  const sent: PortalRequest[] = []
  const transport: PortalTransport = async (request) => {
    sent.push(request)
    const reply = await answer(request)
    if (reply === 'no-answer') throw new TypeError('Failed to fetch')
    return reply
  }
  return { sent, transport }
}

const json = (status: number, body: unknown): PortalReply => ({ status, body })

/** A clock moved by hand: timers run when `advance` passes them, and `jump` moves time while they are held. */
function fakeClock(start = 1_700_000_000_000) {
  let now = start
  let ids = 0
  const timers: Array<{ at: number; run: () => void; id: number }> = []
  const clock: GrantClock = {
    now: () => now,
    later: (run, ms) => {
      const id = ++ids
      timers.push({ at: now + ms, run, id })
      return () => {
        const index = timers.findIndex((timer) => timer.id === id)
        if (index >= 0) timers.splice(index, 1)
      }
    },
  }
  return {
    clock,
    get now() { return now },
    start,
    async advance(ms: number) {
      const end = now + ms
      for (;;) {
        timers.sort((a, b) => a.at - b.at || a.id - b.id)
        const next = timers[0]
        if (!next || next.at > end) break
        timers.shift()
        now = next.at
        next.run()
        await settle()
      }
      now = end
      await settle()
    },
    /** Time passes with every timer held, as in a WebView behind another app. */
    jump(ms: number) { now += ms },
  }
}

/** Lets the work a call started without awaiting it run to its end. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

/** In-memory web storage holding `items`. */
function webStorage(items: Record<string, string> = {}) {
  const map = new Map(Object.entries(items))
  return {
    map,
    storage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value) },
      removeItem: (key: string) => { map.delete(key) },
    },
  }
}

interface NativeCall { url: string; method: string; headers: Record<string, string>; data?: string }

/**
 * A phone app: web storage, and Capacitor with its HTTP plugin answering `http` (Android; with `keychain`, iOS). The
 * Portal is reached through the HTTP plugin, as the phone apps do.
 */
function installPhone(options: {
  web?: Record<string, string>
  keychain?: KeychainPlugin
  http?: (call: NativeCall) => { status: number; data?: unknown } | 'no-answer'
} = {}) {
  const web = webStorage(options.web ?? {})
  const calls: NativeCall[] = []
  const http = options.http ?? (() => 'no-answer')
  const restores = [
    stubGlobal('localStorage', web.storage),
    stubGlobal('Capacitor', {
      isNativePlatform: () => true,
      getPlatform: () => (options.keychain ? 'ios' : 'android'),
      Plugins: {
        ...(options.keychain ? { ScanKeychain: options.keychain } : {}),
        CapacitorHttp: {
          request: async (call: NativeCall) => {
            calls.push(call)
            const reply = http(call)
            if (reply === 'no-answer') throw new Error('The Internet connection appears to be offline.')
            return reply
          },
        },
      },
    }),
  ]
  return { web: web.map, calls, restore: () => restores.forEach((put) => put()) }
}

function code(overrides: Partial<DeviceCode> = {}, now = Date.now()): DeviceCode {
  return {
    portal: PORTAL,
    deviceCode: 'device-code-secret',
    userCode: 'WDJBMJHT',
    verificationUri: `${PORTAL}/device`,
    verificationUriComplete: `${PORTAL}/device?user_code=WDJBMJHT`,
    expiresAt: now + 300_000,
    interval: 5,
    ...overrides,
  }
}

function session(overrides: Partial<PortalSession> = {}): PortalSession {
  return {
    portal: PORTAL,
    accessToken: ACCESS,
    refreshToken: 'refresh-one',
    expiresAt: Date.now() + 3_600_000,
    device: HUB,
    scan: SCAN,
    account: 'Ada',
    ...overrides,
  }
}

// ── Asking for a code ─────────────────────────────────────────────────────────────────────────────────────────────────

test('a code is asked for as companion-unity-scan, with the scopes and what the device says it is', async () => {
  const stub = portal(() => json(200, {
    device_code: 'device-code-secret',
    user_code: 'WDJBMJHT',
    verification_uri: `${PORTAL}/device`,
    verification_uri_complete: `${PORTAL}/device?user_code=WDJBMJHT`,
    expires_in: 300,
    interval: 5,
  }))
  const answer = await requestDeviceCode(PORTAL, {
    transport: stub.transport,
    now: () => 1_000,
    labels: { deviceName: 'Companion Scan app', devicePlatform: 'Android' },
  })
  assert.equal(stub.sent.length, 1)
  const sent = stub.sent[0]!
  assert.equal(sent.url, `${PORTAL}/api/auth/device/code`)
  assert.equal(sent.method, 'POST')
  assert.equal(sent.headers?.['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(sent.body ?? '{}'), {
    client_id: 'companion-unity-scan',
    scope: 'openid profile email',
    device_name: 'Companion Scan app',
    device_platform: 'Android',
  })
  assert.deepEqual(answer, { ok: true, code: code({ expiresAt: 301_000 }, 1_000) })
})

test("the Portal's refusals and an unusable code are told apart, and none throws", async () => {
  const ask = async (reply: PortalReply | 'no-answer') => {
    const answer = await requestDeviceCode(PORTAL, { transport: portal(() => reply).transport })
    return answer.ok ? 'ok' : answer.problem
  }
  assert.equal(await ask(json(429, { error: 'rate_limited' })), 'too-many')
  assert.equal(await ask(json(400, { error: 'invalid_client' })), 'unknown-client')
  assert.equal(await ask(json(400, { error: 'invalid_request' })), 'refused')
  assert.equal(await ask(json(503, null)), 'unreachable')
  assert.equal(await ask('no-answer'), 'unreachable')
  assert.equal(await ask(json(200, { user_code: 'WDJBMJHT', verification_uri: `${PORTAL}/device`, expires_in: 300 })), 'bad-reply', 'no device code')
  assert.equal(
    await ask(json(200, { device_code: 'd', user_code: 'WDJBMJHT', verification_uri: 'http://portal.example.org/device', expires_in: 300 })),
    'bad-reply',
    'an approval page that is not https is not opened',
  )
})

test('the code reads as two groups of four, and any other shape as it came', () => {
  assert.equal(formatUserCode('WDJBMJHT'), 'WDJB-MJHT')
  assert.equal(formatUserCode('wdjb-mjht'), 'WDJB-MJHT')
  assert.equal(formatUserCode('ABC'), 'ABC')
})

test('the Portal is the one set on the device, else the Companion Portal', () => {
  const web = webStorage()
  const restore = stubGlobal('localStorage', web.storage)
  try {
    assert.equal(portalAddress(), 'https://hub.ci.computer')
    assert.equal(savePortalAddress('https://portal-staging.example.org'), true)
    assert.equal(portalAddress(), 'https://portal-staging.example.org')
    web.map.set('companion-scan-portal', 'http://plain.example.org')
    assert.equal(portalAddress(), 'https://hub.ci.computer', 'a saved address that is not https is not used')
    savePortalAddress(null)
    assert.equal(portalAddress(), 'https://hub.ci.computer')
  } finally {
    restore()
  }
})

// ── The desktop app's fetch ───────────────────────────────────────────────────────────────────────────────────────────

test("the desktop app reaches the Portal with the page's fetch: no cookie, no cache, a timeout, and the answer read as JSON or as nothing", async () => {
  const seen: Array<{ url: string; init: RequestInit | undefined }> = []
  const answers = [
    new Response(JSON.stringify({ error: 'authorization_pending' }), { status: 400, headers: { 'Content-Type': 'application/json' } }),
    new Response('<html>a proxy page</html>', { status: 502 }),
    new Response(JSON.stringify({ access_token: ACCESS, token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-one' }), { status: 200 }),
  ]
  const transport = fetchTransport((async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), init })
    return answers.shift() ?? new Response('', { status: 500 })
  }) as typeof fetch)
  const pending = code()
  assert.deepEqual(await pollDeviceToken(pending, transport), { kind: 'pending' })
  assert.deepEqual(await pollDeviceToken(pending, transport), { kind: 'retry' }, "a page that is not the Portal's answer is tried again")
  assert.deepEqual(await pollDeviceToken(pending, transport), { kind: 'approved', tokens: TOKENS })
  assert.equal(seen.length, 3)
  for (const { url, init } of seen) {
    assert.equal(url, `${PORTAL}/api/auth/device/token`)
    assert.equal(init?.method, 'POST')
    assert.equal(init?.credentials, 'omit', 'the Portal is told who this is by the tokens alone')
    assert.equal(init?.cache, 'no-store')
    assert.ok(init?.signal instanceof AbortSignal, 'a request that never ends is given up')
  }
  const refused = fetchTransport((async () => { throw new TypeError('Failed to fetch') }) as typeof fetch)
  assert.deepEqual(await pollDeviceToken(pending, refused), { kind: 'retry' }, 'an origin the Portal does not admit reads as no answer')

  // The renewal goes the same way, as a form.
  const web = webStorage()
  const restore = stubGlobal('localStorage', web.storage)
  try {
    await keepPortalSession(session({ expiresAt: Date.now() + 30_000 }))
    const renewals: Array<{ type: string | null; body: string }> = []
    const renewal = fetchTransport((async (_input: string | URL | Request, init?: RequestInit) => {
      renewals.push({ type: new Headers(init?.headers).get('Content-Type'), body: String(init?.body) })
      return new Response(JSON.stringify({ access_token: ACCESS, token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-two' }), { status: 200 })
    }) as typeof fetch)
    assert.equal(await renewPortalSession({ transport: renewal }), 'renewed')
    assert.deepEqual(renewals, [{
      type: 'application/x-www-form-urlencoded',
      body: 'grant_type=refresh_token&refresh_token=refresh-one&client_id=companion-unity-scan',
    }])
    assert.equal(portalSession()?.refreshToken, 'refresh-two')
  } finally {
    restore()
  }
})

// ── Polling ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A Portal whose token route answers `answers` in turn, each after `latency` milliseconds on `time`'s clock. */
function tokenRoute(time: ReturnType<typeof fakeClock>, answers: Array<PortalReply | 'no-answer'>, latency = 0) {
  const sentAt: number[] = []
  const stub = portal((request) => {
    if (!request.url.endsWith('/api/auth/device/token')) return json(200, {})
    sentAt.push(time.now - time.start)
    const reply = answers.shift() ?? json(400, { error: 'authorization_pending' })
    if (latency === 0) return reply
    return new Promise((resolve) => { time.clock.later(() => resolve(reply), latency) })
  })
  return { ...stub, sentAt }
}

const PENDING = json(400, { error: 'authorization_pending' })
const APPROVED = json(200, { access_token: ACCESS, token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-one', scope: 'openid profile email' })

test('a poll goes no sooner than the interval after the previous answer, one at a time, until it is approved', async () => {
  const time = fakeClock()
  const route = tokenRoute(time, [PENDING, PENDING, APPROVED], 1_000)
  const approved: unknown[] = []
  const kept: Array<DeviceCode | null> = []
  const grant = new DeviceGrant(code({}, time.now), {
    transport: route.transport,
    clock: time.clock,
    onApproved: (tokens) => approved.push(tokens),
    persist: (value) => kept.push(value),
  }).start()
  await time.advance(4_999)
  assert.deepEqual(route.sentAt, [], 'nothing before the interval')
  await time.advance(60_000)
  // Each poll is answered a second after it goes, and the next goes five seconds after that answer.
  assert.deepEqual(route.sentAt, [5_000, 11_000, 17_000])
  assert.equal(grant.status, 'approved')
  assert.deepEqual(approved, [TOKENS])
  assert.equal(kept.at(-1), null, 'the code is forgotten once it is used')
  const body = JSON.parse(route.sent[0]!.body ?? '{}') as Record<string, unknown>
  assert.deepEqual(body, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: 'device-code-secret', client_id: 'companion-unity-scan' })
})

test('slow_down adds five seconds to the interval for good, each time it is said', async () => {
  const time = fakeClock()
  const slow = json(400, { error: 'slow_down' })
  const route = tokenRoute(time, [slow, slow, PENDING, APPROVED])
  const grant = new DeviceGrant(code({}, time.now), { transport: route.transport, clock: time.clock, persist: () => undefined }).start()
  await time.advance(120_000)
  assert.deepEqual(route.sentAt, [5_000, 15_000, 30_000, 45_000])
  assert.equal(grant.code.interval, 15)
  assert.equal(grant.status, 'approved')
})

test('expired_token ends the code as run out, access_denied as declined, and polling stops', async () => {
  for (const [error, status] of [['expired_token', 'expired'], ['access_denied', 'denied']] as const) {
    const time = fakeClock()
    const route = tokenRoute(time, [PENDING, json(400, { error })])
    const grant = new DeviceGrant(code({}, time.now), { transport: route.transport, clock: time.clock, persist: () => undefined }).start()
    await time.advance(120_000)
    assert.equal(grant.status, status)
    assert.equal(route.sentAt.length, 2, `${error}: no poll after it`)
  }
})

test("invalid_grant, and the Portal's server_error after an approval, mean the code is done for: a new one is needed", async () => {
  for (const [reply, why] of [[json(400, { error: 'invalid_grant' }), 'invalid-grant'], [json(500, { error: 'server_error' }), 'spent']] as const) {
    const time = fakeClock()
    const route = tokenRoute(time, [reply])
    const grant = new DeviceGrant(code({}, time.now), { transport: route.transport, clock: time.clock, persist: () => undefined }).start()
    await time.advance(60_000)
    assert.equal(grant.status, 'start-over')
    assert.equal(grant.why, why)
    assert.equal(route.sentAt.length, 1)
  }
})

// RFC 8628 §3.5: on a connection timeout a client MUST poll less often before it tries again, and doubling the wait is
// the backoff it recommends.
test('no answer, 408, 429 and other 5xx are tried again after twice the wait each time, up to a minute, and the next answer about the code brings the interval back', async () => {
  const time = fakeClock()
  const route = tokenRoute(time, ['no-answer', json(408, null), json(429, { error: 'rate_limited' }), json(503, null), json(500, '<html>'), PENDING])
  const kept: Array<DeviceCode | null> = []
  const grant = new DeviceGrant(code({}, time.now), { transport: route.transport, clock: time.clock, persist: (value) => kept.push(value) }).start()
  await time.advance(200_000)
  // Waits of 10, 20, 40, then 60 and 60 seconds; the pending answer at 195 s brings back the interval of 5.
  assert.deepEqual(route.sentAt, [5_000, 15_000, 35_000, 75_000, 135_000, 195_000, 200_000])
  assert.equal(grant.status, 'waiting')
  assert.equal(grant.code.interval, 5, "the backoff is not the Portal's interval")
  assert.deepEqual(kept.map((value) => value?.interval), [5], 'and it is not kept with the code')
})

test('a poll that times out waits longer each time, and the end of the code still ends it on time', async () => {
  // Every poll times out after 15 seconds, as the desktop app's fetch does: it was polled every 20 seconds before.
  const time = fakeClock()
  const route = tokenRoute(time, Array.from({ length: 20 }, () => 'no-answer' as const), 15_000)
  const grant = new DeviceGrant(code({}, time.now), { transport: route.transport, clock: time.clock, persist: () => undefined }).start()
  await time.advance(400_000)
  assert.deepEqual(route.sentAt, [5_000, 30_000, 65_000, 120_000, 195_000, 270_000])
  assert.equal(grant.status, 'expired')

  const short = fakeClock()
  const quick = tokenRoute(short, ['no-answer', 'no-answer', 'no-answer'])
  const ending = new DeviceGrant(code({ expiresAt: short.now + 30_000 }, short.now), { transport: quick.transport, clock: short.clock, persist: () => undefined }).start()
  await short.advance(29_999)
  assert.deepEqual(quick.sentAt, [5_000, 15_000])
  assert.equal(ending.status, 'waiting')
  await short.advance(1)
  assert.equal(ending.status, 'expired', 'ended at 30 s, without a poll at the end')
  assert.deepEqual(quick.sentAt, [5_000, 15_000])
})

test('pollDeviceToken reads each answer of the token route as the Portal documents it', async () => {
  const read = async (reply: PortalReply | 'no-answer') => (await pollDeviceToken(code(), portal(() => reply).transport)).kind
  assert.equal(await read(APPROVED), 'approved')
  assert.equal(await read(PENDING), 'pending')
  assert.equal(await read(json(400, { error: 'slow_down' })), 'slow-down')
  assert.equal(await read(json(400, { error: 'access_denied' })), 'denied')
  assert.equal(await read(json(400, { error: 'expired_token' })), 'expired')
  assert.equal(await read(json(400, { error: 'invalid_grant' })), 'start-over')
  assert.equal(await read(json(500, { error: 'server_error' })), 'start-over')
  assert.equal(await read(json(200, { access_token: ACCESS })), 'start-over', 'a token answer without a refresh token cannot be kept')
  for (const reply of ['no-answer', json(408, null), json(429, null), json(502, null), json(500, null)] as const) {
    assert.equal(await read(reply), 'retry')
  }
})

test('cancel stops polling, and tokens a poll already on the wire brings back are revoked at the Portal', async () => {
  const time = fakeClock()
  const route = tokenRoute(time, [APPROVED], 1_000)
  const approved: unknown[] = []
  const grant = new DeviceGrant(code({}, time.now), {
    transport: route.transport,
    clock: time.clock,
    onApproved: (tokens) => approved.push(tokens),
    persist: () => undefined,
  }).start()
  await time.advance(5_000)
  assert.equal(route.sentAt.length, 1, 'a poll is on the wire')
  grant.cancel()
  await time.advance(60_000)
  assert.equal(grant.status, 'cancelled')
  assert.deepEqual(approved, [], 'nobody asked for these tokens now')
  const revoke = route.sent.find((request) => request.url.endsWith('/api/auth/oauth2/revoke'))
  assert.ok(revoke, 'the refresh token is revoked')
  assert.equal(revoke.body, 'token=refresh-one&token_type_hint=refresh_token&client_id=companion-unity-scan')
  assert.equal(route.sentAt.length, 1)
})

test('back in front, the app polls at once when the interval has passed, and not before it has', async () => {
  const time = fakeClock()
  const route = tokenRoute(time, [])
  const grant = new DeviceGrant(code({}, time.now), { transport: route.transport, clock: time.clock, persist: () => undefined }).start()
  time.jump(2_000)
  grant.pollSoon()
  await time.advance(0)
  assert.deepEqual(route.sentAt, [], 'two seconds in: too soon')
  await time.advance(3_000)
  assert.deepEqual(route.sentAt, [5_000])
  // Behind another app for a minute, with the WebView's timers held.
  time.jump(60_000)
  grant.pollSoon()
  await time.advance(0)
  assert.deepEqual(route.sentAt, [5_000, 65_000])
})

test('the code on screen is kept while it lives, so a reloaded page goes on with it, and an ended one is forgotten', async () => {
  const web = webStorage()
  const restore = stubGlobal('localStorage', web.storage)
  try {
    const time = fakeClock()
    const route = tokenRoute(time, [json(400, { error: 'slow_down' }), json(400, { error: 'access_denied' })])
    const grant = new DeviceGrant(code({}, time.now), { transport: route.transport, clock: time.clock }).start()
    assert.deepEqual(pendingCode(time.now), code({}, time.now))
    await time.advance(5_000)
    assert.equal(pendingCode(time.now)?.interval, 10, 'a slower interval is kept with it')
    await time.advance(10_000)
    assert.equal(grant.status, 'denied')
    assert.equal(web.map.has(PORTAL_SIGN_IN_PENDING_KEY), false)

    savePendingCode(code({}, time.now))
    assert.equal(pendingCode(time.now + 300_000), null, 'run out')
    assert.equal(web.map.has(PORTAL_SIGN_IN_PENDING_KEY), false, 'and forgotten')
    web.map.set(PORTAL_SIGN_IN_PENDING_KEY, '{"portal":"http://plain.example.org"}')
    assert.equal(pendingCode(time.now), null)
  } finally {
    restore()
  }
})

// ── Finding the servers ───────────────────────────────────────────────────────────────────────────────────────────────

const app = (overrides: Partial<ListedApp>): ListedApp => ({ origin: SCAN, name: 'Studio Hub', reach: 'public', resource: HUB, ...overrides })

test("only the apps on the token's appliance are used, public before tailnet, this machine only on a desktop, never the Portal", () => {
  const apps = [
    app({ origin: 'https://elsewhere.example.org', resource: 'urn:ci:device:hub-2' }),
    app({ origin: 'https://local.example.org', reach: 'this-machine' }),
    // How the Portal lists a self-hosted server added as on this computer over plain http (CI-Portal selfHostedUrl.ts).
    app({ origin: 'http://localhost:8000', reach: 'this-machine' }),
    app({ origin: 'http://127.0.0.1:8001', reach: 'this-machine' }),
    app({ origin: 'http://[::1]:8002', reach: 'this-machine' }),
    app({ origin: 'http://localhost:8003', reach: 'public' }),
    app({ origin: 'http://plain.example.org', reach: 'public' }),
    app({ origin: 'https://unsaid.example.org', reach: null }),
    app({ origin: 'https://tailnet.example.org', reach: 'tailnet' }),
    app({ origin: SCAN, reach: 'public' }),
    app({ origin: PORTAL }),
  ]
  const origins = (desktop: boolean) => rankApps(apps, HUB, { desktop, portal: PORTAL }).map((entry) => entry.origin)
  assert.deepEqual(origins(false), [SCAN, 'https://tailnet.example.org', 'https://unsaid.example.org'], 'a phone: https, and never this machine')
  // The desktop app's content security policy admits http://localhost:* alone, so 127.0.0.1 and [::1] over http are not
  // tried; nor is plain http on any reach but this machine.
  assert.deepEqual(origins(true), [SCAN, 'https://tailnet.example.org', 'https://unsaid.example.org', 'https://local.example.org', 'http://localhost:8000'])
  assert.deepEqual(rankApps(apps, null, { desktop: false, portal: PORTAL }), [], 'a token addressed to no appliance uses none')
})

test("a Scan server is asked who the token is, and only its own answer of who it is counts as taking it", async () => {
  const asked: Array<{ url: string; authorization: string | null; credentials: RequestCredentials | undefined }> = []
  const answering = (reply: Response | 'no-answer') => (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), authorization: new Headers(init?.headers).get('Authorization'), credentials: init?.credentials })
    if (reply === 'no-answer') throw new TypeError('Failed to fetch')
    return reply
  }) as typeof fetch
  const check = (reply: Response | 'no-answer') => checkScanServer(SCAN, ACCESS, answering(reply))
  assert.equal(await check(Response.json({ sub: 'user-1', email: 'ada@example.org', name: 'Ada', via: 'portal-device' })), 'accepted')
  assert.deepEqual(asked[0], { url: `${SCAN}/authenticate/whoami`, authorization: `Bearer ${ACCESS}`, credentials: 'omit' })
  assert.equal(await check(new Response('<!doctype html><title>Sign in</title>', { headers: { 'Content-Type': 'text/html' } })), 'refused', 'a page in its place')
  assert.equal(await check(new Response('{"error":"Not signed in"}', { status: 401 })), 'refused')
  assert.equal(await check(new Response('{"error":"Not authorized for this scanner"}', { status: 403 })), 'not-allowed')
  assert.equal(await check(new Response('Not Found', { status: 404 })), 'open', 'sign-in off: no sign-in routes')
  assert.equal(await check(new Response('Bad Gateway', { status: 502 })), 'no-answer')
  assert.equal(await check('no-answer'), 'no-answer')
})

/** The Portal's app list: `scan` and `memory` entries, for a sign-in whose access token is ACCESS. */
function appList(scan: unknown[], memory: unknown[] = []) {
  return portal((request) => {
    if (request.url.endsWith('/api/auth/oauth2/revoke')) return json(200, {})
    if (request.headers?.['Authorization'] !== `Bearer ${ACCESS}`) return json(401, { error: 'unauthorized' })
    const slug = new URL(request.url).searchParams.get('slug')
    return json(200, { apps: slug === 'ci-web-xr-scan' ? scan : memory })
  })
}

const LISTED_SCAN = [
  { slug: 'ci-web-xr-scan', url: 'https://elsewhere.example.org', deviceName: 'Other Hub', resource: 'urn:ci:device:hub-2', reach: 'public' },
  { slug: 'ci-web-xr-scan', url: 'https://scan-tailnet.example.org:18878', deviceName: 'Studio Hub', resource: HUB, reach: 'tailnet' },
  { slug: 'ci-web-xr-scan', url: `${SCAN}/`, deviceName: 'Studio Hub', resource: HUB, reach: 'public' },
  { slug: 'ci-web-xr-scan', url: 'http://plain.example.org', deviceName: 'Studio Hub', resource: HUB, reach: 'public' },
]
const LISTED_MEMORY = [{ slug: 'ci-memory', url: 'https://memory.example.org', deviceName: 'Studio Hub', resource: HUB, reach: 'public' }]

test("an approved sign-in keeps its tokens, takes the Scan server listed for the token's appliance, and that server alone gets the token", async () => {
  const phone = installPhone({ web: { [SCAN_SERVER_KEY]: TYPED, [SHELL_SESSION_KEY]: 'typed-server-session' } })
  try {
    const list = appList(LISTED_SCAN, LISTED_MEMORY)
    const asked: string[] = []
    const check = async (origin: string): Promise<ScanCheck> => { asked.push(origin); return 'accepted' }
    const result = await completeSignIn(PORTAL, TOKENS, { transport: list.transport, check })
    assert.deepEqual(result, {
      kept: true,
      account: 'Ada',
      scan: { origin: SCAN, name: 'Studio Hub', check: 'accepted' },
      scanProblem: null,
      memory: 'Studio Hub',
    })
    assert.deepEqual(asked, [SCAN], 'public first, and the first that answers is used')
    for (const request of list.sent) {
      assert.match(request.url, /^https:\/\/portal\.example\.org\/api\/users\/me\/apps\?slug=(ci-web-xr-scan|ci-memory)&include=self-hosted$/)
      assert.equal(request.url.includes(ACCESS), false, 'the token goes in a header, never in a URL')
    }
    assert.equal(phone.web.get(SCAN_SERVER_KEY), SCAN, 'the server found is now this device\'s')
    assert.equal(phone.web.has(SHELL_SESSION_KEY), false, 'the typed server\'s own session is dropped')
    const kept = JSON.parse(phone.web.get(PORTAL_SESSION_KEY) ?? '{}') as Record<string, unknown>
    assert.equal(kept['refreshToken'], 'refresh-one')
    assert.equal(kept['device'], HUB)
    assert.equal(kept['scan'], SCAN)
    assert.equal(kept['scanCheck'], 'accepted', 'what the server said is kept for the account screen')
    assert.equal(shellSessionToken(), ACCESS)

    // A server typed in afterwards never gets the Portal token: it could be anyone's.
    assert.equal(saveServerAddress(TYPED), true)
    assert.equal(shellSessionToken(), null)
    saveServerAddress(SCAN)
    assert.equal(shellSessionToken(), ACCESS)
  } finally {
    phone.restore()
  }
})

test('a deferred server belongs to the sign-in that discovered it, even after another approval', async () => {
  const phone = installPhone({ web: { [SCAN_SERVER_KEY]: TYPED, [SHELL_SESSION_KEY]: 'typed-server-session' } })
  try {
    const found = await completeSignIn(PORTAL, TOKENS, {
      transport: appList(LISTED_SCAN).transport, check: async () => 'accepted', defer: true,
    })
    assert.equal(found.scan?.origin, SCAN)
    assert.equal(apiBase(), TYPED)
    const next = session({ accessToken: 'access-two', refreshToken: 'refresh-two', scan: null })
    assert.ok(await keepPortalSession(next))
    assert.equal((await takeFoundServers(found)).scanProblem, 'not-kept')
    assert.equal(portalSession()?.scan, null)
    assert.equal(apiBase(), TYPED)
    assert.equal(shellSessionToken(), 'typed-server-session')
  } finally {
    phone.restore()
  }
})

test('until Connect, only the server found is asked with the token it was found with, and only while that sign-in lasts', async (t) => {
  const phone = installPhone({ web: { [SCAN_SERVER_KEY]: TYPED, [SHELL_SESSION_KEY]: 'typed-server-session' } })
  t.after(phone.restore)
  const asked: Array<{ url: string, init: RequestInit | undefined }> = []
  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(input), init })
    return new Response(null)
  }) as typeof fetch
  const tokenSentTo = async (request: typeof fetch, url: string) => {
    await request(url, { redirect: 'manual' })
    return new Headers(asked.at(-1)!.init?.headers).get('authorization')
  }
  const found = await completeSignIn(PORTAL, TOKENS, { transport: appList(LISTED_SCAN).transport, check: async () => 'open', defer: true })
  const request = foundServerFetch(found, send)
  assert.equal(await tokenSentTo(request, `${SCAN}/health`), `Bearer ${ACCESS}`)
  assert.equal(asked.at(-1)!.init?.redirect, 'error', 'and it goes nowhere from there')
  assert.equal(asked.at(-1)!.init?.credentials, 'omit')
  for (const other of [TYPED, `${SCAN}:8443`, SCAN.replace('https:', 'http:'), 'https://elsewhere.example.org']) {
    assert.equal(await tokenSentTo(request, `${other}/health`), null, other)
  }
  // One found with no sign-in kept to bind it to, as when none is approved.
  assert.equal(await tokenSentTo(foundServerFetch({ ...found, scan: { ...found.scan! } }, send), `${SCAN}/health`), null)

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + TOKENS.expiresIn * 1000 })
  assert.equal(await tokenSentTo(request, `${SCAN}/health`), null, 'the token has run out')
  t.mock.timers.reset()
  assert.equal(await tokenSentTo(request, `${SCAN}/health`), `Bearer ${ACCESS}`)
  assert.ok(await keepPortalSession(session({ accessToken: 'access-two', refreshToken: 'refresh-two', scan: null })))
  assert.equal(await tokenSentTo(request, `${SCAN}/health`), null, 'another sign-in has taken its place')
})

test('a server found with sign-in off gets the Portal token from then on, not a session from before', async () => {
  // Kept from when that server had its own sign-in on. A Companion Hub's login in front of it takes only the Portal's token.
  const phone = installPhone({ web: { [SCAN_SERVER_KEY]: SCAN, [SHELL_SESSION_KEY]: 'server-session' } })
  try {
    const found = await completeSignIn(PORTAL, TOKENS, { transport: appList(LISTED_SCAN).transport, check: async () => 'open', defer: true })
    assert.equal(shellSessionToken(), 'server-session', 'nothing changes before Connect')
    assert.equal((await takeFoundServers(found)).scan?.origin, SCAN)
    assert.equal(phone.web.has(SHELL_SESSION_KEY), false)
    assert.equal(shellSessionToken(), ACCESS)
  } finally {
    phone.restore()
  }
})

test('a deferred server whose address could not be saved leaves the original server and its session in place', async () => {
  const web = webStorage({ [SCAN_SERVER_KEY]: TYPED, [SHELL_SESSION_KEY]: 'typed-server-session' })
  const restores = [
    stubGlobal('localStorage', {
      ...web.storage,
      setItem: (key: string, value: string) => {
        if (key === SCAN_SERVER_KEY) throw new Error('QuotaExceededError')
        web.storage.setItem(key, value)
      },
    }),
    stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} }),
  ]
  try {
    const found = await completeSignIn(PORTAL, TOKENS, {
      transport: appList(LISTED_SCAN).transport, check: async () => 'accepted', defer: true,
    })
    assert.equal((await takeFoundServers(found)).scanProblem, 'not-kept')
    assert.equal(apiBase(), TYPED)
    assert.equal(portalSession()?.scan, null)
    assert.equal(shellSessionToken(), 'typed-server-session')
  } finally {
    restores.forEach((put) => put())
  }
})

test("the latest sign-in is the one sent: the server's own session, kept after the Portal's, wins until it is dropped", async () => {
  const phone = installPhone({ web: { [SCAN_SERVER_KEY]: SCAN } })
  try {
    assert.equal(await keepPortalSession(session()), true)
    assert.equal(shellSessionToken(), ACCESS)
    assert.equal(await keepShellSession(SCAN, 'server-session'), true)
    assert.equal(shellSessionToken(), 'server-session')
    assert.equal(await keepPortalSession(session({ expiresAt: Date.now() - 1 })), true)
    phone.web.delete(SHELL_SESSION_KEY)
    assert.equal(shellSessionToken(), null, 'a Portal token that has run out is not sent')
  } finally {
    phone.restore()
  }
})

test('no Scan server listed, or none that answers, leaves the typed address and its sign-in alone', async () => {
  for (const [scan, check, problem] of [
    [[], 'accepted', 'none-listed'],
    [LISTED_SCAN, 'no-answer', 'no-answer'],
  ] as const) {
    const phone = installPhone({ web: { [SCAN_SERVER_KEY]: TYPED, [SHELL_SESSION_KEY]: 'typed-server-session' } })
    try {
      const result = await completeSignIn(PORTAL, TOKENS, { transport: appList([...scan]).transport, check: async () => check })
      assert.equal(result.scan, null)
      assert.equal(result.scanProblem, problem)
      assert.equal(phone.web.get(SCAN_SERVER_KEY), TYPED)
      assert.equal(shellSessionToken(), 'typed-server-session')
      assert.equal(portalSession()?.scan, null, 'the token is sent nowhere')
    } finally {
      phone.restore()
    }
  }
})

test("a Scan server that does not take the Portal token yet is still used, and keeps the server's own sign-in", async () => {
  const phone = installPhone({ web: { [SCAN_SERVER_KEY]: SCAN, [SHELL_SESSION_KEY]: 'server-session' } })
  try {
    const result = await completeSignIn(PORTAL, TOKENS, { transport: appList(LISTED_SCAN).transport, check: async () => 'refused' })
    assert.equal(result.scan?.check, 'refused')
    assert.equal(shellSessionToken(), 'server-session', 'the session that may still work there')
    assert.equal(portalSession()?.scanCheck, 'refused')
  } finally {
    phone.restore()
  }
})

/** The desktop app: web storage and Tauri's global, with no Capacitor. Its Portal requests go through each test's transport. */
function installDesktop(web: Record<string, string> = {}) {
  const storage = webStorage(web)
  const restores = [stubGlobal('localStorage', storage.storage), stubGlobal('__TAURI_INTERNALS__', {}), stubGlobal('Capacitor', undefined)]
  return { web: storage.map, restore: () => restores.forEach((put) => put()) }
}

const LOCAL = 'http://localhost:8000'
/** A self-hosted Scan server added on the Portal as on this computer, twice: at 127.0.0.1 and at localhost. */
const LISTED_LOCAL = [
  { slug: 'ci-web-xr-scan', url: 'http://127.0.0.1:8000', deviceName: 'Studio Mac', resource: HUB, reach: 'this-machine', source: 'self-hosted', scope: 'this-computer' },
  { slug: 'ci-web-xr-scan', url: `${LOCAL}/`, deviceName: 'Studio Mac', resource: HUB, reach: 'this-machine', source: 'self-hosted', scope: 'this-computer' },
]

test("the desktop app uses its own computer's Scan server at http://localhost when the Portal lists it as on this machine, and still does after a reload", async () => {
  const desktop = installDesktop({ [SCAN_SERVER_KEY]: TYPED })
  try {
    const asked: string[] = []
    const check = async (origin: string): Promise<ScanCheck> => { asked.push(origin); return 'accepted' }
    const result = await completeSignIn(PORTAL, TOKENS, { transport: appList(LISTED_LOCAL).transport, check })
    assert.deepEqual(asked, [LOCAL], 'http://127.0.0.1 is not tried: the app cannot reach it')
    assert.deepEqual(result.scan, { origin: LOCAL, name: 'Studio Mac', check: 'accepted' })
    assert.equal(desktop.web.get(SCAN_SERVER_KEY), LOCAL)
    assert.equal(apiBase(), LOCAL)
    assert.equal(shellSessionToken(), ACCESS)
  } finally {
    desktop.restore()
  }
  // The next page reads the same storage afresh.
  const reloaded = installDesktop(Object.fromEntries(desktop.web))
  try {
    assert.equal(portalSession()?.scan, LOCAL)
    assert.equal(apiBase(), LOCAL)
    assert.equal(shellSessionToken(), ACCESS)
  } finally {
    reloaded.restore()
  }
  // Listed at 127.0.0.1 alone, it is listed but cannot be used: not the same as an account with no Scan server.
  const unreachable = installDesktop({ [SCAN_SERVER_KEY]: TYPED })
  try {
    const result = await completeSignIn(PORTAL, TOKENS, { transport: appList([LISTED_LOCAL[0]]).transport, check: async () => 'accepted' })
    assert.equal(result.scan, null)
    assert.equal(result.scanProblem, 'unusable')
    assert.equal(unreachable.web.get(SCAN_SERVER_KEY), TYPED)
  } finally {
    unreachable.restore()
  }
})

test('a phone never uses a Scan server listed as on the computer it runs on, and says it is listed but cannot be used', async () => {
  const httpsLocal = [{ ...LISTED_LOCAL[1], url: 'https://localhost:8443' }]
  for (const listed of [LISTED_LOCAL, httpsLocal]) {
    const phone = installPhone({ web: { [SCAN_SERVER_KEY]: TYPED, [SHELL_SESSION_KEY]: 'typed-server-session' } })
    try {
      const asked: string[] = []
      const check = async (origin: string): Promise<ScanCheck> => { asked.push(origin); return 'accepted' }
      const result = await completeSignIn(PORTAL, TOKENS, { transport: appList(listed).transport, check })
      assert.equal(result.scan, null)
      assert.equal(result.scanProblem, 'unusable')
      assert.deepEqual(asked, [])
      assert.equal(phone.web.get(SCAN_SERVER_KEY), TYPED)
      assert.equal(shellSessionToken(), 'typed-server-session')
    } finally {
      phone.restore()
    }
  }
})

test('a server found that this device cannot keep with its sign-in is not switched to: the server it had and that server\'s own session stay, and the screen hears why', async () => {
  const web = webStorage({ [SCAN_SERVER_KEY]: TYPED, [SHELL_SESSION_KEY]: 'typed-server-session' })
  let sessionWrites = 0
  const restores = [
    // The Android app's storage takes the sign-in, then refuses the session the second time (full, or blocked).
    stubGlobal('localStorage', {
      ...web.storage,
      setItem: (key: string, value: string) => {
        if (key === PORTAL_SESSION_KEY && ++sessionWrites > 1) throw new Error('QuotaExceededError')
        web.storage.setItem(key, value)
      },
    }),
    stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} }),
  ]
  try {
    const result = await completeSignIn(PORTAL, TOKENS, { transport: appList(LISTED_SCAN, LISTED_MEMORY).transport, check: async () => 'accepted' })
    assert.deepEqual(result, { kept: true, account: 'Ada', scan: null, scanProblem: 'not-kept', memory: 'Studio Hub' })
    assert.equal(sessionWrites, 2)
    assert.equal(web.map.get(SCAN_SERVER_KEY), TYPED, 'the device stays with its server')
    assert.equal(shellSessionToken(), 'typed-server-session', 'and keeps its own session there')
    assert.equal(portalSession()?.scan, null, 'the Portal token goes nowhere')
  } finally {
    restores.forEach((put) => put())
  }
})

test('a token addressed to no appliance asks no server, and an account that lists none is told so', async () => {
  // The approval page offers no Hub when the account lists no Scan server: that reads as None on the account, not
  // No Hub picked (the design's decision 25). A list that names one, or that can't be read, keeps No Hub picked.
  const phone = installPhone({ web: { [SCAN_SERVER_KEY]: TYPED } })
  try {
    for (const [reply, problem] of [
      [json(200, { apps: LISTED_SCAN }), 'no-device'],
      [json(200, { apps: [] }), 'none-listed'],
      [json(401, { error: 'unauthorized' }), 'no-device'],
      ['no-answer', 'no-device'],
    ] as const) {
      const list = portal(() => reply)
      const asked: string[] = []
      const result = await completeSignIn(PORTAL, { ...TOKENS, accessToken: jwt({ aud: 'companion-unity-scan', email: 'ada@example.org' }) }, {
        transport: list.transport,
        check: async (origin) => { asked.push(origin); return 'accepted' },
      })
      assert.equal(result.scanProblem, problem, JSON.stringify(reply))
      assert.equal(result.account, 'ada@example.org')
      assert.equal(result.scan, null)
      assert.deepEqual(asked, [], 'no server is asked about the token')
      assert.deepEqual(list.sent.map((request) => new URL(request.url).searchParams.get('slug')), ['ci-web-xr-scan'], 'one look at the Scan servers')
      assert.equal(phone.web.get(SCAN_SERVER_KEY), TYPED, 'the device stays with its server')
    }
  } finally {
    phone.restore()
  }
})

test('tokens this device cannot keep are revoked at once, and the sign-in has not finished', async () => {
  const restores = [
    stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError') }, removeItem: () => undefined }),
    stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} }),
  ]
  try {
    const list = appList(LISTED_SCAN)
    const result = await completeSignIn(PORTAL, TOKENS, { transport: list.transport, check: async () => 'accepted' })
    assert.equal(result.kept, false)
    assert.deepEqual(list.sent.map((request) => new URL(request.url).pathname), ['/api/auth/oauth2/revoke'])
  } finally {
    restores.forEach((put) => put())
  }
})

// ── Keeping and renewing the tokens ───────────────────────────────────────────────────────────────────────────────────

const RENEWED = jwt({ aud: ['companion-unity-scan', HUB], name: 'Ada' })

// A form, as CI-Portal docs/DEVICE_AUTHORIZATION.md (Refreshing) has it: the Portal finds a device app's client for the
// refresh grant in a form body only (createAuth.ts, buildTrustedClients).
test('in its last minute the token is renewed once, as a form, through the phone\'s native HTTP, and requests wait for it', async () => {
  const phone = installPhone({
    web: { [SCAN_SERVER_KEY]: SCAN },
    http: () => ({ status: 200, data: { access_token: RENEWED, token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-two' } }),
  })
  try {
    await keepPortalSession(session({ expiresAt: Date.now() + 30_000 }))
    await Promise.all([shellSessionReady(), shellSessionReady(), shellSessionReady()])
    assert.equal(phone.calls.length, 1, 'one renewal: a refresh token sent twice ends the sign-in')
    const call = phone.calls[0]!
    assert.equal(call.url, `${PORTAL}/api/auth/oauth2/token`)
    assert.equal(call.method, 'POST')
    assert.equal(call.headers['Content-Type'], 'application/x-www-form-urlencoded')
    assert.equal(call.data, 'grant_type=refresh_token&refresh_token=refresh-one&client_id=companion-unity-scan')
    assert.equal(shellSessionToken(), RENEWED)
    const kept = JSON.parse(phone.web.get(PORTAL_SESSION_KEY) ?? '{}') as Record<string, unknown>
    assert.equal(kept['refreshToken'], 'refresh-two', 'the new refresh token is kept: the old one is spent')
    await shellSessionReady()
    assert.equal(phone.calls.length, 1, 'a fresh token is not renewed')
  } finally {
    phone.restore()
  }
})

test('a renewal refused with invalid_grant ends the sign-in; one that gets no answer keeps it and waits ten seconds', async () => {
  let phone = installPhone({ web: { [SCAN_SERVER_KEY]: SCAN }, http: () => ({ status: 400, data: { error: 'invalid_grant' } }) })
  try {
    await keepPortalSession(session({ expiresAt: Date.now() + 30_000 }))
    await shellSessionReady()
    assert.equal(portalSession(), null)
    assert.equal(phone.web.has(PORTAL_SESSION_KEY), false)
    assert.equal(shellSessionToken(), null)
  } finally {
    phone.restore()
  }

  phone = installPhone({ web: { [SCAN_SERVER_KEY]: SCAN } })
  try {
    const now = Date.now()
    await keepPortalSession(session({ expiresAt: now + 30_000 }))
    await portalSessionReady(SCAN, { now: () => now })
    await portalSessionReady(SCAN, { now: () => now + 9_000 })
    assert.equal(phone.calls.length, 1, 'not tried again within ten seconds')
    assert.equal(portalSession()?.refreshToken, 'refresh-one', 'kept')
    await portalSessionReady(SCAN, { now: () => now + 10_000 })
    assert.equal(phone.calls.length, 2)
    await portalSessionReady(TYPED, { now: () => now + 30_000 })
    assert.equal(phone.calls.length, 2, 'requests to another server never renew it')
  } finally {
    phone.restore()
  }
})

/** A Keychain of one app: its items, and the calls made to it. A reloaded page gets a new plugin over the same items. */
function fakeKeychain(items = new Map<string, string>()) {
  const calls: string[] = []
  const plugin: KeychainPlugin = {
    async get({ key }) { calls.push(`get ${key}`); const value = items.get(key); return value === undefined ? {} : { value } },
    async set({ key, value }) { calls.push(`set ${key}`); items.set(key, value) },
    async remove({ key }) { calls.push(`remove ${key}`); items.delete(key) },
  }
  return { plugin, items, calls }
}

test('on iOS the Portal sign-in is kept in the Keychain, web storage holds only a marker, and the Keychain is read only when it is there', async () => {
  const keychain = fakeKeychain()
  let phone = installPhone({ keychain: keychain.plugin, web: { [SCAN_SERVER_KEY]: SCAN } })
  try {
    assert.equal(await keepPortalSession(session()), true)
    assert.equal(phone.web.get(PORTAL_SESSION_KEY), 'keychain')
    assert.equal([...phone.web.values()].some((value) => value.includes('refresh-one') || value.includes(ACCESS)), false)
    assert.equal(JSON.parse(keychain.items.get(PORTAL_SESSION_KEY) ?? '{}').refreshToken, 'refresh-one')
  } finally {
    phone.restore()
  }

  // The next page: the same Keychain, read once the page asks for it.
  const reloaded = fakeKeychain(keychain.items)
  phone = installPhone({ keychain: reloaded.plugin, web: { [SCAN_SERVER_KEY]: SCAN, [PORTAL_SESSION_KEY]: 'keychain' } })
  try {
    assert.equal(shellSessionToken(), null, 'nothing before the Keychain answers')
    await shellSessionReady()
    assert.equal(shellSessionToken(), ACCESS)
  } finally {
    phone.restore()
  }

  // A phone that never signed in at the Portal does not ask the Keychain for it.
  const fresh = fakeKeychain()
  phone = installPhone({ keychain: fresh.plugin, web: { [SCAN_SERVER_KEY]: SCAN } })
  try {
    await loadPortalSession()
    await shellSessionReady()
    assert.equal(fresh.calls.includes(`get ${PORTAL_SESSION_KEY}`), false)
  } finally {
    phone.restore()
  }
})

// ── Signing out ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** A Scan server's logout route answering `status` (or nothing), and the requests it got: where, how, with what token. */
function logoutRoute(status: number | 'no-answer' = 200) {
  const told: Array<{ url: string; method: string | undefined; authorization: string | null; credentials: RequestCredentials | undefined }> = []
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    told.push({ url: String(url), method: init?.method, authorization: new Headers(init?.headers).get('Authorization'), credentials: init?.credentials })
    if (status === 'no-answer') throw new TypeError('Failed to fetch')
    return new Response('{"ok":true}', { status })
  }) as typeof fetch
  return { told, fetchFn }
}

test('a shell signs out by telling its Scan server, revoking the refresh token at the Portal as a form, and forgetting every token and sign-in in progress', async () => {
  const phone = installPhone({
    web: { [SCAN_SERVER_KEY]: SCAN, [SHELL_SESSION_KEY]: 'server-session', [SHELL_SIGN_IN_PENDING_KEY]: '{}', [PORTAL_SIGN_IN_PENDING_KEY]: '{}' },
    http: () => ({ status: 200, data: '' }),
  })
  const server = logoutRoute()
  try {
    await keepPortalSession(session())
    assert.deepEqual(await signOut({ fetchFn: server.fetchFn }), { portalTold: true, serverTold: true, forgotten: true })
    // Each token the device holds for the server, as the Bearer header: a server that ends what a Bearer token names
    // refuses both from now on.
    assert.deepEqual(server.told, [
      { url: `${SCAN}/authenticate/logout`, method: 'POST', authorization: 'Bearer server-session', credentials: 'omit' },
      { url: `${SCAN}/authenticate/logout`, method: 'POST', authorization: `Bearer ${ACCESS}`, credentials: 'omit' },
    ])
    assert.deepEqual(phone.calls, [{
      url: `${PORTAL}/api/auth/oauth2/revoke`,
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      data: 'token=refresh-one&token_type_hint=refresh_token&client_id=companion-unity-scan',
      connectTimeout: 15_000,
      readTimeout: 15_000,
    }])
    assert.deepEqual([...phone.web.keys()], [SCAN_SERVER_KEY, WALK_ACCOUNT_BOUNDARY_KEY], 'only the server address and local history lock remain')
    assert.equal(phone.web.get(WALK_ACCOUNT_BOUNDARY_KEY), '1', 'no identity or credential in the lock')
    assert.equal(shellSessionToken(), null)
  } finally {
    phone.restore()
  }
})

test('a sign-out in the last minute of the access token, or after it, renews nothing: the one Portal request is the revocation', async () => {
  for (const expiresAt of [Date.now() + 30_000, Date.now() - 60_000]) {
    const phone = installPhone({ web: { [SCAN_SERVER_KEY]: SCAN }, http: () => ({ status: 200, data: '' }) })
    const server = logoutRoute()
    try {
      await keepPortalSession(session({ expiresAt }))
      assert.deepEqual(await signOut({ fetchFn: server.fetchFn }), {
        portalTold: true,
        serverTold: expiresAt > Date.now() ? true : null,
        forgotten: true,
      })
      assert.deepEqual(phone.calls.map((call) => call.url), [`${PORTAL}/api/auth/oauth2/revoke`], 'no refresh token is spent on the way out')
      // A token still in time is sent so the server can end it; one that has run out is refused there anyway.
      assert.deepEqual(server.told.map((call) => call.authorization), expiresAt > Date.now() ? [`Bearer ${ACCESS}`] : [])
    } finally {
      phone.restore()
    }
  }
})

test('a sign-out the server or the Portal cannot be told of still forgets everything on the device, and says so', async () => {
  const phone = installPhone({ web: { [SCAN_SERVER_KEY]: SCAN }, http: () => 'no-answer' })
  try {
    await keepPortalSession(session())
    const server = logoutRoute('no-answer')
    assert.deepEqual(await signOut({ fetchFn: server.fetchFn }), { portalTold: false, serverTold: false, forgotten: true })
    assert.equal(server.told.length, 1, 'the Portal token was the one token for the server')
    assert.equal(portalSession(), null)
    assert.equal(phone.web.has(PORTAL_SESSION_KEY), false)
  } finally {
    phone.restore()
  }
  const signedOut = installPhone({ web: { [SCAN_SERVER_KEY]: SCAN } })
  try {
    const server = logoutRoute()
    assert.deepEqual(await signOut({ fetchFn: server.fetchFn }), { portalTold: null, serverTold: null, forgotten: true }, 'nothing held: nobody to tell')
    assert.equal(signedOut.calls.length, 0)
    assert.equal(server.told.length, 0)
  } finally {
    signedOut.restore()
  }
  // A server with sign-in off has no logout route, and nothing of this device's to end.
  const open = installPhone({ web: { [SCAN_SERVER_KEY]: SCAN, [SHELL_SESSION_KEY]: 'server-session' } })
  try {
    assert.deepEqual(await signOut({ fetchFn: logoutRoute(404).fetchFn }), { portalTold: null, serverTold: true, forgotten: true })
  } finally {
    open.restore()
  }
})

test('a browser signs out with POST /authenticate/logout and its cookie; a server with sign-in off has nothing to end', async () => {
  const ok = logoutRoute(200)
  assert.deepEqual(await signOut({ fetchFn: ok.fetchFn }), { portalTold: null, serverTold: true, forgotten: false })
  assert.deepEqual(ok.told, [{ url: '/authenticate/logout', method: 'POST', authorization: null, credentials: 'same-origin' }])
  assert.deepEqual(await signOut({ fetchFn: logoutRoute(404).fetchFn }), { portalTold: null, serverTold: true, forgotten: false })
  assert.deepEqual(await signOut({ fetchFn: logoutRoute('no-answer').fetchFn }), { portalTold: null, serverTold: false, forgotten: false })
  assert.deepEqual(await signOut({ fetchFn: logoutRoute(500).fetchFn }), { portalTold: null, serverTold: false, forgotten: false })
})

// ── The shell's request wrapper ───────────────────────────────────────────────────────────────────────────────────────

test('a request to the Portal never waits for the Scan server\'s session, so a renewal cannot wait on itself, and nor does one that brings its own Authorization', async () => {
  let answerKeychain: (value: { value?: string }) => void = () => undefined
  const keychain = fakeKeychain()
  keychain.plugin.get = () => new Promise((resolve) => { answerKeychain = resolve })
  const sent: string[] = []
  const phone = installPhone({ keychain: keychain.plugin, web: { [SCAN_SERVER_KEY]: SCAN } })
  const restoreFetch = stubGlobal('fetch', async (input: string | URL | Request) => {
    sent.push(String(input))
    return new Response('{}')
  })
  try {
    installShellSession(SCAN)
    await fetch(`${PORTAL}/api/auth/oauth2/token`, { method: 'POST' })
    assert.deepEqual(sent, [`${PORTAL}/api/auth/oauth2/token`])
    // One that names its own credential, as the sign-out's do, would not get the session, so it does not wait for it.
    await fetch(`${SCAN}/authenticate/logout`, { method: 'POST', headers: { Authorization: 'Bearer its-own' } })
    assert.deepEqual(sent, [`${PORTAL}/api/auth/oauth2/token`, `${SCAN}/authenticate/logout`])
    const toServer = fetch(`${SCAN}/projects`)
    await settle()
    assert.equal(sent.length, 2, 'a request to the server waits for the Keychain')
    answerKeychain({})
    await toServer
    assert.deepEqual(sent, [`${PORTAL}/api/auth/oauth2/token`, `${SCAN}/authenticate/logout`, `${SCAN}/projects`])
  } finally {
    restoreFetch()
    phone.restore()
  }
})
