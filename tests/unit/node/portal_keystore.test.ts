/**
 * Where the Android app keeps its Companion Portal sign-in (G9): sealed by its ScanKeystore plugin with a key of the
 * Android Keystore (mobile/android/app/src/main/java/com/companionintelligence/scan/ScanKeystorePlugin.java), never in
 * the WebView's storage, with the access token held in memory for the app's run and never written, and the refresh
 * token never held (src/shared/portal-session.ts). Also what every app does when its store refuses a renewal's new
 * pair: no later page may send the spent refresh token. The plugin is a stand-in here, so this runs in Node; the sealed
 * format itself is tested on the JVM (mobile/android/app/src/test/java/com/companionintelligence/scan/KeystoreSealTest.java),
 * and the plugin's source is read below for what a stand-in cannot show. Every token here is made up.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/portal_keystore.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { shellSessionReady, shellSessionToken } from '../../../src/shared/api-base.ts'
import { lookAgain } from '../../../src/shared/portal-device-sign-in.ts'
import { type PortalTransport } from '../../../src/shared/portal-http.ts'
import {
  keepPortalSession,
  keystore,
  LEAVE_WAIT_MS,
  leavePage,
  loadPortalSession,
  portalSession,
  portalSessionLost,
  renewPortalSession,
  type KeystorePlugin,
  type PortalSession,
} from '../../../src/shared/portal-session.ts'
import { type KeychainPlugin } from '../../../src/shared/shell-session-store.ts'
import { signOut } from '../../../src/shared/sign-out.ts'
import { PORTAL_SESSION_KEY, SCAN_SERVER_KEY } from '../../../src/shared/storage-keys.ts'
import { LOST_SIGN_IN_TEXT, signInView, type ViewContext } from '../../../src/ui/portal-sign-in-dialog.ts'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const PORTAL = 'https://portal.example.org'
const SCAN = 'https://scan.example.org'
const HUB = 'urn:ci:device:hub-1'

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

const ACCESS = jwt({ aud: ['companion-unity-scan', HUB], name: 'Ada' })
const RENEWED = jwt({ aud: ['companion-unity-scan', HUB], name: 'Ada', renewed: true })
const RENEWED_AGAIN = jwt({ aud: ['companion-unity-scan', HUB], name: 'Ada', renewed: 2 })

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

/**
 * One install of the Android app as the plugin sees it: what is sealed, which outlives the app's run, and what is held
 * for the run, with every value hold was given (`holds`). `unopenable` names sealed values whose Keystore key is gone;
 * `refuse` makes set fail, and `removeFails` remove.
 */
function androidApp() {
  return {
    sealed: new Map<string, string>(),
    held: new Map<string, string>(),
    holds: [] as string[],
    unopenable: new Set<string>(),
    refuse: false,
    getFails: false,
    removeFails: false,
  }
}
type AndroidApp = ReturnType<typeof androidApp>

/**
 * The ScanKeystore plugin of one page over `app`, as ScanKeystorePlugin.java answers, and the calls the page made for the
 * Portal sign-in. The Scan server's own session is sealed by it too (tests/unit/node/shell_session_keychain.test.ts).
 */
function fakeKeystore(app: AndroidApp) {
  const calls: string[] = []
  const note = (call: string, key: string) => {
    if (key === PORTAL_SESSION_KEY) calls.push(call)
  }
  const plugin: KeystorePlugin = {
    async get({ key }) {
      note('get', key)
      if (app.getFails) throw new Error('The sealed value could not be read.')
      if (app.unopenable.has(key)) {
        // The plugin deletes what it cannot open, and what is held for it.
        app.unopenable.delete(key)
        app.sealed.delete(key)
        app.held.delete(key)
        return { lost: true }
      }
      const value = app.sealed.get(key)
      return value === undefined ? {} : { value }
    },
    async set({ key, value }) {
      note('set', key)
      app.held.delete(key)
      if (app.refuse) throw new Error('The value could not be sealed.')
      app.sealed.set(key, value)
    },
    async remove({ key }) {
      note('remove', key)
      if (app.removeFails) throw new Error('The plugin did not answer.')
      app.sealed.delete(key)
      app.held.delete(key)
    },
    async hold({ key, value }) {
      note('hold', key)
      app.holds.push(value)
      app.held.set(key, value)
    },
    async held({ key }) {
      note('held', key)
      const value = app.held.get(key)
      return value === undefined ? {} : { value }
    },
  }
  return { plugin, calls }
}

interface NativeCall { url: string; method: string; headers: Record<string, string>; data?: string }
type NativeReply = { status: number; data?: unknown } | 'no-answer'

/**
 * A page of the Android app: web storage holding `web`, and Capacitor with the ScanKeystore plugin over `app` and its
 * HTTP plugin answering `http`. Each call is a new page: the plugin object is new, so the page reads its stores afresh.
 */
function androidPage(app: AndroidApp, options: { web?: Map<string, string>; http?: (call: NativeCall) => NativeReply | Promise<NativeReply>; keychain?: KeychainPlugin } = {}) {
  const web = options.web ?? new Map<string, string>([[SCAN_SERVER_KEY, SCAN]])
  const http = options.http ?? (() => 'no-answer')
  const portalCalls: NativeCall[] = []
  const store = fakeKeystore(app)
  const restores = [
    stubGlobal('localStorage', {
      getItem: (key: string) => web.get(key) ?? null,
      setItem: (key: string, value: string) => { web.set(key, value) },
      removeItem: (key: string) => { web.delete(key) },
    }),
    stubGlobal('Capacitor', {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        ScanKeystore: store.plugin,
        ...(options.keychain ? { ScanKeychain: options.keychain } : {}),
        CapacitorHttp: {
          request: async (call: NativeCall) => {
            portalCalls.push(call)
            const reply = await http(call)
            if (reply === 'no-answer') throw new Error('The Internet connection appears to be offline.')
            return reply
          },
        },
      },
    }),
  ]
  return { web, calls: store.calls, portalCalls, restore: () => restores.forEach((put) => put()) }
}

/** Every value the WebView's storage holds, as one string: no token may be in it. */
const webText = (web: Map<string, string>) => [...web.values()].join('\n')

const RENEWAL = (call: NativeCall) => (call.url.endsWith('/api/auth/oauth2/token')
  ? { status: 200, data: { access_token: RENEWED, token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-two' } }
  : 'no-answer' as const)

// ── Kept ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

test('on Android the refresh token is sealed by the Keystore plugin, the access token is never written, and storage holds a marker', async () => {
  const app = androidApp()
  const page = androidPage(app)
  try {
    assert.equal(await keepPortalSession(session()), true)
    assert.equal(page.web.get(PORTAL_SESSION_KEY), 'keystore')
    assert.doesNotMatch(webText(page.web), /refresh-one/)
    assert.ok(!webText(page.web).includes(ACCESS))

    const sealed = JSON.parse(app.sealed.get(PORTAL_SESSION_KEY) ?? '{}') as Record<string, unknown>
    assert.equal(sealed['refreshToken'], 'refresh-one')
    assert.equal(sealed['scan'], SCAN, 'what was found with it is kept with it')
    assert.equal('accessToken' in sealed, false, 'the access token is not sealed: it is never written')
    assert.equal('expiresAt' in sealed, false)
    assert.ok(!(app.sealed.get(PORTAL_SESSION_KEY) ?? '').includes(ACCESS))

    // Held for this run of the app, in the plugin's memory, so the next page need not renew it.
    assert.equal(JSON.parse(app.held.get(PORTAL_SESSION_KEY) ?? '{}').accessToken, ACCESS)
    assert.deepEqual(page.calls, ['set', 'hold'], 'sealed first, then held: what is held is never older than what is sealed')
    assert.equal(shellSessionToken(), ACCESS)
  } finally {
    page.restore()
  }
})

test('a page opened later in the same run takes the access token held in memory, and asks nothing of the Portal', async () => {
  const app = androidApp()
  let page = androidPage(app)
  try {
    await keepPortalSession(session())
  } finally {
    page.restore()
  }
  page = androidPage(app, { web: page.web, http: RENEWAL })
  try {
    assert.equal(shellSessionToken(), null, 'nothing before the store answers')
    await shellSessionReady()
    assert.equal(shellSessionToken(), ACCESS)
    // Only the access token is held: the refresh token, and what was found with it, are read from the sealed value.
    assert.deepEqual(page.calls, ['held', 'get'])
    assert.equal(portalSession()?.refreshToken, 'refresh-one')
    assert.equal(portalSession()?.scan, SCAN)
    assert.deepEqual(page.portalCalls, [])
  } finally {
    page.restore()
  }
})

test('after the app is opened again, the first request renews the access token at the Portal before it sends one', async () => {
  const app = androidApp()
  let page = androidPage(app)
  try {
    await keepPortalSession(session())
  } finally {
    page.restore()
  }

  // A new run: Android ended the process, and what was held went with it.
  app.held.clear()
  page = androidPage(app, { web: page.web, http: RENEWAL })
  try {
    await loadPortalSession()
    assert.deepEqual(page.calls, ['held', 'get'])
    assert.equal(portalSession()?.refreshToken, 'refresh-one')
    assert.equal(portalSession()?.accessToken, '', 'no access token was kept to read')
    assert.equal(shellSessionToken(), null)
    await shellSessionReady()
    assert.equal(page.portalCalls.length, 1)
    assert.equal(page.portalCalls[0]?.data, 'grant_type=refresh_token&refresh_token=refresh-one&client_id=companion-unity-scan')
    assert.equal(shellSessionToken(), RENEWED)
    const sealed = JSON.parse(app.sealed.get(PORTAL_SESSION_KEY) ?? '{}') as Record<string, unknown>
    assert.equal(sealed['refreshToken'], 'refresh-two', 'the new refresh token is sealed: the old one is spent')
    assert.equal('accessToken' in sealed, false)
    assert.ok(!(app.sealed.get(PORTAL_SESSION_KEY) ?? '').includes(RENEWED))
    assert.equal(JSON.parse(app.held.get(PORTAL_SESSION_KEY) ?? '{}').accessToken, RENEWED)
    assert.ok(!webText(page.web).includes(RENEWED))
  } finally {
    page.restore()
  }

  // Opened again with no Portal in reach: no stale token is sent, and the sign-in is kept for a later try.
  app.held.clear()
  page = androidPage(app, { web: page.web })
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), null)
    assert.equal(portalSession()?.refreshToken, 'refresh-two')
    assert.equal(page.web.get(PORTAL_SESSION_KEY), 'keystore')
  } finally {
    page.restore()
  }
})

test('a value sealed with an access token in it is not read as having one', async () => {
  const app = androidApp()
  app.sealed.set(PORTAL_SESSION_KEY, JSON.stringify(session()))
  const page = androidPage(app, { web: new Map([[SCAN_SERVER_KEY, SCAN], [PORTAL_SESSION_KEY, 'keystore']]) })
  try {
    await loadPortalSession()
    assert.equal(portalSession()?.accessToken, '')
    assert.equal(portalSession()?.expiresAt, 0)
    assert.equal(shellSessionToken(), null)
  } finally {
    page.restore()
  }
})

test('Look again with no access token renews first, and never sends an empty one', async () => {
  const app = androidApp()
  app.sealed.set(PORTAL_SESSION_KEY, JSON.stringify({ portal: PORTAL, refreshToken: 'refresh-one', device: HUB, scan: null }))
  const page = androidPage(app, { web: new Map([[SCAN_SERVER_KEY, SCAN], [PORTAL_SESSION_KEY, 'keystore']]) })
  try {
    const found = await lookAgain()
    assert.equal(found?.scanProblem, 'lookup-failed')
    assert.deepEqual(page.portalCalls.map((call) => new URL(call.url).pathname), ['/api/auth/oauth2/token'], 'the renewal got no answer, and nothing else was asked')
    assert.ok(page.portalCalls.every((call) => call.headers['Authorization'] === undefined))
  } finally {
    page.restore()
  }
})

test('what is held for the run is the access token and when it runs out, never the refresh token: after a sign-in, a renewal, and a move from plain storage', async () => {
  // A sign-in in the last minute of its access token, so the next page renews it.
  const app = androidApp()
  let page = androidPage(app)
  try {
    assert.equal(await keepPortalSession(session({ expiresAt: Date.now() + 30_000 })), true)
  } finally {
    page.restore()
  }
  page = androidPage(app, { web: page.web, http: RENEWAL })
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), RENEWED)
  } finally {
    page.restore()
  }
  // On another install, a sign-in an older build kept in plain storage, moved into the store.
  const moved = androidApp()
  page = androidPage(moved, { web: new Map([[SCAN_SERVER_KEY, SCAN], [PORTAL_SESSION_KEY, JSON.stringify(session())]]) })
  try {
    await loadPortalSession()
  } finally {
    page.restore()
  }

  const holds = [...app.holds, ...moved.holds]
  assert.deepEqual(holds.map((value) => JSON.parse(value).accessToken), [ACCESS, RENEWED, ACCESS], 'held after the sign-in, the renewal and the move')
  for (const value of holds) {
    assert.deepEqual(Object.keys(JSON.parse(value)).sort(), ['accessToken', 'expiresAt'])
    assert.ok(!value.includes('refresh-one') && !value.includes('refresh-two'), 'no refresh token is held')
  }
})

// ── Moved once ────────────────────────────────────────────────────────────────────────────────────────────────────────

test('a sign-in an older Android build kept in plain storage is sealed once, then removed from it', async () => {
  const app = androidApp()
  const web = new Map([[SCAN_SERVER_KEY, SCAN], [PORTAL_SESSION_KEY, JSON.stringify(session())]])
  let page = androidPage(app, { web })
  try {
    await loadPortalSession()
    assert.equal(web.get(PORTAL_SESSION_KEY), 'keystore', 'the plain value is gone, the marker in its place')
    assert.doesNotMatch(webText(web), /refresh-one/)
    assert.ok(!webText(web).includes(ACCESS))
    const sealed = JSON.parse(app.sealed.get(PORTAL_SESSION_KEY) ?? '{}') as Record<string, unknown>
    assert.equal(sealed['refreshToken'], 'refresh-one')
    assert.equal('accessToken' in sealed, false)
    // Its access token is still good, so it is held and used, with no renewal.
    assert.equal(shellSessionToken(), ACCESS)
    assert.deepEqual(page.calls, ['set', 'hold'])
    assert.equal(portalSessionLost(), false)
  } finally {
    page.restore()
  }

  // Once: the next page finds the marker, and moves nothing.
  page = androidPage(app, { web })
  try {
    await loadPortalSession()
    assert.equal(page.calls.includes('set'), false)
    assert.equal(portalSession()?.refreshToken, 'refresh-one')
  } finally {
    page.restore()
  }
})

test('a plain sign-in the store refuses is not left in plain storage: it is revoked at the Portal, and the person asked to sign in again', async () => {
  const app = androidApp()
  app.refuse = true
  const web = new Map([[SCAN_SERVER_KEY, SCAN], [PORTAL_SESSION_KEY, JSON.stringify(session())]])
  const page = androidPage(app, { web, http: () => ({ status: 200, data: '' }) })
  try {
    await loadPortalSession()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(web.get(PORTAL_SESSION_KEY), 'lost')
    assert.doesNotMatch(webText(web), /refresh-one/)
    assert.ok(!webText(web).includes(ACCESS))
    assert.equal(portalSession(), null)
    assert.equal(portalSessionLost(), true)
    assert.deepEqual(page.portalCalls.map((call) => [call.url, call.data]), [
      [`${PORTAL}/api/auth/oauth2/revoke`, 'token=refresh-one&token_type_hint=refresh_token&client_id=companion-unity-scan'],
    ])
  } finally {
    page.restore()
  }
})

test('a plain value that is no sign-in is dropped, and nothing is sealed', async () => {
  const app = androidApp()
  const web = new Map([[SCAN_SERVER_KEY, SCAN], [PORTAL_SESSION_KEY, '{"portal":"not a sign-in"}']])
  const page = androidPage(app, { web })
  try {
    await loadPortalSession()
    assert.equal(web.has(PORTAL_SESSION_KEY), false)
    assert.equal(app.sealed.size, 0)
    assert.equal(portalSessionLost(), false)
  } finally {
    page.restore()
  }
})

// ── Lost ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

test('a sealed sign-in whose Keystore key is gone is dropped, and the account screen asks for a new sign-in until there is one', async () => {
  const app = androidApp()
  let page = androidPage(app)
  try {
    await keepPortalSession(session())
  } finally {
    page.restore()
  }

  // The app opened again after a Keystore reset, or a restore that brought the file back without its key: the plugin
  // cannot open the value.
  app.held.clear()
  app.unopenable.add(PORTAL_SESSION_KEY)
  page = androidPage(app, { web: page.web })
  try {
    await shellSessionReady()
    assert.equal(portalSession(), null)
    assert.equal(shellSessionToken(), null)
    assert.equal(portalSessionLost(), true)
    assert.equal(page.web.get(PORTAL_SESSION_KEY), 'lost', 'said on the pages after this one too, with no token in it')
    assert.equal(app.sealed.size, 0)
  } finally {
    page.restore()
  }

  // The account screen, asking for and then showing a new code, says why.
  const context: ViewContext = { now: Date.now(), server: SCAN, phone: true, lost: true }
  assert.equal(signInView({ step: 'asking', portal: PORTAL }, context).parts[0]?.text, LOST_SIGN_IN_TEXT)
  const code = {
    portal: PORTAL,
    deviceCode: 'device-code-secret',
    userCode: 'WDJBMJHT',
    verificationUri: `${PORTAL}/device`,
    verificationUriComplete: `${PORTAL}/device?user_code=WDJBMJHT`,
    expiresAt: Date.now() + 300_000,
    interval: 5,
  }
  const waiting = signInView({ step: 'code', code, status: 'waiting' }, context).parts
  assert.equal(waiting[0]?.text, LOST_SIGN_IN_TEXT)
  assert.equal(waiting[1]?.kind, 'code', 'then the code, the largest text, as before')
  assert.equal(signInView({ step: 'asking', portal: PORTAL }, { ...context, lost: false }).parts.some((part) => part.text === LOST_SIGN_IN_TEXT), false)

  // The next page still says so, without asking the plugin for what is gone.
  page = androidPage(app, { web: page.web })
  try {
    await loadPortalSession()
    assert.equal(portalSessionLost(), true)
    assert.deepEqual(page.calls, [])
    // A new sign-in ends it.
    assert.equal(await keepPortalSession(session({ refreshToken: 'refresh-new' })), true)
    assert.equal(portalSessionLost(), false)
    assert.equal(page.web.get(PORTAL_SESSION_KEY), 'keystore')
  } finally {
    page.restore()
  }
})

test('a store that does not answer holds no sign-in for the page, and keeps it for the next', async () => {
  const app = androidApp()
  let page = androidPage(app)
  try {
    await keepPortalSession(session())
  } finally {
    page.restore()
  }
  app.held.clear()
  app.getFails = true
  page = androidPage(app, { web: page.web })
  try {
    await loadPortalSession()
    assert.equal(portalSession(), null)
    assert.equal(portalSessionLost(), false, 'not lost: the Keystore did not answer this time')
    assert.equal(page.web.get(PORTAL_SESSION_KEY), 'keystore')
    assert.ok(app.sealed.has(PORTAL_SESSION_KEY))
  } finally {
    page.restore()
  }
})

test('a sign-in the store refuses is not kept, and nothing of it is written in plain storage', async () => {
  const app = androidApp()
  app.refuse = true
  const page = androidPage(app)
  try {
    assert.equal(await keepPortalSession(session()), false)
    assert.equal(page.web.has(PORTAL_SESSION_KEY), false)
    assert.equal(portalSession(), null)
    assert.equal(app.held.size, 0, 'nothing held for a sign-in that was not kept')
  } finally {
    page.restore()
  }
})

test('signing out removes what is sealed and what is held, and the marker', async () => {
  const app = androidApp()
  const page = androidPage(app, { http: () => ({ status: 200, data: '' }) })
  try {
    await keepPortalSession(session())
    const result = await signOut({ fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch })
    assert.equal(result.portalTold, true)
    assert.equal(app.sealed.size, 0)
    assert.equal(app.held.size, 0)
    assert.equal(page.web.has(PORTAL_SESSION_KEY), false)
    assert.ok(page.calls.includes('remove'))
  } finally {
    page.restore()
  }
})

test('the iOS Keychain is used as before where it is registered, and the Keystore plugin only in a native app', async () => {
  const items = new Map<string, string>()
  const keychain: KeychainPlugin = {
    async get({ key }) { const value = items.get(key); return value === undefined ? {} : { value } },
    async set({ key, value }) { items.set(key, value) },
    async remove({ key }) { items.delete(key) },
  }
  const app = androidApp()
  const page = androidPage(app, { keychain })
  try {
    await keepPortalSession(session())
    assert.equal(page.web.get(PORTAL_SESSION_KEY), 'keychain')
    assert.equal(JSON.parse(items.get(PORTAL_SESSION_KEY) ?? '{}').accessToken, ACCESS, 'unchanged on iOS: the Keychain keeps the whole session')
    assert.equal(app.sealed.size, 0)
  } finally {
    page.restore()
  }
  const restore = stubGlobal('Capacitor', { isNativePlatform: () => false, Plugins: { ScanKeystore: fakeKeystore(androidApp()).plugin } })
  try {
    assert.equal(keystore(), null, 'a web page never reaches it')
  } finally {
    restore()
  }
})

// ── A renewal the store refuses ──────────────────────────────────────────────────────────────────────────────────────

/** The Portal's token route: refresh-one renews as refresh-two, in its last minute too, and refresh-two as refresh-three. */
function rotatingPortal(sent: string[]) {
  return (call: NativeCall) => {
    if (!call.url.endsWith('/api/auth/oauth2/token')) return 'no-answer' as const
    const refresh = new URLSearchParams(call.data).get('refresh_token') ?? ''
    sent.push(refresh)
    const first = refresh === 'refresh-one'
    return {
      status: 200,
      data: {
        access_token: first ? RENEWED : RENEWED_AGAIN,
        token_type: 'Bearer',
        expires_in: first ? 30 : 3600,
        refresh_token: first ? 'refresh-two' : 'refresh-three',
      },
    }
  }
}

test('a renewal the store refuses is held for the run: later pages send the new refresh token, never the spent one, and the next keep seals it again', async () => {
  const app = androidApp()
  let page = androidPage(app)
  try {
    await keepPortalSession(session({ expiresAt: Date.now() + 30_000 }))
  } finally {
    page.restore()
  }
  const sent: string[] = []

  // The store refuses the new pair (full, or the Keystore did not answer). refresh-one is spent all the same.
  app.refuse = true
  page = androidPage(app, { web: page.web, http: rotatingPortal(sent) })
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), RENEWED, 'this page goes on with the new pair')
    assert.equal(app.sealed.has(PORTAL_SESSION_KEY), false, 'the spent refresh token is sealed no more')
    assert.equal(page.web.get(PORTAL_SESSION_KEY), 'held', 'and no later page reads the sealed store')
    assert.equal(JSON.parse(app.held.get(PORTAL_SESSION_KEY) ?? '{}').refreshToken, 'refresh-two', 'the run holds the new pair whole: the one place it is')
    assert.ok(!webText(page.web).includes('refresh-'))
    assert.equal(portalSessionLost(), false)
  } finally {
    page.restore()
  }

  // A later page of the run renews with refresh-two, and the store takes the new pair this time.
  app.refuse = false
  page = androidPage(app, { web: page.web, http: rotatingPortal(sent) })
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), RENEWED_AGAIN)
    assert.deepEqual(page.calls, ['held', 'set', 'hold'], 'the sealed store is not read under the held marker')
    assert.equal(page.web.get(PORTAL_SESSION_KEY), 'keystore')
    assert.equal(JSON.parse(app.sealed.get(PORTAL_SESSION_KEY) ?? '{}').refreshToken, 'refresh-three', 'sealed again at the next keep')
    assert.deepEqual(Object.keys(JSON.parse(app.held.get(PORTAL_SESSION_KEY) ?? '{}')).sort(), ['accessToken', 'expiresAt'], 'and no refresh token is held any more')
  } finally {
    page.restore()
  }
  assert.deepEqual(sent, ['refresh-one', 'refresh-two'], 'each refresh token sent once: the spent one never again')
})

test('a page left while its renewal is on the wire goes once the new pair is kept, so the next page sends the new refresh token', async () => {
  const app = androidApp()
  let page = androidPage(app)
  try {
    await keepPortalSession(session({ expiresAt: Date.now() + 30_000 }))
  } finally {
    page.restore()
  }
  const sent: string[] = []
  let answer = (): void => assert.fail('nothing was asked')
  const portal = rotatingPortal(sent)
  page = androidPage(app, { web: page.web, http: (call) => new Promise((resolve) => { answer = () => resolve(portal(call)) }) })
  let left = 0
  try {
    const ready = shellSessionReady()
    await new Promise((resolve) => setImmediate(resolve))
    leavePage(() => {
      left += 1
      assert.equal(JSON.parse(app.sealed.get(PORTAL_SESSION_KEY) ?? '{}').refreshToken, 'refresh-two', 'kept before the page goes')
    })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(left, 0, 'the page that asked is the only one that gets the answer')
    answer()
    await ready
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(left, 1)
    leavePage(() => { left += 1 })
    assert.equal(left, 2, 'with no renewal on the wire it goes at once')
  } finally {
    page.restore()
  }

  page = androidPage(app, { web: page.web, http: portal })
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), RENEWED_AGAIN)
  } finally {
    page.restore()
  }
  assert.deepEqual(sent, ['refresh-one', 'refresh-two'], 'each refresh token sent once')
})

test('a Portal that does not answer holds a page for a few seconds, not for as long as the request may take', async (t) => {
  const app = androidApp()
  let page = androidPage(app)
  try {
    await keepPortalSession(session({ expiresAt: Date.now() + 30_000 }))
  } finally {
    page.restore()
  }
  page = androidPage(app, { web: page.web, http: () => new Promise(() => undefined) })
  try {
    void shellSessionReady()
    await new Promise((resolve) => setImmediate(resolve))
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let left = 0
    leavePage(() => { left += 1 })
    t.mock.timers.tick(LEAVE_WAIT_MS - 1)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(left, 0)
    t.mock.timers.tick(1)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(left, 1)
  } finally {
    page.restore()
  }
})

test('Home and the editor leave for another page of the app through leavePage', () => {
  // Neither module loads in Node, so this reads what they do.
  for (const [file, names] of [
    ['src/main.ts', ['reopenHome', 'leaveHelper', 'openEditorOn', 'reopenAt']],
    ['src/viewer/viewer.ts', ['openScanner', 'lineUpLeave', 'removePlace', 'openHomeRoom', 'mountRoomViewHost']],
    ['src/viewer/shell-menu.ts', ['addScanLink']],
    ['src/ar/splat-solve.ts', ['mountSplatSolveCard']],
  ] as const) {
    const source = readFileSync(join(ROOT, file), 'utf8')
    for (const name of names) {
      const start = source.search(new RegExp(`(?:async )?function ${name}\\(`))
      assert.notEqual(start, -1, `${name} is declared in ${file}`)
      const body = source.slice(start, source.indexOf('\n}\n', start))
      const goes = /location\.(?:assign|replace|reload)\(/
      assert.match(body, goes, `${name} leaves the page`)
      assert.doesNotMatch(body.replace(/leavePage\(\(\) => (?:\{\n[\s\S]*?\n +\}\)|.*)/g, ''), goes, `${name} waits first`)
    }
  }
  const settings = readFileSync(join(ROOT, 'src/ui/fp/settings-screen.ts'), 'utf8')
  assert.match(settings, /leavePage\(\(\) => doc\.defaultView\?\.location\.assign\(TOOL_PATHS\[tool\]\)\)/, "Settings' developer tools wait too")
})

test('if the app ends while the sign-in is held for its run alone, the next run sends nothing and asks for a new sign-in, even where the spent token could not be removed', async () => {
  const app = androidApp()
  let page = androidPage(app)
  try {
    await keepPortalSession(session({ expiresAt: Date.now() + 30_000 }))
  } finally {
    page.restore()
  }
  const sent: string[] = []
  app.refuse = true
  app.removeFails = true
  page = androidPage(app, { web: page.web, http: rotatingPortal(sent) })
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), RENEWED)
    assert.equal(JSON.parse(app.sealed.get(PORTAL_SESSION_KEY) ?? '{}').refreshToken, 'refresh-one', 'the spent value is still sealed')
    assert.equal(page.web.get(PORTAL_SESSION_KEY), 'held', 'but the marker says it is not to be read')
  } finally {
    page.restore()
  }

  // A new run: Android ended the process, and what was held went with it.
  app.held.clear()
  app.refuse = false
  app.removeFails = false
  page = androidPage(app, { web: page.web, http: rotatingPortal(sent) })
  try {
    await shellSessionReady()
    assert.equal(portalSession(), null)
    assert.equal(shellSessionToken(), null)
    assert.equal(portalSessionLost(), true, 'the account screen asks for a new sign-in')
    assert.equal(page.web.get(PORTAL_SESSION_KEY), 'lost')
    assert.equal(page.calls.includes('get'), false, 'the spent value is never read')
    assert.equal(app.sealed.size, 0, 'and it goes')
    assert.deepEqual(page.portalCalls, [])
  } finally {
    page.restore()
  }
  assert.deepEqual(sent, ['refresh-one'])
})

test('a whole session held beside the keystore marker is the run\'s one copy: what is sealed is not read, and the marker says so', async () => {
  // As after a refused renewal whose held marker could not be written: the sealed value is the spent one.
  const app = androidApp()
  app.sealed.set(PORTAL_SESSION_KEY, JSON.stringify({ portal: PORTAL, refreshToken: 'refresh-one', device: HUB, scan: SCAN }))
  app.held.set(PORTAL_SESSION_KEY, JSON.stringify(session({ accessToken: RENEWED, refreshToken: 'refresh-two' })))
  const page = androidPage(app, { web: new Map([[SCAN_SERVER_KEY, SCAN], [PORTAL_SESSION_KEY, 'keystore']]) })
  try {
    await loadPortalSession()
    assert.equal(portalSession()?.refreshToken, 'refresh-two')
    assert.deepEqual(page.calls, ['held'])
    assert.equal(page.web.get(PORTAL_SESSION_KEY), 'held')
  } finally {
    page.restore()
  }
})

/** The iOS ScanKeychain plugin of one page over `items`: a new object for each page, as each page's plugin is. */
function fakeKeychain(items: Map<string, string>, refuse: () => boolean): KeychainPlugin {
  return {
    async get({ key }) {
      const value = items.get(key)
      return value === undefined ? {} : { value }
    },
    async set({ key, value }) {
      if (refuse()) throw new Error('The Keychain did not take the item.')
      items.set(key, value)
    },
    async remove({ key }) {
      items.delete(key)
    },
  }
}

test('on iOS a renewal the Keychain refuses leaves no spent refresh token for a later page', async () => {
  const items = new Map<string, string>()
  let refuse = false
  const app = androidApp()
  let page = androidPage(app, { keychain: fakeKeychain(items, () => refuse) })
  try {
    await keepPortalSession(session({ expiresAt: Date.now() + 30_000 }))
  } finally {
    page.restore()
  }
  const sent: string[] = []
  refuse = true
  page = androidPage(app, { web: page.web, keychain: fakeKeychain(items, () => refuse), http: rotatingPortal(sent) })
  try {
    await shellSessionReady()
    assert.equal(shellSessionToken(), RENEWED, 'this page goes on with the new pair')
    assert.equal(items.has(PORTAL_SESSION_KEY), false, 'the spent pair is not left in the Keychain')
    assert.equal(page.web.has(PORTAL_SESSION_KEY), false)
  } finally {
    page.restore()
  }
  page = androidPage(app, { web: page.web, keychain: fakeKeychain(items, () => refuse), http: rotatingPortal(sent) })
  try {
    await shellSessionReady()
    assert.equal(portalSession(), null, 'a later page finds no sign-in, rather than a spent one')
    assert.deepEqual(page.portalCalls, [])
  } finally {
    page.restore()
  }
  assert.deepEqual(sent, ['refresh-one'])
  assert.equal(app.sealed.size + app.held.size, 0, 'the Keystore plugin is not used on iOS')
})

test('in the desktop app a renewal its storage refuses leaves no spent refresh token for a later page', async () => {
  const web = new Map<string, string>()
  let refuse = false
  const desktopPage = () => stubGlobal('localStorage', {
    getItem: (key: string) => web.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (refuse && key === PORTAL_SESSION_KEY) throw new Error('QuotaExceededError')
      web.set(key, value)
    },
    removeItem: (key: string) => { web.delete(key) },
  })
  const restoreCapacitor = stubGlobal('Capacitor', undefined)
  let restore = desktopPage()
  try {
    assert.equal(await keepPortalSession(session()), true)
    refuse = true
    const sent: string[] = []
    const transport: PortalTransport = async (request) => {
      sent.push(new URLSearchParams(request.body).get('refresh_token') ?? '')
      return { status: 200, body: { access_token: RENEWED, token_type: 'Bearer', expires_in: 3600, refresh_token: 'refresh-two' } }
    }
    assert.equal(await renewPortalSession({ transport }), 'renewed')
    assert.deepEqual(sent, ['refresh-one'])
    assert.equal(portalSession()?.refreshToken, 'refresh-two', 'this page goes on with the new pair')
    assert.equal(web.has(PORTAL_SESSION_KEY), false, 'the spent pair is not left for a later page')
  } finally {
    restore()
  }
  restore = desktopPage()
  try {
    assert.equal(portalSession(), null, 'a later page finds no sign-in, rather than a spent one')
  } finally {
    restore()
    restoreCapacitor()
  }
})

// ── The plugin ────────────────────────────────────────────────────────────────────────────────────────────────────────

const JAVA = 'mobile/android/app/src/main/java/com/companionintelligence/scan'
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const plugin = read(`${JAVA}/ScanKeystorePlugin.java`)
const seal = read(`${JAVA}/KeystoreSeal.java`)

test('the Android app registers ScanKeystore before the bridge loads, under the name the page asks for', () => {
  const activity = read(`${JAVA}/MainActivity.java`)
  const registered = activity.indexOf('registerPlugin(ScanKeystorePlugin.class)')
  assert.ok(registered !== -1 && registered < activity.indexOf('super.onCreate(savedInstanceState)'))
  assert.match(plugin, /@CapacitorPlugin\(name = "ScanKeystore"\)/)
  assert.match(read('src/shared/portal-session.ts'), /Plugins\?: \{ ScanKeystore\?: KeystorePlugin \}/)
  for (const method of ['get', 'set', 'remove', 'hold', 'held']) {
    assert.match(plugin, new RegExp(`@PluginMethod\\s+public void ${method}\\(PluginCall call\\)`), method)
  }
})

test('it seals with AES-256-GCM under a key the Android Keystore makes and keeps, in the folder Android leaves out of backups', () => {
  assert.match(plugin, /KeyGenerator\.getInstance\(KeyProperties\.KEY_ALGORITHM_AES, KEYSTORE\)/)
  assert.match(plugin, /static final String KEYSTORE = "AndroidKeyStore"/)
  assert.match(plugin, /setBlockModes\(KeyProperties\.BLOCK_MODE_GCM\)/)
  assert.match(plugin, /setEncryptionPaddings\(KeyProperties\.ENCRYPTION_PADDING_NONE\)/)
  assert.match(plugin, /setKeySize\(256\)/)
  assert.match(plugin, /setRandomizedEncryptionRequired\(true\)/)
  assert.doesNotMatch(plugin, /setUserAuthenticationRequired|setUnlockedDeviceRequired/, 'usable without a prompt, and while the phone is locked')
  assert.match(seal, /TRANSFORMATION = "AES\/GCM\/NoPadding"/)
  assert.match(seal, /TAG_BITS = 128/)
  assert.match(seal, /cipher\.updateAAD\(associatedData\(name\)\)/, 'a sealed value opens under its own name only')
  assert.match(plugin, /getContext\(\)\.getNoBackupFilesDir\(\)/)
  assert.doesNotMatch(plugin, /getFilesDir\(\)|SharedPreferences|getExternal/)
  // And the manifest keeps every domain out of backup and device transfer, as before (mobile_shell_config.test.ts).
  assert.match(read('mobile/android/app/src/main/AndroidManifest.xml'), /android:allowBackup="false"/)
})

test('a value that can no longer be opened is deleted and reported lost; an unusable key is replaced', () => {
  const get = plugin.slice(plugin.indexOf('public void get('), plugin.indexOf('public void set('))
  assert.match(get, /if \(key == null\) \{\s*\/\/[^\n]*\n\s*lost\(call, name, file, false\)/, 'the file outlived its key')
  assert.match(get, /catch \(KeystoreSeal\.Unusable changed\) \{[^}]*lost\(call, name, file, false\)/)
  assert.match(get, /catch \(UnrecoverableKeyException \| InvalidKeyException unusableKey\) \{[^}]*lost\(call, name, file, true\)/)
  assert.match(plugin, /KeyPermanentlyInvalidatedException is an InvalidKeyException/)
  const lost = plugin.slice(plugin.indexOf('private void lost('))
  assert.match(lost, /file\.delete\(\);\s*HELD\.remove\(name\);\s*if \(dropKey\) deleteKey\(\);/)
  assert.match(lost, /answer\.put\("lost", true\)/)
  const replace = plugin.slice(plugin.indexOf('private static byte[] sealWithUsableKey('))
  assert.match(replace, /catch \(InvalidKeyException unusable\) \{\s*deleteKey\(\);/)
  assert.match(replace, /return KeystoreSeal\.seal\(newKey\(\), name, plain\)/)
})

test('set drops what is held before it seals, so a page never reads a session older than the one sealed', () => {
  const set = plugin.slice(plugin.indexOf('public void set('), plugin.indexOf('public void remove('))
  assert.ok(set.indexOf('HELD.remove(name)') !== -1 && set.indexOf('HELD.remove(name)') < set.indexOf('sealWithUsableKey('))
  const remove = plugin.slice(plugin.indexOf('public void remove('), plugin.indexOf('public void hold('))
  assert.match(remove, /HELD\.remove\(name\);\s*fileFor\(name\)\.delete\(\);/)
  assert.doesNotMatch(plugin, /HELD\.(put|get)[^;]*\n[^\n]*(write|startWrite)/, 'what is held is never written')
})

test('nothing in the plugin logs, and every rejection is in fixed words, with no exception passed on', () => {
  for (const source of [plugin, seal]) {
    assert.doesNotMatch(source, /\bLog\.|Logger\.|System\.(out|err)|printStackTrace/)
    assert.doesNotMatch(source, /getMessage\(\)|getLocalizedMessage\(\)|toString\(\)/)
  }
  const rejects = [...plugin.matchAll(/call\.reject\(([^;]*)\);/g)].map((match) => match[1]!)
  assert.ok(rejects.length >= 4)
  for (const args of rejects) assert.match(args, /^"[^"]+", "[A-Z_]+"$/, `call.reject(${args}) is a fixed message and code`)
})

test('its sources name nothing on a short denylist of calls a minSdk 24 app gets wrong, and keep the comment that API 23 is the newest they use: a denylist, not a check of API levels', () => {
  // Android lint's NewApi check is what checks API levels, and mobile-build.yml runs it (:app:lintRelease). This only stops
  // the usual slips, without a build: java.util.Base64 and java.nio.file are API 26, StrongBox and
  // unlocked-device keys API 28, setMaxUsageCount API 31. android.util.Base64 is listed too: KeystoreSeal also runs on
  // the plain JVM of KeystoreSealTest, where android.jar's classes are stubs.
  assert.match(read('mobile/android/variables.gradle'), /minSdkVersion = 24/)
  for (const source of [plugin, seal]) {
    assert.doesNotMatch(source, /java\.util\.Base64|java\.nio\.file|android\.util\.Base64/)
    assert.doesNotMatch(source, /setIsStrongBoxBacked|setUnlockedDeviceRequired|KeyGenParameterSpec\.Builder\([^)]*\)\s*\.setMaxUsageCount/)
  }
  // Each class and method used was checked against the SDK's api-versions.xml for API 24 (W4 build notes); the newest is
  // KeyGenParameterSpec, of API 23. Named here so a change that adds one reads this first.
  assert.match(plugin, /KeyGenParameterSpec and GCM came in\s*\* API 23/)
})
