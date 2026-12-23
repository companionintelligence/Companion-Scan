/**
 * device_sign_in.ts — sign in with a code, for apps that cannot finish a browser redirect themselves: the
 * companion-unity apps on a Quest 3, an XREAL Aura or a phone, where a sign-in that leaves the app for a
 * browser and comes back through a URL scheme is awkward or impossible.
 *
 * The shape is OAuth 2.0's Device Authorization Grant (RFC 8628):
 *   1. The device asks for a code (POST /authenticate/device/code) and shows it, with a QR of the approval page.
 *   2. The person opens that page on a phone or laptop, signs in with their Companion Account the usual way
 *      (portal_auth.ts, GET /authenticate/oidc), checks the code matches the one on the device, and approves.
 *   3. The device polls (POST /authenticate/device/token) and gets the same signed session token a shell
 *      sign-in gets from POST /authenticate/shell/exchange, to send as `Authorization: Bearer`. The token carries an
 *      id of its own, never the approving browser's, so the device signing out (POST /authenticate/logout with it as
 *      Bearer) ends that device's session alone (session_revocations.ts).
 * Because it is the standard grant, the same client can sign in at the Companion Account provider instead: CI-Portal's
 * own device grant hands back an access token this server's data routes take as Bearer (portal_auth.ts, Portal device
 * tokens) once the server knows its appliance (HUB_DEVICE_ID on a Companion Hub, else PORTAL_APPLIANCE_AUDIENCE, or the
 * server's pairing with the Companion Account, portal_pairing.ts). This grant stays for a server that does not.
 *
 * Routes (registered by registerPortalAuth, so only while PORTAL_OIDC_ENABLED=1; /authenticate/* is never behind
 * the session guard in main.ts):
 *   POST /authenticate/device/code   → { device_code, user_code, verification_uri, verification_uri_complete,
 *                                        expires_in, interval }
 *   POST /authenticate/device/token  → { access_token, token_type, expires_in, email, name }, or an RFC 8628 error
 *   GET  /authenticate/device        → the approval page; sends a browser without a session to sign in first
 *   POST /authenticate/device        → approve or deny, from that page
 *
 * The limits are tight on purpose. A code lives five minutes, long enough to reach for a phone and short enough
 * that a photographed QR goes stale. A user code is 8 letters from a 22-letter alphabet with no digits and no I,
 * L, O or U, so it reads aloud and across a room without 0/O or 1/I mix-ups. The device must poll no faster than
 * the interval; each early poll adds 5 seconds to it (`slow_down`), and the third burns the code. The device code
 * is a bearer credential, so only its SHA-256 is kept, in memory: a restart sends a waiting device back for a new
 * code, as it does a shell sign-in.
 *
 * Approving is a consent step, not a formality (RFC 8628 §5.4, remote phishing: someone starts a sign-in on their
 * own device and sends you the link). The page names the app, shows what the device says it is (labelled as its own
 * claim), the address the request came from and the code, and connects nothing until both boxes are ticked: the
 * code is on a device I have with me, and I started this sign-in.
 *
 * That address is the client's (DeviceSignInDeps.clientAddress): the connection's own, or behind a proxy this server
 * trusts, such as Vite on this machine, the address that proxy says it forwarded for (server/forwarded.ts). A client that
 * reaches this port directly cannot name another one. Every per-address budget below counts it by budgetKey
 * (server/public_gate.ts), so an IPv6 client is counted by its /64, which one host can send from all of.
 */
import type { Context, Hono } from 'hono'
import type { SessionClaims } from './portal_auth.ts'
import { readTextCapped } from './wp-a-body.ts'
import { budgetKey } from './public_gate.ts'
import { HitLimiter } from './wp-a-client-logs.ts'

// ── Parameters ────────────────────────────────────────────────────────────────

export const DEVICE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code'
/** How long a code waits for someone to approve it. */
export const DEVICE_CODE_TTL_MS = 5 * 60_000
/** The wait a device starts with between polls. */
export const POLL_INTERVAL_MS = 5_000
/** What each `slow_down` adds to the wait (RFC 8628 §3.5: "MUST increase its polling interval by 5 seconds"). */
export const SLOW_DOWN_STEP_MS = 5_000
/** The early poll that burns the code instead of slowing it down. A client that ignores the interval this often is
 * being driven, and what is being driven is a guess at a device code. */
export const MAX_SLOW_DOWNS = 3
/** A–Z without I, L, O and U. No digits, so no 0/O or 1/I confusion on a headset across a room. */
export const USER_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ'
export const USER_CODE_LENGTH = 8
/** Codes waiting at once. A household has a handful of devices; past this, a new code waits for old ones to expire. */
export const MAX_PENDING_CODES = 32
/**
 * The apps that may ask for a code, and the name the approval page gives each. Fixed constants, like the shell return
 * URLs in portal_auth.ts. An app id is not a secret, so any caller can claim one; the list keeps the page's words
 * true for the apps that exist and refuses ids nobody uses.
 */
export const DEVICE_CLIENTS: Readonly<Record<string, string>> = {
  'companion-unity-scan': 'Companion Scan',
  'companion-unity-compass': 'Companion Compass (Unity app)',
  'companion-unity-avatar': 'Companion Avatar (Unity app)',
}

const DEVICE_CODE_BYTES = 32
/** A device code as it is handed out: 32 random bytes, base64url, 43 characters. */
const DEVICE_CODE_SHAPE = /^[A-Za-z0-9_-]{43}$/
/** What the device says about itself is cut to this many characters before anyone sees it. */
const DEVICE_TEXT_MAX = 64
const MAX_BODY_BYTES = 4096
/**
 * New codes per client address over a code's lifetime: a quarter of MAX_PENDING_CODES, so one address holds at most that
 * many of the codes waiting and cannot turn every other device away. Charged on every request: there is no live
 * credential to exempt.
 */
export const CODE_REQUESTS_PER_WINDOW = MAX_PENDING_CODES / 4
const CODE_REQUEST_WINDOW_MS = DEVICE_CODE_TTL_MS
/** Polls that name no live code, per address. A real poll names a live code and is never charged (see the handler). */
const UNKNOWN_POLLS_PER_WINDOW = 60
const UNKNOWN_POLL_WINDOW_MS = 60_000
/** Approval page loads and posts, per address. */
const PAGE_REQUESTS_PER_WINDOW = 60
const PAGE_WINDOW_MS = 5 * 60_000

// ── Codes ─────────────────────────────────────────────────────────────────────

/**
 * A user code, by rejection sampling: 256 is not a multiple of 22, so `byte % 22` would make the first fourteen
 * letters slightly likelier than the rest. Bytes at or above the largest multiple of 22 are skipped instead.
 * Returned without the hyphen; formatUserCode adds it for display.
 */
export function generateUserCode(): string {
  const n = USER_CODE_ALPHABET.length
  const limit = 256 - (256 % n)
  let code = ''
  while (code.length < USER_CODE_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      if (byte < limit && code.length < USER_CODE_LENGTH) code += USER_CODE_ALPHABET[byte % n]
    }
  }
  return code
}

/** `WDJBMJHT` as `WDJB-MJHT`, the way the device and the page both show it. */
export function formatUserCode(code: string): string {
  return code.length === USER_CODE_LENGTH ? `${code.slice(0, 4)}-${code.slice(4)}` : code
}

/**
 * What someone typed, folded to the stored form: upper case, and anything outside the alphabet dropped (the hyphen,
 * spaces, a mistyped O). A wrong letter then reads as "that code isn't valid", never as a form error.
 */
export function normalizeUserCode(input: string): string {
  let code = ''
  for (const ch of input.toUpperCase()) if (USER_CODE_ALPHABET.includes(ch)) code += ch
  return code
}

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** A device code: 32 random bytes, base64url. The device holds it; this server keeps only its hash. */
export function generateDeviceCode(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(DEVICE_CODE_BYTES)))
}

/**
 * SHA-256 of a device code, as hex: the only form this server keeps. No salt or stretching is needed, because the
 * input is 32 random bytes; there is no dictionary to run against it.
 */
export async function hashDeviceCode(deviceCode: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(deviceCode))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * What a device says about itself (its name, its platform), made safe to show beside a security question: control,
 * zero-width and direction-override characters become spaces, runs of space collapse, and it is cut to 64 characters
 * (whole code points, so a cut never splits one). It is still the device's own claim, and the page says so.
 */
/** Control, zero-width, line-separator and direction-override code points: invisible, or able to reorder the text. */
function isInvisible(codePoint: number): boolean {
  return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f) ||
    (codePoint >= 0x200b && codePoint <= 0x200f) || (codePoint >= 0x2028 && codePoint <= 0x202e) ||
    (codePoint >= 0x2060 && codePoint <= 0x2069) || codePoint === 0xfeff
}

export function cleanDeviceText(value: unknown): string {
  if (typeof value !== 'string') return ''
  let flat = ''
  for (const ch of value) flat += isInvisible(ch.codePointAt(0) ?? 0) ? ' ' : ch
  flat = flat.replace(/\s+/g, ' ').trim()
  return Array.from(flat).slice(0, DEVICE_TEXT_MAX).join('').trim()
}

// ── Pending sign-ins ──────────────────────────────────────────────────────────

type GrantStatus = 'pending' | 'approved' | 'denied'

interface Grant {
  /** SHA-256 of the device code. */
  hash: string
  userCode: string
  clientId: string
  deviceName: string
  devicePlatform: string
  /** The client address the code request came from (DeviceSignInDeps.clientAddress). */
  requestAddress: string
  issuedAt: number
  expiresAt: number
  status: GrantStatus
  /** Who approved it, once approved. The token is signed from these at the poll that collects it. */
  claims: SessionClaims | null
  /** The current required wait between polls. Grows by SLOW_DOWN_STEP_MS on each `slow_down`. */
  intervalMs: number
  /** When the last accepted poll arrived; null before the first. An early poll does not move it. */
  lastPollAt: number | null
  slowDowns: number
}

/** The sign-ins waiting for someone, by device-code hash and by user code. In memory on purpose (see the header). */
class PendingGrants {
  private readonly byHash = new Map<string, Grant>()
  private readonly byCode = new Map<string, Grant>()

  /** Sign-ins still inside their five minutes. Only these count against MAX_PENDING_CODES. */
  liveCount(now: number): number {
    let live = 0
    for (const grant of this.byHash.values()) if (grant.expiresAt > now) live++
    return live
  }

  add(grant: Grant): void {
    this.byHash.set(grant.hash, grant)
    this.byCode.set(grant.userCode, grant)
  }

  delete(grant: Grant): void {
    this.byHash.delete(grant.hash)
    this.byCode.delete(grant.userCode)
  }

  withHash(hash: string): Grant | undefined {
    return this.byHash.get(hash)
  }

  withUserCode(code: string): Grant | undefined {
    return this.byCode.get(code)
  }

  /**
   * Forgets sign-ins five minutes after they expired, approved or not. Until then an expired one stays, so a device
   * that polls late hears "expired" rather than "unknown"; nothing else treats it as live (every reader checks
   * expiresAt). New codes are only made while fewer than MAX_PENDING_CODES are live, so at most twice that are kept.
   */
  sweep(now: number): void {
    for (const grant of [...this.byHash.values()]) if (grant.expiresAt + DEVICE_CODE_TTL_MS <= now) this.delete(grant)
  }
}

// ── Wiring ────────────────────────────────────────────────────────────────────

export interface DeviceSignInDeps {
  /** This server's public origin for the request, the one the OIDC redirect URI uses (portal_auth.ts resolveBaseUrl). */
  baseUrl: (c: Context) => string
  /**
   * The client's address: the address the approval page names, and through budgetKey (public_gate.ts) the budgets' key.
   * The connection's own, or from a proxy this server trusts, the one it forwarded for (forwarded.ts
   * ForwardedView.clientAddress).
   */
  clientAddress: (c: Context) => string
  /**
   * The browser's own Companion session, read from the session cookie only and only for an allowlisted account.
   * Never a Bearer header or a `?token=`: the approval page is a browser page, and a link must not carry a session
   * into it.
   */
  webSession: (c: Context) => Promise<SessionClaims | null>
  /** Signs the session token the device collects, exactly as a shell sign-in's is signed. */
  issueToken: (claims: SessionClaims) => Promise<string>
  /** How long that token lasts, in seconds (PortalAuthConfig.sessionTtlSec). */
  sessionTtlSec: number
  /** Keys the approval form's anti-forgery token. */
  secret: string
  /** The clock. Tests pass their own. */
  now?: () => number
}

/** The token response and every error from the device routes: never cached, by a browser or a proxy. */
function noStore(c: Context): void {
  c.header('Cache-Control', 'no-store')
  c.header('Pragma', 'no-cache')
}

/** An RFC 6749 §5.2 error, the shape RFC 8628 §3.5 uses for every poll answer but success. */
function oauthError(c: Context, error: string, description?: string, status: 400 | 413 | 429 | 503 = 400) {
  return c.json(description ? { error, error_description: description } : { error }, status)
}

/**
 * A JSON or form-encoded body as string fields, or null when it is over the cap. Anything unreadable is empty. The pairing
 * page reads its form with it too (portal_pairing.ts).
 */
export async function readParams(c: Context): Promise<Record<string, string> | null> {
  const raw = await readTextCapped(c.req.raw, MAX_BODY_BYTES).catch(() => '')
  if (raw === null) return null
  const params: Record<string, string> = {}
  if ((c.req.header('content-type') ?? '').includes('application/x-www-form-urlencoded')) {
    for (const [key, value] of new URLSearchParams(raw)) params[key] = value
    return params
  }
  try {
    const body: unknown = JSON.parse(raw)
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      for (const [key, value] of Object.entries(body)) if (typeof value === 'string') params[key] = value
    }
  } catch { /* not JSON: an empty body, refused by the handler like any body that names nothing */ }
  return params
}

function isDeviceClient(clientId: string): boolean {
  return Object.hasOwn(DEVICE_CLIENTS, clientId)
}

async function hmac(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  )
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text))))
}

/** Equal length and equal characters, with no early exit on the first difference. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * The approval form's anti-forgery token: bound to the signed-in account and to this one sign-in, so a form made
 * for one code or one account approves nothing else. The session cookie is SameSite=Lax, which already keeps it off
 * a cross-site post; this is the second lock.
 */
function formToken(secret: string, session: SessionClaims, grant: Grant): Promise<string> {
  return hmac(secret, `device-approve|${session.sub}|${grant.userCode}|${grant.issuedAt}`)
}

/**
 * True when the browser says the approval post came from another site. Fetch Metadata first, which current browsers
 * send; then Origin. A post with neither is let through to the token and cookie checks, which still hold. The pairing
 * page's post is checked the same way (portal_pairing.ts).
 */
export function crossSitePost(c: Context, baseUrl: string): boolean {
  const site = c.req.header('sec-fetch-site')
  if (site) return site !== 'same-origin'
  const origin = c.req.header('origin')
  if (!origin || origin === 'null') return false
  try {
    return origin !== new URL(baseUrl).origin
  } catch {
    return true
  }
}

export function registerDeviceSignIn(app: Hono, deps: DeviceSignInDeps): void {
  const clock = deps.now ?? Date.now
  const grants = new PendingGrants()
  const codeLimiter = new HitLimiter(CODE_REQUESTS_PER_WINDOW, CODE_REQUEST_WINDOW_MS)
  const unknownPollLimiter = new HitLimiter(UNKNOWN_POLLS_PER_WINDOW, UNKNOWN_POLL_WINDOW_MS)
  const pageLimiter = new HitLimiter(PAGE_REQUESTS_PER_WINDOW, PAGE_WINDOW_MS)

  // 1. A device asks for a code. Open before sign-in, like every /authenticate route, so it is bounded twice: per
  //    address, and in the number of codes waiting at once.
  app.post('/authenticate/device/code', async (c) => {
    noStore(c)
    const now = clock()
    if (!codeLimiter.allow(budgetKey(deps.clientAddress(c)), now)) {
      c.header('Retry-After', String(CODE_REQUEST_WINDOW_MS / 1000))
      return oauthError(c, 'temporarily_unavailable', 'Too many sign-in codes asked for. Wait a few minutes.', 429)
    }
    const params = await readParams(c)
    if (params === null) return oauthError(c, 'invalid_request', 'The request is too large.', 413)
    const clientId = params['client_id'] ?? ''
    if (!isDeviceClient(clientId)) return oauthError(c, 'invalid_client', 'This app cannot sign in with a code.')
    grants.sweep(now)
    if (grants.liveCount(now) >= MAX_PENDING_CODES) {
      c.header('Retry-After', '60')
      return oauthError(c, 'temporarily_unavailable', 'Too many sign-ins are waiting. Try again in a minute.', 503)
    }
    const deviceCode = generateDeviceCode()
    let userCode = generateUserCode()
    // 35.7 bits against at most MAX_PENDING_CODES live codes: a clash is all but impossible, and a fresh draw fixes it.
    while (grants.withUserCode(userCode)) userCode = generateUserCode()
    grants.add({
      hash: await hashDeviceCode(deviceCode),
      userCode,
      clientId,
      deviceName: cleanDeviceText(params['device_name']),
      devicePlatform: cleanDeviceText(params['device_platform']),
      requestAddress: deps.clientAddress(c),
      issuedAt: now,
      expiresAt: now + DEVICE_CODE_TTL_MS,
      status: 'pending',
      claims: null,
      intervalMs: POLL_INTERVAL_MS,
      lastPollAt: null,
      slowDowns: 0,
    })
    const verificationUri = `${deps.baseUrl(c)}/authenticate/device`
    return c.json({
      device_code: deviceCode,
      user_code: userCode,
      verification_uri: verificationUri,
      verification_uri_complete: `${verificationUri}?user_code=${userCode}`,
      expires_in: DEVICE_CODE_TTL_MS / 1000,
      interval: POLL_INTERVAL_MS / 1000,
    })
  })

  // 2. The device polls. A poll that names a live code is the sign-in itself and is never charged to the address
  //    budget (a household's devices may share one address behind a router or a proxy); its control is the
  //    slow_down ladder. A poll that names no live code is junk, and is charged.
  app.post('/authenticate/device/token', async (c) => {
    noStore(c)
    const now = clock()
    const params = await readParams(c)
    if (params === null) return oauthError(c, 'invalid_request', 'The request is too large.', 413)
    if (params['grant_type'] !== DEVICE_GRANT_TYPE) return oauthError(c, 'unsupported_grant_type')
    const deviceCode = params['device_code'] ?? ''
    const grant = DEVICE_CODE_SHAPE.test(deviceCode) ? grants.withHash(await hashDeviceCode(deviceCode)) : undefined
    if (!grant) {
      if (!unknownPollLimiter.allow(budgetKey(deps.clientAddress(c)), now)) {
        c.header('Retry-After', String(UNKNOWN_POLL_WINDOW_MS / 1000))
        return oauthError(c, 'slow_down', 'Too many sign-in attempts. Wait a minute and start again.', 429)
      }
      return oauthError(c, 'invalid_grant', 'Unknown or used code. Start again.')
    }
    // Checked before the sweep, so a device that comes back late hears "expired", not "unknown".
    if (grant.expiresAt <= now) {
      grants.delete(grant)
      return oauthError(c, 'expired_token', 'The code expired. Start again.')
    }
    grants.sweep(now)
    if (params['client_id'] !== grant.clientId) return oauthError(c, 'invalid_grant', 'This code belongs to another app.')
    if (grant.lastPollAt !== null && now - grant.lastPollAt < grant.intervalMs) {
      grant.slowDowns += 1
      if (grant.slowDowns >= MAX_SLOW_DOWNS) {
        grants.delete(grant)
        return oauthError(c, 'access_denied', 'Polled too often. Start again.')
      }
      grant.intervalMs += SLOW_DOWN_STEP_MS
      return oauthError(c, 'slow_down')
    }
    grant.lastPollAt = now
    if (grant.status === 'pending') return oauthError(c, 'authorization_pending')
    grants.delete(grant) // single use, approved or denied
    if (grant.status === 'denied' || !grant.claims) return oauthError(c, 'access_denied', 'The sign-in was denied.')
    const claims: SessionClaims = { ...grant.claims, exp: Math.floor(now / 1000) + deps.sessionTtlSec }
    return c.json({
      access_token: await deps.issueToken(claims),
      token_type: 'Bearer',
      expires_in: deps.sessionTtlSec,
      email: claims.email,
      name: claims.name ?? null,
    })
  })

  // 3. The approval page, on the person's phone or laptop. A browser without a session signs in first and comes
  //    back here with the code still in the address.
  app.get('/authenticate/device', async (c) => {
    const now = clock()
    if (!pageLimiter.allow(budgetKey(deps.clientAddress(c)), now)) {
      c.header('Retry-After', String(PAGE_WINDOW_MS / 1000))
      return page(c, 429, 'Too many tries', problemBody('Too many tries from here. Wait a few minutes and open the link again.'))
    }
    const typed = c.req.query('user_code') ?? ''
    const userCode = normalizeUserCode(typed)
    const session = await deps.webSession(c)
    if (!session) {
      const back = userCode ? `/authenticate/device?user_code=${userCode}` : '/authenticate/device'
      return c.redirect(`/authenticate/oidc?redirect=${encodeURIComponent(back)}`, 302)
    }
    grants.sweep(now)
    if (!typed) return page(c, 200, 'Connect a device', enterCodeBody(session))
    const grant = grants.withUserCode(userCode)
    if (!grant || grant.status !== 'pending' || grant.expiresAt <= now) {
      return page(c, 200, 'Connect a device', enterCodeBody(session, typed,
        'That code isn’t valid now. Codes last five minutes and work once: check the device for a new one.'))
    }
    return page(c, 200, 'Connect a device', consentBody(session, grant, await formToken(deps.secret, session, grant),
      deps.sessionTtlSec, now))
  })

  // 4. Approve or deny, from that page.
  app.post('/authenticate/device', async (c) => {
    const now = clock()
    if (!pageLimiter.allow(budgetKey(deps.clientAddress(c)), now)) {
      c.header('Retry-After', String(PAGE_WINDOW_MS / 1000))
      return page(c, 429, 'Too many tries', problemBody('Too many tries from here. Wait a few minutes and open the link again.'))
    }
    if (crossSitePost(c, deps.baseUrl(c))) {
      return page(c, 403, 'Not sent from this page', problemBody('This form only works from its own page. Open the link on the device again.'))
    }
    const session = await deps.webSession(c)
    if (!session) return c.redirect('/authenticate/device', 303)
    const params = await readParams(c)
    if (params === null) return page(c, 413, 'Too large', problemBody('That request was too large.'))
    grants.sweep(now)
    const grant = grants.withUserCode(normalizeUserCode(params['user_code'] ?? ''))
    if (!grant || grant.status !== 'pending' || grant.expiresAt <= now) {
      return page(c, 410, 'Code expired', problemBody('That code isn’t valid now. Codes last five minutes and work once: check the device for a new one.'))
    }
    if (!sameText(params['form_token'] ?? '', await formToken(deps.secret, session, grant))) {
      return page(c, 403, 'Page out of date', problemBody('This page is out of date, or belongs to another account. Open the link again.'))
    }
    // That check awaited. Another tab may have decided this code meanwhile, or the device burned it: look again.
    if (grant.status !== 'pending' || grants.withUserCode(grant.userCode) !== grant) {
      return page(c, 410, 'Code expired', problemBody('That code isn’t valid now. Codes last five minutes and work once: check the device for a new one.'))
    }
    const client = DEVICE_CLIENTS[grant.clientId]
    if (params['decision'] === 'deny') {
      grant.status = 'denied'
      console.log(`[device-sign-in] ${session.email} denied a code sign-in for ${client}`)
      return page(c, 200, 'Denied', resultBody('Denied', 'That device can’t sign in with this code. If you didn’t expect it, you don’t need to do anything else.'))
    }
    if (params['decision'] !== 'approve') return page(c, 400, 'Connect a device', problemBody('Choose Connect this device or Deny.'))
    if (params['on_my_device'] !== 'yes' || params['i_started'] !== 'yes') {
      return page(c, 400, 'Connect a device', consentBody(session, grant, await formToken(deps.secret, session, grant),
        deps.sessionTtlSec, now, 'Tick both boxes to connect this device, or choose Deny.'))
    }
    grant.status = 'approved'
    grant.claims = { sub: session.sub, email: session.email, name: session.name, exp: 0 }
    console.log(`[device-sign-in] ${session.email} signed in ${client} with a code`)
    return page(c, 200, 'Device connected', resultBody('Device connected',
      'Go back to your device: it finishes signing in within a few seconds. You can close this page.'))
  })
}

// ── The page ──────────────────────────────────────────────────────────────────

/** Every value that reaches the page goes through this, the device's own words above all. */
export function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** What a page may add to its defaults. The pairing pages use both (portal_pairing.ts); the approval page neither. */
export interface PageOptions {
  /**
   * Origins a form on the page may end at besides this server: the pairing page's post answers with a redirect to
   * CI-Portal, and a browser holds a form's redirect to form-action as well. Each is an origin this server's settings
   * name, never one taken from the request.
   */
  formTargets?: readonly string[]
  /** `no-referrer` for a page whose address carries something no other page should be sent, even on this server. */
  referrer?: 'same-origin' | 'no-referrer'
}

/** One small page, on this server's sign-in routes: the code sign-in's approval page, and the pairing pages. */
export function page(
  c: Context, status: 200 | 400 | 403 | 404 | 409 | 410 | 413 | 429 | 500, title: string, body: string, options: PageOptions = {},
) {
  noStore(c)
  // A consent page must not be framed (a click on "Connect" could be stolen), and nothing on it loads from anywhere.
  const formAction = ["'self'", ...(options.formTargets ?? [])].join(' ')
  c.header('Content-Security-Policy',
    `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`)
  c.header('X-Frame-Options', 'DENY')
  // The code is in the address; keep it off any other site's logs.
  c.header('Referrer-Policy', options.referrer ?? 'same-origin')
  c.header('X-Content-Type-Options', 'nosniff')
  return c.html(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)} · Companion Scan</title>
<style>
  /* Shared by the two approval flows. The page needs no external fonts, assets, or scripts. */
  :root {
    color-scheme: dark;
    --ink: #edf6f3; --muted: #a8bdbd; --sage: #c5e8dc; --bg: #061c25;
    --panel: #0e2b34; --raised: #173942; --rule: #31505a; --warn: #ffcf96;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; display: flex; flex-direction: column; min-height: 100vh; min-height: 100dvh;
    background: var(--bg); color: var(--ink); overflow-wrap: anywhere;
    font: 450 .95rem/1.45 Manrope, system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  main { width: min(100%, 35rem); margin: auto; padding: clamp(12px, 4vw, 28px); }
  header { display: flex; align-items: center; gap: 10px; margin: 0 0 18px 2px; font-weight: 650; letter-spacing: -.02em; }
  header svg { flex: none; color: var(--sage); }
  .card { padding: clamp(16px, 5vw, 28px); background: var(--panel); border: 1px solid var(--rule); border-radius: 14px; }
  .card > :last-child, .card > :last-child > :last-child { margin-bottom: 0; }
  h1 { margin: 0; font-size: clamp(1.5rem, 6vw, 1.8rem); font-weight: 700; line-height: 1.16; letter-spacing: -.035em; text-wrap: balance; }
  p { margin: 14px 0; }
  .muted, details { color: var(--muted); font-size: .875rem; }
  h1 + .muted { padding-bottom: 14px; margin: 6px 0 16px; border-bottom: 1px solid var(--rule); }
  .problem, .caution { padding: 12px 14px; border-radius: 8px; background: #393630; color: var(--warn); font-weight: 550; }
  .caution { font-size: .875rem; }
  .guide { color: var(--muted); font-size: .875rem; }
  .code, input[type=text] {
    display: block; width: 100%; background: var(--bg); color: var(--sage); border-radius: 8px; text-align: center;
    font: 600 clamp(1.35rem, 7vw, 1.85rem)/1.2 ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
    letter-spacing: .12em; padding: .65rem .3rem;
  }
  .code { margin: -4px 0 14px; }
  dl {
    display: grid; grid-template-columns: minmax(0, 5.7rem) minmax(0, 1fr); gap: 10px;
    margin: 0; padding: 14px 0; border-block: 1px solid var(--rule); font-size: .9rem;
  }
  dt { color: var(--muted); }
  dd { margin: 0; font-weight: 600; }
  dd .muted { font-weight: 450; font-size: .83rem; }
  label { display: flex; gap: 12px; align-items: flex-start; min-height: 44px; padding: 8px 0; cursor: pointer; }
  label[for=user_code] { display: block; padding: 0; margin-bottom: 10px; min-height: auto; cursor: text; }
  input[type=checkbox] { flex: none; width: 21px; height: 21px; margin: 1px 0 0; accent-color: var(--sage); }
  input[type=text] { text-transform: uppercase; border: 1px solid #63858b; }
  input::placeholder { color: var(--muted); }
  input[aria-invalid=true] { border-color: var(--warn); }
  .buttons { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
  button, a {
    font: inherit; font-weight: 675; line-height: 1.32; text-decoration: none; text-align: center;
    border: 1px solid transparent; border-radius: 8px; min-height: 48px; padding: .78rem 1rem;
    background: var(--sage); color: var(--bg); cursor: pointer;
  }
  button { flex: 1 1 auto; }
  a { display: block; }
  button.secondary { background: transparent; color: var(--ink); border-color: #63858b; }
  button:hover, a:hover { background: var(--ink); }
  button.secondary:hover { background: var(--raised); }
  a:focus-visible, button:focus-visible, input:focus-visible, summary:focus-visible { outline: 3px solid var(--sage); outline-offset: 3px; }
  form + form, details { margin-top: 18px; border-top: 1px solid var(--rule); }
  summary { color: var(--sage); cursor: pointer; font-weight: 650; padding: 13px 0 10px; }
  details p { margin: 0; }
  @media (max-width: 28rem) {
    header { margin-bottom: 10px; }
    .card { padding: 16px; }
    h1 + .muted { padding-bottom: 10px; margin-bottom: 12px; }
    dl { padding-block: 10px; }
    p, .buttons { margin-block: 10px; }
    .buttons { margin-bottom: 0; }
    .caution { padding: 9px 12px; }
    dl { grid-template-columns: max-content minmax(0, 1fr); gap: 8px 12px; }
    button { padding-inline: 12px; }
  }
  @media (max-width: 22rem) {
    dl { grid-template-columns: minmax(0, 1fr); gap: 1px; }
    dt:not(:first-child) { margin-top: 9px; }
    .buttons button { flex-basis: 100%; }
  }
</style>
</head>
<body>
<main>
<header>
  <svg aria-hidden="true" width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor">
    <circle cx="16" cy="16" r="14.5" stroke-width="1.8"/>
    <circle cx="16" cy="16" r="9" stroke-dasharray="3.9 3.17" stroke-width="1.1"/>
    <path d="M8 12V8h4m8 0h4v4m0 8v4h-4m-8 0H8v-4" stroke-width="1.4"/>
    <circle cx="16" cy="16" r="1" fill="currentColor"/>
  </svg>
  Companion Scan
</header>
<div class="card">
${body}
</div></main></body>
</html>`, status)
}

function problemBody(message: string): string {
  return `<h1>Connect a device</h1>\n<p class="problem">${esc(message)}</p>`
}

function resultBody(heading: string, message: string): string {
  return `<h1>${esc(heading)}</h1>\n<p>${esc(message)}</p>`
}

function enterCodeBody(session: SessionClaims, typed = '', problem?: string): string {
  return `<h1>Connect a device</h1>
<p class="muted">Signed in as ${esc(session.email)}</p>
${problem ? `<p class="problem" id="code-error">${esc(problem)}</p>` : ''}
<form method="get" action="/authenticate/device">
  <p><label for="user_code">Enter the code on your headset or phone.</label>
  <input type="text" id="user_code" name="user_code" value="${esc(typed)}" placeholder="XXXX-XXXX" maxlength="24"
    autocomplete="off" autocapitalize="characters" spellcheck="false" required${problem ? ' aria-invalid="true" aria-describedby="code-error"' : ''}></p>
  <div class="buttons"><button type="submit">Continue</button></div>
</form>`
}

function lifetimeText(seconds: number): string {
  const days = Math.round(seconds / 86_400)
  if (days >= 1) return days === 1 ? '1 day' : `${days} days`
  const hours = Math.max(1, Math.round(seconds / 3_600))
  return hours === 1 ? '1 hour' : `${hours} hours`
}

function consentBody(
  session: SessionClaims, grant: Grant, token: string, sessionTtlSec: number, now: number, problem?: string,
): string {
  const said = [grant.deviceName, grant.devicePlatform].filter(Boolean).join(' · ') || 'It gave no description'
  const minutesLeft = Math.max(1, Math.ceil((grant.expiresAt - now) / 60_000))
  return `<h1>Connect a device</h1>
<p class="muted">Signed in as ${esc(session.email)}</p>
${problem ? `<p class="problem">${esc(problem)}</p>` : ''}
<p>Does this code match your device’s code?</p>
<div class="code">${esc(formatUserCode(grant.userCode))}</div>
<dl>
  <dt>App</dt><dd>${esc(DEVICE_CLIENTS[grant.clientId] ?? grant.clientId)}</dd>
  <dt>Device</dt><dd><bdi>${esc(said)}</bdi><br><span class="muted">The device reports this name and can fake it.</span></dd>
  <dt>Asked from</dt><dd>${esc(grant.requestAddress)}<br><span class="muted">Request address seen by this server or its proxy.</span></dd>
  <dt>Code expires</dt><dd>in ${minutesLeft} min</dd>
</dl>
<p>If you connect it, that device can use this scanner as you for ${lifetimeText(sessionTtlSec)}, or until you sign out on it.</p>
<p class="caution">If someone sent you this link or code, choose Deny.</p>
<form method="post" action="/authenticate/device">
  <input type="hidden" name="user_code" value="${esc(grant.userCode)}">
  <input type="hidden" name="form_token" value="${esc(token)}">
  <label><input type="checkbox" name="on_my_device" value="yes" required> <span>This code is showing on a device I have with me.</span></label>
  <label><input type="checkbox" name="i_started" value="yes" required> <span>I started this sign-in myself.</span></label>
  <div class="buttons">
    <button type="submit" name="decision" value="approve">Connect this device</button>
    <button type="submit" name="decision" value="deny" class="secondary" formnovalidate>Deny</button>
  </div>
</form>`
}
