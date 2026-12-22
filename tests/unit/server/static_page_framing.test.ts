/**
 * Every page the static handler serves (main.ts, the production and Hub install) answers a frame of this server's own
 * pages only: `Content-Security-Policy: frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`
 * (server/wp-a-static.ts staticFrameHeaders).
 *
 * The Home page (index.html) and the editor (viewer.html, behind /editor) used to answer with a content type and a cache
 * rule only. Another app under the same Hub domain is same-site, so it could show either in a hidden frame with the
 * owner's session riding along and steer the owner's clicks onto Share, Copy link or Delete scan.
 *
 * The systemd and launchd installs serve the same pages through `vite preview` (deploy/systemd/cscan-web.service), which
 * sent neither header either. Its copy of the rule is in vite.config.ts (pageFrameHeaders). The last suite holds it to
 * the server's.
 *
 * The real server/main.ts and the real `vite preview`, from the repo's own vite.config.ts, run over a stand-in bundle: one
 * small file for each page of the repo, under the name the build gives it.
 *
 *   node --test tests/unit/server/static_page_framing.test.ts
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { companionSession, SIGN_IN_ON, startServer, type Reply, type RunningServer } from './server_core_harness.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { staticFrameHeaders } from '../../../server/wp-a-static.ts'
import * as fs from 'node:fs/promises'
import { request } from 'node:https'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfigFromFile, preview, type InlineConfig, type PreviewServer } from 'vite'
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
})

// ── `vite preview`, what the systemd and launchd installs serve every page with ─────────────────────────────────────

/**
 * The repo's vite.config.ts, evaluated with `cwd` as the working folder, with `api` as the proxy's target. A host name is
 * given, so no tailscale CLI is asked and no machine's own certificate is found (Vite serves a self-signed one).
 */
async function repoConfigIn(cwd: string, api: RunningServer): Promise<InlineConfig> {
  process.env.TAILSCALE_HOSTNAME = '127.0.0.1'
  process.env.API_TARGET = `http://127.0.0.1:${api.port}`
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

/** `method` `path` on `vite preview` at 127.0.0.1:`port`, over HTTPS with its self-signed certificate. */
function askVite(port: number, method: string, path: string, headers: Record<string, string> = {}): Promise<ViteAnswer> {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers, rejectUnauthorized: false }, (res) => {
      res.resume()
      res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers }))
    })
    req.on('error', fail)
    req.end()
  })
}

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
  const env = { TAILSCALE_HOSTNAME: process.env.TAILSCALE_HOSTNAME, API_TARGET: process.env.API_TARGET }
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
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  test('the server rule is the two headers the static handler suite expects', () => {
    assertEquals(SERVER_RULE, { 'Content-Security-Policy': FRAME_ANCESTORS, 'X-Frame-Options': X_FRAME_OPTIONS })
  })

  test('the Home page, the editor and an address no file answers (the page fallback) answer a frame of this server only', async () => {
    for (const path of ['/', '/index.html', '/editor', '/editor/', '/editor?world=default', '/editor/?world=default&token=t', '/viewer.html', '/places/no-such-page']) {
      assertViteFramedBySelfOnly(await askVite(port, 'GET', path), path)
    }
  })

  test('so does every other page of the build but the pairing page', async () => {
    for (const page of pages.filter((page) => page !== 'pair.html')) {
      assertViteFramedBySelfOnly(await askVite(port, 'GET', `/${page}`), `/${page}`)
    }
  })

  test("the pairing page, at every spelling Vite serves it by, refuses every frame with the API's own headers for it", async () => {
    const own = await api.get('/pair.html')
    assertEquals(own.status, 200)
    for (const path of ['/pair.html', '/pair', '/pair.html/', '/pair%2Ehtml', '/x/../pair.html', '/pair.html?invite=x']) {
      const answer = await askVite(port, 'GET', path)
      assertEquals(answer.status, 200, path)
      assertStringIncludes(String(answer.headers['content-type'] ?? ''), 'text/html', path)
      for (const name of ['content-security-policy', 'x-frame-options', 'referrer-policy']) {
        assertEquals(answer.headers[name], own.headers.get(name) ?? undefined, `${path}: ${name}`)
      }
      assertStringIncludes(String(answer.headers['content-security-policy']), "frame-ancestors 'none'", path)
    }
  })

  test('a page asked for again with the ETag of the copy the browser holds (a 304) carries the same headers', async () => {
    // The browser keeps the headers of its copy on a 304, so one without them would leave that copy frameable.
    const ask304 = async (path: string) => {
      const etag = String((await askVite(port, 'GET', path)).headers.etag ?? '')
      assert(etag !== '', `${path}: an ETag to ask with`)
      const answer = await askVite(port, 'GET', path, { 'If-None-Match': etag })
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
    const answer = await askVite(port, 'HEAD', '/editor')
    assertEquals(answer.status, 200)
    assertEquals(answer.headers['content-security-policy'], FRAME_ANCESTORS)
    assertEquals(answer.headers['x-frame-options'], X_FRAME_OPTIONS)
  })

  test('a script, a picture or an API answer through the proxy is not a page and carries neither', async () => {
    for (const path of ['/assets/index-3f9a1c.js', '/brand-mark.svg', '/health']) {
      const answer = await askVite(port, 'GET', path)
      assertEquals(answer.status, 200, path)
      assertEquals(answer.headers['content-security-policy'], undefined, path)
      assertEquals(answer.headers['x-frame-options'], undefined, path)
    }
  })

  test("a page the API answers through the proxy keeps its own policy: the code sign-in's refuses every frame", async () => {
    const answer = await askVite(port, 'GET', '/authenticate/device', { Cookie: `cs_session=${encodeURIComponent(await companionSession())}` })
    assertEquals(answer.status, 200)
    assertStringIncludes(String(answer.headers['content-type'] ?? ''), 'text/html')
    assertStringIncludes(String(answer.headers['content-security-policy'] ?? ''), "frame-ancestors 'none'")
    assertEquals(answer.headers['x-frame-options'], 'DENY')
  })
})
