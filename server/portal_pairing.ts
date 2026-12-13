/**
 * portal_pairing.ts — pair a Scan server outside a Companion Hub with its owner's Companion Account, so the headset and
 * phone apps that sign in at CI-Portal with that account can use it (G8 of the 2026-12-04 Scan parity plan; the
 * SELF-HOSTED SCAN PAIRING CONTRACT). A Companion Memory its owner runs pairs itself the same way (Companion-Memory
 * PortalRegistrationService). It needs a CI-Portal that has Companion Scan servers (CI-Portal migration
 * 0102_self_hosted_kind.sql); one without them offers to add a Companion Memory, which the Scan apps never find, and
 * the page says to choose Cancel there.
 *
 * The flow:
 *  1. The owner, signed in here with an allowlisted Companion Account, opens GET /authenticate/portal-pairing and presses
 *     Pair with Companion Account. The post makes a one-time state, 32 random bytes as base64url, of which only the SHA-256
 *     is kept, in memory, for ten minutes. It sends the browser to CI-Portal's
 *     /self-hosted/add?kind=scan&url=<APP_BASE_URL's origin>&name=<a name>&state=<state>.
 *  2. CI-Portal shows the address and asks the person to add it to their account as a Companion Scan server. After Add it
 *     sends the browser to <that origin>/api/portal-registration/callback?state=<state>&device_id=<sh-id>, the one path it
 *     ever returns a self-hosted server's browser to (CI-Portal selfHostedUrl.ts, SELF_HOSTED_CALLBACK_PATH); after Cancel,
 *     with &error=cancelled instead.
 *  3. The callback needs no session: the state is the proof. It is compared in constant time, and spent by whatever
 *     answer comes with it: Cancel (`error=cancelled`) spends it too, and the page says "Pairing cancelled". A state past
 *     its ten minutes pairs nothing. States are held, expired ones too, until the answer comes, Unpair, a restart, or
 *     MAX_PENDING_PAIRINGS newer ones, so a late answer still gets the page that fits it. An id of the Portal's form,
 *     `sh-<uuid>`, is kept as { deviceId, audience: 'urn:ci:device:<deviceId>', portal, pairedAt, pairedBy } in
 *     WORLDS_DIR/.portal-pairing (kept_file.ts: written whole, then renamed into place), where pairedBy is the Portal user
 *     id (`sub`) of the account that pressed Pair here. From then on the data routes take Portal tokens addressed to that
 *     audience, with no restart: the pairing is held in memory, from the file at boot and from each callback, and
 *     portal_auth.ts portalDeviceAudience asks for it on every check. Unpair on the page takes effect at once; the file
 *     removed or changed by hand takes effect at the next start. A HEAD request changes nothing: only the browser's GET
 *     spends the state.
 *
 * CI-Portal keeps one entry per account and address, and addresses a token to a self-hosted entry only for the account
 * that holds it (CI-Portal applianceTarget.ts canReachDevice). So a pairing serves the apps of the account that paired it.
 * Pairing again from that account keeps the id (CI-Portal renames its entry); another allowlisted account that pairs gets
 * an id of its own, the pairing moves to that account, and the first account's apps stop reaching this server through
 * CI-Portal at once. The owner page says so before Pair.
 *
 * Which audience the data routes take, first hit wins: PORTAL_APPLIANCE_AUDIENCE, then HUB_DEVICE_ID, then this pairing. A
 * setting that is set but names no appliance stops there, and the pairing is not read. A pairing counts only for the Portal
 * it was made with: after OIDC_ISSUER_URL moves to another Portal it is kept, but not read, until the server pairs again.
 *
 * Pairing is refused:
 *  - without an allowlisted Companion session in the browser's cookie. That session is the only owner this server knows:
 *    it has no admin path of its own. The routes exist only while sign-in is on, and a pairing is read only then;
 *  - on a Companion Hub (HUB_DEVICE_ID), which lists the server in the account itself, as Companion Memory refuses;
 *  - without APP_BASE_URL, or with one CI-Portal would not take (https and a host name; plain http and an IP address for
 *    this computer only; not port 0, and not CI-Portal's own address), since the Portal keeps that address and sends the
 *    browser back to it. The address is never guessed from the request. CI-Portal also refuses a name it issued itself,
 *    which only its domain list can tell; its page says so.
 *
 * Unpair removes the file and any pairing still on its way, and the data routes stop taking the tokens at once. CI-Portal
 * keeps its own entry until the person removes it there (User settings > Self-hosted), and the page says so.
 *
 * Routes (registered by portal_auth.ts registerPortalAuth, so only while sign-in is on):
 *   GET  /authenticate/portal-pairing       → the owner's page: the pairing, what is in effect, Pair and Unpair
 *   POST /authenticate/portal-pairing       → decision=pair: 303 to CI-Portal. decision=unpair: the pairing is removed
 *   GET  /api/portal-registration/callback  → CI-Portal's return: a small page that shows neither the state nor any token,
 *                                             and sends the browser nowhere
 */
import type { Context, Hono } from 'hono'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import { crossSitePost, esc, page, readParams } from './device_sign_in.ts'
import { errorCodeOf, readKeptFile, removeKeptFile, writeKeptFile } from './kept_file.ts'
import type { SessionClaims } from './portal_auth.ts'
import { HitLimiter } from './wp-a-client-logs.ts'

// ── Parameters ────────────────────────────────────────────────────────────────

/**
 * The pairing's name in the worlds folder. JSON, but not named `*.json`: every reader of that folder takes a `*.json` file
 * for a world, as session_revocations.ts says of its own file. It holds nothing secret: the id is in every token the
 * Portal addresses to this server.
 */
export const PORTAL_PAIRING_FILE = '.portal-pairing'

/** The owner's page. */
export const PORTAL_PAIRING_PATH = '/authenticate/portal-pairing'

/** The one path CI-Portal sends a self-hosted server's browser back to (CI-Portal selfHostedUrl.ts SELF_HOSTED_CALLBACK_PATH). */
export const PORTAL_REGISTRATION_CALLBACK_PATH = '/api/portal-registration/callback'

/** How long the person has to add this server at CI-Portal before the state is refused: ten minutes, as for a Memory. */
export const PAIRING_STATE_TTL_MS = 10 * 60_000

/**
 * States held for CI-Portal's answer at once, expired ones included, so a late answer still gets the page that fits it
 * ("Pairing cancelled", "Pairing expired"). Each press of Pair makes one; past this many the oldest is dropped.
 */
export const MAX_PENDING_PAIRINGS = 8

/** The longest account id (a Portal `sub`) a kept pairing may name. */
const ACCOUNT_ID_MAX_LENGTH = 256

/** The ids CI-Portal mints for a self-hosted entry, `sh-<uuid>` (Companion-Memory applianceAudience.ts isSelfHostedDeviceId). */
export const SELF_HOSTED_DEVICE_ID = /^sh-[0-9a-f-]{36}$/

/**
 * How CI-Portal names an appliance in a token's `aud`. The same value as portal_auth.ts APPLIANCE_AUDIENCE_PREFIX, kept
 * here so this module needs nothing from portal_auth.ts at load; portal_pairing.test.ts holds the two equal.
 */
export const PAIRED_AUDIENCE_PREFIX = 'urn:ci:device:'

/** The longest name CI-Portal keeps for an entry, in characters (CI-Portal SELF_HOSTED_NAME_MAX_LENGTH). */
const NAME_MAX_LENGTH = 80

/** The most a kept pairing is read: one record is a few hundred bytes. */
const KEPT_MAX_BYTES = 64 * 1024

/** Owner page loads and posts per client address, as for the code sign-in's approval page. */
const PAGE_REQUESTS_PER_WINDOW = 60
const PAGE_WINDOW_MS = 5 * 60_000

// ── The pairing, kept ─────────────────────────────────────────────────────────

/** This server's pairing with a Companion Account: what the callback keeps, and what the file holds. */
export interface PortalPairing {
  /** CI-Portal's id for this server, `sh-<uuid>`. */
  deviceId: string
  /** The audience CI-Portal addresses the apps' tokens for this server with: `urn:ci:device:<deviceId>`. */
  audience: string
  /** The Portal it was made with: an origin. */
  portal: string
  /** When, as an ISO time. */
  pairedAt: string
  /**
   * The Companion Account that pressed Pair here: its Portal user id (`sub`), from its session on this server. Only that
   * account's apps get tokens addressed to this pairing, so the owner page tells another account that Pair again moves the
   * pairing away from it. Null for a pairing kept before this was noted, which loads and works as before.
   */
  pairedBy: string | null
}

/** The pairing in effect here, if any. */
let paired: PortalPairing | null = null
/** The file it is kept in, once main.ts has read it at boot. Without that (a test), it lives in memory only. */
let keptFile: string | null = null
/** Writes and removals go one after another, so an older pairing never lands after a newer one. */
let changing: Promise<unknown> = Promise.resolve()

/** Whether `value` is an id of the kind CI-Portal mints for a self-hosted entry. A Hub's device id never is. */
export function isSelfHostedDeviceId(value: unknown): value is string {
  return typeof value === 'string' && SELF_HOSTED_DEVICE_ID.test(value)
}

/** The pairing kept here, whichever Portal it was made with, or null. */
export function currentPortalPairing(): PortalPairing | null {
  return paired
}

/**
 * The audience the pairing makes this server take Portal tokens for, when it was made with the Portal at `issuerUrl`
 * (OIDC_ISSUER_URL), else null. The pairing is held in memory, read from its file at boot and replaced by each callback
 * and Unpair, and portal_auth.ts asks for it on every check, so pairing and Unpair on the page take effect at once. The
 * file is not read again: a change made to it by hand takes effect at the next start.
 */
export function pairedAudienceFor(issuerUrl: string): string | null {
  return paired !== null && originOf(issuerUrl) === paired.portal ? paired.audience : null
}

function originOf(url: string): string | null {
  return parsedUrl(url)?.origin ?? null
}

/** Whether `value` is an http or https origin as URL spells one: a scheme, a host and a port, and nothing else. */
function isWebOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value
  } catch {
    return false
  }
}

/** The pairing a kept file holds, or null when its text is not one this module wrote. */
export function parsePortalPairing(text: string): PortalPairing | null {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch {
    return null
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return null
  const { deviceId, audience, portal, pairedAt, pairedBy } = doc as Record<string, unknown>
  if (!isSelfHostedDeviceId(deviceId) || audience !== `${PAIRED_AUDIENCE_PREFIX}${deviceId}`) return null
  if (typeof portal !== 'string' || !isWebOrigin(portal)) return null
  if (typeof pairedAt !== 'string' || Number.isNaN(Date.parse(pairedAt))) return null
  // A pairing kept before the account was noted has no pairedBy, and still loads.
  if (pairedBy !== undefined && pairedBy !== null && !isAccountId(pairedBy)) return null
  return { deviceId, audience, portal, pairedAt, pairedBy: isAccountId(pairedBy) ? pairedBy : null }
}

/** Whether `value` can be a Portal user id (`sub`): some text, not too long, with no control characters. */
function isAccountId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= ACCOUNT_ID_MAX_LENGTH && !/[\x00-\x1f\x7f]/.test(value)
}

/**
 * Reads the pairing kept in `worldsDir`, and keeps every later pairing and unpairing there. Called once at boot by main.ts.
 * Returns one line for the boot log, or null when there is nothing to say. A file that cannot be read, or holds no
 * pairing, is a warning: no token is taken for it, and pairing again writes a new one over it.
 */
export async function keepPortalPairingIn(worldsDir: string): Promise<{ note: string | null; warn: boolean }> {
  const file = join(worldsDir, PORTAL_PAIRING_FILE)
  keptFile = file
  paired = null
  const read = await readKeptFile(file, KEPT_MAX_BYTES)
  if (read.kind === 'missing') return { note: null, warn: false }
  const pairing = read.kind === 'text' ? parsePortalPairing(read.text) : null
  if (pairing === null) {
    const problem = read.kind === 'unreadable' ? read.problem : 'not a pairing this server wrote'
    return {
      note: `Could not read the pairing with the Companion Account in ${file} (${problem}): no Portal token addressed to it ` +
        `is taken. Pair again at ${PORTAL_PAIRING_PATH}, which writes a new one over it; or remove the file, which this ` +
        'server reads only at its start, so this warning goes at the next one.',
      warn: true,
    }
  }
  paired = pairing
  return { note: `Paired with the Companion Account at ${pairing.portal} as ${pairing.audience} (${file}).`, warn: false }
}

/** Runs one change after the ones before it, whether they failed or not. */
function serially<T>(change: () => Promise<T>): Promise<T> {
  const next = changing.then(change)
  changing = next.catch(() => undefined)
  return next
}

/**
 * Keeps `pairing` (written whole, then renamed into place: kept_file.ts) and then makes it the one in effect. When it
 * cannot be written this throws, and the pairing before it stays in effect.
 */
export function savePortalPairing(pairing: PortalPairing): Promise<void> {
  return serially(async () => {
    if (keptFile !== null) await writeKeptFile(keptFile, `${JSON.stringify(pairing)}\n`)
    paired = pairing
  })
}

/**
 * Removes the pairing, the file first, and answers the one there was. When the file cannot be removed this throws, and the
 * pairing stays in effect.
 */
export function removePortalPairing(): Promise<PortalPairing | null> {
  return serially(async () => {
    const was = paired
    if (keptFile !== null) await removeKeptFile(keptFile)
    paired = null
    return was
  })
}

/** Tests only: no pairing, kept nowhere. */
export function forgetPortalPairing(): void {
  paired = null
  keptFile = null
  changing = Promise.resolve()
}

// ── The address CI-Portal is asked to add ────────────────────────────────────

/** Hosts plain http may name, and the only IP addresses CI-Portal takes (CI-Portal selfHostedUrl.ts). */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])

const DOTTED_QUAD = /^\d{1,3}(?:\.\d{1,3}){3}$/

/** A DNS label as CI-Portal checks each one (RFC 1123): letters, digits and inner hyphens, 63 at most. */
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** What APP_BASE_URL gives CI-Portal: its origin and host, or why there is none CI-Portal would take. */
export type PairingAddress = { ok: true; origin: string; host: string } | { ok: false; problem: string }

/**
 * The address CI-Portal is asked to add: APP_BASE_URL's origin, the setting this server already has for the address people
 * reach it at. Checked against the rules CI-Portal keeps an address by (selfHostedUrl.ts parseSelfHostedUrl, and the first
 * two checks of selfHostedPlatformHost.ts isPortalOwnedAddress), so the owner hears what to fix here rather than on
 * CI-Portal's page: an origin alone, https with a host name, or plain http and an IP address for this computer only, and
 * never `portalOrigin`'s own host (on this computer, its own origin). Never guessed from a request. A name CI-Portal
 * issued itself is refused there too, which only its domain list can tell.
 */
export function pairingAddress(publicBaseUrl: string | null, portalOrigin: string | null = null): PairingAddress {
  const value = publicBaseUrl?.trim() ?? ''
  if (value === '') {
    return {
      ok: false,
      problem: 'APP_BASE_URL is not set. Set it to the https address the apps reach this server at, such as ' +
        'https://scan.example.org, and restart: CI-Portal keeps that address and sends you back to it. This server never ' +
        'guesses it from the address a request came in on.',
    }
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return { ok: false, problem: 'APP_BASE_URL is not a web address. Set it to the https address the apps reach this server at.' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, problem: 'APP_BASE_URL has to start with https://.' }
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, problem: 'APP_BASE_URL cannot hold a user name or password.' }
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    return {
      ok: false,
      problem: `APP_BASE_URL has to be this server's origin alone, with no path: CI-Portal sends the browser back to ` +
        `${url.origin}${PORTAL_REGISTRATION_CALLBACK_PATH}.`,
    }
  }
  const loopback = LOOPBACK_HOSTS.has(url.hostname)
  const ipAddress = url.hostname.startsWith('[') || DOTTED_QUAD.test(url.hostname)
  if (ipAddress && !loopback) {
    return {
      ok: false,
      // CI-Portal's own words for it (selfHostedUrl.ts), so the owner meets the same sentence on both sides.
      problem: 'Use a host name, not an IP address: CI-Portal takes no IP address but 127.0.0.1 and [::1]. Set ' +
        'APP_BASE_URL to the name the apps reach this server by, a tailnet name among them.',
    }
  }
  if (!ipAddress && (url.hostname.length > 253 || !url.hostname.split('.').every((label) => HOST_LABEL.test(label)))) {
    return {
      ok: false,
      problem: 'CI-Portal does not take the host APP_BASE_URL names: use letters, digits and hyphens between the dots, ' +
        'with no dot at the end.',
    }
  }
  if (url.protocol === 'http:' && !loopback) {
    return {
      ok: false,
      problem: 'CI-Portal takes plain http only for this computer (localhost): set APP_BASE_URL to the https address the apps reach this server at.',
    }
  }
  // URL drops a default port and leading zeros, so the one port left that CI-Portal refuses is 0.
  if (url.port === '0') {
    return { ok: false, problem: 'CI-Portal does not take port 0: set APP_BASE_URL to the port the apps reach this server on.' }
  }
  const portal = portalOrigin === null ? null : parsedUrl(portalOrigin)
  if (portal !== null && (loopback ? portal.origin === url.origin : portal.hostname === url.hostname)) {
    return {
      ok: false,
      problem: `APP_BASE_URL names CI-Portal's own address (${url.host}), which CI-Portal never adds as a server of yours: ` +
        'set it to the address the apps reach this server at.',
    }
  }
  return { ok: true, origin: url.origin, host: url.host }
}

function parsedUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

/** The name CI-Portal's form starts with, which the person can change there: the app, and the host it is reached at. */
export function pairingName(host: string): string {
  const named = `Companion Scan (${host})`
  return [...named].length <= NAME_MAX_LENGTH ? named : 'Companion Scan'
}

/** Where Pair sends the browser: CI-Portal's add page, for a Companion Scan server at `address`, with the state. */
export function portalAddLink(portalOrigin: string, address: { origin: string; host: string }, state: string): string {
  const link = new URL('/self-hosted/add', portalOrigin)
  link.searchParams.set('kind', 'scan')
  link.searchParams.set('url', address.origin)
  link.searchParams.set('name', pairingName(address.host))
  link.searchParams.set('state', state)
  return link.toString()
}

// ── States waiting for CI-Portal ──────────────────────────────────────────────

/** A pairing sent to CI-Portal and waiting for its answer. The state itself is not kept, only its digest. */
interface PendingPairing {
  /** SHA-256 of the state the browser carries to CI-Portal and back. */
  digest: Buffer
  expiresAt: number
  /** The Portal origin the browser was sent to. The pairing records it. */
  portal: string
  /** Who started it: the account's email, for the log. */
  startedBy: string
  /** And its Portal user id (`sub`), which the pairing records as pairedBy. */
  sub: string
}

/** A new state: 32 random bytes, base64url, 43 characters. */
export function newPairingState(): string {
  return randomBytes(32).toString('base64url')
}

function digestOf(state: string): Buffer {
  return createHash('sha256').update(state, 'utf8').digest()
}

/**
 * The waiting entry `state` belongs to, or null. Every waiting entry is compared, each with timingSafeEqual, and the loop
 * never stops early, so the time it takes says nothing about how near a guess came. Both sides are SHA-256 digests, so
 * they are the same length whatever was sent.
 */
export function matchPendingState<T extends { digest: Buffer }>(waiting: readonly T[], state: string): T | null {
  const presented = digestOf(state)
  let match: T | null = null
  for (const entry of waiting) {
    if (timingSafeEqual(entry.digest, presented)) match = entry
  }
  return match
}

/** Makes a waiting entry for `state` (tests build their own lists with it). */
export function pendingEntryFor(state: string, expiresAt: number): { digest: Buffer; expiresAt: number } {
  return { digest: digestOf(state), expiresAt }
}

// ── Wiring ────────────────────────────────────────────────────────────────────

export interface PortalPairingDeps {
  /** OIDC_ISSUER_URL: the Portal people sign in at here. Its origin is where Pair sends the browser, and what the pairing records. */
  issuerUrl: string
  /** APP_BASE_URL: the address CI-Portal keeps and sends the browser back to (pairingAddress). Null when unset. */
  publicBaseUrl: string | null
  /** Whether a Companion Hub runs this server (HUB_DEVICE_ID is set). The Hub lists it in the account itself. */
  onHub: boolean
  /** The setting that names the appliance, when one is set. It wins over a pairing (portal_auth.ts portalDeviceAudience). */
  applianceSetting: 'PORTAL_APPLIANCE_AUDIENCE' | 'HUB_DEVICE_ID' | null
  /** The audience the data routes take Portal tokens for now, whatever named it (portal_auth.ts portalDeviceAudience). */
  audienceInEffect: () => string | null
  /** This server's origin for the request, for the cross-site check (portal_auth.ts resolveBaseUrl). */
  baseUrl: (c: Context) => string
  /** The client's address: the page budget's key (forwarded.ts). */
  clientAddress: (c: Context) => string
  /**
   * The browser's own Companion session, read from the session cookie only, and only for an allowlisted account. Never a
   * Bearer header or `?token=`: the page is a browser page, and a link must not carry a session into it.
   */
  webSession: (c: Context) => Promise<SessionClaims | null>
  /** Keys the page's form token. */
  secret: string
  /** The clock. Tests pass their own. */
  now?: () => number
}

/**
 * The page form's anti-forgery token, bound to the signed-in account and its session, so a form made for one account
 * pairs nothing for another. The session cookie is SameSite=Lax, which already keeps it off a cross-site post; this is
 * the second lock, as on the code sign-in's approval page.
 */
function formToken(secret: string, session: SessionClaims): string {
  return createHmac('sha256', secret).update(`portal-pairing|${session.sub}|${session.sid ?? ''}`).digest('base64url')
}

/** Equal length and equal bytes, compared in constant time. */
function sameToken(sent: string, expected: string): boolean {
  const a = Buffer.from(sent)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

const TITLE = 'Pair with your Companion Account'

export function registerPortalPairing(app: Hono, deps: PortalPairingDeps): void {
  const clock = deps.now ?? Date.now
  const portalOrigin = originOf(deps.issuerUrl)
  const pageLimiter = new HitLimiter(PAGE_REQUESTS_PER_WINDOW, PAGE_WINDOW_MS)
  // The owner page's post answers with a redirect to the Portal, which a browser holds to form-action.
  const ownerPage = { formTargets: portalOrigin === null ? [] : [portalOrigin] }
  // The callback's address carries the state: no page is sent it, this server's own included.
  const callbackPage = { referrer: 'no-referrer' as const }
  let waiting: PendingPairing[] = []

  /** Why Pair cannot start here, whoever asks, or null. */
  const pairRefusal = (address: PairingAddress): string | null => {
    if (deps.onHub) return HUB_MANAGED
    if (portalOrigin === null) return 'OIDC_ISSUER_URL is not a web address, so there is no Portal to pair with.'
    return address.ok ? null : address.problem
  }

  const tooMany = (c: Context) => {
    c.header('Retry-After', String(PAGE_WINDOW_MS / 1000))
    return page(c, 429, 'Too many tries', problemBody('Too many tries from here. Wait a few minutes and open this page again.'))
  }

  // 1. The owner's page. A browser without a session signs in first and comes back here.
  app.get(PORTAL_PAIRING_PATH, async (c) => {
    if (!pageLimiter.allow(deps.clientAddress(c), clock())) return tooMany(c)
    const session = await deps.webSession(c)
    if (!session) return c.redirect(`/authenticate/oidc?redirect=${encodeURIComponent(PORTAL_PAIRING_PATH)}`, 302)
    const address = pairingAddress(deps.publicBaseUrl, portalOrigin)
    return page(c, 200, TITLE, ownerBody({
      session,
      token: formToken(deps.secret, session),
      pairing: paired,
      portalOrigin,
      address,
      refusal: pairRefusal(address),
      deps,
    }), ownerPage)
  })

  // 2. Pair or Unpair, from that page.
  app.post(PORTAL_PAIRING_PATH, async (c) => {
    const now = clock()
    if (!pageLimiter.allow(deps.clientAddress(c), now)) return tooMany(c)
    if (crossSitePost(c, deps.baseUrl(c))) {
      return page(c, 403, 'Not sent from this page', problemBody('This form only works from its own page. Open the pairing page again.'))
    }
    const session = await deps.webSession(c)
    if (!session) return c.redirect(PORTAL_PAIRING_PATH, 303)
    const params = await readParams(c)
    if (params === null) return page(c, 413, 'Too large', problemBody('That request was too large.'))
    if (!sameToken(params['form_token'] ?? '', formToken(deps.secret, session))) {
      return page(c, 403, 'Page out of date', problemBody('This page is out of date, or belongs to another account. Open the pairing page again.'))
    }
    if (params['decision'] === 'pair') {
      const address = pairingAddress(deps.publicBaseUrl, portalOrigin)
      const refusal = pairRefusal(address)
      if (refusal !== null || !address.ok || portalOrigin === null) {
        return page(c, 409, 'Cannot pair here', problemBody(refusal ?? 'This server cannot pair now.'))
      }
      const state = newPairingState()
      // Expired states stay until the list is full, so a late Cancel or Add still gets the page that fits it; they never
      // pair. The list is bounded all the same: the oldest gives way.
      waiting.push({
        digest: digestOf(state),
        expiresAt: now + PAIRING_STATE_TTL_MS,
        portal: portalOrigin,
        startedBy: session.email,
        sub: session.sub,
      })
      if (waiting.length > MAX_PENDING_PAIRINGS) waiting = waiting.slice(-MAX_PENDING_PAIRINGS)
      console.log(`[portal-pairing] ${session.email} started pairing this server (${address.origin}) with ${portalOrigin}`)
      c.header('Cache-Control', 'no-store')
      return c.redirect(portalAddLink(portalOrigin, address, state), 303)
    }
    if (params['decision'] === 'unpair') {
      // A pairing still on its way to CI-Portal would pair the server again behind the person's back.
      waiting = []
      let was: PortalPairing | null
      try {
        was = await removePortalPairing()
      } catch (error) {
        console.warn(`[portal-pairing] Could not remove the pairing (${errorCodeOf(error)}); it stays in effect.`)
        return page(c, 500, 'Not unpaired', problemBody(`This server could not remove its pairing (${errorCodeOf(error)}), ` +
          'so it is still paired. Check that it can write to its worlds folder, and try again.'))
      }
      if (was !== null) console.log(`[portal-pairing] ${session.email} unpaired this server from ${was.portal} (${was.audience})`)
      return page(c, 200, 'Unpaired', unpairedBody(was))
    }
    return page(c, 400, TITLE, problemBody('Choose Pair with Companion Account or Unpair.'))
  })

  // 3. CI-Portal's return. No session: the state is the proof. Spent by whatever answer comes with it, and the page that
  //    answers shows neither the state nor any token, and sends the browser nowhere.
  app.get(PORTAL_REGISTRATION_CALLBACK_PATH, async (c) => {
    // Hono answers a HEAD with this GET route. A HEAD (a link checker, or a proxy that looks before the browser loads the
    // page) changes nothing: only the browser's GET spends the state, so a look ahead neither pairs the server nor leaves
    // the person a page that says the pairing failed.
    if (c.req.method === 'HEAD') {
      return page(c, 200, 'Pairing', resultBody('Pairing', 'Open this page in a browser.'), callbackPage)
    }
    const now = clock()
    const state = c.req.query('state') ?? ''
    const entry = state === '' ? null : matchPendingState(waiting, state)
    // Spent by this answer, whatever it says. The others stay, expired or not (see the Pair post).
    waiting = waiting.filter((pending) => pending !== entry)
    if (entry === null) {
      return page(c, 400, 'Pairing not finished', resultBody('Pairing not finished',
        'This pairing link is not one this server is waiting for. It was used already, or since it was made this server ' +
        `restarted, was unpaired, or started ${MAX_PENDING_PAIRINGS} newer pairings. Start again from this server’s ` +
        'pairing page.'), callbackPage)
    }
    const error = c.req.query('error')
    // Before the expiry: the person pressed Cancel, and nothing is paired either way. Since expired states are held until
    // the list is full, a Cancel says so however late it comes, while this server still holds its state.
    if (error === 'cancelled') {
      console.log(`[portal-pairing] pairing with ${entry.portal} was cancelled there`)
      return page(c, 200, 'Pairing cancelled', resultBody('Pairing cancelled',
        'Nothing was paired. You can close this page, or start again from this server’s pairing page.'), callbackPage)
    }
    if (entry.expiresAt <= now) {
      return page(c, 400, 'Pairing expired', resultBody('Pairing expired',
        'This pairing link is more than ten minutes old. Start again from this server’s pairing page: CI-Portal keeps an ' +
        'address you added to your account, so pairing again from that account brings the same entry back.'), callbackPage)
    }
    if (error !== undefined) {
      return page(c, 400, 'Pairing not finished', resultBody('Pairing not finished',
        'CI-Portal did not add this server. Nothing was paired. Start again from this server’s pairing page.'), callbackPage)
    }
    const deviceId = c.req.query('device_id')
    if (!isSelfHostedDeviceId(deviceId)) {
      return page(c, 400, 'Pairing not finished', resultBody('Pairing not finished',
        'CI-Portal sent back an id this server does not take. Nothing was paired. Start again from this server’s pairing page.'),
        callbackPage)
    }
    const pairing: PortalPairing = {
      deviceId,
      audience: `${PAIRED_AUDIENCE_PREFIX}${deviceId}`,
      portal: entry.portal,
      pairedAt: new Date(now).toISOString(),
      pairedBy: isAccountId(entry.sub) ? entry.sub : null,
    }
    const before = paired
    try {
      await savePortalPairing(pairing)
    } catch (error) {
      console.warn(`[portal-pairing] Could not keep the pairing with ${pairing.portal} (${errorCodeOf(error)}); this server is not paired.`)
      return page(c, 500, 'Pairing not kept', resultBody('Pairing not kept',
        `This server could not keep the pairing (${errorCodeOf(error)}), so it is not paired. Check that it can write to ` +
        'its worlds folder, then pair again: CI-Portal keeps the address you added to your account, so the same entry ' +
        'comes back.'), callbackPage)
    }
    const replaced = before !== null && before.deviceId !== pairing.deviceId ? before : null
    console.log(`[portal-pairing] paired with ${pairing.portal} as ${pairing.audience}, as ${entry.startedBy} asked` +
      (replaced === null ? '' : `, in place of ${replaced.audience}`))
    return page(c, 200, 'Paired', pairedBody(pairing, replaced, deps), callbackPage)
  })
}

// ── The pages ─────────────────────────────────────────────────────────────────

const HUB_MANAGED = 'This server runs on a Companion Hub, which already lists it in your Companion Account (HUB_DEVICE_ID). ' +
  'There is nothing to pair here.'

const BY_HAND = 'Or by hand, on a CI-Portal that has Companion Scan servers: add this server under User settings > ' +
  'Self-hosted, as a Companion Scan server, and set PORTAL_APPLIANCE_AUDIENCE to the resource value it shows.'

/** A CI-Portal from before Companion Scan servers (its migration 0102) offers a Memory instead, and has no other way in. */
const NO_SCAN_KIND = 'If the page it opens offers to add a Companion Memory instead, choose Cancel there: that CI-Portal has ' +
  'no Companion Scan servers yet, so it can neither pair this server nor add it by hand. Until it can, the apps reach ' +
  'this server by its address, typed into their settings, and sign in with a code at /authenticate/device.'

/** The page another allowlisted account sees: Pair again moves the pairing, and cuts the first account's apps off. */
const PAIRED_BY_ANOTHER = 'This server is paired with another Companion Account. Only the apps of the account that ' +
  'paired it can use this server through CI-Portal. Pair again moves the pairing to your account: CI-Portal adds the ' +
  'server to your account with an id of its own, and the other account’s apps stop reaching this server through ' +
  'CI-Portal at once.'

/** The same, for a pairing kept before this server noted which account paired it. */
const PAIRED_BY_UNKNOWN = 'This server is paired with a Companion Account, from before it noted which one. Only the ' +
  'apps of the account that paired it can use this server through CI-Portal. If that was another account, Pair again ' +
  'moves the pairing to yours, and that account’s apps stop reaching this server through CI-Portal at once.'

const BACK = `<p><a href="${PORTAL_PAIRING_PATH}">Back to this server’s pairing page</a></p>`

function problemBody(message: string): string {
  return `<h1>${esc(TITLE)}</h1>\n<p class="problem">${esc(message)}</p>\n${BACK}`
}

function resultBody(heading: string, message: string): string {
  return `<h1>${esc(heading)}</h1>\n<p>${esc(message)}</p>\n${BACK}`
}

/** What the setting that wins over a pairing means now, or null when none is set. */
function settingNote(deps: PortalPairingDeps): string | null {
  if (deps.applianceSetting !== 'PORTAL_APPLIANCE_AUDIENCE') return null
  const audience = deps.audienceInEffect()
  return audience !== null
    ? `PORTAL_APPLIANCE_AUDIENCE is set, and it wins over a pairing: the apps’ tokens are taken when they are addressed to ${audience}. Remove it and restart to use a pairing instead.`
    : 'PORTAL_APPLIANCE_AUDIENCE is set but names no appliance, so no Portal token is taken, and a pairing is not read. Fix it or remove it, and restart.'
}

function pairingFacts(pairing: PortalPairing): string {
  return `<dl>
  <dt>CI-Portal</dt><dd>${esc(pairing.portal)}</dd>
  <dt>Id</dt><dd>${esc(pairing.deviceId)}</dd>
  <dt>Since</dt><dd>${esc(pairing.pairedAt)}</dd>
</dl>`
}

function ownerBody(view: {
  session: SessionClaims
  token: string
  pairing: PortalPairing | null
  portalOrigin: string | null
  address: PairingAddress
  refusal: string | null
  deps: PortalPairingDeps
}): string {
  const { session, token, pairing, portalOrigin, address, refusal, deps } = view
  const parts = [`<h1>${esc(TITLE)}</h1>`, `<p class="muted">Signed in as ${esc(session.email)}</p>`]
  if (pairing === null) {
    parts.push('<p>This server is not paired. Headsets and phones that sign in at CI-Portal cannot use it until it is.</p>')
  } else if (pairing.portal !== portalOrigin) {
    parts.push(`<p class="problem">This server was paired with ${esc(pairing.portal)}, but it signs in with ` +
      `${esc(portalOrigin ?? 'no Portal')} now, so that pairing is not used. Pair again.</p>`, pairingFacts(pairing))
  } else if (pairing.pairedBy === session.sub) {
    parts.push('<p>This server is paired with your Companion Account. The apps you sign in to CI-Portal with this ' +
      'account can use it: pick it when you approve the device.</p>', pairingFacts(pairing))
  } else if (pairing.pairedBy === null) {
    parts.push(`<p>${esc(PAIRED_BY_UNKNOWN)}</p>`, pairingFacts(pairing))
  } else {
    parts.push(`<p class="problem">${esc(PAIRED_BY_ANOTHER)}</p>`, pairingFacts(pairing))
  }
  const note = deps.onHub ? null : settingNote(deps)
  if (note !== null) parts.push(`<p class="problem">${esc(note)}</p>`)
  if (refusal !== null) {
    // On a Hub nothing is wrong: there is nothing to pair. Anything else is a setting to fix.
    parts.push(deps.onHub ? `<p>${esc(refusal)}</p>` : `<p class="problem">${esc(refusal)}</p>`)
  } else if (address.ok) {
    parts.push(`<p>Pair opens CI-Portal, which asks you to add this server to your account as a Companion Scan server, at ` +
      `${esc(address.origin)}, and then sends you back here. ${esc(NO_SCAN_KIND)}</p>`)
    parts.push(`<form method="post" action="${PORTAL_PAIRING_PATH}">
  <input type="hidden" name="form_token" value="${esc(token)}">
  <div class="buttons"><button type="submit" name="decision" value="pair">${pairing === null ? 'Pair with Companion Account' : 'Pair again'}</button></div>
</form>`)
  }
  if (pairing !== null) {
    parts.push(`<form method="post" action="${PORTAL_PAIRING_PATH}">
  <input type="hidden" name="form_token" value="${esc(token)}">
  <p>Unpair to stop taking the tokens addressed to this pairing at once. Remove the server in CI-Portal too (User settings &gt; Self-hosted, in the account that paired it), so its apps stop offering it.</p>
  <div class="buttons"><button type="submit" name="decision" value="unpair" class="secondary">Unpair</button></div>
</form>`)
  }
  if (!deps.onHub) parts.push(`<p class="muted">${esc(BY_HAND)}</p>`)
  return parts.join('\n')
}

/**
 * The page after a pairing lands. `replaced` is the pairing it took the place of, when that had another id: one another
 * account made (its apps are cut off now, which the page says), or one this account made at another address.
 */
function pairedBody(pairing: PortalPairing, replaced: PortalPairing | null, deps: PortalPairingDeps): string {
  const inEffect = deps.audienceInEffect() === pairing.audience
  const parts = [
    '<h1>Paired</h1>',
    `<p>This server is paired with the Companion Account you added it to at ${esc(pairing.portal)}. ` +
      (inEffect
        ? 'The apps signed in to CI-Portal with that account can use it now: pick it when you approve the device. Nothing needs a restart.'
        : 'It is kept, but not used yet:') + '</p>',
  ]
  if (!inEffect) {
    parts.push(`<p class="problem">${esc(settingNote(deps) ?? (deps.onHub ? HUB_MANAGED : 'Another setting names the appliance this server takes tokens for.'))}</p>`)
  }
  if (replaced !== null) {
    parts.push(replaced.pairedBy !== null && replaced.pairedBy !== pairing.pairedBy
      ? '<p class="problem">It takes the place of the pairing another Companion Account made: that account’s apps no ' +
        'longer reach this server through CI-Portal.</p>'
      : `<p>It takes the place of the pairing before it, ${esc(replaced.deviceId)}, whose tokens this server no longer ` +
        'takes. If the apps still offer that entry, remove it in CI-Portal (User settings &gt; Self-hosted).</p>')
  }
  parts.push(pairingFacts(pairing), BACK)
  return parts.join('\n')
}

function unpairedBody(was: PortalPairing | null): string {
  if (was === null) return resultBody('Unpaired', 'This server was not paired. Nothing changed.')
  return `<h1>Unpaired</h1>
<p>This server no longer takes the apps’ tokens for ${esc(was.audience)}. Remove it in CI-Portal too, under User settings &gt; Self-hosted in the account that paired it, so its apps stop offering it.</p>
${BACK}`
}
