/**
 * HTTPS beside the plain port, for phones. A browser gives a page the camera and WebXR only in a secure context, and the
 * container serves the scanner itself, with no Vite or proxy in front of it to add TLS.
 *
 * HTTPS_PORT turns it on (the Docker image sets 8443). TLS_CERT_FILE and TLS_KEY_FILE name a certificate of your own
 * (`tailscale cert`, mkcert, one for your LAN name), read when the server starts. With neither, a self-signed one is
 * made with openssl and kept in TLS_DIR, so a phone's exception for it holds across restarts. It is made again when it is
 * near its end, when TLS_HOSTS names something it does not carry, or when it writes its curve out instead of naming it
 * (Chrome and Android refuse that). A phone warns about a self-signed certificate the first time it opens the page.
 *
 * tests/unit/server/https_listen.test.ts covers it, and https_server.test.ts the running server.
 */
import { execFile } from 'node:child_process'
import { X509Certificate, createPrivateKey } from 'node:crypto'
import fs from 'node:fs/promises'
import { isIP } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

export const HTTPS_PORT_ENV = 'HTTPS_PORT'
export const DEFAULT_TLS_DIR = './.runtime/tls'
/** Apple refuses a TLS certificate valid for more than 825 days; a year is plenty, and it is remade when near its end. */
export const SELF_SIGNED_DAYS = 397
/** Remade at start when it has less than this left. */
export const RENEW_WITHIN_MS = 30 * 24 * 60 * 60 * 1000

export interface HttpsSettings {
  port: number
  /** A certificate of the operator's own, or null to make one. */
  files: { cert: string; key: string } | null
  dir: string
  /** Names and addresses the made certificate must carry besides the ones this machine has (TLS_HOSTS). */
  hosts: string[]
}

export type HttpsSetting = { settings: HttpsSettings | null; problem: null } | { settings: null; problem: string }

type Env = (name: string) => string | undefined

const DNS_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i

/** What HTTPS_PORT and the TLS_ variables ask for: nothing, a listener, or why they cannot be used. */
export function httpsSettings(env: Env): HttpsSetting {
  const raw = (env(HTTPS_PORT_ENV) ?? '').trim()
  if (raw === '') return { settings: null, problem: null }
  const port = Number(raw)
  if (!/^\d+$/.test(raw) || port > 65535) return { settings: null, problem: `${HTTPS_PORT_ENV}=${JSON.stringify(raw)} is not a port.` }
  const cert = (env('TLS_CERT_FILE') ?? '').trim()
  const key = (env('TLS_KEY_FILE') ?? '').trim()
  if ((cert === '') !== (key === '')) return { settings: null, problem: 'Set TLS_CERT_FILE and TLS_KEY_FILE together, or neither.' }
  const hosts = (env('TLS_HOSTS') ?? '').split(',').map((h) => h.trim().replace(/^\[|\]$/g, '')).filter(Boolean)
  const bad = hosts.find((h) => !isIP(h) && !DNS_NAME.test(h))
  if (bad !== undefined) return { settings: null, problem: `TLS_HOSTS: ${JSON.stringify(bad)} is not a host name or IP address.` }
  return {
    settings: { port, files: cert ? { cert, key } : null, dir: (env('TLS_DIR') ?? '').trim() || DEFAULT_TLS_DIR, hosts },
    problem: null,
  }
}

/** The addresses other machines reach this one at: every interface's, but loopback and link-local. */
export function lanAddresses(interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()): string[] {
  const out: string[] = []
  for (const list of Object.values(interfaces)) {
    for (const entry of list ?? []) {
      if (entry.internal || /^fe80:/i.test(entry.address) || /^169\.254\./.test(entry.address)) continue
      out.push(entry.address)
    }
  }
  return out
}

/** The subjectAltName of a certificate made here: this machine by its names and addresses, then TLS_HOSTS. */
export function certificateNames(hosts: readonly string[], addresses: readonly string[] = lanAddresses(), hostname: string = os.hostname()): string[] {
  const names = ['localhost', '127.0.0.1', '::1', ...addresses]
  const label = hostname.trim().toLowerCase()
  if (DNS_NAME.test(label)) {
    names.push(label)
    if (!label.includes('.')) names.push(`${label}.local`)
  }
  names.push(...hosts)
  return [...new Set(names)]
}

export interface Credentials {
  cert: string
  key: string
  /** Where it came from, for the start log. */
  source: 'TLS_CERT_FILE' | 'self-signed (kept)' | 'self-signed (new)'
}

/** The DER of the id-ecPublicKey OID. What follows it in a certificate says how the key gives its curve. */
const EC_PUBLIC_KEY_OID = Buffer.from('06072a8648ce3d0201', 'hex')

/**
 * Whether the certificate writes its curve's numbers out (a DER SEQUENCE) instead of naming the curve (an OID). BoringSSL,
 * in Chrome and Android, refuses the handshake then, and LibreSSL, macOS's openssl, makes such a certificate unless told
 * not to. Node's asymmetricKeyDetails.namedCurve says prime256v1 for either, so the certificate's own bytes are read.
 */
function spellsOutItsCurve(x509: X509Certificate): boolean {
  const at = x509.raw.indexOf(EC_PUBLIC_KEY_OID)
  return at >= 0 && x509.raw[at + EC_PUBLIC_KEY_OID.length] === 0x30
}

/** Why the kept certificate cannot be served again, or null. */
function staleReason(cert: string, key: string, hosts: readonly string[], now: number): string | null {
  const x509 = new X509Certificate(cert)
  if (!x509.checkPrivateKey(createPrivateKey(key))) return 'its key does not match it'
  if (spellsOutItsCurve(x509)) return 'it writes its curve out instead of naming it, which Chrome and Android refuse'
  if (Date.parse(x509.validTo) - now < RENEW_WITHIN_MS) return 'it is near its end'
  const missing = hosts.find((h) => (isIP(h) ? x509.checkIP(h) : x509.checkHost(h)) === undefined)
  return missing === undefined ? null : `it does not name ${missing}`
}

/** Runs openssl; injected in a test. */
export type RunOpenssl = (args: string[]) => Promise<void>

export const runOpenssl: RunOpenssl = async (args) => {
  await promisify(execFile)(process.env.OPENSSL_BIN ?? 'openssl', args)
}

/** The certificate the listener serves: the operator's, the kept one, or a new self-signed one. */
export async function httpsCredentials(
  settings: HttpsSettings,
  options: { openssl?: RunOpenssl; now?: number; names?: string[] } = {},
): Promise<Credentials> {
  if (settings.files) {
    const [cert, key] = await Promise.all([fs.readFile(settings.files.cert, 'utf8'), fs.readFile(settings.files.key, 'utf8')])
    return { cert, key, source: 'TLS_CERT_FILE' }
  }
  const certFile = path.join(settings.dir, 'cert.pem')
  const keyFile = path.join(settings.dir, 'key.pem')
  const now = options.now ?? Date.now()
  try {
    const [cert, key] = await Promise.all([fs.readFile(certFile, 'utf8'), fs.readFile(keyFile, 'utf8')])
    const reason = staleReason(cert, key, settings.hosts, now)
    if (reason === null) return { cert, key, source: 'self-signed (kept)' }
    console.warn(`[server] making the HTTPS certificate again: ${reason}`)
  } catch {
    // None kept yet, or one that cannot be read: make one.
  }
  await fs.mkdir(settings.dir, { recursive: true, mode: 0o700 })
  const names = options.names ?? certificateNames(settings.hosts)
  const san = names.map((n) => (isIP(n) ? `IP:${n}` : `DNS:${n}`)).join(',')
  // ec_param_enc goes after the curve: LibreSSL refuses it before.
  await (options.openssl ?? runOpenssl)([
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-pkeyopt', 'ec_param_enc:named_curve',
    '-sha256', '-nodes', '-days', String(SELF_SIGNED_DAYS), '-keyout', keyFile, '-out', certFile, '-subj', '/CN=Companion Scan',
    '-addext', `subjectAltName=${san}`, '-addext', 'extendedKeyUsage=serverAuth', '-addext', 'basicConstraints=critical,CA:FALSE',
  ])
  await fs.chmod(keyFile, 0o600)
  const [cert, key] = await Promise.all([fs.readFile(certFile, 'utf8'), fs.readFile(keyFile, 'utf8')])
  return { cert, key, source: 'self-signed (new)' }
}

/**
 * A page this listener served, calling back to the address it was opened at. Safe because the Host check
 * (./host_check.ts) has already refused a name that is not this server's, so no other site's page can look like this.
 */
export function isOwnHttpsPage(origin: string, requestUrl: string): boolean {
  let url: URL
  try {
    url = new URL(requestUrl)
  } catch {
    return false
  }
  return url.protocol === 'https:' && origin === url.origin
}

/**
 * The start lines: where phones open the scanner, and what the certificate is. On every interface it names no address:
 * in a container the ones this process sees are not the ones a phone can reach. On a Companion Hub (`onHub`) phones open the
 * app at the address the Hub gives it, and the Hub publishes no port of the container but the app's own, so neither line
 * applies and only the warning is left.
 */
export function httpsListeningLines(
  host: string, port: number, source: Credentials['source'], open = false, onHub = false,
): string[] {
  const everywhere = host === '0.0.0.0' || host === '::'
  const where = everywhere ? "<this machine's address on your network>" : isIP(host) === 6 ? `[${host}]` : host
  const lines = onHub ? [] : [`[server] HTTPS for phones: https://${where}:${port}/ (certificate: ${source})`]
  if (source !== 'TLS_CERT_FILE' && !onHub) {
    lines.push('[server] The certificate is self-signed: a browser warns the first time. Set TLS_CERT_FILE and TLS_KEY_FILE for one it trusts.')
  }
  // The warning openListenWarning gives for the plain port, for this one: sign-in is what protects the scans.
  if (open) lines.push(`[server] WARNING: sign-in is off, so anyone who can reach port ${port} can read, change and delete every scan and Place.`)
  return lines
}
