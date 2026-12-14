/**
 * The live preview's ICE servers (src/rtc/ice-servers.ts): none, unless the build names them.
 *
 * Both peer connections of the preview, the phone's (src/rtc/broadcaster.ts) and the editor's (src/viewer/livefeed.ts),
 * used to be made with two public STUN servers written into the code. A STUN server is told the public address of
 * whoever asks, so every preview contacted a third party the operator never chose. These tests hold the code to the
 * rule that replaced it:
 *
 *  - the default is an empty list, and an unset, empty or blank setting says nothing;
 *  - VITE_WEBRTC_ICE_SERVERS names servers: a JSON array of RTCIceServer objects whose addresses start with stun:, stuns:,
 *    turn: or turns:, with a username and a credential on the TURN ones and on no other. A valid setting is used as
 *    written; an invalid one gives the empty list, whole, and says why, and no reason repeats a credential;
 *  - a non-empty list says once, at the first use, which hosts it will contact;
 *  - every RTCPeerConnection in the app is made with the module's configuration, and no file in the tree names a public
 *    STUN or TURN host.
 *
 * The sweeps are read from the files themselves (the ones git lists, this file among them) and the host names they look
 * for are built from labels below, so that no line of this file holds one. The control tests plant each kind of match in
 * a string and hold the sweeps to finding it, so a sweep that stopped looking cannot pass.
 *
 * What runs for real: the module. How a browser connects with an empty list is the browser's own behaviour, and that two
 * devices on different networks cannot, in general, connect without a server is how ICE works: docs/operations/PRIVACY.md
 * says so, and claims no run on devices.
 *
 * Runs with `npm run test:wave` (the wp- prefix), or alone:
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/wp-ice-servers.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import {
  ICE_SERVERS_VARIABLE,
  createPeerConnectionConfig,
  iceServerHosts,
  parseIceServers,
  peerConnectionConfig,
} from '../../../src/rtc/ice-servers.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** A stand-in for the console that keeps what it was told. */
function recorder() {
  const calls: Array<{ level: 'info' | 'warn'; text: string }> = []
  return {
    calls,
    info: (text: string) => { calls.push({ level: 'info', text }) },
    warn: (text: string) => { calls.push({ level: 'warn', text }) },
  }
}

const setting = (servers: unknown) => JSON.stringify(servers)

// ── The default ──────────────────────────────────────────────────────────────

test('the default is no ICE servers: an unset, empty or blank setting gives an empty list and says nothing', () => {
  for (const raw of [undefined, null, '', ' ', '\n\t ']) {
    assert.deepEqual(parseIceServers(raw), { servers: [], problems: [] }, JSON.stringify(raw))
  }
  const log = recorder()
  const config = createPeerConnectionConfig(undefined, log)
  for (let use = 0; use < 3; use++) assert.deepEqual(config(), { iceServers: [] })
  assert.deepEqual(log.calls, [], 'the default is not worth a line in the console')
})

test('the configuration of this build is the default: outside Vite there is no import.meta.env, so no servers', () => {
  assert.equal(ICE_SERVERS_VARIABLE, 'VITE_WEBRTC_ICE_SERVERS')
  assert.deepEqual(peerConnectionConfig(), { iceServers: [] })
})

test('an explicit empty list is accepted and is the same as none', () => {
  assert.deepEqual(parseIceServers('[]'), { servers: [], problems: [] })
})

test('the default result is new each time: nothing a caller does to one shows in the next', () => {
  const first = parseIceServers(undefined)
  first.servers.push({ urls: 'stun:stun.example.org' })
  first.problems.push('left behind')
  assert.deepEqual(parseIceServers(undefined), { servers: [], problems: [] })
  assert.deepEqual(parseIceServers(''), { servers: [], problems: [] })
})

// ── A valid setting is used as written ───────────────────────────────────────

const VALID: Array<[string, unknown[]]> = [
  ['a STUN server', [{ urls: 'stun:stun.example.org:3478' }]],
  ['a STUN server with no port', [{ urls: 'stun:stun.example.org' }]],
  ['a STUN server over TLS', [{ urls: 'stuns:stun.example.org:5349' }]],
  ['several addresses of one server', [{ urls: ['stun:stun.example.org:3478', 'stuns:stun.example.org:5349'] }]],
  ['a TURN server with its credentials and a transport', [{ urls: 'turn:turn.example.org:3478?transport=udp', username: 'user', credential: 'pass' }]],
  ['a TURN server over TLS and TCP', [{ urls: ['turns:turn.example.org:5349?transport=tcp'], username: 'user', credential: 'pass' }]],
  ['a name on the local network', [{ urls: 'stun:coturn:3478' }]],
  ['an IPv4 address', [{ urls: 'stun:100.64.0.7:3478' }]],
  ['an IPv6 address', [{ urls: 'stun:[fd7a:115c:a1e0::1]:3478' }]],
  ['a STUN and a TURN server, in the order written', [
    { urls: 'stun:stun.example.org:3478' },
    { urls: 'turn:turn.example.org:3478', username: 'u', credential: 'c' },
  ]],
]

for (const [name, servers] of VALID) {
  test(`a valid setting is used as written: ${name}`, () => {
    const parsed = parseIceServers(setting(servers))
    assert.deepEqual(parsed.problems, [])
    assert.deepEqual(parsed.servers, servers)
    assert.deepEqual(createPeerConnectionConfig(setting(servers), recorder())(), { iceServers: servers })
  })
}

test('a scheme is read without regard to case, as RFC 3986 reads it, and a browser is handed it in lower case', () => {
  const parsed = parseIceServers(setting([
    { urls: 'STUN:stun.example.org:3478' },
    { urls: ['Turns:turn.example.org:5349?transport=tcp', 'TURN:turn.example.org'], username: 'u', credential: 'c' },
  ]))
  assert.deepEqual(parsed.problems, [])
  assert.deepEqual(parsed.servers, [
    { urls: 'stun:stun.example.org:3478' },
    { urls: ['turns:turn.example.org:5349?transport=tcp', 'turn:turn.example.org'], username: 'u', credential: 'c' },
  ])
  assert.deepEqual(iceServerHosts(parsed.servers), ['stun.example.org:3478 (STUN)', 'turn.example.org:5349 (TURN over TLS)', 'turn.example.org (TURN)'])
  // The rules for credentials hold in any case.
  assert.match(parseIceServers(setting([{ urls: 'TURN:turn.example.org' }])).problems.join(' | '), /needs both a username and a credential/)
  assert.match(parseIceServers(setting([{ urls: 'Stuns:stun.example.org', username: 'u', credential: 'c' }])).problems.join(' | '), /only turn: and turns: servers take/)
})

test('a setting may have blank space around it, and the servers come back in a new list each time', () => {
  const raw = `\n  ${setting([{ urls: ['stun:stun.example.org:3478'] }])}  \n`
  const config = createPeerConnectionConfig(raw, recorder())
  const first = config()
  ;(first.iceServers![0]!.urls as string[]).push('stun:other.example.org')
  first.iceServers!.push({ urls: 'stun:another.example.org' })
  assert.deepEqual(config(), { iceServers: [{ urls: ['stun:stun.example.org:3478'] }] }, 'a caller that changes its copy changes nothing')
})

// ── An invalid setting is refused whole, with the reason ─────────────────────

const SECRET = 'SECRET-credential-7f3a'

const INVALID: Array<[string, string, RegExp]> = [
  ['text that is not JSON', 'stun.example.org', /not valid JSON/],
  ['JSON that stops short', '[{"urls": "stun:stun.example.org:3478"', /not valid JSON/],
  ['single quotes in place of double', "[{'urls': 'stun:stun.example.org'}]", /not valid JSON/],
  ['an object in place of a list', setting({ urls: 'stun:stun.example.org:3478' }), /JSON array/],
  ['a string in place of a list', setting('stun:stun.example.org:3478'), /JSON array/],
  ['a number', '42', /JSON array/],
  ['null', 'null', /JSON array/],
  ['plain strings in the list', setting(['stun:stun.example.org:3478']), /entry 1 is not an object/],
  ['null in the list', setting([null]), /entry 1 is not an object/],
  ['a list in the list', setting([[]]), /entry 1 is not an object/],
  ['an entry with no urls', setting([{}]), /entry 1 has no urls/],
  ['the old singular name', setting([{ url: 'stun:stun.example.org:3478' }]), /entry 1 has "url".*entry 1 has no urls/],
  ['an empty list of urls', setting([{ urls: [] }]), /entry 1 has no urls/],
  ['a number for urls', setting([{ urls: 7 }]), /entry 1 has no urls/],
  ['a number in the urls', setting([{ urls: [7] }]), /entry 1, url 1 is not a string/],
  ['an address that is not an ICE address', setting([{ urls: 'https://stun.example.org' }]), /entry 1, url 1 does not start with stun:, stuns:, turn: or turns:/],
  ['a space before the scheme', setting([{ urls: ' stun:stun.example.org' }]), /does not start with/],
  ['a host with no scheme', setting([{ urls: 'stun.example.org:3478' }]), /does not start with/],
  ['two slashes after the scheme', setting([{ urls: 'stun://stun.example.org:3478' }]), /no \/\/, space, user name or password/],
  ['a user name and password in the address', setting([{ urls: `turn:user:${SECRET}@turn.example.org:3478` }]), /no \/\/, space, user name or password/],
  ['a space in the address', setting([{ urls: 'stun:stun.example.org :3478' }]), /no \/\/, space, user name or password/],
  ['no host', setting([{ urls: 'stun:' }]), /no usable host/],
  ['a port and no host', setting([{ urls: 'stun::3478' }]), /no usable host/],
  ['a host that starts with a dot', setting([{ urls: 'stun:.example.org' }]), /no usable host/],
  ['port 0', setting([{ urls: 'stun:stun.example.org:0' }]), /port outside 1 to 65535/],
  ['port 65536', setting([{ urls: 'stun:stun.example.org:65536' }]), /port outside 1 to 65535/],
  ['a port that is not a number', setting([{ urls: 'stun:stun.example.org:abc' }]), /no usable host/],
  ['a query on a STUN address', setting([{ urls: 'stun:stun.example.org:3478?transport=udp' }]), /only turn: and turns: addresses take/],
  ['a transport that is not udp or tcp', setting([{ urls: 'turn:turn.example.org?transport=sctp', username: 'u', credential: 'c' }]), /query other than/],
  ['another query on a TURN address', setting([{ urls: 'turn:turn.example.org?x=1', username: 'u', credential: 'c' }]), /query other than/],
  ['credentials on a STUN server', setting([{ urls: 'stun:stun.example.org', username: 'u', credential: 'c' }]), /only turn: and turns: servers take/],
  ['a username on a STUN server', setting([{ urls: 'stuns:stun.example.org', username: 'u' }]), /only turn: and turns: servers take/],
  ['a TURN server with no credentials', setting([{ urls: 'turn:turn.example.org' }]), /needs both a username and a credential/],
  ['a TURN server with a username only', setting([{ urls: 'turn:turn.example.org', username: 'u' }]), /needs both a username and a credential/],
  ['a TURN server with a credential only', setting([{ urls: 'turns:turn.example.org', credential: SECRET }]), /needs both a username and a credential/],
  ['a TURN server with an empty username', setting([{ urls: 'turn:turn.example.org', username: '', credential: SECRET }]), /needs both a username and a credential/],
  ['a TURN server whose credential is a number', setting([{ urls: 'turn:turn.example.org', username: 'u', credential: 12345 }]), /needs both a username and a credential/],
  ['a STUN address beside a TURN one, with no credentials', setting([{ urls: ['stun:stun.example.org', 'turn:turn.example.org'] }]), /needs both a username and a credential/],
  ['a field an ICE server does not have', setting([{ urls: 'stun:stun.example.org', credentialType: 'password' }]), /has "credentialType"/],
]

for (const [name, raw, reason] of INVALID) {
  test(`an invalid setting gives no servers and says why: ${name}`, () => {
    const parsed = parseIceServers(raw)
    assert.deepEqual(parsed.servers, [], 'the whole setting is refused')
    assert.ok(parsed.problems.length > 0, 'it says why')
    assert.match(parsed.problems.join(' | '), reason)
    for (const problem of parsed.problems) assert.ok(!problem.includes(SECRET), 'no reason repeats a credential or a password')
  })
}

test('an invalid entry refuses the valid ones beside it: a list half applied would contact hosts nobody meant to', () => {
  const parsed = parseIceServers(setting([
    { urls: 'stun:stun.example.org:3478' },
    { urls: 'http://turn.example.org', username: 'u', credential: 'c' },
    { urls: 'stun:other.example.org' },
  ]))
  assert.deepEqual(parsed.servers, [])
  assert.equal(parsed.problems.length, 1)
  assert.match(parsed.problems[0]!, /^entry 2, url 1 does not start with/)
})

test('every reason is given, each naming its entry, so one pass through the setting fixes it', () => {
  const parsed = parseIceServers(setting([
    { urls: 'stun://a.example.org' },
    { urls: 'stun:b.example.org', username: 'u' },
    { urls: 'turn:c.example.org' },
  ]))
  assert.equal(parsed.problems.length, 3)
  assert.match(parsed.problems[0]!, /^entry 1/)
  assert.match(parsed.problems[1]!, /^entry 2/)
  assert.match(parsed.problems[2]!, /^entry 3/)
})

test('an entry whose urls are wrong is not also told its credentials are', () => {
  const parsed = parseIceServers(setting([{ url: 'turn:turn.example.org', username: 'u', credential: 'c' }]))
  assert.equal(parsed.problems.length, 2, parsed.problems.join(' | '))
  assert.ok(parsed.problems.every((problem) => !/only turn: and turns:/.test(problem)))
})

test('no reason repeats part of the setting, which may hold a credential: not for text that is not JSON either', () => {
  const broken = `[{"urls": "turn:turn.example.org", "username": "u", "credential": "${SECRET}"`
  const parsed = parseIceServers(broken)
  assert.equal(parsed.servers.length, 0)
  assert.ok(!parsed.problems.join(' ').includes(SECRET))
  assert.ok(!parsed.problems.join(' ').includes('turn.example.org'))
  const crossed = parseIceServers(setting([{ urls: 'http://x.example.org', username: 'u', credential: SECRET }, 7]))
  assert.ok(!crossed.problems.join(' ').includes(SECRET))
  assert.ok(!crossed.problems.join(' ').includes('x.example.org'), 'nor does one repeat an address')
})

// ── Which hosts, and when it says so ─────────────────────────────────────────

test('iceServerHosts gives each host once with its port and kind, and nothing else of an address or a credential', () => {
  const servers = [
    { urls: 'stun:a.example.org:3478' },
    { urls: ['stun:a.example.org:3478', 'stuns:a.example.org:5349'] },
    { urls: 'turn:b.example.org:3478?transport=udp', username: 'someone', credential: SECRET },
    { urls: 'turns:b.example.org?transport=tcp', username: 'someone', credential: SECRET },
    { urls: 'stun:[fd7a:115c::1]:3478' },
  ]
  assert.deepEqual(iceServerHosts(servers), [
    'a.example.org:3478 (STUN)',
    'a.example.org:5349 (STUN over TLS)',
    'b.example.org:3478 (TURN)',
    'b.example.org (TURN over TLS)',
    '[fd7a:115c::1]:3478 (STUN)',
  ])
  const said = iceServerHosts(servers).join(' ')
  assert.ok(!said.includes(SECRET) && !said.includes('someone') && !said.includes('transport'))
})

test('a non-empty list says once, at the first use and not before, which hosts it will contact', () => {
  const log = recorder()
  const config = createPeerConnectionConfig(setting([
    { urls: 'stun:stun.example.org:3478' },
    { urls: 'turn:turn.example.org:5349', username: 'someone', credential: SECRET },
  ]), log)
  assert.deepEqual(log.calls, [], 'setting the build up is not the point of use')
  for (let use = 0; use < 4; use++) config()
  assert.equal(log.calls.length, 1, 'once, however many peer connections are made')
  const [said] = log.calls
  assert.equal(said!.level, 'info')
  assert.match(said!.text, /VITE_WEBRTC_ICE_SERVERS names ICE servers/)
  assert.match(said!.text, /stun\.example\.org:3478 \(STUN\), turn\.example\.org:5349 \(TURN\)/)
  assert.ok(!said!.text.includes(SECRET) && !said!.text.includes('someone'), 'a credential is never logged')
})

test('a refused setting warns once, with every reason, and the preview goes on with no servers', () => {
  const log = recorder()
  const config = createPeerConnectionConfig(setting([{ urls: 'http://x.example.org' }, { urls: 'turn:t.example.org' }]), log)
  for (let use = 0; use < 3; use++) assert.deepEqual(config(), { iceServers: [] })
  assert.equal(log.calls.length, 1)
  assert.equal(log.calls[0]!.level, 'warn')
  assert.match(log.calls[0]!.text, /VITE_WEBRTC_ICE_SERVERS is not used, so the live preview uses no ICE servers/)
  assert.match(log.calls[0]!.text, /entry 1, url 1 does not start with.*entry 2 is a TURN server/)
})

// ── The source ───────────────────────────────────────────────────────────────

/** The text files, as paths from the repo root, that the sweeps read: what git lists, tracked or not yet, under a megabyte. */
function sweptFiles(): string[] {
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  }).split('\0')
  const text = /(\.(md|ts|tsx|mjs|cjs|js|json|html|xml|ya?ml|toml|swift|java|kt|gradle|plist|txt|strings|sh|py|cs|example)|Dockerfile)$/
  return [...new Set(listed)].filter((path) => {
    if (!path || !text.test(path)) return false
    const stat = lstatSync(join(ROOT, path), { throwIfNoEntry: false })
    // The vendored engine bundles are the only text files over a megabyte: they are not this repository's source.
    return stat !== undefined && stat.isFile() && stat.size <= 1_000_000
  })
}

/** Where a file is shipped source and not a test: the sites that make peer connections are looked for here. */
const isShippedSource = (path: string) => /\.(ts|tsx|mjs|cjs|js|html|swift|java|kt|cs)$/.test(path) && !path.startsWith('tests/') && !path.endsWith('.test.ts')

/** The public STUN and TURN hosts that tutorials copy, each as its labels so that no line here holds one whole. */
const PUBLIC_HOSTS = [
  ['stun', 'l', 'google', 'com'],
  ['stun1', 'l', 'google', 'com'],
  ['stun2', 'l', 'google', 'com'],
  ['stun3', 'l', 'google', 'com'],
  ['stun4', 'l', 'google', 'com'],
  ['stun', 'cloudflare', 'com'],
  ['turn', 'cloudflare', 'com'],
  ['stun', 'services', 'mozilla', 'com'],
  ['stun', 'stunprotocol', 'org'],
  ['global', 'stun', 'twilio', 'com'],
  ['stun', 'nextcloud', 'com'],
  ['stun', 'sipgate', 'net'],
  ['stun', 'ekiga', 'net'],
  ['openrelay', 'metered', 'ca'],
].map((labels) => labels.join('.'))

/** Which of the named public hosts a text holds, in any case. */
const namedPublicHosts = (text: string) => PUBLIC_HOSTS.filter((host) => text.toLowerCase().includes(host))

/** An ICE address in quotes, as code, JSON and a doc's code span write one: its scheme, and the text after it up to the next break. */
const ICE_ADDRESS = /(?<=['"`])(stuns?|turns?):((?:\[[^\]\s'"`]*\])?[^'"`\s,;)\]}]*)/gi

/** The host of what follows an address's scheme: no `//`, no user name, no query, no port. */
function hostOf(afterScheme: string): string {
  const withoutQuery = afterScheme.replace(/^\/\//, '').split('?')[0]!
  const withoutUser = withoutQuery.slice(withoutQuery.lastIndexOf('@') + 1)
  const bracketed = /^(\[[^\]]*\])/.exec(withoutUser)
  return bracketed ? bracketed[1]! : withoutUser.split(':')[0]!
}

/** Whether a host is one anybody can reach, which no file of this repository may name: it is not on this machine's or a private network, nor a name set aside for examples. */
function isPublicHost(host: string): boolean {
  if (host === '') return false
  const v6 = /^\[(.*)\]$/.exec(host)
  if (v6) return !/^(::1$|f[cd][0-9a-f]{2}:|fe80:)/i.test(v6[1]!)
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host)
  if (v4) {
    const a = Number(v4[1])
    const b = Number(v4[2])
    return !(a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254))
  }
  if (!host.includes('.')) return false // one label: a placeholder, or a name on the local network
  return !/(^|\.)(example(\.(org|com|net))?|localhost|local|lan|internal|home\.arpa|test|invalid)$/i.test(host)
}

/** The public hosts that ICE addresses in a text name. */
function publicIceHosts(text: string): string[] {
  return [...text.matchAll(ICE_ADDRESS)].map((found) => hostOf(found[2]!).toLowerCase()).filter(isPublicHost)
}

test('source shape: no file names a public STUN or TURN host, as the two public ones this code used to be built with', () => {
  const files = sweptFiles()
  assert.ok(files.length > 1500, `the sweep reads the repository: ${files.length} files`)
  const found: string[] = []
  for (const path of files) {
    const text = read(path)
    for (const host of namedPublicHosts(text)) found.push(`${path} names ${host}`)
    for (const host of publicIceHosts(text)) found.push(`${path} has an ICE address on ${host}`)
  }
  // Plain asserts with short messages: a failing match must not print a whole file into a public CI log.
  assert.deepEqual(found, [], 'a STUN or TURN host is named by the build (VITE_WEBRTC_ICE_SERVERS), never by the source')
})

test('source shape: the sweep reads this file and the module too, and so cannot pass by skipping the files it is about', () => {
  const files = sweptFiles()
  for (const path of ['tests/unit/node/wp-ice-servers.test.ts', 'src/rtc/ice-servers.ts', 'src/rtc/broadcaster.ts', 'src/viewer/livefeed.ts', '.env.example', 'docs/operations/PRIVACY.md']) {
    assert.ok(files.includes(path), `${path} is swept`)
  }
})

test('the sweeps find what they are for: each public host, each scheme, a user name in the address, and not an example or a private host', () => {
  for (const host of PUBLIC_HOSTS) {
    assert.deepEqual(namedPublicHosts(`{ host: '${host}', port: 19302 }`), [host], `${host} is found without a scheme`)
  }
  assert.deepEqual(namedPublicHosts('{ host: "stun.example.org" }'), [])
  // Planted addresses are written out from their parts: a quoted one in this file would be found by the sweep above.
  const address = (scheme: string, host: string, rest = '') => [scheme, host].join(':') + rest
  const hit = (planted: string) => publicIceHosts(`const servers = [{ urls: '${planted}' }]`)
  const google = PUBLIC_HOSTS[0]!
  assert.deepEqual(hit(address('stun', google, ':19302')), [google])
  assert.deepEqual(hit(address('stuns', google)), [google])
  assert.deepEqual(hit(address('turn', google, ':3478?transport=udp')), [google])
  assert.deepEqual(hit(address('turns', `turn.${google}`)), [`turn.${google}`])
  assert.deepEqual(hit(address('turn', `user:pass@${google}`, ':3478')), [google], 'a user name in the address does not hide the host')
  assert.deepEqual(hit(address('stun', '8.8.8.8', ':3478')), ['8.8.8.8'])
  assert.deepEqual(hit(address('stun', '[2001:db8::1]', ':3478')), ['[2001:db8::1]'])
  assert.deepEqual(hit(address('STUN', google.toUpperCase(), ':19302')), [google], 'capitals do not hide it')
  assert.deepEqual(namedPublicHosts(`{ host: '${google.toUpperCase()}' }`), [google], 'nor the name alone')
  assert.deepEqual(publicIceHosts(`urls: "${address('stun', google, ':19302')}"`), [google], 'double quotes')
  assert.deepEqual(publicIceHosts(`{"urls":"${address('stun', google)}"}`), [google], 'JSON')
  assert.deepEqual(publicIceHosts('use `' + address('stun', google, ':19302') + '` here'), [google], 'a doc\'s code span')
  for (const harmless of [
    'stun:stun.example.org:3478', 'turn:turn.example.com', 'stuns:a.b.example.net', 'stun:coturn:3478', 'stun:localhost', 'stun:host:3478',
    'stun:10.1.2.3', 'stun:192.168.0.4:3478', 'stun:172.20.0.1', 'stun:100.64.0.7:3478', 'stun:127.0.0.1', 'stun:[::1]:3478',
    'stun:[fd7a:115c::1]', 'stun:relay.lan', 'stun:relay.internal', 'stun:relay.home.arpa', 'stun:', 'stun://stun.example.org',
  ]) {
    assert.deepEqual(hit(harmless), [], harmless)
  }
  assert.deepEqual(publicIceHosts('a turn: number'), [], 'the word turn, in prose')
  assert.deepEqual(publicIceHosts('{ turn: 10, down: 30 }'), [], 'a key named turn')
  assert.deepEqual(publicIceHosts('return: the value'), [], 'return')
})

test('source shape: every RTCPeerConnection in the app is made with the configuration of src/rtc/ice-servers.ts', () => {
  const made: string[] = []
  for (const path of sweptFiles().filter(isShippedSource)) {
    const text = read(path)
    for (const found of text.matchAll(/new\s+[\w.]*RTCPeerConnection\s*\(/g)) {
      made.push(path)
      const after = text.slice(found.index + found[0].length)
      assert.ok(after.startsWith('peerConnectionConfig())'), `${path} makes a peer connection with a configuration of its own`)
    }
    if (path !== 'src/rtc/ice-servers.ts') {
      assert.ok(!/\biceServers\b/.test(text), `${path} sets ICE servers itself: they come from src/rtc/ice-servers.ts`)
    }
  }
  assert.deepEqual(made.sort(), ['src/rtc/broadcaster.ts', 'src/viewer/livefeed.ts'], 'the two ends of the live preview, and no other')
  for (const path of made) {
    assert.match(read(path), /import \{ peerConnectionConfig \} from '(\.|\.\.\/rtc)\/ice-servers\.ts'/, `${path} imports the configuration`)
  }
})

test('source shape: the module reads the setting as the preview switch is read, so that Vite puts it into the bundle', () => {
  assert.match(read('src/rtc/ice-servers.ts'), /import\.meta\.env\??\.VITE_WEBRTC_ICE_SERVERS/)
  assert.match(read('src/rtc/feature.ts'), /import\.meta\.env\??\.VITE_ENABLE_WEBRTC_LIVE/)
})

// ── The docs ─────────────────────────────────────────────────────────────────

test('.env.example shows the setting, and the example it shows is one the code accepts, as Node reads an env file', () => {
  const line = read('.env.example').match(/^#(VITE_WEBRTC_ICE_SERVERS=.*)$/m)
  assert.ok(line, '.env.example has a commented-out #VITE_WEBRTC_ICE_SERVERS= line')
  assert.ok(line[1]!.startsWith("VITE_WEBRTC_ICE_SERVERS='") && line[1]!.endsWith("'"), 'in single quotes, as a shell and an EnvironmentFile need it')
  // Uncommented, as someone would use it: what Node's --env-file reads from the line is the JSON.
  const value = parseEnv(line[1]!).VITE_WEBRTC_ICE_SERVERS
  assert.ok(value?.startsWith('[{"urls":'), 'the quotes are the file format\'s, not part of the value')
  const parsed = parseIceServers(value)
  assert.deepEqual(parsed.problems, [])
  assert.ok(parsed.servers.length >= 2, 'the example shows a STUN and a TURN server')
  assert.ok(parsed.servers.some((server) => server.username !== undefined), 'and the credentials of the TURN one')
})

test('PRIVACY.md names the setting, and no longer says the preview contacts Google', () => {
  const privacy = read('docs/operations/PRIVACY.md')
  assert.ok(privacy.includes('VITE_WEBRTC_ICE_SERVERS'), 'the setting is named')
  assert.ok(privacy.includes('tests/unit/node/wp-ice-servers.test.ts'), 'and the test that holds its claims is cited')
  assert.ok(!/Google'?s STUN/i.test(privacy), 'the inventory row that named Google\'s servers is gone')
})
