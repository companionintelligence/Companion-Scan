/** Phone side of the one-use invitation shown on the signed-in Scan web app. */
import { apiBase, isCapacitorShell, isNativeShell, parseServerAddress } from '../shared/api-base.ts'
import { checkScanServer, pollDeviceToken, pollScanDeviceToken, portalAddress, requestDeviceCode, SLOW_DOWN_S } from '../shared/portal-device-sign-in.ts'
import { fetchTransport, portalTransport, type PortalTransport } from '../shared/portal-http.ts'
import { DEVICE_AUDIENCE_PREFIX, readTokenClaims, revokeRefreshToken, type PortalSession } from '../shared/portal-session.ts'

const INVITE = /^[A-Za-z0-9_-]{43}$/
const MANUAL = /^[ABCDEFGHJKMNPQRSTVWXYZ]{4}-?[ABCDEFGHJKMNPQRSTVWXYZ]{4}$/

export function manualPairInvite(value: string): string | null {
  const code = value.trim().toUpperCase()
  if (!MANUAL.test(code)) return null
  const raw = code.replace('-', '')
  return raw.slice(0, 4) + '-' + raw.slice(4)
}

/** A QR is data, never a navigation. With no saved server, this origin still needs explicit confirmation. */
export function scannedPairInvite(text: string, server: string, ownOrigin?: string): { origin: string; invite: string } | null {
  try {
    const url = new URL(text)
    const invite = url.hash.slice(1)
    if (!INVITE.test(invite) || !parseServerAddress(url.origin, ownOrigin).ok) return null
    if (server && server !== url.origin) return null
    if (text !== url.origin + '/pair.html#' + invite) return null
    return { origin: url.origin, invite }
  } catch {
    return null
  }
}

/** What signs an app in at a server besides the Companion Account. */
export interface OtherSignIns {
  /** A QR or a code from a signed-in computer. */
  pair: boolean
  /** The server's own sign-in, in the browser. */
  server: boolean
}

/**
 * Asks an app's server what else signs in there. None of it brings a sign-in of the app's, not even one it holds
 * (installShellSession in ../shared/shell-sign-in.ts), so this asks without one too. A Companion Hub's login answers in
 * the server's place then and sends the app to another page: only the account gets past it. A server with its sign-in
 * off, or one from before sign-in codes, has no such route. No answer says neither, so both stay, as they do with no
 * server yet: a QR names its own.
 */
export async function otherSignIns(server = apiBase(), timeoutMs = 8000): Promise<OtherSignIns> {
  if (!isNativeShell() || !server) return { pair: true, server: true }
  try {
    const answer = await askPlainly(`${server}/authenticate/pair/status`, timeoutMs)
    if (answer === 'redirected') return { pair: false, server: false }
    return { pair: answer.status === 200 && (answer.body as { enabled?: unknown } | null)?.enabled === true, server: true }
  } catch {
    return { pair: true, server: true }
  }
}

/** A GET with no sign-in and no redirect followed. A phone app sends it itself: its page can't read what a Hub's login says. */
async function askPlainly(url: string, timeoutMs: number): Promise<{ status: number, body: unknown } | 'redirected'> {
  if (isCapacitorShell()) {
    const answer = await portalTransport({ pinned: true, timeoutMs })({ url, method: 'GET' })
    return answer.status >= 300 && answer.status < 400 ? 'redirected' : answer
  }
  const res = await fetch(url, { credentials: 'omit', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) })
  return res.type === 'opaqueredirect' ? 'redirected' : { status: res.status, body: await res.json().catch(() => null) }
}

export type PairResult = 'done' | 'expired' | 'refused' | 'offline' | 'cancelled' | 'storage' | 'busy' | 'denied' | 'portal'
type GrantMode = 'server' | 'portal'

interface PairRequest {
  server: string
  invite: string
  deviceName: string
  signal: AbortSignal
  onMatch: (match: string, expiresAt: number, mode?: GrantMode) => void
  keep: (token: string) => Promise<boolean>
  keepPortal?: (session: PortalSession) => Promise<boolean>
  portalTransport?: PortalTransport
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const complete = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', complete)
      resolve()
    }
    const timer = setTimeout(complete, ms)
    signal.addEventListener('abort', complete, { once: true })
    if (signal.aborted) complete()
  })
}

/** Stop at the first approval. The device code only lives here and never enters a URL or storage. */
export async function pairPhone(request: PairRequest, send: typeof fetch = fetch): Promise<PairResult> {
  const { signal, server, invite, deviceName } = request
  if (signal.aborted) return 'cancelled'
  const address = parseServerAddress(server)
  if (!address.ok || address.origin !== server) return 'refused'
  if (!INVITE.test(invite) && !manualPairInvite(invite)) return 'refused'
  const post = async (action: 'join' | 'token' | 'cancel' | 'link' | 'finish', body: object) => {
    const controller = new AbortController()
    const stop = () => controller.abort()
    const timeout = setTimeout(stop, 10_000)
    if (action !== 'cancel') signal.addEventListener('abort', stop, { once: true })
    try {
      const response = await send(server + '/authenticate/pair/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store',
        signal: controller.signal, keepalive: action === 'cancel',
      })
      const json = response.status === 200 ? await response.json().catch(() => null) as Record<string, unknown> | null : null
      return { status: response.status, json }
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', stop)
    }
  }
  let pending: string | null = null
  try {
    const joined = await post('join', { invite, client: 'phone', deviceName, routes: true })
    if (joined.status === 429) return 'busy'
    if (joined.status === 410) return 'expired'
    const { deviceCode, match, expiresIn, mode, portal, audience } = joined.json ?? {}
    if (typeof deviceCode !== 'string' || !INVITE.test(deviceCode)) return 'refused'
    pending = deviceCode
    if (signal.aborted) return 'cancelled'
    if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0) return 'refused'
    const expiresAt = Date.now() + expiresIn * 1000
    if (mode === 'portal' || mode === 'server') {
      const result = await directGrant(request, { mode, deviceCode, expiresAt, portal, audience }, post, send)
      if (result === 'done') pending = null
      return result
    }
    if (mode !== undefined || typeof match !== 'string' || !/^\d{6}$/.test(match)) return 'refused'
    request.onMatch(match, expiresAt)
    let pause = 2_000
    while (!signal.aborted) {
      await wait(Math.min(pause, expiresAt - Date.now()), signal)
      if (signal.aborted) break
      if (Date.now() >= expiresAt) return 'expired'
      const { status, json } = await post('token', { deviceCode })
      if (signal.aborted) break
      if (status === 202) continue
      if (status === 429) { pause = Math.min(15_000, pause * 2); continue }
      if (status === 410) { pending = null; return 'expired' }
      if (status !== 200 || typeof json?.['token'] !== 'string' || !json['token']) return 'refused'
      pending = null
      return await request.keep(json['token']) ? 'done' : 'storage'
    }
    return 'cancelled'
  } catch {
    return signal.aborted ? 'cancelled' : 'offline'
  } finally {
    if (pending) void post('cancel', { deviceCode: pending }).catch(() => undefined)
  }
}

interface Bridge {
  mode: GrantMode
  deviceCode: string
  expiresAt: number
  portal: unknown
  audience: unknown
}

/**
 * In direct mode the web page only relays the public code and a cancellation signal.
 * The phone requests the grant, polls the issuer itself, and verifies it with this Scan server.
 */
async function directGrant(
  request: PairRequest, bridge: Bridge,
  post: (action: 'link' | 'token' | 'finish', body: object) => Promise<{ status: number }>,
  send: typeof fetch,
): Promise<PairResult> {
  const { server, signal } = request
  const { mode, deviceCode, audience } = bridge
  const portal = mode === 'portal'
  const issuer = portal ? portalAddress() : server
  const pinned = () => !portal || (issuer === bridge.portal && issuer === portalAddress())
  if (portal && (!pinned() || !request.keepPortal || typeof audience !== 'string'
      || !audience.startsWith(DEVICE_AUDIENCE_PREFIX) || audience.length <= DEVICE_AUDIENCE_PREFIX.length)) return 'portal'
  const transport = portal ? request.portalTransport ?? portalTransport({ pinned: true }) : fetchTransport(send, 10_000, true)
  const answer = await requestDeviceCode(issuer, { transport, issuer: portal ? undefined : 'scan' })
  if (signal.aborted) return 'cancelled'
  if (!answer.ok) return answer.problem === 'too-many' ? 'busy' : answer.problem === 'unreachable' ? 'offline' : 'refused'
  const { code } = answer
  const userCode = manualPairInvite(code.userCode)
  const expiresAt = Math.min(bridge.expiresAt, code.expiresAt)
  if (!pinned() || new URL(code.verificationUri).origin !== issuer || new URL(code.verificationUriComplete).origin !== issuer ||
      !userCode || code.deviceCode === deviceCode) return 'refused'
  const linked = await post('link', { deviceCode, userCode })
  if (signal.aborted) return 'cancelled'
  if (linked.status !== 204) return linked.status === 410 ? 'expired' : 'refused'
  request.onMatch(userCode, expiresAt, mode)

  let delay = code.interval
  while (!signal.aborted) {
    await wait(Math.min(delay * 1000, expiresAt - Date.now()), signal)
    if (signal.aborted) break
    if (Date.now() >= expiresAt) return 'expired'
    const check = await post('token', { deviceCode })
    if (signal.aborted) break
    if (check.status === 410) return 'expired'
    if (check.status === 429) { delay += SLOW_DOWN_S; continue }
    if (check.status !== 202 || !pinned()) return 'refused'
    const result = portal ? await pollDeviceToken(code, transport) : await pollScanDeviceToken(code, transport)
    if (result.kind === 'pending') continue
    if (result.kind === 'slow-down') { delay += SLOW_DOWN_S; continue }
    if (result.kind === 'retry') { delay = Math.max(delay, Math.min(60, delay * 2)); continue }
    if (result.kind !== 'approved') return result.kind === 'start-over' ? 'refused' : result.kind

    const { accessToken } = result.tokens
    const pair = result.tokens.refreshToken ? result.tokens : null
    const issuedAt = Date.now()
    let kept = false
    try {
      if (signal.aborted) return 'cancelled'
      if (issuedAt >= expiresAt) return 'expired'
      const claims = pair ? readTokenClaims(accessToken) : null
      if (portal && (!pinned() || !pair || typeof audience !== 'string' || !claims?.audiences.includes(audience))) return 'portal'
      const accepted = await checkScanServer(server, accessToken, send)
      if (signal.aborted) return 'cancelled'
      if (accepted !== 'accepted') return accepted === 'no-answer' ? 'offline' : portal ? 'portal' : 'refused'
      if (!pinned() || Date.now() >= expiresAt) return 'expired'
      const finished = await post('finish', { deviceCode })
      if (signal.aborted) return 'cancelled'
      if (finished.status !== 204 || !pinned()) return finished.status === 410 ? 'expired' : 'refused'
      if (pair && typeof audience === 'string' && request.keepPortal) {
        kept = await request.keepPortal({
          portal: issuer, device: audience, scan: server, scanCheck: 'accepted',
          accessToken, refreshToken: pair.refreshToken, expiresAt: issuedAt + pair.expiresIn * 1000,
          account: claims?.name ?? claims?.email,
        })
      } else if (!portal) kept = await request.keep(accessToken)
      return kept ? 'done' : 'storage'
    } finally {
      if (!kept) {
        if (pair) await revokeRefreshToken(issuer, pair.refreshToken, transport)
        else await send(server + '/authenticate/logout', {
          method: 'POST', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8_000),
          headers: { Authorization: 'Bearer ' + accessToken },
        }).catch(() => undefined)
      }
    }
  }
  return 'cancelled'
}
