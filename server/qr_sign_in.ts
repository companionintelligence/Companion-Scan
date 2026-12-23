/**
 * Web-to-device sign-in. A signed-in browser displays an invitation. The first
 * scanner gets a different, private redemption code. Only the initiating session
 * can approve that request, after the person compares the six digits. Nothing in
 * the QR, the fallback code or the approving page can collect the new session.
 */
import { createHash, randomInt } from 'node:crypto'
import type { Context, Hono } from 'hono'
import { cleanDeviceText, formatUserCode, generateDeviceCode, generateUserCode, USER_CODE_ALPHABET } from './device_sign_in.ts'
import type { SessionClaims } from './portal_auth.ts'
import { browserGrants, approvalUrl, userCodeShape, type DeviceIssuer, type DeviceRoute, type BrowserGrant } from './browser_device_grant.ts'
import { isSessionRevoked } from './session_revocations.ts'
import { readTextCapped } from './wp-a-body.ts'
import { budgetKey } from './public_gate.ts'
import { HitLimiter } from './wp-a-client-logs.ts'

interface Dependencies {
  baseUrl(c: Context): string
  clientAddress(c: Context): string
  webSession(c: Context): Promise<SessionClaims | null>
  issueToken(claims: SessionClaims): Promise<string>
  setBrowserSession(c: Context, token: string, ttl: number): void
  portal(): DeviceIssuer | undefined
  portalFetch: typeof fetch
  browserToken(mode: DeviceRoute, token: string): Promise<{ cookie: string; exp: number } | null>
  now?: () => number
  /**
   * Whether the server answers a URL path with the pairing page (pair.html), so its framing rule below reaches
   * every spelling that opens it: `//pair.html` reads the same file as `/pair.html`. main.ts asks the static handler.
   * Left out, only `/pair.html` is the pairing page.
   */
  servesPairingPage?: (pathname: string) => Promise<boolean>
}
interface Invitation {
  owner?: SessionClaims & { sid: string }
  mode?: DeviceRoute
  issuer?: DeviceIssuer
  grant?: BrowserGrant
  approvalCode?: string
  userCode: string
  expires: number
  state: 'waiting' | 'claimed' | 'approved' | 'done' | 'cancelled'
  client?: 'phone' | 'quest' | 'browser'
  deviceName?: string
  match?: string
  deviceHash?: string
}

const lifetime = 180_000
/** How long a browser's own sign-in (`browser`, below) waits at most. */
const browserLifetime = 300_000
/** Sign-ins waiting at once, every caller's together. Past it, a new one waits for an old one to expire. */
const maxInvites = 64
/**
 * Browser sign-ins one address may start over a sign-in's lifetime: a quarter of the pool. `browser` needs no session, so
 * without this one caller could fill the pool and turn every phone and headset away until it expired. Where this server
 * issues the code (`mode: 'server'`), the address's device-code budget (CODE_REQUESTS_PER_WINDOW in device_sign_in.ts)
 * is smaller and refuses it first. This one binds where CI-Portal issues the codes (`mode: 'portal'`), which that budget
 * never sees.
 */
const browserStartsPerAddress = maxInvites / 4
const opaque = /^[A-Za-z0-9_-]{43}$/
const manual = new RegExp('^[' + USER_CODE_ALPHABET + ']{4}-?[' + USER_CODE_ALPHABET + ']{4}$')
const digest = (code: string) => createHash('sha256').update(code).digest('hex')

export function registerQrSignIn(app: Hono, deps: Dependencies) {
  const invites = new Map<string, Invitation>()
  const starts = new HitLimiter(20, 60_000)
  const browserStarts = new HitLimiter(browserStartsPerAddress, browserLifetime)
  const joins = new HitLimiter(20, 60_000)
  const polls = new HitLimiter(240, 60_000)
  const now = deps.now ?? Date.now
  const grants = browserGrants(app, deps.portalFetch, now)
  const active = (entry: Invitation) => entry.expires > now() && (!entry.owner || !isSessionRevoked(entry.owner.sid))
    && (!entry.issuer || (entry.issuer.audience === deps.portal()?.audience && entry.issuer.origin === deps.portal()?.origin))
  const remaining = (entry: Invitation) => Math.ceil((entry.expires - now()) / 1000)

  const servesPairingPage = deps.servesPairingPage ?? (async (pathname: string) => pathname === '/pair.html')
  app.use('*', async (c, next) => {
    await next()
    // Only a page can be the pairing page, so nothing else waits on the question.
    if (!c.res.headers.get('Content-Type')?.toLowerCase().startsWith('text/html')) return
    if (!await servesPairingPage(new URL(c.req.url).pathname)) return
    c.header('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    // Over the static handler's SAMEORIGIN, so a browser that reads only X-Frame-Options refuses every frame too.
    c.header('X-Frame-Options', 'DENY')
    c.header('Referrer-Policy', 'same-origin')
  })
  app.use('/authenticate/pair/*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  })
  app.get('/authenticate/pair/status', c => c.json({ enabled: true, portal: deps.portal()?.origin }))
  app.post('/authenticate/pair/:action', async c => {
    const action = c.req.param('action')
    const origin = () => c.req.header('Origin') === new URL(deps.baseUrl(c)).origin
    const web = ['start', 'status', 'approve', 'deny'].includes(action)
    if (!web && !['browser', 'join', 'token', 'cancel', 'link', 'finish'].includes(action)) return c.notFound()
    if ((web || action === 'browser') && (!origin() || c.req.header('X-Scan-Pair') !== '1')) return c.json({ error: 'origin' }, 403)
    if (c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      return c.json({ error: 'json_required' }, 415)
    }
    const raw = await readTextCapped(c.req.raw, 2048).catch(() => '')
    if (raw === null) return c.json({ error: 'too_large' }, 413)
    let body: Record<string, unknown>
    try {
      body = JSON.parse(raw)
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error()
    } catch { return c.json({ error: 'invalid_request' }, 400) }

    const session = web ? await deps.webSession(c) : null
    // Every budget on this route counts the client by budgetKey (public_gate.ts), an IPv6 one by its /64.
    const address = budgetKey(deps.clientAddress(c))
    const time = now()
    for (const [key, entry] of invites) {
      if (!active(entry)) invites.delete(key)
    }
    const expired = () => c.json({ error: 'expired' }, 410)
    const limited = () => c.json({ error: 'slow_down' }, 429)
    const conflict = () => c.json({ error: 'already_claimed' }, 409)
    const invite = typeof body.invite === 'string' ? body.invite : ''
    const mode = body.mode === 'server' || body.mode === 'portal' ? body.mode : undefined
    const issuer = mode === 'portal' ? deps.portal() : undefined
    if (action === 'start' || action === 'browser') {
      if (!mode && (action === 'browser' || (body.mode !== undefined && body.mode !== 'quick'))) return c.json({ error: 'mode' }, 400)
      if (mode === 'portal' && !issuer) return c.json({ error: 'not_paired' }, 403)
    }
    const approval = (entry: Invitation) => entry.mode && entry.approvalCode ? {
      userCode: entry.approvalCode,
      verificationUriComplete: approvalUrl(entry.mode, entry.issuer?.origin ?? new URL(deps.baseUrl(c)).origin, entry.approvalCode),
    } : {}
    const browserGrant = async (entry: Invitation, deviceCode: string) => {
      const grant = await grants.begin(c, entry.issuer)
      if (!grant || grant === 429 || !active(entry) || !entry.deviceHash) {
        entry.state = 'cancelled'
        delete entry.deviceHash
        return grant === 429 ? limited() : c.json({ error: 'unavailable' }, 502)
      }
      entry.grant = grant
      entry.approvalCode = grant.userCode
      entry.expires = Math.min(entry.expires, grant.expires)
      return c.json({ mode: entry.mode, deviceCode, ...approval(entry), expiresIn: remaining(entry), interval: grant.interval })
    }
    if (action === 'browser') {
      if (!starts.allow(address, time) || !browserStarts.allow(address, time) || invites.size >= maxInvites) return limited()
      const deviceCode = generateDeviceCode()
      const entry: Invitation = { mode, issuer, userCode: '', expires: time + browserLifetime, state: 'claimed',
        client: 'browser', deviceHash: digest(deviceCode) }
      const key = digest(generateDeviceCode())
      invites.set(key, entry)
      const reply = await browserGrant(entry, deviceCode)
      // A sign-in whose code was refused (its address's budget, a full pool of codes, an issuer that did not answer) is
      // over, so it gives its place back now. Kept until it expired, refused requests filled the pool from four addresses.
      if (entry.state === 'cancelled') invites.delete(key)
      return reply
    }
    if (web) {
      if (!session?.sid || session.exp * 1000 <= time || isSessionRevoked(session.sid)) return c.json({ error: 'sign_in' }, 401)
      if (action === 'start') {
        if (!starts.allow(address, time)) return limited()
        // Refreshing this page retires the previous QR for this browser.
        for (const [key, entry] of invites) {
          if (entry.owner?.sid === session.sid && entry.state !== 'approved') { delete entry.deviceHash; invites.delete(key) }
        }
        if (invites.size >= maxInvites) return limited()
        const code = generateDeviceCode()
        let userCode = generateUserCode()
        while (Array.from(invites.values()).some(e => e.userCode === userCode)) userCode = generateUserCode()
        const entry: Invitation = {
          owner: { ...session, sid: session.sid }, mode, issuer, userCode, state: 'waiting',
          expires: Math.min(time + (mode ? 300_000 : lifetime), session.exp * 1000),
        }
        invites.set(digest(code), entry)
        return c.json({ invite: code, userCode: formatUserCode(userCode), expiresIn: remaining(entry), email: session.email, mode, portal: deps.portal()?.origin })
      }
      const entry = invites.get(digest(invite))
      if (!entry?.owner || session.sid !== entry.owner.sid || session.sub !== entry.owner.sub) return expired()
      if (action === 'deny') {
        delete entry.deviceHash
        invites.delete(digest(invite))
        return c.body(null, 204)
      }
      if (action === 'approve') {
        if (entry.mode || entry.state !== 'claimed' || body.match !== entry.match) return conflict()
        entry.state = 'approved'
      }
      return c.json({ state: entry.state, mode: entry.mode, ...approval(entry), match: entry.match, deviceName: entry.deviceName,
        client: entry.client, expiresIn: remaining(entry) })
    }

    if (action === 'join') {
      if (!joins.allow(address, time)) return limited()
      const client = body.client
      if (client !== 'phone' && client !== 'quest' && client !== 'browser') return c.json({ error: 'client' }, 400)
      if (client === 'browser' && !origin()) return c.json({ error: 'origin' }, 403)
      const typed = invite.trim().toUpperCase()
      const entry = opaque.test(invite) ? invites.get(digest(invite))
        : manual.test(typed) ? Array.from(invites.values()).find(e => e.userCode === typed.replace('-', '')) : undefined
      if (!entry) return expired()
      if (entry.state !== 'waiting') return conflict()
      if (entry.mode && body.routes !== true) return c.json({ error: 'update_required' }, 426)
      const deviceCode = generateDeviceCode()
      entry.deviceHash = digest(deviceCode)
      entry.state = 'claimed'
      entry.client = client
      entry.deviceName = cleanDeviceText(body.deviceName)
      if (entry.mode) {
        if (client === 'browser') return browserGrant(entry, deviceCode)
        return c.json({ deviceCode, expiresIn: remaining(entry), mode: entry.mode,
          portal: entry.issuer?.origin, audience: entry.issuer?.audience })
      }
      entry.match = String(randomInt(1_000_000)).padStart(6, '0')
      return c.json({ deviceCode, match: entry.match, expiresIn: remaining(entry) })
    }

    // Charged only to a request that names no live sign-in, as the shell exchange and the device token polls are: a
    // stranger who shares the client's budget key (one /64 of a Wi-Fi) cannot name a live code (43 random characters),
    // so spending the budget must not turn that sign-in away.
    const hash = typeof body.deviceCode === 'string' && opaque.test(body.deviceCode) ? digest(body.deviceCode) : null
    const entry = hash === null ? undefined : Array.from(invites.values()).find(e => e.deviceHash === hash)
    if (!entry || hash === null) return polls.allow(address, time) ? expired() : limited()
    if (action === 'cancel') {
      entry.state = 'cancelled'
      delete entry.deviceHash
      return c.body(null, 204)
    }
    if (entry.client === 'browser' && !origin()) return c.json({ error: 'origin' }, 403)
    if (action === 'link' || action === 'finish') {
      if (!entry.mode || entry.client === 'browser' || entry.state !== 'claimed') return conflict()
      if (action === 'link') {
        const userCode = typeof body.userCode === 'string' ? body.userCode.toUpperCase().replace(/^(.{4})-/, '$1') : ''
        if (!userCodeShape.test(userCode)) return c.json({ error: 'invalid_code' }, 400)
        if (entry.approvalCode && entry.approvalCode !== userCode) return conflict()
        entry.approvalCode = userCode
      } else {
        // This is an acknowledgement only. The device obtained its own credentials
        // from the named issuer. No token is minted or exchanged on this route.
        if (!entry.approvalCode) return conflict()
        entry.state = 'done'
        delete entry.deviceHash
      }
      return c.body(null, 204)
    }
    if (entry.mode) {
      if (entry.client !== 'browser') return c.json({ pending: true }, 202)
      if (!entry.grant || c.req.header('X-Scan-Pair') !== '1') return c.json({ error: 'origin' }, 403)
      const result = await grants.poll(c, entry.grant, entry.issuer)
      if (result === 202) return c.json({ pending: true }, 202)
      if (entry.deviceHash !== hash || !active(entry)) return expired()
      delete entry.grant
      if (result === 410) {
        entry.state = 'cancelled'
        delete entry.deviceHash
        return expired()
      }
      const session = await deps.browserToken(entry.mode, result)
      if (!session || !active(entry) || entry.deviceHash !== hash || session.exp * 1000 <= now()) {
        entry.state = 'cancelled'
        delete entry.deviceHash
        return c.json({ error: 'not_authorized' }, 403)
      }
      delete entry.deviceHash
      entry.state = 'done'
      deps.setBrowserSession(c, session.cookie, session.exp - Math.floor(now() / 1000))
      return c.json({ ok: true })
    }
    if (!entry.owner) return expired()
    if (entry.state !== 'approved') return c.json({ pending: true }, 202)
    // Consume before the first await. Concurrent requests cannot issue two tokens.
    delete entry.deviceHash
    const token = await deps.issueToken(entry.owner)
    if (isSessionRevoked(entry.owner.sid) || entry.expires <= now()) return expired()
    entry.state = 'done'
    if (entry.client === 'browser') {
      deps.setBrowserSession(c, token, entry.owner.exp - Math.floor(now() / 1000))
      return c.json({ ok: true })
    }
    return c.json({ token, email: entry.owner.email, name: entry.owner.name })
  })
}
