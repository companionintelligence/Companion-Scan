/**
 * A stand-in for a Scan server on a Companion Hub, behind the Hub's own login, and for the phone, headset or desktop app, or
 * the browser, in front of it (docs/operations/COMPANION_HUB.md, "How the apps reach Scan on a Hub"). The apps' own code runs
 * against it in a fake DOM (./fake-dom.ts).
 *
 * The login does what CI-Hub's AuthController.traefik() does for its Companion Scan app (Hub 0.3.25): a request with no
 * token is sent to the sign-in page (302), one with the Portal's token for this Hub passes, any other token gets 401, and a
 * preflight passes. Its own answers admit the desktop app's page and not the phones' (cors-origin.ts there), so a phone's
 * page can't read them. In Chromium 147 a redirect then looks like no answer, even with `redirect: 'manual'`, and from the
 * desktop app's page it is an opaque redirect. Capacitor's HTTP plugin has no such rule and reads the 302.
 * A browser that signed in on the Hub's page holds the login's cookie for the server's site, and a request that carries it
 * passes too. One that leaves its cookies out is redirected, and so is every request once that session has ended.
 *
 * Every address, name and token is made up.
 */
import assert from 'node:assert/strict'
import { keepPortalSession } from '../../src/shared/portal-session.ts'
import { forgetDestination } from '../../src/shared/scan-destination.ts'
import { installShellSession } from '../../src/shared/shell-sign-in.ts'
import { openSignInPage, SIGN_IN_COPY } from '../../src/ui/fp/sign-in-page.ts'
import { asDocument, FakeDocument, FakeHistory, type FakeElement } from './fake-dom.ts'

export const PORTAL = 'https://portal.example.org'
export const SCAN = 'https://scan.example.org'
export const SIGN_IN_PAGE = `https://hub.example.org/api/auth/edge-sso?redirect=${encodeURIComponent(SCAN)}`
export const HUB = 'urn:ci:device:hub-1'

/** An access token as the Portal addresses one to a Hub. Its signature is not real, and neither the app nor a Scan server with sign-in off checks it. */
export const TOKEN = [{ alg: 'ML-DSA-65' }, { aud: ['companion-unity-scan', HUB], azp: 'companion-unity-scan', name: 'Ada' }]
  .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.') + '.made-up'

/** The origin of each app's page, and of the page a browser loads from the server's own site. */
const PAGE = { android: 'https://localhost', ios: 'capacitor://localhost', desktop: 'tauri://localhost', browser: SCAN } as const
export type App = keyof typeof PAGE

/** What answers behind the login. */
export type Scan = (path: string, init: { method: string, headers: Headers, body?: ArrayBuffer }) => Promise<Response>

/** The two switches, and the app. */
export interface Setting { login: boolean, signIn: boolean, app: App, scan?: Scan }

interface Asked { path: string, token: string | null, by: 'page' | 'native', cookie?: true }
interface NativeCall { url: string, method: string, headers: Record<string, string>, disableRedirects?: boolean }

const bearer = (headers: Headers): string | null => /^Bearer (.+)$/.exec(headers.get('authorization') ?? '')?.[1] ?? null

/** Scan's own answers to the checks the apps make, and `files` by their path, for every page. */
export const standInScan = (signIn: boolean, files: Readonly<Record<string, () => Response>> = {}): Scan => async (path, { method, headers }) => {
  // The headers are the ones that server/main.ts admits.
  const admits = {
    'access-control-allow-origin': headers.get('origin') ?? '*',
    'access-control-allow-headers': 'Content-Type,Authorization,MCP-Protocol-Version,Idempotency-Key,X-Scan-Owner',
  }
  const say = (status: number, body: unknown) => Response.json(body, { status, headers: admits })
  if (method === 'OPTIONS') return say(200, {})
  const file = files[path.split('?')[0]!]?.()
  if (file) {
    for (const [name, value] of Object.entries(admits)) file.headers.set(name, value)
    return file
  }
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
  /** Scan's site doesn't answer, and the Portal does. */
  scanAway = false
  /** The person approves a code at the Portal as soon as an app shows one. */
  approves = false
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
      return Response.json({ device_code: 'made-up-device', user_code: 'WDJBMJHT', verification_uri: `${PORTAL}/device`, expires_in: 900, interval: this.approves ? 1 : 5 })
    }
    if (pathname === '/api/auth/device/token' && this.approves) {
      return Response.json({ access_token: TOKEN, refresh_token: 'made-up-refresh', token_type: 'Bearer', expires_in: 3_600 })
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
    if (this.scanAway) throw failed
    const page = PAGE[this.app]
    // A page reads its own site's answers, whatever they admit.
    const own = page === origin
    if (!own && !await this.mayAsk(request, page)) throw failed
    const answer = await this.hub(request, page)
    request.signal.throwIfAborted()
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
    if (origin !== SCAN || this.offline || this.scanAway) {
      if (origin !== SCAN) this.strayed.push(call.url)
      throw new Error('Unable to resolve host')
    }
    const answer = await this.hub(request, null)
    if (answer.status !== 302 || call.disableRedirects) return { status: answer.status, data: await answer.text() }
    this.strayed.push(answer.headers.get('location')!)
    return { status: 200, data: '<!doctype html><title>Sign in</title>' }
  }
}

export let world: World
export const nodeFetch = globalThis.fetch
const history = new FakeHistory()

/** Opens the app, or a browser on the server's site, in front of `setting`'s Hub, with nothing stored and the shell's own fetch around the page's. */
export function open(setting: Setting): FakeDocument {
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

/** A sign-in with Companion Account that the person has approved at the Portal, kept as the app keeps one. `scan`: the server it found, once it has. */
export async function approve(scan: string | null = null): Promise<void> {
  assert.ok(await keepPortalSession({
    portal: PORTAL, accessToken: TOKEN, refreshToken: 'made-up-refresh', expiresAt: Date.now() + 3_600_000, device: HUB, scan, account: 'Ada',
  }))
}

/** Lets what a press started run on until `done`, or for as long as a stand-in's answers can take. */
export async function settle(done?: () => boolean): Promise<void> {
  const until = Date.now() + 20_000
  for (let turn = 0; done ? !done() && Date.now() < until : turn < 25; turn += 1) {
    await new Promise((resolve) => { if (done) setTimeout(resolve, 5); else setImmediate(resolve) })
  }
  history.flush()
}

export const labels = (inside: FakeElement): string[] => inside.querySelectorAll('button').map((one) => one.textContent)

export function press(inside: FakeElement, label: string): void {
  const button = inside.querySelectorAll('button').find((one) => one.textContent === label)
  assert.ok(button, `${label} is one of ${labels(inside).join(', ')}`)
  button.click()
}

/** Sign in with Companion Account on a phone: approved already, so the page shows the server it found, and Connect is pressed. */
export async function connectWithAccount(doc: FakeDocument): Promise<string | null> {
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
