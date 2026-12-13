/**
 * The Hub link: this Scan server using the inference pool of a Companion Hub of your organization.
 *
 * `npm run hub -- connect` signs in to Portal once (a code approved in any browser), lists the Hubs of your
 * organizations, trades a short-lived Portal token for an API key of the chosen Hub that opens its pool and nothing else,
 * checks that a vision model there takes an image, and keeps the pool's address, the key and the model in
 * WORLDS_DIR/.hub-link (mode 0600). The server reads that file at start and uses it as OLLAMA_HOST, OLLAMA_API_KEY and
 * OLLAMA_MODEL, over the environment's, unless it runs on a Hub itself (HUB_DEVICE_ID) or SCAN_HUB_LINK=0. No Portal
 * token is kept. docs/operations/HUB_POOL.md is the guide.
 *
 * Every request that carries a token or a key goes over HTTPS (HTTP to this machine excepted) and follows no redirect,
 * and a Portal token goes only to an address whose /api/auth/portal/desktop-config names the chosen Hub.
 */
import { createHash, randomBytes } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { DEFAULT_MODEL_TAG, MODEL_CATALOG } from '../src/shared/model-catalog.ts'
import { withTag } from '../src/shared/ollama-model.ts'
import { isQwen4Model, OLLAMA_NUM_CTX, sendsKeyInClear } from './inference.ts'
import { inferenceModeFrom } from './inference_mode.ts'

/** The link's name in the worlds folder. World listings read `*.json` or `*.world.glb` only, so none sees it. */
export const HUB_LINK_FILE = '.hub-link'
export const DEFAULT_PORTAL_URL = 'https://hub.ci.computer'
/** The Portal app a person signs in to here: OAuth's device grant, so this program holds no secret. */
export const HUB_CLIENT_ID = 'companion-hub-client'
const SCOPES = 'openid profile email'
const POOL_PATH = '/api/inference/pool'
const MAX_LINK_BYTES = 8192
const REQUEST_TIMEOUT_MS = 15_000
/** A model that is not loaded yet takes its time over the first image. */
const TEST_IMAGE_TIMEOUT_MS = 120_000
/** A model this big (the 35B Qwen4 builds are 37 GB) can take a few minutes to load on a node with little GPU memory. */
const LARGE_MODEL_BYTES = 20e9
const LARGE_MODEL_TEST_IMAGE_TIMEOUT_MS = 300_000

/** How long the first test image of a model of `size` bytes (as the pool lists it; unknown is small) may take. */
export function testImageTimeoutMs(size: number | null): number {
  return size !== null && size >= LARGE_MODEL_BYTES ? LARGE_MODEL_TEST_IMAGE_TIMEOUT_MS : TEST_IMAGE_TIMEOUT_MS
}

/** A 64 by 64 grey PNG: enough to find out whether a model takes an image. */
const TEST_IMAGE = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAKUlEQVR42u3MQREAAAwCIKMb3RD77SAA6VEEAoFAIBAIBAKBQCAQfA8G320AeXC6efoAAAAASUVORK5CYII='
/** The vision models a Hub usually holds that are quick enough for a live scan, best first. */
const PREFERRED_MODELS = [DEFAULT_MODEL_TAG, ...MODEL_CATALOG.filter((m) => m.tier === 'fast' || m.tier === 'mid').map((m) => m.tag)].map(withTag)

export interface HubLink {
  version: 1
  /** The Portal signed in to. */
  portal: string
  deviceId: string
  hubName: string
  /** The address the key was issued at, where `disconnect` gives it back. */
  hubUrl: string
  /** What OLLAMA_HOST becomes: the Hub's pool, at its tailnet address when that answers. */
  poolUrl: string
  apiKey: string
  keyPrefix: string
  expiresAt: string
  model: string
  linkedAt: string
}

type EnvReader = (name: string) => string | undefined

/** What the person is told. The message is the whole of it: no stack. */
export class HubLinkError extends Error {}

/** No answer came at all. */
class Unreachable extends HubLinkError {}

/** An answer did not come in time. */
class TimedOut extends Unreachable {}

/** What a rejected certificate is told as: what is wrong with it, and what to do about it. */
interface CertificateKind {
  reason: string | null
  advice: string
}

const CERTIFICATE_KINDS: Readonly<Record<string, CertificateKind>> = {
  expired: { reason: 'it has expired', advice: 'Renew it on the Hub, or use another address of the Hub with --url.' },
  early: { reason: 'it is not valid yet', advice: "Check this machine's date and time." },
  name: { reason: 'it was made for a different name', advice: "Check the address (--url, or the Hub's address in Portal)." },
  issuer: {
    reason: 'it was issued by an authority this machine does not trust',
    advice: 'A network that inspects HTTPS traffic does this: its authority has to be trusted on this machine first.',
  },
  revoked: { reason: 'it was revoked', advice: 'Replace it on the Hub.' },
  other: { reason: null, advice: "Check the Hub's certificate." },
}

/** The kind of a TLS error code (Node's, OpenSSL's), or null when the code is not about a certificate. */
function certificateKindOf(code: string | undefined): CertificateKind | null {
  if (!code) return null
  if (code === 'CERT_HAS_EXPIRED') return CERTIFICATE_KINDS.expired!
  if (code === 'CERT_NOT_YET_VALID') return CERTIFICATE_KINDS.early!
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID' || code === 'HOSTNAME_MISMATCH') return CERTIFICATE_KINDS.name!
  if (code === 'CERT_REVOKED') return CERTIFICATE_KINDS.revoked!
  if (/^(DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_GET_ISSUER_CERT(_LOCALLY)?|UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_UNTRUSTED)$/.test(code)) {
    return CERTIFICATE_KINDS.issuer!
  }
  return /^(CERT_|ERR_TLS_CERT|ERR_SSL_|X509_|INVALID_CA|PATH_LENGTH_EXCEEDED|UNSUPPORTED_CERTIFICATE_PURPOSE)/.test(code) ? CERTIFICATE_KINDS.other! : null
}

/**
 * The address answers over TLS and its certificate is not accepted. The handshake ends the connection before any request
 * is sent, so nothing was sent to it: no token, no key. There is no way past it here, and none is offered.
 */
class CertificateProblem extends HubLinkError {
  /** What is wrong with it, when the error says. */
  readonly reason: string | null

  constructor(origin: string, kind: CertificateKind) {
    super(`The certificate of ${origin} was rejected${kind.reason ? `: ${kind.reason}` : ''}. Nothing was sent to it. ${kind.advice}`)
    this.reason = kind.reason
  }

  /** For a line that goes on to say what is tried next, or why another address is used. */
  get aside(): string {
    return `a certificate problem${this.reason ? ` (${this.reason})` : ''}`
  }
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
/** A string from Portal or a Hub, without the characters a terminal would act on. */
const text = (value: unknown): string | null => typeof value === 'string' ? value.replace(/\p{Cc}/gu, '') || null : null

/** The origin of an address a token may be sent to (HTTPS, or HTTP to this machine), else null. */
export function secureOrigin(address: string): string | null {
  try {
    const url = new URL(address)
    if (url.username || url.password) return null
    return url.protocol === 'https:' || (url.protocol === 'http:' && !sendsKeyInClear(address)) ? url.origin : null
  } catch {
    return null
  }
}

/** `https://<name>` for the tailnet name a Hub reports, else null when it is not a plain host name. */
function tailnetOrigin(name: string | null): string | null {
  const host = name?.trim().replace(/\.$/, '').toLowerCase()
  if (!host) return null
  return secureOrigin(`https://${host}`) === `https://${host}` ? `https://${host}` : null
}

/** An address as a person types it (`hub.example.com` is taken as HTTPS). */
function typedOrigin(flag: string, value: string): string {
  const origin = secureOrigin(value.includes('://') ? value : `https://${value}`)
  if (!origin) throw new HubLinkError(`${flag} must be an https address (http only for this machine): ${value}`)
  return origin
}

// ── The kept link ───────────────────────────────────────────────────────────

export type HubLinkRead = { kind: 'missing' } | { kind: 'link'; link: HubLink } | { kind: 'unusable'; problem: string }

/** The kept link: not read through a symbolic link, a small plain file only. */
export async function readHubLink(worldsDir: string): Promise<HubLinkRead> {
  let content: string
  try {
    const handle = await fs.open(join(worldsDir, HUB_LINK_FILE), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > MAX_LINK_BYTES) return { kind: 'unusable', problem: 'not a link file' }
      content = await handle.readFile('utf8')
    } finally {
      await handle.close()
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' ? { kind: 'missing' } : { kind: 'unusable', problem: code ?? messageOf(error) }
  }
  try {
    const link = JSON.parse(content) as HubLink
    const strings = [link.portal, link.deviceId, link.hubName, link.hubUrl, link.poolUrl, link.apiKey, link.keyPrefix, link.expiresAt, link.model, link.linkedAt]
    if (link.version === 1 && strings.every((value) => typeof value === 'string') && link.apiKey && link.model &&
      secureOrigin(link.hubUrl) && secureOrigin(link.poolUrl)) {
      return { kind: 'link', link }
    }
  } catch { /* not JSON */ }
  return { kind: 'unusable', problem: 'its contents are not a Hub link' }
}

/** Written whole to a file of its own (mode 0600) and then put in place, so a start never reads half of it. */
export async function writeHubLink(worldsDir: string, link: HubLink): Promise<void> {
  await fs.mkdir(worldsDir, { recursive: true })
  const file = join(worldsDir, HUB_LINK_FILE)
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try {
    const handle = await fs.open(temporary, 'wx', 0o600)
    try {
      await handle.chmod(0o600) // whatever the umask left
      await handle.writeFile(`${JSON.stringify(link, null, 2)}\n`)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await fs.rename(temporary, file)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

/** Why the server leaves a kept link alone here, or null when it uses it. */
export function hubLinkIgnored(env: EnvReader): string | null {
  if (env('HUB_DEVICE_ID')) return 'this server runs on a Companion Hub (HUB_DEVICE_ID is set) and uses that Hub'
  if (env('SCAN_HUB_LINK') === '0') return 'SCAN_HUB_LINK=0'
  const mode = inferenceModeFrom(env('INFERENCE_MODE'))
  return mode === 'ollama' ? null : `INFERENCE_MODE is ${mode}`
}

export interface BootHubLink {
  /** The link in use, or null. */
  link: HubLink | null
  /** The environment the engine and the capability report read: the link's three settings over the server's own. */
  env: EnvReader
  /** One line for the boot log, or null. It never holds the key. */
  note: string | null
  warn: boolean
}

/** What the server does at start with a link kept in `worldsDir`. */
export async function hubLinkAtBoot(worldsDir: string, env: EnvReader): Promise<BootHubLink> {
  const unused = (note: string | null, warn = false): BootHubLink => ({ link: null, env, note, warn })
  const read = await readHubLink(worldsDir)
  if (read.kind === 'missing') return unused(null)
  const file = join(worldsDir, HUB_LINK_FILE)
  const ignored = hubLinkIgnored(env)
  if (ignored) return unused(`The Hub link in ${file} is not used: ${ignored}.`)
  if (read.kind === 'unusable') return unused(`The Hub link in ${file} cannot be used (${read.problem}). Run \`npm run hub -- connect\` again.`, true)
  const { link } = read
  const settings: Record<string, string> = { OLLAMA_HOST: link.poolUrl, OLLAMA_API_KEY: link.apiKey, OLLAMA_MODEL: link.model }
  const expired = Date.parse(link.expiresAt) <= Date.now()
  return {
    link,
    env: (name) => Object.hasOwn(settings, name) ? settings[name] : env(name),
    note: `Inference goes to the Companion Hub "${link.hubName}" at ${link.poolUrl}, model ${link.model} (the Hub link in ${file}).` +
      (expired ? ` Its key expired on ${link.expiresAt}: run \`npm run hub -- connect\` again.` : ''),
    warn: expired,
  }
}

// ── Portal and the Hub ──────────────────────────────────────────────────────

/** What a command reads and writes besides the link: the network and the person. */
export interface HubContext {
  fetch: typeof fetch
  env: EnvReader
  log: (line: string) => void
  /** Ask the person, or null when there is nobody to ask. */
  ask: ((question: string) => Promise<string>) | null
  sleep: (ms: number) => Promise<void>
  worldsDir: string
  /** What the Hub calls the key. It keeps one per name, so connecting again replaces it. */
  clientName: string
}

/** Where the server keeps its worlds, and so the link, unless WORLDS_DIR says otherwise. */
export const DEFAULT_WORLDS_DIR = './worlds'
/** The most characters (not UTF-16 units) a Hub takes for a key's name. */
const KEY_NAME_MAX = 64

/** A key's name: printable only, `text` cut to `room` characters without splitting a surrogate pair. */
const printable = (text: string): string => text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '')
const clip = (text: string, room: number): string => Array.from(text).slice(0, Math.max(0, room)).join('').trimEnd()

/**
 * What the Hub calls the key: `Scan on <host>`, with a short label of the worlds folder added when that is not the default
 * one. The Hub keeps one key per name and person, so two Scan servers on a machine, each with a folder of its own, would
 * otherwise take each other's key. The label is a hash of the folder's absolute path (never the path), so it is short,
 * plain and the same each time for the same folder.
 */
export function clientNameFor(host: string, worldsDir: string = DEFAULT_WORLDS_DIR): string {
  const machine = printable(host.replace(/\.local$/i, '')).trim() || 'this machine'
  const folder = resolve(worldsDir)
  const label = folder === resolve(DEFAULT_WORLDS_DIR)
    ? ''
    : ` (${createHash('sha256').update(folder.normalize('NFC')).digest('hex').slice(0, 6)})`
  return clip(`Scan on ${machine}`, KEY_NAME_MAX - label.length) + label
}

/** One request. It follows no redirect: most carry a token or a key. */
async function call(ctx: HubContext, url: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<{ status: number; body: Record<string, unknown> }> {
  const { origin } = new URL(url)
  const unreachable = (error: unknown): Unreachable | CertificateProblem => {
    // Never the error's own message: fetch quotes a header it cannot send, token and all.
    if (error instanceof Error && error.name === 'TimeoutError') return new TimedOut(`Could not reach ${origin} (no answer within ${timeoutMs / 1000} s).`)
    const code = (error as { cause?: { code?: string } }).cause?.code
    const certificate = certificateKindOf(code)
    return certificate ? new CertificateProblem(origin, certificate) : new Unreachable(`Could not reach ${origin} (${code ?? 'the request failed'}).`)
  }
  let res: Response
  try {
    res = await ctx.fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    throw unreachable(error)
  }
  if (res.status >= 300 && res.status < 400) {
    throw new HubLinkError(`${origin} answers with a redirect (HTTP ${res.status}), which is not followed.`)
  }
  // An answer that stops half way is no answer: not a body that happens to say nothing.
  const body: unknown = await res.json().catch((error: unknown) => {
    if (error instanceof Error && error.name === 'TimeoutError') throw unreachable(error)
    return null
  })
  return { status: res.status, body: isRecord(body) ? body : {} }
}

const bearer = (token: string): RequestInit => ({ headers: { Authorization: `Bearer ${token}` } })

const post = (json: unknown, token?: string): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(json),
})

/** OAuth's device grant (RFC 8628): the person approves a code in a browser, and Portal answers with an access token. */
async function signIn(ctx: HubContext, portal: string): Promise<string> {
  const started = await call(ctx, `${portal}/api/auth/device/code`,
    post({ client_id: HUB_CLIENT_ID, scope: SCOPES, device_name: ctx.clientName, device_platform: process.platform }))
  const { device_code: deviceCode, expires_in: lifetime, interval } = started.body
  const userCode = text(started.body.user_code)
  const page = text(started.body.verification_uri)
  if (started.status !== 200 || typeof deviceCode !== 'string' || !userCode || !page) {
    throw new HubLinkError(`${portal} did not start a sign-in (HTTP ${started.status}).`)
  }
  const code = userCode.length === 8 ? `${userCode.slice(0, 4)}-${userCode.slice(4)}` : userCode
  ctx.log(`Sign in to Portal in any browser: ${text(started.body.verification_uri_complete) ?? page}`)
  ctx.log(`Check that it shows the code ${code} (or enter it at ${page}). Waiting...`)

  let wait = typeof interval === 'number' && interval > 0 ? interval : 5
  let left = typeof lifetime === 'number' ? lifetime : 300
  while (left > 0) {
    await ctx.sleep(wait * 1000)
    left -= wait
    let poll: Awaited<ReturnType<typeof call>>
    try {
      poll = await call(ctx, `${portal}/api/auth/device/token`,
        post({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: deviceCode, client_id: HUB_CLIENT_ID }))
    } catch (error) {
      if (error instanceof Unreachable) continue // the code is still good
      throw error
    }
    if (poll.status === 200 && typeof poll.body.access_token === 'string') return poll.body.access_token
    const { error } = poll.body
    if (error === 'slow_down') wait += 5
    else if (error === 'access_denied') throw new HubLinkError('The sign-in was declined.')
    else if (error === 'expired_token') break
    else if (error !== 'authorization_pending' && poll.status !== 429 && poll.status < 500) {
      throw new HubLinkError(`The sign-in failed (${text(error) ?? `HTTP ${poll.status}`}).`)
    }
  }
  throw new HubLinkError('The code expired before the sign-in was approved. Run connect again.')
}

interface PortalHub {
  deviceId: string
  name: string
  organizationName: string | null
  url: string | null
  tailnetName: string | null
}

async function listHubs(ctx: HubContext, portal: string, token: string): Promise<PortalHub[]> {
  const res = await call(ctx, `${portal}/api/users/me/hubs`, bearer(token))
  if (res.status !== 200 || !Array.isArray(res.body.hubs)) {
    throw new HubLinkError(res.status === 404
      ? `${portal} does not list Hubs. Check the Portal address (--portal or CI_PORTAL_URL).`
      : `Portal did not list your Hubs (HTTP ${res.status}).`)
  }
  return res.body.hubs.flatMap((hub: unknown) => {
    if (!isRecord(hub) || typeof hub.deviceId !== 'string' || !hub.deviceId) return []
    return [{
      deviceId: hub.deviceId,
      name: text(hub.name) ?? hub.deviceId,
      organizationName: text(hub.organizationName),
      url: text(hub.url),
      tailnetName: text(hub.tailnetName),
    }]
  })
}

async function chooseHub(ctx: HubContext, hubs: PortalHub[], wanted: string | undefined): Promise<PortalHub> {
  if (hubs.length === 0) throw new HubLinkError('Your organizations have no paired Hub. Pair one, then run connect again.')
  const listed = hubs
    .map((hub, i) => `  ${i + 1}. ${hub.name}${hub.organizationName ? ` (${hub.organizationName})` : ''}  ${hub.deviceId}`)
    .join('\n')
  if (wanted !== undefined) {
    const byId = hubs.filter((hub) => hub.deviceId === wanted)
    const found = byId.length ? byId : hubs.filter((hub) => hub.name.toLowerCase() === wanted.toLowerCase())
    if (found.length === 1) return found[0]!
    const problem = found.length ? `More than one Hub is named "${wanted}": give its id.` : `No Hub of yours is "${wanted}".`
    throw new HubLinkError(`${problem}\n${listed}`)
  }
  if (hubs.length === 1) return hubs[0]!
  if (!ctx.ask) throw new HubLinkError(`Choose a Hub with --hub <name or id>.\n${listed}`)
  ctx.log(`Your Hubs:\n${listed}`)
  const picked = hubs[Number(await ctx.ask('Which Hub? ')) - 1]
  if (!picked) throw new HubLinkError('No Hub was chosen.')
  return picked
}

/** What `origin` says of itself: its answer, or null when it says none, or why its certificate was not accepted. */
interface AskedConfig {
  config: Record<string, unknown> | null
  certificate: CertificateProblem | null
}

/** Asked before a token or the key is sent there. */
async function desktopConfig(ctx: HubContext, origin: string): Promise<AskedConfig> {
  try {
    const res = await call(ctx, `${origin}/api/auth/portal/desktop-config`)
    return { config: res.status === 200 ? res.body : null, certificate: null }
  } catch (error) {
    return { config: null, certificate: error instanceof CertificateProblem ? error : null }
  }
}

/**
 * The address to ask for the key: `--url`, else the Hub's public one, else its tailnet one. Only an address that
 * answers as this Hub is returned, so a token never goes anywhere else.
 */
async function reachHub(ctx: HubContext, hub: PortalHub, given: string | null, tailnet: string | null): Promise<string> {
  const addresses = [...new Set(given !== null ? [given] : [hub.url ? secureOrigin(hub.url) : null, tailnet])]
    .filter((address): address is string => address !== null)
  if (addresses.length === 0) throw new HubLinkError(`Portal has no address for "${hub.name}". Pass its address with --url.`)
  let older = false
  let last: AskedConfig = { config: null, certificate: null }
  for (const [i, address] of addresses.entries()) {
    last = await desktopConfig(ctx, address)
    if (last.config?.deviceId === hub.deviceId) return address
    // Hubs before 0.3.17 name no device id. Nothing is sent to one, and it is not called a wrong address.
    older ||= last.config !== null && 'portalUrl' in last.config && !('deviceId' in last.config)
    const next = addresses[i + 1]
    if (next !== undefined) ctx.log(`${address} ${last.certificate ? `has ${last.certificate.aside}` : `does not answer as "${hub.name}"`}: trying ${next}.`)
  }
  if (older) throw new HubLinkError(OLDER_HUB)
  throw last.certificate ??
    new HubLinkError(`${addresses.at(-1)} does not answer as "${hub.name}". Check that the Hub is on and reachable from here, or pass its address with --url.`)
}

/** Portal's short-lived token for one Hub, which that Hub alone accepts. */
async function hubToken(ctx: HubContext, portal: string, token: string, deviceId: string): Promise<string> {
  const res = await call(ctx, `${portal}/api/users/me/hubs/${encodeURIComponent(deviceId)}/token`, { method: 'POST', ...bearer(token) })
  if (res.status === 200 && typeof res.body.access_token === 'string') return res.body.access_token
  throw new HubLinkError(res.status === 429
    ? 'Portal is rate limiting. Wait a minute, then run connect again.'
    : `Portal gave no token for this Hub (HTTP ${res.status}).`)
}

const OLDER_HUB = 'This Hub does not offer organization access yet. Update it, or make an API key with the ' +
  'inference scope on the Hub and set OLLAMA_HOST=<hub>/api/inference/pool, OLLAMA_API_KEY and OLLAMA_MODEL ' +
  '(docs/operations/HUB_POOL.md).'

const REFUSALS: Readonly<Record<string, string>> = {
  invalid_token: 'The Hub did not accept the Portal sign-in. Run connect again.',
  not_org_member: 'You are not a member of the organization this Hub belongs to.',
  org_access_disabled: 'Access through the organization is turned off on this Hub.',
  email_not_verified: 'Verify your email address on Portal, then run connect again.',
  hub_not_ready: 'The Hub is not ready: pair it and finish setting it up first.',
  rate_limited: 'Too many tries. Wait a minute, then run connect again.',
  membership_unavailable: 'The Hub could not check your membership with Portal.',
}

async function issueKey(ctx: HubContext, hubUrl: string, token: string): Promise<{ apiKey: string; keyPrefix: string; expiresAt: string; poolPath: string }> {
  const res = await call(ctx, `${hubUrl}/api/pool-access/key`, post({ clientName: ctx.clientName }, token))
  const { apiKey, keyPrefix, expiresAt, poolPath } = res.body
  if (res.status === 201 && typeof apiKey === 'string' && apiKey && typeof expiresAt === 'string') {
    return {
      apiKey,
      expiresAt: text(expiresAt) ?? '',
      keyPrefix: text(keyPrefix) ?? '',
      poolPath: typeof poolPath === 'string' && /^(\/[\w-]+)+$/.test(poolPath) ? poolPath : POOL_PATH,
    }
  }
  if (res.status === 404) throw new HubLinkError(OLDER_HUB)
  const error = isRecord(res.body.error) ? res.body.error : {}
  // Through a Hub's public address Cloudflare puts its own text in place of a 429's or a 503's body, so the status says it.
  const code = text(error.code) ?? (res.status === 503 ? 'membership_unavailable' : res.status === 429 ? 'rate_limited' : null)
  const refusal = REFUSALS[code ?? '']
  // Portal may be away for a moment, or may be turning this Hub away: the Hub's own words say which.
  if (code === 'membership_unavailable') {
    throw new HubLinkError(`${refusal} ${text(error.message) ?? 'Try again shortly. If it goes on, check on the Hub that it is still paired.'}`)
  }
  throw new HubLinkError(refusal ?? `The Hub gave no key (HTTP ${res.status}${code ? `, ${code}` : ''}).`)
}

/** Gives a key back. `gone`: the Hub no longer knows it. `unreached`: it may still be good. */
async function deleteKey(ctx: HubContext, link: Pick<HubLink, 'hubUrl' | 'poolUrl' | 'apiKey'>): Promise<'deleted' | 'gone' | 'unreached'> {
  for (const origin of new Set([link.hubUrl, new URL(link.poolUrl).origin])) {
    try {
      const res = await call(ctx, `${origin}/api/pool-access/key`, { method: 'DELETE', ...bearer(link.apiKey) })
      if (res.status === 204) return 'deleted'
      if (res.status === 401) return 'gone'
    } catch { /* try the other address */ }
  }
  return 'unreached'
}

/** Whether the model answers a request with an image in it: `slow` when it did not answer in time. */
async function takesImage(ctx: HubContext, poolUrl: string, apiKey: string, model: string, size: number | null): Promise<'yes' | 'no' | 'slow'> {
  try {
    const res = await call(ctx, `${poolUrl}/api/generate`, post({
      model,
      prompt: 'Reply with OK.',
      images: [TEST_IMAGE],
      stream: false,
      think: false,
      // The window the server asks for, so the model is loaded once for both.
      options: { num_ctx: OLLAMA_NUM_CTX, num_predict: 8 },
    }, apiKey), testImageTimeoutMs(size))
    if (res.status === 200 && typeof res.body.response === 'string') return 'yes'
    ctx.log(`  ${model} did not take it (HTTP ${res.status}).`)
  } catch (error) {
    ctx.log(`  ${messageOf(error)}`)
    if (error instanceof TimedOut) return 'slow'
  }
  return 'no'
}

/**
 * A model of the pool that says it has vision and takes a test image: `wanted`, else the best one there is. The default
 * model comes first, as it is the one Scan's detections were measured with. Where the pool does not list it, a Qwen4
 * build comes before the rest; where it does, the choice is what it was before Qwen4.
 */
async function chooseModel(ctx: HubContext, poolUrl: string, apiKey: string, wanted: string | undefined): Promise<string> {
  const tags = await call(ctx, `${poolUrl}/api/tags`, bearer(apiKey))
  if (tags.status !== 200 || !Array.isArray(tags.body.models)) throw new HubLinkError(`The pool did not list its models (HTTP ${tags.status}).`)
  const sizes = new Map<string, number>()
  const listed: string[] = []
  for (const model of tags.body.models) {
    const name = isRecord(model) ? text(model.name) : null
    // `auto` is the Hub's own pick of a model, which may be one that cannot see.
    if (name === null || withTag(name) === 'auto:latest') continue
    listed.push(name)
    if (isRecord(model) && typeof model.size === 'number') sizes.set(name, model.size)
  }
  const hasDefault = listed.some((name) => withTag(name) === withTag(DEFAULT_MODEL_TAG))
  const rank = (name: string): number => {
    if (!hasDefault && isQwen4Model(name)) return -1
    const at = PREFERRED_MODELS.indexOf(withTag(name))
    return at === -1 ? PREFERRED_MODELS.length : at
  }
  const candidates = wanted === undefined
    ? listed.toSorted((a, b) => rank(a) - rank(b))
    : listed.filter((name) => withTag(name) === withTag(wanted))
  if (wanted !== undefined && candidates.length === 0) {
    throw new HubLinkError(`The Hub's pool does not list "${wanted}". It lists: ${listed.join(', ') || 'no models'}.`)
  }
  let slow = false
  for (const model of candidates) {
    const show = await call(ctx, `${poolUrl}/api/show`, post({ model }, apiKey)).catch(() => null)
    const capabilities = show?.status === 200 && Array.isArray(show.body.capabilities) ? show.body.capabilities : null
    // A model that says what it can do must say vision. One that says nothing is tried only when it was named.
    if (capabilities ? !capabilities.includes('vision') : wanted === undefined) continue
    ctx.log(`Checking ${model} with a test image...`)
    const result = await takesImage(ctx, poolUrl, apiKey, model, sizes.get(model) ?? null)
    if (result === 'yes') return model
    slow ||= result === 'slow'
  }
  const hint = slow ? ' A large model that is not loaded yet can take longer than this: run connect again once the Hub has loaded it.' : ''
  throw new HubLinkError(wanted === undefined
    ? `No vision model in this Hub's pool answered.${hint || ' Install one on the Hub (for example qwen3-vl:4b), then run connect again.'}`
    : slow
    ? `"${wanted}" did not answer the test image in time.${hint}`
    : `"${wanted}" is not a model that takes images here. Choose another with --model.`)
}

// ── Commands ────────────────────────────────────────────────────────────────

export interface ConnectOptions {
  hub?: string
  url?: string
  portal?: string
  model?: string
}

async function connect(ctx: HubContext, options: ConnectOptions): Promise<void> {
  if (ctx.env('HUB_DEVICE_ID')) throw new HubLinkError('This server runs on a Companion Hub and already uses it: there is nothing to connect.')
  const portal = options.portal !== undefined
    ? typedOrigin('--portal', options.portal)
    : typedOrigin('CI_PORTAL_URL', ctx.env('CI_PORTAL_URL') || DEFAULT_PORTAL_URL)
  const given = options.url === undefined ? null : typedOrigin('--url', options.url)
  const previous = await readHubLink(ctx.worldsDir)

  const portalToken = await signIn(ctx, portal)
  const hub = await chooseHub(ctx, await listHubs(ctx, portal, portalToken), options.hub)
  const tailnet = tailnetOrigin(hub.tailnetName)
  const hubUrl = await reachHub(ctx, hub, given, tailnet)
  const key = await issueKey(ctx, hubUrl, await hubToken(ctx, portal, portalToken, hub.deviceId))

  let link: HubLink
  try {
    // Inference goes over the tailnet when the Hub answers there, else to the address that issued the key.
    const asked = given === null && tailnet !== null && tailnet !== hubUrl ? await desktopConfig(ctx, tailnet) : null
    const onTailnet = given === null && tailnet !== null && (tailnet === hubUrl || asked?.config?.deviceId === hub.deviceId)
    const poolOrigin = onTailnet ? tailnet : hubUrl
    const why = !tailnet ? 'the Hub reports no tailnet address'
      : asked?.certificate ? `the Hub's tailnet address has ${asked.certificate.aside}`
      : "the Hub's tailnet address does not answer as this Hub from here"
    ctx.log(onTailnet
      ? `Camera frames will go to the Hub over your tailnet (${poolOrigin}).`
      : given !== null
      ? `Camera frames will go to ${poolOrigin}. Unless that is on your own network or tailnet, they cross the internet.`
      : `Camera frames will cross the internet to ${poolOrigin}: ${why}.`)
    const poolUrl = `${poolOrigin}${key.poolPath}`
    link = {
      version: 1,
      portal,
      deviceId: hub.deviceId,
      hubName: hub.name,
      hubUrl,
      poolUrl,
      apiKey: key.apiKey,
      keyPrefix: key.keyPrefix,
      expiresAt: key.expiresAt,
      model: await chooseModel(ctx, poolUrl, key.apiKey, options.model),
      linkedAt: new Date().toISOString(),
    }
    await writeHubLink(ctx.worldsDir, link).catch((error: unknown) => {
      throw new HubLinkError(`Could not write the link into ${resolve(ctx.worldsDir)} (${(error as NodeJS.ErrnoException).code ?? messageOf(error)}).`)
    })
  } catch (error) {
    // A key that is not kept is given back.
    if (await deleteKey(ctx, { hubUrl, poolUrl: hubUrl, apiKey: key.apiKey }) === 'unreached') {
      ctx.log(`The new key could not be given back: delete "${ctx.clientName}" on "${hub.name}".`)
    }
    if (previous.kind === 'link' && previous.link.deviceId === hub.deviceId) {
      ctx.log('The Hub may have replaced the key of the link kept here: run connect again before you restart the server.')
    }
    throw error
  }

  const replaced = previous.kind === 'link' && previous.link.apiKey !== link.apiKey
  if (replaced && await deleteKey(ctx, previous.link) === 'unreached') {
    ctx.log(`The earlier key for "${previous.link.hubName}" could not be given back: delete it on that Hub.`)
  }
  ctx.log(`Linked to "${hub.name}" with ${link.model}. The link is in ${resolve(ctx.worldsDir, HUB_LINK_FILE)}. ` +
    (replaced
      ? 'Restart the Scan server now: a running one still holds the earlier key.'
      : 'Restart the Scan server to use it: a running one reads the link only when it starts.'))
  const ignored = hubLinkIgnored(ctx.env)
  if (ignored) ctx.log(`Note: the server will not use it, because ${ignored}.`)
}

async function status(ctx: HubContext): Promise<void> {
  const read = await readHubLink(ctx.worldsDir)
  if (read.kind === 'missing') return ctx.log('No Hub link. `npm run hub -- connect` makes one.')
  if (read.kind === 'unusable') throw new HubLinkError(`The Hub link cannot be used (${read.problem}). Run connect again.`)
  const { link } = read
  let pool: string
  try {
    const res = await call(ctx, `${link.poolUrl}/api/tags`, bearer(link.apiKey))
    pool = res.status === 200
      ? 'answers'
      : res.status === 401 || res.status === 403
      ? `refuses the key (HTTP ${res.status}): run connect again`
      : `answers HTTP ${res.status}`
  } catch (error) {
    pool = messageOf(error)
  }
  ctx.log([
    `Hub     ${link.hubName} (${link.deviceId}), signed in through ${link.portal}`,
    `Pool    ${link.poolUrl}: ${pool}`,
    `Model   ${link.model}`,
    `Key     ${link.keyPrefix}..., expires ${link.expiresAt}`,
    `Linked  ${link.linkedAt}`,
  ].join('\n'))
  const ignored = hubLinkIgnored(ctx.env)
  if (ignored) ctx.log(`The server does not use it, because ${ignored}.`)
}

async function disconnect(ctx: HubContext): Promise<void> {
  const read = await readHubLink(ctx.worldsDir)
  if (read.kind === 'missing') return ctx.log('No Hub link to remove.')
  if (read.kind === 'unusable') {
    ctx.log('The link could not be read, so no key was given back. If the Hub still lists one for this machine, delete it there.')
  } else {
    const result = await deleteKey(ctx, read.link)
    ctx.log(result === 'unreached'
      ? `"${read.link.hubName}" did not confirm that the key is deleted, so it stays good until ${read.link.expiresAt}: delete it on the Hub.`
      : `The key is deleted on "${read.link.hubName}".`)
  }
  await fs.rm(join(ctx.worldsDir, HUB_LINK_FILE), { force: true })
  ctx.log('The Hub link is removed. Restart the Scan server.')
}

const USAGE = `Usage: npm run hub -- <command>
  connect [--hub <name|deviceId>] [--url <hub url>] [--portal <url>] [--model <name>]
  status
  disconnect`

/** Runs one command and answers with the exit code. */
export async function runHubCommand(argv: string[], ctx: HubContext): Promise<number> {
  const option = { type: 'string' } as const
  let parsed: { values: ConnectOptions; positionals: string[] }
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { hub: option, url: option, portal: option, model: option } })
  } catch (error) {
    ctx.log(`${messageOf(error)}\n${USAGE}`)
    return 2
  }
  const [command, ...rest] = parsed.positionals
  const run = command === 'connect' ? connect : command === 'status' ? status : command === 'disconnect' ? disconnect : null
  if (!run || rest.length > 0) {
    ctx.log(USAGE)
    return 2
  }
  try {
    await run(ctx, parsed.values)
    return 0
  } catch (error) {
    if (!(error instanceof HubLinkError)) throw error
    ctx.log(error.message)
    return 1
  }
}

/** Asks at the terminal. Open only while asking, so Ctrl+C ends the program the rest of the time. */
async function askAtTerminal(question: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  terminal.on('SIGINT', () => process.exit(130))
  try {
    return await terminal.question(question)
  } finally {
    terminal.close()
  }
}

if (import.meta.main) {
  const worldsDir = process.env.WORLDS_DIR ?? DEFAULT_WORLDS_DIR
  process.exitCode = await runHubCommand(process.argv.slice(2), {
    fetch: (input, init) => fetch(input, init),
    env: (name) => process.env[name],
    log: (line) => console.log(line),
    ask: process.stdin.isTTY ? askAtTerminal : null,
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    worldsDir,
    clientName: clientNameFor(hostname(), worldsDir),
  })
}
