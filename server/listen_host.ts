/**
 * The address the API server listens on (S-03 of the 2026-12-02 iOS review).
 *
 * LISTEN_HOST, beside PORT: the name subsystems/4d-capture and subsystems/vps-worker already give their own listen
 * address (ADR 0001). Unset, it is the loopback address. Under `npm start` and the systemd units the phones and
 * browsers reach the API through Vite's HTTPS port, and Vite forwards to API_TARGET on this machine (vite.config.ts),
 * so they do not need the API's own port. A caller on another machine that does, such as a development build pointed
 * at http://<this machine>:8000, needs LISTEN_HOST set. The Docker image sets 0.0.0.0: there the server is the only
 * process, and it serves the app and the API on one port.
 *
 * The server used to listen on 0.0.0.0 with no setting, over plain HTTP. The default takes that port off the Wi-Fi and
 * the tailnet, and nothing more. With sign-in off no route asks who is calling, and Vite listens on every interface
 * and forwards the scan and Place routes, so anyone who reaches the HTTPS page port can still read and delete every
 * scan.
 * Sign-in is what protects the scans (docs/operations/DEPLOY.md; listen_host.test.ts reads Vite's bind and routes).
 * Off the loopback address with no session guard the server prints one warning at start, and starts anyway, because
 * refusing would break the deployments that open it on purpose. A value that is not an address stops it at start, as
 * a sign-in setting nobody could sign in through does (portalConfigProblem). Vite gives the same warning for its page
 * port once it listens off the loopback address and the API answers that sign-in is off with no SCAN_REQUIRE_AUTH=1
 * closing its routes (vite.config.ts), since that port serves the scans whatever LISTEN_HOST is.
 */
import { isIP } from 'node:net'

export const LISTEN_HOST_ENV = 'LISTEN_HOST'

/**
 * This machine only. vite.config.ts's default API_TARGET, http://localhost:8000, reaches it (Node tries each address
 * the name resolves to), and the cscan-web unit's health wait asks this address itself.
 */
export const DEFAULT_LISTEN_HOST = '127.0.0.1'

export type ListenHostSetting = { host: string; problem: null } | { host: null; problem: string }

/**
 * The listen address LISTEN_HOST asks for, or why it cannot be used. Unset or blank is the default, and so is
 * `localhost`: Node would listen on whichever one address the name resolves to first, often `::1`, which a caller that
 * asks 127.0.0.1 misses, as the cscan-web unit's health wait (http://127.0.0.1:$PORT/health) does. An IPv6 address may
 * come in brackets, and is kept in its shortest spelling. A host name is refused, because it would listen on whatever
 * one address it resolved to that day.
 */
export function resolveListenHost(raw: string | null | undefined): ListenHostSetting {
  const value = (raw ?? '').trim()
  if (value === '' || value.toLowerCase() === 'localhost') return { host: DEFAULT_LISTEN_HOST, problem: null }
  const bare = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value
  const family = isIP(bare)
  if (family === 4) return { host: bare, problem: null }
  if (family === 6) return { host: shortestIPv6(bare), problem: null }
  return {
    host: null,
    problem: `${LISTEN_HOST_ENV}=${JSON.stringify(value)} is not an IP address. Leave it unset for ${DEFAULT_LISTEN_HOST} ` +
      '(this machine only), or set 0.0.0.0 for every interface, or one address of this machine, such as its tailnet ' +
      'address (tailscale ip -4).',
  }
}

/** `0:0:0:0:0:0:0:1` as `::1`. An address with a zone (`fe80::1%en0`) is kept as it came: a URL cannot hold one. */
export function shortestIPv6(address: string): string {
  try {
    return new URL(`http://[${address}]/`).hostname.slice(1, -1)
  } catch {
    return address
  }
}

/** True for 127.0.0.0/8, `::1` and an IPv4-mapped 127 address: nothing but this machine reaches them. */
export function isLoopbackAddress(host: string): boolean {
  if (isIP(host) === 4) return host.split('.')[0] === '127'
  if (isIP(host) !== 6) return false
  const short = shortestIPv6(host)
  return short === '::1' || /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/i.test(short)
}

function isEveryInterface(host: string): boolean {
  return host === '0.0.0.0' || host === '::'
}

/** The address as it goes in a URL: an IPv6 address in brackets. */
function urlHost(host: string): string {
  return isIP(host) === 6 ? `[${host}]` : host
}

/**
 * The line the server prints once it listens. The test harnesses read the port from it when PORT=0, with
 * `/Listening on https?:\/\/[^:\s/]+:(\d+)/` (tests/unit/server/server_core_harness.ts and the others), which every IPv4
 * address matches, the default included. `localhost` follows in brackets when it reaches the server, as it did when
 * the server always listened on 0.0.0.0.
 */
export function listeningLine(host: string, port: number): string {
  const byLocalhost = host === '127.0.0.1' || host === '::1' || isEveryInterface(host)
  return `Listening on http://${urlHost(host)}:${port}/${byLocalhost ? ` (http://localhost:${port}/)` : ''}`
}

/**
 * Which port a warning is about: the API's own (`api`, at LISTEN_HOST), or Vite's HTTPS page port (`page`), which
 * npm start and the cscan-web unit open on every interface and which forwards the scan and Place routes to the API
 * whatever LISTEN_HOST is (vite.config.ts, PROXIED_ROUTES).
 */
export type OpenListener = 'api' | 'page'

/**
 * The warning for a port that other machines can reach while no route asks who is calling, or null. `sessionGuard` is
 * whether main.ts installs the session guard: sign-in on, or SCAN_REQUIRE_AUTH=1.
 *
 * Sign-in is the fix it names. Under npm start and the systemd units, leaving LISTEN_HOST unset is not one: Vite's
 * HTTPS page port forwards the scan and Place routes from every interface, so it says so rather than offer it. In a
 * container the published port is the only way in, so publishing it on 127.0.0.1 does keep other machines out.
 *
 * The server says it for its own port (main.ts). Vite says it for the page port (`page`, vite.config.ts), because only
 * Vite knows the address it listens on: with the API on 127.0.0.1 the server has nothing to warn about at its own port,
 * while the page port still serves every scan to anyone who reaches it.
 */
export function openListenWarning(
  host: string, port: number, sessionGuard: boolean, listener: OpenListener = 'api',
): string | null {
  if (sessionGuard || isLoopbackAddress(host)) return null
  const where = isEveryInterface(host) ? 'on any address of this machine' : `at ${urlHost(host)}`
  const anyone = `anyone who can reach port ${port} ${where} can read, change and delete every scan and Place`
  const signIn = 'Turn sign-in on (PORTAL_OIDC_ENABLED with OIDC_ISSUER_URL).'
  if (listener === 'page') {
    return `WARNING: Vite listens on ${isEveryInterface(host) ? 'every interface' : urlHost(host)} and sign-in is off, ` +
      `so ${anyone}, with no account: it forwards the scan and Place routes to the API whatever ${LISTEN_HOST_ENV} is. ` +
      `${signIn} Or firewall port ${port} so only the tailnet reaches it. Vite serves anyway (docs/operations/DEPLOY.md).`
  }
  return `WARNING: ${LISTEN_HOST_ENV} is ${host} and sign-in is off, so ${anyone}, over plain HTTP and with no account. ` +
    `${signIn} Under npm start or the systemd units, leaving ` +
    `${LISTEN_HOST_ENV} unset closes this port only: the HTTPS page port forwards the scan and Place routes to anyone ` +
    'who reaches it. In a container, publishing the port on 127.0.0.1 or a private network only (docker run -p ' +
    '127.0.0.1:8000:8000) keeps other machines out. The server starts anyway (docs/operations/DEPLOY.md).'
}
