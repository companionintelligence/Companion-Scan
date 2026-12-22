/** RFC 8628 for a headset browser. Native devices run the same exchange themselves.
 * Keep device credentials here, never in a URL, the DOM, or a JS-accessible session.
 * Use the local Hono handler or the preconfigured Portal only. */
import type { Context, Hono } from 'hono'
import { DEVICE_GRANT_TYPE, USER_CODE_ALPHABET } from './device_sign_in.ts'
import { CALLER_FORWARDED_FOR } from './forwarded.ts'

export const SCAN_DEVICE_CLIENT = 'companion-unity-scan'
export type DeviceRoute = 'server' | 'portal'
export const userCodeShape = new RegExp('^[' + USER_CODE_ALPHABET + ']{8}$')
export interface DeviceIssuer { origin: string; audience: string }
export interface BrowserGrant {
  secret: string
  userCode: string
  expires: number
  interval: number
  nextPoll: number
  polling: boolean
}

export function approvalUrl(mode: DeviceRoute, origin: string, userCode: string) {
  if (!userCodeShape.test(userCode)) throw new Error('Bad user code')
  return origin + (mode === 'server' ? '/authenticate/device' : '/device') + '?user_code=' + userCode
}

export function browserGrants(app: Hono, portalFetch: typeof fetch, now: () => number) {
  async function send(c: Context, issuer: DeviceIssuer | undefined, endpoint: 'code' | 'token', body: object) {
    const init = {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      redirect: 'error' as const, signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ ...body, client_id: SCAN_DEVICE_CLIENT }),
    }
    const response = issuer
      ? await portalFetch(issuer.origin + '/api/auth/device/' + endpoint, init)
      : await app.fetch(new Request(new URL('/authenticate/device/' + endpoint, c.req.url), {
        ...init, headers: { ...init.headers, ...Object.fromEntries(
          ['x-forwarded-for', CALLER_FORWARDED_FOR, 'x-forwarded-proto', 'x-forwarded-host'].flatMap(name => {
            const value = c.req.header(name)
            return value ? [[name, value]] : []
          }),
        ) },
      }), c.env)
    const data = await response.json().catch(() => null) as Record<string, unknown> | null
    return { status: response.status, data }
  }

  async function begin(c: Context, issuer?: DeviceIssuer): Promise<BrowserGrant | 429 | null> {
    const response = await send(c, issuer, 'code', {
      scope: 'openid profile email', device_name: 'Companion Scan', device_platform: 'Headset or web browser',
    }).catch(() => null)
    if (response?.status === 429) return 429
    if (!response || response.status !== 200 || !response.data) return null
    const { user_code, device_code, interval, expires_in } = response.data
    if (typeof user_code !== 'string' || !userCodeShape.test(user_code) ||
        typeof device_code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(device_code) ||
        typeof expires_in !== 'number' || !Number.isSafeInteger(expires_in) || expires_in < 1) return null
    const wait = typeof interval === 'number' && Number.isSafeInteger(interval) ? Math.max(5, interval) : 5
    return { secret: device_code, userCode: user_code, interval: wait, expires: now() + Math.min(expires_in, 300) * 1000,
      nextPoll: now() + wait * 1000, polling: false }
  }

  async function poll(c: Context, grant: BrowserGrant, issuer?: DeviceIssuer): Promise<string | 202 | 410> {
    if (grant.polling || now() < grant.nextPoll) return 202
    grant.polling = true
    try {
      const response = await send(c, issuer, 'token', { device_code: grant.secret, grant_type: DEVICE_GRANT_TYPE }).catch(() => null)
      if (!response || response.status === 429 || response.data?.error === 'slow_down') {
        grant.interval += 5
        return 202
      }
      if (response.data?.error === 'authorization_pending') return 202
      const token = response.data?.access_token
      return response.status === 200 && typeof token === 'string' && token ? token : 410
    } finally {
      grant.nextPoll = now() + grant.interval * 1000
      grant.polling = false
    }
  }
  return { begin, poll }
}
