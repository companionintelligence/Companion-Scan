/// <reference types="vite/client" />
import { forgetPlaceAccess, placeAccess } from './place-access.ts'
import { isLocalHttpOrigin, portalSessionReady, portalTokenFor } from './portal-session.ts'
import { dropShellSession, loadShellSession, storedShellToken } from './shell-session-store.ts'
import { ANDROID_SCAN_MODE_KEY as MODE_KEY, SCAN_SERVER_KEY, SHELL_SIGN_IN_PENDING_KEY } from './storage-keys.ts'

/**
 * Where the Scan server is, as seen from the page.
 *
 * In a browser the page is served by the server, so a root-relative path such
 * as `/projects` is enough and `VITE_API_BASE` stays unset. The native shells
 * load the bundle from their own origin, where a root-relative path reaches
 * nothing: `capacitor://localhost` (iOS), `https://localhost` (Android), and
 * `tauri://localhost` or `http://tauri.localhost` (desktop). A shell talks to
 * the Scan server whose address the person saved on the device (the first-run
 * Server row, or the editor's menu). A build may also name a default with
 * `VITE_API_BASE`; a saved address wins over it. These helpers put that origin
 * in front of every server path.
 *
 * A browser never reads the saved address. With `VITE_API_BASE` unset, which is
 * how the public site is built, every URL comes out unchanged.
 */

/** `path` on the server at `base`. Absolute URLs and protocol-relative ones pass through. */
export function resolveApiUrl(base: string, path: string): string {
  if (!base || !path.startsWith('/') || path.startsWith('//')) return path
  return base + path
}

/** `path` on the server at `base` as a WebSocket URL. Without a base, the page's own host. */
export function resolveWsUrl(
  base: string,
  path: string,
  page: { protocol: string; host: string },
): string {
  if (base) return base.replace(/^http/, 'ws') + path
  const proto = page.protocol === 'https:' ? 'wss' : 'ws'
  return `${proto}://${page.host}${path}`
}

/** The server origin this build was made for (`VITE_API_BASE`), or '' when it names none. */
const BUILD_API_BASE = ((import.meta.env?.VITE_API_BASE as string | undefined) ?? '').replace(/\/+$/, '')

/** True inside a Capacitor shell (Android, iOS). Capacitor injects its bridge before any page script runs. */
export function isCapacitorShell(): boolean {
  const cap = (globalThis as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
  return cap?.isNativePlatform?.() === true
}

/**
 * True inside the Android app, the one shell that runs ARCore. isCapacitorShell() is true on iOS too, so this asks
 * Capacitor which platform it is: the bridge it injects answers getPlatform() with 'android', 'ios' or 'web'. No
 * Capacitor object, or one that does not say, is not Android.
 */
export function isAndroidShell(): boolean {
  const cap = (globalThis as unknown as { Capacitor?: { getPlatform?: () => string } }).Capacitor
  return isCapacitorShell() && cap?.getPlatform?.() === 'android'
}

/** True inside the Tauri desktop shell. Tauri 2 gives every page it serves `__TAURI_INTERNALS__` before any page script runs. */
export function isDesktopShell(): boolean {
  const internals = (globalThis as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  return typeof internals === 'object' && internals !== null
}

/** True in the desktop app on a Mac. WKWebView says Macintosh on Apple silicon and Intel alike. */
export function isMacDesktopShell(userAgent: string = globalThis.navigator?.userAgent ?? ''): boolean {
  return isDesktopShell() && /Macintosh|Mac OS X/.test(userAgent)
}

/**
 * True inside a native shell. The shell's page is on another origin than the
 * server, so the server's session cookie never reaches it. A shell signs in through
 * src/shared/shell-sign-in.ts and holds a Bearer token instead.
 */
export function isNativeShell(): boolean {
  return isCapacitorShell() || isDesktopShell()
}

/** The page is a phone app's own bundle: iOS serves it from capacitor://localhost, Android from https://localhost. */
function isShellBundlePage(): boolean {
  const page = (globalThis as unknown as { location?: { protocol: string; hostname: string; port: string } }).location
  if (!page) return false
  return page.protocol === 'capacitor:' || (page.protocol === 'https:' && page.hostname === 'localhost' && page.port === '')
}

/**
 * True in a phone app with no Scan server: none saved on the device and none built in. A server path there would be
 * answered by the app's own bundle, and Capacitor answers every unknown path with index.html and a 200, so nothing that
 * needs a server may run or be offered. A page that is not the app's own bundle (a live-reload dev server) has one.
 */
export function appHasNoServer(): boolean {
  return isCapacitorShell() && isShellBundlePage() && !apiBase()
}

// A browser can have no Scan backend. Once this page promises a local walk,
// keep that promise through background retries. A reload can discover a new
// server. A previously known Hub returning 404 is handled as offline instead.
let staticOrigin: string | undefined
export function noteStaticScanSite(): void {
  if (!isNativeShell() && !apiBase()) staticOrigin = globalThis.location?.origin
}

export function staticScanSite(): boolean {
  const page = globalThis.location
  if (!page || isNativeShell() || apiBase()) return false
  // Preview and custom domains have the same local-only contract as the public hostname.
  // The marker is part of the cached HTML, independent of storage and network availability.
  return page.hostname === 'scan.ci.computer' || (!!staticOrigin && page.origin === staticOrigin) ||
    !!globalThis.document?.head?.querySelector?.('meta[name="scan-static-site"][content="1"]')
}

/** Why a typed server address was refused. */
export type ServerAddressProblem = 'empty' | 'not-a-url' | 'not-https' | 'has-path' | 'has-credentials' | 'own-origin'

export type ServerAddress = { ok: true; origin: string } | { ok: false; problem: ServerAddressProblem }

/**
 * The Scan server origin in what someone typed, or why it is refused.
 *
 * `scan.example.ts.net` reads as `https://scan.example.ts.net`. Only https is
 * accepted: a Companion Hub and a tailnet server both serve the Scan over TLS, the
 * Android shell refuses cleartext, and the session token must not cross a network
 * in the clear. The address is an origin. A path, query or fragment is refused
 * rather than dropped, because the Scan's routes sit at the root of its origin and
 * a silently shortened address would point at the wrong thing. `ownOrigin` is the
 * page's own origin: an address equal to it would ask the app's bundle, not a server.
 */
export function parseServerAddress(input: string, ownOrigin?: string): ServerAddress {
  const text = input.trim()
  if (!text) return { ok: false, problem: 'empty' }
  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(text) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(text)
  let url: URL
  try {
    url = new URL(hasScheme ? text : `https://${text}`)
  } catch {
    return { ok: false, problem: 'not-a-url' }
  }
  if (url.protocol !== 'https:') return { ok: false, problem: 'not-https' }
  if (!url.hostname) return { ok: false, problem: 'not-a-url' }
  // A host is letters, digits, dots, hyphens and underscores, or an IPv6 address in brackets. The URL standard refuses
  // a space in a host, but Chromium's parser escapes it instead: `scan example` reads as the host `scan%20example`.
  if (!/^(?:[a-z\d._-]+|\[[\da-f:.]+\])$/i.test(url.hostname)) return { ok: false, problem: 'not-a-url' }
  if (url.username || url.password) return { ok: false, problem: 'has-credentials' }
  if (url.pathname !== '/' || url.search || url.hash) return { ok: false, problem: 'has-path' }
  if (ownOrigin && url.origin === ownOrigin) return { ok: false, problem: 'own-origin' }
  return { ok: true, origin: url.origin }
}

/** Storage can be blocked (private windows, cleared site data). A blocked read is no value. */
function readStored(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function writeStored(key: string, value: string | null): boolean {
  try {
    if (value === null) globalThis.localStorage?.removeItem(key)
    else globalThis.localStorage?.setItem(key, value)
    return true
  } catch {
    return false
  }
}

/**
 * The Scan server address saved on this device, or null. A saved value that no longer parses counts as none.
 *
 * The desktop app alone also reads back its own computer's Scan server at `http://localhost:<port>`. Only a Companion
 * Portal sign-in saves one, for a server the Portal lists as reached on that machine (src/shared/portal-device-sign-in.ts,
 * usableFrom): no network is crossed, and the app's content security policy admits `http://localhost:*`. An address
 * typed in is https (parseServerAddress), and the phone apps never use a plain http one.
 */
export function savedServerAddress(): string | null {
  const saved = readStored(SCAN_SERVER_KEY)
  if (!saved) return null
  const parsed = parseServerAddress(saved)
  if (parsed.ok) return parsed.origin
  return isDesktopShell() && isLocalHttpOrigin(saved) ? saved : null
}

/**
 * The Scan server's origin, or '' for the page's own origin. A shell uses the address
 * saved on the device, else the one this build names. A browser uses the build's, which
 * the public site leaves unset.
 */
export function apiBase(): string {
  if (androidMode() === 'local') return ''
  return configuredBase()
}

function configuredBase(): string {
  return (isNativeShell() ? savedServerAddress() : null) ?? BUILD_API_BASE
}

export type ScanMode = 'local' | 'hybrid' | 'server'
let preference: ScanMode | null | undefined

/** The mode is pinned until a fresh page opens. Changing it cannot reroute a photo in flight. */
export function androidMode(): ScanMode | null {
  if (!isAndroidShell() || !isShellBundlePage()) return null
  if (preference === undefined) {
    const saved = readStored(MODE_KEY)
    preference = saved === null || saved === 'server' || saved === 'hybrid' ? saved : 'local'
  }
  return preference ?? (configuredBase() ? 'server' : 'local')
}

export function saveAndroidMode(mode: ScanMode): boolean {
  // Settings is opened from Home, between walks. Make the preference durable before reloading.
  if (!androidMode() || !writeStored(MODE_KEY, mode) || readStored(MODE_KEY) !== mode) return false
  globalThis.location.reload()
  return true
}

/** Fired on `globalThis` after the saved server address changes, so a page can redraw what it read from the old one. */
export const SCAN_SERVER_CHANGE_EVENT = 'companion-scan-server-change'

/**
 * Saves `origin` (a parsed address) as this device's Scan server. A different server
 * also drops the session token and any sign-in in progress, which belong to the old
 * server and must never be sent to the new one. Returns false when storage is blocked.
 */
export function saveServerAddress(origin: string): boolean {
  const previous = savedServerAddress()
  if (!writeStored(SCAN_SERVER_KEY, origin)) return false
  if (previous !== origin) {
    forgetPlaceAccess()
    // Gone from web storage at once, and on a phone from its own store (src/shared/shell-session-store.ts). A session
    // is kept there with the server that issued it, so it never reaches the new one in the meantime either.
    void dropShellSession()
    writeStored(SHELL_SIGN_IN_PENDING_KEY, null)
  }
  const target = globalThis as unknown as { dispatchEvent?: (event: Event) => boolean }
  if (typeof target.dispatchEvent === 'function' && typeof Event === 'function') {
    target.dispatchEvent(new Event(SCAN_SERVER_CHANGE_EVENT))
  }
  return true
}

/** A server path such as `/projects` as a URL to request. */
export function apiUrl(path: string): string {
  return resolveApiUrl(apiBase(), path)
}

/**
 * A server path such as `/events` as a WebSocket URL, with no credential. A browser's socket carries the session
 * cookie. A socket cannot send a header, so a shell's needs a URL token: `signedWsUrl` in src/shared/url-token.ts.
 */
export function wsUrl(path: string): string {
  return resolveWsUrl(apiBase(), path, location)
}

/**
 * Whether a file at `url` has to be read with the page's own `fetch`: an address on the Scan server, in a native shell.
 * What loads an address by itself (an image, a link, a worker) sends no header, and the shell's sign-in is one, which
 * its fetch adds (src/shared/shell-sign-in.ts). The login of a Companion Hub in front of the server takes nothing else
 * (docs/operations/COMPANION_HUB.md). A browser's cookie goes along by itself.
 */
export function needsShellFetch(url: string): boolean {
  const server = isNativeShell() ? apiBase() : ''
  return server !== '' && url.startsWith(`${server}/`)
}

/** The `credentials` a request to `path` needs. Cookies cross to another origin only with `include`. */
export function resolveApiCredentials(base: string): RequestCredentials {
  return base ? 'include' : 'same-origin'
}

/** The `credentials` for a request made with `apiUrl()`. */
export function apiCredentials(): RequestCredentials {
  return resolveApiCredentials(apiBase())
}

/**
 * The editor page. A Scan server, and the public site, rewrite `/editor` to
 * viewer.html. A shell serves its bundle as plain files with no rewrite, and an
 * unknown path there falls back to the scanner, so a shell links the file itself.
 */
export function editorPath(search = ''): string {
  return `${isNativeShell() ? '/viewer.html' : '/editor'}${search}`
}

/**
 * The keys a shell keeps its Companion sign-in under: the session token (src/shared/shell-sign-in.ts keeps it, under
 * that name in the iOS Keychain or the Android app's Keystore store, and in localStorage in the desktop app:
 * src/shared/shell-session-store.ts), the PKCE verifier of a sign-in it started, and the one-time codes of the latest
 * sign-in returns it was handed. They are declared once, in the key registry (src/shared/storage-keys.ts), and
 * re-exported here for the modules that have always imported them from api-base.
 */
export { SHELL_SESSION_KEY, SHELL_SIGN_IN_CODES_KEY, SHELL_SIGN_IN_PENDING_KEY } from './storage-keys.ts'

/**
 * The shell's session token, or null outside a shell, before its sign-in, or, on a phone, before the page has read the
 * phone's store ({@link shellSessionReady}). It goes in the Authorization header and nowhere else: never in a URL (A-03).
 * Blocked storage reads as no token.
 *
 * It is the session the Scan server issued, when the person signed in there (src/shared/shell-sign-in.ts), else the
 * access token of a Companion Portal sign-in, which goes only to the Scan server the Portal named for it
 * (src/shared/portal-session.ts). A Portal sign-in that finds that server drops the server's own session, so whichever
 * sign-in came last is the one sent.
 */
export function shellSessionToken(): string | null {
  if (!isNativeShell()) return null
  const server = apiBase()
  return storedShellToken(server) ?? portalTokenFor(server)
}

/** The outbox may compare sessions, but must never serialize or return a bearer credential. */
export function captureSession() {
  const token = shellSessionToken()
  return { signed: !!token, current: () => token === shellSessionToken() }
}

/** Keep a multi-step Place operation on one server and one sign-in, even
 * across logout and re-login with the same credentials. Never serialize it. */
export function capturePlaceRequest(): () => boolean {
  const server = apiBase()
  const access = placeAccess(server, captureSession())
  return () => access.current() && server === apiBase()
}

/** Send an owner-checked page-queue entry without exposing a session to the queue.
 * A missing credential for a signed destination must leave the record pending. */
export function sendNativeQueueRequest(
  send: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  url: string, init: RequestInit, signed: boolean,
): Promise<Response> | null {
  const base = apiBase()
  if (!isNativeShell() || !base || appHasNoServer() || new URL(base).origin !== new URL(url).origin) return null
  const token = shellSessionToken()
  if (signed && !token) return null
  // The caller has just checked the server with this very token. It goes along where sign-in is disabled
  // too: a Companion Hub's login in front of the server lets nothing in without it. With no token the
  // header is empty, which keeps the native wrapper from adding a later account's.
  const headers = new Headers(init.headers)
  headers.set('Authorization', token ? 'Bearer ' + token : '')
  return send(url, { ...init, headers, credentials: 'omit', redirect: 'error' })
}

/** Limit replay to the active server and refuse even a same-scheme redirect. */
export async function sendWalkRequest(send: typeof fetch, url: URL, init: RequestInit): Promise<Response> {
  const base = apiBase() || globalThis.location?.origin
  if (!base || appHasNoServer() || staticScanSite() || new URL(base).origin !== url.origin ||
      !(url.pathname === '/upload-scan' || /^\/projects(?:\/[^/]+)?$/.test(url.pathname))) {
    return new Response(null, { status: 403 })
  }
  const headers = new Headers(init.headers)
  const token = shellSessionToken()
  if (token) headers.set('Authorization', 'Bearer ' + token)
  return send(url.href, { ...init, headers, credentials: isNativeShell() ? 'omit' : apiCredentials(), redirect: 'error' })
}

/** Bind an in-flight photo to the original server and shell sign-in. Keep
 * the credential here and send it only to this server's inference route. */
export function bindPhotoUpload(base: string, fetchFn: typeof fetch) {
  if (staticScanSite() || base !== apiBase()) return null
  const session = shellSessionToken()
  if (isNativeShell() && (!base || !session)) return null
  const current = () => !staticScanSite() && base === apiBase() && session === shellSessionToken()
  return {
    current,
    post(body: FormData, signal: AbortSignal) {
      if (!current() || signal.aborted) throw new Error('Photo request expired')
      return fetchFn(resolveApiUrl(base, '/infer'), {
        method: 'POST', body, signal, redirect: 'error', credentials: apiCredentials(),
        ...(session ? { headers: { Authorization: `Bearer ${session}` } } : {}),
      })
    },
  }
}

/**
 * Settles once the page has read the shell's sessions (a phone's store answers asynchronously) and renewed a Portal
 * access token for this server that runs out within the minute. Never rejects.
 */
export function shellSessionReady(): Promise<void> {
  if (!isNativeShell()) return Promise.resolve()
  const server = apiBase()
  return Promise.all([loadShellSession(server), portalSessionReady(server)]).then(() => undefined)
}

/**
 * `url` with `token` as its one `token` parameter. Unchanged without a token. A `token` the URL
 * already carries is replaced, not joined by a second one: the server reads the first `token` only,
 * so a second would never be read. The rest of the query and the fragment are kept as they were, and
 * a root-relative, absolute or WebSocket URL all work.
 */
export function withTokenParameter(url: string, token: string | null | undefined): string {
  if (!token) return url
  const hashAt = url.indexOf('#')
  const hash = hashAt >= 0 ? url.slice(hashAt) : ''
  const beforeHash = hashAt >= 0 ? url.slice(0, hashAt) : url
  const queryAt = beforeHash.indexOf('?')
  if (queryAt < 0) return `${beforeHash}?token=${encodeURIComponent(token)}${hash}`
  const kept = beforeHash.slice(queryAt + 1).split('&').filter((part) => part !== '' && part !== 'token' && !part.startsWith('token='))
  kept.push(`token=${encodeURIComponent(token)}`)
  return `${beforeHash.slice(0, queryAt)}?${kept.join('&')}${hash}`
}
