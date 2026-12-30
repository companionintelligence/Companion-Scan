/**
 * public_gate.test.ts — SCAN_REQUIRE_AUTH=public, with sign-in off, keeps the data routes to this machine and private
 * networks (server/public_gate.ts, LOGIN-10). Run: node --test public_gate.test.ts
 */
import { Hono } from 'hono'
import { test } from 'node:test'
import { CALLER_FORWARDED_FOR, readForwarded, trustedProxies } from '../../../server/forwarded.ts'

/** The header Vite keeps a moved list its own caller sent in (forwarded.ts RELAYED_FORWARDED_FOR), spelled out as Vite spells it. */
const RELAYED = 'x-scan-relayed-forwarded-for'
import {
  isFromInternet,
  isPrivateAddress,
  namesInternetClient,
  PUBLIC_GATE_LINE,
  PUBLIC_REFUSAL,
  publicGateOn,
  refuseInternetRequests,
} from '../../../server/public_gate.ts'
import { assert, assertEquals } from './assert.ts'

const request = (headers: Record<string, string> = {}) => ({ req: { url: 'http://scan.example/scans', header: (name: string) => headers[name] } })
/** A peer forwarded.ts does not trust: the client's address is the peer's own, the one address it believes. */
const untrusted = (clientAddress: string) => ({ chain: [clientAddress], trusted: false, stoppedAtProxy: false })
/** A trusted proxy on this machine: the client's address is the one it forwarded, after the proxy's own. */
const viaTrusted = (clientAddress: string) => ({ chain: ['127.0.0.1', clientAddress], trusted: true, stoppedAtProxy: false })
const NO_HOSTS = { names: new Set<string>(), suffixes: new Set<string>(), onHub: false }
/** Whether the gate refuses a request from `peer` with `headers`, read by forwarded.ts as main.ts reads it. */
const refuses = (peer: string, headers: Record<string, string>, proxies = trustedProxies(undefined)) =>
  isFromInternet(request(headers), readForwarded({ peer, url: 'http://scan.example/scans', header: (name) => headers[name] }, proxies, NO_HOSTS))

test('publicGateOn: only SCAN_REQUIRE_AUTH=public, and only while sign-in is off', () => {
  assertEquals(publicGateOn('public', false), true)
  assertEquals(publicGateOn(' Public ', false), true)
  assertEquals(publicGateOn('public', true), false, 'sign-in on: the session guard is on instead')
  for (const value of [undefined, '', '1', '0', 'true', 'local']) assertEquals(publicGateOn(value, false), false, String(value))
})

test('isPrivateAddress: this machine, the private ranges and a tailnet; nothing else', () => {
  const local = [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.20', '169.254.10.1', '100.64.0.1', '100.127.255.254',
    '::1', 'fd7a:115c:a1e0::1', 'fc00::1', 'fe80::1', 'fe80::1%en0', '::ffff:10.0.0.1', '::ffff:7f00:1', '::ffff:192.168.0.5',
  ]
  for (const address of local) assertEquals(isPrivateAddress(address), true, address)
  const internet = [
    '8.8.8.8', '172.32.0.1', '100.128.0.1', '192.169.0.1', '2001:db8::1', '2a00:1450::1', '::ffff:8.8.8.8', 'unknown', '', 'localhost',
  ]
  for (const address of internet) assertEquals(isPrivateAddress(address), false, address)
})

test('isFromInternet: an address off the private ranges, or a Cloudflare edge header whatever the address', () => {
  assertEquals(isFromInternet(request(), untrusted('192.168.1.20')), false)
  assertEquals(isFromInternet(request(), untrusted('203.0.113.7')), true)
  assertEquals(isFromInternet(request({ 'cf-connecting-ip': '203.0.113.7' }), untrusted('172.18.0.5')), true, 'a tunnel behind an untrusted proxy')
  assertEquals(isFromInternet(request({ 'cf-ray': '8a1b2c3d4e5f-AMS' }), viaTrusted('127.0.0.1')), true)
})

test('isFromInternet: a proxy the server does not trust, which forwarded the request for an internet address, is refused', () => {
  // W3's reproduction: HUB_TRUSTED_PROXY_CIDRS unset, and Caddy on the LAN, or a compose container, in front of the server.
  for (const proxy of ['192.168.1.2', '172.18.0.3']) {
    assertEquals(isFromInternet(request({ 'x-forwarded-for': '203.0.113.7' }), untrusted(proxy)), true, `through ${proxy}`)
    assertEquals(isFromInternet(request({ 'x-forwarded-for': '192.168.1.50' }), untrusted(proxy)), false, `a LAN client through ${proxy}`)
    assertEquals(isFromInternet(request(), untrusted(proxy)), false, 'a relay that names no client looks private: the limit the docs state')
  }
  // Every entry counts, whoever wrote it: they are read only to refuse, so a forged one shuts out its own sender alone.
  assertEquals(isFromInternet(request({ 'x-forwarded-for': '10.0.0.1, 203.0.113.7' }), untrusted('192.168.1.2')), true, 'the nearest proxy appended the internet client')
  assertEquals(isFromInternet(request({ 'x-forwarded-for': '203.0.113.7, 10.0.0.9' }), untrusted('192.168.1.2')), true, 'two private proxies, the first reached from the internet')
  assertEquals(isFromInternet(request({ 'x-forwarded-for': '203.0.113.7:51234' }), untrusted('192.168.1.2')), true, 'with a port')
  assertEquals(isFromInternet(request({ 'x-forwarded-for': '[2001:db8::1]:443' }), untrusted('192.168.1.2')), true, 'IPv6 in brackets')
  assertEquals(isFromInternet(request({ 'x-forwarded-for': 'unknown, _hidden' }), untrusted('192.168.1.2')), false, 'an entry that is not an address names no one')
  assertEquals(isFromInternet(request({ 'x-real-ip': '198.51.100.4' }), untrusted('192.168.1.2')), true, 'X-Real-IP alone, as an nginx proxy may send it')
  assertEquals(isFromInternet(request({ 'x-real-ip': '192.168.1.50' }), untrusted('192.168.1.2')), false)
})

test("isFromInternet: a Hub's Private VPN path still passes, and a Funnel request does not", () => {
  // `tailscale serve` reaches the app from a bridge address the Hub does not list, and sets X-Forwarded-For to the
  // visitor's address: a tailnet one, or, for a Funnel request, the public client's.
  assertEquals(isFromInternet(request({ 'x-forwarded-for': '100.101.102.103', 'x-forwarded-host': 'hub.tailnet.example' }), untrusted('172.18.0.1')), false)
  assertEquals(isFromInternet(request({ 'x-forwarded-for': 'fd7a:115c:a1e0::5' }), untrusted('172.18.0.1')), false, 'a tailnet IPv6 address')
  assertEquals(isFromInternet(request({ 'x-forwarded-for': '203.0.113.7' }), untrusted('172.18.0.1')), true, 'Funnel')
})

test('isFromInternet: through a trusted proxy the client is the one forwarded.ts reads, and the entries behind it are not read', () => {
  const listed = trustedProxies('192.168.1.2/32')
  const hosts = { names: new Set<string>(), suffixes: new Set<string>(), onHub: false }
  const read = (peer: string, headers: Record<string, string>, proxies = listed) => {
    const seen = readForwarded({ peer, url: 'http://scan.example/scans', header: (name) => headers[name] }, proxies, hosts)
    return isFromInternet(request(headers), seen)
  }
  assertEquals(read('192.168.1.2', { 'x-forwarded-for': '203.0.113.7' }), true, 'listed: the client it forwarded for')
  assertEquals(read('192.168.1.2', { 'x-forwarded-for': '192.168.1.50' }), false)
  // A LAN client that sends an X-Forwarded-For of its own through a proxy that appends to it: the listed proxy's entry decides.
  assertEquals(read('192.168.1.2', { 'x-forwarded-for': '203.0.113.7, 192.168.1.50' }), false, 'the nearest untrusted entry, as forwarded.ts reads it')
  // The same proxy, not listed (HUB_TRUSTED_PROXY_CIDRS unset): this passed before the gate read the headers of an untrusted peer.
  assertEquals(read('192.168.1.2', { 'x-forwarded-for': '203.0.113.7' }, trustedProxies(undefined)), true, 'not listed, still refused')
  assertEquals(read('127.0.0.1', { 'x-forwarded-for': '100.101.102.103' }), false, 'Vite or tailscale serve on this machine, for a tailnet visitor')
})

test('isFromInternet: past a listed proxy on another machine, its loopback entry ends the walk and what is before it is read to refuse', () => {
  // D, at 100.101.102.103 and listed, runs Caddy for the internet, then nginx on its own loopback, in front of this server.
  const desktop = trustedProxies('100.101.102.103/32')
  const hosts = { names: new Set<string>(), suffixes: new Set<string>(), onHub: false }
  const read = (peer: string, headers: Record<string, string>) => {
    const seen = readForwarded({ peer, url: 'http://scan.example/scans', header: (name) => headers[name] }, desktop, hosts)
    return isFromInternet(request(headers), seen)
  }
  assertEquals(read('100.101.102.103', { 'x-forwarded-for': '203.0.113.7, 127.0.0.1' }), true, 'an internet client of D\'s two proxies')
  assertEquals(read('100.101.102.103', { 'x-forwarded-for': '2001:db8::7, ::1' }), true, 'the same over IPv6')
  assertEquals(read('100.101.102.103', { 'x-forwarded-for': '127.0.0.1', 'x-real-ip': '203.0.113.7' }), true, 'X-Real-IP there')
  assertEquals(read('100.101.102.103', { 'x-forwarded-for': '192.168.1.50, 127.0.0.1' }), false, 'a LAN client of the same two proxies')
  assertEquals(read('100.101.102.103', { 'x-forwarded-for': '10.9.9.1, 127.0.0.1' }), false, 'a user on D who names a private address')
  assertEquals(read('100.101.102.103', { 'x-forwarded-for': '192.168.1.50' }), false, 'a LAN client through D\'s nginx alone')
  // Caddy reaching nginx by D's own listed address: the walk stops at D's entry the same way.
  assertEquals(read('100.101.102.103', { 'x-forwarded-for': '203.0.113.7, 100.101.102.103' }), true, 'by D\'s own address')
  assertEquals(read('100.101.102.103', { 'x-forwarded-for': '192.168.1.50, 100.101.102.103' }), false, 'a LAN client that way')
  // Caddy, then nginx, on this machine: the walk still reaches the client.
  assertEquals(read('127.0.0.1', { 'x-forwarded-for': '203.0.113.7, 127.0.0.1' }), true, 'an internet client of two proxies here')
  assertEquals(read('127.0.0.1', { 'x-forwarded-for': '192.168.1.50, 127.0.0.1' }), false, 'a LAN client of the same two')
  // Caddy, then nginx on a Unix socket, which writes `unix:`: the walk stops at the proxy and the entries are read.
  assertEquals(read('127.0.0.1', { 'x-forwarded-for': '203.0.113.7, unix:' }), true, 'an internet client, Unix socket here')
  assertEquals(read('100.101.102.103', { 'x-forwarded-for': '203.0.113.7, unix:' }), true, 'the same on D')
  assertEquals(read('127.0.0.1', { 'x-forwarded-for': '192.168.1.50, unix:' }), false, 'a LAN client that way')
})

test("isFromInternet: Tailscale Funnel's mark is from the internet, whatever the addresses say", () => {
  // `tailscale serve` deletes the header from what a client sends and sets it on a Funnel request only.
  assertEquals(isFromInternet(request({ 'tailscale-funnel-request': '?1' }), viaTrusted('127.0.0.1')), true, 'Funnel on this machine')
  assertEquals(refuses('127.0.0.1', { 'tailscale-funnel-request': '?1', 'x-forwarded-for': '100.101.102.103,127.0.0.1' }), true)
  assertEquals(isFromInternet(request({ 'tailscale-funnel-request': '?1' }), untrusted('172.18.0.1')), true, "a Hub's sidecar")
  assertEquals(refuses('127.0.0.1', { 'x-forwarded-for': '100.101.102.103,127.0.0.1' }), false, '`tailscale serve` for a tailnet visitor')
})

/**
 * Whether the gate refuses a request through Vite: Vite writes X-Forwarded-For as `caller`, the address its caller
 * connected from. It moves the X-Forwarded-For the caller sent, `wrote`, to CALLER_FORWARDED_FOR (vite.config.ts).
 */
const viaVite = (caller: string, wrote: string, extra: Record<string, string> = {}, proxies = trustedProxies(undefined)) =>
  refuses('127.0.0.1', { 'x-forwarded-for': caller, ...(wrote === '' ? {} : { [CALLER_FORWARDED_FOR]: wrote }), ...extra }, proxies)

test('isFromInternet: through Vite, what a tunnel on this machine wrote is read to refuse', () => {
  assertEquals(viaVite('127.0.0.1', '203.0.113.7'), true, 'a tunnel on this machine, for an internet client')
  assertEquals(viaVite('::ffff:127.0.0.1', '203.0.113.7'), true, 'the same, from an IPv4-mapped loopback')
  assertEquals(viaVite('::1', '2001:db8::7'), true, 'the same, for an IPv6 client')
  assertEquals(viaVite('127.0.0.1', '192.168.1.50'), false, 'the same tunnel, for a LAN visitor')
  assertEquals(viaVite('127.0.0.1', '100.101.102.103'), false, '`tailscale serve` for a tailnet visitor')
  assertEquals(viaVite('192.168.1.5', ''), false, 'a phone on the LAN, straight to Vite')
  assertEquals(viaVite('192.168.1.5', '203.0.113.7'), true, 'what a caller on the LAN wrote is read to refuse')
  assertEquals(viaVite('198.51.100.9', '127.0.0.1'), true, 'an internet caller that wrote 127.0.0.1')
  assertEquals(viaVite('198.51.100.9', '127.0.0.1, 10.0.0.1'), true, 'or a private chain')
  assertEquals(viaVite('127.0.0.1', ''), false, 'a relay that names no client looks private: the limit the docs state')
})

test('isFromInternet: through Vite, a proxy that is not listed is read as if it reached the server itself', () => {
  // Caddy or ngrok on this machine that opens Vite by its tailnet name reaches it from this machine's tailnet address,
  // which is not loopback. The walk stops there, as it does at a proxy on the LAN, so what it wrote is read to refuse.
  assertEquals(viaVite('100.101.102.103', '203.0.113.7'), true, 'a proxy here at its tailnet address')
  assertEquals(viaVite('192.168.1.2', '203.0.113.7'), true, 'a proxy on the LAN')
  assertEquals(viaVite('192.168.1.2', '192.168.1.50'), false, 'the same proxy, for a LAN visitor')
  // nginx on this machine that names its client in X-Real-IP alone. Vite passes the header on unchanged.
  assertEquals(viaVite('127.0.0.1', '', { 'x-real-ip': '203.0.113.7' }), true, 'X-Real-IP through Vite')
  assertEquals(viaVite('127.0.0.1', '', { 'x-real-ip': '192.168.1.50' }), false)
  // A proxy listed in HUB_TRUSTED_PROXY_CIDRS in front of Vite does not vouch for every entry of the list it sent: that
  // list is read to refuse whatever the walk says, so a LAN client that writes an internet address there shuts out only
  // itself. The address sign-in and the budgets use is still the listed proxy's last entry (forwarded.test.ts).
  const listed = trustedProxies('192.168.1.2/32')
  assertEquals(viaVite('192.168.1.2', '203.0.113.7,192.168.1.50', {}, listed), true, 'listed: what its client wrote is read to refuse')
  assertEquals(viaVite('192.168.1.2', '10.0.0.4,192.168.1.50', {}, listed), false, 'listed, for a LAN client')
  assertEquals(viaVite('192.168.1.2', '192.168.1.50,203.0.113.7', {}, listed), true, 'listed, for an internet client')
  // nginx on this machine that names its client in X-Real-IP alone passes on the X-Forwarded-For its client wrote. A
  // client that writes a listed address there must not turn the X-Real-IP check off, through Vite or straight to the API.
  assertEquals(viaVite('127.0.0.1', '192.168.1.50, 192.168.1.2', { 'x-real-ip': '203.0.113.7' }, listed), true, 'a forged listed hop')
  assertEquals(refuses('127.0.0.1', { 'x-forwarded-for': '192.168.1.50, 192.168.1.2,127.0.0.1', 'x-real-ip': '203.0.113.7' }, listed), true, 'straight to the API')
  assertEquals(refuses('192.168.1.2', { 'x-forwarded-for': '192.168.1.50', 'x-real-ip': '203.0.113.7' }, listed), true, 'X-Real-IP from a listed proxy')
  assertEquals(refuses('192.168.1.2', { 'x-forwarded-for': '192.168.1.50', 'x-real-ip': '192.168.1.50' }, listed), false)
  // A moved list is read to refuse through a listed proxy elsewhere too: the desktop app's phone server on a listed
  // machine moves its caller's list there (the next test).
  assertEquals(refuses('192.168.1.2', { 'x-forwarded-for': '192.168.1.50', [CALLER_FORWARDED_FOR]: '203.0.113.7' }, listed), true, 'through a listed proxy')
  assertEquals(refuses('192.168.1.2', { 'x-forwarded-for': '192.168.1.50', [CALLER_FORWARDED_FOR]: '10.0.0.4' }, listed), false)
  assertEquals(refuses('192.168.1.5', { [CALLER_FORWARDED_FOR]: '203.0.113.7' }), true, 'from a peer that is not trusted')
})

test('isFromInternet: the desktop app\'s phone server, behind a tunnel on its machine, cannot hide an internet client', () => {
  // The phone server writes X-Forwarded-For as the address that connected to it and moves the list its caller sent to
  // CALLER_FORWARDED_FOR. A tunnel on the desktop reaches it from loopback, or by the desktop's LAN address, so the
  // internet client the tunnel named is only in the moved list.
  // In front of Vite on the same machine, which moves the phone server's X-Forwarded-For to CALLER_FORWARDED_FOR in
  // turn and keeps the phone server's own CALLER_FORWARDED_FOR apart in RELAYED_FORWARDED_FOR.
  const phoneThenVite = (client: string) =>
    refuses('127.0.0.1', { 'x-forwarded-for': '127.0.0.1', [CALLER_FORWARDED_FOR]: '127.0.0.1', [RELAYED]: client })
  assertEquals(phoneThenVite('203.0.113.7'), true, 'a tunnel on the desktop, for an internet client')
  assertEquals(phoneThenVite('2001:db8::7'), true, 'the same, for an IPv6 client')
  assertEquals(phoneThenVite('127.0.0.1, 203.0.113.7'), true, 'an internet client that wrote 127.0.0.1, through a tunnel that appends')
  assertEquals(phoneThenVite('192.168.1.50'), false, 'the same tunnel, for a LAN visitor')
  assertEquals(refuses('127.0.0.1', { 'x-forwarded-for': '127.0.0.1', [CALLER_FORWARDED_FOR]: '127.0.0.1' }), false, 'the desktop itself')
  // A Scan server on another machine that lists the desktop's tailnet address in HUB_TRUSTED_PROXY_CIDRS, behind a proxy
  // on its own machine that appends. The walk believes the desktop and stops at the address that reached the phone server.
  const desktop = trustedProxies('100.101.102.103/32')
  const toListedServer = (reachedPhone: string, client: string) =>
    refuses('127.0.0.1', { 'x-forwarded-for': `${reachedPhone}, 100.101.102.103`, [CALLER_FORWARDED_FOR]: client }, desktop)
  assertEquals(toListedServer('127.0.0.1', '203.0.113.7'), true, 'a tunnel on the desktop, for an internet client')
  assertEquals(toListedServer('192.168.1.21', '203.0.113.7'), true, 'the same tunnel, reaching the phone server by the desktop\'s LAN address')
  assertEquals(toListedServer('127.0.0.1', '192.168.1.50'), false, 'the same tunnel, for a LAN visitor')
  assertEquals(refuses('127.0.0.1', { 'x-forwarded-for': '192.168.1.21, 100.101.102.103' }, desktop), false, 'a phone on the desktop\'s LAN')
  // The same desktop in front of Vite on the server's machine: Vite's caller is the listed desktop. The tunnel's client
  // is in the list Vite kept apart.
  const toListedVite = (client: string) =>
    refuses('127.0.0.1', { 'x-forwarded-for': '100.101.102.103', [CALLER_FORWARDED_FOR]: '127.0.0.1', [RELAYED]: client }, desktop)
  assertEquals(toListedVite('203.0.113.7'), true, 'through Vite on the server\'s machine')
  assertEquals(toListedVite('192.168.1.50'), false)
})

test('isFromInternet: every address forwarded.ts believed counts, so a listed proxy at an internet address is from the internet', () => {
  const listed = trustedProxies('198.51.100.2/32,192.168.1.2/32')
  // A proxy that passes on the client's own X-Forwarded-For unread: the client names this machine, or a LAN address.
  assertEquals(refuses('198.51.100.2', { 'x-forwarded-for': '127.0.0.1' }, listed), true)
  assertEquals(refuses('198.51.100.2', { 'x-forwarded-for': '192.168.1.50' }, listed), true)
  assertEquals(refuses('192.168.1.2', { 'x-forwarded-for': '192.168.1.50' }, listed), false, 'a listed proxy on the LAN, for a LAN client')
  // A Hub: Traefik and the Tailscale sidecar, listed at their bridge addresses, for a tailnet visitor. Nothing changes there.
  const hub = trustedProxies('172.18.0.2/32,172.18.0.3/32')
  assertEquals(refuses('172.18.0.2', { 'x-forwarded-for': '100.101.102.103, 172.18.0.3' }, hub), false)
  assertEquals(refuses('172.18.0.2', { 'x-forwarded-for': '203.0.113.7, 172.18.0.3' }, hub), true)
})

test('namesInternetClient: reads X-Forwarded-For, the moved lists and X-Real-IP back from the last entry and nothing else', () => {
  assertEquals(namesInternetClient(request()), false)
  assertEquals(namesInternetClient(request({ [CALLER_FORWARDED_FOR]: '10.0.0.1, 203.0.113.7' })), true, 'the list Vite\'s caller sent')
  assertEquals(namesInternetClient(request({ [RELAYED]: '10.0.0.1, 203.0.113.7' })), true, 'the moved list Vite\'s caller sent')
  assertEquals(namesInternetClient(request({ forwarded: 'for=203.0.113.7' })), false, 'RFC 7239 Forwarded is not read')
  const padded = [...Array.from({ length: 40 }, () => '10.0.0.1'), '203.0.113.7'].join(', ')
  assertEquals(namesInternetClient(request({ 'x-forwarded-for': padded })), true, 'the last entry, which the nearest proxy wrote, is always read')
})

test('refuseInternetRequests: 403 with the reason for the internet, the route for this machine and private networks', async () => {
  const app = new Hono()
  app.use('/scans', refuseInternetRequests((c) => untrusted(c.req.header('x-test-client') ?? 'unknown')))
  app.get('/scans', (c) => c.json([]))
  const from = (address: string, headers: Record<string, string> = {}) => app.request('/scans', { headers: { 'x-test-client': address, ...headers } })
  assertEquals((await from('100.101.102.103')).status, 200, 'a tailnet')
  assertEquals((await from('127.0.0.1')).status, 200, 'this machine')
  const refused = await from('198.51.100.4')
  assertEquals(refused.status, 403)
  assertEquals(await refused.json(), { error: PUBLIC_REFUSAL })
  assert(PUBLIC_REFUSAL.includes('PORTAL_OIDC_ENABLED'), 'says what to turn on')
  assertEquals((await app.request('/scans')).status, 403, 'an address that cannot be read is not private')
  assertEquals((await from('192.168.1.2', { 'x-forwarded-for': '203.0.113.7' })).status, 403, 'through a proxy of your own, from the internet')
  assertEquals((await from('192.168.1.2', { 'x-forwarded-for': '192.168.1.50' })).status, 200, 'through it, from the LAN')
})

test('the boot line says to list a proxy, and names the relay the gate cannot see through', () => {
  assert(PUBLIC_GATE_LINE.includes('HUB_TRUSTED_PROXY_CIDRS'), PUBLIC_GATE_LINE)
  assert(PUBLIC_GATE_LINE.includes('X-Forwarded-For'), PUBLIC_GATE_LINE)
  assert(PUBLIC_GATE_LINE.includes('look private'), PUBLIC_GATE_LINE)
})
