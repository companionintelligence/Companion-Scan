import { defineConfig, normalizePath } from 'vite'
import { appLicence } from './scripts/lib/app-licence.mjs'
import { checkRuntimeAssets } from './scripts/lib/check-runtime-assets.mjs'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import path from 'node:path'
import { describePair, refusal, renewCommandFor, selectCertificate, watchCertificate } from './scripts/lib/tailscale-cert.mjs'
import { isLoopbackAddress, openListenWarning } from './server/listen_host.ts'

// The name used when nothing says what this machine is called: reachable from this machine only. A neutral name,
// never a real machine's (the repository is public). server/origin.ts FALLBACK_HOSTNAME is the same value.
const FALLBACK_HOSTNAME = 'localhost'

// Vite dev/preview port. Same variable name and default as main.ts's read of
// process.env.VITE_PORT — deliberately parallel one-liners (see
// docs/foundation-updates/0002 for the hostname precedent this follows), not a
// shared module.
const VITE_PORT = Number(process.env.VITE_PORT ?? 5173)
// 8th Wall Desktop embeds an HTTP localhost preview. The normal dev server stays on HTTPS.
const desktopPreview = process.env.SCAN_XR_DESKTOP === '1'

/**
 * The HTTPS hostname phones use to reach this dev/preview server.
 * Resolution order (first hit wins):
 *   1. TAILSCALE_HOSTNAME / VITE_HOSTNAME env var
 *   2. `tailscale status --json` → Self.DNSName (works on Linux + macOS CLI installs)
 *   3. a <hostname>.ts.net.crt file sitting in the repo root (tailscale cert output)
 *   4. FALLBACK_HOSTNAME, `localhost`, with one warning: no phone can reach it
 *
 * server/origin.ts resolveHostnameWith is the same algorithm for the server. They are parallel on purpose (Vite's config
 * loader and the server each supply their own probes, docs/factory/foundation-updates/0002): change both.
 */
function resolveHostname(): { hostname: string; source: string } {
  const fromEnv = process.env.TAILSCALE_HOSTNAME ?? process.env.VITE_HOSTNAME
  if (fromEnv) return { hostname: fromEnv, source: 'env' }

  const tailscaleBins = [
    'tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  ]
  for (const bin of tailscaleBins) {
    try {
      const out = execFileSync(bin, ['status', '--json'], { timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] })
      const dns = JSON.parse(out.toString())?.Self?.DNSName
      if (typeof dns === 'string' && dns.length > 0) {
        return { hostname: dns.replace(/\.$/, ''), source: 'tailscale cli' }
      }
    } catch { /* not installed / not running — try next */ }
  }

  try {
    const crt = fs.readdirSync(process.cwd()).find((f) => f.endsWith('.ts.net.crt'))
    if (crt) return { hostname: crt.replace(/\.crt$/, ''), source: 'cert file' }
  } catch { /* unreadable cwd — fall through */ }

  return { hostname: FALLBACK_HOSTNAME, source: 'default' }
}

const { hostname: HOSTNAME, source: HOSTNAME_SOURCE } = resolveHostname()
console.log(`[vite] Hostname: ${HOSTNAME} (via ${HOSTNAME_SOURCE})`)
if (HOSTNAME_SOURCE === 'default') {
  console.warn(
    `[vite] No host name found: TAILSCALE_HOSTNAME and VITE_HOSTNAME are unset, tailscale did not answer, and no ` +
      `*.ts.net.crt file is in the working folder. Using ${FALLBACK_HOSTNAME}, which only this machine can reach: ` +
      'phones cannot connect. Set TAILSCALE_HOSTNAME to this machine\'s tailnet name.',
  )
}

// The API server the proxy forwards to. It listens on 127.0.0.1 unless LISTEN_HOST says otherwise
// (server/listen_host.ts), and the name localhost reaches it there: Node tries each address the name resolves to. The
// name, not the address, because the proxy sends the target's host as the Host header (changeOrigin). With
// APP_BASE_URL unset the API builds its sign-in addresses from the page's host, which the proxy forwards (xfwd, below),
// and from that Host header only when it cannot use the forwarded one (server/forwarded.ts): a sign-in started at
// https://localhost:5173 on this machine then still comes back to localhost, whose cookies the browser holds.
// Overridable so test harnesses can point one Vite instance at an isolated server (e.g.
// API_TARGET=http://localhost:8100), and for a server that LISTEN_HOST put on one other address.
// tests/unit/server/listen_host.test.ts holds the default.
const API_TARGET = process.env.API_TARGET ?? 'http://localhost:8000'
const WS_TARGET = API_TARGET.replace(/^http/, 'ws')

// The HTTPS cert phones get: of the pairs `tailscale cert` left for HOSTNAME, the newest one fit to serve.
// scripts/lib/tailscale-cert.mjs lists the places it looks (they differ per platform) and says what fit means: issued
// for this host, inside its dates, with its own key. `npm run device:preflight` reports on the same choice. The
// tailscaleCertificate plugin below stops `vite` and `vite preview` when every pair for this host is unfit (all
// expired, say), and serves a pair issued or renewed while they run.
const certificate = selectCertificate(HOSTNAME)
const { chosen } = certificate
const tsCert = chosen ? { cert: chosen.cert, key: chosen.key } : null
for (const pair of certificate.pairs) {
  if (pair.status === 'other-host') console.warn(`[vite] Left out a cert: ${describePair(pair, HOSTNAME)}`)
}
if (chosen) {
  console.log('[vite] Using Tailscale HTTPS cert — trusted on all Tailscale devices')
  if (certificate.state === 'expiring') {
    console.warn(`[vite] The cert ${describePair(chosen, HOSTNAME)}. Renew it: ${renewCommandFor(certificate)}`)
  }
} else if (!desktopPreview && certificate.state === 'none') {
  console.warn('[vite] Tailscale cert not found, using self-signed cert (untrusted on iOS)')
  console.warn(`[vite] Run: ${renewCommandFor(certificate)}`)
}

/**
 * Holds `vite` and `vite preview` to the cert chosen above. With HTTPS on (vite.http.config.ts turns it off), a host
 * whose pairs are all unfit stops the start with the command that renews them, rather than handing phones a cert they
 * refuse; `vite build` carries no cert, so it only warns. The places a pair can be are watched, also while Vite serves
 * its self-signed cert, and a pair renewed there, or the first one issued there, reaches new connections through the
 * server's setSecureContext: neither needs a restart. The choice is made again every hour too, so a pair that becomes
 * valid later, or another in place of one that expires, is served the same way. A server left running also warns when
 * the cert it serves enters its last 30 days, and when it expires.
 */
function tailscaleCertificate() {
  type Logger = { info: (message: string) => void; warn: (message: string) => void }
  type TlsServer = {
    setSecureContext?: (options: { cert: Buffer; key: Buffer }) => void
    once: (event: 'close', listener: () => void) => void
  }
  const serve = (httpServer: TlsServer | null, https: unknown, logger: Logger) => {
    if (!https) return
    if (certificate.state === 'blocked') throw new Error(`[vite] ${refusal(certificate)}`)
    if (!httpServer?.setSecureContext) return
    const swapIn = (pair: { cert: Buffer; key: Buffer }) => httpServer.setSecureContext!({ cert: pair.cert, key: pair.key })
    httpServer.once('close', watchCertificate(certificate, swapIn, { log: logger }))
  }
  return {
    name: 'tailscale-certificate',
    configResolved(config: { command: string }) {
      if (config.command === 'build' && certificate.state === 'blocked') console.warn(`[vite] ${refusal(certificate)}`)
    },
    configureServer(server: { httpServer: TlsServer | null; config: { server: { https?: unknown }; logger: Logger } }) {
      serve(server.httpServer, server.config.server.https, server.config.logger)
    },
    configurePreviewServer(server: { httpServer: TlsServer; config: { preview: { https?: unknown }; logger: Logger } }) {
      serve(server.httpServer, server.config.preview.https, server.config.logger)
    },
  }
}

// API routes proxied through Vite so the HTTPS page never makes a
// mixed-content HTTP request to the API port directly.
const PROXIED_ROUTES = [
  '/infer',
  '/health',
  '/capabilities', // GET /capabilities?versions=0, read by the maps for the basemap setting
  '/memory', // GET /memory/status, read by the first-run status rows
  '/upload-scan',
  '/upload-summary',
  '/ingest-video',
  '/ingest-photos',
  '/scans',
  '/process-scan',
  '/projects',
  '/worlds',
  '/scan-locations',
  '/project-locations',
  '/map-tiles', // GET /map-tiles/:z/:x/:y, the map tiles the server fetches when MAP_TILE_SOURCE asks for its proxy
  '/sessions',
  '/jobs',
  '/client-logs',
  '/authenticate',
  '/api/scan',
  '/capture',
  '/api/mcp', // the agent MCP server (server/agent_mcp/), so agents reach it at the page's HTTPS address
  '/api/portal-registration', // CI-Portal's return after pairing, to APP_BASE_URL (server/portal_pairing.ts)
]

// Who the client was, for the API (C-02 of the 2026-12-02 iOS review). With `xfwd` the proxy writes X-Forwarded-For
// (the address its caller connected from), X-Forwarded-Proto (`https`) and X-Forwarded-Host (the name the page was
// opened at). The API believes them from a proxy on this machine (server/forwarded.ts) and uses them for the address it
// sends a sign-in back to, for its per-address budgets and the address the approval page names, for a cookie's Secure
// flag and for the base of share links. Vite would pass on an X-Forwarded-Host the caller sent in place of its own, and
// add its entries after the caller's own X-Forwarded-For and -Proto, so the caller's copies are dropped first: `bypass`
// runs before the proxy, for requests and WebSocket upgrades alike, and returning nothing lets the request through. The
// caller's X-Forwarded-For is not lost: it goes to the API in CALLER_FORWARDED_FOR, the name server/forwarded.ts gives
// it, in place of any copy of that header the caller sent. A caller on this machine may be a tunnel that names its
// client (Tailscale Funnel, ngrok, Caddy) or a relay that names none, whose client wrote the list itself. So the API
// reads on into that list only past a caller listed in HUB_TRUSTED_PROXY_CIDRS. A copy the caller sent is not dropped
// either: it goes on in RELAYED_FORWARDED_FOR (server/forwarded.ts), after whatever the caller sent in that one. The
// desktop app's phone server in front of Vite moves its own caller's list into CALLER_FORWARDED_FOR, so that is where a
// tunnel in front of the phone server names its client. The API never reads RELAYED_FORWARDED_FOR for an address. The
// public gate (SCAN_REQUIRE_AUTH=public, server/public_gate.ts) reads both lists only to refuse an internet client they
// name. The preview server (`vite preview`) takes this proxy too. tests/unit/server/sign_in_vite_server.test.ts runs
// both in front of the real API.
const CALLER_FORWARDED_FOR = 'x-scan-caller-forwarded-for'
const RELAYED_FORWARDED_FOR = 'x-scan-relayed-forwarded-for'
const CLIENT_FORWARDING_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'forwarded']
/** One header as a list. Node joins a repeated header with ", " itself. This joins what it left as an array. */
function listOf(value: unknown): string {
  return Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : ''
}
function moveClientForwarding(req: { headers: Record<string, unknown> }): undefined {
  const sent = listOf(req.headers['x-forwarded-for'])
  const relayed = [req.headers[RELAYED_FORWARDED_FOR], req.headers[CALLER_FORWARDED_FOR]]
    .map(listOf)
    .filter((list) => list.trim() !== '')
    .join(', ')
  delete req.headers[RELAYED_FORWARDED_FOR]
  delete req.headers[CALLER_FORWARDED_FOR]
  if (relayed !== '') req.headers[RELAYED_FORWARDED_FOR] = relayed
  if (sent.trim() !== '') req.headers[CALLER_FORWARDED_FOR] = sent
  for (const name of CLIENT_FORWARDING_HEADERS) delete req.headers[name]
  return undefined
}

const proxy: Record<string, object> = {}
for (const route of PROXIED_ROUTES) {
  proxy[route] = {
    target: API_TARGET,
    changeOrigin: true,
    secure: false,
    xfwd: true,
    bypass: moveClientForwarding,
    configure: (p: { on: (ev: string, cb: (err: Error) => void) => void }) => {
      p.on('error', (err) => console.error(`[vite-proxy-error ${route}]`, err))
    },
  }
}
for (const route of ['/rtc-signal', '/events']) {
  proxy[route] = {
    target: WS_TARGET,
    ws: true,
    changeOrigin: true,
    secure: false,
    xfwd: true,
    bypass: moveClientForwarding,
    configure: (p: { on: (ev: string, cb: (err: Error) => void) => void }) => {
      p.on('error', (err) => console.error(`[vite-proxy-error ${route} ws]`, err))
    },
  }
}

/**
 * GET `url` of the API the proxy forwards to: the status it answers with and its body as JSON (null when it is not
 * JSON). Like the proxy (`secure: false`, above), it takes the self-signed certificate of an API_TARGET on https, which
 * fetch would refuse. Rejects when the API cannot be reached or gives no answer within 5 s.
 */
function askApi(url: URL): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const answered = (response: IncomingMessage) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('error', reject)
      response.on('close', () => {
        if (!response.complete) reject(new Error('the answer was cut short'))
      })
      response.on('end', () => {
        let body: unknown = null
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch { /* not JSON */ }
        resolve({ status: response.statusCode ?? 0, body })
      })
    }
    const signal = AbortSignal.timeout(5_000)
    const request = url.protocol === 'https:'
      ? httpsRequest(url, { signal, rejectUnauthorized: false }, answered)
      : httpRequest(url, { signal }, answered)
    request.on('error', reject)
    request.end()
  })
}

/**
 * Whether the API the proxy forwards to lets anyone at the scan and Place routes with no account, or null when it gives
 * no clear answer. Asked of the API rather than read from this process's environment: under npm start the API reads
 * .env and Vite does not. API_TARGET can also name a server with settings of its own. It asks GET /authenticate/status
 * (the route the app asks too) whether sign-in is on. With sign-in off it asks GET /project-locations, a route the
 * session guard covers, as src/ui/server-library.ts does: a 401 there is SCAN_REQUIRE_AUTH=1, which keeps every caller
 * out with sign-in off, so the routes are not open (main.ts SESSION_GUARD_ON, the rule the API's own warning follows).
 * An API that cannot be reached yet is asked again every 2 s until `stopped()`, since npm start runs both at once. An
 * API_TARGET that is no URL (127.0.0.1:8000, with no scheme) gives null at once. The proxy cannot reach that API either.
 * A throw here would stop Vite, which runs on with such a target.
 */
async function apiOpenToAnyone(stopped: () => boolean): Promise<boolean | null> {
  let status: URL
  let guarded: URL
  try {
    status = new URL('/authenticate/status', API_TARGET)
    guarded = new URL('/project-locations', API_TARGET)
  } catch {
    return null
  }
  const ok = (code: number) => code >= 200 && code < 300
  while (!stopped()) {
    try {
      const signIn = await askApi(status)
      const enabled = ok(signIn.status) ? (signIn.body as { enabled?: unknown } | null)?.enabled : undefined
      if (typeof enabled !== 'boolean') return null
      if (enabled || stopped()) return false
      const probe = await askApi(guarded)
      return probe.status === 401 ? false : ok(probe.status) ? true : null
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 2_000).unref())
    }
  }
  return null
}

/**
 * The start-up warning the API server gives for its own port (server/listen_host.ts openListenWarning), given by Vite for
 * the page port. `vite --host` (npm start) and `vite preview --host` (cscan-web) listen on every interface and forward
 * the scan and Place routes, so with sign-in off anyone who reaches this port can read and delete every scan, while the
 * API on 127.0.0.1 sees nothing to warn about at its own port. Off the loopback address, Vite asks the API whether those
 * routes are open (sign-in off and no SCAN_REQUIRE_AUTH=1) and warns once if they are.
 * tests/unit/server/page_listen_warning_vite_server.test.ts runs both servers.
 */
function openPageWarning() {
  type Logger = { warn: (message: string) => void }
  type HttpServer = {
    address: () => { address: string; port: number } | string | null
    once: (event: 'listening' | 'close', listener: () => void) => unknown
  }
  const watch = (httpServer: HttpServer | null, logger: Logger) => {
    if (!httpServer) return
    let closed = false
    httpServer.once('close', () => { closed = true })
    httpServer.once('listening', () => {
      const address = httpServer.address()
      if (address === null || typeof address === 'string' || isLoopbackAddress(address.address)) return
      void apiOpenToAnyone(() => closed).then((open) => {
        const warning = open === true ? openListenWarning(address.address, address.port, false, 'page') : null
        if (warning && !closed) logger.warn(`[vite] ${warning}`)
      })
    })
  }
  return {
    name: 'open-page-warning',
    configureServer(server: { httpServer: HttpServer | null; config: { logger: Logger } }) {
      watch(server.httpServer, server.config.logger)
    },
    configurePreviewServer(server: { httpServer: HttpServer; config: { logger: Logger } }) {
      watch(server.httpServer, server.config.logger)
    },
  }
}

// What Vite's file server refuses (403). The API server keeps its data in the folder Vite serves: scans/, worlds/,
// summaries/ and projects.json in the repo root are the defaults of SCANS_DIR, WORLDS_DIR, SUMMARIES_DIR and
// PROJECTS_FILE (server/main.ts). The proxy above sends /scans and /worlds to the API server, which asks for a member
// token, but a proxy route matches the address as sent, case for case and before percent-decoding, and /summaries is
// not proxied at all. Every other spelling reached the file server, which decodes the address before it opens a file:
// /%77orlds/default.json opened worlds/default.json on every OS, and on a case-insensitive disk (macOS, Windows)
// /Worlds/default.json did too. It handed them to anyone who could reach the port. So the file server refuses those
// names in the repo root itself, in each spelling a case-insensitive disk opens as the same name, and with them
// test:box's .test-run/ (the same data, under test), .runtime/ (the records of the API server's running workers, each
// with its command line, scan and session paths among them: WORKER_GROUPS_DIR, server/subprocess.ts) and the secrets a
// machine can keep inside the repo: .mcp.local.json and .claude/ in its root, and in any folder the Android release signing files (mobile/android/keystore.properties
// holds the keystore's passwords, beside *.jks or *.keystore keystores; see mobile/README.md, "Publishing") and the key
// that signs sign-in sessions (.session-secret, which the server keeps in the worlds folder: server/session_secret.ts),
// with the Hub link beside it (.hub-link, which holds an API key: server/hub_link.ts).
// Certificates, keys, .env files and .git are on Vite's own list, kept below. A data folder one of those variables
// moves elsewhere inside the repo is not covered, those two files aside. tests/unit/node/wp-vite-file-server.test.ts
// holds this list, and plants a file wherever server/main.ts keeps data by default, so a default that moves, or a new
// one, fails it.

// Letters a case-insensitive disk opens as an ASCII letter, or a pair of them, that picomatch's `nocase` (how Vite
// matches server.fs.deny) does not: APFS folds case the Unicode way, so ſ is s, the Kelvin sign is k, ß is ss and ﬁ
// is fi; NTFS compares upper case, so ı is I.
const FOLDS_TO_ASCII: Record<string, string> = {
  s: 'ſ', k: '\u212A', i: 'ı', ss: 'ßẞ', st: 'ﬅﬆ', ff: 'ﬀ', fi: 'ﬁ', fl: 'ﬂ', ffi: 'ﬃ', ffl: 'ﬄ',
}
const FOLDED_RUNS = Object.keys(FOLDS_TO_ASCII).filter((run) => run.length > 1)

/** A folded run as a glob; or one character as a glob that matches its folds too, or escaped so it reads as itself. */
function foldedPiece(text: string): string {
  const folds = FOLDS_TO_ASCII[text.toLowerCase()]
  if (text.length > 1) return `[${folds}]`
  return folds ? `[${text}${folds}]` : text.replace(/[\\*?[\]{}()!+@|,"^$]/, '\\$&')
}

/** Every way to write `stretch` as single characters and folded runs, each as a glob. */
function foldedSpellings(stretch: string): string[] {
  if (stretch === '') return ['']
  const runs = FOLDED_RUNS.filter((run) => stretch.toLowerCase().startsWith(run)).map((run) => stretch.slice(0, run.length))
  return [stretch[0]!, ...runs].flatMap((head) => foldedSpellings(stretch.slice(head.length)).map((rest) => foldedPiece(head) + rest))
}

/** A glob that matches `text`, read literally, in every spelling the folds above make of it. */
function foldedGlob(text: string): string {
  let glob = ''
  for (let start = 0; start < text.length;) {
    // Folded runs can overlap (ffi is ff + i, or f + fi): spell out the whole stretch they cover at once.
    let end = start + 1
    for (let at = start; at < end; at++) {
      for (const run of FOLDED_RUNS) {
        if (text.slice(at, at + run.length).toLowerCase() === run) end = Math.max(end, at + run.length)
      }
    }
    const spellings = foldedSpellings(text.slice(start, end))
    glob += spellings.length === 1 ? spellings[0] : `{${spellings.join(',')}}`
    start = end
  }
  return glob
}

// The repo root, as the file server spells the paths it checks; folded too, since /@fs/ lets a request spell it.
const SERVED_ROOT = foldedGlob(normalizePath(process.cwd()))
const FILE_SERVER_DENY = [
  // Vite's own list, the default of server.fs.deny, which setting the option replaces...
  '.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**',
  // ...and two of its names under a fold: a key file spelled with the Kelvin sign, .git with a dotless i.
  `*.${foldedGlob('key')}`,
  `**/.${foldedGlob('git')}/**`,
  // Each name in the repo root with anything after it (projects.json.bak, or worlds. that Windows opens as worlds),
  // and everything under it.
  ...['scans', 'worlds', 'summaries', 'projects.json', '.test-run', '.runtime', '.mcp.local.json', '.claude']
    .map((name) => `${SERVED_ROOT}/${foldedGlob(name)}*{,/**}`),
  // Windows also opens a name by its short 8.3 alias (SUMMAR~1 is summaries, ENV~1 is .env, GIT~1 is .git): any name
  // in the repo root with a ~ and a digit in it, and everything under it.
  `${SERVED_ROOT}/*~[0-9]*{,/**}`,
  // Android release signing, in any folder: a pattern with no slash in it is matched against every folder's names
  // (Vite puts **/ before it). keystore.properties and the keystores, each with anything after it, as above.
  `${foldedGlob('keystore.properties')}*`,
  ...['jks', 'keystore'].map((extension) => `*.${foldedGlob(extension)}*`),
  // The session key, in any folder, with anything after it: worlds/ above holds it, and so may a WORLDS_DIR elsewhere.
  `${foldedGlob('.session-secret')}*`,
  // The Hub link beside it, the same, and the temp file it is first written to.
  `${foldedGlob('.hub-link')}*`,
]

// main.ts's static handler rewrites `/editor` (the editor's canonical
// URL — see README.md, docs/product/UX_FLOW.md) to viewer.html; Vite's dev and preview servers have
// no equivalent, so the same URL falls through to the SPA fallback (index.html,
// the scanner start screen) instead. Mirror the rewrite here so `/editor` works
// identically on `vite dev`, `vite preview` (what the systemd and launchd installs run) and the
// server's production static handler.
/**
 * `/editor`, `/editor/`, either with a query: viewer.html with that query; null for any other path. The same rule as
 * rewriteEditorPath in server/wp-a-static.ts, which main.ts's static handler uses. This is a copy, not an import, because
 * the Docker image builds the bundle in a stage that has none of server/ but listen_host.ts (Dockerfile, stage `web`), as
 * with resolveHostname.
 * tests/unit/server/server_core_editor_route.test.ts holds the two bodies equal.
 */
function rewriteEditorPath(pathWithQuery: string): string | null {
  const query = pathWithQuery.indexOf('?')
  const pathname = query === -1 ? pathWithQuery : pathWithQuery.slice(0, query)
  if (pathname !== '/editor' && pathname !== '/editor/') return null
  return `/viewer.html${query === -1 ? '' : pathWithQuery.slice(query)}`
}

function rewriteEditorRoute() {
  type Middleware = (req: { url?: string }, res: unknown, next: () => void) => void
  type Server = { middlewares: { use: (fn: Middleware) => void } }
  const rewrite: Middleware = (req, _res, next) => {
    // The rule main.ts's static handler applies (rewriteEditorPath above): `/editor`, `/editor/`, either with a query.
    const rewritten = rewriteEditorPath(req.url ?? '')
    if (rewritten) req.url = rewritten
    next()
  }
  // Both hooks add the middleware before Vite's own static files and SPA fallback. `vite preview` has its own hook:
  // without it, the built app answered /editor, and so every view, comment and edit link, with the scanner.
  return {
    name: 'rewrite-editor-route',
    configureServer(server: Server) { server.middlewares.use(rewrite) },
    configurePreviewServer(server: Server) { server.middlewares.use(rewrite) },
  }
}

// main.ts's static handler sends every page with two headers that let only this server's own pages show it in a frame
// (staticFrameHeaders in server/wp-a-static.ts). Another app under the same Hub domain is same-site, so a hidden frame of
// Home or the editor would carry the owner's session. Clicks steered onto it could copy an editor link or delete a
// scan. `vite preview` serves every page under the systemd and launchd installs. The dev server (`npm start`) serves
// every page on a developer's machine. Both send the same two on each answer that is a page: a file of the bundle or the
// repo, /editor and the page fallback alike. A script, a picture or a stylesheet carries neither, as on the static
// handler. A page the API answers through the proxy that has a framing rule of its own keeps it (the code sign-in's pages
// refuse every frame). The dev server for 8th Wall Desktop (SCAN_XR_DESKTOP=1, scripts/serve-8thwall.mjs) sends none: the
// desktop app shows it in a frame of its own. A copy of the server's two values, as rewriteEditorPath is above.
// tests/unit/server/static_page_framing.test.ts holds them equal.
const PAGE_FRAME_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': "frame-ancestors 'self'",
  'X-Frame-Options': 'SAMEORIGIN',
}
// Vite serves the pairing page itself, from the bundle or the repo, so the rule qr_sign_in.ts sets over the static
// handler's answer for it never reaches it through the proxy. This is a copy of that rule, which refuses every frame: a
// hidden frame of it could steer the owner's click onto Approve. The same test holds it equal to the API's answer for
// /pair.html.
const PAIRING_PAGE_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
}

/**
 * The files an address can name under `dir`, as Vite opens them. Its file server (sirv) decodes the address with decodeURI,
 * drops a trailing slash and joins it to the folder; its page handler decodes with decodeURIComponent. So `//pair.html`,
 * /pair%2Ehtml, /pair.html/ and /x/../pair.html all name pair.html. By the time a head goes out, /editor and the page
 * fallback have made the address the page's own file.
 */
function servedFiles(dir: string, url: string): string[] {
  const raw = url.split('?')[0] ?? ''
  const names = [decodeURI, decodeURIComponent].map((decode) => {
    try { return decode(raw) } catch { return raw }
  })
  return [...new Set(names.map((name) => path.join(dir, name.replace(/\/$/, ''))))]
}

/**
 * Whether `file` opens `page`. The page's own path always does. For any other, the filesystem says whether the two are one
 * file (device and inode), so a disk that ignores case, a link and any spelling Vite resolves count with no list of
 * spellings kept here.
 */
function sameFile(file: string, page: string): boolean {
  try {
    const [opened, wanted] = [fs.statSync(file, { bigint: true }), fs.statSync(page, { bigint: true })]
    if (!opened.isFile()) return false
    // Opened by its own path, it is the page even on a filesystem with no inode numbers.
    if (path.resolve(file) === path.resolve(page)) return true
    // A filesystem with no inode numbers reports 0 for every file, which would make any two files one.
    return opened.ino !== 0n && opened.dev === wanted.dev && opened.ino === wanted.ino
  } catch {
    return false
  }
}

function pageFrameHeaders() {
  type Reply = {
    statusCode: number
    getHeader(name: string): unknown
    setHeader(name: string, value: string): void
    writeHead(...args: unknown[]): unknown
  }
  type Middleware = (req: { url?: string }, res: Reply, next: () => void) => void
  type Server = { middlewares: { use: (fn: Middleware) => void } }
  let root = ''
  let outDir = ''
  // `pages` is the folder the server reads pages from: the repo for the dev server, the bundle for `vite preview`. `raw` is
  // the folder the dev server's /@fs/ route reads from, the filesystem's root. That route has taken /@fs off the address
  // by the time a head goes out, so /@fs/<repo>/pair.html reaches writeHead as the file's absolute path.
  const frameRule = (pages: () => string, raw?: () => string): Middleware => (req, res, next) => {
    const writeHead = res.writeHead
    // Every answer's head goes out through writeHead: sirv's with its headers in the call, the others' set before it
    // (an answer that only calls end() reaches it too). Whether it is a page is known only then.
    res.writeHead = function (this: Reply, ...args: unknown[]) {
      const given = args.slice(1).find((arg) => typeof arg === 'object' && arg !== null && !Array.isArray(arg)) as
        Record<string, unknown> | undefined
      const header = (name: string) => res.getHeader(name)
        ?? Object.entries(given ?? {}).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1]
      const files = [pages(), ...(raw ? [raw()] : [])].flatMap((folder) => servedFiles(folder, req.url ?? ''))
      // A 304 names no type. The browser keeps the headers of the copy it holds, so a page's 304 carries the rule too,
      // or a copy from before it stays frameable: Home's ETag is a hash of its content, the same after a rebuild.
      const status = typeof args[0] === 'number' ? args[0] : res.statusCode
      const page = /^text\/html\b/i.test(String(header('Content-Type') ?? ''))
        || (status === 304 && files.some((file) => file.toLowerCase().endsWith('.html')))
      if (page && Object.keys(PAGE_FRAME_HEADERS).every((name) => header(name) === undefined)) {
        const pairing = path.join(pages(), 'pair.html')
        const rule = files.some((file) => sameFile(file, pairing)) ? PAIRING_PAGE_HEADERS : PAGE_FRAME_HEADERS
        for (const [name, value] of Object.entries(rule)) res.setHeader(name, value)
      }
      return writeHead.apply(this, args)
    }
    next()
  }
  // Ahead of the proxy and Vite's own static files, page fallback and index.html, so it sees every answer they send.
  return {
    name: 'page-frame-headers',
    configResolved(config: { root: string; build: { outDir: string } }) {
      root = config.root
      outDir = path.resolve(config.root, config.build.outDir)
    },
    configureServer(server: Server) {
      if (!desktopPreview) server.middlewares.use(frameRule(() => root, () => path.parse(root).root))
    },
    configurePreviewServer(server: Server) { server.middlewares.use(frameRule(() => outDir)) },
  }
}

// The native shell (mobile/) is built with VITE_DISABLE_PWA set. A WKWebView custom
// scheme cannot register a service worker, so that build leaves out the worker, the
// manifest and the link to the manifest. The hosted web build never sets the variable.
function pwaSwitch() {
  const off = Boolean(process.env.VITE_DISABLE_PWA)
  let outDir = ''
  return {
    name: 'pwa-switch',
    configResolved(config: { root: string; build: { outDir: string } }) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    transformIndexHtml(html: string) {
      return off ? html.replace(/<link rel="manifest"[^>]*>\s*/g, '') : html
    },
    closeBundle() {
      if (!off) return
      for (const file of ['sw.js', 'manifest.json']) fs.rmSync(path.join(outDir, file), { force: true })
    },
  }
}

// A build that forces its AR runtime (VITE_AR_RUNTIME, which scripts/native/build-web.mjs sets from
// --ar-runtime) names it in a meta tag at the top of each page's <head>. index.html's engine loader is a
// plain script that runs before any module, so it cannot read import.meta.env: it reads this tag, and
// requests no xr.js in a build that forces WebXR, whose bundle leaves the engine out
// (src/ar/engine-state.ts). The value is the one import.meta.env carries, so the loader and main.ts agree.
function forcedRuntimeMeta() {
  let runtime: string | undefined
  return {
    name: 'forced-ar-runtime',
    configResolved(config: { env: Record<string, unknown> }) {
      const value = config.env.VITE_AR_RUNTIME
      runtime = typeof value === 'string' && value ? value : undefined
    },
    transformIndexHtml() {
      return runtime
        ? [{ tag: 'meta', attrs: { name: 'scan-ar-runtime', content: runtime }, injectTo: 'head-prepend' as const }]
        : []
    },
  }
}

// The native apps' third-party notices list each npm package in the bundle
// (scripts/native/third-party-notices.mjs). scripts/native/build-web.mjs sets
// NATIVE_BUNDLE_REPORT to a file, and this plugin writes the module ids of the main
// build and of the worker builds into it. The hosted web build never sets it, and
// then the plugin is not added at all.
const BUNDLE_REPORT = process.env.NATIVE_BUNDLE_REPORT
const bundledModules = new Set<string>()
function bundleReport(file: string) {
  return {
    name: 'native-bundle-report',
    generateBundle(_options: unknown, bundle: Record<string, { type: string, moduleIds?: string[], modules?: Record<string, unknown> }>) {
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue
        for (const id of output.moduleIds ?? Object.keys(output.modules ?? {})) {
          if (!id.startsWith('\0')) bundledModules.add(id)
        }
      }
      fs.writeFileSync(file, JSON.stringify({ modules: [...bundledModules].sort() }, null, 2))
    },
  }
}

export default defineConfig({
  resolve: {
    alias: {
      // The recognizer's ORT version differs from the inference worker's /ort/ pair.
      'scan-whisper': path.resolve('node_modules/@huggingface/transformers/dist'),
      // Vite emits workers even for a runtime-disabled dynamic import. Keep
      // the downloadable engines and their dependencies out of store bundles.
      ...(process.env.VITE_DISABLE_PWA ? { './voice/models.ts': path.resolve('src/agents/voice/models.native.ts') } : {}),
    },
  },
  plugins: [
    // These dynamically loaded files never appear in the JS module graph.
    {
      name: 'scan-runtime-assets',
      apply: 'build',
      writeBundle(output, bundle) {
        if (!output.dir) return
        checkRuntimeAssets(process.cwd(), output.dir, process.env.VITE_DISABLE_PWA !== '1')
        if (process.env.VITE_DISABLE_PWA) return

        // A first visit loads the entry modules before the new worker is in control.
        // Precache the scanner and local room editors with their static imports, including
        // the main chunk chosen by index.html after its simulation check.
        const files = new Set<string>()
        function visit(file: string) {
          if (files.has(file)) return
          const item = bundle[file]
          if (!item || item.type !== 'chunk') return
          files.add(file)
          for (const child of item.imports) visit(child)
        }
        for (const [file, item] of Object.entries(bundle)) {
          if (item.type === 'chunk' && (item.name === 'main' || item.name === 'scanner' ||
              item.name === 'roomProposal' || item.name === 'roomCompare' ||
              item.facadeModuleId?.endsWith('/src/viewer/proposal/trained-stage.ts') ||
              item.facadeModuleId?.endsWith('/src/main.ts'))) visit(file)
          if (item.type === 'asset' && file.endsWith('.css')) files.add(file)
        }
        const paths = [...files].filter(f => /^assets\/[A-Za-z0-9_.-]+\.(js|css)$/.test(f)).sort()
        if (!paths.some(f => f.endsWith('.js'))) throw new Error('Missing offline scanner entry')
        const worker = path.join(output.dir, 'sw.js')
        const source = fs.readFileSync(worker, 'utf8')
        const marker = '// BUILD_SCANNER_SHELL'
        if (!source.includes(marker)) throw new Error('Missing scanner precache marker')
        fs.writeFileSync(worker, source.replace(marker, 'APP_SHELL.push(...' + JSON.stringify(paths.map(p => '/' + p)) + ')'))
      },
    },
    ...(!desktopPreview ? [tailscaleCertificate()] : []),
    ...(!desktopPreview && !tsCert ? [basicSsl()] : []),
    // Companion Scan's licence at /LICENSE.txt, for Legal notices (src/ui/legal-notices.ts).
    appLicence(),
    rewriteEditorRoute(), pageFrameHeaders(), pwaSwitch(), openPageWarning(),
    forcedRuntimeMeta(),
    ...(BUNDLE_REPORT ? [bundleReport(BUNDLE_REPORT)] : []),
  ],
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(process.cwd(), 'index.html'),
        ...(process.env.VITE_DISABLE_PWA ? {} : { pair: path.resolve(process.cwd(), 'pair.html') }),
        scanner: path.resolve(process.cwd(), 'scanner.html'),
        viewer: path.resolve(process.cwd(), 'viewer.html'),
        explore: path.resolve(process.cwd(), 'explore.html'),
        roomProposal: path.resolve(process.cwd(), 'room-proposal.html'),
        roomCompare: path.resolve(process.cwd(), 'room-compare.html'),
        // "Connect an AI agent": setup for the agent MCP server (src/agents/), linked from the editor's Share.
        agents: path.resolve(process.cwd(), 'agents.html'),
        webxr: path.resolve(process.cwd(), 'webxr.html'),
        locar: path.resolve(process.cwd(), 'locar.html'),
        locarViewer: path.resolve(process.cwd(), 'locar-viewer.html'),
        // The headset's pages: its entry (/webxr.html's probe, a camera prompt answered before the session, then scene
        // mode) and its world editor. No page links to them, and a phone app has no headset to run them on, so the mobile
        // build leaves them out (NATIVE_NO_HEADSET_PAGES, set by scripts/native/build-web.mjs).
        ...(process.env.NATIVE_NO_HEADSET_PAGES ? {} : {
          quest: path.resolve(process.cwd(), 'quest.html'),
          xrWorld: path.resolve(process.cwd(), 'xr-world.html'),
        }),
        // The two 8th Wall diagnostics are device-test pages that no page links to. A native build
        // (VITE_DISABLE_PWA, set only by scripts/native/build-web.mjs) leaves them out, so their script
        // chunks never ride along into an APK or an installer. build-web.mjs's DEV_PAGES still deletes
        // any of their HTML that reaches the output.
        ...(process.env.VITE_DISABLE_PWA ? {} : {
          arHittestSphere: path.resolve(process.cwd(), 'ar-hittest-sphere.html'),
          arGroundAnchor: path.resolve(process.cwd(), 'ar-ground-anchor.html'),
        }),
      },
    },
  },
  server: {
    host: desktopPreview ? 'localhost' : '0.0.0.0',
    port: VITE_PORT,
    // No Tailscale certificate: left unset, and basicSsl() above fills in a self-signed one.
    https: desktopPreview ? undefined : tsCert ?? undefined,
    allowedHosts: [HOSTNAME],
    // Tell HMR client to use the Tailscale hostname so iPhones can reach the
    // WebSocket. Without this, Vite falls back to localhost which is unreachable
    // on the device. Port is left unset so it tracks whatever port Vite starts on
    // (VITE_PORT, or the next free port if that one is busy).
    hmr: desktopPreview ? true : { host: HOSTNAME },
    proxy,
    // Vite answers no CORS itself, so a request to a proxied route gets the API server's answer: the shells'
    // origins (capacitor://localhost, https://localhost, tauri://localhost, http(s)://tauri.localhost), the
    // tailnet name and APP_BASE_URL, and localhost or LAN pages only with ALLOW_DEV_ORIGINS=1 (server/origin.ts).
    // Vite's own answer came first and admitted any localhost origin on any port, a page the API refuses, and the
    // API's Access-Control-Allow-Credentials then let it read the reply (S-09 of the 2026-12-02 iOS review).
    // `vite preview` takes this setting too. The pages Vite serves call these routes from their own origin.
    cors: false,
    // The API server's data and this machine's secrets, refused under any spelling: FILE_SERVER_DENY above.
    fs: { deny: FILE_SERVER_DENY },
    // These are runtime data stores written by the API server (uploaded scans,
    // optimized GLBs/LODs, world state) and served to the browser through the
    // proxy above — never imported into Vite's module graph. Watching them is
    // pure waste, and under a test:box run the optimize pipeline writes enough
    // .opt.glb/LOD files to blow past the inotify watch limit and kill the dev
    // server (ENOSPC). Ignore them so the watcher only tracks real source.
    watch: {
      ignored: [
        '**/.test-run/**',
        '**/android-xr/**/build/**',
        '**/mobile/android/**/build/**',
        '**/meta/**/build/**',
        '**/desktop/src-tauri/target/**',
        '**/.runtime/**',
        '**/scans/**',
        '**/worlds/**',
        '**/summaries/**',
      ],
    },
  },
  // `vite preview` (production bundle) inherits server.https/proxy/host; pin the
  // port so the systemd unit and phones always find it at VITE_PORT.
  preview: {
    port: VITE_PORT,
    strictPort: true,
    allowedHosts: [HOSTNAME],
  },
  worker: {
    format: 'es',
    ...(BUNDLE_REPORT ? { plugins: () => [bundleReport(BUNDLE_REPORT)] } : {}),
  },
  optimizeDeps: {
    // Workers import this subpath lazily. Discovering it on the first mask
    // would trigger a full Vite reload and discard the open editor dialog.
    include: ['onnxruntime-web/webgpu'],
    exclude: ['@huggingface/transformers'],
  },
})
