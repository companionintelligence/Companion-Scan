/**
 * The open-port warning for Vite's page port, end to end: the real API server (server_core_harness.ts) on 127.0.0.1,
 * where it has nothing to warn about at its own port, behind the real Vite from the repo's vite.config.ts on every
 * interface, as `vite` (npm start) and as `vite preview` (the cscan-web unit). That page port forwards the scan and Place
 * routes, so with sign-in off anyone who reaches it can read and delete every scan. Vite asks the API whether sign-in is
 * on (GET /authenticate/status) and, with it off, whether the session guard still keeps callers out (SCAN_REQUIRE_AUTH=1).
 * It says so once, in the API's own words (server/listen_host.ts openListenWarning). With sign-in on, with
 * SCAN_REQUIRE_AUTH=1, or with Vite on the loopback address, it says nothing. Under npm start the API can come up after
 * Vite: the warning still comes once it answers. An API_TARGET on https with a self-signed certificate is asked as the
 * proxy reaches it.
 *
 * Vite listens on 0.0.0.0 here for a moment, as npm start does, on a free port.
 *
 *   node --test tests/unit/server/page_listen_warning_vite_server.test.ts
 */
import { after, test } from 'node:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { type AddressInfo, createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, type InlineConfig, loadConfigFromFile, type Logger, preview } from 'vite'
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { type RunningServer, SIGN_IN_ON, startServer } from './server_core_harness.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'page-warning-vite-')))
after(() => rmSync(SCRATCH, { recursive: true, force: true }))

/** The start of the warning, as Vite logs it. */
const WARNING = '[vite] WARNING: Vite listens on '

let roots = 0
/** A scratch stand-in for the repo root, with a page and a built one, so nothing is written into this checkout. */
function standIn(): { root: string; outDir: string } {
  const root = join(SCRATCH, `root-${++roots}`)
  const outDir = join(root, 'dist')
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>stand-in</title>\n')
  writeFileSync(join(outDir, 'index.html'), '<!doctype html><title>built</title>\n')
  return { root, outDir }
}

/**
 * The repo's vite.config.ts, evaluated with `cwd` as the working folder and API_TARGET pointing at `api`: the API on that
 * port of 127.0.0.1, or a string, which is API_TARGET as it is.
 */
async function repoConfigIn(cwd: string, api: number | string): Promise<InlineConfig> {
  const before = process.cwd()
  const target = process.env.API_TARGET
  process.env.TAILSCALE_HOSTNAME = 'scan.test'
  process.env.API_TARGET = typeof api === 'string' ? api : `http://127.0.0.1:${api}`
  process.chdir(cwd)
  try {
    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, join(ROOT, 'vite.config.ts'), ROOT, 'silent')
    assert(loaded, 'vite.config.ts loads')
    return loaded.config
  } finally {
    process.chdir(before)
    if (target === undefined) delete process.env.API_TARGET
    else process.env.API_TARGET = target
  }
}

/** A logger that keeps what Vite warns and prints nothing. */
function recordingLogger(): { logger: Logger; warnings: string[] } {
  const warnings: string[] = []
  const logger: Logger = {
    hasWarned: false,
    info: () => {},
    warn: (message) => { warnings.push(message) },
    warnOnce: (message) => { warnings.push(message) },
    error: () => {},
    clearScreen: () => {},
    hasErrorLogged: () => false,
  }
  return { logger, warnings }
}

/** A port nothing listens on now at `host`. Vite's dev server reads port 0 as 5173, so it gets this one, with strictPort. */
async function freePort(host = '127.0.0.1'): Promise<number> {
  const probe = createNetServer()
  await new Promise<void>((done, fail) => {
    probe.once('error', fail)
    probe.listen(0, host, () => done())
  })
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((done) => probe.close(() => done()))
  return port
}

interface Page { port: number; warnings: string[]; close: () => Promise<void> }

/** `vite` (as npm start runs it) on `host`, in front of the API on `api` (repoConfigIn). */
async function devServer(host: string, api: number | string): Promise<Page> {
  const { root } = standIn()
  const config = await repoConfigIn(root, api)
  const { logger, warnings } = recordingLogger()
  const server = await createServer({
    ...config,
    configFile: false,
    root,
    cacheDir: join(root, '.vite'),
    customLogger: logger,
    clearScreen: false,
    optimizeDeps: { ...config.optimizeDeps, noDiscovery: true, include: [] },
    server: { ...config.server, host, port: await freePort(host), strictPort: true, watch: null, hmr: false },
  })
  await server.listen()
  return { port: (server.httpServer!.address() as AddressInfo).port, warnings, close: () => server.close() }
}

/** `vite preview` (as the cscan-web unit runs it) on `host`, in front of the API on `apiPort`. */
async function previewServer(host: string, apiPort: number): Promise<Page> {
  const { root, outDir } = standIn()
  const config = await repoConfigIn(root, apiPort)
  const { logger, warnings } = recordingLogger()
  const server = await preview({
    ...config,
    configFile: false,
    root,
    customLogger: logger,
    build: { ...config.build, outDir },
    preview: { ...config.preview, host, port: 0, strictPort: false },
  })
  return { port: (server.httpServer.address() as AddressInfo).port, warnings, close: () => server.close() }
}

/** Waits up to `ms` for a warning, then returns every one Vite gave by then. */
async function warningsAfter(page: Page, ms: number): Promise<string[]> {
  const until = Date.now() + ms
  while (!page.warnings.some((line) => line.startsWith(WARNING)) && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 50))
  }
  return page.warnings.filter((line) => line.startsWith(WARNING))
}

/** The warning on an open page port names that port, every address and what to do. */
function namesThePagePort(warnings: string[], port: number, what: string): void {
  assertEquals(warnings.length, 1, `${what}: one warning: ${JSON.stringify(warnings)}`)
  const line = warnings[0]!
  assertStringIncludes(line, 'WARNING: Vite listens on every interface and sign-in is off', what)
  assertStringIncludes(line, `anyone who can reach port ${port} on any address of this machine can read, change and delete every scan and Place`, what)
  assertStringIncludes(line, 'it forwards the scan and Place routes to the API whatever LISTEN_HOST is', what)
  assertStringIncludes(line, 'Turn sign-in on (PORTAL_OIDC_ENABLED with OIDC_ISSUER_URL).', what)
}

test('`vite` and `vite preview` on every interface, in front of an API on 127.0.0.1 with sign-in off: one warning each, for the page port', async () => {
  const api = await startServer()
  try {
    // The API itself has nothing to say about its own port: it listens on 127.0.0.1.
    assert(!api.log().includes('WARNING: LISTEN_HOST is '), api.log())
    for (const [what, start] of [['`vite`', devServer], ['`vite preview`', previewServer]] as const) {
      const page = await start('0.0.0.0', api.port)
      try {
        namesThePagePort(await warningsAfter(page, 10_000), page.port, what)
      } finally {
        await page.close()
      }
    }
  } finally {
    await api.stop()
  }
})

test('with sign-in on, with SCAN_REQUIRE_AUTH=1, or with Vite on the loopback address, Vite says nothing', async () => {
  const signedIn = await startServer(SIGN_IN_ON)
  // Sign-in off, but the session guard keeps every caller out: the API gives no warning at its own port either.
  const closed = await startServer({ SCAN_REQUIRE_AUTH: '1' })
  const open = await startServer()
  try {
    for (const [what, start] of [
      ['`vite` on every interface, sign-in on', () => devServer('0.0.0.0', signedIn.port)],
      ['`vite preview` on every interface, sign-in on', () => previewServer('0.0.0.0', signedIn.port)],
      ['`vite` on every interface, sign-in off and SCAN_REQUIRE_AUTH=1', () => devServer('0.0.0.0', closed.port)],
      ['`vite` on 127.0.0.1, sign-in off', () => devServer('127.0.0.1', open.port)],
    ] as const) {
      const page = await start()
      try {
        assertEquals(await warningsAfter(page, 1_500), [], what)
      } finally {
        await page.close()
      }
    }
  } finally {
    await signedIn.stop()
    await closed.stop()
    await open.stop()
  }
})

test('an API_TARGET on https with a self-signed certificate, which the proxy takes, is asked too', async () => {
  const tls = join(SCRATCH, 'api-tls')
  mkdirSync(tls, { recursive: true })
  const api = await startServer({ HTTPS_PORT: '0', TLS_DIR: tls })
  try {
    let httpsPort = 0
    const until = Date.now() + 15_000
    while (!httpsPort && Date.now() < until) {
      httpsPort = Number(/HTTPS for phones: https:\/\/127\.0\.0\.1:(\d+)\//.exec(api.log())?.[1] ?? 0)
      if (!httpsPort) await new Promise((done) => setTimeout(done, 50))
    }
    assert(httpsPort > 0, api.log())
    const page = await devServer('0.0.0.0', `https://127.0.0.1:${httpsPort}`)
    try {
      namesThePagePort(await warningsAfter(page, 10_000), page.port, '`vite` in front of the API on https')
    } finally {
      await page.close()
    }
  } finally {
    await api.stop()
  }
})

test('under npm start the API can come up after Vite: the warning comes once it answers', async () => {
  const apiPort = await freePort()
  const page = await devServer('0.0.0.0', apiPort)
  let api: RunningServer | null = null
  try {
    assertEquals(await warningsAfter(page, 500), [], 'no API yet, so nothing is known')
    api = await startServer({ PORT: String(apiPort) })
    namesThePagePort(await warningsAfter(page, 15_000), page.port, '`vite`, API started later')
  } finally {
    await page.close()
    await api?.stop()
  }
})

test('an API_TARGET that is no URL (127.0.0.1:8000, with no scheme) leaves Vite serving: the warning is never worth a crash', async () => {
  // The proxy fails each request to such a target and Vite runs on. Asking it whether sign-in is on must not stop Vite.
  const page = await devServer('0.0.0.0', `127.0.0.1:${await freePort()}`)
  try {
    assertEquals(await warningsAfter(page, 1_000), [], 'nothing is known, so nothing is said')
  } finally {
    await page.close()
  }
})

test('an API that drops every request is asked again, with no warning, until Vite closes, and then no more', async () => {
  let asked = 0
  const api = createNetServer((socket) => {
    asked++
    socket.destroy()
  })
  await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()))
  // Closed whatever fails below: a stand-in left listening keeps this file's process alive, so a failure would hang the
  // suite instead of failing it.
  try {
    const page = await devServer('0.0.0.0', (api.address() as AddressInfo).port)
    try {
      const until = Date.now() + 10_000
      while (asked < 2 && Date.now() < until) await new Promise((done) => setTimeout(done, 50))
      assert(asked >= 2, `asked again after a failed answer: ${asked}`)
      assertEquals(page.warnings.filter((line) => line.startsWith(WARNING)), [])
    } finally {
      await page.close()
    }
    // A request sent just before the close may still arrive. After that, nothing does.
    await new Promise((done) => setTimeout(done, 500))
    const atClose = asked
    await new Promise((done) => setTimeout(done, 3_000))
    assertEquals(asked, atClose, 'no request once Vite has closed')
  } finally {
    await new Promise<void>((done) => api.close(() => done()))
  }
})
