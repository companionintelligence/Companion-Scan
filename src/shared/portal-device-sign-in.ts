/// <reference types="vite/client" />
/**
 * Companion Portal sign-in with a code, in the phone apps and the desktop app: the OAuth device grant (RFC 8628) that
 * CI-Portal runs (its docs/DEVICE_AUTHORIZATION.md).
 *
 * 1. The app asks the Portal for a code as `companion-unity-scan`, the one client id of every Scan app that is not a
 *    browser page (POST /api/auth/device/code).
 * 2. It shows the code. On a phone, "Open sign-in page" opens the Portal's approval page in the system browser with the
 *    code filled in (`verification_uri_complete`); the person can also enter the code at the Portal's /device page on
 *    another device. They sign in there, pick the Hub their Scan server runs on, and approve.
 * 3. Meanwhile the app polls POST /api/auth/device/token, never sooner than `interval` seconds after the previous
 *    answer, and 5 seconds slower for good after each `slow_down` (the Portal raises its own bar to 10, then 15 seconds,
 *    and burns the code at the third early poll). An answer that is not about the code (none, 408, 429, a 5xx other than
 *    the Portal's `server_error`) is tried again while the code lives, each time after twice the previous wait, up to a
 *    minute (RFC 8628 §3.5), until the Portal answers about the code again.
 * 4. Approved, it keeps the tokens (src/shared/portal-session.ts) and asks the Portal where the person's Scan server and
 *    Memory are (GET /api/users/me/apps), keeping only what is listed for the appliance the token is addressed to. A
 *    Scan server listed there that answers from here becomes this device's server. Without one, the address typed in
 *    stays, and keeps its own sign-in (src/shared/shell-sign-in.ts).
 *
 * The code being shown is kept for its five minutes (PORTAL_SIGN_IN_PENDING_KEY), so a sign-in survives the app being
 * reloaded while the person approves it, and it is polled again as soon as the app is back in front.
 *
 * The web scanner and editor that a Scan server serves (in a browser) keep that server's cookie sign-in; this runs only
 * in the shells.
 */
import {
  apiBase,
  isAndroidShell,
  isCapacitorShell,
  isDesktopShell,
  parseServerAddress,
  saveServerAddress,
} from './api-base.ts'
import { portalTransport, type PortalReply, type PortalTransport } from './portal-http.ts'
import {
  deviceAudience,
  isLocalHttpOrigin,
  keepPortalSession,
  loadPortalSession,
  oauthError,
  PORTAL_CLIENT_ID,
  portalSession,
  readTokenClaims,
  readTokenReply,
  RENEW_MARGIN_MS,
  renewPortalSession,
  revokeRefreshToken,
  type PortalSession,
  type TokenPair,
} from './portal-session.ts'
import { dropShellSession } from './shell-session-store.ts'
import { PORTAL_ADDRESS_KEY, PORTAL_SIGN_IN_PENDING_KEY } from './storage-keys.ts'

/** The Portal a build signs in at when it names none (`VITE_PORTAL_URL`) and the person has set none. */
export const DEFAULT_PORTAL_URL = 'https://hub.ci.computer'
/** The Scan server's slug in the Portal's app list (the Hub app id), and the Memory's. */
export const SCAN_APP_SLUG = 'ci-web-xr-scan'
export const MEMORY_APP_SLUG = 'ci-memory'
export const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
/** The scopes asked for. The Scan server's allowlist needs the email (docs/DEVICE_AUTHORIZATION.md). */
export const PORTAL_SCOPE = 'openid profile email'
/** The Portal's interval when it names none, and what each `slow_down` adds to it (RFC 8628 §3.5). */
export const DEFAULT_INTERVAL_S = 5
export const SLOW_DOWN_S = 5
/**
 * The longest wait between polls that got no answer about the code, as they back off (RFC 8628 §3.5), unless the
 * interval itself is longer. Short enough that a sign-in approved while the network was down still finishes soon.
 */
export const RETRY_WAIT_MAX_S = 60

/** The Portal address this build names, or '' (VITE_PORTAL_URL). */
const BUILD_PORTAL_URL = ((import.meta.env?.VITE_PORTAL_URL as string | undefined) ?? '').trim()

function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string | null): boolean {
  try {
    const storage = globalThis.localStorage
    if (!storage) return false
    if (value === null) storage.removeItem(key)
    else storage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

/** An https origin, or null. A Portal address follows the Scan server's rules: https, and nothing after the host. */
function portalOrigin(value: string | null | undefined): string | null {
  if (!value) return null
  const parsed = parseServerAddress(value)
  return parsed.ok ? parsed.origin : null
}

/** The Portal address the person set on this device, or null. */
export function savedPortalAddress(): string | null {
  return portalOrigin(readStorage(PORTAL_ADDRESS_KEY))
}

/** The Portal this device signs in at: the one set on it, else the build's, else the Companion Portal. */
export function portalAddress(): string {
  return savedPortalAddress() ?? portalOrigin(BUILD_PORTAL_URL) ?? DEFAULT_PORTAL_URL
}

/** Sets the Portal address (an origin parseServerAddress gave), or with null goes back to the build's. False when storage is blocked. */
export function savePortalAddress(origin: string | null): boolean {
  return writeStorage(PORTAL_ADDRESS_KEY, origin)
}

/** What the device says about itself with its code: the Portal shows both, as the device's claims, on the approval page. */
export function deviceLabels(): { deviceName: string; devicePlatform: string } {
  if (isDesktopShell()) {
    const agent = globalThis.navigator?.userAgent ?? ''
    const platform = /Mac/i.test(agent) ? 'macOS' : /Windows/i.test(agent) ? 'Windows' : /Linux/i.test(agent) ? 'Linux' : 'Desktop'
    return { deviceName: 'Companion Scan desktop app', devicePlatform: platform }
  }
  if (isAndroidShell()) return { deviceName: 'Companion Scan app', devicePlatform: 'Android' }
  if (isCapacitorShell()) return { deviceName: 'Companion Scan app', devicePlatform: 'iOS' }
  return { deviceName: 'Companion Scan', devicePlatform: 'Web' }
}

/** A code the Portal handed out, and how this device polls for it. */
export interface DeviceCode {
  /** The Portal that issued it: where it is polled, and where its tokens are kept and renewed. */
  portal: string
  /** The secret the device polls with. Never shown. */
  deviceCode: string
  /** What the person enters or checks on the approval page. */
  userCode: string
  verificationUri: string
  /** The approval page with the code filled in: what "Open sign-in page" opens. */
  verificationUriComplete: string
  /** When the code runs out, in epoch milliseconds. */
  expiresAt: number
  /** Seconds between polls: the Portal's interval, plus 5 for each `slow_down`. */
  interval: number
}

/** Why no code came: no answer, a Portal that does not know this app, too many codes asked for, or another refusal. */
export type CodeProblem = 'unreachable' | 'unknown-client' | 'too-many' | 'refused' | 'bad-reply'

export type CodeRequest = { ok: true; code: DeviceCode } | { ok: false; problem: CodeProblem }

function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

/**
 * Asks `portal` for a code. The Portal hands out 10 a client address in 10 minutes (`too-many` after that), so a code
 * is asked for only when the person asks for one.
 */
export async function requestDeviceCode(
  portal: string,
  options: { transport?: PortalTransport; now?: () => number; labels?: { deviceName: string; devicePlatform: string }; issuer?: 'scan' } = {},
): Promise<CodeRequest> {
  const transport = options.transport ?? portalTransport()
  const labels = options.labels ?? deviceLabels()
  let reply
  try {
    reply = await transport({
      url: portal + (options.issuer === 'scan' ? '/authenticate/device/code' : '/api/auth/device/code'),
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_id: PORTAL_CLIENT_ID,
        scope: PORTAL_SCOPE,
        device_name: labels.deviceName,
        device_platform: labels.devicePlatform,
      }),
    })
  } catch {
    return { ok: false, problem: 'unreachable' }
  }
  if (reply.status === 429) return { ok: false, problem: 'too-many' }
  if (reply.status >= 400 && reply.status < 500) {
    return { ok: false, problem: oauthError(reply.body) === 'invalid_client' ? 'unknown-client' : 'refused' }
  }
  if (reply.status !== 200) return { ok: false, problem: 'unreachable' }
  const body = reply.body as Record<string, unknown> | null
  const deviceCode = body?.['device_code']
  const userCode = body?.['user_code']
  const verificationUri = httpsUrl(body?.['verification_uri'])
  const expiresIn = body?.['expires_in']
  const interval = body?.['interval']
  if (
    typeof deviceCode !== 'string' || !deviceCode
    || typeof userCode !== 'string' || !userCode.trim() || userCode.length > 32
    || !verificationUri
    || typeof expiresIn !== 'number' || !(expiresIn >= 1)
  ) {
    return { ok: false, problem: 'bad-reply' }
  }
  const now = (options.now ?? Date.now)()
  return {
    ok: true,
    code: {
      portal,
      deviceCode,
      userCode: userCode.trim(),
      verificationUri,
      verificationUriComplete: httpsUrl(body?.['verification_uri_complete']) ?? verificationUri,
      expiresAt: now + Math.min(expiresIn, 86_400) * 1000,
      interval: typeof interval === 'number' && interval >= 1 ? Math.min(Math.ceil(interval), 3_600) : DEFAULT_INTERVAL_S,
    },
  }
}

/** The code as the person reads it: eight letters as two groups of four (`WDJB-MJHT`). Any other shape as it came. */
export function formatUserCode(code: string): string {
  const plain = code.replace(/[\s-]/g, '').toUpperCase()
  return /^[A-Z0-9]{8}$/.test(plain) ? `${plain.slice(0, 4)}-${plain.slice(4)}` : code
}

/** What one poll of the token route said. */
export type PollResult = GrantPoll<TokenPair>

type GrantPoll<T> =
  | { kind: 'approved'; tokens: T }
  | { kind: 'pending' }
  | { kind: 'slow-down' }
  | { kind: 'denied' }
  | { kind: 'expired' }
  /** The code is done for: unknown or used (`invalid_grant`), spent by a failed issue (`server_error`), or refused. */
  | { kind: 'start-over'; why: 'invalid-grant' | 'spent' | 'refused' }
  /** No answer about the code: try again while it lives, waiting longer each time (DeviceGrant). */
  | { kind: 'retry' }

/** Polls the token route once for `code`. Never rejects. */
export function pollDeviceToken(code: DeviceCode, transport: PortalTransport): Promise<PollResult> {
  return pollGrant(code, transport, '/api/auth/device/token', readTokenReply)
}

/** A direct Scan grant issues a single server session. The Portal always requires its refresh token as well. */
export function pollScanDeviceToken(code: DeviceCode, transport: PortalTransport): Promise<GrantPoll<{ accessToken: string; refreshToken?: never }>> {
  return pollGrant(code, transport, '/authenticate/device/token', ({ body }) => {
    const token = body as { access_token?: unknown; token_type?: unknown } | null
    return typeof token?.access_token === 'string' && token.access_token && String(token.token_type).toLowerCase() === 'bearer'
      ? { accessToken: token.access_token } : null
  })
}

async function pollGrant<T>(
  code: DeviceCode, transport: PortalTransport, path: string, read: (reply: PortalReply) => T | null,
): Promise<GrantPoll<T>> {
  let reply
  try {
    reply = await transport({
      url: code.portal + path,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ grant_type: DEVICE_CODE_GRANT, device_code: code.deviceCode, client_id: PORTAL_CLIENT_ID }),
    })
  } catch {
    return { kind: 'retry' }
  }
  if (reply.status === 200) {
    const tokens = read(reply)
    // Approved, and the code is spent, but the answer cannot be used: a new code is the only way on.
    return tokens ? { kind: 'approved', tokens } : { kind: 'start-over', why: 'refused' }
  }
  const error = oauthError(reply.body)
  if (reply.status >= 400 && reply.status < 500) {
    switch (error) {
      case 'authorization_pending': return { kind: 'pending' }
      case 'slow_down': return { kind: 'slow-down' }
      case 'access_denied': return { kind: 'denied' }
      case 'expired_token': return { kind: 'expired' }
      case 'invalid_grant': return { kind: 'start-over', why: 'invalid-grant' }
      case 'invalid_client':
      case 'invalid_request':
      case 'unsupported_grant_type':
        return { kind: 'start-over', why: 'refused' }
    }
  }
  // Approved, but the Portal could not issue the token, and the code is spent (DEVICE_AUTHORIZATION.md §3).
  if (reply.status === 500 && error === 'server_error') return { kind: 'start-over', why: 'spent' }
  return { kind: 'retry' }
}

/** Where a grant is: waiting for the person, or ended one way or another. */
export type GrantStatus = 'waiting' | 'approved' | 'denied' | 'expired' | 'start-over' | 'cancelled'

/** The clock a grant runs on. Tests pass one they move by hand. */
export interface GrantClock {
  now(): number
  /** Runs `run` after `ms`, and returns what cancels it. */
  later(run: () => void, ms: number): () => void
}

export const systemClock: GrantClock = {
  now: () => Date.now(),
  later: (run, ms) => {
    const timer = setTimeout(run, ms)
    return () => clearTimeout(timer)
  },
}

export interface GrantOptions {
  transport?: PortalTransport
  clock?: GrantClock
  /** Called after every change of status or interval. */
  onChange?: (grant: DeviceGrant) => void
  /** Called once, with the tokens, when the person approves. */
  onApproved?: (tokens: TokenPair, grant: DeviceGrant) => void
  /** Keeps the code while it waits, and forgets it once it has ended (null). Defaults to savePendingCode. */
  persist?: (code: DeviceCode | null) => void
}

/**
 * One code, polled until the person approves or refuses it, it runs out, or the app cancels it. A poll goes out no
 * sooner than `interval` seconds after the previous answer, or, for the first, after the code came; the answer to a
 * poll is awaited before the next is planned, so two are never on the wire at once. After a poll that got no answer
 * about the code, the wait doubles each time, up to RETRY_WAIT_MAX_S: RFC 8628 §3.5 has a client that meets a
 * connection timeout poll less often before it tries again, and recommends this backoff.
 */
export class DeviceGrant {
  readonly code: DeviceCode
  status: GrantStatus = 'waiting'
  /** Why the code is done for, once `status` is `start-over`. */
  why: 'invalid-grant' | 'spent' | 'refused' | null = null
  /** Polls sent so far. */
  polls = 0
  private nextPollAt: number
  /**
   * Polls in a row that got no answer about the code. Each doubles the wait before the next; the Portal's next answer
   * about the code ends the run. It is not kept with the code, which keeps only the Portal's own interval.
   */
  private unanswered = 0
  private inFlight = false
  private cancelTimer: (() => void) | null = null
  private readonly transport: PortalTransport
  private readonly clock: GrantClock
  private readonly options: GrantOptions

  constructor(code: DeviceCode, options: GrantOptions = {}) {
    this.code = { ...code }
    this.options = options
    this.transport = options.transport ?? portalTransport()
    this.clock = options.clock ?? systemClock
    this.nextPollAt = this.clock.now() + this.code.interval * 1000
  }

  /** Starts polling: the first poll goes `interval` seconds from now. */
  start(): this {
    this.persist(this.code)
    this.arm()
    return this
  }

  /**
   * Polls as soon as the wait allows (the interval, or a longer one while polls get no answer): at once if it has
   * passed, else when it does. For the app coming back to the front, where a WebView's timers may have been held while
   * it was behind.
   */
  pollSoon(): void {
    if (this.status !== 'waiting' || this.inFlight) return
    this.arm()
  }

  /** Stops polling. A poll on the wire is let land, and tokens it brings are revoked, since nobody asked for them now. */
  cancel(): void {
    if (this.status !== 'waiting') return
    this.end('cancelled')
  }

  private persist(code: DeviceCode | null): void {
    ;(this.options.persist ?? savePendingCode)(code)
  }

  private arm(): void {
    this.cancelTimer?.()
    // Woken at the code's end at the latest, so it ends on time even with a long interval.
    const at = Math.min(this.nextPollAt, this.code.expiresAt)
    this.cancelTimer = this.clock.later(() => {
      this.cancelTimer = null
      void this.poll()
    }, Math.max(0, at - this.clock.now()))
  }

  private end(status: Exclude<GrantStatus, 'waiting'>): void {
    this.status = status
    this.cancelTimer?.()
    this.cancelTimer = null
    this.persist(null)
    this.options.onChange?.(this)
  }

  private async poll(): Promise<void> {
    if (this.status !== 'waiting' || this.inFlight) return
    const now = this.clock.now()
    if (now >= this.code.expiresAt) return this.end('expired')
    if (now < this.nextPollAt) return this.arm()
    this.inFlight = true
    this.polls += 1
    const result = await pollDeviceToken(this.code, this.transport)
    this.inFlight = false
    if (this.status !== 'waiting') {
      if (result.kind === 'approved') void revokeRefreshToken(this.code.portal, result.tokens.refreshToken, this.transport)
      return
    }
    const answeredAt = this.clock.now()
    switch (result.kind) {
      case 'approved':
        this.end('approved')
        this.options.onApproved?.(result.tokens, this)
        return
      case 'denied':
      case 'expired':
        return this.end(result.kind)
      case 'start-over':
        this.why = result.why
        return this.end('start-over')
      case 'slow-down':
        this.code.interval += SLOW_DOWN_S
        this.persist(this.code)
        this.options.onChange?.(this)
        break
      case 'retry':
        if (answeredAt >= this.code.expiresAt) return this.end('expired')
        break
      case 'pending':
        break
    }
    this.unanswered = result.kind === 'retry' ? this.unanswered + 1 : 0
    this.nextPollAt = answeredAt + this.wait() * 1000
    this.arm()
  }

  /**
   * Seconds from an answer to the next poll: the interval, or, after polls that got no answer about the code, twice the
   * previous wait each time (10, 20, 40 seconds from an interval of 5), up to RETRY_WAIT_MAX_S, and never less than the
   * interval. The code's end still ends the grant on time (arm).
   */
  private wait(): number {
    if (this.unanswered === 0) return this.code.interval
    const doubled = this.code.interval * 2 ** Math.min(this.unanswered, 16)
    return Math.max(this.code.interval, Math.min(doubled, RETRY_WAIT_MAX_S))
  }
}

/** Keeps the code being shown, so a reloaded page can go on with it; null forgets it. */
export function savePendingCode(code: DeviceCode | null): void {
  writeStorage(PORTAL_SIGN_IN_PENDING_KEY, code === null ? null : JSON.stringify(code))
}

/** The code a page before this one was showing, while it still has time left; an ended one is forgotten. */
export function pendingCode(now: number = Date.now()): DeviceCode | null {
  const raw = readStorage(PORTAL_SIGN_IN_PENDING_KEY)
  if (!raw) return null
  let code: Partial<DeviceCode> | null = null
  try {
    code = JSON.parse(raw) as Partial<DeviceCode>
  } catch {
    // Unreadable: forgotten below.
  }
  const usable = code !== null
    && typeof code.portal === 'string' && portalOrigin(code.portal) === code.portal
    && typeof code.deviceCode === 'string' && code.deviceCode !== ''
    && typeof code.userCode === 'string' && code.userCode !== ''
    && httpsUrl(code.verificationUri) !== null
    && httpsUrl(code.verificationUriComplete) !== null
    && typeof code.expiresAt === 'number' && code.expiresAt > now
    && typeof code.interval === 'number' && code.interval >= 1
  if (!usable) {
    writeStorage(PORTAL_SIGN_IN_PENDING_KEY, null)
    return null
  }
  return code as DeviceCode
}

/** One app the Portal listed: where it is, what to call it, how it is reached, and the appliance it is on. */
export interface ListedApp {
  /** An https or http origin. Whether this device can use it is {@link usableFrom}'s question. */
  origin: string
  name: string
  /** `public`, `tailnet` or `this-machine`; null from a Portal that does not say yet. */
  reach: string | null
  /** The appliance it runs on, as an audience: `urn:ci:device:<id>`. */
  resource: string | null
}

/**
 * A listed app's address as an origin: an https one as a typed address would read (parseServerAddress), or a plain
 * http one, which the Portal gives a self-hosted server on its own computer (`http://localhost:8000`). Null for any
 * other address, such as one with a path or a user name.
 */
function listedOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const parsed = parseServerAddress(value)
  if (parsed.ok) return parsed.origin
  if (parsed.problem !== 'not-https') return null
  try {
    const url = new URL(value.trim())
    const bare = !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
    return url.protocol === 'http:' && bare ? url.origin : null
  } catch {
    return null
  }
}

/**
 * The apps of `slug` the Portal lists for this token, or null when the list could not be read. Self-hosted entries are
 * asked for too. An entry whose address is not an https or http origin is left out. Which of the rest this device can
 * use is {@link usableFrom}'s question, so a server listed only where this device cannot reach it is told apart from
 * none listed.
 */
export async function lookUpApps(portal: string, accessToken: string, slug: string, transport: PortalTransport): Promise<ListedApp[] | null> {
  // The Android app keeps no access token across a restart (portal-session.ts): one its renewal did not bring is not sent.
  if (!accessToken) return null
  let reply
  try {
    reply = await transport({
      url: `${portal}/api/users/me/apps?slug=${encodeURIComponent(slug)}&include=self-hosted`,
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    })
  } catch {
    return null
  }
  const apps = (reply.body as { apps?: unknown } | null)?.apps
  if (reply.status !== 200 || !Array.isArray(apps)) return null
  const listed: ListedApp[] = []
  for (const entry of apps as Array<Record<string, unknown> | null>) {
    const origin = listedOrigin(entry?.['url'])
    if (!origin) continue
    const deviceName = entry?.['deviceName']
    listed.push({
      origin,
      name: typeof deviceName === 'string' && deviceName.trim() ? deviceName.trim() : new URL(origin).host,
      reach: typeof entry?.['reach'] === 'string' ? entry['reach'] : null,
      resource: typeof entry?.['resource'] === 'string' ? entry['resource'] : null,
    })
  }
  return listed
}

const REACH_ORDER: Record<string, number> = { public: 0, tailnet: 1, 'this-machine': 3 }

/**
 * Whether this device can use a listed app's address. An https origin, as an address typed in must be
 * (parseServerAddress), on any reach but `this-machine`: that is the computer the server runs on, so only the desktop
 * app tries one. The desktop app also takes a server there at plain `http://localhost:<port>`, which is how the Portal
 * lists a self-hosted server added as on this computer: no network is crossed, and the app's content security policy
 * admits `http://localhost:*` (desktop/src-tauri/tauri.conf.json). Plain http anywhere else, 127.0.0.1 and [::1]
 * included, it cannot reach, and the phone apps take none.
 */
export function usableFrom(app: ListedApp, desktop: boolean): boolean {
  if (app.reach === 'this-machine' && !desktop) return false
  if (parseServerAddress(app.origin).ok) return true
  return desktop && app.reach === 'this-machine' && isLocalHttpOrigin(app.origin)
}

/** The listed apps on the appliance the token is addressed to, never the Portal's own origin: usable here or not. */
function onDevice(apps: ListedApp[], device: string | null, portal: string): ListedApp[] {
  return device ? apps.filter((app) => app.resource === device && app.origin !== portal) : []
}

/**
 * The listed apps this device can use, best first: only those on the appliance the token is addressed to, as the
 * Unity apps' MemoryLookup keeps; public before tailnet, then any that does not say. `this-machine` is the computer the
 * server runs on, so only the desktop app tries one, last ({@link usableFrom}). Never the Portal's own origin.
 */
export function rankApps(apps: ListedApp[], device: string | null, options: { desktop: boolean; portal: string }): ListedApp[] {
  return onDevice(apps, device, options.portal)
    .filter((app) => usableFrom(app, options.desktop))
    .map((app, index) => ({ app, index, rank: app.reach === null ? 2 : (REACH_ORDER[app.reach] ?? 2) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ app }) => app)
}

/**
 * What a Scan server said to the Portal sign-in: it takes it (`accepted`), it has sign-in off and needs none (`open`),
 * it answered but does not take this token yet (`refused`), it answered but does not let this account in
 * (`not-allowed`, a 403), or nothing answered.
 */
export type ScanCheck = 'accepted' | 'open' | 'refused' | 'not-allowed' | 'no-answer'

const CHECK_TIMEOUT_MS = 8_000

/** Asks the Scan server at `origin` who this token is (GET /authenticate/whoami), as the plan's step 5 has it. */
export async function checkScanServer(origin: string, accessToken: string, fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<ScanCheck> {
  try {
    const res = await fetchFn(`${origin}/authenticate/whoami`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    if (res.ok) {
      // A Scan server answers with who the token is ({ sub, email, name, via }). Any other page in its place, such as a
      // proxy's own sign-in page that the request was sent on to, is not a yes, and the server's own session is kept.
      const who = await res.json().catch(() => null) as Record<string, unknown> | null
      return who !== null && typeof who === 'object' && (typeof who['sub'] === 'string' || typeof who['email'] === 'string') ? 'accepted' : 'refused'
    }
    // A Scan server registers its sign-in routes only with sign-in on (server/portal_auth.ts).
    if (res.status === 404) return 'open'
    if (res.status === 403) return 'not-allowed'
    if (res.status === 401) return 'refused'
    return 'no-answer'
  } catch {
    return 'no-answer'
  }
}

/** What the lookup found, for the screen. */
export interface FoundServers {
  /** The Scan server now in use, and what it said; null when none was found and the server stays as it was. */
  scan: { origin: string; name: string; check: Exclude<ScanCheck, 'no-answer'> } | null
  /**
   * Why no Scan server was taken from the Portal: no appliance picked, no list, none listed, none this device can use
   * (`unusable`: listed only on the computer it runs on, or at a plain http address this device cannot reach), none that
   * answered, or one found that this device could not keep (`not-kept`), so it was not switched to.
   */
  scanProblem: 'no-device' | 'lookup-failed' | 'none-listed' | 'unusable' | 'no-answer' | 'not-kept' | null
  /** The Memory the Portal lists for the same appliance, by name. */
  memory: string | null
}

/** What a finished sign-in found, for the screen. */
export interface SignInResult extends FoundServers {
  /** False when this device could not keep the tokens: then nothing else was done, and the sign-in is revoked. */
  kept: boolean
  /** The person's name or email, from the token. */
  account: string | null
}

export interface CompleteOptions {
  transport?: PortalTransport
  now?: () => number
  /** Asks one Scan server about the token. Tests pass a stand-in. */
  check?: (origin: string, accessToken: string) => Promise<ScanCheck>
  /**
   * Looks the servers up without taking one: the sign-in keeps no server and this device's server stays as it was
   * until {@link takeFoundServers} runs. The first run (src/ui/fp/sign-in-page.ts) shows the server found, with its
   * full host and connects only when the person says Connect.
   */
  defer?: boolean
}

/**
 * Finishes an approved sign-in: keeps the tokens, then finds the person's servers ({@link findServers}). Tokens this
 * device cannot keep are revoked at once: they would be live at the Portal for a week with nobody to use or end them.
 */
export async function completeSignIn(portal: string, tokens: TokenPair, options: CompleteOptions = {}): Promise<SignInResult> {
  const transport = options.transport ?? portalTransport()
  const now = options.now ?? Date.now
  const claims = readTokenClaims(tokens.accessToken)
  const account = claims?.name ?? claims?.email ?? null
  const session: PortalSession = {
    portal,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: now() + tokens.expiresIn * 1000,
    device: deviceAudience(tokens.accessToken),
    scan: null,
  }
  if (account) session.account = account
  if (!(await keepPortalSession(session))) {
    await revokeRefreshToken(portal, tokens.refreshToken, transport)
    return { kept: false, account, scan: null, scanProblem: null, memory: null }
  }
  return { kept: true, account, ...(await findServers(session, { ...options, transport })) }
}

/**
 * Finds the Scan server and the Memory the Portal lists for the appliance `session`'s token is addressed to, and keeps
 * what it found with the session. A Scan server that answers becomes this device's server, and a session the device
 * held from that server's own sign-in is dropped: the latest sign-in is the one sent. One that does not take the Portal
 * token yet (`refused`) keeps its own sign-in, since that may be the one that works there. A server found that this
 * device cannot keep with the session is not switched to and nothing is dropped: the token would go nowhere. With
 * `defer`, nothing is kept or switched here: {@link takeFoundServers} does it once the person says Connect.
 */
export async function findServers(session: PortalSession, options: CompleteOptions = {}): Promise<FoundServers> {
  const transport = options.transport ?? portalTransport()
  const check = options.check ?? ((origin: string, token: string) => checkScanServer(origin, token))
  const found: FoundServers = { scan: null, scanProblem: null, memory: null }
  if (!session.device) {
    // No Hub in the token. The approval page offers none to pick when the account lists no Scan server, so that account
    // is told it has none (the design's decision 25) rather than sent to pick a Hub that isn't there. A list that
    // names one, or none to read, keeps No Hub picked. No server is asked about the token either way.
    const listed = await lookUpApps(session.portal, session.accessToken, SCAN_APP_SLUG, transport)
    return { ...found, scanProblem: listed !== null && listed.length === 0 ? 'none-listed' : 'no-device' }
  }
  const [scanApps, memoryApps] = await Promise.all([
    lookUpApps(session.portal, session.accessToken, SCAN_APP_SLUG, transport),
    lookUpApps(session.portal, session.accessToken, MEMORY_APP_SLUG, transport),
  ])
  const rankOptions = { desktop: isDesktopShell(), portal: session.portal }
  found.memory = rankApps(memoryApps ?? [], session.device, rankOptions)[0]?.name ?? null
  const candidates = rankApps(scanApps ?? [], session.device, rankOptions)
  for (const candidate of candidates) {
    const answer = await check(candidate.origin, session.accessToken)
    if (answer === 'no-answer') continue
    found.scan = { origin: candidate.origin, name: candidate.name, check: answer }
    break
  }
  if (!found.scan) {
    found.scanProblem = scanApps === null ? 'lookup-failed'
      : candidates.length > 0 ? 'no-answer'
      // Listed, but only where this device cannot reach it: not the same as an account with no Scan server.
      : onDevice(scanApps, session.device, session.portal).length > 0 ? 'unusable'
      : 'none-listed'
  }
  if (options.defer) {
    if (found.scan && (found.scan.check === 'accepted' || found.scan.check === 'open')) {
      deferredSessions.set(Object.freeze(found.scan), session)
    }
    return found
  }
  return keepFound(found, session)
}

// Bind a pending choice to the sign-in that discovered it. completeSignIn spreads the outer result, so key on
// the shared Scan entry. The session never becomes a field of a result the UI displays.
const deferredSessions = new WeakMap<NonNullable<FoundServers['scan']>, PortalSession>()

/**
 * A fetch for asking the server a deferred {@link findServers} found, before it is this device's: a request to that server
 * carries the token it was found with. A Companion Hub's login lets nothing in without one, /health included. The Portal
 * named this server for the token's appliance, and it has been shown the token already ({@link checkScanServer}). A
 * request anywhere else goes without it, as does every request once that sign-in has ended or run out.
 */
export function foundServerFetch(found: FoundServers, fetchFn: typeof fetch = (...args) => fetch(...args)): typeof fetch {
  return (input, init) => {
    const session = found.scan && deferredSessions.get(found.scan)
    const { origin } = new URL(input instanceof Request ? input.url : input)
    if (!session || origin !== found.scan?.origin || session !== portalSession() || session.expiresAt <= Date.now()) return fetchFn(input, init)
    const headers = new Headers(init?.headers)
    headers.set('Authorization', `Bearer ${session.accessToken}`)
    return fetchFn(input, { ...init, headers, credentials: 'omit', redirect: 'error' })
  }
}

/**
 * Takes what a deferred {@link findServers} found, when the person says Connect: keeps it with the sign-in this device
 * holds and makes the Scan server found this device's server, as findServers does without `defer`. A sign-in that has
 * ended since, or one this device could not keep the server with, takes nothing (`not-kept`).
 */
export async function takeFoundServers(found: FoundServers): Promise<FoundServers> {
  const session = found.scan && deferredSessions.get(found.scan)
  if (!session || session !== portalSession() || session.expiresAt <= Date.now()) {
    return { scan: null, scanProblem: 'not-kept', memory: found.memory }
  }
  return keepFound(found, session)
}

/** Keeps `found` with `session`'s sign-in and switches to the Scan server found. See {@link findServers}. */
async function keepFound(found: FoundServers, session: PortalSession): Promise<FoundServers> {
  // Signed out, or signed in afresh, while the servers were looked up: this sign-in is no longer the device's.
  const live = portalSession()
  if (live?.refreshToken !== session.refreshToken) return found
  const kept: PortalSession = { ...live, scan: found.scan?.origin ?? null }
  delete kept.scanName
  delete kept.memoryName
  delete kept.scanCheck
  if (found.scan) {
    kept.scanName = found.scan.name
    kept.scanCheck = found.scan.check
  }
  if (found.memory) kept.memoryName = found.memory
  if (!(await keepPortalSession(kept))) {
    // keepPortalSession holds in this page only what it could store, so the token still goes where it went before, not
    // to the server found. Switching to that server would leave the device talking to it without the token, and with
    // its own session dropped. The device stays with the server it had, and the screen says why.
    return found.scan ? { scan: null, scanProblem: 'not-kept', memory: found.memory } : found
  }
  if (found.scan) {
    if (apiBase() !== found.scan.origin && !saveServerAddress(found.scan.origin)) {
      // The address and the sign-in have separate stores. Keep the previous pairing if the address write fails.
      if (portalSession() === kept) await keepPortalSession(live)
      return { scan: null, scanProblem: 'not-kept', memory: found.memory }
    }
    // With sign-in off there, a session from when it was on is no use, and a Hub's login in front refuses it.
    if (found.scan.check === 'accepted' || found.scan.check === 'open') await dropShellSession()
  }
  return found
}

/**
 * Looks for the person's servers again with the sign-in this device holds, renewing its token first when it has run
 * out or is about to. Null when there is no sign-in, or it has ended.
 */
export async function lookAgain(options: CompleteOptions = {}): Promise<FoundServers | null> {
  const now = options.now ?? Date.now
  await loadPortalSession()
  let session = portalSession()
  if (!session) return null
  if (session.expiresAt - now() <= RENEW_MARGIN_MS) {
    const renewed = await renewPortalSession({ transport: options.transport, now })
    if (renewed === 'ended') return null
    session = portalSession()
    if (!session) return null
  }
  return findServers(session, options)
}
