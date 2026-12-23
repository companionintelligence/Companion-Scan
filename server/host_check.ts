/**
 * The Host names the API answers to (S-06 of the 2026-12-02 iOS review).
 *
 * DNS rebinding: a web page on a name its owner controls has that name point at this machine, and the browser then
 * sends the page's requests to the API, and hands it the answers, as if the API were the page's own origin. With
 * sign-in off the API takes anyone as an editor, so such a page could read and change every Place. Each of those
 * requests still names the page's host in its Host header, so the API answers only names that reach it honestly and
 * refuses every other with 421 Misdirected Request before any route runs, the WebSocket upgrades included:
 *
 *  - an IP address, IPv4 or bracketed IPv6: a page cannot be moved from its own name onto an address, so this admits
 *    127.0.0.1 and [::1], the LISTEN_HOST address, and a LAN or tailnet address;
 *  - `localhost` and any `*.localhost` name, which resolve to this machine and nowhere else (RFC 6761); Vite's proxy
 *    sends `localhost:8000`, API_TARGET's default, with changeOrigin;
 *  - a name of one label: a container's own name on a Docker network, or the app's on a Hub, which no public DNS
 *    answers;
 *  - the names this server is configured with: TAILSCALE_HOSTNAME, and the hosts of ALLOWED_ORIGIN_PREFIX,
 *    APP_BASE_URL and FDANYONE_CALLBACK_BASE (where the 4D subsystem fetches clips from);
 *  - on a Companion Hub, the app's own names, which the Hub writes into the app's env and its Traefik routers match on
 *    (HUB_APP_HOST_VARIABLES): APP_LOCAL_DOMAIN, the `<app>.<LOCAL_DOMAIN>` name the Cloudflare tunnel and the LAN reach
 *    it by; APP_DOMAIN, its public name, or the Hub's LAN host and the app's port; and APP_BASE_HOST, the host of
 *    APP_BASE_URL;
 *  - on a Companion Hub, the names the Hub lists in HUB_GATEWAY_ALLOWED_HOSTS (v0.3.17 and later), where an entry after
 *    a leading dot answers every name under it. They are the names that reach the app past Traefik's routers: Private
 *    VPN is `tailscale serve` straight to the container, which passes on the Host the tailnet browser used (`.ts.net`);
 *    the Hub's other containers call `host.docker.internal`; and when the app's port is open on the network, a browser
 *    on the LAN uses the Hub's LAN name (`.local`, `.lan` and the other LAN suffixes). A Hub that writes no list, an
 *    older one or a newer one that could not name every host, still routes by those names, so on a Hub without the
 *    list the entries that name no particular Hub are answered: `host.docker.internal`, `.ts.net` and the LAN
 *    suffixes (HUB_FIXED_ALLOWED_HOSTS).
 *
 * Each with any port, as Vite's own check does (`server.allowedHosts` in vite.config.ts). A request with no Host header
 * (HTTP/1.0), which no browser sends, is answered too. Once for each refused name, the log says how to allow it.
 * tests/unit/server/host_check.test.ts covers the rules, and host_check_server.test.ts the running server.
 */
import type { MiddlewareHandler } from 'hono'
import { isIPv4, isIPv6 } from 'node:net'
import { escapeControlChars } from './wp-a-log.ts'

/**
 * The variables Companion Hub sets to the app's own host names: CI-Hub's OWN_HOST_VARIABLES
 * (packages/backend/src/modules/app-lifecycle/commands/compose-preparation.ts), the names its router rules may name.
 * A value may carry a port (APP_DOMAIN is `<address>:<port>` for an app that is not exposed), which is dropped.
 */
export const HUB_APP_HOST_VARIABLES = ['APP_LOCAL_DOMAIN', 'APP_DOMAIN', 'APP_BASE_HOST'] as const

/**
 * The variable Companion Hub v0.3.17 and later writes into every app's env with the Host names a guard against DNS
 * rebinding should answer: CI-Hub's GATEWAY_ALLOWED_HOSTS_ENV_KEY (packages/backend/src/modules/apps/
 * gateway-allowed-hosts.ts). Comma-separated, each a host name or, after a leading dot, every name under one: the
 * tunnel's Host, the Private VPN router's `<app>.<store>`, `host.docker.internal`, `.ts.net`, the LAN suffixes when
 * the app's port is open on the network, and names the operator added. The Hub leaves it unset when it cannot name
 * them all.
 */
export const HUB_ALLOWED_HOSTS_VARIABLE = 'HUB_GATEWAY_ALLOWED_HOSTS'

/**
 * The entries of that list that name no particular Hub, answered on a Hub that writes no list: CI-Hub's
 * DOCKER_HOST_ALIAS and TAILNET_HOST_SUFFIX, and LAN_HOST_SUFFIXES from @ci-hub/common, since the app cannot tell
 * whether its port is open on the network (a Hub as old as v0.2.65 published it on every interface). A page on the
 * internet cannot be served from one of these names and then point it at this machine: Tailscale hands out the names
 * under `ts.net`, and the others resolve only on this machine or on the LAN.
 */
export const HUB_FIXED_ALLOWED_HOSTS = [
  'host.docker.internal',
  '.ts.net',
  '.local',
  '.lan',
  '.home',
  '.home.arpa',
  '.internal',
] as const

/**
 * The names allowed besides the ones every install answers to: lowercased, with no port and no trailing dot. A host
 * under one of `suffixes`, each kept with its leading dot, is allowed too, so `.ts.net` answers `box.tail-net.ts.net`
 * and neither `ts.net` nor `evilts.net`. `onHub` says the list holds a Companion Hub's entries (hubAllowedHosts),
 * which changes what the log line advises.
 */
export interface HostAllowlist {
  names: ReadonlySet<string>
  suffixes: ReadonlySet<string>
  onHub: boolean
}

/** How many refused names the log reports, so a caller trying name after name cannot fill it. */
export const MAX_LOGGED_REFUSALS = 100

/** One label of a host name: up to 63 letters, digits, `-` and `_`, as a container name may have (RFC 1035). */
const LABEL = '[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?'
const HOST_NAME = new RegExp(`^${LABEL}(?:\\.${LABEL})*$`)
/** The longest name DNS carries. */
const MAX_NAME_LENGTH = 253

/**
 * The host of a Host header, lowercased and without its port or a trailing dot; an IPv6 address keeps its brackets.
 * Null for a value that is not a host with an optional port.
 */
export function hostOfHeader(value: string): string | null {
  const host = value.trim().toLowerCase()
  if (host.startsWith('[')) {
    const end = host.indexOf(']')
    if (end < 0) return null
    const rest = host.slice(end + 1)
    if (rest !== '' && !/^:\d{1,5}$/.test(rest)) return null
    return isIPv6(host.slice(1, end)) ? host.slice(0, end + 1) : null
  }
  const colon = host.indexOf(':')
  if (colon >= 0 && !/^\d{1,5}$/.test(host.slice(colon + 1))) return null
  const name = (colon >= 0 ? host.slice(0, colon) : host).replace(/\.$/, '')
  return name.length <= MAX_NAME_LENGTH && HOST_NAME.test(name) ? name : null
}

/** The host of a URL, as hostOfHeader gives it, or null when the value is not a URL. */
function hostOfUrl(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    return hostOfHeader(new URL(url).host)
  } catch {
    return null
  }
}

/**
 * The names and suffixes a Companion Hub routes to the app by, from the app's env: the entries of
 * HUB_GATEWAY_ALLOWED_HOSTS when the Hub wrote any; else HUB_FIXED_ALLOWED_HOSTS when one of HUB_APP_HOST_VARIABLES
 * says the app runs on a Hub; else none.
 */
export function hubAllowedHosts(env: Readonly<Record<string, string | undefined>>): string[] {
  const listed = (env[HUB_ALLOWED_HOSTS_VARIABLE] ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
  if (listed.length > 0) return listed
  return onCompanionHub(env) ? [...HUB_FIXED_ALLOWED_HOSTS] : []
}

/**
 * The app's own names a Companion Hub set in its env (HUB_APP_HOST_VARIABLES), each once, as the Hub wrote them. Empty off a
 * Hub: the Hub writes them for every app it installs, and nothing else sets them.
 */
export function hubAppNames(env: Readonly<Record<string, string | undefined>>): string[] {
  return [...new Set(HUB_APP_HOST_VARIABLES.map((name) => (env[name] ?? '').trim()).filter((value) => value !== ''))]
}

/**
 * Whether the app runs on a Companion Hub (one of HUB_APP_HOST_VARIABLES is set). There the Hub gives phones the app's
 * address and Scan's install form has no host name or port field, so the start log leaves out the advice for a server of
 * its own: the host name to set and the HTTPS port to open (server/main.ts).
 */
export function onCompanionHub(env: Readonly<Record<string, string | undefined>>): boolean {
  return hubAppNames(env).length > 0
}

/**
 * The allowlist for the configured names: host names as they are, the hosts of origins or URLs, and a Hub's entries
 * (hubAllowedHosts), where one after a leading dot is a suffix. A value that is none of these is left out.
 */
export function hostAllowlist(config: {
  names?: readonly (string | null | undefined)[]
  urls?: readonly (string | null | undefined)[]
  hubHosts?: readonly string[]
}): HostAllowlist {
  const names = new Set<string>()
  const suffixes = new Set<string>()
  for (const name of config.names ?? []) {
    const host = name ? hostOfHeader(name) : null
    if (host) names.add(host)
  }
  for (const url of config.urls ?? []) {
    const host = hostOfUrl(url)
    if (host) names.add(host)
  }
  for (const entry of config.hubHosts ?? []) {
    const value = entry.trim().toLowerCase()
    if (value.startsWith('.')) {
      const under = value.slice(1).replace(/\.$/, '')
      if (under.length < MAX_NAME_LENGTH && HOST_NAME.test(under)) suffixes.add(`.${under}`)
      continue
    }
    const host = hostOfHeader(value)
    if (host) names.add(host)
  }
  return { names, suffixes, onHub: (config.hubHosts ?? []).length > 0 }
}

/** Whether the API answers a request whose Host header is `header` (undefined when there is none). */
export function isAllowedHost(header: string | undefined, list: HostAllowlist): boolean {
  if (header === undefined) return true
  const host = hostOfHeader(header)
  if (host === null) return false
  if (host.startsWith('[') || isIPv4(host)) return true
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (!host.includes('.')) return true
  if (list.names.has(host)) return true
  for (const suffix of list.suffixes) {
    if (host.endsWith(suffix)) return true
  }
  return false
}

/**
 * The log line for a refused name: what was refused, and how to allow it. Off a Hub, ALLOWED_ORIGIN_PREFIX is the
 * setting to use, and it does more than allow a name: it is also the base of share links and of the default 4D
 * callback (viteBaseUrlFromEnv in server/main.ts), so the line says so, and says which scheme to give it. On a Hub
 * (`onHub`) the app's env is the Hub's to write, and Scan's install form has no field for that setting, so the line
 * says which names the Hub gives and to open the app by one of them.
 */
export function refusedHostLine(header: string, onHub = false): string {
  const host = hostOfHeader(header)
  // A Host header can carry C1 controls (bytes 0x80 to 0x9f), which JSON.stringify leaves as they are. @hono/node-server
  // checks Host only when it builds the request URL from it: a request whose target is an absolute URL
  // (`GET http://127.0.0.1:8000/ HTTP/1.1`) takes the URL from the target, so its Host reaches this line as it was sent.
  const named = escapeControlChars(JSON.stringify(header.slice(0, 200)))
  if (host === null) return `Refused a request with 421: its Host header, ${named}, is not a host name.`
  const refused = `Refused a request for ${named} with 421: this server does not answer to ${host}.`
  if (onHub) {
    return (
      `${refused} On a Companion Hub it answers IP addresses, localhost, one-label names, the app's names the Hub ` +
      `sets (APP_LOCAL_DOMAIN, APP_DOMAIN, APP_BASE_HOST and the host of APP_BASE_URL), and the names in ` +
      `HUB_GATEWAY_ALLOWED_HOSTS, which the Hub writes from v0.3.17: its tailnet names under .ts.net, ` +
      `host.docker.internal, and its LAN names when the app's port is open on the network. A Hub that writes no ` +
      `such list gets host.docker.internal and every name under .ts.net, .local, .lan, .home, .home.arpa and ` +
      `.internal. Open the app by the Hub's address or one of those names (docs/operations/COMPANION_HUB.md).`
    )
  }
  return (
    `${refused} If it is reached by that name, set ALLOWED_ORIGIN_PREFIX to that name's origin, with the scheme and ` +
    `port its pages are served on (https://${host}:<port> through Vite, http://${host}:<port> where this server ` +
    `serves plain HTTP). That also moves the base of share links and of the default 4D callback there, so if the ` +
    `pages are served on another name, set FDANYONE_CALLBACK_BASE to the origin they are served on. Already ` +
    `answered: IP addresses, localhost, one-label names, TAILSCALE_HOSTNAME and the host of APP_BASE_URL ` +
    `(server/host_check.ts).`
  )
}

/** The answer to a refused request. */
export const MISDIRECTED_BODY = {
  error: 'This server does not answer to that host name. The server log says how to allow it.',
  code: 'misdirected-host',
}

/**
 * Middleware that answers a request for a name outside `list` with 421, and passes every other on. `warn` is given the
 * log line once for each refused name, up to MAX_LOGGED_REFUSALS names.
 */
export function hostGuard(list: HostAllowlist, warn: (line: string) => void): MiddlewareHandler {
  const logged = new Set<string>()
  return async (c, next) => {
    const header = c.req.header('host')
    if (isAllowedHost(header, list)) return await next()
    const key = (header ?? '').trim().toLowerCase()
    if (logged.size < MAX_LOGGED_REFUSALS && !logged.has(key)) {
      logged.add(key)
      warn(refusedHostLine(header ?? '', list.onHub))
    }
    return c.json(MISDIRECTED_BODY, 421)
  }
}
