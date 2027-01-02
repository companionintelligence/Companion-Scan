/** Only fixed failure categories cross the network. No SDK auto-capture, request context or replay. */
import { DIAGNOSTICS_KEY } from './storage-keys.ts'

const codes = ['camera_failed', 'room_failed', 'save_failed', 'upload_failed', 'tracking_failed',
  'startup_failed', 'render_failed', 'unexpected_error', 'unhandled_rejection'] as const
export type Diagnostic = (typeof codes)[number]
type Client = 'web' | 'android' | 'ios' | 'desktop' | 'webxr' | 'editor'
type Prefs = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function diagnosticDestination(dsn?: string): string | null {
  const m = /^https:\/\/([a-f0-9]{32})@(o[0-9]+\.ingest(?:\.[a-z]{2})?\.sentry\.io)\/([0-9]+)$/.exec(dsn ?? '')
  return m ? 'https://' + m[2] + '/api/' + m[3] + '/envelope/?sentry_version=7&sentry_key=' + m[1] : null
}

export function makeDiagnostics(dsn: string | undefined, prefs: () => Prefs, send: typeof fetch, release: string) {
  const destination = diagnosticDestination(dsn)
  const last = new Map<string, number>()
  let denied = false
  const inflight = new Set<AbortController>()
  const enabled = () => {
    try { return !!destination && !denied && prefs().getItem(DIAGNOSTICS_KEY) === '1' }
    catch { return false }
  }
  function cancel() {
    for (const request of inflight) request.abort()
    inflight.clear()
  }
  function change(on: boolean) {
    denied = !on
    if (!on) cancel()
    if (!destination) return false
    try {
      if (on) prefs().setItem(DIAGNOSTICS_KEY, '1')
      else prefs().removeItem(DIAGNOSTICS_KEY)
    } catch { return false }
    return enabled() === on
  }
  async function record(code: Diagnostic, client: Client) {
    if (!destination || !enabled() || !codes.includes(code) ||
        !['web','android','ios','desktop','webxr','editor'].includes(client)) return false
    const now = Date.now()
    if (now - (last.get(code) ?? -Infinity) < 60_000 || inflight.size >= 2) return false
    last.set(code, now)
    try {
      const event_id = crypto.randomUUID().replaceAll('-', '')
      const data = {
        event_id, timestamp: now / 1000, platform: 'javascript', level: 'error',
        environment: 'production', release: /^\d+\.\d+\.\d+$/.test(release) ? 'companion-scan@' + release : undefined,
        message: 'Companion Scan / ' + code, tags: { client, operation: code }, fingerprint: ['scan', client, code],
      }
      const body = [{event_id}, {type: 'event'}, data].map(item => JSON.stringify(item)).join('\n') + '\n'
      const controller = new AbortController()
      inflight.add(controller)
      const timer = setTimeout(() => controller.abort(), 5000)
      try {
        const response = await send(destination, {method: 'POST', body, credentials: 'omit',
          redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal: controller.signal})
        return response.ok
      } finally {
        clearTimeout(timer)
        inflight.delete(controller)
      }
    } catch { return false }
  }
  return { available: !!destination, enabled, change, cancel, record }
}

export const diagnostics = makeDiagnostics(import.meta.env?.VITE_SENTRY_DSN,
  () => globalThis.localStorage, (url, init) => fetch(url, init), import.meta.env?.VITE_SCAN_RELEASE ?? '0.2.10')

let target: Client = 'web'
export function reportFailure(code: Diagnostic) { void diagnostics.record(code, target) }

export function installDiagnostics(client: Client) {
  if (!diagnostics.available) return
  target = client
  window.addEventListener('error', () => reportFailure('unexpected_error'))
  window.addEventListener('unhandledrejection', () => reportFailure('unhandled_rejection'))
  window.addEventListener('storage', event => {
    if ((!event.key || event.key === DIAGNOSTICS_KEY) && !diagnostics.enabled()) diagnostics.cancel()
  })
  document.addEventListener('webglcontextlost', () => reportFailure('render_failed'), true)
}
