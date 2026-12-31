/**
 * The HTTPS port's settings and certificate (server/https_listen.ts). The certificate is made with the machine's own
 * openssl, as the server makes it. https_server.test.ts starts the real server on it.
 *
 *   node --test tests/unit/server/https_listen.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  certificateNames,
  DEFAULT_TLS_DIR,
  httpsCredentials,
  httpsListeningLines,
  httpsSettings,
  type HttpsSettings,
  isOwnHttpsPage,
  lanAddresses,
  RENEW_WITHIN_MS,
  type RunOpenssl,
  runOpenssl,
  SELF_SIGNED_DAYS,
} from '../../../server/https_listen.ts'

const env = (values: Record<string, string>) => (name: string) => values[name]
const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'https-listen-'))
/** The DER of the prime256v1 OID. A certificate that names its curve carries it; one that writes the curve out does not. */
const PRIME256V1_OID = Buffer.from('06082a8648ce3d030107', 'hex')
const namesItsCurve = (cert: string) => new X509Certificate(cert).raw.includes(PRIME256V1_OID)

test('off unless HTTPS_PORT says, and a setting that cannot be used says why', () => {
  assert.deepEqual(httpsSettings(env({})), { settings: null, problem: null })
  assert.deepEqual(httpsSettings(env({ HTTPS_PORT: ' ' })), { settings: null, problem: null })
  assert.deepEqual(httpsSettings(env({ HTTPS_PORT: '8443' })).settings, { port: 8443, files: null, dir: DEFAULT_TLS_DIR, hosts: [] })
  assert.match(httpsSettings(env({ HTTPS_PORT: '84a3' })).problem ?? '', /is not a port/)
  assert.match(httpsSettings(env({ HTTPS_PORT: '70000' })).problem ?? '', /is not a port/)
  assert.match(httpsSettings(env({ HTTPS_PORT: '8443', TLS_CERT_FILE: 'c.pem' })).problem ?? '', /together, or neither/)
  assert.match(httpsSettings(env({ HTTPS_PORT: '8443', TLS_HOSTS: 'a.lan,DNS:evil' })).problem ?? '', /"DNS:evil" is not a host name/)
  assert.deepEqual(
    httpsSettings(env({ HTTPS_PORT: '0', TLS_CERT_FILE: 'c.pem', TLS_KEY_FILE: 'k.pem', TLS_DIR: '/d', TLS_HOSTS: ' 192.168.1.20, box.local,[::1] ' })).settings,
    { port: 0, files: { cert: 'c.pem', key: 'k.pem' }, dir: '/d', hosts: ['192.168.1.20', 'box.local', '::1'] },
  )
})

test('the certificate names this machine by its addresses and names, then TLS_HOSTS, once each', () => {
  const interfaces = {
    lo0: [{ address: '127.0.0.1', internal: true }],
    en0: [{ address: '192.168.1.20', internal: false }, { address: 'fe80::1', internal: false }],
    awdl: [{ address: '169.254.3.3', internal: false }],
  } as unknown as ReturnType<typeof os.networkInterfaces>
  assert.deepEqual(lanAddresses(interfaces), ['192.168.1.20'])
  assert.deepEqual(certificateNames(['192.168.1.20', 'scan.lan'], ['192.168.1.20'], 'Box'), [
    'localhost', '127.0.0.1', '::1', '192.168.1.20', 'box', 'box.local', 'scan.lan',
  ])
  assert.deepEqual(certificateNames([], [], 'box.example.net'), ['localhost', '127.0.0.1', '::1', 'box.example.net'])
})

test('a made certificate is a server certificate for those names, kept, and made again only when it must be', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const dir = await tempDir()
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const settings: HttpsSettings = { port: 8443, files: null, dir: path.join(dir, 'tls'), hosts: [] }

  const first = await httpsCredentials(settings, { names: ['localhost', '127.0.0.1'] })
  assert.equal(first.source, 'self-signed (new)')
  const x509 = new X509Certificate(first.cert)
  assert.equal(x509.checkHost('localhost'), 'localhost')
  assert.equal(x509.checkIP('127.0.0.1'), '127.0.0.1')
  assert.equal(x509.ca, false)
  const days = (Date.parse(x509.validTo) - Date.parse(x509.validFrom)) / 86_400_000
  assert.equal(Math.round(days), SELF_SIGNED_DAYS)
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(settings.dir, 'key.pem'))).mode & 0o777, 0o600)

  const again = await httpsCredentials(settings, { names: ['localhost', '10.0.0.9'] })
  assert.equal(again.source, 'self-signed (kept)', 'an address that changed does not undo a phone\'s exception')
  assert.equal(again.cert, first.cert)

  const named = await httpsCredentials({ ...settings, hosts: ['192.168.1.20'] }, { names: ['localhost', '192.168.1.20'] })
  assert.equal(named.source, 'self-signed (new)', 'TLS_HOSTS names something it does not carry')
  assert.equal(new X509Certificate(named.cert).checkIP('192.168.1.20'), '192.168.1.20')

  const late = await httpsCredentials(settings, { names: ['localhost'], now: Date.parse(new X509Certificate(named.cert).validTo) - RENEW_WITHIN_MS + 1000 })
  assert.equal(late.source, 'self-signed (new)', 'near its end')
})

test('the made certificate names its curve, also with an openssl that writes it out unless told not to', async (t) => {
  const dir = await tempDir()
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  // LibreSSL's default, on whichever openssl this machine has: put in after the curve, so that the server's own option,
  // which comes later, is the one that holds.
  const explicitByDefault: RunOpenssl = (args) =>
    runOpenssl(args.toSpliced(args.indexOf('ec_paramgen_curve:prime256v1') + 1, 0, '-pkeyopt', 'ec_param_enc:explicit'))
  const made = await httpsCredentials({ port: 1, files: null, dir, hosts: [] }, { openssl: explicitByDefault, names: ['localhost'] })
  assert.ok(namesItsCurve(made.cert))
})

test('a kept certificate that writes its curve out is made again', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const dir = await tempDir()
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const settings: HttpsSettings = { port: 1, files: null, dir, hosts: [] }
  // As LibreSSL made one before the server asked for the curve by name. The last -pkeyopt holds.
  const explicit: RunOpenssl = (args) => runOpenssl([...args, '-pkeyopt', 'ec_param_enc:explicit'])
  const old = await httpsCredentials(settings, { openssl: explicit, names: ['localhost'] })
  assert.ok(!namesItsCurve(old.cert), 'the one to replace writes its curve out')

  const again = await httpsCredentials(settings, { names: ['localhost'] })
  assert.equal(again.source, 'self-signed (new)')
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /instead of naming it/)
  assert.ok(namesItsCurve(again.cert))
  assert.equal((await httpsCredentials(settings, { names: ['localhost'] })).source, 'self-signed (kept)')
})

test('a certificate of the operator\'s own is read as it is', async (t) => {
  const dir = await tempDir()
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  await fs.writeFile(path.join(dir, 'c.pem'), 'CERT')
  await fs.writeFile(path.join(dir, 'k.pem'), 'KEY')
  const got = await httpsCredentials({ port: 1, files: { cert: path.join(dir, 'c.pem'), key: path.join(dir, 'k.pem') }, dir, hosts: [] })
  assert.deepEqual(got, { cert: 'CERT', key: 'KEY', source: 'TLS_CERT_FILE' })
})

test('only a page this listener served is its own: https, at the very address the request came to', () => {
  assert.equal(isOwnHttpsPage('https://192.168.1.20:8443', 'https://192.168.1.20:8443/events'), true)
  assert.equal(isOwnHttpsPage('https://evil.example', 'https://192.168.1.20:8443/events'), false)
  assert.equal(isOwnHttpsPage('https://192.168.1.20:9000', 'https://192.168.1.20:8443/events'), false)
  assert.equal(isOwnHttpsPage('http://192.168.1.20:8000', 'http://192.168.1.20:8000/events'), false, 'the plain port is as it was')
  assert.equal(isOwnHttpsPage('null', 'not a url'), false)
})

test('the start lines say where, whose certificate, and warn when sign-in is off', () => {
  const lines = httpsListeningLines('0.0.0.0', 8443, 'self-signed (new)', true)
  assert.match(lines[0]!, /^\[server\] HTTPS for phones: https:\/\/<this machine's address on your network>:8443\/ \(certificate: self-signed \(new\)\)$/)
  assert.match(lines[1]!, /self-signed: a browser warns/)
  assert.match(lines[2]!, /WARNING: sign-in is off/)
  assert.deepEqual(httpsListeningLines('127.0.0.1', 1, 'TLS_CERT_FILE'), ['[server] HTTPS for phones: https://127.0.0.1:1/ (certificate: TLS_CERT_FILE)'])
})

test('on a Companion Hub the start lines give phones no address and no certificate advice, and still warn when sign-in is off', () => {
  // The Hub publishes only the app's own port and gives phones the app's address, so 8443 is no address of theirs.
  assert.deepEqual(httpsListeningLines('0.0.0.0', 8443, 'self-signed (new)', true, true),
    ['[server] WARNING: sign-in is off, so anyone who can reach port 8443 can read, change and delete every scan and Place.'])
  assert.deepEqual(httpsListeningLines('0.0.0.0', 8443, 'self-signed (kept)', false, true), [])
  assert.deepEqual(httpsListeningLines('0.0.0.0', 8443, 'TLS_CERT_FILE', false, true), [])
})
