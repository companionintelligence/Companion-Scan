/**
 * Vite answers no CORS itself, so on every route it forwards the API server's answer stands (S-09 of the 2026-12-02 iOS
 * review).
 *
 * vite.config.ts set server.cors to Vite's own localhost pattern and the shells' origins, and Vite's CORS middleware
 * runs before its proxy. A page at http://evil.localhost:1234 (any *.localhost name, 127.0.0.1 or [::1], on any port)
 * got Vite's own 204 to its preflight, and on a plain GET Vite's Access-Control-Allow-Origin went out beside the API's
 * Access-Control-Allow-Credentials, so the page could read the reply sent with the visitor's cookie. The API refuses
 * that origin (server/origin.ts). server.cors is now false, and `vite preview` takes the same setting.
 *
 * The real API server runs behind Vite here (tests/unit/server/server_core_harness.ts), with sign-in off as a stock
 * install has it and the tailnet name scan.test, and Vite runs from the repo's vite.config.ts on a free port, as
 * wp-vite-file-server.test.ts starts it. Each request carries the Origin a browser would send. A refused origin gets no
 * Access-Control-Allow-Origin, from the preflight or from the request; the shells' origins and the tailnet page's get
 * the API's answer, credentials included.
 *
 * Runs with `npm run test:wave` (the wp- prefix), or alone:
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/wp-vite-cors.test.ts
 */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { type AddressInfo, createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, loadConfigFromFile, preview, resolveConfig, type InlineConfig } from 'vite'
import { type RunningServer, startServer } from '../server/server_core_harness.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

/**
 * A port nothing listens on now: the one the system hands out for port 0, given back at once. Vite's dev server cannot
 * be given port 0 itself: it reads 0 as no port and takes 5173 (`startServer` in Vite's node chunk), the port a Mac's
 * own Scan server serves on. So the dev server gets this port, with strictPort, and fails rather than move.
 */
async function freePort(): Promise<number> {
  const probe = createNetServer()
  await new Promise<void>((done, fail) => {
    probe.once('error', fail)
    probe.listen(0, '127.0.0.1', () => done())
  })
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((done) => probe.close(() => done()))
  return port
}
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'vite-cors-')))

/** Pages the API refuses with ALLOW_DEV_ORIGINS unset, each of which Vite's own pattern admitted. */
const REFUSED = [
  'http://evil.localhost:1234',
  'https://evil.localhost',
  'http://a.b.localhost:5173',
  'http://localhost:8080',
  'http://127.0.0.1:9999',
  'http://[::1]:3000',
]
/** The shells' origins, and a page on the API's tailnet name (scan.test, the harness's) on Vite's port. */
const ADMITTED = [
  'capacitor://localhost',
  'https://localhost',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'https://scan.test:5173',
]

let api: RunningServer
before(async () => {
  api = await startServer()
  // The config reads these when it is evaluated: a host name given, so no tailscale CLI is asked and no machine's own
  // certificate is found, and the API server above as the proxy's target.
  process.env.TAILSCALE_HOSTNAME = '127.0.0.1'
  process.env.API_TARGET = `http://127.0.0.1:${api.port}`
})
after(async () => {
  await api?.stop()
  rmSync(SCRATCH, { recursive: true, force: true })
})

/** A scratch stand-in for the repo root, with a page, so nothing is written into this checkout. */
function standIn(name: string): string {
  const root = join(SCRATCH, name)
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>stand-in</title>\n')
  return root
}

/** The repo's vite.config.ts, evaluated with `cwd` as the working folder. */
async function repoConfigIn(cwd: string): Promise<InlineConfig> {
  const before = process.cwd()
  process.chdir(cwd)
  try {
    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, join(ROOT, 'vite.config.ts'), ROOT, 'silent')
    assert.ok(loaded, 'vite.config.ts loads')
    return loaded.config
  } finally {
    process.chdir(before)
  }
}

interface Answer { status: number; headers: Record<string, string | string[] | undefined>; body: string }

/** `method` `path` with `headers`, over HTTPS with the self-signed certificate. */
function send(port: number, method: string, path: string, headers: Record<string, string>): Promise<Answer> {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers, rejectUnauthorized: false }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    req.on('error', fail)
    req.end()
  })
}

const preflight = (port: number, origin: string) => send(port, 'OPTIONS', '/projects', {
  Origin: origin,
  'Access-Control-Request-Method': 'POST',
  'Access-Control-Request-Headers': 'content-type',
})
const read = (port: number, origin: string) => send(port, 'GET', '/projects', { Origin: origin })

async function assertRefused(port: number, origins: string[]): Promise<void> {
  for (const origin of origins) {
    for (const [what, answer] of [['preflight', await preflight(port, origin)], ['GET', await read(port, origin)]] as const) {
      assert.equal(answer.headers['access-control-allow-origin'], undefined,
        `${what} from ${origin}: no Access-Control-Allow-Origin, as the API answers it (got ${answer.headers['access-control-allow-origin']})`)
    }
  }
}

async function assertAdmitted(port: number, origins: string[]): Promise<void> {
  for (const origin of origins) {
    const pre = await preflight(port, origin)
    assert.equal(pre.status, 204, `preflight from ${origin}`)
    assert.equal(pre.headers['access-control-allow-origin'], origin, `preflight from ${origin}`)
    assert.equal(pre.headers['access-control-allow-credentials'], 'true', `preflight from ${origin}`)
    assert.match(String(pre.headers['access-control-allow-methods']), /POST/, `preflight from ${origin}`)
    const got = await read(port, origin)
    assert.equal(got.status, 200, `GET from ${origin}: ${got.body.slice(0, 200)}`)
    assert.ok(Array.isArray(JSON.parse(got.body)), `GET from ${origin} is the API's answer`)
    assert.equal(got.headers['access-control-allow-origin'], origin, `GET from ${origin}`)
    assert.equal(got.headers['access-control-allow-credentials'], 'true', `GET from ${origin}`)
  }
}

test('the config turns Vite\'s own CORS off, for `vite` and for `vite preview`', async () => {
  const root = standIn('resolved')
  const config = await repoConfigIn(root)
  assert.equal(config.server?.cors, false)
  const serve = await resolveConfig({ ...config, configFile: false, root, logLevel: 'silent' }, 'serve')
  assert.equal(serve.server.cors, false, '`vite`')
  assert.equal(serve.preview.cors, false, '`vite preview` takes the server\'s setting')
})

test('`vite`: a page the API refuses gets no CORS answer through the proxy; the shells and the tailnet page get the API\'s', async () => {
  const root = standIn('dev')
  const config = await repoConfigIn(root)
  const server = await createServer({
    ...config,
    configFile: false,
    root,
    cacheDir: join(SCRATCH, 'cache-dev'),
    logLevel: 'silent',
    clearScreen: false,
    optimizeDeps: { ...config.optimizeDeps, noDiscovery: true, include: [] },
    server: { ...config.server, host: '127.0.0.1', port: await freePort(), strictPort: true, watch: null, hmr: false },
  })
  await server.listen()
  try {
    const port = (server.httpServer!.address() as AddressInfo).port
    await assertRefused(port, REFUSED)
    await assertAdmitted(port, ADMITTED)
  } finally {
    await server.close()
  }
})

test('`vite preview` (cscan-web, on Linux and on a Mac) leaves CORS to the API too', async () => {
  const root = standIn('preview')
  const outDir = join(SCRATCH, 'preview-dist')
  mkdirSync(outDir)
  writeFileSync(join(outDir, 'index.html'), '<!doctype html><title>built</title>\n')
  const config = await repoConfigIn(root)
  const server = await preview({
    ...config,
    configFile: false,
    root,
    logLevel: 'silent',
    build: { ...config.build, outDir },
    preview: { ...config.preview, host: '127.0.0.1', port: 0, strictPort: false },
  })
  try {
    const port = (server.httpServer.address() as AddressInfo).port
    await assertRefused(port, REFUSED)
    await assertAdmitted(port, ['capacitor://localhost', 'https://scan.test:5173'])
  } finally {
    await server.close()
  }
})
