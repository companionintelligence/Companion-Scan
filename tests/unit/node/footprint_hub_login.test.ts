/**
 * A Scan server on a Companion Hub, behind the Hub's own login, as the phone, headset and desktop apps and a browser
 * meet it (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub").
 *
 * The Hub puts its login in front of an app on Public web unless someone switches it off, and Scan's own sign-in is off
 * unless someone switches it on. The first tests are each row of those two switches, both ways in: a typed address, and
 * the Companion Account. The apps' own sheets and forms run in a fake DOM (tests/support/fake-dom.ts) against a stand-in
 * for the login, the server and the Portal. Then Settings: what it says of the server and the account in an app and in a
 * browser on the server's own site. The last test is what a phone does once it has connected, with both switches at their
 * defaults: it saves, lists and opens a scan on the real server/main.ts, behind the same stand-in login.
 *
 * The stand-in login does what CI-Hub's AuthController.traefik() does for its Companion Scan app (Hub 0.3.25): a request
 * with no token is sent to the sign-in page (302), one with the Portal's token for this Hub passes, any other token gets
 * 401, and a preflight passes. Its own answers admit the desktop app's page and not the phones' (cors-origin.ts there), so
 * a phone's page can't read them. In Chromium 147 a redirect then looks like no answer, even with `redirect: 'manual'`,
 * and from the desktop app's page it is an opaque redirect. Capacitor's HTTP plugin has no such rule and reads the 302.
 * A browser that signed in on the Hub's page holds the login's cookie for the server's site, and a request that carries it
 * passes too. One that leaves its cookies out is redirected, and so is every request once that session has ended.
 *
 * Every address, name and token is made up. Run: node --no-warnings --test tests/unit/node/footprint_hub_login.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { destinationFetch, sendScan } from '../../../src/capture/scan-outbox-page.ts'
import { createPageUploadQueue, type QueuedRequest } from '../../../src/page-upload-queue.ts'
import { serverProblem } from '../../../src/project/server-problem.ts'
import { apiBase, apiUrl, isNativeShell, saveServerAddress, shellSessionToken } from '../../../src/shared/api-base.ts'
import { lookAgain, savePortalAddress } from '../../../src/shared/portal-device-sign-in.ts'
import { keepPortalSession, portalSession } from '../../../src/shared/portal-session.ts'
import { forgetDestination, startDestination } from '../../../src/shared/scan-destination.ts'
import { installShellSession } from '../../../src/shared/shell-sign-in.ts'
import { refreshAccountState } from '../../../src/ui/account-chip.ts'
import { ADDRESS_COPY, openAddressSheet } from '../../../src/ui/fp/first-run.ts'
import { openSettingsScreen } from '../../../src/ui/fp/settings-screen.ts'
import { openSignInPage, SIGN_IN_COPY } from '../../../src/ui/fp/sign-in-page.ts'
import { signInOffered } from '../../../src/ui/help-page.ts'
import { PHONE_CODE_LABEL, SCAN_QR_LABEL } from '../../../src/ui/pair-entry.ts'
import { readPlaceWorld } from '../../../src/ui/server-library.ts'
import { CHECK_TEXT, checkServer, mountServerForm } from '../../../src/ui/server-setting.ts'
import { startServer } from '../server/server_core_harness.ts'
import { asDocument, FakeDocument, FakeHistory, type FakeElement } from '../../support/fake-dom.ts'

const PORTAL = 'https://portal.example.org'
const SCAN = 'https://scan.example.org'
const SIGN_IN_PAGE = `https://hub.example.org/api/auth/edge-sso?redirect=${encodeURIComponent(SCAN)}`
const HUB = 'urn:ci:device:hub-1'

/** An access token as the Portal addresses one to a Hub. Its signature is not real, and neither the app nor a Scan server with sign-in off checks it. */
const TOKEN = [{ alg: 'ML-DSA-65' }, { aud: ['companion-unity-scan', HUB], azp: 'companion-unity-scan', name: 'Ada' }]
  .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.') + '.made-up'

/** The origin of each app's page, and of the page a browser loads from the server's own site. */
const PAGE = { android: 'https://localhost', ios: 'capacitor://localhost', desktop: 'tauri://localhost', browser: SCAN } as const
type App = keyof typeof PAGE

/** What answers behind the login. */
type Scan = (path: string, init: { method: string, headers: Headers, body?: ArrayBuffer }) => Promise<Response>

/** The two switches, and the app. */
interface Setting { login: boolean, signIn: boolean, app: App, scan?: Scan }

interface Asked { path: string, token: string | null, by: 'page' | 'native', cookie?: true }
interface NativeCall { url: string, method: string, headers: Record<string, string>, disableRedirects?: boolean }

const bearer = (headers: Headers): string | null => /^Bearer (.+)$/.exec(headers.get('authorization') ?? '')?.[1] ?? null

/** Scan's own answers to the checks the apps make, for every page. */
const standInScan = (signIn: boolean): Scan => async (path, { method, headers }) => {
  const say = (status: number, body: unknown) => Response.json(body, {
    status,
    headers: { 'access-control-allow-origin': headers.get('origin') ?? '*', 'access-control-allow-headers': 'authorization' },
  })
  if (method === 'OPTIONS') return say(200, {})
  if (path === '/health') return say(200, { status: 'ok', model: 'made-up' })
  if (path === '/authenticate/status') return say(200, { enabled: signIn })
  if (path === '/authenticate/pair/status' && signIn) return say(200, { enabled: true })
  if (path !== '/authenticate/whoami' || !signIn) return say(404, { error: 'Not Found' })
  return bearer(headers) === TOKEN ? say(200, { sub: 'made-up-user', name: 'Ada' }) : say(401, { error: 'Not signed in' })
}

/** One Hub with its Scan server, and the device in front of them. */
class World {
  /** What reached the Hub for Scan. */
  readonly asked: Asked[] = []
  /** Requests to any address but Scan's and the Portal's. A followed redirect would be one. */
  readonly strayed: string[] = []
  /** The paths the Portal was asked. */
  readonly portalAsked: string[] = []
  /** Where the page went: `reload`, or an address. */
  readonly went: string[] = []
  readonly storage = new Map<string, string>()
  readonly app: App
  offline = false
  /** A browser holds the login's cookie for the server's site, from the Hub's login page. False once that session ends. */
  hubSession: boolean
  private readonly login: boolean
  private readonly scan: Scan

  constructor({ login, signIn, app, scan = standInScan(signIn) }: Setting) {
    this.login = login
    this.app = app
    this.scan = scan
    this.hubSession = login && app === 'browser'
  }

  /** The Hub's answer. `origin` is the page's, or null for the app's own HTTP. */
  private async hub(request: Request, origin: string | null): Promise<Response> {
    const { pathname, search } = new URL(request.url)
    const token = bearer(request.headers)
    const cookie = this.hubSession && request.credentials !== 'omit'
    this.asked.push({ path: pathname, token, by: origin === null ? 'native' : 'page', ...(cookie ? { cookie } : {}) })
    if (this.login && token !== TOKEN && !cookie) {
      const headers: Record<string, string> = origin === PAGE.desktop ? { 'access-control-allow-origin': origin } : {}
      if (token) return new Response(null, { status: 401, headers })
      return new Response(null, { status: 302, headers: { ...headers, location: SIGN_IN_PAGE } })
    }
    const headers = new Headers(request.headers)
    if (origin !== null) headers.set('origin', origin)
    const body = request.method === 'GET' ? undefined : await request.arrayBuffer()
    return this.scan(pathname + search, { method: request.method, headers, ...(body ? { body } : {}) })
  }

  private portal(request: Request): Response {
    const { pathname, searchParams } = new URL(request.url)
    this.portalAsked.push(pathname)
    if (pathname === '/api/auth/device/code') {
      return Response.json({ device_code: 'made-up-device', user_code: 'WDJBMJHT', verification_uri: `${PORTAL}/device`, expires_in: 900, interval: 5 })
    }
    const listed = bearer(request.headers) === TOKEN && searchParams.get('slug') === 'ci-web-xr-scan'
    return Response.json({ apps: listed ? [{ url: SCAN, deviceName: 'scan', resource: HUB, reach: 'public' }] : [] })
  }

  /** Whether the server lets this page send the request, asked first as a browser asks (a preflight). */
  private async mayAsk(request: Request, origin: string): Promise<boolean> {
    const names = [...request.headers.keys()].filter((name) => name !== 'accept'
      && !(name === 'content-type' && /^(multipart\/form-data|text\/plain)/.test(request.headers.get(name)!)))
    if (names.length === 0 && ['GET', 'POST'].includes(request.method)) return true
    const headers = new Headers({
      origin, 'access-control-request-method': request.method, 'access-control-request-headers': names.join(','),
    })
    const reply = await this.scan(new URL(request.url).pathname, { method: 'OPTIONS', headers })
    const allowed = (reply.headers.get('access-control-allow-headers') ?? '').toLowerCase().split(/\s*,\s*/)
    return reply.ok && reply.headers.get('access-control-allow-origin') === origin && names.every((name) => allowed.includes(name))
  }

  /** The page's fetch. An answer that doesn't admit the page is a failed request to it. */
  async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const request = new Request(this.app === 'browser' && typeof input === 'string' ? new URL(input, SCAN) : input, init)
    const failed = new TypeError('Failed to fetch')
    const { origin } = new URL(request.url)
    if (this.offline) throw failed
    if (origin === PORTAL) return this.portal(request)
    if (origin !== SCAN) {
      this.strayed.push(request.url)
      throw failed
    }
    const page = PAGE[this.app]
    // A page reads its own site's answers, whatever they admit.
    const own = page === origin
    if (!own && !await this.mayAsk(request, page)) throw failed
    const answer = await this.hub(request, page)
    if (!own && answer.headers.get('access-control-allow-origin') !== page) throw failed
    if (answer.status !== 302) return answer
    if (request.redirect === 'manual') return Object.defineProperty(Response.error(), 'type', { value: 'opaqueredirect' })
    if (request.redirect === 'follow') this.strayed.push(answer.headers.get('location')!)
    throw failed
  }

  /** Capacitor's HTTP plugin. It reads any answer, and follows a redirect unless it is told not to. */
  async request(call: NativeCall): Promise<{ status: number, data: unknown }> {
    const request = new Request(call.url, { method: call.method, headers: call.headers })
    const { origin } = new URL(request.url)
    if (origin === PORTAL) return { status: 200, data: await this.portal(request).json() }
    if (origin !== SCAN || this.offline) {
      if (origin !== SCAN) this.strayed.push(call.url)
      throw new Error('Unable to resolve host')
    }
    const answer = await this.hub(request, null)
    if (answer.status !== 302 || call.disableRedirects) return { status: answer.status, data: await answer.text() }
    this.strayed.push(answer.headers.get('location')!)
    return { status: 200, data: '<!doctype html><title>Sign in</title>' }
  }
}

let world: World
const nodeFetch = globalThis.fetch
const history = new FakeHistory()

/** Opens the app, or a browser on the server's site, in front of `setting`'s Hub, with nothing stored and the shell's own fetch around the page's. */
function open(setting: Setting): FakeDocument {
  world = new World(setting)
  forgetDestination()
  const { storage, app } = world
  const location = app === 'browser'
    ? Object.assign(new URL(SCAN), { assign: (url: string) => { world.went.push(url) }, reload: () => { world.went.push('reload') } })
    : undefined
  // `undefined` takes the name away: the app reads which shell it is in from what the page has at all.
  const stand = (name: string, value: unknown) => {
    if (value === undefined) Reflect.deleteProperty(globalThis, name)
    else Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  }
  stand('window', { history, addEventListener: history.addEventListener.bind(history) })
  stand('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) },
  })
  stand('location', location)
  stand('__TAURI_INTERNALS__', app === 'desktop' ? {} : undefined)
  stand('Capacitor', app === 'android' || app === 'ios' ? {
    isNativePlatform: () => true,
    getPlatform: () => app,
    Plugins: { CapacitorHttp: { request: (call: NativeCall) => world.request(call) } },
  } : undefined)
  if (globalThis.fetch === nodeFetch) globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => world.fetch(input, init)) as typeof fetch
  installShellSession()
  const doc = new FakeDocument()
  Object.assign(doc.defaultView!, { location: location ?? { origin: PAGE[app] } })
  return doc
}

/** A sign-in with Companion Account that the person has approved at the Portal, kept as the app keeps one. */
async function approve(): Promise<void> {
  assert.ok(await keepPortalSession({
    portal: PORTAL, accessToken: TOKEN, refreshToken: 'made-up-refresh', expiresAt: Date.now() + 3_600_000, device: HUB, scan: null, account: 'Ada',
  }))
}

/** Lets what a press started run on until `done`, or for as long as a stand-in's answers can take. */
async function settle(done?: () => boolean): Promise<void> {
  const until = Date.now() + 20_000
  for (let turn = 0; done ? !done() && Date.now() < until : turn < 25; turn += 1) {
    await new Promise((resolve) => { if (done) setTimeout(resolve, 5); else setImmediate(resolve) })
  }
  history.flush()
}

const labels = (inside: FakeElement): string[] => inside.querySelectorAll('button').map((one) => one.textContent)

function press(inside: FakeElement, label: string): void {
  const button = inside.querySelectorAll('button').find((one) => one.textContent === label)
  assert.ok(button, `${label} is one of ${labels(inside).join(', ')}`)
  button.click()
}

/** What a phone or a headset shows once Connect is pressed on a typed address. */
interface Shown { connected: string | null, title: string, error: string | null, text: string, buttons: string[] }

/** Type the address, as the first run and Settings > Change server open it, and press Connect. */
async function typeTheAddress(doc: FakeDocument): Promise<{ shown: Shown, sheet: FakeElement, companion: () => number }> {
  let companion = 0
  let connected: string | null = null
  openAddressSheet({
    doc: asDocument(doc),
    onConnected: async (server, above) => { connected = server.origin; above?.close() },
    onCompanion: () => { companion += 1 },
  })
  const address = doc.body.querySelector('.fp-address')!
  Object.assign(address.querySelector('input')!, { value: 'scan.example.org' })
  press(address, ADDRESS_COPY.connect)
  await settle()
  const sheet = doc.body.querySelectorAll('dialog').at(-1) ?? address
  return {
    shown: {
      connected,
      title: sheet.querySelector('.fp-sheet-title')?.textContent ?? '',
      error: sheet.querySelector('.fp-field-error-text')?.textContent ?? null,
      text: sheet.textContent,
      buttons: labels(sheet),
    },
    sheet,
    companion: () => companion,
  }
}

/** Sign in with Companion Account on a phone: approved already, so the page shows the server it found, and Connect is pressed. */
async function connectWithAccount(doc: FakeDocument): Promise<string | null> {
  await approve()
  let connected: string | null = null
  const page = openSignInPage({
    doc: asDocument(doc),
    onConnected: async (server) => { connected = server.origin },
    onTypeAddress: () => undefined,
    onNoServer: () => undefined,
  })
  await settle(() => doc.body.querySelector('.fp-found') !== null)
  press(doc.body.querySelector('.fp-found')!, SIGN_IN_COPY.connect)
  await settle(() => connected !== null || doc.body.querySelector('.fp-signin-error button') !== null)
  page.close()
  await settle()
  return connected
}

/** Settings as Home opens it, once the server and the account have been read. */
async function openHomeSettings(doc: FakeDocument): Promise<{ close(): Promise<void> }> {
  const nothing = () => undefined
  const settings = openSettingsScreen({
    doc: asDocument(doc), waiting: async () => 0, openWaiting: nothing, help: nothing, changed: nothing, naming: null,
    profile: { get: () => 'home', set: nothing }, autoPhotos: { on: () => true, set: nothing },
  })
  await settle()
  return { close: async () => { settings.close(); await settle() } }
}

/** The page on top. */
const top = (doc: FakeDocument): FakeElement => doc.body.querySelectorAll('.fp-page').at(-1)!

const rowTitled = (inside: FakeElement, title: string): FakeElement | undefined =>
  inside.querySelectorAll('.fp-row').find((row) => row.querySelector('.fp-row-title')?.textContent === title)

const ROWS = [
  { login: true, signIn: false, name: 'Hub login on, Scan sign-in off (both defaults)' },
  { login: true, signIn: true, name: 'Hub login on, Scan sign-in on' },
  { login: false, signIn: false, name: 'Hub login off, Scan sign-in off' },
  { login: false, signIn: true, name: 'Hub login off, Scan sign-in on' },
] as const

for (const app of ['android', 'ios'] as const) {
  for (const { name, ...switches } of ROWS) {
    test(`${app}, ${name}: a typed address`, async () => {
      const { shown, sheet, companion } = await typeTheAddress(open({ ...switches, app }))
      if (switches.login) {
        // The one way through the Hub's login is the account. The server's own sign-in and a code would be turned away.
        assert.equal(shown.title, SIGN_IN_COPY.signInFirst('scan'))
        assert.ok(shown.text.includes(CHECK_TEXT.redirected), shown.text)
        assert.deepEqual(shown.buttons, [SIGN_IN_COPY.title, SIGN_IN_COPY.cancel])
      } else if (switches.signIn) {
        assert.equal(shown.title, SIGN_IN_COPY.serverAsks('scan'))
        assert.ok(shown.buttons.includes(SIGN_IN_COPY.serverInstead('scan')), shown.buttons.join(', '))
      } else {
        assert.equal(shown.connected, SCAN)
        assert.equal(apiBase(), SCAN)
      }
      if (switches.login || switches.signIn) {
        assert.equal(shown.connected, null)
        assert.equal(apiBase(), '', 'nothing is kept until the sign-in')
        press(sheet, SIGN_IN_COPY.title)
        assert.equal(companion(), 1)
      }
      assert.deepEqual(world.asked.filter((one) => one.token !== null), [], 'a typed address is shown no token')
      assert.deepEqual(world.strayed, [], 'and its redirect is not followed')
    })

    test(`${app}, ${name}: Sign in with Companion Account`, async () => {
      assert.equal(await connectWithAccount(open({ ...switches, app })), SCAN)
      assert.equal(apiBase(), SCAN)
      await fetch(apiUrl('/scans'))
      assert.deepEqual(world.asked.at(-1), { path: '/scans', token: TOKEN, by: 'page' }, 'what the app asks next carries the token')
      assert.deepEqual(world.strayed, [])
    })
  }
}

for (const { name, ...switches } of ROWS) {
  test(`the desktop app, ${name}: a typed address and the account`, async () => {
    const doc = open({ ...switches, app: 'desktop' })
    const form = mountServerForm(asDocument(doc).body) as unknown as FakeElement
    Object.assign(form.querySelector('input')!, { value: SCAN })
    press(form, 'Test')
    await settle()
    const said = form.querySelector('.cs-result')!.textContent
    if (switches.login) assert.equal(said, CHECK_TEXT.redirected)
    else assert.ok(said.startsWith(CHECK_TEXT.ok), said)
    assert.deepEqual(world.asked, [{ path: '/health', token: null, by: 'page' }])

    await approve()
    const found = await lookAgain()
    assert.deepEqual(found?.scan, { origin: SCAN, name: 'scan', check: switches.signIn ? 'accepted' : 'open' })
    assert.equal(apiBase(), SCAN)
    await fetch(apiUrl('/scans'))
    assert.deepEqual(world.asked.at(-1), { path: '/scans', token: TOKEN, by: 'page' })
    assert.deepEqual(world.strayed, [])
  })
}

test('a headset gets the same way in, in words that fit it', async () => {
  const doc = open({ login: true, signIn: false, app: 'android' })
  const runtime = doc.createElement('meta')
  runtime.setAttribute('name', 'scan-ar-runtime')
  runtime.setAttribute('content', 'webxr')
  doc.documentElement.append(runtime)
  const { shown } = await typeTheAddress(doc)
  assert.equal(shown.title, SIGN_IN_COPY.signInFirst('scan'))
  assert.deepEqual(shown.buttons, [SIGN_IN_COPY.title, SIGN_IN_COPY.cancel])
  assert.doesNotMatch(shown.text, /phone/i)

  // Once that server is its own, Settings offers the account too, and no code.
  saveServerAddress(SCAN)
  const settings = await openHomeSettings(doc)
  rowTitled(top(doc), 'Account')!.click()
  assert.ok(labels(top(doc)).includes(SIGN_IN_COPY.title), labels(top(doc)).join(', '))
  assert.deepEqual(labels(top(doc)).filter((label) => /code|QR/.test(label)), [])
  await settings.close()
  assert.deepEqual(world.strayed, [])
})

test('an address where nothing answers still says so, after one more look that carries nothing', async () => {
  const doc = open({ login: true, signIn: false, app: 'android' })
  world.offline = true
  const { shown } = await typeTheAddress(doc)
  assert.equal(shown.error, ADDRESS_COPY.noAnswer)
  assert.deepEqual(shown.buttons.includes(SIGN_IN_COPY.title), false)
})

test('once the sign-in is gone, Home and Settings ask for the account again, and offer nothing the Hub would turn away', async () => {
  const doc = open({ login: true, signIn: false, app: 'android' })
  saveServerAddress(SCAN)
  const check = await checkServer(SCAN)
  // What Home's card reads. Its Sign in hands `redirected` to signInAgain, as Settings' does below.
  assert.deepEqual(serverProblem({
    noServer: false, failure: { status: null }, online: true, check, addressCanChange: isNativeShell(), lastAnswerAt: Date.now(), waiting: 1,
  }), { kind: 'sign-in', redirected: true })

  const settings = await openHomeSettings(doc)
  assert.equal(top(doc).querySelector('.fp-set-server .fp-row-note')?.textContent, 'scan asks you to sign in again.')
  rowTitled(top(doc), 'Sign in')!.click()
  const sheet = doc.body.querySelector('.fp-server-sign-in')!
  assert.equal(sheet.querySelector('.fp-sheet-title')?.textContent, SIGN_IN_COPY.signInFirst('scan'))
  assert.deepEqual(labels(sheet), [SIGN_IN_COPY.title, SIGN_IN_COPY.cancel])
  await settings.close()
  assert.deepEqual(world.asked.filter((one) => one.token !== null), [])
  assert.deepEqual(world.strayed, [])
})

/** The ways of signing in that go to the server's own sign-in with no token, which the Hub's login turns away. */
const PAIRING = [SCAN_QR_LABEL, PHONE_CODE_LABEL, 'Switch account']

for (const { name, ...switches } of ROWS) {
  test(`Settings in an app signed in with Companion Account, ${name}: who, Sign out, and on a phone a QR or a code only where one works`, async () => {
    for (const app of ['android', 'ios', 'desktop'] as const) {
      const pairs = app !== 'desktop' && switches.signIn && !switches.login
      const doc = open({ ...switches, app })
      assert.equal(await connectWithAccount(doc), SCAN)
      const settings = await openHomeSettings(doc)
      assert.equal(top(doc).querySelector('.fp-set-server .fp-pill')?.textContent, 'Connected')
      const row = rowTitled(top(doc), 'Account')
      assert.ok(row, `${app}: Settings has Account`)
      assert.equal(row.querySelector('.fp-row-meta')?.textContent, pairs ? 'Scan QR or switch account' : undefined)
      row.click()
      assert.ok(top(doc).textContent.includes('Signed in as Ada.'), top(doc).textContent)
      assert.ok(labels(top(doc)).includes('Sign out'), labels(top(doc)).join(', '))
      assert.deepEqual(labels(top(doc)).filter((label) => PAIRING.includes(label)), pairs ? PAIRING : [])
      assert.equal(top(doc).textContent.includes('sign-in QR code'), pairs, top(doc).textContent)
      await settings.close()
      // Help reads the same state, and points to Settings.
      await refreshAccountState(asDocument(doc))
      assert.equal(signInOffered('scanner', asDocument(doc)), true)
      assert.deepEqual(world.strayed, [])
    }
  })
}

test('Sign out behind the Hub login ends the sign-in, and Settings then offers the account alone', async () => {
  const doc = open({ login: true, signIn: false, app: 'android' })
  savePortalAddress(PORTAL)
  await connectWithAccount(doc)
  const settings = await openHomeSettings(doc)
  rowTitled(top(doc), 'Account')!.click()
  const before = world.asked.length
  press(top(doc), 'Sign out')
  await settle(() => rowTitled(doc.body, 'Sign in') !== undefined && portalSession() === null)
  assert.ok(world.portalAsked.includes('/api/auth/oauth2/revoke'), 'the Portal is told')
  assert.deepEqual(world.asked.slice(before).filter((one) => one.token !== null).map((one) => one.path), ['/authenticate/logout'])
  assert.ok(labels(top(doc)).includes(SIGN_IN_COPY.title), 'the Account page is still open')
  assert.deepEqual(labels(top(doc)).filter((label) => PAIRING.includes(label)), [])
  // Nor on the way back in: the sheet that says why, then the account's own page.
  press(top(doc), SIGN_IN_COPY.title)
  assert.deepEqual(labels(doc.body.querySelector('.fp-server-sign-in')!), [SIGN_IN_COPY.title, SIGN_IN_COPY.cancel])
  press(doc.body.querySelector('.fp-server-sign-in')!, SIGN_IN_COPY.title)
  await settle()
  const signIn = doc.body.querySelector('.fp-signin')!
  assert.equal(signIn.querySelector('.fp-signin-code')?.textContent, 'WDJB-MJHT')
  assert.deepEqual(labels(signIn).filter((label) => PAIRING.includes(label)), [])
  press(signIn, SIGN_IN_COPY.back)
  await settle()
  top(doc).querySelector('.fp-topbar button')!.click()
  await settle()
  assert.equal(top(doc).querySelector('.fp-set-server .fp-row-note')?.textContent, 'scan asks you to sign in again.')
  assert.equal(rowTitled(top(doc), 'Account')!.querySelector('.fp-row-meta'), null, 'no word of a QR')
  await settings.close()
  assert.deepEqual(world.strayed, [])
})

test('a browser past the Hub login: Settings asks the server with that login\'s cookie and says it is connected', async () => {
  const doc = open({ login: true, signIn: false, app: 'browser' })
  const settings = await openHomeSettings(doc)
  assert.equal(top(doc).querySelector('.fp-set-server .fp-row-title')?.textContent, 'scan')
  assert.equal(top(doc).querySelector('.fp-set-server .fp-pill')?.textContent, 'Connected')
  assert.equal(top(doc).querySelector('.fp-set-server .fp-row-note'), null)
  assert.equal(rowTitled(top(doc), 'Account'), undefined, 'Scan\'s own sign-in is off, and that is what a browser signs in to')
  await settings.close()
  assert.deepEqual(world.asked.filter((one) => one.cookie !== true), [])
  assert.deepEqual(world.strayed, [])
})

test('a browser whose session at the Hub has ended: Home and Settings ask for a sign-in, and it loads the page again', async () => {
  const doc = open({ login: true, signIn: false, app: 'browser' })
  world.hubSession = false
  assert.deepEqual(serverProblem({
    noServer: false, failure: { status: null }, online: true, check: await checkServer(SCAN), addressCanChange: isNativeShell(), lastAnswerAt: Date.now(), waiting: 0,
  }), { kind: 'sign-in', redirected: true })
  const settings = await openHomeSettings(doc)
  assert.equal(top(doc).querySelector('.fp-set-server .fp-row-note')?.textContent, 'scan asks you to sign in again.')
  assert.equal(rowTitled(top(doc), 'Try again'), undefined, 'asking again changes nothing')
  rowTitled(top(doc), 'Sign in')!.click()
  // Scan's own sign-in page is a 404 there. Loading the page is what the Hub answers with its login.
  assert.deepEqual(world.went, ['reload'])
  await settings.close()
})

/** A binary glTF whose scene is empty: enough for a server to hold a scan of. */
function emptyGlb(): Uint8Array {
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }] }).padEnd(64))
  const head = Buffer.alloc(20)
  ;[0x46546c67, 2, 20 + json.length, json.length, 0x4e4f534a].forEach((word, index) => head.writeUInt32LE(word, index * 4))
  return Buffer.concat([head, json])
}

test('past the Hub login, with Scan sign-in off, a phone saves a scan, sends an upload it kept, and lists and opens what it saved', async (t) => {
  const server = await startServer({ HUB_DEVICE_ID: 'hub-1' })
  t.after(() => server.stop())
  const scan: Scan = (path, init) => nodeFetch(`http://127.0.0.1:${server.port}${path}`, { ...init, redirect: 'manual' })
  for (const app of ['android', 'ios'] as const) {
    assert.equal(await connectWithAccount(open({ login: true, signIn: false, app, scan })), SCAN, server.log())
    const before = world.asked.length

    const made = await fetch(apiUrl('/projects'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: `Kitchen ${app}` }),
    })
    assert.equal(made.status, 201)
    const { projectId } = await made.json() as { projectId: string }

    // A finished walk, as the outbox binds it and sends it (src/capture/scan-outbox-page.ts).
    const walk = await startDestination()
    assert.deepEqual(walk, { server: SCAN, subject: null })
    const body = { glb: emptyGlb(), metadata: JSON.stringify({ projectId, scanName: `Walk ${app}`, poseCount: 12 }), roomPlan: null, crops: [] }
    const saved = await sendScan(destinationFetch(globalThis.fetch, walk!), body, `walk-${app}.glb`, `walk-${app}`)
    assert.equal(saved.status, 200, server.log())
    const { filename } = await saved.json() as { filename: string }

    // An upload the phone could not send at first, which its page queue keeps and sends again.
    const kept = new Map<string, QueuedRequest>()
    const queue = createPageUploadQueue({
      store: {
        keys: async () => [...kept.keys()],
        getAll: async () => [...kept.values()],
        put: async (record) => { kept.set(record.id, record) },
        delete: async (id) => { kept.delete(id) },
      },
      fetch: globalThis.fetch, notify: () => undefined, server: apiBase, credential: shellSessionToken,
    })
    const summary = new FormData()
    summary.append('file', new File(['# Walk'], `walk-${app}.md`, { type: 'text/markdown' }))
    world.offline = true
    assert.equal((await queue.fetch(apiUrl('/upload-summary'), { method: 'POST', body: summary })).status, 202)
    assert.equal(kept.size, 1)
    world.offline = false
    await queue.flush()
    assert.equal(kept.size, 0, 'the kept upload was sent')
    assert.ok((await readdir(server.summariesDir, { recursive: true })).some((name) => name.includes(`walk-${app}`)), 'and the server has it')

    const listed = await (await fetch(apiUrl('/scans'))).json() as { filename: string }[]
    assert.ok(listed.some((one) => one.filename === filename), 'the scan is listed')
    const place = await readPlaceWorld(projectId)
    assert.ok(place.ok, `the Place opens: ${JSON.stringify(place)}`)
    assert.ok(place.value.scans.some((one) => one.filename === filename), 'with the scan in it')
    assert.equal((await fetch(apiUrl(`/worlds/project-${projectId}`))).status, 200, 'and in the editor')

    const later = world.asked.slice(before)
    assert.ok(later.length > 8)
    assert.deepEqual(later.filter((one) => one.token !== TOKEN), [], 'every request carried the token')
    assert.deepEqual(world.strayed, [])
  }
})
