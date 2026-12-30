/**
 * portal_auth.ts — "Sign in with Companion Account" (CI-Portal OIDC).
 *
 * Mirrors the shipped CI-Server integration (OidcController, PR #1442) and the
 * @companionintelligence/auth conventions from CI-Common: CI-Portal is the
 * OIDC IdP (Better-Auth), this app is a *public* PKCE client — no client
 * secret, Authorization-Code + PKCE (S256) with a state cookie, token exchange
 * and userinfo server-side, then a locally-minted HMAC session cookie.
 *
 * What a login unlocks: a Portal-authenticated, allowlisted account holds a role on
 * every world (server/world/world_access.ts), from its session cookie or an app's
 * Bearer, so a sign-in that no app and no page asked for ends in the world editor
 * with nothing in the address: no link and no token. Per-world member tokens
 * (owner/editor/viewer/scanner share links) stay for people who are not signed in.
 * Per CI-Common's email-trust policy this uses allowlist-only gating
 * (PORTAL_OIDC_ALLOWED_EMAILS); an empty allowlist fails closed.
 *
 * Routes (all but /status are inert 404s unless PORTAL_OIDC_ENABLED=1):
 *   GET  /authenticate/status          → { enabled }, boolean only. Always registered, so
 *                                        "off on this install" can be told from "on".
 *   GET  /authenticate/oidc            → 302 to Portal authorize (sets state+PKCE cookies)
 *   GET  /authenticate/oidc/callback   → validates state, exchanges code, mints session
 *   GET  /authenticate/oidc?shell=1&challenge=…  → the same, for a native shell. The callback ends
 *                                        in SHELL_RETURN_URL with a one-time code, not a cookie
 *   GET  /authenticate/oidc?shell=desktop&challenge=…  → the same, for the desktop app. The callback
 *                                        ends in DESKTOP_RETURN_URL instead
 *   GET  /authenticate/oidc?shell=quest&challenge=…  → the same, for the Quest app (meta/). The callback
 *                                        ends in QUEST_RETURN_URL
 *   GET  /authenticate/oidc?shell=…&challenge=…&state=…  → an app may add its own state, which the callback
 *                                        hands back beside the code (A-11)
 *   POST /authenticate/shell/exchange  → { code, verifier } → { token, email, name }, the shell's session
 *   POST /authenticate/url-token       → { path, use } → { token, expiresIn }: a token of a few minutes for one
 *                                        path and one use (`get`, or `socket` for a WebSocket), for the URLs
 *                                        that cannot carry a header. Signed in by cookie or Bearer only (A-03)
 *   GET  /authenticate/whoami          → { sub, email, name } for a valid session; also accepts the
 *                                        shell's Bearer token, or a Portal-issued Bearer JWT (JWKS-verified).
 *                                        Every branch applies PORTAL_OIDC_ALLOWED_EMAILS, a Portal device
 *                                        token's too (`via: "portal-device"`, below)
 *   POST /authenticate/logout          → clears the session cookie, and ends the session the cookie or the Bearer
 *                                        header carries on this server (session_revocations.ts): { ok, revoked }
 *   POST /authenticate/device/code     → sign in with a code, for apps that cannot finish a browser redirect
 *   POST /authenticate/device/token      (the Unity apps on a headset or phone): the OAuth device grant shape,
 *   GET|POST /authenticate/device        RFC 8628. The device shows a code and a QR, the person approves it on this
 *                                        server's page after the usual web sign-in, and the device's poll gets the
 *                                        same session token as the shell exchange. See device_sign_in.ts
 *   GET|POST /authenticate/portal-pairing → the owner's page: pair this server with the Companion Account, or unpair it.
 *                                        For an allowlisted session in the browser's cookie only. See portal_pairing.ts
 *   GET  /api/portal-registration/callback → CI-Portal's return after pairing. No session: the one-time state is the
 *                                        proof. Answers with a small page, never a redirect
 *
 * Env (names follow CI-Server / CI-Common):
 *   PORTAL_OIDC_ENABLED        master switch (default: off). On without OIDC_ISSUER_URL, the server
 *                              stops at boot (portalConfigProblem): it would guard every route and
 *                              offer no way to sign in
 *   OIDC_ISSUER_URL            Portal origin, e.g. https://portal.example.com. The sign-in
 *                              endpoints are discovered from it (see discoverPortal)
 *   OIDC_CLIENT_ID             public client id (default: ci-web-xr-scan) — must be
 *                              registered in Portal's PUBLIC_CLIENTS
 *   APP_BASE_URL               this app's stable public origin (Hub-injected). Unset, the origin the
 *                              request came in on: from a trusted proxy (Vite on this machine, or one in
 *                              HUB_TRUSTED_PROXY_CIDRS) its X-Forwarded-Proto and -Host, otherwise the
 *                              request's own scheme and Host (server/forwarded.ts)
 *   HUB_TRUSTED_PROXY_CIDRS    proxies besides loopback whose X-Forwarded-* headers are believed: for the
 *                              address above, the per-address budgets and a cookie's Secure flag. A
 *                              Companion Hub writes it (forwarded.ts says what it holds)
 *   PORTAL_OIDC_ALLOWED_EMAILS comma-separated account allowlist (empty = reject). Each account may edit every Place
 *                              on this server; the first is its owner (isOwnerEmail)
 *   PORTAL_OIDC_JWKS_URI       optional JWKS override (default: the discovered jwks_uri)
 *   PORTAL_OIDC_AUDIENCE       comma-separated accepted aud values (default: client id), for whoami's
 *                              Portal JWT only
 *   PORTAL_APPLIANCE_AUDIENCE  the appliance this server is, as a Portal token names it: `urn:ci:device:<id>`, or
 *                              the bare id, made into that URN. Outside a Companion Hub, pairing at
 *                              /authenticate/portal-pairing names the appliance without it (portal_pairing.ts). By
 *                              hand instead: add the server in CI-Portal as a Companion Scan server (User settings >
 *                              Self-hosted) and set this to the resource value it shows (README "Portal device tokens").
 *                              Both need a CI-Portal that has Companion Scan servers; until then the apps use the code
 *                              sign-in at /authenticate/device
 *   HUB_DEVICE_ID             the Hub's device id, which a Companion Hub writes into every app's env. Used as
 *                              `urn:ci:device:<HUB_DEVICE_ID>` when PORTAL_APPLIANCE_AUDIENCE is unset.
 *                              Which names the appliance, first hit wins: PORTAL_APPLIANCE_AUDIENCE, then HUB_DEVICE_ID,
 *                              then the pairing (kept in WORLDS_DIR/.portal-pairing, which is read at boot; the pairing
 *                              is held in memory and asked on every check, so pairing and Unpair on the pairing page
 *                              need no restart, and a change to the file by hand counts from the next start). A setting
 *                              that is set but names no appliance stops there. With none, no Portal token is accepted
 *                              on the data routes
 *   PORTAL_DEVICE_CLIENTS      comma-separated OAuth clients whose Portal tokens the data routes accept, matched
 *                              against `azp` (default: companion-unity-scan)
 *   SESSION_SECRET             HMAC key for the session cookie and the shells' tokens. Unset or blank,
 *                              the key main.ts keeps in the worlds folder (session_secret.ts), so
 *                              sessions outlast a restart; random per process if it could not keep one
 *
 * Portal device tokens (the PORTAL SIGN-IN CONTRACT, LOGIN-02). A Scan app on a headset or phone signs in at CI-Portal
 * itself, with the Portal's device grant (RFC 8628) as OAuth client companion-unity-scan, and sends the Portal's access
 * token as `Authorization: Bearer`, with no exchange. The data routes take it ({@link portalDeviceVerdict}) when its
 * signature is the Portal's (its JWKS) and its issuer this Portal; its `aud` names this server's appliance (above); its
 * `azp` is in PORTAL_DEVICE_CLIENTS; `email_verified` is true; and its email is on PORTAL_OIDC_ALLOWED_EMAILS, which
 * stays a second check as it is for every sign-in here: an empty list admits nobody. Only while sign-in is on. The Portal
 * puts an appliance in `aud` only for a person who can reach it, and checks again at every refresh; whether that alone
 * should let a person in, with no allowlist, is the owners' decision (open question 2 of the 2026-12-04 sign-in review).
 * The token lasts about an hour; the app refreshes it at the Portal, which this server never sees. This server's own
 * code sign-in (device_sign_in.ts) and its HMAC sessions keep working beside it.
 */
import type { Context, Hono } from 'hono'
import { createRemoteJWKSet, decodeJwt, type JSONWebKeySet, type JWTPayload, type JWTVerifyGetKey } from 'jose'
import { SCAN_DEVICE_CLIENT } from './browser_device_grant.ts'
import { registerQrSignIn } from './qr_sign_in.ts'
import { registerDeviceSignIn } from './device_sign_in.ts'
import { defaultForwardedView, type ForwardedView } from './forwarded.ts'
import { checkClaims, ML_DSA_65, MlDsaRequiredError, type PortalKeys, saysMlDsa, verifyPortalToken } from './portal_ml_dsa.ts'
import { pairedAudienceFor, PORTAL_PAIRING_PATH, registerPortalPairing } from './portal_pairing.ts'
import { budgetKey } from './public_gate.ts'
import { configuredSessionSecret } from './session_secret.ts'
import { isSessionRevoked, newSessionId, revokeSession } from './session_revocations.ts'
import { readTextCapped } from './wp-a-body.ts'
import { HitLimiter } from './wp-a-client-logs.ts'

// ── Config ────────────────────────────────────────────────────────────────────

export interface PortalAuthConfig {
  enabled: boolean
  issuerUrl: string
  clientId: string
  publicBaseUrl: string | null
  allowedEmails: string[]
  /** Optional JWKS override. Empty means the jwks_uri CI-Portal publishes. */
  jwksUri: string
  audience: string[]
  sessionSecret: string
  /** Session lifetime in seconds (default 7 days). */
  sessionTtlSec: number
  /**
   * The appliance this server is, as a Portal access token names it in `aud` (`urn:ci:device:<id>`), from its settings.
   * Null or left out: the pairing names it, if there is one and no setting is set ({@link portalDeviceAudience}); else no
   * Portal token is accepted on the data routes ({@link portalDeviceVerdict}).
   */
  applianceAudience?: string | null
  /**
   * The setting that names the appliance, whether or not its value can be one: PORTAL_APPLIANCE_AUDIENCE when it is set,
   * else HUB_DEVICE_ID when that is. Null or left out when neither is. A setting that is set wins over a pairing even when
   * it names no appliance, so a mistyped value is never quietly replaced by an older pairing.
   */
  applianceSetting?: 'PORTAL_APPLIANCE_AUDIENCE' | 'HUB_DEVICE_ID' | null
  /** Whether a Companion Hub runs this server (HUB_DEVICE_ID is set). The Hub lists it in the account, so it never pairs. */
  onHub?: boolean
  /** The OAuth clients whose Portal tokens the data routes accept, matched against `azp`. Left out: companion-unity-scan. */
  deviceClients?: string[]
  /**
   * Take only Portal tokens signed ML-DSA-65 (post-quantum), and refuse Ed25519 ones. On unless PORTAL_ML_DSA_REQUIRED=off,
   * which is for a CI-Portal that has no ML-DSA-65 key. The Portal signs every companion-unity-scan token that way.
   */
  requireMlDsa?: boolean
}

/** How CI-Portal names an appliance in a token's `aud` (CI-Portal applianceAudience.ts, Companion-Memory's copy). */
export const APPLIANCE_AUDIENCE_PREFIX = 'urn:ci:device:'

/** The one OAuth client every non-browser Scan app signs in at the Portal as (the PORTAL SIGN-IN CONTRACT). */
export const DEFAULT_DEVICE_CLIENTS: readonly string[] = ['companion-unity-scan']

/**
 * The appliance audience this server accepts, or null. PORTAL_APPLIANCE_AUDIENCE wins: a URN as it is, a bare id made
 * into `urn:ci:device:<id>`. Else HUB_DEVICE_ID, which a Companion Hub writes into every app's env, made into that URN.
 * The rule Companion-Memory follows (api/src/domains/auth/utils/applianceAudience.ts), so one token for a Hub opens the
 * Scan server and the Memory on it alike. A value with a space or a comma, or a URN that names nothing, is none.
 */
export function applianceAudienceFrom(configured: string | undefined, hubDeviceId: string | undefined): string | null {
  const own = configured?.trim() ?? ''
  if (own !== '') return asApplianceUrn(own)
  const hub = hubDeviceId?.trim() ?? ''
  return hub !== '' ? asApplianceUrn(hub) : null
}

function asApplianceUrn(value: string): string | null {
  if (/[\s,]/.test(value)) return null
  const urn = value.toLowerCase().startsWith('urn:') ? value : `${APPLIANCE_AUDIENCE_PREFIX}${value}`
  return urn.endsWith(':') ? null : urn
}

/** Which setting names the appliance, by the order {@link applianceAudienceFrom} reads them in: the first that is set. */
export function applianceSettingFrom(configured: string | undefined, hubDeviceId: string | undefined): PortalAuthConfig['applianceSetting'] {
  if ((configured?.trim() ?? '') !== '') return 'PORTAL_APPLIANCE_AUDIENCE'
  return (hubDeviceId?.trim() ?? '') !== '' ? 'HUB_DEVICE_ID' : null
}

/**
 * The session key when SESSION_SECRET is unset or blank: one per process, so every config built in
 * this process signs and checks with the same key. Drawing it per call split sign-in from the guard.
 * Random until main.ts hands over the key it keeps in the worlds folder (setFallbackSessionSecret).
 */
let fallbackSessionSecret = crypto.randomUUID() + crypto.randomUUID()

/**
 * Make `secret` the key of every config built from now on while SESSION_SECRET is unset or blank. main.ts
 * calls this once at boot with the kept key (session_secret.ts), before it builds the configs its routes use.
 */
export function setFallbackSessionSecret(secret: string): void {
  fallbackSessionSecret = secret
}

export function configFromEnv(env: (k: string) => string | undefined = (k) => process.env[k]): PortalAuthConfig {
  const issuerUrl = (env('OIDC_ISSUER_URL') ?? '').replace(/\/+$/, '')
  const clientId = env('OIDC_CLIENT_ID') ?? 'ci-web-xr-scan'
  return {
    enabled: env('PORTAL_OIDC_ENABLED') === '1' || env('PORTAL_OIDC_ENABLED') === 'true',
    issuerUrl,
    clientId,
    publicBaseUrl: env('APP_BASE_URL')?.replace(/\/+$/, '') ?? null,
    allowedEmails: (env('PORTAL_OIDC_ALLOWED_EMAILS') ?? '')
      .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    jwksUri: env('PORTAL_OIDC_JWKS_URI') ?? '',
    audience: (env('PORTAL_OIDC_AUDIENCE') ?? clientId)
      .split(',').map((s) => s.trim()).filter(Boolean),
    sessionSecret: configuredSessionSecret(env('SESSION_SECRET')) ?? fallbackSessionSecret,
    sessionTtlSec: 7 * 24 * 60 * 60,
    applianceAudience: applianceAudienceFrom(env('PORTAL_APPLIANCE_AUDIENCE'), env('HUB_DEVICE_ID')),
    applianceSetting: applianceSettingFrom(env('PORTAL_APPLIANCE_AUDIENCE'), env('HUB_DEVICE_ID')),
    onHub: (env('HUB_DEVICE_ID')?.trim() ?? '') !== '',
    deviceClients: listOf(env('PORTAL_DEVICE_CLIENTS')) ?? [...DEFAULT_DEVICE_CLIENTS],
    requireMlDsa: env('PORTAL_ML_DSA_REQUIRED')?.trim().toLowerCase() !== 'off',
  }
}

/** A comma-separated setting as its entries, or null when it is unset or holds none. */
function listOf(value: string | undefined): string[] | null {
  const entries = (value ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return entries.length > 0 ? entries : null
}

// ── CI-Portal metadata (OpenID Connect Discovery) ────────────────────────────

/** The part of CI-Portal's OpenID metadata this app uses. */
export interface PortalMetadata {
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  userinfoEndpoint: string
  jwksUri: string
  /** `discovered` when the Portal's own metadata was read; `default` when it could not be. */
  source: 'discovered' | 'default'
}

/**
 * Where CI-Portal's metadata may be published, in the order tried. The first is the OIDC Discovery 1.0
 * location. The second is where CI-Portal's Better-Auth serves it: its issuer is the bare origin, so the
 * document sits under /api/auth, not at the origin root, where the Hub answers with its web app.
 */
export function metadataUrls(issuerUrl: string): string[] {
  return [
    `${issuerUrl}/.well-known/openid-configuration`,
    `${issuerUrl}/api/auth/.well-known/openid-configuration`,
  ]
}

/** The paths CI-Portal has always been reached at. Used only when its metadata cannot be read. */
export function defaultMetadata(issuerUrl: string): PortalMetadata {
  return {
    issuer: issuerUrl,
    authorizationEndpoint: `${issuerUrl}/api/auth/oauth2/authorize`,
    tokenEndpoint: `${issuerUrl}/api/auth/oauth2/token`,
    userinfoEndpoint: `${issuerUrl}/api/auth/oauth2/userinfo`,
    jwksUri: `${issuerUrl}/api/auth/jwks`,
    source: 'default',
  }
}

/**
 * Accepts a metadata document only if it describes this issuer. Its issuer identifier must be the one
 * configured, and every endpoint it names must be on that origin, so a document cannot send the sign-in
 * or the code exchange anywhere else. Where it lists its methods, it must offer the code flow with PKCE
 * S256. Anything else is null.
 */
export function parseMetadata(doc: unknown, issuerUrl: string): PortalMetadata | null {
  if (!doc || typeof doc !== 'object') return null
  const d = doc as Record<string, unknown>
  if (typeof d.issuer !== 'string' || d.issuer.replace(/\/+$/, '') !== issuerUrl) return null
  const origin = new URL(issuerUrl).origin
  // undefined: not advertised. false: advertised, but not a URL on this origin.
  const endpoint = (key: string): string | undefined | false => {
    const value = d[key]
    if (value === undefined) return undefined
    try {
      return typeof value === 'string' && new URL(value).origin === origin ? value : false
    } catch {
      return false
    }
  }
  const authorization = endpoint('authorization_endpoint')
  const token = endpoint('token_endpoint')
  const userinfo = endpoint('userinfo_endpoint')
  const jwks = endpoint('jwks_uri')
  if (!authorization || !token || userinfo === false || jwks === false) return null
  const methods = d.code_challenge_methods_supported
  if (methods !== undefined && (!Array.isArray(methods) || !methods.includes('S256'))) return null
  const responseTypes = d.response_types_supported
  if (responseTypes !== undefined && (!Array.isArray(responseTypes) || !responseTypes.includes('code'))) return null
  const fallback = defaultMetadata(issuerUrl)
  return {
    issuer: issuerUrl,
    authorizationEndpoint: authorization,
    tokenEndpoint: token,
    userinfoEndpoint: userinfo ?? fallback.userinfoEndpoint,
    jwksUri: jwks ?? fallback.jwksUri,
    source: 'discovered',
  }
}

/** A published but incompatible discovery document must never select legacy endpoint defaults. */
const DISCOVERY_CONFLICT = 'Check the configured Portal issuer, sign-in endpoints and support for authorization code with PKCE S256.'
class IncompatiblePortal extends Error {
  constructor() { super(DISCOVERY_CONFLICT) }
}

/** Missing discovery (including a web app at the root) is supported for legacy Portals.
 * A JSON response is authoritative. Do not skip a conflict by probing a second mount. */
export async function discoverPortal(
  issuerUrl: string,
  fetchFn: typeof fetch,
): Promise<{ metadata: PortalMetadata; problem: string | null }> {
  const problems: string[] = []
  for (const url of metadataUrls(issuerUrl)) {
    try {
      const res = await fetchFn(url, { headers: { Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(5_000) })
      if (!res.ok) {
        await res.body?.cancel()
        problems.push(`${url} answered ${res.status}`)
        continue
      }
      // A path the Portal does not serve can come back as its web app's HTML. That is not a metadata document.
      if (!(res.headers.get('content-type') ?? '').toLowerCase().includes('json')) {
        await res.body?.cancel()
        problems.push(`${url} is not JSON`)
        continue
      }
      const metadata = parseMetadata(await res.json().catch(() => null), issuerUrl)
      if (!metadata) throw new IncompatiblePortal()
      return { metadata, problem: null }
    } catch (e) {
      if (e instanceof IncompatiblePortal) throw e
      problems.push(`${url}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { metadata: defaultMetadata(issuerUrl), problem: problems.join('; ') }
}

/** A successful read is kept for an hour; a failed one is tried again after a minute. */
const METADATA_TTL_MS = 60 * 60 * 1000
const METADATA_RETRY_MS = 60 * 1000

/**
 * The metadata for one issuer, read on first use and then on that schedule. Callers that arrive while a
 * read is in flight share it. Each read is logged, so the setup log says what this boot found.
 */
export function createMetadataCache(
  issuerUrl: string,
  fetchFn: typeof fetch,
  now: () => number = Date.now,
): () => Promise<PortalMetadata> {
  let current: { metadata: PortalMetadata | null; expiresAt: number } | null = null
  let inflight: Promise<PortalMetadata> | null = null
  const read = async (): Promise<PortalMetadata> => {
    let result: Awaited<ReturnType<typeof discoverPortal>>
    try {
      result = await discoverPortal(issuerUrl, fetchFn)
      // After observing a contradiction, require a fresh valid document to re-enable login.
      if (current?.metadata === null && result.problem) throw new IncompatiblePortal()
    } catch (error) {
      if (error instanceof IncompatiblePortal) {
        current = { metadata: null, expiresAt: now() + METADATA_RETRY_MS }
        console.warn('[portal-auth]', error.message)
      }
      throw error
    }
    const { metadata, problem } = result
    current = { metadata, expiresAt: now() + (problem ? METADATA_RETRY_MS : METADATA_TTL_MS) }
    if (problem) {
      console.warn(`[portal-auth] CI-Portal metadata not discovered (${problem}); using the default endpoints`)
    } else {
      console.log(`[portal-auth] CI-Portal metadata discovered for ${issuerUrl}`)
    }
    return metadata
  }
  return () => {
    if (current && current.expiresAt > now()) {
      return current.metadata ? Promise.resolve(current.metadata) : Promise.reject(new IncompatiblePortal())
    }
    inflight ??= read().finally(() => {
      inflight = null
    })
    return inflight
  }
}

// ── Small crypto helpers (PKCE, HMAC session) ────────────────────────────────

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** RFC 7636 S256 pair: verifier = base64url(32 random bytes), challenge = base64url(sha256(verifier)). */
export async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { verifier, challenge: b64url(new Uint8Array(digest)) }
}

export function createStateNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Equal length and equal bytes, with no early exit on the first difference. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'],
  )
}

export interface SessionClaims {
  sub: string
  email: string
  name?: string
  exp: number
  /**
   * The session's own id, which signing out ends (session_revocations.ts). Every session signed from this change on has
   * one; an older one has none and cannot be ended alone. A Portal device token's is `portal:<jti>`.
   */
  sid?: string
  /** Set on the claims of a Portal device token ({@link portalDeviceVerdict}), never on a session this server signs. */
  via?: 'portal-device'
}

/** A new session's claims carry an id of their own, so signing out can end that session alone (session_revocations.ts). */
function withNewSessionId(claims: SessionClaims): SessionClaims {
  return { ...claims, sid: newSessionId() }
}

export async function signSession(claims: SessionClaims, secret: string): Promise<string> {
  const payload = b64url(new TextEncoder().encode(JSON.stringify(claims)))
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode(payload))
  return `${payload}.${b64url(new Uint8Array(sig))}`
}

/** The claims of a session this server signed, while it has not expired and has not been signed out. */
export async function verifySession(token: string, secret: string): Promise<SessionClaims | null> {
  const claims = await signedPayload(token, await hmacKey(secret)) as SessionClaims | null
  if (!claims) return null
  if (typeof claims.exp !== 'number' || claims.exp * 1000 < Date.now()) return null
  if (typeof claims.sub !== 'string' || typeof claims.email !== 'string') return null
  if (claims.sid !== undefined && (typeof claims.sid !== 'string' || isSessionRevoked(claims.sid))) return null
  // Only a Portal token is read as one: a signed session never speaks for a Portal token, whatever its payload says.
  if (claims.via !== undefined) return null
  return claims
}

/** The JSON a `payload.signature` token carries, when `key` signed it. Says nothing yet about what the claims are. */
async function signedPayload(token: string, key: CryptoKey): Promise<Record<string, unknown> | null> {
  const dot = token.lastIndexOf('.')
  if (dot <= 0) return null
  const payload = token.slice(0, dot)
  const sigB64 = token.slice(dot + 1)
  // Recompute the MAC over the payload string itself and let WebCrypto do the
  // (timing-safe) comparison — never re-serialize the claims to compare.
  let sig: Uint8Array<ArrayBuffer>
  try {
    const raw = atob(sigB64.replace(/-/g, '+').replace(/_/g, '/'))
    sig = new Uint8Array(new ArrayBuffer(raw.length))
    for (let i = 0; i < raw.length; i++) sig[i] = raw.charCodeAt(i)
  } catch { return null }
  const valid = await crypto.subtle.verify('HMAC', key, sig, new TextEncoder().encode(payload))
  if (!valid) return null
  try {
    // The payload was signed as UTF-8 bytes; atob yields latin-1, so decode
    // through TextDecoder or any non-ASCII name comes back as mojibake.
    const raw = atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as unknown
    return claims !== null && typeof claims === 'object' ? claims as Record<string, unknown> : null
  } catch { return null }
}

// ── URL tokens (A-03) ─────────────────────────────────────────────────────────
//
// A media element, a download link and a WebSocket cannot send a header, so the app used to put its seven-day session
// in their URLs, where logs, history and shared links keep it. Now it puts a URL token there instead: a few minutes
// long, for one path and one use, signed with a key derived from the session key. The session guard accepts one only
// on the request it was made for, and nothing else accepts one at all.

/** What a URL token is for: a plain GET (or HEAD), or the GET that opens a WebSocket. */
export type UrlTokenUse = 'get' | 'socket'

export interface UrlTokenClaims {
  typ: 'url'
  sub: string
  email: string
  /** The path the token covers ({@link urlTokenCovers}). */
  path: string
  use: UrlTokenUse
  exp: number
  /** The id of the session it was made from: signing that session out ends the URL token too. */
  sid?: string
  /** `portal-device` when it was made from a Portal device token: it opens only while this server takes those. */
  via?: 'portal-device'
}

/** How long a URL token lives, at most. Never past the session it was made from. */
export const URL_TOKEN_TTL_SEC = 300
/** The longest path a URL token may name. */
const URL_TOKEN_MAX_PATH = 512
/** What POST /authenticate/url-token reads: a path and a use, well under this. */
const URL_TOKEN_MAX_BODY_BYTES = 4096

/**
 * The key URL tokens are signed with: an HMAC of a fixed label under the session key. It is never the session key, so
 * a URL token never passes as a session, and a session never passes as a URL token.
 */
async function urlTokenKey(secret: string): Promise<CryptoKey> {
  const derived = await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode('companion-scan url token v1'))
  return await crypto.subtle.importKey('raw', derived, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

export async function signUrlToken(claims: UrlTokenClaims, secret: string): Promise<string> {
  const payload = b64url(new TextEncoder().encode(JSON.stringify(claims)))
  const sig = await crypto.subtle.sign('HMAC', await urlTokenKey(secret), new TextEncoder().encode(payload))
  return `${payload}.${b64url(new Uint8Array(sig))}`
}

export async function verifyUrlToken(token: string, secret: string): Promise<UrlTokenClaims | null> {
  const claims = await signedPayload(token, await urlTokenKey(secret))
  if (!claims || claims['typ'] !== 'url') return null
  if (typeof claims['exp'] !== 'number' || claims['exp'] * 1000 < Date.now()) return null
  if (typeof claims['sub'] !== 'string' || typeof claims['email'] !== 'string') return null
  if (typeof claims['path'] !== 'string' || urlTokenPath(claims['path']) === null) return null
  if (claims['use'] !== 'get' && claims['use'] !== 'socket') return null
  if (claims['sid'] !== undefined && typeof claims['sid'] !== 'string') return null
  if (claims['via'] !== undefined && claims['via'] !== 'portal-device') return null
  return claims as unknown as UrlTokenClaims
}

/**
 * `path` when a URL token may name it, else null. It is a server path as a URL carries it: percent-encoded, already
 * normalised (no `.` or `..` segment, nothing the URL parser would change), with no query, fragment, backslash or
 * control character, and at most URL_TOKEN_MAX_PATH long. `/` alone would cover every route, and the sign-in routes
 * never take one, so neither is accepted.
 */
export function urlTokenPath(path: unknown): string | null {
  if (typeof path !== 'string' || path.length < 2 || path.length > URL_TOKEN_MAX_PATH) return null
  if (!path.startsWith('/') || path.startsWith('//')) return null
  if (/[\x00-\x20\x7f?#\\]/.test(path)) return null
  let normalised: string
  try {
    normalised = new URL(path, 'http://path.invalid').pathname
  } catch {
    return null
  }
  if (normalised !== path || path.startsWith('/authenticate')) return null
  return path
}

/**
 * Whether a URL token for `scope` covers a request for `pathname` (the request's own pathname, percent-encoded as it
 * came). It covers the path itself and the paths below it. A scope that ends in `.` covers every name that starts with
 * it, so one token opens the files of one scan (`/scans/<name>.` covers `<name>.las`, `<name>.dxf`, `<name>.json`), and
 * one that ends in `/` covers everything below that folder.
 */
export function urlTokenCovers(scope: string, pathname: string): boolean {
  if (pathname === scope) return true
  if (!pathname.startsWith(scope)) return false
  return scope.endsWith('/') || scope.endsWith('.') || pathname.charAt(scope.length) === '/'
}

/** What a request is, as a URL token's use: the GET that opens a WebSocket, a plain GET or HEAD, or neither. */
function requestUse(c: Context): UrlTokenUse | null {
  const upgrade = (c.req.header('upgrade') ?? '').toLowerCase() === 'websocket'
  if (c.req.method === 'GET' && upgrade) return 'socket'
  if ((c.req.method === 'GET' || c.req.method === 'HEAD') && !upgrade) return 'get'
  return null
}

/**
 * The account a URL token speaks for, when it was made for this request, the session it was made from has not been
 * signed out, and its account is still allowlisted. One made from a Portal device token opens only while this server
 * still takes those (an appliance audience, sign-in on), as the token it was made from would.
 */
async function urlTokenClaimsFor(c: Context, token: string, cfg: PortalAuthConfig): Promise<SessionClaims | null> {
  const claims = await verifyUrlToken(token, cfg.sessionSecret)
  if (!claims || !isAllowedEmail(cfg, claims.email)) return null
  if (claims.sid !== undefined && isSessionRevoked(claims.sid)) return null
  if (claims.via === 'portal-device' && portalDeviceAudience(cfg) === null) return null
  if (requestUse(c) !== claims.use) return null
  let pathname: string
  try {
    pathname = new URL(c.req.url).pathname
  } catch {
    return null
  }
  if (!urlTokenCovers(claims.path, pathname)) return null
  return {
    sub: claims.sub,
    email: claims.email,
    exp: claims.exp,
    ...(claims.sid !== undefined ? { sid: claims.sid } : {}),
    ...(claims.via !== undefined ? { via: claims.via } : {}),
  }
}

/**
 * The single authorization decision, so every entry point applies the same
 * gate. An empty allowlist authorizes nobody (documented fail-closed).
 */
export function isAllowedEmail(cfg: PortalAuthConfig, email: string | undefined | null): boolean {
  if (!email) return false
  return cfg.allowedEmails.includes(email.trim().toLowerCase())
}

/**
 * Whether `email` is the owner account of this server: the first on the allowlist, which is the one the person who set
 * the server up writes first. The rest of the list are editors (server/world/world_access.ts, `accountRole`).
 */
export function isOwnerEmail(cfg: PortalAuthConfig, email: string | undefined | null): boolean {
  return !!email && cfg.allowedEmails[0] === email.trim().toLowerCase()
}

/**
 * The claims of one token when it is a valid session of an allowlisted account, else null. The one test every reader of
 * a session applies: the guard below, whoami, and main.ts's world routes, which are sent a session as Bearer by a
 * signed-in shell and must not read it as a bad world token (F-05).
 */
export async function sessionClaimsFor(token: string, cfg: PortalAuthConfig): Promise<SessionClaims | null> {
  const claims = await verifySession(token, cfg.sessionSecret)
  return claims && isAllowedEmail(cfg, claims.email) ? claims : null
}

// ── Portal device tokens (the PORTAL SIGN-IN CONTRACT, LOGIN-02) ─────────────

/**
 * The audience a Portal token must name to be taken on the data routes, or null when none is taken: sign-in off, or no
 * appliance. First hit wins: PORTAL_APPLIANCE_AUDIENCE, then HUB_DEVICE_ID (applianceAudience), then the pairing with
 * the Companion Account, when no setting is set and it was made with this Portal (portal_pairing.ts). Asked on every
 * check, and the pairing is held in memory, so pairing and Unpair on the pairing page take effect without a restart; its
 * file is read only at boot.
 */
export function portalDeviceAudience(cfg: PortalAuthConfig): string | null {
  if (!signInEnabled(cfg)) return null
  if (cfg.applianceAudience) return cfg.applianceAudience
  return cfg.applianceSetting ? null : pairedAudienceFor(cfg.issuerUrl)
}

/** The clients whose Portal tokens the data routes take (PORTAL_DEVICE_CLIENTS). */
function deviceClientsOf(cfg: PortalAuthConfig): readonly string[] {
  return cfg.deviceClients && cfg.deviceClients.length > 0 ? cfg.deviceClients : DEFAULT_DEVICE_CLIENTS
}

/**
 * Whether a Bearer value says it is a Portal token made for one of the Scan apps. Nothing of it is checked: with sign-in off
 * there is no Portal here to check it with. So a caller may only read such a token as no credential, never as one.
 */
export function saysScanAppToken(token: string | undefined, cfg: PortalAuthConfig): boolean {
  try {
    const { azp } = decodeJwt(token ?? '')
    return typeof azp === 'string' && deviceClientsOf(cfg).includes(azp)
  } catch {
    return false
  }
}

/** The prefix of a Portal device token's session id: `portal:<jti>`. */
export const PORTAL_SESSION_ID_PREFIX = 'portal:'

/**
 * Each Portal's signing keys, one set for each issuer and JWKS override, shared by every config built for it: the guard's,
 * whoami's and main.ts's world routes'. jose caches the keys it fetches inside a set, and fetches again for a key id it
 * does not know, no more often than its cooldown.
 */
const portalKeySets = new Map<string, PortalKeys>()

function portalKeySetId(cfg: Pick<PortalAuthConfig, 'issuerUrl' | 'jwksUri'>): string {
  return `${cfg.issuerUrl}|${cfg.jwksUri}`
}

/** The Portal's published keys: PORTAL_OIDC_JWKS_URI, else the jwks_uri its metadata names (discoverPortal). */
function remotePortalKeys(issuerUrl: string, jwksUri: string): PortalKeys {
  const metadata = jwksUri ? null : createMetadataCache(issuerUrl, fetch)
  let remote: { url: string; keys: ReturnType<typeof createRemoteJWKSet> } | null = null
  const published = async () => {
    const url = jwksUri || (await metadata!()).jwksUri
    if (remote === null || remote.url !== url) remote = { url, keys: createRemoteJWKSet(new URL(url)) }
    return remote.keys
  }
  return { ed25519: async (header, token) => await (await published())(header, token), mlDsa: published }
}

function portalKeysFor(cfg: PortalAuthConfig): PortalKeys {
  const id = portalKeySetId(cfg)
  let keys = portalKeySets.get(id)
  if (!keys) {
    keys = remotePortalKeys(cfg.issuerUrl, cfg.jwksUri)
    portalKeySets.set(id, keys)
  }
  return keys
}

/**
 * Tests: check this Portal's tokens against `keys` (jose's createLocalJWKSet of keys the test made) instead of fetching
 * its JWKS. `mlDsaKeys` are the ML-DSA-65 ones, which jose 5 cannot hold. Null goes back to fetching.
 */
export function usePortalKeys(
  cfg: Pick<PortalAuthConfig, 'issuerUrl' | 'jwksUri'>,
  keys: JWTVerifyGetKey | null,
  mlDsaKeys: JSONWebKeySet['keys'] = [],
): void {
  if (keys) {
    portalKeySets.set(portalKeySetId(cfg), {
      ed25519: keys,
      mlDsa: async () => ({ jwks: () => ({ keys: mlDsaKeys }), reload: async () => {}, fresh: true, coolingDown: true }),
    })
  }
  else portalKeySets.delete(portalKeySetId(cfg))
}

/** Said once: anyone can send a token with the older signature, so a line for each would let them fill the log. */
let saidMlDsaRequired = false
function warnMlDsaRequired(e: MlDsaRequiredError): void {
  if (saidMlDsaRequired) return
  saidMlDsaRequired = true
  console.warn(`[portal-auth] refused a Portal token: ${e.message}`)
}

/** What one Bearer value is as a Portal device token: the person it speaks for, a token this server refuses, or not one. */
export type PortalDeviceVerdict = { claims: SessionClaims } | { refused: string } | null

/**
 * Reads a Bearer value as a Portal access token for this server's appliance. Null when it is not one this server can
 * take: no appliance audience (or sign-in off), not a JWT, an `aud` that does not name this appliance, a signature that
 * is not the Portal's or not of the kind `requireMlDsa` asks for, another issuer, an expired token, or one signed out here
 * (session_revocations.ts). `refused` when it is one, but its client, its email's verification or the allowlist say no.
 * Otherwise the person, with `exp` the token's own, so nothing made from it (a URL token) outlives it.
 */
export async function portalDeviceVerdict(token: string, cfg: PortalAuthConfig): Promise<PortalDeviceVerdict> {
  const audience = portalDeviceAudience(cfg)
  if (audience === null || token.split('.').length !== 3) return null
  // Read before any key is fetched: a token that names another appliance, or none, is not for this server whoever
  // signed it, and a stranger's junk never makes this server call the Portal.
  let unverified: JWTPayload
  try {
    unverified = decodeJwt(token)
  } catch {
    return null
  }
  const named = Array.isArray(unverified.aud) ? unverified.aud : [unverified.aud]
  if (!named.includes(audience)) return null
  let payload: JWTPayload
  try {
    payload = await verifyPortalToken(token, portalKeysFor(cfg), deviceClaimRules(cfg, audience), cfg.requireMlDsa === true)
  } catch (e) {
    if (e instanceof MlDsaRequiredError) warnMlDsaRequired(e)
    return null
  }
  return deviceClaimsVerdict(payload, cfg)
}

/**
 * What a Portal device token's claims must say. The metadata names the bare origin as issuer, and the Better-Auth jwt
 * plugin puts `${origin}/api/auth` in iss, so both name this Portal, as in whoami. `exp` is required: a token without one
 * would never end.
 */
function deviceClaimRules(cfg: PortalAuthConfig, audience: string) {
  return { issuer: [cfg.issuerUrl, `${cfg.issuerUrl}/api/auth`], audience, requiredClaims: ['exp', 'sub'] }
}

/** The person a Portal device token speaks for, once its signature and {@link deviceClaimRules} have been checked. */
function deviceClaimsVerdict(payload: JWTPayload, cfg: PortalAuthConfig): PortalDeviceVerdict {
  if (typeof payload.sub !== 'string' || payload.sub === '' || typeof payload.exp !== 'number') return null
  const jti = typeof payload.jti === 'string' && payload.jti !== '' ? payload.jti : null
  const sid = jti === null ? null : `${PORTAL_SESSION_ID_PREFIX}${jti}`
  if (sid !== null && isSessionRevoked(sid)) return null
  const azp = payload['azp']
  if (typeof azp !== 'string' || !deviceClientsOf(cfg).includes(azp)) {
    return { refused: `its client (${typeof azp === 'string' ? azp.slice(0, 64) : 'none'}) is not in PORTAL_DEVICE_CLIENTS` }
  }
  // Authorizing on an email the Portal has not verified is the account-takeover path the web sign-in closes (below):
  // absent counts as unverified.
  const email = typeof payload['email'] === 'string' ? payload['email'] : ''
  if (email === '' || payload['email_verified'] !== true) return { refused: 'its email is not verified' }
  // The allowlist stays a second check, fail-closed as for every other sign-in (the contract; COMPANION_HUB.md).
  if (!isAllowedEmail(cfg, email)) return { refused: 'its email is not on PORTAL_OIDC_ALLOWED_EMAILS' }
  const name = typeof payload['name'] === 'string' ? payload['name'] : undefined
  return {
    claims: {
      sub: payload.sub,
      email,
      ...(name !== undefined ? { name } : {}),
      exp: payload.exp,
      ...(sid !== null ? { sid } : {}),
      via: 'portal-device',
    },
  }
}

/** The claims of a Portal device token this server takes, else null. */
async function portalDeviceClaimsFor(token: string, cfg: PortalAuthConfig): Promise<SessionClaims | null> {
  const verdict = await portalDeviceVerdict(token, cfg)
  return verdict !== null && 'claims' in verdict ? verdict.claims : null
}

/**
 * Who a Bearer value speaks for: a session this server signed, for an allowlisted account ({@link sessionClaimsFor}), or
 * a Portal device token ({@link portalDeviceVerdict}). The guard, the URL tokens and main.ts's world routes read a Bearer
 * value through this, so the three accept the same tokens.
 */
export async function bearerClaimsFor(token: string, cfg: PortalAuthConfig): Promise<SessionClaims | null> {
  return (await sessionClaimsFor(token, cfg)) ?? (await portalDeviceClaimsFor(token, cfg))
}

/**
 * One line for the boot log: which Portal tokens the data routes take, or why they take none. A pairing made or removed
 * later changes what is taken without a restart; the pairing page says what is in effect then (portal_pairing.ts).
 */
export function portalDeviceTokensLine(cfg: PortalAuthConfig): string {
  const audience = portalDeviceAudience(cfg)
  if (!signInEnabled(cfg)) return 'Portal device tokens are off: sign-in is off.'
  const pairingPage = `${cfg.publicBaseUrl || ''}${PORTAL_PAIRING_PATH}`
  if (audience === null) {
    if (cfg.applianceSetting) {
      // Set, but to nothing a token can name: it still wins, so the pairing is not read either (portalDeviceAudience).
      return `Portal device tokens are off on the data routes: ${cfg.applianceSetting} is set but names no appliance ` +
        '(urn:ci:device:<id>, or the bare id, with no space or comma). Fix it or remove it, and restart.'
    }
    // Outside a Hub the value comes from the Portal, so the line says where to get it, not only what to set.
    return 'Portal device tokens are off on the data routes: this server does not know its appliance. A Companion Hub ' +
      'sets HUB_DEVICE_ID; elsewhere, with a CI-Portal that has Companion Scan servers, pair this server with the ' +
      `Companion Account at ${pairingPage}, or add it there by hand (User settings > Self-hosted, as a Companion Scan ` +
      'server) and set PORTAL_APPLIANCE_AUDIENCE to the resource value it shows. The code sign-in at ' +
      '/authenticate/device works either way, and is the apps’ way in until CI-Portal has them.'
  }
  const allowlist = cfg.allowedEmails.length > 0
    ? `for the ${cfg.allowedEmails.length} account(s) on PORTAL_OIDC_ALLOWED_EMAILS`
    : 'but PORTAL_OIDC_ALLOWED_EMAILS is empty, which admits nobody'
  const paired = cfg.applianceAudience ? '' : ` (paired with the Companion Account; unpair at ${pairingPage})`
  return `Portal device tokens are taken on the data routes for ${audience}${paired} from ${deviceClientsOf(cfg).join(', ')}, ${allowlist}.`
}

/**
 * A browser device grant carries the claims of the Portal token it came from,
 * sealed by this Scan server once it has checked the token. The token itself
 * stays out: signed ML-DSA-65 it is about 5 KB, and a browser drops a cookie
 * over 4 KB. Recheck issuer, audience, client, email, allowlist, revocation and
 * expiry on every use. A raw JWT cookie is never accepted. This envelope cannot
 * approve another sign-in or become a seven-day Scan session.
 */
const PORTAL_COOKIE_PREFIX = 'device:'
async function portalBrowserCookie(token: string, cfg: PortalAuthConfig) {
  const alg = saysMlDsa(token) ? ML_DSA_65 : 'EdDSA'
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ grant: decodeJwt(token), alg })))
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(cfg.sessionSecret), new TextEncoder().encode(payload))
  return PORTAL_COOKIE_PREFIX + payload + '.' + b64url(new Uint8Array(signature))
}

async function portalBrowserGrant(value: string, cfg: PortalAuthConfig) {
  if (!value.startsWith(PORTAL_COOKIE_PREFIX)) return null
  const sealed = await signedPayload(value.slice(PORTAL_COOKIE_PREFIX.length), await hmacKey(cfg.sessionSecret))
  const audience = portalDeviceAudience(cfg)
  if (!sealed?.grant || typeof sealed.grant !== 'object' || audience === null) return null
  if (cfg.requireMlDsa === true && sealed.alg !== ML_DSA_65) return null
  try {
    const verdict = deviceClaimsVerdict(checkClaims(sealed.grant as JWTPayload, deviceClaimRules(cfg, audience)), cfg)
    return verdict !== null && 'claims' in verdict ? verdict.claims : null
  } catch {
    return null
  }
}

/**
 * The Companion Account session a request carries in a header: the session cookie in a browser, or the Bearer token of an
 * app, which is this server's session or a Portal device token ({@link bearerClaimsFor}). Never one in the URL. The
 * cookie must be issued by this server. The world routes ask it too, to give the account a role there
 * (server/world/world_access.ts).
 */
export async function headerSessionFor(c: HeaderReader, cfg: PortalAuthConfig): Promise<SessionClaims | null> {
  const sess = cookie(c, SESSION_COOKIE)
  if (sess) {
    const claims = sess.startsWith(PORTAL_COOKIE_PREFIX) ? await portalBrowserGrant(sess, cfg) : await sessionClaimsFor(sess, cfg)
    if (claims) return claims
  }
  const auth = c.req.header('authorization')
  return auth?.startsWith('Bearer ') ? await bearerClaimsFor(auth.slice(7), cfg) : null
}

/**
 * Who is calling, as a Companion Account: a session in a header ({@link headerSessionFor}), or a URL token in the `token`
 * query parameter, for the media and WebSocket URLs that cannot carry a header. A URL token counts only on the path and
 * for the use it was made for. A session in the query counts for nothing (A-03). Only an allowlisted email counts.
 */
export async function scanSessionFor(c: Context, cfg: PortalAuthConfig): Promise<SessionClaims | null> {
  const session = await headerSessionFor(c, cfg)
  if (session) return session
  const queryToken = c.req.query('token')
  return queryToken ? await urlTokenClaimsFor(c, queryToken, cfg) : null
}

/**
 * The body of the 401 a request with no Companion session gets where one is needed. `code` lets an app tell it from a 401
 * that asks for something else (a world's owner token). The guard below sends it. So do a world's reads with sign-in on,
 * to a caller with neither a session nor a token of that world (server/world/world_access.ts).
 */
export const NEEDS_SESSION = { error: 'Sign in with your Companion Account to use this Scan.', code: 'needs-session' } as const

/**
 * Middleware for the Scan's own API: a request without an allowlisted Companion session gets a 401, {@link NEEDS_SESSION}.
 *
 * `admit` lets one kind of request through without a session, and is asked first. main.ts passes the 4D clip contract
 * (`isPersonClipFetch`): the off-box 4d-capture service has no Companion Account, and fetches a take's clips and pose
 * tracks with its own token.
 */
export function requireScanSession(cfg: PortalAuthConfig, admit?: (c: Context) => boolean) {
  return async (c: Context, next: () => Promise<void>): Promise<Response | void> => {
    if (admit?.(c)) {
      await next()
      return
    }
    const claims = await scanSessionFor(c, cfg)
    if (!claims) return c.json(NEEDS_SESSION, 401)
    await next()
  }
}

/** The methods a request may use to read. Every other one can change something. */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** What the browser's `Sec-Fetch-Site` may say for a request this server's own pages made, or one a person started. */
const OWN_FETCH_SITES = new Set(['same-origin', 'none'])

/**
 * Whether a request is a write that another origin made in a signed-in browser, with the session cookie as its only
 * credential. The cookie is SameSite=Lax, which keeps it off a post from another site but not from another origin of the
 * same site. Every app on a Companion Hub is a subdomain of one parent domain that is not a public suffix. Every app
 * opened on the Hub's LAN address is on the same host. So any other app there could make this browser upload, ingest or
 * queue work as its person, with a multipart or empty body that needs no CORS preflight.
 *
 * The browser says where a request came from in `Sec-Fetch-Site` (Fetch Metadata). When that header is there, it decides.
 * A browser sends it only to an https or localhost address, though. A page and a Scan on plain http (an app opened on a
 * Hub's LAN port) bring Origin alone, so then Origin decides: a write whose Origin is not one `ownOrigin` accepts is
 * refused. So is `Origin: null`. Comparing Origin with Host is sound in that case only: the tunnel that rewrites Host
 * on a Hub is https, so a browser behind it brings Fetch Metadata. A request with neither header is let through: it is
 * not a browser's (the apps' native HTTP, a script, the 4D service). A world token in `?token=` does not change that,
 * because the cookie would still give the request its account's role on the world (main.ts accountOf).
 *
 * A Bearer header lets a write through only when the browser marks it `cross-site`: an app's page (capacitor://localhost,
 * https://localhost, tauri://localhost) is another site, where a SameSite=Lax cookie never rides in any case. Anywhere
 * else the header proves nothing. The session lookup reads the cookie before the header (headerSessionFor), so the header
 * would not be the credential used. And an origin the CORS layer admits passes the preflight for it and could send any
 * value at all: another port of the tailnet host, or with ALLOW_DEV_ORIGINS=1 any private-network address on any port.
 */
function isCrossOriginCookieWrite(c: Context, ownOrigin: (origin: string, c: Context) => boolean): boolean {
  if (READ_METHODS.has(c.req.method.toUpperCase())) return false
  if (!cookie(c, SESSION_COOKIE)) return false
  const site = c.req.header('sec-fetch-site')?.trim().toLowerCase()
  if (site) {
    if (OWN_FETCH_SITES.has(site)) return false
    return !(site === 'cross-site' && /^Bearer\s+\S/i.test(c.req.header('authorization') ?? ''))
  }
  const origin = c.req.header('origin')?.trim()
  if (!origin) return false
  return origin === 'null' || !ownOrigin(origin, c)
}

/**
 * Middleware for every route: refuses {@link isCrossOriginCookieWrite} with a 403, `code: 'cross-origin-write'`, before any
 * guard or handler reads the cookie. `ownOrigin` says whether an Origin header names this Scan's own page; main.ts answers
 * it with the origin the request reached, APP_BASE_URL and ALLOWED_ORIGIN_PREFIX, each matched whole. The page that sent a
 * refused write cannot read the answer; the code is for the logs and the tests.
 */
export function refuseCrossOriginCookieWrites(ownOrigin: (origin: string, c: Context) => boolean) {
  return async (c: Context, next: () => Promise<void>): Promise<Response | void> => {
    if (isCrossOriginCookieWrite(c, ownOrigin)) {
      return c.json({ error: 'A page on another site cannot change this Scan with your sign-in. Open the Scan itself and try again.', code: 'cross-origin-write' }, 403)
    }
    await next()
  }
}

/** Whether the request carries `Authorization: Bearer <expected>`, compared in constant time. An empty `expected` matches nothing. */
export function bearerMatches(c: Context, expected: string): boolean {
  if (!expected) return false
  const auth = c.req.header('authorization') ?? ''
  const match = /^Bearer\s+(.+)$/i.exec(auth)
  return match !== null && sameText(match[1].trim(), expected)
}

/** The two routes the 4d-capture service fetches a take from: a clip, and the camera track beside it. Nothing else. */
const PERSON_CLIP_PATH = /^\/sessions\/sess-[a-z0-9-]+\/(clip\/clip\.(mp4|webm)|pose-track\.json)$/

/**
 * The 4D clip contract (wave 14, with server/person4d/person_4d.ts and subsystems/4d-capture/): the off-box
 * 4d-capture service fetches `clip.url` and `poseTrackUrl` with `Authorization: Bearer <FDANYONE_TOKEN>`. With the
 * session guard on, that token, and only on a GET (or HEAD) of exactly those two routes, stands in for a session.
 * `token` is FDANYONE_TOKEN; unset, nothing is admitted this way.
 */
export function isPersonClipFetch(c: Context, token: string): boolean {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return false
  return PERSON_CLIP_PATH.test(c.req.path) && bearerMatches(c, token)
}

/**
 * Open-redirect guard: only same-origin relative paths survive.
 *
 * Pattern-matching alone is not enough. The WHATWG URL parser strips ASCII
 * tab/CR/LF *before* parsing, so "/\t/evil.example" — which passes a naive
 * startsWith('//') check — is resolved by the browser as protocol-relative and
 * lands on https://evil.example/. Reject control characters outright, then
 * normalize through the parser and re-serialize, so backslash and dot tricks
 * are canonicalized away instead of enumerated.
 */
export function safeRelativePath(p: string | undefined | null): string | null {
  if (!p) return null
  if (/[\x00-\x1f\x7f]/.test(p)) return null
  if (!p.startsWith('/') || p.startsWith('//') || p.startsWith('/\\')) return null
  if (p.includes('://')) return null
  const SENTINEL = 'http://local.invalid'
  let u: URL
  try {
    u = new URL(p, SENTINEL)
  } catch {
    return null
  }
  // Anything that escaped the sentinel origin was not a relative path.
  if (u.origin !== SENTINEL) return null
  return `${u.pathname}${u.search}${u.hash}`
}

// ── Route registration ────────────────────────────────────────────────────────

/**
 * Where a browser sign-in ends when it was started by visiting /authenticate/oidc with no return address of its own
 * (`?redirect=`, kept in a cookie for the round trip to CI-Portal): the default world's editor. Fixed, and with no token: the
 * session cookie the callback has just set is what the editor works from.
 */
export const DIRECT_SIGN_IN_PATH = '/editor?world=default'

export interface PortalAuthDeps {
  /** Carries discovery and the Portal's token and userinfo calls. Tests pass a stub. */
  fetch?: typeof fetch
  /**
   * The clock for code sign-ins (device_sign_in.ts): their five minutes and the poll interval; and for pairing
   * (portal_pairing.ts): its state's ten minutes. Tests pass their own.
   */
  now?: () => number
  /**
   * Reads who the client is behind a proxy (forwarded.ts): its address, whether it came over HTTPS, and the origin it
   * opened. main.ts passes the proxies HUB_TRUSTED_PROXY_CIDRS names and the host names the API answers to. Left out,
   * loopback is trusted and a forwarded host must be one every install answers to.
   */
  forwarded?: ForwardedView
  /**
   * Whether the server answers a URL path with the pairing page, for its framing rule (qr_sign_in.ts). main.ts asks its
   * static handler, so `//pair.html` counts. Left out, only `/pair.html` does.
   */
  servesPairingPage?: (pathname: string) => Promise<boolean>
}

const STATE_COOKIE = 'oidc_state'
const PKCE_COOKIE = 'oidc_pkce'
const REDIRECT_COOKIE = 'oidc_redirect'
export const SESSION_COOKIE = 'cs_session'
const SHELL_CHALLENGE_COOKIE = 'oidc_shell'
const HANDSHAKE_TTL_SEC = 600
/**
 * Where a shell sign-in ends. Fixed, never read from the request, so the redirect cannot be aimed
 * elsewhere. It is the app's bundle id, registered as a URL scheme in mobile/ios and mobile/android.
 * Keep it in step with SHELL_RETURN_PREFIX in src/shared/shell-sign-in.ts.
 */
export const SHELL_RETURN_URL = 'com.companionintelligence.scan://auth'
export const SHELL_EIGHTHWALL_RETURN_URL = 'com.companionintelligence.scan.eighthwall://auth'
export const SHELL_WEBXR_RETURN_URL = 'com.companionintelligence.scan.webxr://auth'
/**
 * Where a desktop app sign-in ends: the desktop app's own URL scheme, registered by its installers
 * (desktop/src-tauri/tauri.conf.json, plugins.deep-link). Fixed like SHELL_RETURN_URL; the request
 * only chooses between the two. Keep it in step with DESKTOP_RETURN_PREFIX in
 * src/shared/shell-sign-in.ts.
 */
export const DESKTOP_RETURN_URL = 'computer.ci.scan.desktop://auth'
/**
 * Where a Quest app sign-in ends: the Quest app's own URL scheme, registered by an intent filter in
 * meta/ (wave 13 ticket 0010). Fixed like the two above; the request only chooses which. The app opens
 * the sign-in in the system browser and sends the token it exchanges as `Authorization: Bearer`. Keep it in
 * step with the Quest app's own copy, SignInReturn.PREFIX (meta/app/.../quest/auth/SignInReturn.kt).
 */
export const QUEST_RETURN_URL = 'com.companionintelligence.scan.quest://auth'
/**
 * Set beside the shell challenge when an app other than the phone app started the sign-in: its `shell`
 * value (`desktop`, `quest`), so the callback knows which fixed URL to end in. The phone app's sign-in
 * sets none and is unchanged.
 */
const SHELL_APP_COOKIE = 'oidc_shell_app'
/**
 * The app's own `state`, when it sent one beside its challenge. The callback hands it back with the code, so the
 * app can tell the return of the sign-in it started from a link to its URL scheme, which any web page can open
 * (A-11). An app that sends none (the Quest app) gets its return without one, as before.
 */
const SHELL_STATE_COOKIE = 'oidc_shell_state'

/**
 * The app a shell sign-in returns to: `shell=1` is the phone app (the value it has always sent),
 * `shell=desktop` the desktop app, `shell=quest` the Quest app. Any other value is a web sign-in.
 * The answer is always one of the three constants, never anything taken from the request.
 */
export function shellReturnFor(shell: string | undefined | null): string | null {
  if (shell === '1') return SHELL_RETURN_URL
  if (shell === 'desktop') return DESKTOP_RETURN_URL
  if (shell === 'quest') return QUEST_RETURN_URL
  if (shell === '8thwall') return SHELL_EIGHTHWALL_RETURN_URL
  if (shell === 'webxr') return SHELL_WEBXR_RETURN_URL
  return null
}
/** How long the one-time code from a shell sign-in waits to be exchanged. */
const SHELL_CODE_TTL_MS = 60_000
/**
 * What POST /authenticate/shell/exchange accepts. The route is open before sign-in, so a stranger can
 * call it. A real body is a code and a verifier, about 110 bytes, and a sign-in makes one request.
 * The budget is per client address (forwarded.ts), and is never charged to a request that names a
 * live code: see the handler.
 */
const SHELL_EXCHANGE_MAX_BODY_BYTES = 4096
const SHELL_EXCHANGE_MAX_PER_WINDOW = 60
const SHELL_EXCHANGE_WINDOW_MS = 60_000
/** A PKCE verifier or challenge: 32 random bytes, base64url, 43 characters. */
const PKCE_SHAPE = /^[A-Za-z0-9_-]{43}$/

/** What reading a header takes of a request: a Hono context, or the part of one a world route hands on. */
export interface HeaderReader {
  req: { header(name: string): string | undefined }
}

function cookie(c: HeaderReader, name: string): string | null {
  const header = c.req.header('cookie') ?? ''
  for (const part of header.split(/;\s*/)) {
    const eq = part.indexOf('=')
    if (eq > 0 && part.slice(0, eq) === name) {
      const raw = part.slice(eq + 1)
      // A malformed percent-escape must not throw: an attacker-set (or merely
      // corrupted) cookie would otherwise surface as a 500 from the error
      // handler and wedge sign-in until the browser is cleared.
      try {
        return decodeURIComponent(raw)
      } catch {
        return raw
      }
    }
  }
  return null
}

/**
 * Sets a cookie, Secure when `secure` says the browser's connection is HTTPS. The caller decides from the request as
 * forwarded.ts reads it, never from an X-Forwarded-Proto a client could send straight to this port: a cookie a browser
 * gets over HTTPS must not then go out over plain HTTP, and a Secure cookie sent to a plain-HTTP page is dropped.
 */
function setCookie(c: Context, name: string, value: string, maxAgeSec: number, secure: boolean, path = '/') {
  c.header('Set-Cookie',
    `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${maxAgeSec}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`,
    { append: true })
}

function clearCookie(c: Context, name: string, path = '/') {
  c.header('Set-Cookie', `${name}=; Path=${path}; Max-Age=0; HttpOnly; SameSite=Lax`, { append: true })
}

/**
 * This app's origin as the person reached it, for the redirect_uri and the device sign-in address: APP_BASE_URL when it
 * is set; otherwise the origin the request came in on (forwarded.ts), which through Vite on this machine is the HTTPS
 * page the person opened, and for a request that reached this port from another machine, its own scheme and Host.
 */
export function resolveBaseUrl(c: Context, cfg: PortalAuthConfig, forwarded: ForwardedView): string {
  if (cfg.publicBaseUrl) return cfg.publicBaseUrl
  return forwarded.read(c).origin
}

/** True only when the master switch is on AND an issuer is set. This is what GET /authenticate/status reports. */
export function signInEnabled(cfg: PortalAuthConfig): boolean {
  return cfg.enabled && cfg.issuerUrl !== ''
}

/**
 * Why this sign-in configuration cannot start, or null. Sign-in switched on with no issuer would install the session
 * guard and strict world auth (main.ts) while registering no sign-in route, so no request could ever get in (F-11).
 * main.ts asks this at boot and stops with the message rather than serve a guard nobody can pass.
 */
export function portalConfigProblem(cfg: PortalAuthConfig): string | null {
  if (cfg.enabled && cfg.issuerUrl === '') {
    return 'PORTAL_OIDC_ENABLED is on but OIDC_ISSUER_URL is empty, so nobody could sign in while every data route ' +
      'requires it. Set OIDC_ISSUER_URL to the CI-Portal origin, or turn PORTAL_OIDC_ENABLED off.'
  }
  return null
}

export function registerPortalAuth(app: Hono, cfg: PortalAuthConfig, deps: PortalAuthDeps) {
  // Registered before the early return below, and nothing else on this path is:
  // a stock install must be able to say sign-in is off, and this route says only that.
  app.get('/authenticate/status', (c) => c.json({ enabled: signInEnabled(cfg) }))
  if (!cfg.enabled) {
    // An editor checking a queue destination can explicitly ask for an empty answer.
    // Older clients use a missing route to mean there is no account on this server.
    app.get('/authenticate/whoami', (c) => {
      if (c.req.query('optional') !== '1') return c.notFound()
      c.header('Cache-Control', 'private, no-store')
      return c.body(null, 204)
    })
    return
  }
  if (!cfg.issuerUrl) {
    // main.ts stops at boot before this (portalConfigProblem). A caller that does not ask gets no route either.
    console.warn(`[portal-auth] ${portalConfigProblem(cfg)}`)
    return
  }
  console.log(`[portal-auth] Companion Account sign-in enabled (issuer ${cfg.issuerUrl}, client ${cfg.clientId})`)
  console.log(`[portal-auth] ${portalDeviceTokensLine(cfg)}`)
  const portalFetch = deps.fetch ?? fetch
  const forwarded = deps.forwarded ?? defaultForwardedView()
  const metadata = createMetadataCache(cfg.issuerUrl, portalFetch)
  // Read at boot, so the setup log says what CI-Portal offered before anyone signs in.
  void metadata().catch(() => { /* A conflict is logged and blocks sign-in until corrected. */ })
  // One JWKS set per URL: jose caches the keys it has fetched inside the set.
  let jwksSet: { url: string; keys: ReturnType<typeof createRemoteJWKSet> } | null = null
  const jwksFor = (url: string) => {
    const current = jwksSet
    if (current && current.url === url) return current.keys
    const keys = createRemoteJWKSet(new URL(url))
    jwksSet = { url, keys }
    return keys
  }
  // One-time codes from shell sign-ins, waiting for the shell to exchange them. In memory on purpose:
  // a code lives for a minute, and a restart only sends the shell back to sign in again.
  const shellCodes = new Map<string, { challenge: string; claims: SessionClaims; expiresAt: number }>()
  const sweepShellCodes = () => {
    const now = Date.now()
    for (const [code, entry] of shellCodes) if (entry.expiresAt < now) shellCodes.delete(code)
  }

  // The Portal tokens browsers signed in with, by session id, to revoke at the Portal on sign-out: the cookie holds only
  // their claims (portalBrowserCookie). In memory on purpose. After a restart, signing out ends the session here and the
  // Portal is not told; the token, which no browser ever had, lapses within the hour. Each took an approval at the Portal.
  const browserTokens = new Map<string, { token: string; expiresAt: number }>()

  // Sign in with a code (device_sign_in.ts). The approving browser uses the web sign-in below; the device collects the
  // same signed session a shell exchange hands out. The approval page reads the session cookie only, never a Bearer
  // header or `?token=`, so a link cannot carry someone's session into it, and a Portal token of an hour never becomes a
  // session of seven days.
  registerQrSignIn(app, {
    portalFetch,
    portal: () => {
      const audience = portalDeviceAudience(cfg)
      if (!audience || !deviceClientsOf(cfg).includes(SCAN_DEVICE_CLIENT)) return undefined
      try {
        const issuer = new URL(cfg.issuerUrl)
        if (issuer.protocol !== 'https:' || issuer.origin !== cfg.issuerUrl) return undefined
        return { origin: issuer.origin, audience }
      } catch { return undefined }
    },
    browserToken: async (mode, token) => {
      if (mode === 'server') {
        const claims = await sessionClaimsFor(token, cfg)
        return claims ? { cookie: token, exp: claims.exp } : null
      }
      const claims = await portalDeviceClaimsFor(token, cfg)
      if (!claims?.sid || decodeJwt(token).azp !== SCAN_DEVICE_CLIENT) return null
      const value = await portalBrowserCookie(token, cfg)
      if (value.length >= 3800) return null
      const now = Date.now()
      for (const [sid, kept] of browserTokens) if (kept.expiresAt < now) browserTokens.delete(sid)
      browserTokens.set(claims.sid, { token, expiresAt: claims.exp * 1000 })
      return { cookie: value, exp: claims.exp }
    },
    baseUrl: (c) => resolveBaseUrl(c, cfg, forwarded),
    clientAddress: (c) => forwarded.clientAddress(c),
    webSession: async (c) => {
      const token = cookie(c, SESSION_COOKIE)
      return token ? await sessionClaimsFor(token, cfg) : null
    },
    issueToken: (claims) => signSession(withNewSessionId(claims), cfg.sessionSecret),
    setBrowserSession: (c, token, ttl) => setCookie(c, SESSION_COOKIE, token, ttl, forwarded.isHttps(c)),
    now: deps.now,
    servesPairingPage: deps.servesPairingPage,
  })

  registerDeviceSignIn(app, {
    baseUrl: (c) => resolveBaseUrl(c, cfg, forwarded),
    clientAddress: (c) => forwarded.clientAddress(c),
    webSession: async (c) => {
      const token = cookie(c, SESSION_COOKIE)
      return token ? await sessionClaimsFor(token, cfg) : null
    },
    // The device's session gets an id of its own, never the approving browser's, so signing out on the device ends the
    // device's session alone (LOGIN-06).
    issueToken: (claims) => signSession(withNewSessionId(claims), cfg.sessionSecret),
    sessionTtlSec: cfg.sessionTtlSec,
    secret: cfg.sessionSecret,
    now: deps.now,
  })

  // Pair this server with its owner's Companion Account (portal_pairing.ts). The owner is an allowlisted session in the
  // browser's cookie, read as the approval page above reads it: this server has no admin path of its own. CI-Portal's
  // return needs no session, since its one-time state is the proof.
  registerPortalPairing(app, {
    issuerUrl: cfg.issuerUrl,
    publicBaseUrl: cfg.publicBaseUrl,
    onHub: cfg.onHub === true,
    applianceSetting: cfg.applianceSetting ?? null,
    audienceInEffect: () => portalDeviceAudience(cfg),
    baseUrl: (c) => resolveBaseUrl(c, cfg, forwarded),
    clientAddress: (c) => forwarded.clientAddress(c),
    webSession: async (c) => {
      const token = cookie(c, SESSION_COOKIE)
      return token ? await sessionClaimsFor(token, cfg) : null
    },
    secret: cfg.sessionSecret,
    now: deps.now,
  })

  // 1. Initiate: PKCE + state cookies, redirect to Portal authorize.
  app.get('/authenticate/oidc', async (c) => {
    // A shell sign-in carries the PKCE challenge the shell made. The callback keeps it, so only the
    // shell that started the sign-in can exchange the code the callback issues.
    const shellReturn = shellReturnFor(c.req.query('shell'))
    const shell = shellReturn !== null
    const shellChallenge = c.req.query('challenge') ?? ''
    if (shell && !PKCE_SHAPE.test(shellChallenge)) return c.text('Shell sign-in needs a PKCE challenge', 400)
    // The app's state is optional, and has the verifier's shape when it is sent: 32 random bytes, base64url.
    const shellState = c.req.query('state') ?? ''
    if (shell && shellState !== '' && !PKCE_SHAPE.test(shellState)) return c.text('Shell sign-in state is malformed', 400)
    const portal = await metadata().catch(() => null)
    if (!portal) return c.text(DISCOVERY_CONFLICT, 502)
    // The handshake cookies are set on the page the browser is on, so they are Secure when its connection is HTTPS.
    const secure = forwarded.isHttps(c)
    if (shell) setCookie(c, SHELL_CHALLENGE_COOKIE, shellChallenge, HANDSHAKE_TTL_SEC, secure, '/authenticate')
    else clearCookie(c, SHELL_CHALLENGE_COOKIE, '/authenticate')
    if (shell && shellState !== '') setCookie(c, SHELL_STATE_COOKIE, shellState, HANDSHAKE_TTL_SEC, secure, '/authenticate')
    else clearCookie(c, SHELL_STATE_COOKIE, '/authenticate')
    // Which app gets the code back. The desktop and Quest apps are marked with their `shell` value; the phone app's
    // sign-in sets nothing and is unchanged.
    if (shellReturn && shellReturn !== SHELL_RETURN_URL) {
      setCookie(c, SHELL_APP_COOKIE, c.req.query('shell') ?? '', HANDSHAKE_TTL_SEC, secure, '/authenticate')
    } else clearCookie(c, SHELL_APP_COOKIE, '/authenticate')
    const { verifier, challenge } = await createPkcePair()
    const state = createStateNonce()
    setCookie(c, STATE_COOKIE, state, HANDSHAKE_TTL_SEC, secure, '/authenticate')
    setCookie(c, PKCE_COOKIE, verifier, HANDSHAKE_TTL_SEC, secure, '/authenticate')
    const wanted = safeRelativePath(c.req.query('redirect'))
    if (wanted) setCookie(c, REDIRECT_COOKIE, wanted, HANDSHAKE_TTL_SEC, secure, '/authenticate')

    const redirectUri = `${resolveBaseUrl(c, cfg, forwarded)}/authenticate/oidc/callback`
    const url = new URL(portal.authorizationEndpoint)
    url.searchParams.set('client_id', cfg.clientId)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('scope', 'openid email profile')
    url.searchParams.set('state', state)
    url.searchParams.set('code_challenge', challenge)
    url.searchParams.set('code_challenge_method', 'S256')
    return c.redirect(url.toString(), 302)
  })

  // 2. Callback: validate state, exchange code (PKCE), userinfo, allowlist, session.
  app.get('/authenticate/oidc/callback', async (c) => {
    const err = c.req.query('error')
    if (err) return c.text(`Portal sign-in failed: ${err}`, 400)
    const code = c.req.query('code')
    const state = c.req.query('state')
    const cookieState = cookie(c, STATE_COOKIE)
    const verifier = cookie(c, PKCE_COOKIE)
    clearCookie(c, STATE_COOKIE, '/authenticate')
    clearCookie(c, PKCE_COOKIE, '/authenticate')
    if (!code || !state || !cookieState || state !== cookieState) {
      return c.text('Sign-in state mismatch — please try again', 400)
    }
    if (!verifier) return c.text('Sign-in session expired — please try again', 400)

    const redirectUri = `${resolveBaseUrl(c, cfg, forwarded)}/authenticate/oidc/callback`
    const portal = await metadata().catch(() => null)
    if (!portal) return c.text(DISCOVERY_CONFLICT, 502)
    let tokenResp: Response
    try {
      tokenResp = await portalFetch(portal.tokenEndpoint, {
        redirect: 'error',
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: cfg.clientId,
          code_verifier: verifier,
        }),
        signal: AbortSignal.timeout(10_000),
      })
    } catch (e) {
      console.error('[portal-auth] token exchange unreachable:', e)
      return c.text('Portal is unreachable — please try again later', 502)
    }
    if (!tokenResp.ok) {
      console.error('[portal-auth] token exchange failed:', tokenResp.status, await tokenResp.text().catch(() => ''))
      return c.text('Portal rejected the sign-in — please try again', 502)
    }
    const tokens = await tokenResp.json() as { access_token?: string }
    if (!tokens.access_token) return c.text('Portal returned no access token', 502)

    const uiResp = await portalFetch(portal.userinfoEndpoint, {
      redirect: 'error',
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null)
    if (!uiResp?.ok) return c.text('Could not load your Companion Account profile', 502)
    const profile = await uiResp.json() as {
      sub?: string
      email?: string
      email_verified?: boolean
      name?: string
    }
    if (!profile.sub || !profile.email) return c.text('Your Companion Account has no email', 403)
    // Authorizing on an email the IdP has not verified is the standard OIDC
    // account-takeover path: anyone who can register that address at Portal
    // would inherit the allowlist entry. Require the claim to be strictly true
    // — absent counts as unverified, and fails closed.
    if (profile.email_verified !== true) {
      console.warn(`[portal-auth] rejected sign-in for ${profile.email}: email_verified is not true`)
      return c.text(
        'Your Companion Account email is not verified. Verify it in the Portal and try again.',
        403,
      )
    }

    if (!isAllowedEmail(cfg, profile.email)) {
      console.warn(`[portal-auth] rejected sign-in for ${profile.email} (not in PORTAL_OIDC_ALLOWED_EMAILS)`)
      return c.text('This Companion Account is not authorized for this scanner', 403)
    }

    // Its own id, so signing out ends this session alone: the browser's, or the one app's that exchanges the code.
    const claims: SessionClaims = withNewSessionId({
      sub: profile.sub,
      email: profile.email,
      name: profile.name,
      exp: Math.floor(Date.now() / 1000) + cfg.sessionTtlSec,
    })
    const shellChallenge = cookie(c, SHELL_CHALLENGE_COOKIE)
    // The marked app's fixed URL; no mark (or a mark that names no app) is the phone app, as before.
    const appReturn = shellReturnFor(cookie(c, SHELL_APP_COOKIE)) ?? SHELL_RETURN_URL
    const shellState = cookie(c, SHELL_STATE_COOKIE)
    clearCookie(c, SHELL_CHALLENGE_COOKIE, '/authenticate')
    clearCookie(c, SHELL_APP_COOKIE, '/authenticate')
    clearCookie(c, SHELL_STATE_COOKIE, '/authenticate')
    if (shellChallenge && PKCE_SHAPE.test(shellChallenge)) {
      // The shell's origin never receives the session cookie, which belongs to this server's origin.
      // It gets a one-time code instead, and trades it, with its own verifier, for the session token.
      sweepShellCodes()
      const shellCode = b64url(crypto.getRandomValues(new Uint8Array(32)))
      shellCodes.set(shellCode, { challenge: shellChallenge, claims, expiresAt: Date.now() + SHELL_CODE_TTL_MS })
      clearCookie(c, REDIRECT_COOKIE, '/authenticate')
      const app = appReturn === DESKTOP_RETURN_URL
        ? 'desktop app'
        : appReturn === QUEST_RETURN_URL
          ? 'Quest app'
          : appReturn === SHELL_EIGHTHWALL_RETURN_URL
            ? 'Scan 8W app'
            : appReturn === SHELL_WEBXR_RETURN_URL
              ? 'Scan WebXR app'
              : 'shell'
      console.log(`[portal-auth] ${profile.email} signed in via Companion Account (${app})`)
      // The app's state goes back beside the code. Both are base64url, so neither needs escaping.
      const back = shellState && PKCE_SHAPE.test(shellState) ? `&state=${shellState}` : ''
      return c.redirect(`${appReturn}?code=${shellCode}${back}`, 302)
    }

    // The Portal sends the browser back to redirect_uri and nowhere else, so this request is on that address: when it is
    // https (APP_BASE_URL is, on a Hub), the browser's connection is too, even when the proxy in front is not one this
    // server trusts to say so.
    const secure = forwarded.isHttps(c) || redirectUri.startsWith('https:')
    setCookie(c, SESSION_COOKIE, await signSession(claims, cfg.sessionSecret), cfg.sessionTtlSec, secure)
    console.log(`[portal-auth] ${profile.email} signed in via Companion Account`)

    const wanted = safeRelativePath(cookie(c, REDIRECT_COOKIE))
    clearCookie(c, REDIRECT_COOKIE, '/authenticate')
    return c.redirect(wanted ?? DIRECT_SIGN_IN_PATH, 302)
  })

  // 2b. Shell exchange: the one-time code, plus the verifier only the shell holds, for the session token.
  // Open before sign-in, so it is bounded in two ways.
  //  - Memory: the body is counted as it arrives and cut off at the cap, never buffered whole. That comes
  //    first and is the same for every caller, because the body has to be read to see which code it names.
  //  - Junk: a budget per client address (HitLimiter, as for POST /client-logs) answers 429. It is
  //    charged to every request except one that names a live code, because that request is the sign-in.
  //    The address is the connection's own, or behind a proxy this server trusts (Vite on this machine,
  //    a Hub's Traefik) the client's, from the X-Forwarded-For that proxy wrote (forwarded.ts); never an
  //    X-Forwarded-For a client sent straight to this port. An IPv6 address counts by its /64
  //    (public_gate.ts budgetKey), since one host may send from any address in it. Behind a proxy it
  //    does not trust (a Hub's Private VPN, a proxy of your own not listed in HUB_TRUSTED_PROXY_CIDRS)
  //    the address is the proxy's for every caller, so the budget is one bucket for all of them, and a
  //    stranger who spends it with 60 junk requests a minute must not be able to turn real sign-ins away.
  //    A stranger cannot name a live code (32 random bytes), so the exemption is no lever for them.
  const shellExchangeLimiter = new HitLimiter(SHELL_EXCHANGE_MAX_PER_WINDOW, SHELL_EXCHANGE_WINDOW_MS)
  app.post('/authenticate/shell/exchange', async (c) => {
    // Refused before it is read when it declares more than the cap, and cut off at the cap when it declares
    // nothing. A body that cannot be read at all counts as an empty one, as it did under c.req.json().catch.
    const raw = await readTextCapped(c.req.raw, SHELL_EXCHANGE_MAX_BODY_BYTES).catch(() => '')
    if (raw === null) return c.json({ error: 'Sign-in request too large.' }, 413)
    let body: { code?: unknown; verifier?: unknown } | null = null
    try {
      body = JSON.parse(raw)
    } catch { /* not JSON: refused below, like any body that names no code */ }
    const code = typeof body?.code === 'string' ? body.code : ''
    const verifier = typeof body?.verifier === 'string' ? body.verifier : ''
    // Swept first, so a code past its minute is dead for the budget as well as for the exchange below.
    // Nothing awaits between here and the delete below, so a code that is live for the budget is the one taken.
    sweepShellCodes()
    if (!shellCodes.has(code) && !shellExchangeLimiter.allow(budgetKey(forwarded.clientAddress(c)), Date.now())) {
      c.header('Retry-After', String(SHELL_EXCHANGE_WINDOW_MS / 1000))
      return c.json({ error: 'Too many sign-in attempts. Wait a minute and start again.' }, 429)
    }
    if (!code || !PKCE_SHAPE.test(verifier)) {
      return c.json({ error: 'Sign-in could not be confirmed. Start again.' }, 400)
    }
    const entry = shellCodes.get(code)
    shellCodes.delete(code) // single use, whatever the verifier turns out to be
    if (!entry) return c.json({ error: 'Sign-in expired. Start again.' }, 400)
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
    if (!sameText(b64url(new Uint8Array(digest)), entry.challenge)) {
      return c.json({ error: 'Sign-in could not be confirmed. Start again.' }, 400)
    }
    c.header('Cache-Control', 'no-store')
    return c.json({
      token: await signSession(entry.claims, cfg.sessionSecret),
      email: entry.claims.email,
      name: entry.claims.name ?? null,
    })
  })

  // 3. Who am I — session cookie, the shell's Bearer token, or a Portal-issued Bearer JWT (resource-server path).
  app.get('/authenticate/whoami', async (c) => {
    const sess = cookie(c, SESSION_COOKIE)
    if (sess?.startsWith(PORTAL_COOKIE_PREFIX)) {
      const grant = await portalBrowserGrant(sess, cfg)
      if (grant) {
        const { sub, email, name } = grant
        return c.json({ sub, email, name: name ?? null, via: 'portal-device' })
      }
    } else if (sess) {
      const claims = await verifySession(sess, cfg.sessionSecret)
      if (claims) {
        // The same allowlist as the shell token and the Portal JWT below: an email taken off PORTAL_OIDC_ALLOWED_EMAILS
        // is not signed in here any more, whatever cookie its browser still holds (F-11).
        if (!isAllowedEmail(cfg, claims.email)) return c.json({ error: 'Not authorized for this scanner' }, 403)
        return c.json({ sub: claims.sub, email: claims.email, name: claims.name ?? null, via: 'session' })
      }
    }
    const auth = c.req.header('authorization')
    if (auth?.startsWith('Bearer ')) {
      // The shell's token is the same signed session, read from the header. The allowlist is checked on every call,
      // so removing an email from PORTAL_OIDC_ALLOWED_EMAILS ends that account's shell access at once.
      const claims = await verifySession(auth.slice(7), cfg.sessionSecret)
      if (claims) {
        if (!isAllowedEmail(cfg, claims.email)) return c.json({ error: 'Not authorized for this scanner' }, 403)
        return c.json({ sub: claims.sub, email: claims.email, name: claims.name ?? null, via: 'shell-token' })
      }
      // A Portal token that names this server's appliance: the one the data routes take (portalDeviceVerdict). One that
      // names no appliance, or another, falls through to the Portal JWT below, which checks PORTAL_OIDC_AUDIENCE.
      const device = await portalDeviceVerdict(auth.slice(7), cfg)
      if (device !== null && 'refused' in device) {
        console.warn(`[portal-auth] refused a Portal device token: ${device.refused}`)
        return c.json({ error: 'Not authorized for this scanner' }, 403)
      }
      if (device !== null) {
        const { sub, email, name } = device.claims
        return c.json({ sub, email, name: name ?? null, via: 'portal-device' })
      }
    }
    if (auth?.startsWith('Bearer ')) {
      try {
        const meta = await metadata()
        // The metadata names the bare origin as issuer. The Better-Auth jwt plugin has always put
        // `${origin}/api/auth` in iss, so both name this Portal and both are accepted.
        const keys = jwksFor(cfg.jwksUri || meta.jwksUri)
        const payload = await verifyPortalToken(auth.slice(7), { ed25519: keys, mlDsa: async () => keys }, {
          issuer: [meta.issuer, `${cfg.issuerUrl}/api/auth`],
          audience: cfg.audience,
        }, cfg.requireMlDsa === true)
        // A valid Portal token proves *who* the caller is, not that they are
        // authorized here — apply the same allowlist + verified-email gate as
        // the interactive path, or this route becomes a bypass of it.
        const email = typeof payload['email'] === 'string' ? payload['email'] : null
        if (payload['email_verified'] !== true || !isAllowedEmail(cfg, email)) {
          return c.json({ error: 'Not authorized for this scanner' }, 403)
        }
        return c.json({ sub: payload.sub, email, name: payload['name'] ?? null, via: 'portal-jwt' })
      } catch { /* fall through to 401 */ }
    }
    return c.json({ error: 'Not signed in' }, 401)
  })

  // 4. URL tokens (A-03): for the URLs that cannot carry a header. Made only for a session in a header, never for a URL
  // token, so one cannot be stretched into another, and never past the session's own end.
  app.post('/authenticate/url-token', async (c) => {
    const session = await headerSessionFor(c, cfg)
    if (!session) return c.json({ error: 'Not signed in' }, 401)
    const raw = await readTextCapped(c.req.raw, URL_TOKEN_MAX_BODY_BYTES).catch(() => '')
    if (raw === null) return c.json({ error: 'Request too large.' }, 413)
    let body: { path?: unknown; use?: unknown } | null = null
    try {
      body = JSON.parse(raw)
    } catch { /* not JSON: refused below */ }
    const path = urlTokenPath(body?.path)
    const use = body?.use === 'get' || body?.use === 'socket' ? body.use : null
    if (!path || !use) return c.json({ error: 'A URL token names one server path and its use, get or socket.' }, 400)
    const now = Math.floor(Date.now() / 1000)
    const exp = Math.min(now + URL_TOKEN_TTL_SEC, session.exp)
    // The session's id and kind ride along, so signing it out ends the URL token too, and one made from a Portal device
    // token opens only while this server takes those (urlTokenClaimsFor).
    const token = await signUrlToken({
      typ: 'url',
      sub: session.sub,
      email: session.email,
      path,
      use,
      exp,
      ...(session.sid !== undefined ? { sid: session.sid } : {}),
      ...(session.via !== undefined ? { via: session.via } : {}),
    }, cfg.sessionSecret)
    c.header('Cache-Control', 'no-store')
    return c.json({ token, expiresIn: exp - now })
  })

  // Signing out ends the session the request carries on this server, not only the browser's cookie (LOGIN-06): the
  // cookie's session, and the Bearer token's, which is an app's session or a Portal device token. A device's session is
  // its own (issueToken above), so this ends that device alone. A Portal token is ended here only: the app also revokes
  // its grant at the Portal (POST /api/auth/oauth2/revoke), which this server never sees. `revoked` is false when nothing
  // could be ended here: no session, or one signed before sessions had ids, which lasts until it expires.
  app.post('/authenticate/logout', async (c) => {
    const ended: SessionClaims[] = []
    const sess = cookie(c, SESSION_COOKIE)
    if (sess?.startsWith(PORTAL_COOKIE_PREFIX)) {
      const grant = await portalBrowserGrant(sess, cfg)
      if (grant) ended.push(grant)
      const kept = grant?.sid === undefined ? undefined : browserTokens.get(grant.sid)
      if (grant?.sid !== undefined && kept) {
        browserTokens.delete(grant.sid)
        await portalFetch(cfg.issuerUrl + '/api/auth/oauth2/revoke', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: kept.token, client_id: SCAN_DEVICE_CLIENT }),
        }).catch(() => undefined)
      }
    } else if (sess) {
      const claims = await verifySession(sess, cfg.sessionSecret)
      if (claims) ended.push(claims)
    }
    const auth = c.req.header('authorization')
    if (auth?.startsWith('Bearer ')) {
      const claims = (await verifySession(auth.slice(7), cfg.sessionSecret)) ?? (await portalDeviceClaimsFor(auth.slice(7), cfg))
      if (claims) ended.push(claims)
    }
    let revoked = false
    for (const claims of ended) {
      if (claims.sid === undefined) continue
      await revokeSession(claims.sid, claims.exp)
      revoked = true
    }
    clearCookie(c, SESSION_COOKIE)
    if (revoked) console.log(`[portal-auth] ${ended[0]?.email ?? 'a session'} signed out on this server`)
    return c.json({ ok: true, revoked })
  })
}
