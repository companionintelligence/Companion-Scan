/**
 * public_gate.ts — with sign-in off, keep the data routes to this machine and private networks, when asked to
 * (LOGIN-10 of the 2026-12-04 sign-in review).
 *
 * With sign-in off the data routes ask for no session (main.ts), which suits a tailnet or a home network and nothing
 * else: anyone who reaches the server can read, change and delete every scan. SCAN_REQUIRE_AUTH=public keeps those routes
 * open to this machine and to private networks, and answers 403 to a request from anywhere else, saying to turn sign-in
 * on. It covers the routes the session guard covers once sign-in is on (main.ts SESSION_GUARDED_PATHS and `/worlds`) and
 * every `/worlds/<slug>` route, which an open install otherwise lets anyone use as an editor. With sign-in on it does
 * nothing: the session guard and strict world auth are on then. `SCAN_REQUIRE_AUTH=1` is unchanged.
 *
 * It is off unless set, because turning it on by default would refuse people it should not:
 *  - On a Companion Hub from v0.3.16 the Hub's own login stands in front of every app, so a Scan with sign-in off is not
 *    open when it is exposed, and a person who passed that login reaches the Scan from the internet. This gate would
 *    refuse them.
 *  - A computer on a home network that has IPv6 often reaches another by a global IPv6 address, which is not a private
 *    one. A source checkout reached that way, with sign-in off, would refuse it.
 *
 * Where a request comes from is the client's address as server/forwarded.ts reads it: the connection's own, or, from a
 * proxy on this machine or in HUB_TRUSTED_PROXY_CIDRS, the address that proxy forwarded for. Private means loopback,
 * 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10 (carrier-grade NAT, where a tailnet's addresses are), fc00::/7
 * (unique local, a tailnet's IPv6 among them) and fe80::/10, also as IPv4-mapped IPv6. A request is from the internet
 * when any of these holds:
 *  - an address forwarded.ts believed is anything else, or cannot be read: the client's and, from a trusted proxy, each
 *    proxy between the client and this server as well (its `chain`);
 *  - it carries the headers a Cloudflare tunnel's edge adds (`cf-connecting-ip`, `cf-ray`), or the one Tailscale Funnel
 *    adds (`Tailscale-Funnel-Request`, which `tailscale serve` sets on a Funnel request and deletes from any other);
 *  - its X-Real-IP names an address that is not private. The walk never reads that header, so no X-Forwarded-For entry
 *    vouches for it: nginx on this machine that names its client in X-Real-IP alone passes on the X-Forwarded-For its
 *    client wrote, which may name an address in HUB_TRUSTED_PROXY_CIDRS;
 *  - the list a relay moved its caller's X-Forwarded-For into names an address that is not private, whatever the walk
 *    says: Vite's (forwarded.ts CALLER_FORWARDED_FOR) and the one Vite keeps when its own caller sent such a list
 *    (RELAYED_FORWARDED_FOR), as the desktop app's phone server in front of Vite does;
 *  - no proxy listed in HUB_TRUSTED_PROXY_CIDRS named its client (it came straight from its client, or through Vite or
 *    another proxy on this machine alone), or forwarded.ts stopped at a proxy before it reached a client, while an
 *    address in its X-Forwarded-For is not private. The walk stops at a listed machine's own loopback entry or its own
 *    address. It also stops at an entry that is not an address (nginx writes `unix:` for a client on a Unix socket). A
 *    stack of two proxies (Caddy, then nginx on its loopback or a Unix socket) still has its internet clients refused,
 *    on another machine as on this one.
 *
 * The moved lists are read whatever the walk says because a listed proxy does not vouch for them. A machine listed in
 * HUB_TRUSTED_PROXY_CIDRS that runs the desktop app's phone server, with a tunnel in front of it, forwards for its own
 * loopback or LAN address. The internet client the tunnel named is only in the moved list. The walk believes the
 * listed machine and stops at that address, so a gate that read the list only when no listed proxy named the client
 * would let that client in. Anyone can write a moved list, but one that names an internet address shuts out only its
 * sender.
 *
 * The last rule is for a proxy that is not listed in HUB_TRUSTED_PROXY_CIDRS. Its forwarded headers are not believed, so
 * the client's address is the proxy's own, which is private: without the rule every request through it passes, from
 * anywhere. The headers are read there only to refuse, never to let a request in. Anyone can send them, but a request
 * that names an internet address in them shuts out only itself. An entry that is not an address names no one and is
 * passed over. A proxy that is listed is read as forwarded.ts reads it, the same for sign-in, the per-address budgets and
 * this gate, so a proxy in front of the server belongs in that list.
 *
 * A source checkout serves the page through Vite on this machine. A tunnel there (Tailscale Funnel, ngrok, Caddy)
 * reaches Vite from loopback. Vite hands the API the address it saw and, apart, the X-Forwarded-For the tunnel wrote
 * (vite.config.ts, forwarded.ts CALLER_FORWARDED_FOR). A moved list the tunnel's request already carried, from the
 * desktop app's phone server between the tunnel and Vite, goes on apart again (RELAYED_FORWARDED_FOR). Sign-in and the
 * budgets keep reading the tunnel's own address, since a relay that names no client looks the same and its client could
 * write anything there. This gate reads what the tunnel wrote only to refuse, so an internet client it names is refused.
 * So is a proxy on the LAN, or one on this machine that opens Vite by its LAN or tailnet name, that names an internet
 * client. A caller that writes 127.0.0.1 from an internet address is that address. A proxy listed in
 * HUB_TRUSTED_PROXY_CIDRS in front of Vite names the address as forwarded.ts reads it. The list it sent is still read
 * to refuse. Vite passes X-Real-IP on as it was sent. Every believed hop counts, so a proxy listed in
 * HUB_TRUSTED_PROXY_CIDRS at an internet address makes every request through it from the internet, even when it passes
 * on a client's own X-Forwarded-For that names this machine.
 *
 * What the gate cannot see is a relay that names no client. One that reaches the server, or Vite, from a private
 * address and writes neither header (a TCP port forward, or a proxy set up to send neither) looks private, and every
 * request through it passes. In front of Vite, what its client wrote in X-Forwarded-For is then read as the relay's
 * word, only to refuse. This is a backstop, not sign-in.
 *
 * On a Companion Hub the rule changes nothing that works. Traefik is in HUB_TRUSTED_PROXY_CIDRS. Private VPN's
 * `tailscale serve` reaches the app from a bridge address the Hub does not list, and sets X-Forwarded-For to the
 * visitor's tailnet address, which is private, or, for a Funnel request, to the public client's.
 *
 * Tests: tests/unit/server/public_gate.test.ts and sign_in_vite_server.test.ts (the gate behind the real Vite).
 */
import type { Context } from 'hono'
import { BlockList, isIP } from 'node:net'
import os from 'node:os'
import {
  CALLER_FORWARDED_FOR,
  entryAddress,
  type ForwardedRequest,
  type ForwardedRequestLike,
  RELAYED_FORWARDED_FOR,
  TRUSTED_PROXIES_VARIABLE,
} from './forwarded.ts'
import { lanAddresses } from './https_listen.ts'
import { isLoopbackAddress, shortestIPv6 } from './listen_host.ts'

/** The SCAN_REQUIRE_AUTH value that turns the gate on. `1` keeps its meaning: the session gate, for every request. */
export const PUBLIC_GATE_VALUE = 'public'

/** Whether the gate is on: SCAN_REQUIRE_AUTH=public, with sign-in off. */
export function publicGateOn(scanRequireAuth: string | undefined, signInOn: boolean): boolean {
  return !signInOn && scanRequireAuth?.trim().toLowerCase() === PUBLIC_GATE_VALUE
}

/** What a refused request is told. */
export const PUBLIC_REFUSAL = 'This Scan answers its own network only while sign-in is off. Turn Companion Account sign-in on ' +
  '(PORTAL_OIDC_ENABLED with OIDC_ISSUER_URL) to use it from the internet.'

/** The boot line while the gate is on: what it keeps out, and the relay it cannot see through (above). */
export const PUBLIC_GATE_LINE = 'SCAN_REQUIRE_AUTH=public: with sign-in off, the data and world routes answer this machine ' +
  `and private networks only. List a proxy in front of this server in ${TRUSTED_PROXIES_VARIABLE}. A relay that names no ` +
  'client in X-Forwarded-For or X-Real-IP, such as a TCP port forward, makes every request through it look private.'

/** The headers an internet edge adds, read only to refuse: a Cloudflare tunnel's and Tailscale Funnel's (above). */
const EDGE_HEADERS = ['cf-connecting-ip', 'cf-ray', 'tailscale-funnel-request'] as const

/**
 * The headers read only to refuse, whatever the walk says: X-Real-IP's one address plus the lists Vite and the desktop
 * app's phone server moved their callers' X-Forwarded-For into (forwarded.ts CALLER_FORWARDED_FOR and
 * RELAYED_FORWARDED_FOR).
 */
const ALWAYS_READ = ['x-real-ip', CALLER_FORWARDED_FOR, RELAYED_FORWARDED_FOR] as const

/** The headers a proxy names its client in, read only to refuse: X-Forwarded-For and the ones above. */
const CLIENT_HEADERS = ['x-forwarded-for', ...ALWAYS_READ] as const

/** The most entries of one header read, counted back from the last, which the nearest proxy wrote. A real chain has two or three. */
const MAX_CLIENT_ENTRIES = 32

const PRIVATE = new BlockList()
PRIVATE.addSubnet('127.0.0.0', 8, 'ipv4')
PRIVATE.addSubnet('10.0.0.0', 8, 'ipv4')
PRIVATE.addSubnet('172.16.0.0', 12, 'ipv4')
PRIVATE.addSubnet('192.168.0.0', 16, 'ipv4')
PRIVATE.addSubnet('169.254.0.0', 16, 'ipv4')
PRIVATE.addSubnet('100.64.0.0', 10, 'ipv4')
PRIVATE.addAddress('::1', 'ipv6')
PRIVATE.addSubnet('fc00::', 7, 'ipv6')
PRIVATE.addSubnet('fe80::', 10, 'ipv6')

/** The IPv4 address an IPv4-mapped IPv6 address (`::ffff:10.0.0.1`, `::ffff:a00:1`) carries, else null. */
function mappedIPv4(address: string): string | null {
  let short: string
  try {
    short = new URL(`http://[${address}]/`).hostname.slice(1, -1)
  } catch {
    return null
  }
  const match = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(short)
  if (!match) return null
  const high = Number.parseInt(match[1]!, 16)
  const low = Number.parseInt(match[2]!, 16)
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
}

/** Whether `address` is this machine's or on a private network (above). Anything that is not an address is not. */
export function isPrivateAddress(address: string): boolean {
  // A link-local peer can come with its interface (`fe80::1%en0`), which names no other address.
  const bare = address.replace(/%[^%]*$/, '')
  const family = isIP(bare)
  try {
    if (family === 4) return PRIVATE.check(bare, 'ipv4')
    if (family !== 6) return false
    const v4 = mappedIPv4(bare)
    return v4 !== null ? PRIVATE.check(v4, 'ipv4') : PRIVATE.check(bare, 'ipv6')
  } catch {
    return false
  }
}

/** How many leading bits of an IPv6 address name one host's network: a /64, the least a network hands a host. */
const IPV6_HOST_GROUPS = 4

/** The eight groups of an IPv6 address, as numbers. */
function ipv6Groups(address: string): number[] {
  // The shortest spelling holds at most one `::`, standing for the zero groups that make the address eight groups long.
  const [head = '', tail] = shortestIPv6(address).split('::')
  const left = head === '' ? [] : head.split(':')
  const right = tail === undefined || tail === '' ? [] : tail.split(':')
  const groups = tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
  return groups.map((group) => Number.parseInt(group, 16))
}

/**
 * The IPv4 client a translated IPv6 address stands for, else null: NAT64's well-known prefix (`64:ff9b::203.0.113.7`)
 * carries it in its last 32 bits, a Teredo address (2001::/32) in its last 32 bits inverted. Each of these prefixes
 * holds every IPv4 client of one translator or relay in a single /64.
 */
function translatedIPv4(groups: readonly number[]): string | null {
  const v4 = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
  const [g0, g1, g2, g3, g4, g5, g6 = 0, g7 = 0] = groups
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return v4(g6, g7)
  if (g0 === 0x2001 && g1 === 0) return v4(g6 ^ 0xffff, g7 ^ 0xffff)
  return null
}

/** The /64 of an IPv6 address's groups, written as budgetKey writes it: `2001:db8:1:2::/64`. */
function slash64(groups: readonly number[]): string {
  const prefix = groups.slice(0, IPV6_HOST_GROUPS).map((group) => group.toString(16)).join(':')
  return `${shortestIPv6(`${prefix}::`)}/64`
}

/** The interface list os.networkInterfaces() returns. */
type Interfaces = ReturnType<typeof os.networkInterfaces>

/**
 * How long the /64s of this machine's own addresses are kept before the interfaces are read again. One read took about
 * 0.4 ms on a machine with two dozen interfaces, too long to repeat on every request a budget counts.
 */
const OWN_NETWORKS_TTL_MS = 60_000

let ownNetworks: { until: number; slash64s: ReadonlySet<string> } | null = null

/**
 * The /64s this machine has a global IPv6 address in, from the addresses other machines reach it at (https_listen.ts
 * lanAddresses). With no list given, the machine's own, read again once OWN_NETWORKS_TTL_MS has passed.
 */
function ownSlash64s(interfaces?: Interfaces): ReadonlySet<string> {
  if (interfaces === undefined) {
    const now = Date.now()
    if (ownNetworks === null || now >= ownNetworks.until) {
      ownNetworks = { until: now + OWN_NETWORKS_TTL_MS, slash64s: ownSlash64s(os.networkInterfaces()) }
    }
    return ownNetworks.slash64s
  }
  const slash64s = new Set<string>()
  for (const entry of lanAddresses(interfaces)) {
    const bare = entry.replace(/%[^%]*$/, '')
    if (isIP(bare) === 6 && mappedIPv4(bare) === null && !isPrivateAddress(bare)) slash64s.add(slash64(ipv6Groups(bare)))
  }
  return slash64s
}

/**
 * The key a per-address budget counts `address` under: the sign-in routes' (device_sign_in.ts, qr_sign_in.ts,
 * portal_pairing.ts, the shell exchange in portal_auth.ts) and POST /client-logs' (main.ts). An address is its own key,
 * except:
 *  - an IPv4-mapped IPv6 address (`::ffff:203.0.113.7`) counts as the IPv4 address it carries, the same client whichever
 *    way the socket or a proxy wrote it, as does a NAT64 or Teredo one (translatedIPv4, above);
 *  - any other IPv6 address that is not private (above) counts under its /64, written `2001:db8:1:2::/64`. A network
 *    gives one host a whole /64 and the host may send from any address in it, so keyed on the address itself one host
 *    could take as many budgets as it liked and fill the pools they guard.
 * A loopback or private IPv6 address keeps its own key, as before: every device of a tailnet has an address in one /64
 * (fd7a:115c:a1e0::), as every device on a link does in fe80::/64, so a /64 there would put a household in one budget.
 * So does an address in a /64 this machine has a global address in (ownSlash64s): the phones and headsets of the home
 * network the server is on, which often reach it by their global IPv6 addresses (above), as on IPv4 they reach it by
 * private ones. `interfaces` stands in for this machine's interface list in a test.
 * Only the key changes. The approval page and the logs still show the address itself.
 */
export function budgetKey(address: string, interfaces?: Interfaces): string {
  const bare = address.replace(/%[^%]*$/, '')
  if (isIP(bare) !== 6) return address
  const v4 = mappedIPv4(bare)
  if (v4 !== null) return v4
  if (isPrivateAddress(bare)) return address
  const groups = ipv6Groups(bare)
  const carried = translatedIPv4(groups)
  if (carried !== null) return carried
  const key = slash64(groups)
  return ownSlash64s(interfaces).has(key) ? address : key
}

/** What the gate needs of forwarded.ts's reading of a request: every address it believed and whether the walk stopped at a proxy. */
export type ClientReading = Pick<ForwardedRequest, 'chain' | 'stoppedAtProxy'>

/**
 * Whether forwarded.ts read X-Forwarded-For on past a proxy listed in HUB_TRUSTED_PROXY_CIDRS. Each address in the
 * chain but the last is a trusted proxy the walk read on past. A trusted one that is not loopback is a listed one.
 */
function throughListedProxy(seen: ClientReading): boolean {
  return seen.chain.slice(0, -1).some((address) => !isLoopbackAddress(address))
}

/** Whether one of `names` names an address that is not private. Entries that are not addresses are passed over. */
function namesInternetAddress(c: ForwardedRequestLike, names: readonly string[]): boolean {
  for (const name of names) {
    const entries = (c.req.header(name) ?? '').split(',').slice(-MAX_CLIENT_ENTRIES)
    for (const entry of entries) {
      const address = entryAddress(entry)
      if (address !== null && !isPrivateAddress(address)) return true
    }
  }
  return false
}

/** Whether X-Forwarded-For, a moved list or X-Real-IP names an address that is not private (above). */
export function namesInternetClient(c: ForwardedRequestLike): boolean {
  return namesInternetAddress(c, CLIENT_HEADERS)
}

/** Whether a request came in from the internet (above). `seen` is forwarded.ts's reading of it. */
export function isFromInternet(c: ForwardedRequestLike, seen: ClientReading): boolean {
  if (EDGE_HEADERS.some((name) => c.req.header(name) !== undefined)) return true
  // The client's address is the last in the chain. The proxies it came through are the others.
  if (seen.chain.length === 0 || !seen.chain.every(isPrivateAddress)) return true
  // X-Real-IP and the moved lists are read whatever the chain says. A proxy on this machine that names its client in
  // X-Real-IP alone may pass on the X-Forwarded-For its client wrote, so a listed address in that list proves nothing
  // about who sent the request. A listed machine forwards for the relay in front of it, not for the client the relay
  // moved aside (above).
  if (namesInternetAddress(c, ALWAYS_READ)) return true
  // Unless a listed proxy named the client, the client may be a proxy that is not listed: one that reached the server
  // itself, or Vite or another proxy on this machine, which pass on what it wrote. One that forwarded the request for an
  // internet address is refused, as a request from that address would be (above). So is a listed proxy whose
  // X-Forwarded-For goes on past the entry the walk stopped at: the client's address is that proxy, while whoever the
  // proxies behind it forwarded for is only in the entries the walk did not read.
  return (!throughListedProxy(seen) || seen.stoppedAtProxy) && namesInternetAddress(c, ['x-forwarded-for'])
}

/** Middleware: a request from the internet gets 403 and PUBLIC_REFUSAL; any other goes on. */
export function refuseInternetRequests(read: (c: Context) => ClientReading) {
  return async (c: Context, next: () => Promise<void>): Promise<Response | void> => {
    if (isFromInternet(c, read(c))) return c.json({ error: PUBLIC_REFUSAL }, 403)
    await next()
  }
}
