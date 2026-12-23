/**
 * Who a request came from when a proxy forwarded it (C-02 of the 2026-12-02 iOS review).
 *
 * Phones and browsers reach the API through Vite's HTTPS port, and Vite forwards the API routes to it from this machine
 * (vite.config.ts). Every request then arrives from 127.0.0.1, with the Host Vite rewrote to the API's own
 * (`changeOrigin`). On a Companion Hub, Traefik stands in front of the app the same way. So the proxy says who the
 * client was: X-Forwarded-For its address, X-Forwarded-Proto whether it came over HTTPS, and X-Forwarded-Host the name
 * it opened. Anyone can send those headers, so the server believes them only from a proxy it trusts:
 *
 *  - a loopback address, always: Vite, `vite preview`, or any proxy on this machine. Whatever runs here can call the API
 *    itself anyway;
 *  - the addresses and ranges in HUB_TRUSTED_PROXY_CIDRS, comma-separated. From v0.3.2 a Companion Hub writes into each
 *    app's env the proxies in front of it that it can vouch for: Traefik's address on the Hub network and the two edge
 *    hops before Traefik, cloudflared and the Tailscale sidecar, each as a /32 (CI-Hub's ProxyTrustService), and leaves
 *    it out when it can vouch for none. Off a Hub, a reverse proxy of your own that reaches the server from another
 *    address can be listed there too.
 *
 * From any other peer the headers are ignored, so nobody who reaches the API's port directly can choose the address a
 * sign-in is sent back to, the rate-limit bucket it is counted in, the address the approval page names, or a cookie's
 * flags. From a trusted peer:
 *
 *  - the client's address is the nearest address in X-Forwarded-For that is not a trusted proxy itself, walking back
 *    from the peer. An entry that is not an address ends the walk at the proxy before it. So does a loopback entry
 *    after a hop that is not loopback: only while every hop after it, the peer included, is loopback can it be this
 *    machine. Past a listed proxy on another machine it is that machine's own loopback. So does an entry that is the
 *    address of the proxy that wrote it, as when Caddy on a listed machine reaches nginx there by the machine's own
 *    address. Whatever its client wrote before either would otherwise choose the address;
 *  - the connection is HTTPS when the last X-Forwarded-Proto entry, the one the trusted proxy wrote, is `https` (or
 *    `wss`, which Vite writes for a WebSocket);
 *  - the origin is the last X-Forwarded-Host entry, under that scheme, when it names a host this server answers to
 *    (host_check.ts). One it does not answer to is set aside, with one log line for each such name, and the origin is
 *    the request's own scheme and Host. With no X-Forwarded-Host the origin is the Host under the forwarded scheme.
 *
 * Vite keeps a client's own X-Forwarded-Host and adds to a client's X-Forwarded-For and -Proto, so vite.config.ts drops
 * the client's copies of -Host and -Proto before Vite writes its own. It moves the client's X-Forwarded-For into
 * CALLER_FORWARDED_FOR. Through Vite the walk above sees the address Vite's caller connected from. It reads on into
 * what that caller wrote only when the caller is a proxy listed in HUB_TRUSTED_PROXY_CIDRS. A caller on this machine,
 * such as a tunnel, is not read on past: it may be a relay that names no client (a TCP port forward, or Funnel's TCP
 * mode), whose client would then choose its own budget and the address the approval page names. Every such caller is
 * its own address, as a request straight to this port is. On a Hub's Private VPN path, `tailscale serve` reaches the
 * container from an address in neither set: there the headers are ignored and every tailnet visitor is the sidecar's
 * address. A narrower answer, never a spoofable one, as CI-Hub puts it. A Hub sets APP_BASE_URL for the app, so the
 * addresses sign-in sends people to do not depend on the headers there.
 *
 * Tests: tests/unit/server/forwarded.test.ts (the rules, with the peer given), sign_in_vite_server.test.ts (the real
 * server behind the real Vite, `vite` and `vite preview`), forwarded_server.test.ts (the real server reached from
 * another address: with no proxy listed, and as a Hub's Traefik in HUB_TRUSTED_PROXY_CIDRS).
 */
import { BlockList, isIP } from 'node:net'
import { type HostAllowlist, hostOfHeader, isAllowedHost, MAX_LOGGED_REFUSALS } from './host_check.ts'
import { isLoopbackAddress } from './listen_host.ts'
import { remoteAddressOf } from './wp-a-client-logs.ts'
import { escapeControlChars } from './wp-a-log.ts'

/** The variable a Companion Hub writes the proxies it vouches for into: CI-Hub's TRUSTED_PROXY_ENV_KEY. */
export const TRUSTED_PROXIES_VARIABLE = 'HUB_TRUSTED_PROXY_CIDRS'

/** The most X-Forwarded-For entries the walk looks at. A real chain is two or three hops long. */
const MAX_HOPS = 16

/**
 * The header Vite puts the X-Forwarded-For its caller sent in, after it deletes any copy the caller sent of this one
 * (vite.config.ts, which spells the name itself). Vite then writes X-Forwarded-For as the caller's address alone, so a
 * relay on this machine that names no client cannot pass on a list its own client wrote. The walk reads this header only
 * past a caller listed in HUB_TRUSTED_PROXY_CIDRS. public_gate.ts reads it only to refuse, whatever the walk says.
 * The desktop app's phone server moves the list its own caller sent into this header the same way
 * (desktop/src-tauri/src/phone_server.rs).
 */
export const CALLER_FORWARDED_FOR = 'x-scan-caller-forwarded-for'

/**
 * The header Vite keeps a CALLER_FORWARDED_FOR its caller sent in, in place of dropping it (vite.config.ts). The caller
 * is then a relay in front of Vite that moved its own caller's list, such as the desktop app's phone server on this
 * machine, or it wrote the header itself. The walk never reads it, so it chooses no address. public_gate.ts reads it
 * only to refuse.
 */
export const RELAYED_FORWARDED_FOR = 'x-scan-relayed-forwarded-for'

/** The proxies whose X-Forwarded-* headers this server believes. */
export interface TrustedProxies {
  /** Whether `address` is a loopback address, or inside one of `ranges`. */
  trusts(address: string): boolean
  /** The entries understood, as written. */
  ranges: readonly string[]
  /** The entries that are neither an address nor a range, left out. */
  ignored: readonly string[]
}

/**
 * The trusted proxies, from HUB_TRUSTED_PROXY_CIDRS: comma-separated IPv4 or IPv6 addresses, each with an optional
 * prefix length (`172.18.0.5/32`, `10.128.0.0/29`, `fd00::/8`). Loopback is trusted whatever the value says.
 */
export function trustedProxies(value: string | null | undefined): TrustedProxies {
  const list = new BlockList()
  const ranges: string[] = []
  const ignored: string[] = []
  for (const entry of (value ?? '').split(',').map((part) => part.trim()).filter((part) => part !== '')) {
    const slash = entry.indexOf('/')
    const address = slash < 0 ? entry : entry.slice(0, slash)
    const bits = slash < 0 ? null : entry.slice(slash + 1)
    const family = isIP(address)
    const widest = family === 6 ? 128 : 32
    const prefix = bits === null ? widest : /^\d{1,3}$/.test(bits) ? Number(bits) : Number.NaN
    if (family === 0 || !(prefix >= 0 && prefix <= widest)) {
      ignored.push(entry)
      continue
    }
    try {
      list.addSubnet(address, prefix, family === 6 ? 'ipv6' : 'ipv4')
      ranges.push(entry)
    } catch {
      ignored.push(entry)
    }
  }
  return {
    trusts: (address) => {
      if (isLoopbackAddress(address)) return true
      const family = isIP(address)
      if (family === 0 || ranges.length === 0) return false
      try {
        return list.check(address, family === 6 ? 'ipv6' : 'ipv4')
      } catch {
        return false
      }
    },
    ranges,
    ignored,
  }
}

/** The boot line for the entries of HUB_TRUSTED_PROXY_CIDRS left out, or null when there are none. */
export function ignoredProxiesLine(proxies: TrustedProxies): string | null {
  if (proxies.ignored.length === 0) return null
  return `${TRUSTED_PROXIES_VARIABLE} has entries that are not an IP address or a range, left out: ` +
    `${proxies.ignored.map((entry) => JSON.stringify(entry.slice(0, 100))).join(', ')}. Forwarded headers from them are ignored.`
}

/** The part of a request this module reads: Hono's Context has it. */
export interface ForwardedRequestLike {
  /** Hono's bindings: under @hono/node-server, the Node request, whose socket is the peer. */
  env?: unknown
  req: { url: string; header: (name: string) => string | undefined }
}

/** What a request says about its client, with the forwarded headers believed only from a trusted peer. */
export interface ForwardedRequest {
  /** The connecting peer: the proxy, when there is one. `unknown` when there is no connection (a test's app.request). */
  peer: string
  /** Whether the peer is a trusted proxy, so the headers below were read at all. */
  trusted: boolean
  /** The client's address: the peer's own, or from a trusted peer the nearest untrusted entry of X-Forwarded-For. */
  clientAddress: string
  /**
   * Every address this reading believed, nearest first: the peer, then each X-Forwarded-For entry the walk took, and
   * past a listed caller of Vite each CALLER_FORWARDED_FOR entry, so the last is `clientAddress`. From an untrusted peer,
   * the peer alone. The public gate wants all of them private.
   */
  chain: string[]
  /**
   * True when the walk stopped at a proxy before it reached a client (above): at a loopback entry after a hop on another
   * machine, at an entry that is the address of the proxy that wrote it, or at an entry that is not an address. So
   * `clientAddress` is that proxy and the entries before the stop were not read. The public gate reads them to refuse.
   */
  stoppedAtProxy: boolean
  /** Whether the client's connection is HTTPS: the request's own scheme, or a trusted proxy's X-Forwarded-Proto. */
  https: boolean
  /**
   * The origin the client opened, `scheme://host[:port]`: the trusted proxy's X-Forwarded-Host under the forwarded
   * scheme, or the Host under it; otherwise the request's own scheme and Host.
   */
  origin: string
  /** True when `origin` came from a trusted proxy's headers rather than from the request as it reached this server. */
  forwardedOrigin: boolean
  /** A trusted proxy's X-Forwarded-Host that names a host this server does not answer to, set aside; else null. */
  refusedHost: string | null
}

/** The last entry of a comma-separated header, trimmed, or null when there is none. */
function lastEntry(value: string | undefined): string | null {
  if (value === undefined) return null
  const parts = value.split(',')
  const last = parts[parts.length - 1]?.trim() ?? ''
  return last === '' ? null : last
}

/**
 * The address in one X-Forwarded-For entry, or null when it holds none. An entry is an address, an IPv6 address in
 * brackets, or either with a port (`203.0.113.7:51234`, `[2001:db8::1]:443`), as some proxies write it. public_gate.ts
 * reads the entries with it too.
 */
export function entryAddress(entry: string): string | null {
  const value = entry.trim()
  if (isIP(value) !== 0) return value
  const bracketed = /^\[([^\]]+)\](?::\d{1,5})?$/.exec(value)
  if (bracketed && isIP(bracketed[1]) === 6) return bracketed[1]
  const withPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(value)
  if (withPort && isIP(withPort[1]) === 4) return withPort[1]
  return null
}

/** Whether two addresses are one, however each is written: `::ffff:10.0.0.1` is `10.0.0.1`, as BlockList reads them. */
function sameAddress(a: string, b: string): boolean {
  const familyA = isIP(a)
  const familyB = isIP(b)
  if (familyA === 0 || familyB === 0) return false
  const one = new BlockList()
  try {
    one.addAddress(a, familyA === 6 ? 'ipv6' : 'ipv4')
    return one.check(b, familyB === 6 ? 'ipv6' : 'ipv4')
  } catch {
    return false
  }
}

/** The request's own origin, as it reached this server: its scheme and its Host header. */
function ownOrigin(url: URL, host: string | undefined): string {
  const named = host === undefined ? null : hostOfHeader(host)
  if (host === undefined || named === null) return url.origin
  try {
    return new URL(`${url.protocol}//${host.trim()}`).origin
  } catch {
    return url.origin
  }
}

/**
 * Reads one request. `peer` is the connecting address (remoteAddressOf); `hosts` is the list the API answers to, the
 * same one the host guard holds the Host header to (main.ts).
 */
export function readForwarded(
  request: { peer: string; url: string; header: (name: string) => string | undefined },
  proxies: TrustedProxies,
  hosts: HostAllowlist,
): ForwardedRequest {
  const url = new URL(request.url)
  const ownHttps = url.protocol === 'https:'
  const own = ownOrigin(url, request.header('host'))
  const peer = request.peer
  if (!proxies.trusts(peer)) {
    return { peer, trusted: false, clientAddress: peer, chain: [peer], stoppedAtProxy: false, https: ownHttps, origin: own, forwardedOrigin: false, refusedHost: null }
  }

  let clientAddress = peer
  const chain = [peer]
  let left = MAX_HOPS
  // Whether every hop so far, the peer first, was loopback: then a loopback entry is this machine (above).
  let onThisMachine = isLoopbackAddress(peer)
  let stoppedAtProxy = false
  /** Walks one comma-separated list back from its last entry. True when every entry was a trusted proxy's address. */
  const walk = (value: string | undefined): boolean => {
    const hops = (value ?? '').split(',').map((part) => part.trim()).filter((part) => part !== '')
    for (const hop of hops.reverse()) {
      const address = left-- > 0 ? entryAddress(hop) : null
      const loopback = address !== null && isLoopbackAddress(address)
      // `clientAddress` is still the hop that wrote this entry: a proxy whose client was its own address is its own machine.
      if (address === null || (loopback && !onThisMachine) || (!loopback && sameAddress(address, clientAddress))) {
        stoppedAtProxy = true
        return false
      }
      onThisMachine = loopback
      clientAddress = address
      chain.push(address)
      if (!proxies.trusts(address)) return false
    }
    return true
  }
  // Vite on this machine moves the list its caller sent into CALLER_FORWARDED_FOR and writes the caller's address alone
  // (above). The walk reads on into that list only when the caller is a proxy listed in HUB_TRUSTED_PROXY_CIDRS.
  if (walk(request.header('x-forwarded-for')) && isLoopbackAddress(peer) && chain.length > 1 && !isLoopbackAddress(clientAddress)) {
    walk(request.header(CALLER_FORWARDED_FOR))
  }

  const proto = lastEntry(request.header('x-forwarded-proto'))?.toLowerCase() ?? null
  const forwardedScheme = proto === 'https' || proto === 'wss' ? 'https' : proto === 'http' || proto === 'ws' ? 'http' : null
  const https = forwardedScheme === null ? ownHttps : forwardedScheme === 'https'
  const scheme = https ? 'https:' : 'http:'

  const forwardedHost = lastEntry(request.header('x-forwarded-host'))
  if (forwardedHost !== null) {
    if (hostOfHeader(forwardedHost) === null || !isAllowedHost(forwardedHost, hosts)) {
      return { peer, trusted: true, clientAddress, chain, stoppedAtProxy, https, origin: own, forwardedOrigin: false, refusedHost: forwardedHost }
    }
    try {
      return { peer, trusted: true, clientAddress, chain, stoppedAtProxy, https, origin: new URL(`${scheme}//${forwardedHost}`).origin, forwardedOrigin: true, refusedHost: null }
    } catch {
      return { peer, trusted: true, clientAddress, chain, stoppedAtProxy, https, origin: own, forwardedOrigin: false, refusedHost: forwardedHost }
    }
  }
  if (forwardedScheme === null) return { peer, trusted: true, clientAddress, chain, stoppedAtProxy, https, origin: own, forwardedOrigin: false, refusedHost: null }
  const sameHost = new URL(own)
  sameHost.protocol = scheme
  return { peer, trusted: true, clientAddress, chain, stoppedAtProxy, https, origin: sameHost.origin, forwardedOrigin: true, refusedHost: null }
}

/** The log line for a trusted proxy's X-Forwarded-Host naming a host this server does not answer to. */
export function refusedForwardedHostLine(value: string, peer: string): string {
  // A proxy may pass its client's X-Forwarded-Host on as it was sent. JSON.stringify writes C0 controls as escapes but not
  // C1 ones, which a header can carry (bytes 0x80 to 0x9f), so those are escaped after it.
  const named = escapeControlChars(JSON.stringify(value.slice(0, 200)))
  return `Set aside X-Forwarded-Host ${named} from the proxy at ${peer}: this server does ` +
    'not answer to that name (server/host_check.ts), so sign-in addresses and share links for those requests use the ' +
    'address the request reached this server at. If pages are served at that name, set ALLOWED_ORIGIN_PREFIX to its ' +
    'origin, or APP_BASE_URL for sign-in (docs/operations/DEPLOY.md).'
}

/** Reads requests with one set of trusted proxies and one host list, and logs each set-aside host name once. */
export interface ForwardedView {
  read(c: ForwardedRequestLike): ForwardedRequest
  /**
   * The client's address: what the approval page shows, and through budgetKey (public_gate.ts) the key of every
   * per-address budget on the sign-in routes.
   */
  clientAddress(c: ForwardedRequestLike): string
  /** Whether the client's connection is HTTPS, which decides a cookie's Secure flag. */
  isHttps(c: ForwardedRequestLike): boolean
}

export function forwardedView(options: {
  proxies: TrustedProxies
  hosts: HostAllowlist
  warn?: (line: string) => void
}): ForwardedView {
  const logged = new Set<string>()
  const read = (c: ForwardedRequestLike): ForwardedRequest => {
    const seen = readForwarded({ peer: remoteAddressOf(c.env), url: c.req.url, header: (name) => c.req.header(name) }, options.proxies, options.hosts)
    if (seen.refusedHost !== null && options.warn) {
      const key = seen.refusedHost.trim().toLowerCase()
      if (logged.size < MAX_LOGGED_REFUSALS && !logged.has(key)) {
        logged.add(key)
        options.warn(refusedForwardedHostLine(seen.refusedHost, seen.peer))
      }
    }
    return seen
  }
  return {
    read,
    clientAddress: (c) => read(c).clientAddress,
    isHttps: (c) => read(c).https,
  }
}

/**
 * The view a caller gets when it names none (portal_auth.ts's tests, and anything that registers the sign-in routes
 * without main.ts): loopback is trusted, and a forwarded host must be one every install answers to.
 */
export function defaultForwardedView(): ForwardedView {
  return forwardedView({ proxies: trustedProxies(undefined), hosts: { names: new Set(), suffixes: new Set(), onHub: false } })
}

/**
 * The boot warning for sign-in whose addresses can come out as plain HTTP, or null. With APP_BASE_URL unset the
 * address a sign-in is sent back to is the origin the request came in on. Through Vite on this machine, or a proxy in
 * HUB_TRUSTED_PROXY_CIDRS, that is the page the person opened. A request that reaches the API's own port from another
 * machine brings no forwarded headers the server believes, so its address is http:// and the name it asked for: a
 * redirect CI-Portal does not accept, and a device-code address a phone cannot open. Only an API off the loopback
 * address can be reached that way.
 */
export function signInAddressWarning(options: {
  signInOn: boolean
  appBaseUrl: string | null
  listenHost: string
  port: number
  example: string
}): string | null {
  if (!options.signInOn || options.appBaseUrl || isLoopbackAddress(options.listenHost)) return null
  return `WARNING: sign-in is on, APP_BASE_URL is unset and LISTEN_HOST is ${options.listenHost}. A sign-in that comes ` +
    `through Vite on this machine, or a proxy in ${TRUSTED_PROXIES_VARIABLE}, is sent back to the address its page was ` +
    `opened at, but one that reaches port ${options.port} any other way is sent back to http:// and the name it asked ` +
    'for, which CI-Portal does not accept and a phone cannot open. Set APP_BASE_URL to the HTTPS address people open: ' +
    `${options.example} under npm start, or your proxy's https origin in a container (docs/operations/DEPLOY.md).`
}
