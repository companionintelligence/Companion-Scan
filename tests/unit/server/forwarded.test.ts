/**
 * C-02 of the 2026-12-02 iOS review: whose X-Forwarded-For, -Proto and -Host the API believes (server/forwarded.ts).
 *
 * The rules, with the peer given: loopback is always a trusted proxy, HUB_TRUSTED_PROXY_CIDRS adds what a Companion Hub
 * lists (Traefik and its edge hops), and from any other peer the headers are ignored, so a client that reaches the API's
 * port directly chooses neither the address a sign-in is sent back to, nor its rate-limit bucket, nor the address the
 * approval page names, nor a cookie's flags. Then the sign-in routes themselves (portal_auth.ts, device_sign_in.ts),
 * driven with app.request() and the peer's address put where @hono/node-server puts it, as device_sign_in.test.ts does.
 * sign_in_vite_server.test.ts runs the real server behind the real Vite, and forwarded_server.test.ts the real server
 * reached from another address of this machine.
 *
 *   node --test tests/unit/server/forwarded.test.ts
 */
import { Hono } from 'hono'
import { test } from 'node:test'
import { assert, assertEquals, assertMatch, assertStringIncludes } from './assert.ts'
import {
  CALLER_FORWARDED_FOR,
  forwardedView,
  ignoredProxiesLine,
  readForwarded,
  refusedForwardedHostLine,
  signInAddressWarning,
  TRUSTED_PROXIES_VARIABLE,
  trustedProxies,
} from '../../../server/forwarded.ts'
import { hostAllowlist, hubAllowedHosts } from '../../../server/host_check.ts'
import { isFromInternet } from '../../../server/public_gate.ts'
import { registerPortalAuth, SESSION_COOKIE, signSession, type PortalAuthConfig } from '../../../server/portal_auth.ts'
import { CODE_REQUESTS_PER_WINDOW } from '../../../server/device_sign_in.ts'
import { serveFetch } from './http_server.ts'

/** The names a stock install on the tailnet answers to: its tailnet name, as main.ts builds the list. */
const TAILNET_HOSTS = hostAllowlist({ names: ['box.tail1234.ts.net'], urls: ['https://box.tail1234.ts.net'] })

/** The addresses CI-Hub writes into HUB_TRUSTED_PROXY_CIDRS: cloudflared, the Tailscale sidecar, and Traefik. */
const HUB_PROXIES = '10.128.0.3/32,10.128.0.4/32,172.18.0.5/32'

/** The env a Hub v0.3.17 writes for an exposed Scan: its own names, the public origin, and the names past Traefik. */
const HUB_ENV: Record<string, string> = {
  APP_LOCAL_DOMAIN: 'ci-web-xr-scan-a1.ci.lan',
  APP_DOMAIN: 'scan-a1.example.com',
  APP_BASE_URL: 'https://scan-a1.example.com',
  APP_BASE_HOST: 'scan-a1.example.com',
  HUB_GATEWAY_ALLOWED_HOSTS: 'ci-web-xr-scan.a1,host.docker.internal,.ts.net',
  [TRUSTED_PROXIES_VARIABLE]: HUB_PROXIES,
}
const HUB_HOSTS = hostAllowlist({
  names: [HUB_ENV.APP_LOCAL_DOMAIN, HUB_ENV.APP_DOMAIN, HUB_ENV.APP_BASE_HOST],
  urls: [HUB_ENV.APP_BASE_URL],
  hubHosts: hubAllowedHosts(HUB_ENV),
})

function headers(values: Record<string, string>): (name: string) => string | undefined {
  const lower = Object.fromEntries(Object.entries(values).map(([name, value]) => [name.toLowerCase(), value]))
  return (name) => lower[name.toLowerCase()]
}

/** The header Vite keeps a moved list its own caller sent in (forwarded.ts RELAYED_FORWARDED_FOR), spelled out as Vite spells it. */
const RELAYED = 'x-scan-relayed-forwarded-for'

/** What a client sends to make itself look like someone else, somewhere else, over HTTPS. */
const FORGED = {
  'x-forwarded-for': '198.51.100.9',
  'x-forwarded-proto': 'https',
  'x-forwarded-host': 'box.tail1234.ts.net:5173',
}

// ── Who is a trusted proxy ────────────────────────────────────────────────────

test('loopback is always a trusted proxy, and nothing else is unless HUB_TRUSTED_PROXY_CIDRS names it', () => {
  const none = trustedProxies(undefined)
  for (const address of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1']) assert(none.trusts(address), address)
  for (const address of ['10.0.0.1', '100.101.102.103', '172.18.0.5', '192.168.1.20', 'fd7a:115c:a1e0::1', 'unknown', '']) {
    assert(!none.trusts(address), `${address} is not a proxy anyone vouched for`)
  }
  assertEquals(TRUSTED_PROXIES_VARIABLE, 'HUB_TRUSTED_PROXY_CIDRS')

  const hub = trustedProxies(` ${HUB_PROXIES.replaceAll(',', ' , ')} `)
  assertEquals([...hub.ranges], ['10.128.0.3/32', '10.128.0.4/32', '172.18.0.5/32'])
  for (const address of ['10.128.0.3', '10.128.0.4', '172.18.0.5', '::ffff:172.18.0.5', '127.0.0.1']) assert(hub.trusts(address), address)
  // Another container on the Hub network, the edge network's other addresses and its gateway are not.
  for (const address of ['172.18.0.6', '172.18.0.1', '10.128.0.1', '10.128.0.5']) assert(!hub.trusts(address), address)

  const ranges = trustedProxies('10.128.0.0/29, fd00::/8, 2001:db8::7')
  for (const address of ['10.128.0.1', '10.128.0.7', 'fd12::1', '2001:db8::7']) assert(ranges.trusts(address), address)
  for (const address of ['10.128.0.8', 'fe80::1', '2001:db8::8']) assert(!ranges.trusts(address), address)
})

test('an entry that is not an address or a range is left out, and the boot line names it', () => {
  const proxies = trustedProxies('172.18.0.5/32,nonsense,10.0.0.1/33,10.0.0.2/,/8,fe80::/129,10.0.0.3/8x,traefik')
  assertEquals([...proxies.ranges], ['172.18.0.5/32'])
  assertEquals([...proxies.ignored], ['nonsense', '10.0.0.1/33', '10.0.0.2/', '/8', 'fe80::/129', '10.0.0.3/8x', 'traefik'])
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3', '10.1.2.3']) assert(!proxies.trusts(address), address)
  const line = ignoredProxiesLine(proxies) ?? ''
  assertStringIncludes(line, 'HUB_TRUSTED_PROXY_CIDRS')
  assertStringIncludes(line, '"nonsense"')
  assertStringIncludes(line, '"traefik"')
  assertEquals(ignoredProxiesLine(trustedProxies(HUB_PROXIES)), null)
})

// ── What a request says ───────────────────────────────────────────────────────

test('a peer that is not a trusted proxy is the client, whatever it sends: no forged address, scheme or host is believed', () => {
  for (const proxies of [trustedProxies(undefined), trustedProxies(HUB_PROXIES)]) {
    const seen = readForwarded({
      peer: '203.0.113.7',
      url: 'http://203.0.113.70:8000/authenticate/device/code',
      header: headers({ host: '203.0.113.70:8000', ...FORGED }),
    }, proxies, TAILNET_HOSTS)
    assertEquals(seen.trusted, false)
    assertEquals(seen.clientAddress, '203.0.113.7', 'the connection\'s own address, not X-Forwarded-For')
    assertEquals(seen.https, false, 'its own scheme, not X-Forwarded-Proto')
    assertEquals(seen.origin, 'http://203.0.113.70:8000', 'its own Host, not X-Forwarded-Host')
    assertEquals(seen.forwardedOrigin, false)
  }
})

test('through Vite on this machine: the phone\'s address, HTTPS, and the page origin it opened', () => {
  for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    const seen = readForwarded({
      peer,
      url: 'http://localhost:8000/authenticate/device/code',
      header: headers({
        host: 'localhost:8000',
        'x-forwarded-for': '100.101.102.103',
        'x-forwarded-port': '5173',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'box.tail1234.ts.net:5173',
      }),
    }, trustedProxies(undefined), TAILNET_HOSTS)
    assertEquals(seen.trusted, true, peer)
    assertEquals(seen.clientAddress, '100.101.102.103', peer)
    assertEquals(seen.https, true, peer)
    assertEquals(seen.origin, 'https://box.tail1234.ts.net:5173', peer)
    assertEquals(seen.forwardedOrigin, true, peer)
  }
  // A browser on this machine opened https://localhost:5173: every install answers to localhost.
  const local = readForwarded({
    peer: '127.0.0.1',
    url: 'http://localhost:8000/authenticate/oidc',
    header: headers({ host: 'localhost:8000', 'x-forwarded-for': '::1', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'localhost:5173' }),
  }, trustedProxies(undefined), TAILNET_HOSTS)
  assertEquals(local.origin, 'https://localhost:5173')
  assertEquals(local.clientAddress, '::1')
})

test('a forwarded host this server does not answer to is set aside, with one log line however often it comes', () => {
  const lines: string[] = []
  const view = forwardedView({ proxies: trustedProxies(undefined), hosts: TAILNET_HOSTS, warn: (line) => lines.push(line) })
  const request = (host: string) => ({
    env: { incoming: { socket: { remoteAddress: '127.0.0.1' } } },
    req: {
      url: 'http://localhost:8000/authenticate/device/code',
      header: headers({ host: 'localhost:8000', 'x-forwarded-for': '100.101.102.103', 'x-forwarded-proto': 'https', 'x-forwarded-host': host }),
    },
  })
  for (const host of ['evil.example', 'EVIL.example:5173', 'evil.example', 'not a host/', 'box.tail1234.ts.net.evil.example']) {
    const seen = view.read(request(host))
    assertEquals(seen.origin, 'http://localhost:8000', `${host}: the request's own address`)
    assertEquals(seen.forwardedOrigin, false, host)
    assertEquals(seen.refusedHost, host, host)
    // The rest of what the proxy said stands: it is the proxy that is trusted, not the name.
    assertEquals(seen.clientAddress, '100.101.102.103', host)
    assertEquals(seen.https, true, host)
  }
  assertEquals(lines.length, 4, `one line for each name, case aside: ${lines.join('\n')}`)
  assertStringIncludes(lines[0] ?? '', '"evil.example"')
  assertStringIncludes(lines[0] ?? '', 'ALLOWED_ORIGIN_PREFIX')
  assertEquals(view.read(request('box.tail1234.ts.net:5173')).origin, 'https://box.tail1234.ts.net:5173')
})

test('the set-aside line escapes the C1 controls a forwarded host can carry, which JSON quoting leaves', () => {
  const line = refusedForwardedHostLine('evil\u009b2J.example', '127.0.0.1')
  assertStringIncludes(line, 'Set aside X-Forwarded-Host "evil\\u009b2J.example" from the proxy at 127.0.0.1')
  assertEquals(line.includes('\u009b'), false, 'no raw CSI')
})

test('X-Forwarded-For is walked back from the peer past trusted proxies only, so an entry before the client is never read', () => {
  const proxies = trustedProxies(undefined)
  const client = (peer: string, forwardedFor: string) =>
    readForwarded({ peer, url: 'http://localhost:8000/', header: headers({ 'x-forwarded-for': forwardedFor }) }, proxies, TAILNET_HOSTS).clientAddress
  // What a client wrote before the proxy's own entry is past the first untrusted address.
  assertEquals(client('127.0.0.1', '198.51.100.9, 100.101.102.103'), '100.101.102.103')
  assertEquals(client('127.0.0.1', '198.51.100.9,100.101.102.103'), '100.101.102.103')
  // Every hop trusted: the farthest one is the client.
  assertEquals(client('127.0.0.1', '127.0.0.1'), '127.0.0.1')
  // A port, or an IPv6 address in brackets, as some proxies write them.
  assertEquals(client('127.0.0.1', '203.0.113.7:51234'), '203.0.113.7')
  assertEquals(client('127.0.0.1', '[2001:db8::1]:443'), '2001:db8::1')
  assertEquals(client('127.0.0.1', '2001:db8::2'), '2001:db8::2')
  // An entry that is not an address ends the walk at the proxy before it.
  assertEquals(client('127.0.0.1', 'unknown'), '127.0.0.1')
  assertEquals(client('127.0.0.1', '198.51.100.9, garbage'), '127.0.0.1')
  assertEquals(client('127.0.0.1', ''), '127.0.0.1')
})

test('chain: every address the reading believed, from the peer back to the client (from an untrusted peer, that peer alone)', () => {
  const proxies = trustedProxies('172.18.0.2/32')
  const read = (peer: string, forwardedFor: string) =>
    readForwarded({ peer, url: 'http://localhost:8000/', header: headers({ 'x-forwarded-for': forwardedFor }) }, proxies, TAILNET_HOSTS)
  assertEquals(read('203.0.113.7', '127.0.0.1').chain, ['203.0.113.7'], 'an untrusted peer: its header is not read')
  assertEquals(read('127.0.0.1', '').chain, ['127.0.0.1'])
  // A proxy on this machine in front of the API, for an internet client, behind another proxy here.
  assertEquals(read('127.0.0.1', '203.0.113.7,::1').chain, ['127.0.0.1', '::1', '203.0.113.7'])
  // A caller that reached the proxy from an internet address and wrote 127.0.0.1 itself: the walk stops at the caller.
  assertEquals(read('127.0.0.1', '127.0.0.1,198.51.100.9').chain, ['127.0.0.1', '198.51.100.9'])
  assertEquals(read('127.0.0.1', '10.0.0.4, 172.18.0.2, ::ffff:127.0.0.1').chain, ['127.0.0.1', '::ffff:127.0.0.1', '172.18.0.2', '10.0.0.4'])
  assertEquals(read('127.0.0.1', '198.51.100.9, garbage').chain, ['127.0.0.1'], 'an entry that is not an address ends it')
  for (const forwardedFor of ['', '203.0.113.7,::1', '127.0.0.1,198.51.100.9', '10.0.0.4, 172.18.0.2']) {
    const seen = read('127.0.0.1', forwardedFor)
    assertEquals(seen.chain.at(-1), seen.clientAddress, `the last is the client: ${forwardedFor}`)
  }
})

test('a loopback entry is this machine only while every hop after it is too: past a listed proxy elsewhere it ends the walk', () => {
  // D, at 100.101.102.103 and listed in HUB_TRUSTED_PROXY_CIDRS, runs nginx, which appends the address that connected to
  // it. A user on D connects to that nginx from D's own loopback, after an address of their choosing.
  const proxies = trustedProxies('100.101.102.103/32')
  const read = (peer: string, forwardedFor: string) =>
    readForwarded({ peer, url: 'http://localhost:8000/', header: headers({ 'x-forwarded-for': forwardedFor }) }, proxies, TAILNET_HOSTS)
  const client = (peer: string, forwardedFor: string) => read(peer, forwardedFor).clientAddress
  for (const loopback of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1', '[::1]:51234']) {
    assertEquals(client('100.101.102.103', `10.9.9.1, ${loopback}`), '100.101.102.103', `D, not what its user wrote before ${loopback}`)
  }
  assertEquals(client('100.101.102.103', '10.9.9.2, 127.0.0.1'), '100.101.102.103', 'a new address names no one new')
  assertEquals(client('100.101.102.103', '127.0.0.1, 127.0.0.1'), '100.101.102.103', 'nor is D\'s loopback this machine')
  assertEquals(client('100.101.102.103', '127.0.0.1'), '100.101.102.103', 'D\'s own nginx with no client before it')
  assertEquals(read('100.101.102.103', '10.9.9.1, 127.0.0.1').stoppedAtProxy, true)
  // A LAN client through D's nginx is still its own address.
  assertEquals(client('100.101.102.103', '192.168.1.50'), '192.168.1.50', 'a LAN client through D')
  assertEquals(read('100.101.102.103', '192.168.1.50').stoppedAtProxy, false)
  // On this machine: Caddy, then nginx, then the API reach the real client, however many proxies there are.
  assertEquals(client('127.0.0.1', '192.168.1.50, 127.0.0.1'), '192.168.1.50', 'Caddy, then nginx, here')
  assertEquals(client('::1', '192.168.1.50, ::ffff:127.0.0.1, 127.0.0.1'), '192.168.1.50', 'three proxies here')
  assertEquals(client('127.0.0.1', '127.0.0.1'), '127.0.0.1', 'every hop this machine')
  assertEquals(read('127.0.0.1', '192.168.1.50, 127.0.0.1').stoppedAtProxy, false)
  // nginx here in front of D: the walk passes this machine's loopback and D, then stops at D's loopback.
  assertEquals(client('127.0.0.1', '10.9.9.1, 127.0.0.1, 100.101.102.103'), '100.101.102.103', 'this machine, then D')
  // The same user reaching D's nginx by D's own listed address, not its loopback: D again.
  for (const own of ['100.101.102.103', '::ffff:100.101.102.103', '100.101.102.103:51234']) {
    assertEquals(client('100.101.102.103', `10.9.9.1, ${own}`), '100.101.102.103', `D, not what its user wrote before ${own}`)
  }
  assertEquals(client('::ffff:100.101.102.103', '10.9.9.1, 100.101.102.103'), '::ffff:100.101.102.103', 'the peer written as IPv4-mapped')
  assertEquals(read('100.101.102.103', '10.9.9.1, 100.101.102.103').stoppedAtProxy, true)
  assertEquals(client('127.0.0.1', '10.9.9.1, 100.101.102.103, 100.101.102.103'), '100.101.102.103', 'this machine, then D, then D itself')
  // An entry that is not an address stops the walk at a proxy too.
  assertEquals(read('127.0.0.1', '203.0.113.7, unix:').stoppedAtProxy, true)
  assertEquals(read('127.0.0.1', '203.0.113.7, unix:').clientAddress, '127.0.0.1')
  // A listed proxy's own entries keep their rule: two listed hops, then the client.
  const two = trustedProxies('100.101.102.103/32,100.101.102.104/32')
  const twoHops = readForwarded({ peer: '100.101.102.103', url: 'http://localhost:8000/', header: headers({ 'x-forwarded-for': '192.168.1.50, 100.101.102.104' }) }, two, TAILNET_HOSTS)
  assertEquals(twoHops.clientAddress, '192.168.1.50', 'past two listed hops')
})

test('X-Forwarded-Proto: the last entry, the one the trusted proxy wrote, decides', () => {
  const https = (proto: string | undefined, url = 'http://localhost:8000/') =>
    readForwarded({ peer: '127.0.0.1', url, header: headers(proto === undefined ? {} : { 'x-forwarded-proto': proto }) }, trustedProxies(undefined), TAILNET_HOSTS).https
  assertEquals(https('https'), true)
  assertEquals(https('http, https'), true)
  assertEquals(https('https, http'), false, 'a client that said https before a proxy that saw http')
  assertEquals(https('wss'), true, 'Vite writes wss for a WebSocket over TLS')
  assertEquals(https('HTTPS'), true)
  assertEquals(https(undefined), false, 'no header: the request\'s own scheme')
  assertEquals(https(undefined, 'https://localhost:8000/'), true)
  // With no X-Forwarded-Host, a proxy that keeps the Host (nginx's `proxy_set_header Host $host`) and says https.
  const kept = readForwarded({
    peer: '127.0.0.1',
    url: 'http://box.tail1234.ts.net/',
    header: headers({ host: 'box.tail1234.ts.net', 'x-forwarded-proto': 'https' }),
  }, trustedProxies(undefined), TAILNET_HOSTS)
  assertEquals(kept.origin, 'https://box.tail1234.ts.net')
  assertEquals(kept.forwardedOrigin, true)
})

test('on a Companion Hub: Traefik and its edge hops are believed; another container, and Private VPN\'s tailscale serve, are not', () => {
  const proxies = trustedProxies(HUB_ENV[TRUSTED_PROXIES_VARIABLE])
  const read = (peer: string, values: Record<string, string>) =>
    readForwarded({ peer, url: 'http://ci-web-xr-scan-a1.ci.lan/authenticate/device/code', header: headers({ host: 'ci-web-xr-scan-a1.ci.lan', ...values }) }, proxies, HUB_HOSTS)
  // Public web: the visitor → Cloudflare → cloudflared (10.128.0.3) → Traefik (172.18.0.5) → the app. Cloudflare adds the
  // visitor's address after anything the visitor sent, and Traefik adds cloudflared's.
  const tunnel = read('172.18.0.5', { 'x-forwarded-for': '6.6.6.6, 198.51.100.20, 10.128.0.3', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'scan-a1.example.com' })
  assertEquals(tunnel.clientAddress, '198.51.100.20', 'the visitor, past both proxies, and not what the visitor wrote')
  assertEquals(tunnel.https, true)
  assertEquals(tunnel.origin, 'https://scan-a1.example.com')
  // The LAN through Traefik's HTTPS entry point: Traefik replaced whatever the browser sent.
  const lan = read('172.18.0.5', { 'x-forwarded-for': '192.168.1.20', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'ci-web-xr-scan-a1.ci.lan' })
  assertEquals(lan.clientAddress, '192.168.1.20')
  assertEquals(lan.origin, 'https://ci-web-xr-scan-a1.ci.lan')
  // Another app's container on the Hub network sends the same headers: they are its own claims.
  const container = read('172.18.0.9', { 'x-forwarded-for': '198.51.100.20', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'scan-a1.example.com' })
  assertEquals(container.trusted, false)
  assertEquals(container.clientAddress, '172.18.0.9')
  assertEquals(container.https, false)
  assertEquals(container.origin, 'http://ci-web-xr-scan-a1.ci.lan')
  // Private VPN: `tailscale serve` in the sidecar reaches the container from its address on the app's network, which the
  // Hub does not vouch for. Every tailnet visitor is then that one address: narrower, never chosen by the visitor.
  const vpn = read('172.20.0.3', { 'x-forwarded-for': '100.101.102.103', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'hub.tail1234.ts.net:18878' })
  assertEquals(vpn.trusted, false)
  assertEquals(vpn.clientAddress, '172.20.0.3')
  assertEquals(vpn.https, false)
})

test('the boot warning: sign-in on, APP_BASE_URL unset and an API other machines can reach, and only then', () => {
  const warning = (over: Partial<Parameters<typeof signInAddressWarning>[0]> = {}) => signInAddressWarning({
    signInOn: true, appBaseUrl: null, listenHost: '0.0.0.0', port: 8000, example: 'https://box.tail1234.ts.net:5173', ...over,
  })
  const line = warning() ?? ''
  assertMatch(line, /^WARNING: sign-in is on, APP_BASE_URL is unset and LISTEN_HOST is 0\.0\.0\.0\./)
  assertStringIncludes(line, 'Set APP_BASE_URL to the HTTPS address people open: https://box.tail1234.ts.net:5173 under npm start')
  assertStringIncludes(line, 'HUB_TRUSTED_PROXY_CIDRS')
  assertStringIncludes(line, 'port 8000')
  assert(warning({ listenHost: '100.101.102.103' }), 'one other address')
  assertEquals(warning({ listenHost: '127.0.0.1' }), null, 'this machine only: every caller is Vite or this machine')
  assertEquals(warning({ listenHost: '::1' }), null)
  assertEquals(warning({ appBaseUrl: 'https://scan.example' }), null)
  assertEquals(warning({ signInOn: false }), null)
})

// ── The sign-in routes ───────────────────────────────────────────────────────

const SECRET = 'forwarded-test-secret'
const OWNER = 'owner@example.com'

/** Serves the Portal's metadata and nothing else, so registerPortalAuth's boot-time read never reaches the network. */
function metadataFor(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
    token_endpoint: `${origin}/api/auth/oauth2/token`,
    userinfo_endpoint: `${origin}/api/auth/oauth2/userinfo`,
    jwks_uri: `${origin}/api/auth/jwks`,
    response_types_supported: ['code'],
    code_challenge_methods_supported: ['S256'],
  }
}

function metadataOnly(origin: string): typeof fetch {
  return ((input: string | URL | Request) => Promise.resolve(String(input) === `${origin}/api/auth/.well-known/openid-configuration`
    ? Response.json(metadataFor(origin))
    : new Response('not found', { status: 404 }))) as unknown as typeof fetch
}

/** The sign-in routes as main.ts registers them, with `publicBaseUrl` as APP_BASE_URL and `proxies` (the Hub's) trusted. */
function signInApp(publicBaseUrl: string | null, issuer = 'https://portal.example', fetchFn?: typeof fetch, proxies = HUB_PROXIES): Hono {
  const cfg: PortalAuthConfig = {
    enabled: true,
    issuerUrl: issuer,
    clientId: 'ci-web-xr-scan',
    publicBaseUrl,
    allowedEmails: [OWNER],
    jwksUri: '',
    audience: ['ci-web-xr-scan'],
    sessionSecret: SECRET,
    sessionTtlSec: 3600,
  }
  const app = new Hono()
  registerPortalAuth(app, cfg, {
    fetch: fetchFn ?? metadataOnly(issuer),
    forwarded: forwardedView({ proxies: trustedProxies(proxies), hosts: TAILNET_HOSTS }),
  })
  return app
}

/** Where @hono/node-server puts the connecting peer. */
function from(address: string) {
  return { incoming: { socket: { remoteAddress: address } } }
}

function askForCode(app: Hono, peer: string, extra: Record<string, string> = {}, base = 'http://box.tail1234.ts.net:8000'): Promise<Response> {
  return Promise.resolve(app.request(`${base}/authenticate/device/code`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extra },
    body: JSON.stringify({ client_id: 'companion-unity-scan', device_name: 'Quest 3' }),
  }, from(peer)))
}

test('device code: from a peer that is not a trusted proxy, forged headers choose neither the address nor the budget', async () => {
  const app = signInApp(null)
  const first = await askForCode(app, '203.0.113.7', FORGED)
  assertEquals(first.status, 200)
  const body = await first.json() as { verification_uri: string }
  assertEquals(body.verification_uri, 'http://box.tail1234.ts.net:8000/authenticate/device', 'the address the request itself came to')
  // Each request names a different client in X-Forwarded-For: they are all the one peer, with one address's budget.
  for (let i = 2; i <= CODE_REQUESTS_PER_WINDOW; i++) {
    const res = await askForCode(app, '203.0.113.7', { ...FORGED, 'x-forwarded-for': `198.51.100.${i}` })
    assertEquals(res.status, 200, `request ${i}`)
    await res.body?.cancel()
  }
  const over = await askForCode(app, '203.0.113.7', { ...FORGED, 'x-forwarded-for': '198.51.100.99' })
  assertEquals(over.status, 429, 'a new X-Forwarded-For is not a new bucket')
  await over.body?.cancel()
})

test('device code: behind a trusted proxy each client has its own budget, and the approval page names the client', async () => {
  const app = signInApp(null)
  const viaVite = (client: string) => askForCode(app, '127.0.0.1', {
    'x-forwarded-for': client, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'box.tail1234.ts.net:5173',
  }, 'http://localhost:8000')
  const first = await viaVite('100.101.102.103')
  const code = await first.json() as { user_code: string; verification_uri: string }
  assertEquals(code.verification_uri, 'https://box.tail1234.ts.net:5173/authenticate/device', 'the page the phone opened')
  for (let i = 2; i <= CODE_REQUESTS_PER_WINDOW; i++) {
    const res = await viaVite('100.101.102.103')
    assertEquals(res.status, 200, `request ${i}`)
    await res.body?.cancel()
  }
  const over = await viaVite('100.101.102.103')
  assertEquals(over.status, 429, 'this phone has spent its budget')
  await over.body?.cancel()
  const other = await viaVite('100.101.102.104')
  assertEquals(other.status, 200, 'another phone behind the same proxy has a budget of its own')
  await other.body?.cancel()

  const token = await signSession({ sub: 'portal-user-1', email: OWNER, name: 'Owner', exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET)
  const page = await app.request(`http://localhost:8000/authenticate/device?user_code=${code.user_code}`, {
    headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}`, 'x-forwarded-for': '100.101.102.105', 'x-forwarded-proto': 'https' },
  }, from('127.0.0.1'))
  assertEquals(page.status, 200)
  const html = await page.text()
  assertMatch(html, /<dt>Asked from<\/dt><dd>100\.101\.102\.103<br>/, 'the phone that asked, not the proxy')
  assert(!html.includes('127.0.0.1'), 'the proxy\'s own address is not shown')
})

test('device code: through a listed proxy on another machine, a user there who writes a new address each time spends one budget', async () => {
  // D, at 100.101.102.103 and listed, runs nginx, which appends the address that connected to it. A user on D connects
  // from D's own loopback and writes a new address each time.
  const app = signInApp(null, undefined, undefined, `${HUB_PROXIES},100.101.102.103/32`)
  const viaD = (forwardedFor: string) => askForCode(app, '100.101.102.103', {
    'x-forwarded-for': forwardedFor, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'box.tail1234.ts.net:5173',
  }, 'http://localhost:8000')
  const first = await viaD('10.9.9.1, 127.0.0.1')
  assertEquals(first.status, 200)
  const code = await first.json() as { user_code: string }
  for (let i = 2; i <= CODE_REQUESTS_PER_WINDOW; i++) {
    const res = await viaD(`10.9.9.${i}, 127.0.0.1`)
    assertEquals(res.status, 200, `request ${i}`)
    await res.body?.cancel()
  }
  const over = await viaD(`10.9.9.${CODE_REQUESTS_PER_WINDOW + 1}, 127.0.0.1`)
  assertEquals(over.status, 429, 'a new address before D\'s loopback buys no new budget')
  await over.body?.cancel()
  const lan = await viaD('192.168.1.50')
  assertEquals(lan.status, 200, 'a LAN client through D\'s nginx has a budget of its own')
  await lan.body?.cancel()

  const token = await signSession({ sub: 'portal-user-1', email: OWNER, name: 'Owner', exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET)
  const page = await app.request(`http://localhost:8000/authenticate/device?user_code=${code.user_code}`, {
    headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}`, 'x-forwarded-for': '100.101.102.105', 'x-forwarded-proto': 'https' },
  }, from('127.0.0.1'))
  assertEquals(page.status, 200)
  const html = await page.text()
  assertMatch(html, /<dt>Asked from<\/dt><dd>100\.101\.102\.103<br>/, 'D, the machine the request came through')
  assert(!html.includes('10.9.9.1'), 'not the address its user wrote')
})

test('through Vite, the list its caller sent is walked only past a listed caller, so a relay on this machine chooses nothing', async () => {
  // Vite writes X-Forwarded-For as its caller's address alone and moves what the caller sent to CALLER_FORWARDED_FOR.
  const proxies = trustedProxies('192.168.1.2/32')
  const read = (peer: string, forwardedFor: string, callerSent: string) =>
    readForwarded({ peer, url: 'http://localhost:8000/', header: headers({ 'x-forwarded-for': forwardedFor, [CALLER_FORWARDED_FOR]: callerSent }) }, proxies, TAILNET_HOSTS)
  const relay = read('127.0.0.1', '::1', '203.0.113.9')
  assertEquals([relay.clientAddress, relay.chain], ['::1', ['127.0.0.1', '::1']], 'a tunnel or a relay on this machine is its own address')
  assertEquals(read('127.0.0.1', '192.168.1.21', '10.0.0.4').clientAddress, '192.168.1.21', 'a caller on the LAN')
  const listed = read('127.0.0.1', '192.168.1.2', '203.0.113.9, 10.0.0.4')
  assertEquals([listed.clientAddress, listed.chain], ['10.0.0.4', ['127.0.0.1', '192.168.1.2', '10.0.0.4']], 'a listed proxy in front of Vite')
  assertEquals(read('127.0.0.1', '192.168.1.2', '').clientAddress, '192.168.1.2', 'a listed proxy that names no one')
  assertEquals(read('192.168.1.2', '192.168.1.2', '10.0.0.4').clientAddress, '192.168.1.2', 'only Vite on this machine sends the header')
  assertEquals(read('203.0.113.7', '', '10.0.0.4').chain, ['203.0.113.7'], 'from an untrusted peer nothing is read')

  // A relay on this machine whose client writes a new address each time still spends one budget. The approval page
  // names the relay, as before Vite kept anything its caller wrote.
  const app = signInApp(null)
  const viaRelay = (wrote: string) => askForCode(app, '127.0.0.1', {
    'x-forwarded-for': '::1', [CALLER_FORWARDED_FOR]: wrote, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'box.tail1234.ts.net:5173',
  }, 'http://localhost:8000')
  const first = await viaRelay('203.0.113.1')
  const code = await first.json() as { user_code: string }
  for (let i = 2; i <= CODE_REQUESTS_PER_WINDOW; i++) {
    const res = await viaRelay(`203.0.113.${i}`)
    assertEquals(res.status, 200, `request ${i}`)
    await res.body?.cancel()
  }
  const over = await viaRelay(`203.0.113.${CODE_REQUESTS_PER_WINDOW + 1}`)
  assertEquals(over.status, 429, 'a new address in the list buys no new budget')
  await over.body?.cancel()
  const token = await signSession({ sub: 'portal-user-1', email: OWNER, name: 'Owner', exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET)
  const page = await app.request(`http://localhost:8000/authenticate/device?user_code=${code.user_code}`, {
    headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}`, 'x-forwarded-for': '::1', 'x-forwarded-proto': 'https' },
  }, from('127.0.0.1'))
  assertMatch(await page.text(), /<dt>Asked from<\/dt><dd>::1<br>/, 'the relay, not the address its client wrote')
})

test('behind the desktop app\'s phone server, a moved list chooses no address and the public gate reads it to refuse', () => {
  // The phone server writes X-Forwarded-For as the address that connected to it and moves the list its caller sent to
  // CALLER_FORWARDED_FOR. A tunnel on the desktop reaches it from loopback.
  const read = (peer: string, values: Record<string, string>, proxies = trustedProxies(undefined)) => {
    const header = headers(values)
    const seen = readForwarded({ peer, url: 'http://localhost:8000/', header }, proxies, TAILNET_HOSTS)
    return { clientAddress: seen.clientAddress, chain: seen.chain, refused: isFromInternet({ req: { url: 'http://localhost:8000/', header } }, seen) }
  }
  // In front of Vite on the desktop. Vite moves the phone server's X-Forwarded-For to CALLER_FORWARDED_FOR and keeps the
  // phone server's CALLER_FORWARDED_FOR, which names the tunnel's client, apart.
  const viaVite = read('127.0.0.1', { 'x-forwarded-for': '127.0.0.1', [CALLER_FORWARDED_FOR]: '127.0.0.1', [RELAYED]: '203.0.113.7' })
  assertEquals(viaVite, { clientAddress: '127.0.0.1', chain: ['127.0.0.1', '127.0.0.1'], refused: true }, 'phone server, then Vite')
  // A Scan server on another machine that lists the desktop, behind a proxy on its own machine that appends.
  const desktop = trustedProxies('100.101.102.103/32')
  const listed = read('127.0.0.1', { 'x-forwarded-for': '127.0.0.1, 100.101.102.103', [CALLER_FORWARDED_FOR]: '203.0.113.7' }, desktop)
  assertEquals(listed, { clientAddress: '100.101.102.103', chain: ['127.0.0.1', '100.101.102.103'], refused: true }, 'a listed desktop')
  const lan = read('127.0.0.1', { 'x-forwarded-for': '127.0.0.1, 100.101.102.103', [CALLER_FORWARDED_FOR]: '192.168.1.50' }, desktop)
  assertEquals(lan, { clientAddress: '100.101.102.103', chain: ['127.0.0.1', '100.101.102.103'], refused: false }, 'the same, for a LAN visitor')
  // A listed caller in front of Vite has its CALLER_FORWARDED_FOR walked, as before. What Vite kept apart never is.
  const vite = trustedProxies('192.168.1.2/32')
  assertEquals(read('127.0.0.1', { 'x-forwarded-for': '192.168.1.2', [CALLER_FORWARDED_FOR]: '10.0.0.4', [RELAYED]: '10.0.0.9' }, vite).clientAddress, '10.0.0.4')
  assertEquals(read('127.0.0.1', { 'x-forwarded-for': '192.168.1.2', [RELAYED]: '10.0.0.9' }, vite).clientAddress, '192.168.1.2', 'a list Vite kept apart')
  assertEquals(read('127.0.0.1', { 'x-forwarded-for': '::1', [RELAYED]: '10.0.0.9' }).clientAddress, '::1', 'and from an unlisted caller')
})

test('oidc: through a trusted proxy the redirect_uri is the page origin and the handshake cookies are Secure; from any other peer neither', async () => {
  const app = signInApp(null)
  const start = (peer: string, url: string, extra: Record<string, string>) =>
    Promise.resolve(app.request(url, { headers: extra }, from(peer)))
  const vite = await start('127.0.0.1', 'http://localhost:8000/authenticate/oidc?redirect=/editor', {
    'x-forwarded-for': '100.101.102.103', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'box.tail1234.ts.net:5173',
  })
  assertEquals(vite.status, 302)
  assertEquals(new URL(vite.headers.get('location') ?? '').searchParams.get('redirect_uri'), 'https://box.tail1234.ts.net:5173/authenticate/oidc/callback')
  const set = vite.headers.getSetCookie().filter((line) => !line.includes('Max-Age=0'))
  assertEquals(set.length, 3, `state, PKCE and the redirect: ${set.join(' | ')}`)
  for (const line of set) assertMatch(line, /; Secure$/, line)

  const direct = await start('203.0.113.7', 'http://box.tail1234.ts.net:8000/authenticate/oidc?redirect=/editor', FORGED)
  assertEquals(new URL(direct.headers.get('location') ?? '').searchParams.get('redirect_uri'), 'http://box.tail1234.ts.net:8000/authenticate/oidc/callback')
  for (const line of direct.headers.getSetCookie()) assert(!line.includes('Secure'), `X-Forwarded-Proto from a client is not believed: ${line}`)
})

test('callback: the session cookie is Secure when the address the sign-in came back to is https, whoever is in front', async () => {
  const portal = await serveFetch(async (req) => {
    const path = new URL(req.url).pathname
    if (path === '/api/auth/.well-known/openid-configuration') return Response.json(metadataFor(new URL(req.url).origin))
    if (path === '/api/auth/oauth2/token') return Response.json({ access_token: 'stub-access', token_type: 'Bearer' })
    if (path === '/api/auth/oauth2/userinfo') return Response.json({ sub: 'portal-user-1', email: OWNER, email_verified: true, name: 'Owner' })
    return new Response('not found', { status: 404 })
  })
  try {
    const session = async (publicBaseUrl: string | null) => {
      const app = signInApp(publicBaseUrl, portal.url, fetch)
      // A proxy this server does not trust (a Hub's Private VPN, a proxy of your own not listed), over plain HTTP.
      const peer = '172.20.0.3'
      const base = 'http://ci-web-xr-scan-a1:8000'
      const init = await app.request(`${base}/authenticate/oidc`, {}, from(peer))
      const jar = new Map(init.headers.getSetCookie().map((line) => {
        const pair = line.split(';')[0] ?? ''
        return [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)] as const
      }))
      const state = decodeURIComponent(jar.get('oidc_state') ?? '')
      const back = await app.request(`${base}/authenticate/oidc/callback?code=c1&state=${state}`, {
        headers: { cookie: `oidc_state=${jar.get('oidc_state')}; oidc_pkce=${jar.get('oidc_pkce')}` },
      }, from(peer))
      assertEquals(back.status, 302, await back.text())
      const line = back.headers.getSetCookie().find((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`) && !cookie.includes('Max-Age=0'))
      assert(line, 'a session cookie')
      return line
    }
    assertMatch(await session('https://scan-a1.example.com'), /; Secure$/, 'the Portal sent the browser to APP_BASE_URL, which is https')
    assert(!(await session(null)).includes('Secure'), 'with no APP_BASE_URL the address is the request\'s own, plain HTTP')
  } finally {
    await portal.close()
  }
})

test('shell exchange: behind a trusted proxy each client has its own budget; from any other peer X-Forwarded-For buys nothing', async () => {
  const app = signInApp(null)
  const exchange = (peer: string, forwardedFor?: string) => Promise.resolve(app.request('http://localhost:8000/authenticate/shell/exchange', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}) },
    body: JSON.stringify({ code: 'never-issued', verifier: 'a'.repeat(43) }),
  }, from(peer)))
  for (let i = 0; i < 60; i++) {
    const res = await exchange('127.0.0.1', '100.101.102.103')
    assertEquals(res.status, 400, `junk ${i + 1} is inside the budget`)
    await res.body?.cancel()
  }
  assertEquals((await exchange('127.0.0.1', '100.101.102.103')).status, 429, 'that phone has spent its minute')
  assertEquals((await exchange('127.0.0.1', '100.101.102.104')).status, 400, 'another phone behind Vite has not')

  for (let i = 0; i < 60; i++) await (await exchange('203.0.113.7', `198.51.100.${i}`)).body?.cancel()
  assertEquals((await exchange('203.0.113.7', '198.51.100.200')).status, 429, 'a client that reaches the port itself is its own address')
})
