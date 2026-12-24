/**
 * The Host names the API answers to (server/host_check.ts, S-06 of the 2026-12-02 iOS review): what a Host header comes
 * to, which ones are answered, a Companion Hub's names and suffixes (HUB_GATEWAY_ALLOWED_HOSTS, or the entries every
 * Hub's list has on a Hub that writes none), and the middleware that answers the rest 421 and logs once for each how to
 * allow it. The running server, the WebSocket upgrade included, is in host_check_server.test.ts.
 *
 *   node --test tests/unit/server/host_check.test.ts
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import {
  HUB_ALLOWED_HOSTS_VARIABLE,
  HUB_APP_HOST_VARIABLES,
  HUB_FIXED_ALLOWED_HOSTS,
  hostAllowlist,
  hostGuard,
  hostOfHeader,
  hubAllowedHosts,
  hubAppNames,
  isAllowedHost,
  onCompanionHub,
  MAX_LOGGED_REFUSALS,
  MISDIRECTED_BODY,
  refusedHostLine,
} from '../../../server/host_check.ts'
import { Hono } from 'hono'
import { test } from 'node:test'

/** The configured names an install might have: its Tailscale name, an origin with a port, and a Hub's public URL. */
const LIST = hostAllowlist({
  names: ['Box.Tail-Net.ts.net', undefined, '', 'not a name'],
  urls: ['https://scan.example.com:8443', 'https://app.hub.example/', 'not a url', null],
})

test('a Host header comes to its host, lowercased, with no port or trailing dot, and an IPv6 address keeps its brackets', () => {
  assertEquals(hostOfHeader('Scan.Example.COM:8443'), 'scan.example.com')
  assertEquals(hostOfHeader('scan.example.com.'), 'scan.example.com')
  assertEquals(hostOfHeader(' 127.0.0.1:8000 '), '127.0.0.1')
  assertEquals(hostOfHeader('[::1]:8000'), '[::1]')
  assertEquals(hostOfHeader('[::FFFF:127.0.0.1]'), '[::ffff:127.0.0.1]')
  assertEquals(hostOfHeader('ci-web-xr-scan:8000'), 'ci-web-xr-scan')
  assertEquals(hostOfHeader('scan_box'), 'scan_box')
  assertEquals(hostOfHeader('xn--kche-0ra.example'), 'xn--kche-0ra.example')
  assertEquals(hostOfHeader(`${'a'.repeat(63)}.example`), `${'a'.repeat(63)}.example`, 'a label may have 63 characters')
  assertEquals(hostOfHeader(`${'a'.repeat(64)}.example`), null, 'and no more')
  assertEquals(hostOfHeader(Array(64).fill('abc').join('.')), null, 'nor a name more than 253')
  for (const bad of ['', ':8000', 'a b', 'evil.com:http', 'evil.com:123456', '[::1', '[::1]x', '[nope]', '-bad.example', 'bad-.example', 'a..b', 'evil.com/x', 'user@evil.com']) {
    assertEquals(hostOfHeader(bad), null, JSON.stringify(bad))
  }
})

test('the configured names are kept as hosts, and a value that is neither a name nor a URL is left out', () => {
  assertEquals([...LIST.names].sort(), ['app.hub.example', 'box.tail-net.ts.net', 'scan.example.com'])
  assertEquals([...LIST.suffixes], [], 'no suffix unless a Hub gives one')
  assertEquals(LIST.onHub, false)
})

test('answered: no Host, any IP address, localhost and *.localhost, a one-label name, and the configured names, on any port', () => {
  const answered = [
    undefined,
    '127.0.0.1:8000', '127.0.0.1', '[::1]:8000', '192.168.1.20:8000', '100.101.102.103', '0.0.0.0:8000',
    'localhost:5173', 'LOCALHOST', 'scan.localhost:8000',
    'ci-web-xr-scan:8000', 'scan-box',
    'box.tail-net.ts.net', 'BOX.TAIL-NET.TS.NET:443', 'box.tail-net.ts.net.:5173', 'scan.example.com', 'app.hub.example:80',
  ]
  for (const header of answered) assertEquals(isAllowedHost(header, LIST), true, String(header))
})

test('refused: any other dotted name, a name that only contains an allowed one, and a header that is not a host', () => {
  const refused = [
    'evil.example', 'evil.example:8000', '127.0.0.1.nip.io', 'localhost.evil.example', 'box.tail-net.ts.net.evil.example',
    'sub.box.tail-net.ts.net', 'scan.example.com.evil.example', 'example.com', '', 'a b', '[::1', 'evil.example:http',
  ]
  for (const header of refused) assertEquals(isAllowedHost(header, LIST), false, header)
  assertEquals(isAllowedHost('box.tail-net.ts.net', hostAllowlist({})), false, 'a name is answered only when configured')
})

test('the log line names the host, says how to allow it, and what else that setting moves', () => {
  const line = refusedHostLine('Evil.Example:8000')
  assertStringIncludes(line, 'Refused a request for "Evil.Example:8000" with 421: this server does not answer to evil.example.')
  assertStringIncludes(
    line,
    'set ALLOWED_ORIGIN_PREFIX to that name\'s origin, with the scheme and port its pages are served on ' +
      '(https://evil.example:<port> through Vite, http://evil.example:<port> where this server serves plain HTTP)',
  )
  assertStringIncludes(line, 'also moves the base of share links and of the default 4D callback there')
  assertStringIncludes(line, 'set FDANYONE_CALLBACK_BASE to the origin they are served on')
  assertStringIncludes(line, 'Already answered: IP addresses, localhost, one-label names, TAILSCALE_HOSTNAME and the host of APP_BASE_URL')
  assertStringIncludes(refusedHostLine('a b'), 'is not a host name')
  assert(refusedHostLine(`${'a'.repeat(5000)}.example`).length < 400, 'a long header is cut short')
})

test('the log line writes the C1 controls a Host header can carry as escapes, which JSON quoting leaves', () => {
  const line = refusedHostLine('evil\u009b2J.example')
  assertStringIncludes(line, 'its Host header, "evil\\u009b2J.example", is not a host name')
  assertEquals(line.includes('\u009b'), false, 'no raw CSI')
})

test('on a Hub the log line names the Hub\'s names and its list, and does not send the operator to a setting the Hub writes', () => {
  const line = refusedHostLine('hub.fritz.box:18878', true)
  assertStringIncludes(line, 'Refused a request for "hub.fritz.box:18878" with 421: this server does not answer to hub.fritz.box.')
  for (const name of ['APP_LOCAL_DOMAIN', 'APP_DOMAIN', 'APP_BASE_HOST', 'APP_BASE_URL', HUB_ALLOWED_HOSTS_VARIABLE, 'v0.3.17']) {
    assertStringIncludes(line, name)
  }
  assertStringIncludes(line, 'A Hub that writes no such list gets host.docker.internal and every name under .ts.net, .local, .lan, .home, .home.arpa and .internal.')
  assertStringIncludes(line, 'Open the app by the Hub\'s address or one of those names (docs/operations/COMPANION_HUB.md).')
  assertEquals(line.includes('ALLOWED_ORIGIN_PREFIX'), false, 'Scan\'s install form has no field for it')
  assertStringIncludes(refusedHostLine('a b', true), 'is not a host name')
})

test('the Hub variables read for the app\'s own names are CI-Hub\'s OWN_HOST_VARIABLES', () => {
  assertEquals([...HUB_APP_HOST_VARIABLES], ['APP_LOCAL_DOMAIN', 'APP_DOMAIN', 'APP_BASE_HOST'])
  const list = hostAllowlist({
    names: HUB_APP_HOST_VARIABLES.map((name) => ({
      APP_LOCAL_DOMAIN: 'ci-web-xr-scan-bdc.ci.lan',
      APP_DOMAIN: '192.168.1.20:8000',
      APP_BASE_HOST: 'scan.example.com',
    })[name]),
  })
  assertEquals([...list.names].sort(), ['192.168.1.20', 'ci-web-xr-scan-bdc.ci.lan', 'scan.example.com'])
  assertEquals(isAllowedHost('ci-web-xr-scan-bdc.ci.lan:8000', list), true, 'the Traefik and tunnel name, with a port')
  assertEquals(isAllowedHost('ci-web-xr-scan-other.ci.lan', list), false, 'another app\'s name, which these names do not cover')
})

/** HUB_GATEWAY_ALLOWED_HOSTS as Hub v0.3.17 writes it for Scan on Private VPN, with the port on 127.0.0.1 only. */
const PRIVATE_VPN_LIST = 'ci-web-xr-scan.bdc,host.docker.internal,.ts.net'

test('a Hub\'s list: a name is answered as it is, an entry after a dot answers every name under it, and look-alikes are refused', () => {
  const list = hostAllowlist({
    names: ['192.168.1.20:18878'],
    hubHosts: hubAllowedHosts({ APP_DOMAIN: '192.168.1.20:18878', [HUB_ALLOWED_HOSTS_VARIABLE]: PRIVATE_VPN_LIST }),
  })
  assertEquals([...list.names].sort(), ['192.168.1.20', 'ci-web-xr-scan.bdc', 'host.docker.internal'])
  assertEquals([...list.suffixes], ['.ts.net'])
  assertEquals(list.onHub, true)
  const answered = [
    'hub.tail1234.ts.net:18878', 'HUB.TAIL1234.TS.NET', 'hub.tail1234.ts.net.:443', 'svc-scan.tail1234.ts.net',
    'host.docker.internal:18878', 'ci-web-xr-scan.bdc', 'ci-web-xr-scan.bdc:80', '192.168.1.20:18878',
  ]
  for (const header of answered) assertEquals(isAllowedHost(header, list), true, header)
  const refused = [
    'ts.net', 'evilts.net', 'ts.net.evil.example', 'hub.tail1234.ts.net.evil.example', 'evil.example:18878',
    'sub.host.docker.internal', 'docker.internal', 'ci-web-xr-scan.bdc.evil.example',
    // The Hub adds the LAN suffixes only when the app's port is open on the network, and here it is not.
    'hub.local:18878', 'hub.lan',
  ]
  for (const header of refused) assertEquals(isAllowedHost(header, list), false, header)
})

test('a Hub\'s list with the port open on the network answers the LAN names', () => {
  const written = `${PRIVATE_VPN_LIST},.local,.lan,.home,.home.arpa,.internal`
  const list = hostAllowlist({ hubHosts: hubAllowedHosts({ [HUB_ALLOWED_HOSTS_VARIABLE]: written }) })
  for (const header of ['hub.local:18878', 'hub.lan', 'box.home', 'box.home.arpa', 'box.internal:18878']) {
    assertEquals(isAllowedHost(header, list), true, header)
  }
  for (const header of ['evil.local.example', 'home.arpa.evil.example', 'lan.example', 'evil.example']) {
    assertEquals(isAllowedHost(header, list), false, header)
  }
})

test('which entries the app takes: the Hub\'s list when it wrote one, the fixed entries on a Hub that wrote none, and nothing off a Hub', () => {
  assertEquals(
    hubAllowedHosts({ [HUB_ALLOWED_HOSTS_VARIABLE]: ' ci-web-xr-scan.bdc , ,host.docker.internal,.ts.net,', APP_LOCAL_DOMAIN: 'x.ci.lan' }),
    ['ci-web-xr-scan.bdc', 'host.docker.internal', '.ts.net'],
    'the list as written, its blanks dropped, and nothing added',
  )
  for (const name of HUB_APP_HOST_VARIABLES) {
    assertEquals(hubAllowedHosts({ [name]: 'ci-web-xr-scan-bdc.ci.lan' }), [...HUB_FIXED_ALLOWED_HOSTS], `on a Hub that writes no list (${name})`)
  }
  assertEquals(hubAllowedHosts({ [HUB_ALLOWED_HOSTS_VARIABLE]: ' , ', APP_DOMAIN: '192.168.1.20:18878' }), [...HUB_FIXED_ALLOWED_HOSTS], 'a blank list is none')
  assertEquals(hubAllowedHosts({}), [], 'off a Hub')
  assertEquals(hubAllowedHosts({ [HUB_ALLOWED_HOSTS_VARIABLE]: '', APP_BASE_HOST: '  ', TAILSCALE_HOSTNAME: 'box.tail-net.ts.net' }), [])
  // Unset off a Hub, the allowlist is what it was before the Hub's list was read: no suffix, and a tailnet name that
  // is not TAILSCALE_HOSTNAME is refused.
  const unset = hostAllowlist({ names: ['box.tail-net.ts.net'], hubHosts: hubAllowedHosts({}) })
  assertEquals([...unset.suffixes], [])
  assertEquals(unset.onHub, false)
  assertEquals(isAllowedHost('box.tail-net.ts.net', unset), true)
  for (const header of ['hub.tail1234.ts.net:18878', 'host.docker.internal:18878', 'hub.local:18878']) {
    assertEquals(isAllowedHost(header, unset), false, header)
  }
})

test('on a Hub: one of the app\'s own names is set, each name once as the Hub wrote it; a blank value is no Hub', () => {
  assertEquals(onCompanionHub({}), false)
  assertEquals(onCompanionHub({ APP_LOCAL_DOMAIN: ' ', TAILSCALE_HOSTNAME: 'box.example.ts.net', [HUB_ALLOWED_HOSTS_VARIABLE]: '' }), false)
  for (const name of HUB_APP_HOST_VARIABLES) assertEquals(onCompanionHub({ [name]: 'ci-web-xr-scan.ci.lan' }), true, name)
  assertEquals(hubAppNames({ APP_LOCAL_DOMAIN: 'ci-web-xr-scan.ci.lan', APP_DOMAIN: '192.168.1.20:18878', APP_BASE_HOST: ' ci-web-xr-scan.ci.lan ' }),
    ['ci-web-xr-scan.ci.lan', '192.168.1.20:18878'])
  assertEquals(hubAppNames({ TAILSCALE_HOSTNAME: 'box.example.ts.net' }), [])
})

test('the fixed entries, answered on a Hub that writes no list, are CI-Hub\'s DOCKER_HOST_ALIAS, TAILNET_HOST_SUFFIX and LAN_HOST_SUFFIXES', () => {
  // CI-Hub packages/backend/src/modules/apps/gateway-allowed-hosts.ts and packages/common/src/schemas/gateway-host-names.ts.
  assertEquals([...HUB_FIXED_ALLOWED_HOSTS], ['host.docker.internal', '.ts.net', '.local', '.lan', '.home', '.home.arpa', '.internal'])
  assertEquals(HUB_ALLOWED_HOSTS_VARIABLE, 'HUB_GATEWAY_ALLOWED_HOSTS')
  const list = hostAllowlist({ hubHosts: hubAllowedHosts({ APP_LOCAL_DOMAIN: 'ci-web-xr-scan-bdc.ci.lan' }) })
  for (const header of ['hub.tail1234.ts.net:18878', 'host.docker.internal:18878', 'hub.local:18878', 'router-name.lan', 'hub.home.arpa']) {
    assertEquals(isAllowedHost(header, list), true, header)
  }
  for (const header of ['hub.fritz.box:18878', 'evil.example', 'ts.net', 'evilts.net']) {
    assertEquals(isAllowedHost(header, list), false, header)
  }
})

test('a Hub entry that is neither a host name nor one after a dot is left out', () => {
  const list = hostAllowlist({
    hubHosts: [' .TS.NET ', 'Kyle-PC.Fritz.Box', '.fritz.box.', 'http://x.example', '..lan', '.', '', 'a b', '*.example.com', '.-bad.example', '.a b'],
  })
  assertEquals([...list.names].sort(), ['kyle-pc.fritz.box'])
  assertEquals([...list.suffixes].sort(), ['.fritz.box', '.ts.net'])
  assertEquals(isAllowedHost('x.example', list), false)
  assertEquals(isAllowedHost('anything.fritz.box', list), true)
})

/** An app with the guard in front of one route, which counts the requests that reach it. */
function guarded() {
  const lines: string[] = []
  let reached = 0
  const app = new Hono()
  app.use(hostGuard(LIST, (line) => lines.push(line)))
  app.post('/worlds', (c) => {
    reached += 1
    return c.json({ ok: true })
  })
  const send = (host: string) => app.request('/worlds', { method: 'POST', headers: { Host: host } })
  return { send, lines, reached: () => reached }
}

test('the guard answers a refused name 421 before any route runs, and passes an answered one on', async () => {
  const app = guarded()
  const refused = await app.send('evil.example:8000')
  assertEquals(refused.status, 421)
  assertEquals(await refused.json(), MISDIRECTED_BODY)
  assertEquals(app.reached(), 0)
  const answered = await app.send('127.0.0.1:8000')
  assertEquals(answered.status, 200)
  assertEquals(app.reached(), 1)
})

test('the guard on a Hub logs the Hub\'s wording', async () => {
  const lines: string[] = []
  const app = new Hono()
  app.use(hostGuard(hostAllowlist({ hubHosts: [...HUB_FIXED_ALLOWED_HOSTS] }), (line) => lines.push(line)))
  app.get('/health', (c) => c.json({ ok: true }))
  assertEquals((await app.request('/health', { headers: { Host: 'hub.tail1234.ts.net:18878' } })).status, 200)
  assertEquals((await app.request('/health', { headers: { Host: 'hub.fritz.box:18878' } })).status, 421)
  assertEquals(lines.length, 1)
  assertStringIncludes(lines[0] ?? '', HUB_ALLOWED_HOSTS_VARIABLE)
  assertEquals(lines[0]?.includes('ALLOWED_ORIGIN_PREFIX'), false)
})

test('the guard logs each refused name once, whatever its case, and stops logging new names after MAX_LOGGED_REFUSALS', async () => {
  const app = guarded()
  await app.send('evil.example')
  await app.send('EVIL.example')
  await app.send('other.example')
  assertEquals(app.lines.length, 2)
  assertStringIncludes(app.lines[0] ?? '', 'evil.example')
  for (let n = 0; n < MAX_LOGGED_REFUSALS + 20; n++) assertEquals((await app.send(`name-${n}.example`)).status, 421)
  assertEquals(app.lines.length, MAX_LOGGED_REFUSALS)
})
