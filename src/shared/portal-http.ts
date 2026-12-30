/**
 * How a native shell talks to the Companion Portal (CI-Portal) for its device sign-in
 * (src/shared/portal-device-sign-in.ts): one request, one answer, over the page's fetch or, in the phone apps, over
 * Capacitor's native HTTP.
 *
 * Why native HTTP in the phone apps. Capacitor's HTTP plugin sends the request from the app, where no CORS applies, so
 * the phone apps reach every Portal route they use whichever origins that Portal admits. CI-Portal admits the apps'
 * origins (capacitor://localhost, https://localhost) on its code and token routes (corsAllowOrigin.ts). On finding the
 * person's servers (/api/users/me/apps), renewing the token (/api/auth/oauth2/token) and signing out
 * (/api/auth/oauth2/revoke) it admits them only from S5 of the 2026-12-04 sign-in plan; a Portal without S5 refuses the
 * WebView's fetch there. The plugin is part of Capacitor and registered in both apps whatever
 * mobile/capacitor.config.ts says: `CapacitorHttp.enabled: false` there only keeps it from replacing the page's own
 * fetch and XMLHttpRequest, and they stay as they are.
 *
 * The desktop app has no HTTP plugin of its own, so it uses fetch, and those three routes need the Portal to admit
 * tauri://localhost and http://tauri.localhost as well (S5).
 *
 * This module imports nothing of the app's, so the session store can use it without a cycle.
 */

export interface PortalRequest {
  url: string
  method: 'GET' | 'POST'
  headers?: Record<string, string>
  /** Already encoded, as its Content-Type says: JSON or a form. */
  body?: string
}

/** An answer: its status, and its body read as JSON (null when it was not JSON). */
export interface PortalReply {
  status: number
  body: unknown
}

/** Sends one request. Rejects only when no answer came: no network, a timeout, or an origin the Portal refused. */
export type PortalTransport = (request: PortalRequest) => Promise<PortalReply>

/** How long one Portal request may take. The renewal waits this long at most before the page goes on without it. */
export const PORTAL_TIMEOUT_MS = 15_000

function readJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

/**
 * The page's fetch, read when each request is sent, so a shell's session wrapper (installShellSession in
 * src/shared/shell-sign-in.ts) is in the path. It passes requests to any origin but the Scan server through untouched.
 * No cookie goes: the Portal is told who this is by the tokens alone.
 */
export function fetchTransport(fetchFn?: typeof fetch, timeoutMs = PORTAL_TIMEOUT_MS, pinned = false): PortalTransport {
  return async ({ url, method, headers, body }) => {
    const send = fetchFn ?? globalThis.fetch
    const res = await send(url, {
      method,
      headers,
      body,
      credentials: 'omit',
      ...(pinned ? { redirect: 'error' as const } : {}),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
    return { status: res.status, body: readJson(await res.text().catch(() => '')) }
  }
}

/** The part of Capacitor's HTTP plugin this module uses. */
export interface NativeHttpPlugin {
  request(options: {
    url: string
    method: string
    headers: Record<string, string>
    data?: string
    disableRedirects?: boolean
    connectTimeout?: number
    readTimeout?: number
  }): Promise<{ status: number; data?: unknown }>
}

/**
 * Capacitor's HTTP plugin. A string body is sent as it is on both platforms, once a Content-Type is set (Android
 * CapacitorHttpUrlConnection.setRequestBody, iOS CapacitorUrlRequest.getRequestData). It answers an HTTP error with its
 * status, as fetch does, and rejects when no answer came. Its body is JSON already parsed when the answer said it was
 * JSON, and text otherwise.
 */
export function nativeTransport(http: NativeHttpPlugin, timeoutMs = PORTAL_TIMEOUT_MS, pinned = false): PortalTransport {
  return async ({ url, method, headers, body }) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    // The plugin's own timeouts end a slow connection; this ends a call that never comes back at all, so a renewal
    // cannot hold the app's requests for ever.
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('The Portal did not answer')), timeoutMs * 2)
    })
    const call = http.request({
      url,
      method,
      headers: headers ?? {},
      ...(body === undefined ? {} : { data: body }),
      ...(pinned ? { disableRedirects: true } : {}),
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    })
    const reply = await Promise.race([call, late]).finally(() => clearTimeout(timer))
    const data = reply.data
    return { status: reply.status, body: typeof data === 'string' ? readJson(data) : (data ?? null) }
  }
}

/** Capacitor's HTTP plugin inside a phone app, or null: a browser, the desktop app, or a build without it. */
function nativeHttp(): NativeHttpPlugin | null {
  const cap = (globalThis as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { CapacitorHttp?: Partial<NativeHttpPlugin> } }
  }).Capacitor
  if (cap?.isNativePlatform?.() !== true) return null
  const http = cap.Plugins?.CapacitorHttp
  return http && typeof http.request === 'function' ? http as NativeHttpPlugin : null
}

/**
 * How this build reaches the Portal: native HTTP in the phone apps, fetch everywhere else. `pinned` never follows a
 * redirect. The server check (src/ui/server-setting.ts) uses it too, to see a redirect that a phone's page can't.
 */
export function portalTransport({ pinned = false, timeoutMs = PORTAL_TIMEOUT_MS }: { pinned?: boolean, timeoutMs?: number } = {}): PortalTransport {
  const http = nativeHttp()
  return http ? nativeTransport(http, timeoutMs, pinned) : fetchTransport(undefined, timeoutMs, pinned)
}

/** `fields` as a form body (application/x-www-form-urlencoded): how OAuth token and revocation requests are sent. */
export function formBody(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString()
}
