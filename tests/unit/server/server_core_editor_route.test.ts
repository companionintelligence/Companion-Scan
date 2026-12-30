/**
 * FN-070: `/editor/?…` reaches the editor on `vite dev` as it does on the server's static handler. EA-01: and on
 * `vite preview`, which serves the built app under the systemd and launchd installs.
 *
 * Both servers ask server/wp-a-static.ts. The Vite middleware used to compare the whole `req.url` (path and query)
 * and knew only `/editor`, `/editor/` and `/editor?…`, so a share link written as `/editor/?world=…` fell through to
 * the scanner start screen in dev. It was also registered for the dev server only: under `vite preview` every
 * `/editor` address, and so every view, comment and edit link, answered with the scanner.
 *
 *   node --test tests/unit/server/server_core_editor_route.test.ts
 */
import { assert, assertEquals } from './assert.ts'
import { rewriteEditorPath } from '../../../server/wp-a-static.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import * as fs from 'node:fs/promises'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { type AddressInfo, createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, loadConfigFromFile, preview, type InlineConfig } from 'vite'
import { after, test } from 'node:test'

test('editor route: the four editor forms reach viewer.html with their query', () => {
  assertEquals(rewriteEditorPath('/editor'), '/viewer.html')
  assertEquals(rewriteEditorPath('/editor/'), '/viewer.html')
  assertEquals(rewriteEditorPath('/editor?world=a'), '/viewer.html?world=a')
  assertEquals(rewriteEditorPath('/editor/?world=a&token=t'), '/viewer.html?world=a&token=t')
})

test('editor route: anything else is not the editor', () => {
  for (const path of ['/', '/editorx', '/editor/x', '/viewer.html', '/x/editor', '/editor.html']) {
    assertEquals(rewriteEditorPath(path), null, path)
  }
})

test('editor route: main.ts asks the rule, and vite.config.ts keeps the same body', async () => {
  const read = (rel: string) => fs.readFile(fileURLToPath(new URL(rel, REPO_ROOT)), 'utf8')
  const [main, vite, rule] = await Promise.all([read('server/main.ts'), read('vite.config.ts'), read('server/wp-a-static.ts')])
  // The handler reads the file staticFilePath names, which asks the rule.
  assert(main.includes('staticFilePath(new URL(c.req.url).pathname)'), 'the server static handler')
  assert(/export function staticFilePath\([^)]*\)[^{]*\{[^}]*rewriteEditorPath\(pathname\)/.test(rule), 'staticFilePath asks the rule')
  assert(vite.includes('rewriteEditorPath(req.url'), 'the Vite middleware')
  // Of server/, the Docker stage that builds the bundle holds listen_host.ts alone, for the open page-port warning
  // (wp-docker-server-imports.test.ts holds that stage to vite.config.ts's imports). It has no wp-a-static.ts, so
  // vite.config.ts keeps a copy of this rule.
  const fromServer = [...vite.matchAll(/from '\.\/server\/([^']+)'/g)].map((m) => m[1])
  assertEquals(fromServer, ['listen_host.ts'], 'vite.config.ts imports from server/ only listen_host.ts')
  const body = (text: string) => {
    const start = text.indexOf('function rewriteEditorPath(pathWithQuery: string): string | null {')
    assert(start !== -1, 'the function is there')
    return text.slice(start, text.indexOf('\n}\n', start)).replace(/\s+/g, ' ')
  }
  assertEquals(body(vite), body(rule), 'the two copies of the rule are the same')
})

// ── Real Vite servers, from the repo's own vite.config.ts ───────────────────────────────────────────────────────

const ROOT = fileURLToPath(REPO_ROOT)
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'editor-route-')))
after(() => rmSync(SCRATCH, { recursive: true, force: true }))

/** A scratch stand-in for the repo root, so nothing is written into this checkout, with the two pages as `dir`. */
function standIn(name: string): { root: string; built: string } {
  const root = join(SCRATCH, name)
  const built = join(root, 'dist')
  mkdirSync(built, { recursive: true })
  for (const dir of [root, built]) {
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>the scanner</title>\n')
    writeFileSync(join(dir, 'viewer.html'), '<!doctype html><title>the editor</title>\n')
  }
  return { root, built }
}

/**
 * The repo's vite.config.ts, evaluated with `cwd` as the working folder. A host name is given, so no tailscale CLI is
 * asked and no machine's own certificate is found (Vite serves a self-signed one), and the API it would proxy to is a
 * closed port: these requests ask only for pages.
 */
async function repoConfigIn(cwd: string): Promise<InlineConfig> {
  process.env.TAILSCALE_HOSTNAME = '127.0.0.1'
  process.env.API_TARGET = 'http://127.0.0.1:9'
  const before = process.cwd()
  process.chdir(cwd)
  try {
    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, join(ROOT, 'vite.config.ts'), ROOT, 'silent')
    assert(loaded, 'vite.config.ts loads')
    return loaded.config
  } finally {
    process.chdir(before)
  }
}

/** A free port: Vite's dev server reads 0 as no port and takes 5173, the port a Mac's own Scan server serves on. */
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

/** The title of the page `path` answers with, over HTTPS with the self-signed certificate. */
function titleAt(port: number, path: string): Promise<string> {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { accept: 'text/html' }, rejectUnauthorized: false }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => done(/<title>([^<]*)<\/title>/.exec(body)?.[1] ?? `status ${res.statusCode}`))
    })
    req.on('error', fail)
    req.end()
  })
}

/** Every editor address answers with the editor, and nothing else does. */
async function servesTheEditorAtEditor(port: number, what: string): Promise<void> {
  for (const path of ['/editor', '/editor/', '/editor?world=a&token=t', '/editor/?project=p1', '/viewer.html?world=a']) {
    assertEquals(await titleAt(port, path), 'the editor', `${what}: ${path}`)
  }
  for (const path of ['/', '/editorx', '/?project=p1']) {
    assertEquals(await titleAt(port, path), 'the scanner', `${what}: ${path}`)
  }
}

test('editor route: `vite preview` (what the systemd and launchd installs run) serves the editor at /editor', async () => {
  const { root, built } = standIn('preview')
  const config = await repoConfigIn(root)
  const server = await preview({
    ...config,
    configFile: false,
    root,
    logLevel: 'silent',
    build: { ...config.build, outDir: built },
    preview: { ...config.preview, host: '127.0.0.1', port: 0, strictPort: false },
  })
  try {
    await servesTheEditorAtEditor((server.httpServer.address() as AddressInfo).port, '`vite preview`')
  } finally {
    await server.close()
  }
})

test('editor route: `vite` (npm start) serves the editor at /editor', async () => {
  const { root } = standIn('dev')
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
    await servesTheEditorAtEditor((server.httpServer!.address() as AddressInfo).port, '`vite`')
  } finally {
    await server.close()
  }
})
