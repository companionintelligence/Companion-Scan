/** Sign in an ordinary browser before entering XR. Only the server sets the session cookie. */
import { isNativeShell } from '../shared/api-base.ts'

export interface BrowserPairOptions { portal?: string }
export type ApprovalMode = 'server' | 'portal'
export type BrowserPairStart = { invite: string } | { mode: ApprovalMode }
export interface BrowserChallenge {
  displayCode: string
  expiresAt: number
  interval: number
  approval?: { mode: ApprovalMode; url: string }
}

/** A Place link never changes account. The static site and older servers have no pairing route. */
export async function browserPairOptions(): Promise<BrowserPairOptions | null> {
  if (isNativeShell() || window.top !== window.self || new URLSearchParams(location.search).has('token')) return null
  try {
    const init: RequestInit = { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3500) }
    const [status, who] = await Promise.all([
      fetch('/authenticate/pair/status', { ...init, headers: { 'X-Scan-Pair': '1' } }), fetch('/authenticate/whoami', init),
    ])
    if (!status.ok || who.status !== 401) return null
    const config = await status.json()
    if (config?.enabled !== true) return null
    const portal = config.portal
    if (typeof portal === 'string' && portal.startsWith('https://') && new URL(portal).origin === portal) return { portal }
    return {}
  } catch {
    return null
  }
}

/** Reconstruct approval URLs from the trusted origin and the short code. Never follow a scanned URL. */
export function browserChallenge(
  data: Record<string, unknown>, options: BrowserPairOptions, origin: string, requested?: ApprovalMode,
): BrowserChallenge | null {
  const { mode, userCode, match, interval, expiresIn } = data
  if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0) return null
  const expiresAt = Date.now() + expiresIn * 1000
  if (requested && mode !== requested) return null
  if ((mode === undefined || mode === 'quick') && typeof match === 'string' && /^\d{6}$/.test(match)) {
    return { displayCode: match, expiresAt, interval: 2000 }
  }
  if (mode !== 'server' && mode !== 'portal') return null
  if (typeof userCode !== 'string' || !/^[A-Z]{8}$/.test(userCode)) return null
  if (typeof interval !== 'number' || !Number.isFinite(interval) || interval < 5) return null
  const base = mode === 'server' ? origin + '/authenticate/device' : options.portal && options.portal + '/device'
  const url = base + '?user_code=' + userCode
  if (!base || data['verificationUriComplete'] !== url) return null
  return { displayCode: userCode, expiresAt, interval: interval * 1000, approval: { mode, url } }
}

async function post(action: 'browser' | 'join' | 'token' | 'cancel', body: object, signal?: AbortSignal): Promise<Response> {
  const controller = new AbortController()
  const stop = () => controller.abort()
  const timeout = setTimeout(stop, 10_000)
  signal?.addEventListener('abort', stop, { once: true })
  try {
    return await fetch('/authenticate/pair/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Scan-Pair': '1' },
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'same-origin',
      keepalive: action === 'cancel', body: JSON.stringify(body), signal: controller.signal,
    })
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', stop)
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    if (signal.aborted) done()
  })
}

/** The private device code stays in this closure until completion, cancellation or expiry. */
export async function signInBrowser(
  start: BrowserPairStart, options: BrowserPairOptions, signal: AbortSignal, show: (view: BrowserChallenge) => void,
): Promise<void> {
  if (signal.aborted) return
  const joined = 'invite' in start
    ? await post('join', { ...start, client: 'browser', deviceName: 'Scan web browser', routes: true }, signal)
    : await post('browser', start, signal)
  if (!joined.ok) throw joined.status
  const data = await joined.json()
  const deviceCode = data?.deviceCode
  if (typeof deviceCode !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(deviceCode)) throw 400
  const cancel = () => { void post('cancel', { deviceCode }).catch(() => {}) }
  if (signal.aborted) return cancel()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const view = browserChallenge(data, options, location.origin, 'mode' in start ? start.mode : undefined)
    if (!view) throw 400
    show(view)
    let pause = view.interval
    while (!signal.aborted) {
      await wait(Math.min(pause, view.expiresAt - Date.now()), signal)
      if (signal.aborted) return
      if (Date.now() >= view.expiresAt) throw 410
      const result = await post('token', { deviceCode }, signal)
      if (result.status === 202) continue
      if (result.status === 429) { pause += 5000; continue }
      if (result.status !== 200) throw result.status
      if ((await result.json())?.ok !== true) throw 400
      return
    }
  } catch (error) {
    if (!signal.aborted) cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
