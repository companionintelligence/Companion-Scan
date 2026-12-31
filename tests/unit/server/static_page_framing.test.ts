/**
 * Every page the static handler serves (main.ts, the production and Hub install) answers a frame of this server's own
 * pages only: `Content-Security-Policy: frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`
 * (server/wp-a-static.ts staticFrameHeaders).
 *
 * The Home page (index.html) and the editor (viewer.html, behind /editor) used to answer with a content type and a cache
 * rule only. Another app under the same Hub domain is same-site, so it could show either in a hidden frame with the
 * owner's session riding along and steer the owner's clicks onto Share, Copy link or Delete scan.
 *
 * The systemd and launchd installs serve the same pages through `vite preview` (deploy/systemd/cscan-web.service). A
 * developer's machine serves them through the dev server (`npm start`). Both sent neither header either. Their copy of the rule is in
 * vite.config.ts (pageFrameHeaders). The Vite suites hold it to the server's. The dev server 8th Wall Desktop shows in a
 * frame of its own (SCAN_XR_DESKTOP=1) sends none.
 *
 * With sign-in on, the pairing page refuses every frame (qr_sign_in.ts) at every address that opens it, not only
 * `/pair.html`: `//pair.html` reads the same file.
 *
 * The real server/main.ts and the real `vite preview`, from the repo's own vite.config.ts, run over a stand-in bundle: one
 * small file for each page of the repo, under the name the build gives it. The dev server serves the repo's own pages.
 *
 *   node --test tests/unit/server/static_page_framing.test.ts
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { companionSession, SIGN_IN_ON, startServer, type Reply, type RunningServer } from './server_core_harness.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { staticFrameHeaders } from '../../../server/wp-a-static.ts'
import * as fs from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { request as plainRequest } from 'node:http'
import { request } from 'node:https'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, loadConfigFromFile, preview, type InlineConfig, type PreviewServer, type ViteDevServer } from 'vite'
import { after, before, describe, test } from 'node:test'

const FRAME_ANCESTORS = "frame-ancestors 'self'"
const X_FRAME_OPTIONS = 'SAMEORIGIN'

/** The pages a build serves: the repo's own (vite.config.ts's inputs) and public/'s, which Vite copies as they are. */
async function repoPages(): Promise<string[]> {
  const root = fileURLToPath(REPO_ROOT)
  const own = (await fs.readdir(root)).filter((name) => name.endsWith('.html'))
  const copied = (await fs.readdir(`${root}/public`)).filter((name) => name.endsWith('.html'))
  return [...new Set([...own, ...copied])].sort()
}

/** A stand-in bundle: each page, a script and a picture, as `npm run build` leaves them in dist/. */
async function standInBundle(pages: readonly string[]): Promise<string> {
  const dir = await makeTempDir({ prefix: 'static-framing-' })
  for (const page of pages) await fs.writeFile(`${dir}/${page}`, `<!doctype html><title>${page}</title>\n`)
  await fs.mkdir(`${dir}/assets`)
  await fs.writeFile(`${dir}/assets/index-3f9a1c.js`, 'export {}\n')
  await fs.writeFile(`${dir}/brand-mark.svg`, '<svg xmlns="http://www.w3.org/2000/svg"/>\n')
  // Stands on every system for a page asked for in capitals, which Windows and macOS find under its own name.
  await fs.writeFile(`${dir}/CAPITALS.HTML`, '<!doctype html><title>capitals</title>\n')
  return dir
}

function assertFramedBySelfOnly(reply: Reply, path: string): void {
  assertEquals(reply.status, 200, path)
  assertStringIncludes(reply.headers.get('content-type') ?? '', 'text/html', path)
  assertEquals(reply.headers.get('content-security-policy'), FRAME_ANCESTORS, `${path}: Content-Security-Policy`)
  assertEquals(reply.headers.get('x-frame-options'), X_FRAME_OPTIONS, `${path}: X-Frame-Options`)
}

let pages: string[] = []
let bundle = ''
before(async () => {
  pages = await repoPages()
  // Among them: the two pages the steered clicks act on and the pairing page with its own stricter policy.
  for (const page of ['index.html', 'viewer.html', 'pair.html']) assert(pages.includes(page), `the repo has ${page}`)
  bundle = await standInBundle(pages)
  // A second name for the pairing page, which no list of its spellings could know: a server that asks the filesystem
  // whether an address opens that file answers it with the pairing page's rule.
  await fs.link(`${bundle}/pair.html`, `${bundle}/pair-again.html`)
})
after(async () => {
  if (bundle) await fs.rm(bundle, { recursive: true, force: true })
})

describe('static page framing, sign-in off (the Hub default)', () => {
  let server: RunningServer
  before(async () => {
    server = await startServer({ STATIC_DIR: bundle })
  })
  after(async () => {
    await server?.stop()
  })

  test('the Home page and the editor, at every address they are opened by, answer a frame of this server only', async () => {
    for (const path of ['/', '/index.html', '/editor', '/editor/', '/editor?world=default', '/editor/?world=default&token=t', '/viewer.html']) {
      assertFramedBySelfOnly(await server.get(path), path)
    }
  })

  test('so does every other page of the build', async () => {
    for (const page of pages) assertFramedBySelfOnly(await server.get(`/${page}`), `/${page}`)
  })

  test('so does a page in capitals, which is answered as a page and not as a download', async () => {
    assertFramedBySelfOnly(await server.get('/CAPITALS.HTML'), '/CAPITALS.HTML')
  })

  test('a HEAD of the editor carries the same headers', async () => {
    const reply = await server.request('HEAD', '/editor')
    assertEquals(reply.status, 200)
    assertEquals(reply.headers.get('content-security-policy'), FRAME_ANCESTORS)
    assertEquals(reply.headers.get('x-frame-options'), X_FRAME_OPTIONS)
  })

  test('a script or a picture of the bundle is not a page and carries neither', async () => {
    for (const path of ['/assets/index-3f9a1c.js', '/brand-mark.svg']) {
      const reply = await server.get(path)
      assertEquals(reply.status, 200, path)
      assertEquals(reply.headers.get('content-security-policy'), null, path)
      assertEquals(reply.headers.get('x-frame-options'), null, path)
    }
  })
})

describe('static page framing, sign-in on', () => {
  let server: RunningServer
  before(async () => {
    server = await startServer({ ...SIGN_IN_ON, STATIC_DIR: bundle })
  })
  after(async () => {
    await server?.stop()
  })

  test('the Home page and the editor answer a frame of this server only', async () => {
    for (const path of ['/', '/editor?world=default']) assertFramedBySelfOnly(await server.get(path), path)
  })

  test("the pairing page keeps the code sign-in's own policy, which refuses every frame", async () => {
    const reply = await server.get('/pair.html')
    assertEquals(reply.status, 200)
    const policy = reply.headers.get('content-security-policy') ?? ''
    assertStringIncludes(policy, "frame-ancestors 'none'")
    assert(!policy.includes(FRAME_ANCESTORS), `not loosened to 'self': ${policy}`)
    // A browser that reads only X-Frame-Options gets the same answer, not the static handler's SAMEORIGIN.
    assertEquals(reply.headers.get('x-frame-options'), 'DENY')
  })

  test('so does every other address the static handler answers with the pairing page, sent as written', async () => {
    const own = await server.get('/pair.html')
    // `//pair.html` and the link reach the static handler as they are and open pair.html; the rest the URL parser tidies.
    for (const path of ['//pair.html', '///pair.html', '/./pair.html', '/%2e/pair.html', '/x/../pair.html', '/pair-again.html', '//pair.html?invite=x']) {
      const answer = await ask(server.port, 'GET', path, {}, 'http')
      assertEquals(answer.status, 200, path)
      assertStringIncludes(String(answer.headers['content-type'] ?? ''), 'text/html', path)
      for (const name of PAIRING_HEADERS) assertEquals(answer.headers[name], own.headers.get(name) ?? undefined, `${path}: ${name}`)
    }
    // The other pages at a doubled slash keep the static handler's rule.
    for (const path of ['//index.html', '//viewer.html']) {
      const answer = await ask(server.port, 'GET', path, {}, 'http')
      assertEquals(answer.status, 200, path)
      assertEquals(answer.headers['content-security-policy'], FRAME_ANCESTORS, `${path}: Content-Security-Policy`)
      assertEquals(answer.headers['x-frame-options'], X_FRAME_OPTIONS, `${path}: X-Frame-Options`)
      assertEquals(answer.headers['referrer-policy'], undefined, `${path}: Referrer-Policy`)
    }
  })
})

// ── `vite preview`, what the systemd and launchd installs serve every page with ─────────────────────────────────────

/**
 * The repo's vite.config.ts, evaluated with `cwd` as the working folder, with `api` as the proxy's target and, when
 * `desktop`, as 8th Wall Desktop's dev server. A host name is given, so no tailscale CLI is asked and no machine's own
 * certificate is found (Vite serves a self-signed one).
 */
async function repoConfigIn(cwd: string, api: RunningServer, desktop = false): Promise<InlineConfig> {
  process.env.TAILSCALE_HOSTNAME = '127.0.0.1'
  process.env.API_TARGET = `http://127.0.0.1:${api.port}`
  // Read when the config is evaluated, as scripts/serve-8thwall.mjs sets it before its createServer call.
  if (desktop) process.env.SCAN_XR_DESKTOP = '1'
  else delete process.env.SCAN_XR_DESKTOP
  const before = process.cwd()
  process.chdir(cwd)
  try {
    const root = fileURLToPath(REPO_ROOT)
    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, join(root, 'vite.config.ts'), root, 'silent')
    assert(loaded, 'vite.config.ts loads')
    return loaded.config
  } finally {
    process.chdir(before)
  }
}

interface ViteAnswer { status: number; headers: Record<string, string | string[] | undefined> }

/**
 * `method` `path` at 127.0.0.1:`port`, with the path sent as written (fetch would tidy `/./` and `/%2e/` away first). Over
 * HTTPS with Vite's self-signed certificate, or plain HTTP for the API and 8th Wall Desktop's dev server.
 */
function ask(port: number, method: string, path: string, headers: Record<string, string> = {}, scheme: 'https' | 'http' = 'https'): Promise<ViteAnswer> {
  return new Promise((done, fail) => {
    const answered = (res: IncomingMessage) => {
      res.resume()
      res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers }))
    }
    const options = { host: '127.0.0.1', port, method, path, headers }
    const req = scheme === 'https' ? request({ ...options, rejectUnauthorized: false }, answered) : plainRequest(options, answered)
    req.on('error', fail)
    req.end()
  })
}

/** The variables repoConfigIn sets, as they were, for restore() to put back. */
function viteEnv(): Record<string, string | undefined> {
  return Object.fromEntries(['TAILSCALE_HOSTNAME', 'API_TARGET', 'SCAN_XR_DESKTOP'].map((name) => [name, process.env[name]]))
}
function restore(env: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

/** The headers the code sign-in sets on the pairing page, compared with the API's own answer for `/pair.html`. */
const PAIRING_HEADERS = ['content-security-policy', 'x-frame-options', 'referrer-policy']

/** The static handler's own two headers, so the copy in vite.config.ts cannot drift from server/wp-a-static.ts. */
const SERVER_RULE = staticFrameHeaders('/index.html')

function assertViteFramedBySelfOnly(answer: ViteAnswer, path: string): void {
  assertEquals(answer.status, 200, path)
  assertStringIncludes(String(answer.headers['content-type'] ?? ''), 'text/html', path)
  assertEquals(answer.headers['content-security-policy'], SERVER_RULE['Content-Security-Policy'], `${path}: Content-Security-Policy`)
  assertEquals(answer.headers['x-frame-options'], SERVER_RULE['X-Frame-Options'], `${path}: X-Frame-Options`)
}

describe('static page framing, `vite preview` (deploy/systemd/cscan-web.service and its launchd twin)', () => {
  let api: RunningServer
  let vite: PreviewServer | undefined
  let root = ''
  let port = 0
  const env = viteEnv()
  before(async () => {
    // Sign-in on, so the proxy has a page of the API's own to pass through: the code sign-in's, which refuses every frame.
    // The same bundle, so the API's own answer for the pairing page is there to hold vite.config.ts's copy of its rule to.
    api = await startServer({ ...SIGN_IN_ON, STATIC_DIR: bundle })
    root = await makeTempDir({ prefix: 'static-framing-vite-' })
    const config = await repoConfigIn(root, api)
    vite = await preview({
      ...config,
      configFile: false,
      root,
      logLevel: 'silent',
      build: { ...config.build, outDir: bundle },
      preview: { ...config.preview, host: '127.0.0.1', port: 0, strictPort: false },
    })
    port = (vite.httpServer.address() as AddressInfo).port
  })
  after(async () => {
    await vite?.close()
    await api?.stop()
    if (root) await fs.rm(root, { recursive: true, force: true })
    restore(env)
  })

  test('the server rule is the two headers the static handler suite expects', () => {
    assertEquals(SERVER_RULE, { 'Content-Security-Policy': FRAME_ANCESTORS, 'X-Frame-Options': X_FRAME_OPTIONS })
  })

  test('the Home page, the editor and an address no file answers (the page fallback) answer a frame of this server only', async () => {
    for (const path of ['/', '/index.html', '/editor', '/editor/', '/editor?world=default', '/editor/?world=default&token=t', '/viewer.html', '/places/no-such-page']) {
      assertViteFramedBySelfOnly(await ask(port, 'GET', path), path)
    }
  })

  test('so does every other page of the build but the pairing page', async () => {
    for (const page of pages.filter((page) => page !== 'pair.html')) {
      assertViteFramedBySelfOnly(await ask(port, 'GET', `/${page}`), `/${page}`)
    }
  })

  test("the pairing page, at every spelling Vite serves it by, refuses every frame with the API's own headers for it", async () => {
    const own = await api.get('/pair.html')
    assertEquals(own.status, 200)
    const spellings = ['/pair.html', '/pair', '/pair.html/', '/pair%2Ehtml', '/x/../pair.html', '/pair.html?invite=x',
      '//pair.html', '/%70air.html', '/%70air', '/x%2F..%2Fpair.html', '/pair-again.html']
    for (const path of spellings) {
      const answer = await ask(port, 'GET', path)
      assertEquals(answer.status, 200, path)
      assertStringIncludes(String(answer.headers['content-type'] ?? ''), 'text/html', path)
      for (const name of PAIRING_HEADERS) assertEquals(answer.headers[name], own.headers.get(name) ?? undefined, `${path}: ${name}`)
      assertStringIncludes(String(answer.headers['content-security-policy']), "frame-ancestors 'none'", path)
    }
    // Another page at a doubled slash keeps the general rule.
    assertViteFramedBySelfOnly(await ask(port, 'GET', '//index.html'), '//index.html')
  })

  test('a page asked for again with the ETag of the copy the browser holds (a 304) carries the same headers', async () => {
    // The browser keeps the headers of its copy on a 304, so one without them would leave that copy frameable.
    const ask304 = async (path: string) => {
      const etag = String((await ask(port, 'GET', path)).headers.etag ?? '')
      assert(etag !== '', `${path}: an ETag to ask with`)
      const answer = await ask(port, 'GET', path, { 'If-None-Match': etag })
      assertEquals(answer.status, 304, path)
      return answer
    }
    for (const path of ['/', '/index.html', '/editor', '/viewer.html', '/places/no-such-page']) {
      const answer = await ask304(path)
      assertEquals(answer.headers['content-security-policy'], FRAME_ANCESTORS, `${path}: Content-Security-Policy`)
      assertEquals(answer.headers['x-frame-options'], X_FRAME_OPTIONS, `${path}: X-Frame-Options`)
    }
    assertStringIncludes(String((await ask304('/pair.html')).headers['content-security-policy']), "frame-ancestors 'none'")
    for (const path of ['/assets/index-3f9a1c.js', '/brand-mark.svg']) {
      const answer = await ask304(path)
      assertEquals(answer.headers['content-security-policy'], undefined, path)
      assertEquals(answer.headers['x-frame-options'], undefined, path)
    }
  })

  test('a HEAD of the editor carries the same headers', async () => {
    const answer = await ask(port, 'HEAD', '/editor')
    assertEquals(answer.status, 200)
    assertEquals(answer.headers['content-security-policy'], FRAME_ANCESTORS)
    assertEquals(answer.headers['x-frame-options'], X_FRAME_OPTIONS)
  })

  test('a script, a picture or an API answer through the proxy is not a page and carries neither', async () => {
    for (const path of ['/assets/index-3f9a1c.js', '/brand-mark.svg', '/health']) {
      const answer = await ask(port, 'GET', path)
      assertEquals(answer.status, 200, path)
      assertEquals(answer.headers['content-security-policy'], undefined, path)
      assertEquals(answer.headers['x-frame-options'], undefined, path)
    }
  })

  test("a page the API answers through the proxy keeps its own policy: the code sign-in's refuses every frame", async () => {
    const answer = await ask(port, 'GET', '/authenticate/device', { Cookie: `cs_session=${encodeURIComponent(await companionSession())}` })
    assertEquals(answer.status, 200)
    assertStringIncludes(String(answer.headers['content-type'] ?? ''), 'text/html')
    assertStringIncludes(String(answer.headers['content-security-policy'] ?? ''), "frame-ancestors 'none'")
    assertEquals(answer.headers['x-frame-options'], 'DENY')
  })
})

// ── The dev server (`npm start`, `npm run dev`), over the repo's own pages ──────────────────────────────────────────────

/**
 * The repo's dev server from its own vite.config.ts on a free port of 127.0.0.1, with its cache in `cacheDir` (not the
 * shared node_modules) and nothing it would start for a developer's session: no file watcher, no HMR, no dependency
 * scan and no fetching ahead of a page's scripts. A page still goes through every plugin's transformIndexHtml.
 */
async function devServer(config: InlineConfig, cacheDir: string): Promise<{ vite: ViteDevServer; port: number }> {
  const vite = await createServer({
    ...config,
    configFile: false,
    root: fileURLToPath(REPO_ROOT),
    cacheDir,
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { ...config.server, host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null, preTransformRequests: false },
  })
  await vite.listen()
  return { vite, port: (vite.httpServer?.address() as AddressInfo).port }
}

describe('static page framing, the dev server (`npm start`, `npm run dev`)', () => {
  let api: RunningServer
  let dev: { vite: ViteDevServer; port: number } | undefined
  let cache = ''
  const env = viteEnv()
  before(async () => {
    // Sign-in on and the stand-in bundle, for the API's own answer for the pairing page and its code sign-in page.
    api = await startServer({ ...SIGN_IN_ON, STATIC_DIR: bundle })
    cache = await makeTempDir({ prefix: 'static-framing-dev-' })
    dev = await devServer(await repoConfigIn(fileURLToPath(REPO_ROOT), api), cache)
  })
  after(async () => {
    await dev?.vite.close()
    await api?.stop()
    if (cache) await fs.rm(cache, { recursive: true, force: true })
    restore(env)
  })

  test('the Home page, the scanner, the editor and the page fallback answer a frame of this server only', async () => {
    for (const path of ['/', '/index.html', '/scanner.html', '/editor', '/editor?world=default', '/viewer.html', '/places/no-such-page']) {
      assertViteFramedBySelfOnly(await ask(dev!.port, 'GET', path), path)
    }
  })

  test('so does every other page of the repo but the pairing page, public/ pages too', async () => {
    for (const page of pages.filter((page) => page !== 'pair.html')) {
      assertViteFramedBySelfOnly(await ask(dev!.port, 'GET', `/${page}`), `/${page}`)
    }
  })

  test("the pairing page, at every spelling the dev server serves it by, refuses every frame with the API's own headers", async () => {
    const own = await api.get('/pair.html')
    assertEquals(own.status, 200)
    // The last opens the file by its absolute path, through the dev server's /@fs/ route.
    for (const path of ['/pair.html', '/pair', '//pair.html', '/pair%2Ehtml', '/%70air.html', '/x/../pair.html', '/pair.html?invite=x',
      `/@fs${new URL('pair.html', REPO_ROOT).pathname}`]) {
      const answer = await ask(dev!.port, 'GET', path)
      assertEquals(answer.status, 200, path)
      assertStringIncludes(String(answer.headers['content-type'] ?? ''), 'text/html', path)
      for (const name of PAIRING_HEADERS) assertEquals(answer.headers[name], own.headers.get(name) ?? undefined, `${path}: ${name}`)
    }
  })

  test('a page asked for again with its ETag (a 304) carries the same headers', async () => {
    for (const [path, policy] of [['/', FRAME_ANCESTORS], ['/editor', FRAME_ANCESTORS], ['/pair.html', "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"]]) {
      const etag = String((await ask(dev!.port, 'GET', path!)).headers.etag ?? '')
      assert(etag !== '', `${path}: an ETag to ask with`)
      const answer = await ask(dev!.port, 'GET', path!, { 'If-None-Match': etag })
      assertEquals(answer.status, 304, path)
      assertEquals(answer.headers['content-security-policy'], policy, `${path}: Content-Security-Policy`)
    }
  })

  test("a script, a picture or an API answer is not a page and carries neither; the code sign-in's page keeps its own", async () => {
    for (const path of ['/@vite/client', '/brand-mark.svg', '/health']) {
      const answer = await ask(dev!.port, 'GET', path)
      assertEquals(answer.status, 200, path)
      assertEquals(answer.headers['content-security-policy'], undefined, path)
      assertEquals(answer.headers['x-frame-options'], undefined, path)
    }
    const answer = await ask(dev!.port, 'GET', '/authenticate/device', { Cookie: `cs_session=${encodeURIComponent(await companionSession())}` })
    assertEquals(answer.status, 200)
    assertStringIncludes(String(answer.headers['content-security-policy'] ?? ''), "frame-ancestors 'none'")
    assertEquals(answer.headers['x-frame-options'], 'DENY')
  })
})

describe('static page framing, the dev server for 8th Wall Desktop (SCAN_XR_DESKTOP=1, scripts/serve-8thwall.mjs)', () => {
  let api: RunningServer
  let dev: { vite: ViteDevServer; port: number } | undefined
  let cache = ''
  const env = viteEnv()
  before(async () => {
    api = await startServer({})
    cache = await makeTempDir({ prefix: 'static-framing-desktop-' })
    dev = await devServer(await repoConfigIn(fileURLToPath(REPO_ROOT), api, true), cache)
  })
  after(async () => {
    await dev?.vite.close()
    await api?.stop()
    if (cache) await fs.rm(cache, { recursive: true, force: true })
    restore(env)
  })

  test('sends no framing header on any page: the desktop app shows it in a frame of its own', async () => {
    for (const path of ['/', '/scanner.html', '/editor', '/pair.html', '//pair.html']) {
      const answer = await ask(dev!.port, 'GET', path, {}, 'http')
      assertEquals(answer.status, 200, path)
      assertStringIncludes(String(answer.headers['content-type'] ?? ''), 'text/html', path)
      assertEquals(answer.headers['content-security-policy'], undefined, path)
      assertEquals(answer.headers['x-frame-options'], undefined, path)
    }
  })
})
