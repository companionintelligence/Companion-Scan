/**
 * Companion Account sign-in in the native shells: the Capacitor phone apps and the Tauri desktop app.
 *
 * The shell's page lives on its own origin (capacitor://localhost, https://localhost,
 * tauri://localhost or http://tauri.localhost), and the server's session cookie belongs to the
 * server's origin, so the shell cannot carry it. Sign-in runs in the system browser instead: the
 * browser sheet on a phone, the default browser on a desktop. The server ends it by handing the
 * app a one-time code through the app's own URL scheme. The shell trades that code, with the PKCE
 * verifier only it holds, for a session token, and sends the token as a Bearer header, never in a
 * URL (A-03). The token is kept in the iOS Keychain, sealed with an Android Keystore key, or in
 * localStorage in the desktop app (src/shared/shell-session-store.ts). A URL that cannot carry a
 * header gets a URL token instead (src/shared/url-token.ts).
 *
 * The sign-in also carries a random state of the app's own, which the server hands back beside the
 * code. Any web page can open a link to the app's scheme, so a return whose state is not the one the
 * app sent is ignored, and the sign-in in progress keeps its verifier (A-11).
 *
 * The server half is server/portal_auth.ts (SHELL_RETURN_URL, DESKTOP_RETURN_URL and
 * POST /authenticate/shell/exchange). The Portal only ever redirects to the Scan server's own
 * callback, so neither app scheme is registered with it. The plugins are read from
 * Capacitor.Plugins and window.__TAURI__, so the web build does not bundle them.
 */
import {
  apiBase,
  apiUrl,
  capturePlaceRequest,
  isAndroidShell,
  isCapacitorShell,
  isDesktopShell,
  isNativeShell,
  parseServerAddress,
  resolveApiUrl,
  saveServerAddress,
  SHELL_SIGN_IN_CODES_KEY,
  SHELL_SIGN_IN_PENDING_KEY,
  shellSessionReady,
  shellSessionToken,
} from './api-base.ts'
import { dropPortalSession, keepPortalSession, loadPortalSession, portalSession, portalTokenFor, type PortalSession } from './portal-session.ts'
import { dropShellSession, keepShellSession, loadShellSession, storedShellToken } from './shell-session-store.ts'

/** The phone app's URL scheme and sign-in host. Keep in step with SHELL_RETURN_URL in server/portal_auth.ts. */
export const SHELL_RETURN_PREFIX = 'com.companionintelligence.scan://auth'
export const SHELL_EIGHTHWALL_RETURN_PREFIX = 'com.companionintelligence.scan.eighthwall://auth'
export const SHELL_WEBXR_RETURN_PREFIX = 'com.companionintelligence.scan.webxr://auth'

/**
 * The desktop app's URL scheme and sign-in host, registered by its installers
 * (desktop/src-tauri/tauri.conf.json, plugins.deep-link). Keep in step with DESKTOP_RETURN_URL in
 * server/portal_auth.ts.
 */
export const DESKTOP_RETURN_PREFIX = 'computer.ci.scan.desktop://auth'

const PENDING_KEY = SHELL_SIGN_IN_PENDING_KEY
const CODES_KEY = SHELL_SIGN_IN_CODES_KEY
/** A sign-in that has not come back to the app in this long is abandoned. */
const PENDING_TTL_MS = 10 * 60_000
/** How many of the latest return codes the app remembers, so that none is finished twice. */
const CODES_KEPT = 10
const CHECK_TIMEOUT_MS = 8_000
const CODE_SHAPE = /^[A-Za-z0-9_-]{43}$/

/** The part of Capacitor's plugin registry this module uses. A web page has none of it. */
interface NativePlugins {
  App?: {
    addListener(event: 'appUrlOpen', listener: (event: { url: string }) => void): Promise<unknown>
    getLaunchUrl?: () => Promise<{ url?: string } | undefined>
  }
  Browser?: {
    open(options: { url: string }): Promise<void>
    close(): Promise<void>
    addListener?(event: 'browserFinished', listener: () => void): Promise<{ remove(): Promise<void> }>
  }
}

function plugins(): NativePlugins {
  return (globalThis as { Capacitor?: { Plugins?: NativePlugins } }).Capacitor?.Plugins ?? {}
}

/**
 * The part of the desktop app's global Tauri API this module uses (tauri.conf.json sets
 * withGlobalTauri). The opener and deep-link plugins add these in desktop/src-tauri/src/main.rs.
 */
interface DesktopPlugins {
  opener?: { openUrl(url: string): Promise<void> }
  deepLink?: {
    getCurrent(): Promise<string[] | null>
    onOpenUrl(handler: (urls: string[]) => void): Promise<unknown>
  }
}

function desktopPlugins(): DesktopPlugins {
  return (globalThis as { __TAURI__?: DesktopPlugins }).__TAURI__ ?? {}
}

export type ForcedPhoneRuntime = '8thwall' | 'webxr' | null

export function forcedPhoneRuntime(doc: Pick<Document, 'querySelector'> | undefined = globalThis.document): ForcedPhoneRuntime {
  const meta = doc?.querySelector?.('meta[name="scan-ar-runtime"]')?.getAttribute('content')
  const env = (import.meta as { env?: Record<string, unknown> }).env?.['VITE_AR_RUNTIME']
  const runtime = meta || (typeof env === 'string' ? env : '')
  return runtime === '8thwall' || runtime === 'webxr' ? runtime : null
}

// Only the Android variants have distinct application IDs and schemes. The 8th Wall bundle
// also syncs to iOS, where Info.plist always registers the base phone scheme.
function signInTarget(): 'phone' | 'desktop' | '8thwall' | 'webxr' {
  if (isDesktopShell()) return 'desktop'
  return (isAndroidShell() && forcedPhoneRuntime()) || 'phone'
}

function returnPrefix(): string {
  const target = signInTarget()
  if (target === 'desktop') return DESKTOP_RETURN_PREFIX
  if (target === '8thwall') return SHELL_EIGHTHWALL_RETURN_PREFIX
  if (target === 'webxr') return SHELL_WEBXR_RETURN_PREFIX
  return SHELL_RETURN_PREFIX
}

/** Pair links carry one invitation in a fragment. They cannot set a server or complete a PKCE login. */
export function phonePairInvite(url: string): string | null {
  if (!isCapacitorShell()) return null
  const prefix = returnPrefix().replace(/auth$/, 'pair#')
  const invite = url.slice(prefix.length)
  return url.startsWith(prefix) && CODE_SHAPE.test(invite) ? invite : null
}

let onPhoneSignIn: ((signedIn: boolean) => void) | undefined

/** Use the same storage and page refresh path as an approved browser return. */
export async function keepPhonePairSession(server: string, token: string): Promise<boolean> {
  if (!isCapacitorShell() || !server || server !== apiBase()) return false
  await loadPortalSession()
  if (server !== apiBase()) return false
  if (!await keepShellSession(server, token)) return false
  if (server !== apiBase()) {
    await dropShellSession(token)
    return false
  }
  // Only after the replacement is stored. An old Portal account for this
  // server must not come back when the newly paired session expires.
  const previous = portalSession()
  if (previous?.scan === server) await dropPortalSession(previous.refreshToken)
  if (server !== apiBase() || storedShellToken(server) !== token) return false
  writeStorage(PENDING_KEY, null)
  onPhoneSignIn?.(true)
  return true
}

/** A Portal grant stays refreshable and bound to the server which accepted it. No server discovery or switching. */
export async function keepPhonePortalSession(session: PortalSession): Promise<boolean> {
  if (!isCapacitorShell() || !session.scan || session.scan !== apiBase()) return false
  if (!await keepPortalSession(session)) return false
  if (session.scan !== apiBase()) {
    await dropPortalSession(session.refreshToken)
    return false
  }
  await dropShellSession()
  writeStorage(PENDING_KEY, null)
  onPhoneSignIn?.(true)
  return true
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** A PKCE pair as the server makes one (RFC 7636, S256). */
export async function createShellPkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { verifier, challenge: base64url(new Uint8Array(digest)) }
}

/** Storage can be blocked (private windows, cleared site data). Without it a sign-in cannot resume; nothing else breaks. */
function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

/** Returns false when the value was not written: storage is blocked, full, or absent. */
function writeStorage(key: string, value: string | null): boolean {
  try {
    const storage = globalThis.localStorage
    if (!storage) return false
    if (value === null) storage.removeItem(key)
    else storage.setItem(key, value)
    return true
  } catch {
    // Blocked storage: the sign-in cannot resume, and the status row says it did not finish.
    return false
  }
}

/**
 * The server path that starts a shell sign-in, with the shell's PKCE challenge. `shell=1` is the
 * phone app, as it always was; `shell=desktop` makes the server return to the desktop app instead.
 * `state`, when given, is handed back beside the code (A-11). Both are base64url, so neither needs escaping.
 */
export function shellSignInPath(
  challenge: string,
  app: 'phone' | 'desktop' | '8thwall' | 'webxr' = 'phone',
  state?: string,
): string {
  const withState = state ? `&state=${state}` : ''
  const shell = app === 'phone' ? '1' : app
  return `/authenticate/oidc?shell=${shell}&challenge=${challenge}${withState}`
}

/**
 * A sign-in the app started recently: its verifier, and the state its return carries. The state is null for a
 * sign-in saved by a build from before the state.
 */
interface PendingSignIn {
  verifier: string
  state: string | null
  /** A typed HTTPS server still waiting to become this device's server. */
  target?: string
  /** The stored record, so a sign-in finished late clears only itself, never a newer one. */
  raw: string
}

function isTypedOrigin(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const parsed = parseServerAddress(value)
  return parsed.ok && parsed.origin === value
}

function pendingSignIn(): PendingSignIn | null {
  const raw = readStorage(PENDING_KEY)
  if (!raw) return null
  try {
    const pending = JSON.parse(raw) as { verifier?: unknown; state?: unknown; startedAt?: unknown; target?: unknown }
    const fresh = typeof pending.startedAt === 'number' && Date.now() - pending.startedAt < PENDING_TTL_MS
    if (!fresh || typeof pending.verifier !== 'string') return null
    const target = pending.target
    if (target !== undefined && !isTypedOrigin(target)) return null
    return { verifier: pending.verifier, state: typeof pending.state === 'string' ? pending.state : null, target, raw }
  } catch {
    return null
  }
}

/**
 * How this build opens a page in the system browser: the Browser sheet on a phone, the default browser on a desktop.
 * The Portal sign-in opens its approval page with it too (src/ui/portal-sign-in-dialog.ts).
 */
export function systemBrowser(): ((url: string) => Promise<void>) | null {
  if (isDesktopShell()) {
    const opener = desktopPlugins().opener
    return opener ? (url) => opener.openUrl(url) : null
  }
  const browser = plugins().Browser
  return browser ? (url) => browser.open({ url }) : null
}

/** The typed-address sheet can go away before the browser returns. A cancelled choice must never switch servers. */
interface ServerChoice {
  origin: string
  signal: AbortSignal
  onFinished(signedIn: boolean): void
}
let waiting: { raw: string; choice: ServerChoice; detach(): void } | null = null

/**
 * Opens the server's sign-in in the system browser. The verifier and the state wait in storage
 * until the app comes back. Throws if this build cannot open the system browser, or if
 * the verifier cannot be saved: the return could not finish, so the browser stays shut.
 */
export async function beginShellSignIn(choice?: ServerChoice): Promise<void> {
  if (choice && !isTypedOrigin(choice.origin)) throw new Error('Invalid server address')
  const open = systemBrowser()
  if (!open) throw new Error('This build cannot open the system browser')
  const { verifier, challenge } = await createShellPkce()
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)))
  if (choice?.signal.aborted) return
  const raw = JSON.stringify({ verifier, state, startedAt: Date.now(), target: choice?.origin })
  if (!writeStorage(PENDING_KEY, raw)) throw new Error('The sign-in could not be saved on this device')
  waiting?.detach()
  let handle: { remove(): Promise<void> } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const detach = (): void => {
    clearTimeout(timer)
    void handle?.remove().catch(() => undefined)
    handle = undefined
    choice?.signal.removeEventListener('abort', cancel)
  }
  waiting = choice ? { raw, choice, detach } : null
  const cancel = (): void => {
    detach()
    if (waiting?.raw === raw) waiting = null
    if (readStorage(PENDING_KEY) === raw) writeStorage(PENDING_KEY, null)
  }
  choice?.signal.addEventListener('abort', cancel, { once: true })
  const app = signInTarget()
  try {
    const browser = plugins().Browser
    if (choice && browser?.addListener) {
      // On Android the return link and browser dismissal can arrive in either order.
      // A matching callback takes ownership before it waits for the token exchange.
      handle = await browser.addListener('browserFinished', () => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          if (waiting?.raw !== raw || choice.signal.aborted || readStorage(PENDING_KEY) !== raw) return
          cancel()
          choice.onFinished(false)
        }, 400)
      }).catch(() => undefined)
      if (choice.signal.aborted || waiting?.raw !== raw) { detach(); return }
    }
    await open(resolveApiUrl(choice?.origin ?? apiBase(), shellSignInPath(challenge, app, state)))
  } catch (error) {
    cancel()
    throw error
  }
}

/** The one-time code in a return to the app, or null when it has none of the shape the server makes. */
function returnCode(url: string): string | null {
  try {
    const code = new URL(url).searchParams.get('code') ?? ''
    return CODE_SHAPE.test(code) ? code : null
  } catch {
    return null
  }
}

/** The state in a return to the app, or null when it carries none. An empty `state=` is a state, and matches none. */
function returnState(url: string): string | null {
  try {
    return new URL(url).searchParams.get('state')
  } catch {
    return null
  }
}

/**
 * How trading a code ended: with the session token; `refused`, when the server answered that the code or the verifier
 * is not good (a 4xx), which is also how a forged code ends; or `failed`, when no answer about the code came (the server
 * could not be reached, or answered 5xx, or a success without a token).
 *
 * A 429 is a refusal too. The server answers it only for a code it does not hold, once the caller's budget for those is
 * spent: a code it holds is exempt (POST /authenticate/shell/exchange in server/portal_auth.ts; "a live code still
 * exchanges from an address whose budget is spent" in tests/unit/server/portal_auth.test.ts). Behind a reverse proxy
 * that budget is one for every caller, so a stranger can spend it, and a forged return must still be ignored then.
 */
type CodeExchange = { kind: 'token'; token: string } | { kind: 'refused' } | { kind: 'failed' }

/** Trades `code`, with this app's verifier, for a session token. */
async function exchangeCode(server: string, code: string, verifier: string): Promise<CodeExchange> {
  let res: Response
  try {
    res = await fetch(resolveApiUrl(server, '/authenticate/shell/exchange'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, verifier }),
      credentials: 'omit',
    })
  } catch {
    return { kind: 'failed' }
  }
  const body = await res.json().catch(() => null) as { token?: unknown } | null
  if (res.ok && typeof body?.token === 'string') return { kind: 'token', token: body.token }
  return res.status >= 400 && res.status < 500 ? { kind: 'refused' } : { kind: 'failed' }
}

/** The phone's browser sheet belongs to the app and is closed. A desktop's browser is the person's own. */
export function closeBrowserSheet(): void {
  void plugins().Browser?.close().catch(() => undefined)
}

/**
 * Notes `code` as handed to the app, and says whether it was handed over before. The latest
 * CODES_KEPT codes are kept, the most recently seen first, so a launch URL handed back on every
 * page load stays known however many sign-ins follow it.
 */
function seenBefore(code: string): boolean {
  let seen: string[] = []
  try {
    const list = JSON.parse(readStorage(CODES_KEY) ?? '[]') as unknown
    if (Array.isArray(list)) seen = list.filter((item): item is string => typeof item === 'string')
  } catch {
    // An unreadable list remembers nothing; it is written afresh below.
  }
  writeStorage(CODES_KEY, JSON.stringify([code, ...seen.filter((item) => item !== code)].slice(0, CODES_KEPT)))
  return seen.includes(code)
}

/**
 * Finishes a sign-in that came back to the app through `url`. Returns true when the
 * shell now holds a session, false when the sign-in failed, and null when `url` is not
 * a return for a sign-in this app started (a duplicate, a stale launch URL, or any other link).
 *
 * These links are ignored, and leave a sign-in in progress as it was, verifier and all:
 * - A link to the app's scheme without a code of the shape the server sends. Any web page can
 *   open such a link, and it must not cancel the person's sign-in.
 * - A code the app was handed before. On every page load the desktop app's deep-link plugin
 *   hands over the last link of the process again (getCurrent()), and the phone app its launch
 *   URL. A return that already ended one sign-in would otherwise take the verifier of the next.
 * - A state other than the one this sign-in sent (A-11).
 *
 * A return with this sign-in's state uses the verifier up, whatever the server answers. A return
 * with no state is what a server from before the state sends, and also what a forged link can look
 * like. Its code is tried, and the verifier is used up only when the server accepts it:
 * - A code the server refuses (a 4xx, 429 included) is a forged one, or one that has lapsed. That
 *   return is ignored: a forged code is refused (the server bound each code to this app's challenge).
 * - An exchange that gets no answer about the code (the server cannot be reached, or answers 5xx)
 *   is a failed sign-in: the sheet closes and the person is told. The verifier stays, so a real
 *   return that comes after a forged one still finishes.
 */
export async function finishShellSignIn(url: string): Promise<boolean | null> {
  if (!url.startsWith(`${returnPrefix()}?`)) return null
  const code = returnCode(url)
  if (!code || seenBefore(code)) return null
  const pending = pendingSignIn()
  if (!pending) return null
  const state = returnState(url)
  if (state !== null && state !== pending.state) return null
  // Read before the exchange: the person could change the server while it is on the wire, and a
  // session is kept with the server that issued it.
  const previous = apiBase()
  const server = pending.target ?? previous
  const choice = waiting?.raw === pending.raw ? waiting.choice : null
  if (state !== null) {
    if (choice) waiting?.detach()
    writeStorage(PENDING_KEY, null)
    closeBrowserSheet()
  }
  const exchange = await exchangeCode(server, code, pending.verifier)
  if (state === null) {
    if (exchange.kind === 'refused') return null
    if (choice && waiting?.choice === choice) waiting.detach()
    closeBrowserSheet()
    if (exchange.kind === 'token' && readStorage(PENDING_KEY) === pending.raw) writeStorage(PENDING_KEY, null)
  }
  // A late exchange may neither override a later selection nor leave a token for the wrong server in web storage.
  if (choice?.signal.aborted || apiBase() !== previous || (choice && waiting?.choice !== choice)) return null
  const signedIn = exchange.kind === 'token'
    && (server === previous || saveServerAddress(server))
    && apiBase() === server && await keepShellSession(server, exchange.token)
  if (choice && !choice.signal.aborted) {
    waiting = null
    choice.onFinished(signedIn)
  }
  return signedIn
}

/**
 * Whether the stored shell token still signs in. The server refusing it (expired, or the
 * account since removed from the allowlist) clears it. Outside a shell there is no token.
 */
export async function shellSignedIn(fetchFn: typeof fetch = fetch): Promise<boolean> {
  if (!isNativeShell()) return false
  await shellSessionReady()
  const token = shellSessionToken()
  if (!token) return false
  try {
    const res = await fetchFn(apiUrl('/authenticate/whoami'), {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'omit',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    // Clear only the token this check sent. A sign-in that finished while the check was in flight has
    // stored a newer one, and this refusal of the old one must not erase it.
    if (res.status === 401 || res.status === 403) await dropShellSession(token)
    return res.ok
  } catch {
    return false
  }
}

/**
 * Tells the Scan server this device is signing out: POST /authenticate/logout once for each token the device holds
 * for it (the session the server issued, and a Companion Portal access token), each as the Bearer header, so a server
 * that ends the session a Bearer token names refuses it from then on. src/shared/sign-out.ts runs this before it
 * forgets the tokens. True when the server answered every one, or has sign-in off (404); false when one got no answer;
 * null outside a shell or with nothing to send. Never rejects.
 *
 * It waits for the stores to be read, and not for a Portal renewal (shellSessionReady would): signing out must not
 * spend a refresh token, or wait on a Portal that does not answer. A Portal token that has run out is not sent, and
 * the server would refuse it anyway.
 */
export async function endServerSessions(fetchFn: typeof fetch = fetch): Promise<boolean | null> {
  if (!isNativeShell()) return null
  const server = apiBase()
  await Promise.all([loadShellSession(server), loadPortalSession()])
  const tokens = [...new Set([storedShellToken(server), portalTokenFor(server)])].filter((token): token is string => !!token)
  if (!server || tokens.length === 0) return null
  let told = true
  for (const token of tokens) {
    try {
      const res = await fetchFn(apiUrl('/authenticate/logout'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        credentials: 'omit',
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      })
      if (!res.ok && res.status !== 404) told = false
    } catch {
      told = false
    }
  }
  return told
}

/**
 * Listens for the app's URL opens, so a sign-in that ends while the app runs is finished here,
 * and so is one that launched the app from cold. `onFinished` gets the result of each sign-in
 * this app started. Does nothing outside a shell.
 *
 * On a desktop the return comes through the deep-link plugin. On Windows and Linux the link starts
 * a second copy of the app, and the single-instance plugin hands it to this one.
 */
export async function initShellSignIn(onFinished: (signedIn: boolean) => void): Promise<void> {
  if (!isNativeShell()) return
  installShellSession()
  if (isCapacitorShell()) onPhoneSignIn = onFinished
  const finish = async (url: string | undefined) => {
    if (!url) return
    const invite = phonePairInvite(url)
    if (invite) {
      // Capacitor repeats the launch URL on reload. Keep only a fingerprint, never the invitation.
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(invite))
      if (!seenBefore('pair:' + base64url(new Uint8Array(hash)))) {
        const { openScanPairDialog } = await import('../ui/scan-pair-dialog.ts')
        openScanPairDialog({ invite })
      }
      return
    }
    const result = await finishShellSignIn(url)
    if (result !== null) onFinished(result)
  }
  if (isDesktopShell()) {
    const deepLink = desktopPlugins().deepLink
    if (!deepLink) return
    await deepLink.onOpenUrl((urls) => { for (const url of urls) void finish(url) })
    const current = await deepLink.getCurrent().catch(() => null)
    for (const url of current ?? []) void finish(url)
    return
  }
  const app = plugins().App
  if (!app) return
  await app.addListener('appUrlOpen', ({ url }) => { void finish(url) })
  void finish((await app.getLaunchUrl?.())?.url)
}

let sessionFetchInstalled = false

/**
 * The server answers only a signed-in Companion session, and in the shell that session is a Bearer
 * token. So every request to the server carries it, unless the caller set its own Authorization:
 * fetch, and XMLHttpRequest (the photo and clip uploads). Installed once, inside any shell. The
 * server is read on every request, because the person can change it while the app runs, and a
 * request to any other origin never gets the token. `server` defaults to the current Scan server
 * (apiBase()); tests pass their own.
 *
 * On a phone the session is read from its store once per page, which takes a moment: a fetch to the
 * server made before that waits for it, and so does one made in the last minute of a Portal access
 * token, while it is renewed (src/shared/portal-session.ts). A fetch to any other origin never
 * waits, and nor does one that sets its own Authorization. An XMLHttpRequest cannot wait (its
 * header is set when it opens), so it takes the session
 * read so far. The read starts here, as the module loads, and the XHR uploads start from files the
 * person picks, well after it has finished.
 */
export function installShellSession(server: string | (() => string) = apiBase): void {
  if (sessionFetchInstalled || !isNativeShell() || typeof globalThis.fetch !== 'function') return
  sessionFetchInstalled = true
  void shellSessionReady()
  const toServer = (url: string): boolean => {
    const origin = typeof server === 'function' ? server() : server
    return origin !== '' && url.startsWith(`${origin}/`)
  }
  const nativeFetch = globalThis.fetch.bind(globalThis)
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    // Only a request to the Scan server waits for the session. The Portal renewal that readiness may wait on is itself
    // a fetch in the desktop app (src/shared/portal-session.ts), and must not wait on itself.
    if (!toServer(url)) return nativeFetch(input, init)
    // Pairing supplies its own grants, and whether it works here is asked without one. The agent setup probe checks
    // anonymous access.
    const request = input instanceof Request ? input : undefined
    if ((init?.credentials ?? request?.credentials) === 'omit') {
      const path = new URL(url).pathname
      const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
      if ((path === '/api/mcp' && method === 'GET')
        || /^\/authenticate\/(?:pair\/(status|join|token|cancel|link|finish)|device\/(code|token))$/.test(path)) {
        return nativeFetch(input, init)
      }
    }
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    // A request that brings its own Authorization goes as it is, at once: the session would not be added to it, and
    // the sign-out's own requests must not wait on a Portal renewal (endServerSessions).
    if (headers.has('Authorization')) return nativeFetch(input, init)
    // A conflict retry must not pick up the next user's credential while
    // waiting for the keychain or a pending Portal renewal.
    const writingPlace = /^\/projects(?:\/|$)/.test(new URL(url).pathname)
      && !['GET', 'HEAD'].includes((init?.method ?? request?.method ?? 'GET').toUpperCase())
    const current = writingPlace ? capturePlaceRequest() : null
    await shellSessionReady()
    if (current && !current()) throw new DOMException('Place account changed', 'AbortError')
    const token = shellSessionToken()
    // Asked again after the wait: the person may have saved another server meanwhile, and the token read now is its.
    if (!token || !toServer(url)) return nativeFetch(input, init)
    headers.set('Authorization', `Bearer ${token}`)
    return nativeFetch(input, { ...init, headers })
  }) as typeof fetch

  if (typeof XMLHttpRequest !== 'function') return
  const nativeOpen = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    Reflect.apply(nativeOpen, this, [method, url, ...rest])
    const token = shellSessionToken()
    if (token && toServer(String(url))) this.setRequestHeader('Authorization', `Bearer ${token}`)
  }
}

// Installed as soon as the module loads, so the first request of a launch already carries the token.
installShellSession()
