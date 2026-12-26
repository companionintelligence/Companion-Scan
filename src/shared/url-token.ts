/**
 * URL tokens (A-03): what a native shell puts in a URL that cannot carry a header, in place of its session.
 *
 * A link opened in the person's browser, a WebSocket and a map tile send no Authorization header, and a URL is kept in
 * logs, in history and wherever it is shared. So the shell asks the server (POST /authenticate/url-token,
 * server/portal_auth.ts) for a token of a few minutes that covers one path and one use, and the session guard accepts
 * it there and nowhere else. The session itself goes in the Authorization header only (src/shared/shell-sign-in.ts).
 *
 *  - A picture and a file to save need none: the shell reads them with the page's fetch, which has the header
 *    (src/shared/server-picture.ts, src/ui/fp/download-file.ts).
 *  - A file too large for that, which the person's browser gets: `signedMediaUrl`, which waits for the token.
 *  - A WebSocket: `signedWsUrl`, which does the same for the socket's opening request.
 *  - A link: `signedHref` gives it an href at once, with a token the page already holds. A tap on a link to the server
 *    whose token has lapsed, or that has none yet, is held back, signed and followed (installLinkSigning), so a link left
 *    on the screen for an hour still opens.
 *
 * A Companion Hub's login in front of the server reads the header alone, so no URL token passes it
 * (docs/operations/COMPANION_HUB.md).
 *
 * A browser holds the session as a cookie, which goes with these requests by itself, so it asks for nothing and its
 * URLs are as they were. A server that answers 404 makes no URL tokens, and its sign-in status says why
 * (`noUrlTokens`): with sign-in off nothing there needs a credential, so it is asked once per page and URLs to it are as
 * they were; with sign-in on it is a Scan server from before URL tokens, which refuses these URLs until it is updated.
 */
import { mediaUrl } from './access-token.ts'
import {
  apiBase,
  apiUrl,
  isNativeShell,
  resolveApiUrl,
  shellSessionReady,
  shellSessionToken,
  withTokenParameter,
  wsUrl,
} from './api-base.ts'

/** What a URL token is for: a plain GET, or the GET that opens a WebSocket. server/portal_auth.ts reads the same two. */
export type UrlTokenUse = 'get' | 'socket'

/** A token is asked for again once less than this is left of it, so a URL is never given one about to lapse. */
const RENEW_MARGIN_MS = 30_000
const ASK_TIMEOUT_MS = 8_000

interface HeldToken {
  /** The session it was made from: after a new sign-in the page asks afresh. */
  session: string
  token: string
  expiresAt: number
}

/** The tokens this page holds, by use, server and path. */
const held = new Map<string, HeldToken>()
/** The same tokens by value, so a link's token can be told fresh or lapsed. */
const heldByValue = new Map<string, HeldToken>()
const asking = new Map<string, Promise<HeldToken | null>>()
/** Servers that answered 404 with sign-in off: nothing there needs a credential, so this page does not ask them again. */
const notOffered = new Set<string>()
/**
 * Servers that answered 404 with sign-in on, and until when they are not asked again: Scan servers from before URL
 * tokens. Kept for a minute, never for the page, so a server updated meanwhile is asked again.
 */
const outdatedUntil = new Map<string, number>()
const OUTDATED_RECHECK_MS = 60_000
/** The outdated servers the console has named, once each per page. */
const outdatedNamed = new Set<string>()

function heldKey(server: string, path: string, use: UrlTokenUse): string {
  return `${use} ${server}${path}`
}

function fresh(token: HeldToken | undefined, session: string | null): token is HeldToken {
  return token !== undefined && token.session === session && token.expiresAt - RENEW_MARGIN_MS > Date.now()
}

function keep(key: string, token: HeldToken): void {
  const now = Date.now()
  for (const [k, t] of held) if (t.expiresAt <= now) held.delete(k)
  for (const [k, t] of heldByValue) if (t.expiresAt <= now) heldByValue.delete(k)
  held.set(key, token)
  heldByValue.set(token.token, token)
}

/**
 * Why `server` answered 404 for a URL token. Its route is registered only while sign-in is on, so the server's sign-in
 * status, which every Scan server answers (GET /authenticate/status), tells the two cases apart:
 *  - Off: nothing there needs a credential, so this page does not ask it again.
 *  - On: the server is from before URL tokens. It would take the session in the URL, which this app never puts there
 *    (A-03), so a signed-in app's live sockets, and the links it opens in a browser, get 401 there until the server is
 *    updated. The console says so, once, and the server is asked again after OUTDATED_RECHECK_MS.
 *  - No answer: nothing is kept, and the next URL asks again.
 */
async function noUrlTokens(server: string, fetchFn: typeof fetch): Promise<void> {
  let enabled: unknown
  try {
    const res = await fetchFn(resolveApiUrl(server, '/authenticate/status'), {
      credentials: 'omit',
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    })
    const body = res.ok ? (await res.json().catch(() => null)) as { enabled?: unknown } | null : null
    enabled = body?.enabled
  } catch {
    return
  }
  if (enabled === false) {
    notOffered.add(server)
  } else if (enabled === true) {
    outdatedUntil.set(server, Date.now() + OUTDATED_RECHECK_MS)
    if (!outdatedNamed.has(server)) {
      outdatedNamed.add(server)
      console.warn(
        `[url-token] ${server} has sign-in on and makes no URL tokens, so it is older than this app: update the Scan server. ` +
          'Until then it refuses this app\'s live updates and the links it opens in a browser.',
      )
    }
  }
}

async function heldOrAsked(path: string, use: UrlTokenUse, fetchFn: typeof fetch): Promise<HeldToken | null> {
  await shellSessionReady()
  const session = shellSessionToken()
  const server = apiBase()
  if (!session || !server || notOffered.has(server) || (outdatedUntil.get(server) ?? 0) > Date.now()) return null
  const key = heldKey(server, path, use)
  const kept = held.get(key)
  if (fresh(kept, session)) return kept
  const inFlight = asking.get(key)
  if (inFlight) return await inFlight
  const ask = (async (): Promise<HeldToken | null> => {
    try {
      const res = await fetchFn(apiUrl('/authenticate/url-token'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session}` },
        body: JSON.stringify({ path, use }),
        credentials: 'omit',
        signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
      })
      if (res.status === 404) {
        await noUrlTokens(server, fetchFn)
        return null
      }
      const body = await res.json().catch(() => null) as { token?: unknown; expiresIn?: unknown } | null
      if (!res.ok || typeof body?.token !== 'string' || typeof body.expiresIn !== 'number') return null
      const token = { session, token: body.token, expiresAt: Date.now() + body.expiresIn * 1000 }
      keep(key, token)
      return token
    } catch {
      return null
    }
  })().finally(() => asking.delete(key))
  asking.set(key, ask)
  return await ask
}

/**
 * A URL token for `path` (a server path as a URL carries it, percent-encoded) and `use`, or null: outside a shell,
 * before sign-in, from a server that offers none, or when none could be had. A token asked for earlier is handed out
 * again while it has time left.
 */
export async function urlTokenFor(path: string, use: UrlTokenUse, fetchFn: typeof fetch = fetch): Promise<string | null> {
  return (await heldOrAsked(path, use, fetchFn))?.token ?? null
}

/** A URL token, and when to ask for the next one. */
export interface UrlTokenLease {
  token: string
  /** ms since the epoch: from then on less than RENEW_MARGIN_MS is left of the token, and `urlTokenFor` asks for a new one. */
  renewAt: number
}

/**
 * `urlTokenFor`, with when to ask again, for a page that keeps making URLs of its own with the token in them, such as the
 * map's tile addresses (src/geo/tile-access.ts): asking again at `renewAt` keeps every URL it makes on a token with time left.
 */
export async function urlTokenLease(path: string, use: UrlTokenUse, fetchFn: typeof fetch = fetch): Promise<UrlTokenLease | null> {
  const token = await heldOrAsked(path, use, fetchFn)
  return token ? { token: token.token, renewAt: token.expiresAt - RENEW_MARGIN_MS } : null
}

/**
 * The path a URL token for the server path `url` covers: the file's name up to its first `.`, so one token opens the files
 * of one scan. `/scans/<name>.` covers `<name>.glb`, `<name>.floor-plan.svg`, and the files a page derives from one link,
 * such as the floor plan's DXF beside its JSON. A path whose last name has no `.` is its own scope. Null for a URL that is
 * not a path on the Scan server, and for a world route, which takes the world's own token (src/shared/access-token.ts).
 */
export function urlTokenScope(url: string): string | null {
  if (!url.startsWith('/') || url.startsWith('//') || url.startsWith('/worlds/')) return null
  let pathname: string
  try {
    pathname = new URL(url, 'http://path.invalid').pathname
  } catch {
    return null
  }
  const slash = pathname.lastIndexOf('/')
  // From the name's second character: a name that starts with a dot is its own scope.
  const dot = pathname.indexOf('.', slash + 2)
  return dot > 0 ? pathname.slice(0, dot + 1) : pathname
}

/** `mediaUrl` (src/shared/access-token.ts) for a link the page follows to the server path `url`, with a URL token in a shell. */
export async function signedMediaUrl(url: string, accessToken: string): Promise<string> {
  const scope = urlTokenScope(url)
  return mediaUrl(url, accessToken, scope ? await urlTokenFor(scope, 'get') : null)
}

/** `wsUrl` (src/shared/api-base.ts) for a WebSocket to the server path `path`, with a URL token for the socket in a shell. */
export async function signedWsUrl(path: string): Promise<string> {
  let pathname: string | null = null
  try {
    pathname = new URL(path, 'http://path.invalid').pathname
  } catch {
    // No token for a path that is not one.
  }
  return withTokenParameter(wsUrl(path), pathname ? await urlTokenFor(pathname, 'socket') : null)
}

/**
 * The href for a link to the server path `url` that a person follows: `mediaUrl`'s, with a URL token when the page
 * holds one for it with time left. A tap on it in a shell signs it first when it needs it (installLinkSigning).
 */
export function signedHref(url: string, accessToken: string): string {
  const scope = urlTokenScope(url)
  const session = isNativeShell() ? shellSessionToken() : null
  const kept = scope && session ? held.get(heldKey(apiBase(), scope, 'get')) : undefined
  return mediaUrl(url, accessToken, fresh(kept, session) ? kept.token : null)
}

/** The part of a link the tap handler reads and writes. */
export interface SignableLink {
  getAttribute(name: string): string | null
  setAttribute(name: string, value: string): void
  click(): void
}

/** The part of a click the tap handler reads. */
export interface LinkClick {
  defaultPrevented: boolean
  target: unknown
  preventDefault(): void
  stopPropagation(): void
}

/** Set while a link signed here is clicked again, so that click goes through. */
let following = false
let linkSigningInstalled = false

/** The link a click landed on: an `<a href>`, or the one an element inside it belongs to. */
function clickedLink(target: unknown): SignableLink | null {
  const element = target as { closest?: (selector: string) => unknown } | null
  return (element?.closest?.('a[href]') as SignableLink | null | undefined) ?? null
}

/**
 * Holds back a tap on a link to the Scan server whose `token` is not a URL token this page holds with time left, gives
 * the link a fresh one, and follows it. A link elsewhere, a world's link (it carries the world's token), and a link
 * that needs nothing are left to the browser. A link that cannot be signed (no session, or a server with no URL
 * tokens) is followed as it is, and the server answers it.
 */
export function onLinkClick(event: LinkClick, fetchFn: typeof fetch = fetch): void {
  if (following || event.defaultPrevented) return
  const link = clickedLink(event.target)
  const href = link?.getAttribute('href') ?? ''
  const server = apiBase()
  if (!link || !server || !href.startsWith(`${server}/`)) return
  let target: URL
  try {
    target = new URL(href)
  } catch {
    return
  }
  const scope = urlTokenScope(target.pathname)
  if (!scope || target.pathname.startsWith('/authenticate')) return
  const session = shellSessionToken()
  if (fresh(heldByValue.get(target.searchParams.get('token') ?? ''), session)) return
  // Held back before the link's own listeners see it: they see the click that follows, once.
  event.preventDefault()
  event.stopPropagation()
  void (async () => {
    const token = await urlTokenFor(scope, 'get', fetchFn)
    // Pointed elsewhere while the token was asked for: that is the link now, and this tap is spent.
    if (link.getAttribute('href') !== href) return
    if (token) link.setAttribute('href', withTokenParameter(href, token))
    following = true
    try {
      link.click()
    } finally {
      following = false
    }
  })()
}

/** Signs the links a person taps on `target` (the page's document), in a native shell. Once per page. */
export function installLinkSigning(target: { addEventListener(type: 'click', listener: (event: MouseEvent) => void, capture: boolean): void }): void {
  if (linkSigningInstalled || !isNativeShell()) return
  linkSigningInstalled = true
  target.addEventListener('click', (event) => onLinkClick(event), true)
}

if (typeof document !== 'undefined') installLinkSigning(document)
