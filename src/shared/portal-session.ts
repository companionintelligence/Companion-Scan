/**
 * The Companion Portal sign-in a native shell holds: the tokens its device grant got
 * (src/shared/portal-device-sign-in.ts), where they are kept, when they are renewed and revoked, and the one Scan server
 * the access token is sent to.
 *
 * Where they are kept. In the iOS app in the Keychain, as the Scan server's own session is
 * (src/shared/shell-session-store.ts), through the ScanKeychain plugin, under PORTAL_SESSION_KEY. In the Android app
 * sealed with a key of the Android Keystore, through the app's ScanKeystore plugin
 * (mobile/android/app/src/main/java/com/companionintelligence/scan/ScanKeystorePlugin.java): only the refresh token and
 * what was found with it are sealed there. The access token is never written on Android: the plugin holds it, and when
 * it runs out, in memory for the app's run (hold and held), never the refresh token. A page opened later in that run
 * reads the sealed session and puts the held access token back in it, so it need not renew it, and the first page
 * after the app is opened again renews it at the Portal before it sends one. In the desktop app they are in
 * localStorage under PORTAL_SESSION_KEY. In both phone apps localStorage holds only a marker under that key
 * (`keychain`, `keystore`), so a page reads the store for a Portal sign-in only on a phone that has kept one.
 *
 * An Android build from before the Keystore store kept the whole sign-in in localStorage. The first page with the store
 * seals it, then puts the marker in its place; one the store refuses is not left there either, but revoked and dropped.
 * A sealed sign-in that can no longer be opened (the Keystore key is gone or unusable) is dropped by the plugin. Either
 * way the marker becomes `lost`, and the account screen asks the person to sign in again ({@link portalSessionLost};
 * tests/unit/node/portal_keystore.test.ts).
 *
 * A renewal the store refuses. The refresh token sent for it is spent, and the Portal ends the whole sign-in when one
 * is sent twice, so the page goes on with the new pair and no page may read the spent one again ({@link goOnUnkept}).
 * On Android the stale sealed value is removed, the marker becomes `held`, under which a page reads only what is held,
 * and the whole new session is held for the app's run: the one place a refresh token is held, and only until the next
 * keep seals it again. If the app ends before then, nothing is held, and the next run asks the person to sign in
 * again. In the iOS and desktop apps nothing outlives the page, so the copy kept before is removed with its marker: a
 * later page finds no sign-in rather than a spent one.
 *
 * Where the access token goes. Only to the Scan server the Portal listed for the appliance the token is addressed to
 * (`scan`, found at sign-in), and only while that is the server this device talks to (api-base.ts,
 * shellSessionToken). Never to an address typed in, which could be anyone's: a token addressed to the person's Hub
 * also opens their Memory there, for up to an hour (2026-12-04 sign-in plan, §8.5 and the "Never for a typed address"
 * rule of its client list).
 *
 * Renewal. The access token lasts an hour. In its last minute, the next request to that Scan server waits for a renewal
 * at the Portal (POST /api/auth/oauth2/token), one at a time: the Portal ends the whole sign-in when a refresh token is
 * used twice, or twice at once (CI-Portal docs/DEVICE_AUTHORIZATION.md, "Never send one refresh token twice"). A
 * renewal that gets no answer is not tried again for ten seconds. `invalid_grant` or `invalid_client` means the sign-in
 * has ended at the Portal, and it is dropped here too.
 *
 * Only the page that sent a renewal gets its answer, so Home and the editor go to another page of the app through
 * {@link leavePage}, which waits for it. An app that is closed in between still loses the new pair, and its sign-in with it.
 *
 * The renewal is a form, as the Portal documents it. The Portal looks for a token request's client in a form body
 * (CI-Portal createAuth.ts, buildTrustedClients), and its refresh grant knows a device app's client only when it is
 * found there, so the same request as JSON would be refused. The phone apps send it over native HTTP, where no CORS
 * applies. The desktop app sends it with fetch, and a form POST goes out without a preflight: until the Portal admits
 * the app's origin on that route (S5), the Portal spends the refresh token and the page cannot read the new one, so the
 * sign-in is lost. Without S5 the desktop app finds no server either (the app list needs it too), so the only renewal
 * it makes is Look again's.
 *
 * This module does not import api-base.ts, which imports it.
 */
import { formBody, portalTransport, type PortalReply, type PortalTransport } from './portal-http.ts'
import { inTime, keychain, type KeychainPlugin } from './shell-session-store.ts'
import { forgetPlaceAccess } from './place-access.ts'
import { PORTAL_SESSION_KEY } from './storage-keys.ts'

/** The one client id of every Scan app that is not a browser page (CI-Portal oidcClients.ts, a device app). */
export const PORTAL_CLIENT_ID = 'companion-unity-scan'
/** How long before the access token runs out it is renewed. The Unity apps use the same minute (PortalSignIn.cs). */
export const RENEW_MARGIN_MS = 60_000
/** How long after a renewal that got no answer the next one may be tried. */
export const RETRY_AFTER_FAILURE_MS = 10_000
/** How long a page being left waits for its renewal ({@link leavePage}). */
export const LEAVE_WAIT_MS = 5_000
/** The appliance audience the Portal puts in a token addressed to a Hub or a self-hosted server. */
export const DEVICE_AUDIENCE_PREFIX = 'urn:ci:device:'

/** What localStorage holds under PORTAL_SESSION_KEY on iOS, where the session itself is in the Keychain. */
const KEYCHAIN_MARKER = 'keychain'
/** What it holds on Android, where the refresh token is sealed by the ScanKeystore plugin. */
const KEYSTORE_MARKER = 'keystore'
/** What it holds on Android once a kept sign-in was lost, until the next sign-in or sign-out. No token is in it. */
const LOST_MARKER = 'lost'
/**
 * What it holds on Android while the sign-in is held for the app's run alone, after the store refused a renewal's new
 * pair ({@link goOnUnkept}): a page reads only what is held, never what is sealed, which may be a spent refresh token.
 */
const HELD_MARKER = 'held'

/**
 * The Android app's ScanKeystore plugin (ScanKeystorePlugin.java): the iOS plugin's get, set and remove, over a value
 * sealed with a Keystore key, and a value held in memory for the app's run.
 */
export interface KeystorePlugin extends KeychainPlugin {
  /** `lost`: a value was kept, and can no longer be opened, so the plugin deleted it. */
  get(options: { key: string }): Promise<{ value?: string; lost?: boolean }>
  /**
   * Holds `value` in memory until the app's process ends. Never written. set and remove drop what is held, so what is
   * held never outlives the sealed value it was held beside.
   */
  hold(options: { key: string; value: string }): Promise<void>
  held(options: { key: string }): Promise<{ value?: string }>
}

/** The ScanKeystore plugin, or null outside the Android app. */
export function keystore(): KeystorePlugin | null {
  const cap = (globalThis as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { ScanKeystore?: KeystorePlugin } }
  }).Capacitor
  if (cap?.isNativePlatform?.() !== true) return null
  return cap.Plugins?.ScanKeystore ?? null
}

/** A phone's native store for the sign-in, and the marker localStorage holds for it. */
interface NativeStore {
  plugin: KeychainPlugin
  marker: string
  /** Android's store: it keeps the session without its access token, and holds that token in memory. */
  keystore: KeystorePlugin | null
}

/**
 * What Android holds for the app's run beside the sealed session: its access token and when that runs out. Never the
 * refresh token, except in the whole session held after the store refused one ({@link goOnUnkept}).
 */
interface HeldAccess {
  accessToken: string
  expiresAt: number
}

/** A held access token, or null when `value` is not one. */
function parseHeldAccess(value: string | undefined): HeldAccess | null {
  if (!value) return null
  try {
    const held = JSON.parse(value) as Record<string, unknown> | null
    const accessToken = held?.['accessToken']
    const expiresAt = held?.['expiresAt']
    if (typeof accessToken !== 'string' || !accessToken) return null
    return typeof expiresAt === 'number' && Number.isFinite(expiresAt) ? { accessToken, expiresAt } : null
  } catch {
    return null
  }
}

/** The Keychain on iOS, the Keystore store on Android, or null (the desktop app, and pages outside an app). */
function nativeStore(): NativeStore | null {
  const ios = keychain()
  if (ios) return { plugin: ios, marker: KEYCHAIN_MARKER, keystore: null }
  const android = keystore()
  return android ? { plugin: android, marker: KEYSTORE_MARKER, keystore: android } : null
}

/** What `store` keeps of `session`: on Android, everything but the access token and when it runs out. */
function storedValue(session: PortalSession, store: NativeStore): string {
  if (!store.keystore) return JSON.stringify(session)
  const kept: Partial<PortalSession> = { ...session }
  delete kept.accessToken
  delete kept.expiresAt
  return JSON.stringify(kept)
}

export interface PortalSession {
  /** The Portal origin that issued the tokens: where they are renewed and revoked. */
  portal: string
  accessToken: string
  refreshToken: string
  /** When the access token runs out, in epoch milliseconds by this device's clock. */
  expiresAt: number
  /** The appliance the token is addressed to (`urn:ci:device:<id>`), or null when the person picked none. */
  device: string | null
  /**
   * The Scan server's origin the Portal listed for `device` and that answered: the only origin the token goes to. An
   * https origin, or in the desktop app its own computer's server at http://localhost ({@link isLocalHttpOrigin}).
   */
  scan: string | null
  /** Shown to the person, and sent nowhere: their name or email, the Scan server's device name, the Memory's. */
  account?: string
  scanName?: string
  memoryName?: string
  /**
   * What `scan` said to the token when it was found (portal-device-sign-in.ts, ScanCheck), so the account screen can
   * offer the server's own sign-in where the token is not taken yet.
   */
  scanCheck?: 'accepted' | 'open' | 'refused' | 'not-allowed'
}

const SCAN_CHECKS: ReadonlySet<string> = new Set(['accepted', 'open', 'refused', 'not-allowed'])

/** A token answer of the Portal: the device grant's, or a renewal's. */
export interface TokenPair {
  accessToken: string
  refreshToken: string
  /** Seconds the access token lasts. */
  expiresIn: number
}

/** What this page has read from one store, and the renewal it has on the wire. */
interface SessionState {
  /** The Keychain plugin or the localStorage object it was read from. Another one is another device (or another test). */
  source: object
  /** Settles once the session has been read. Never rejects. */
  ready: Promise<void>
  session: PortalSession | null
  renewing: Promise<RenewResult> | null
  /** No renewal before this time (epoch ms), after one that got no answer. */
  retryAt: number
  /** The sign-in this device kept was lost (Android): the person is asked to sign in again. */
  lost: boolean
  /** Android: `session` is held for this run alone and sealed nowhere, after the store refused it ({@link goOnUnkept}). */
  heldOnly: boolean
}

/** The source of a page with no web storage at all. */
const NO_STORAGE = {}

let state: SessionState | null = null

function readWeb(): string | null {
  try {
    return globalThis.localStorage?.getItem(PORTAL_SESSION_KEY) ?? null
  } catch {
    return null
  }
}

/** Returns false when the value was not written: storage is blocked, full, or absent. */
function writeWeb(value: string | null): boolean {
  try {
    const storage = globalThis.localStorage
    if (!storage) return false
    if (value === null) storage.removeItem(PORTAL_SESSION_KEY)
    else storage.setItem(PORTAL_SESSION_KEY, value)
    return true
  } catch {
    return false
  }
}

function webSource(): object {
  try {
    return globalThis.localStorage ?? NO_STORAGE
  } catch {
    return NO_STORAGE
  }
}

function isOrigin(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value
  } catch {
    return false
  }
}

/**
 * `http://localhost` or `http://localhost:<port>`, written as an origin: a Scan server on the desktop app's own computer,
 * which the Portal lists as reached on that machine alone (portal-device-sign-in.ts, usableFrom). It is the one plain
 * http address a Portal sign-in's server may have. No network is crossed to reach it, and the desktop app's content
 * security policy admits `http://localhost:*` (desktop/src-tauri/tauri.conf.json), not 127.0.0.1 or [::1]. api-base.ts
 * reads it back as the saved server in the desktop app alone; an address typed in is https.
 */
export function isLocalHttpOrigin(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'http:' && url.hostname === 'localhost' && url.origin === value
  } catch {
    return false
  }
}

const optionalText = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)

/**
 * A kept session, or null when the value is not one: a session missing a part is no session. With `accessToken: false`
 * it is the Android store's value, which has no access token: the session read has none (an empty one that has run out),
 * so it is renewed before a request carries one.
 */
export function parsePortalSession(value: string | null | undefined, { accessToken: withAccess = true }: { accessToken?: boolean } = {}): PortalSession | null {
  if (!value) return null
  let kept: Record<string, unknown>
  try {
    kept = JSON.parse(value) as Record<string, unknown>
  } catch {
    return null
  }
  if (typeof kept !== 'object' || kept === null) return null
  const { portal, refreshToken, device, scan } = kept
  // A value kept without its access token has none, whatever it holds.
  const accessToken = withAccess ? kept['accessToken'] : ''
  const expiresAt = withAccess ? kept['expiresAt'] : 0
  if (!isOrigin(portal)) return null
  if (typeof accessToken !== 'string' || (withAccess && !accessToken) || typeof refreshToken !== 'string' || !refreshToken) return null
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null
  const session: PortalSession = {
    portal,
    accessToken,
    refreshToken,
    expiresAt,
    device: typeof device === 'string' && device.startsWith(DEVICE_AUDIENCE_PREFIX) ? device : null,
    // The token goes to `scan` only while it is the server this device talks to (portalTokenFor), and only the desktop
    // app reads a local http server back as that (api-base.ts, savedServerAddress).
    scan: isOrigin(scan) || isLocalHttpOrigin(scan) ? scan : null,
  }
  const account = optionalText(kept['account'])
  const scanName = optionalText(kept['scanName'])
  const memoryName = optionalText(kept['memoryName'])
  if (account) session.account = account
  if (scanName) session.scanName = scanName
  if (memoryName) session.memoryName = memoryName
  const scanCheck = kept['scanCheck']
  if (session.scan && typeof scanCheck === 'string' && SCAN_CHECKS.has(scanCheck)) session.scanCheck = scanCheck as PortalSession['scanCheck']
  return session
}

/** This page's state for the store in use, read afresh when the store is another one. */
function current(): SessionState {
  const store = nativeStore()
  const source = store?.plugin ?? webSource()
  if (state?.source === source) return state
  const next: SessionState = { source, ready: Promise.resolve(), session: null, renewing: null, retryAt: 0, lost: false, heldOnly: false }
  state = next
  if (!store) {
    next.session = parsePortalSession(readWeb())
    return next
  }
  const kept = readWeb()
  if (kept === store.marker) next.ready = readStore(store, next)
  else if (store.keystore && kept === HELD_MARKER) next.ready = readStore(store, next, { sealed: false })
  else if (store.keystore && kept === LOST_MARKER) next.lost = true
  else if (store.keystore && kept) next.ready = moveIntoKeystore(store, kept, next)
  return next
}

/** Reads the phone's store. With `sealed: false` (the `held` marker, on Android) only what is held is read. */
async function readStore(store: NativeStore, into: SessionState, { sealed = true }: { sealed?: boolean } = {}): Promise<void> {
  try {
    let access: HeldAccess | null = null
    if (store.keystore) {
      const held = (await inTime(store.keystore.held({ key: PORTAL_SESSION_KEY })))?.value
      // A whole session is held only after the store refused it (goOnUnkept): the run's one copy, sealed nowhere.
      const whole = parsePortalSession(held)
      if (whole) {
        into.session = whole
        into.heldOnly = true
        // Said again in case goOnUnkept could not say it: no later page reads what is sealed in its place.
        if (sealed) writeWeb(HELD_MARKER)
        return
      }
      if (!sealed) {
        // The app ended before the session held for its run could be sealed again. What was sealed before it is spent:
        // it is never read, and goes.
        markLost(into)
        await inTime(store.plugin.remove({ key: PORTAL_SESSION_KEY })).catch(() => undefined)
        return
      }
      // Held since a page earlier in this run kept the session: its access token, put back in the session read below.
      access = parseHeldAccess(held)
    }
    const reply: { value?: string; lost?: boolean } | undefined = await inTime(store.plugin.get({ key: PORTAL_SESSION_KEY }))
    if (store.keystore && reply?.lost === true) {
      // The Keystore key is gone or can no longer be used, and the plugin deleted what it could not open.
      markLost(into)
      return
    }
    const session = parsePortalSession(reply?.value, { accessToken: !store.keystore })
    if (session && access) {
      session.accessToken = access.accessToken
      session.expiresAt = access.expiresAt
    }
    into.session = session
  } catch {
    // A store that cannot be read holds no sign-in for this page. The person can sign in again.
  }
}

/** The person is asked to sign in again: the marker says so on the pages after this one too, with no token in it. */
function markLost(into: SessionState): void {
  into.session = null
  into.lost = true
  into.heldOnly = false
  writeWeb(LOST_MARKER)
}

/**
 * Moves the whole sign-in an Android build before the Keystore store kept in localStorage: sealed, then its marker put
 * in place of the plain value, once. One the store refuses is not left in plain storage: it is revoked at the Portal,
 * and the person signs in again. A value that is no sign-in is dropped.
 */
async function moveIntoKeystore(store: NativeStore, plain: string, into: SessionState): Promise<void> {
  const session = parsePortalSession(plain)
  if (!session) {
    writeWeb(null)
    return
  }
  try {
    await inTime(store.plugin.set({ key: PORTAL_SESSION_KEY, value: storedValue(session, store) }))
  } catch {
    markLost(into)
    void revokeRefreshToken(session.portal, session.refreshToken)
    return
  }
  // Sealed first, so the plain value is gone only once its copy is kept: a page stopped in between moves it again.
  writeWeb(store.marker)
  into.session = session
  await holdAccess(store, session)
}

/**
 * On Android, holds the access token and when it runs out for the app's run, beside the session just sealed: never the
 * refresh token, which only the sealed store keeps. Not holding it costs a renewal on the next page, no more. A session
 * with no access token (read from the sealed store, not renewed yet) has nothing to hold.
 */
async function holdAccess(store: NativeStore, session: PortalSession): Promise<void> {
  if (!store.keystore || !session.accessToken) return
  const access: HeldAccess = { accessToken: session.accessToken, expiresAt: session.expiresAt }
  await inTime(store.keystore.hold({ key: PORTAL_SESSION_KEY, value: JSON.stringify(access) })).catch(() => undefined)
}

/**
 * After a keep the store refused, when what it kept before no longer stands for the session this page goes on with
 * (`session`): a renewal's, whose refresh token was spent for it, or one held for the run alone, which set dropped. A
 * spent refresh token sent again ends the whole sign-in at the Portal, so no later page may read one.
 *
 * On Android, pages after this one read only what is held (the `held` marker), the stale sealed value is removed, and
 * the whole session is held for the app's run, its refresh token with it: a later page of the run goes on with it, and
 * the next keep seals it again. In the iOS and desktop apps nothing outlives the page: the marker and the stale copy go,
 * and a later page finds no sign-in rather than a spent one.
 */
async function goOnUnkept(known: SessionState, session: PortalSession): Promise<void> {
  const store = nativeStore()
  if (store?.keystore) {
    known.heldOnly = true
    writeWeb(HELD_MARKER)
    // remove drops what is held too, so it comes first.
    await inTime(store.plugin.remove({ key: PORTAL_SESSION_KEY })).catch(() => undefined)
    await inTime(store.keystore.hold({ key: PORTAL_SESSION_KEY, value: JSON.stringify(session) })).catch(() => undefined)
    return
  }
  writeWeb(null)
  if (store) await inTime(store.plugin.remove({ key: PORTAL_SESSION_KEY })).catch(() => undefined)
}

/** The Portal sign-in this device holds, or null: none, or, on iOS, the Keychain not read yet ({@link loadPortalSession}). */
export function portalSession(): PortalSession | null {
  return current().session
}

/** Settles once the page has read the Portal sign-in: at once outside the phone apps. Never rejects. */
export function loadPortalSession(): Promise<void> {
  return current().ready
}

/**
 * Whether the Portal sign-in this device kept was lost, so the person is to sign in again: the Android Keystore key that
 * sealed it is gone or unusable, an older build's plain copy could not be sealed, or the app ended while the sign-in
 * was held for its run alone ({@link goOnUnkept}). True until the next sign-in or sign-out. Read it after
 * {@link loadPortalSession}.
 */
export function portalSessionLost(): boolean {
  return current().lost
}

/**
 * Keeps `session` on this device. False when it was not kept (a Keychain or a storage that refused it), and then this
 * page does not hold it either: a sign-in has finished only once its tokens are kept.
 */
export async function keepPortalSession(session: PortalSession): Promise<boolean> {
  const known = current()
  await known.ready
  return keep(known, session, false)
}

/**
 * keepPortalSession, and a renewal's keep (`renewal`): the page holds the new pair already, and the refresh token it
 * replaces is spent, so a store that refuses it must not leave the spent one for a later page ({@link goOnUnkept}).
 */
async function keep(known: SessionState, session: PortalSession, renewal: boolean): Promise<boolean> {
  const store = nativeStore()
  let kept: boolean
  if (store) {
    // The marker first: a stored item no later page knows to read would be a sign-in nobody can use or sign out.
    kept = writeWeb(store.marker)
      && await inTime(store.plugin.set({ key: PORTAL_SESSION_KEY, value: storedValue(session, store) })).then(() => true, () => false)
  } else {
    kept = writeWeb(JSON.stringify(session))
  }
  if (!kept) {
    if (!known.session) {
      if (store) writeWeb(known.lost ? LOST_MARKER : null)
    } else if (renewal || known.heldOnly) {
      await goOnUnkept(known, known.session)
    }
    return false
  }
  if (store) await holdAccess(store, session)
  if (!renewal && known.session?.refreshToken !== session.refreshToken) forgetPlaceAccess()
  known.session = session
  known.lost = false
  known.heldOnly = false
  return true
}

/**
 * Forgets the Portal sign-in on this device. With `refreshToken`, only while that is still the one kept, so the end of
 * an old sign-in never erases a newer one.
 */
export async function dropPortalSession(refreshToken?: string): Promise<void> {
  const known = current()
  await known.ready
  if (refreshToken !== undefined && known.session?.refreshToken !== refreshToken) return
  const store = nativeStore()
  const marker = readWeb()
  const inStore = store !== null && (known.session !== null || marker === store.marker || (store.keystore !== null && marker === HELD_MARKER))
  known.session = null
  known.lost = false
  known.heldOnly = false
  writeWeb(null)
  // The Android plugin drops what it holds in memory with what it sealed.
  if (store && inStore) await inTime(store.plugin.remove({ key: PORTAL_SESSION_KEY })).catch(() => undefined)
}

/**
 * The access token for a request to `server`, or null: no Portal sign-in, one for another server, or a token that has
 * run out. `server` is an origin, the one this device talks to.
 */
export function portalTokenFor(server: string, now: number = Date.now()): string | null {
  const session = portalSession()
  if (!server || !session || session.scan !== server || session.expiresAt <= now) return null
  return session.accessToken
}

/** The `error` of an OAuth error answer, or null. */
export function oauthError(body: unknown): string | null {
  const error = (body as { error?: unknown } | null)?.error
  return typeof error === 'string' ? error : null
}

/** The tokens in a 200 token answer, or null when it is not one this app can use. */
export function readTokenReply(reply: PortalReply): TokenPair | null {
  if (reply.status !== 200) return null
  const body = reply.body as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; token_type?: unknown } | null
  if (typeof body?.access_token !== 'string' || !body.access_token) return null
  // Every device grant gets a refresh token (DEVICE_AUTHORIZATION.md §4). Without one the sign-in could not be renewed.
  if (typeof body.refresh_token !== 'string' || !body.refresh_token) return null
  if (body.token_type !== undefined && String(body.token_type).toLowerCase() !== 'bearer') return null
  const expiresIn = typeof body.expires_in === 'number' && body.expires_in > 0 ? Math.min(body.expires_in, 86_400) : 3_600
  return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresIn }
}

function base64urlText(part: string): string {
  const padded = part.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((part.length + 3) % 4)
  const raw = atob(padded)
  return new TextDecoder().decode(Uint8Array.from(raw, (char) => char.charCodeAt(0)))
}

/**
 * What the access token says about itself: its audiences, and the person's name and email. Read without checking its
 * signature, which is the Scan server's and the Memory's to check: this only decides where to look for the person's
 * servers and what to call them on screen.
 */
export function readTokenClaims(token: string): { audiences: string[]; name?: string; email?: string } | null {
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const claims = JSON.parse(base64urlText(payload)) as { aud?: unknown; name?: unknown; email?: unknown }
    const aud = claims.aud
    const audiences = typeof aud === 'string' ? [aud] : Array.isArray(aud) ? aud.filter((item): item is string => typeof item === 'string') : []
    const result: { audiences: string[]; name?: string; email?: string } = { audiences }
    const name = optionalText(claims.name)
    const email = optionalText(claims.email)
    if (name) result.name = name
    if (email) result.email = email
    return result
  } catch {
    return null
  }
}

/** The appliance a token is addressed to (`urn:ci:device:<id>`), or null when it names none. */
export function deviceAudience(token: string): string | null {
  return readTokenClaims(token)?.audiences.find((aud) => aud.startsWith(DEVICE_AUDIENCE_PREFIX)) ?? null
}

/** How a renewal ended: new tokens kept, the sign-in ended at the Portal, no answer about it, or nothing to renew. */
export type RenewResult = 'renewed' | 'ended' | 'failed' | 'none'

export interface RenewOptions {
  transport?: PortalTransport
  now?: () => number
}

/** Renews the access token now, or joins the renewal already on the wire. Never rejects. */
export function renewPortalSession(options: RenewOptions = {}): Promise<RenewResult> {
  const known = current()
  if (known.renewing) return known.renewing
  const renewing = renew(known, options).catch((): RenewResult => 'failed').finally(() => {
    if (known.renewing === renewing) known.renewing = null
  })
  known.renewing = renewing
  return renewing
}

async function renew(known: SessionState, options: RenewOptions): Promise<RenewResult> {
  const now = options.now ?? Date.now
  await known.ready
  const session = known.session
  if (!session) return 'none'
  const transport = options.transport ?? portalTransport()
  let reply: PortalReply
  try {
    reply = await transport({
      url: `${session.portal}/api/auth/oauth2/token`,
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: formBody({ grant_type: 'refresh_token', refresh_token: session.refreshToken, client_id: PORTAL_CLIENT_ID }),
    })
  } catch {
    known.retryAt = now() + RETRY_AFTER_FAILURE_MS
    return 'failed'
  }
  const tokens = readTokenReply(reply)
  if (tokens) {
    if (known.session?.refreshToken !== session.refreshToken) {
      // Signed out, or signed in afresh, while this was on the wire: these tokens belong to nobody now.
      void revokeRefreshToken(session.portal, tokens.refreshToken, transport)
      return 'none'
    }
    const device = deviceAudience(tokens.accessToken) ?? session.device
    const next: PortalSession = {
      ...session,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: now() + tokens.expiresIn * 1000,
      device,
      // A token addressed elsewhere than the one the server was found for is not sent to that server.
      scan: device === session.device ? session.scan : null,
    }
    if (!next.scan) delete next.scanCheck
    // The refresh token just sent is spent, so this page holds the new pair even if the store refuses it, and keep sees
    // that no later page reads the spent one.
    known.session = next
    await keep(known, next, true)
    known.retryAt = 0
    return 'renewed'
  }
  const error = oauthError(reply.body)
  if ((reply.status === 400 || reply.status === 401) && (error === 'invalid_grant' || error === 'invalid_client')) {
    await dropPortalSession(session.refreshToken)
    return 'ended'
  }
  known.retryAt = now() + RETRY_AFTER_FAILURE_MS
  return 'failed'
}

/**
 * Leaves this page with `go`: at once, or, with a renewal on the wire, once its new pair is kept, so the next page doesn't
 * send the refresh token this one has spent. Waits LEAVE_WAIT_MS at most.
 */
export function leavePage(go: () => void): void {
  const renewing = state?.renewing
  if (!renewing) {
    go()
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, LEAVE_WAIT_MS) })
  void Promise.race([renewing, late]).then(() => {
    clearTimeout(timer)
    go()
  })
}

/**
 * Settles once the Portal sign-in has been read and, when its token is the one requests to `server` carry and it runs
 * out within a minute, renewed. Never rejects: a request goes on with what the page holds.
 */
export async function portalSessionReady(server: string, options: RenewOptions = {}): Promise<void> {
  try {
    const known = current()
    await known.ready
    const session = known.session
    const now = (options.now ?? Date.now)()
    if (!server || !session || session.scan !== server) return
    if (session.expiresAt - now > RENEW_MARGIN_MS || now < known.retryAt) return
    await renewPortalSession(options)
  } catch {
    // Nothing here may stop a request.
  }
}

/**
 * Asks the Portal to revoke `refreshToken` (RFC 7009), which ends its sign-in there. True when the Portal said so (200),
 * false when it could not be told. Never rejects.
 */
export async function revokeRefreshToken(portal: string, refreshToken: string, transport: PortalTransport = portalTransport()): Promise<boolean> {
  try {
    const reply = await transport({
      url: `${portal}/api/auth/oauth2/revoke`,
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody({ token: refreshToken, token_type_hint: 'refresh_token', client_id: PORTAL_CLIENT_ID }),
    })
    return reply.status === 200
  } catch {
    return false
  }
}

/**
 * Signs this device out of the Portal: revokes the refresh token there, then forgets the sign-in here whatever the
 * Portal answered. An access token already handed out lasts until it runs out, at most an hour. Returns whether the
 * Portal confirmed it, or null when there was no Portal sign-in. Never rejects.
 */
export async function revokePortalSession(options: { transport?: PortalTransport } = {}): Promise<boolean | null> {
  const known = current()
  await known.ready
  // A renewal on the wire is let finish first, so the token revoked is the live one, not the one it is replacing.
  if (known.renewing) await known.renewing
  const session = known.session
  if (!session) return null
  const told = await revokeRefreshToken(session.portal, session.refreshToken, options.transport)
  await dropPortalSession()
  return told
}
