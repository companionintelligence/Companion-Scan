/**
 * Vite's file server refuses the API server's data and this machine's secrets, however a request spells them (S-01 of
 * the 2026-12-02 iOS review).
 *
 * The API server keeps scans/, worlds/, summaries/ and projects.json in the repo root, the folder Vite serves. The
 * proxy sends /scans and /worlds to the API server, which asks for a member token, but a proxy route matches the
 * address as sent: /Worlds/default.json and /%77orlds/default.json went to the file server instead, which opened
 * worlds/default.json on a case-insensitive disk and answered 200 with the world's member tokens, and /summaries was
 * never proxied. vite.config.ts now sets server.fs.deny (FILE_SERVER_DENY), Vite's own list included. The secrets are
 * the ones a machine keeps inside the repo: .mcp.local.json, .claude/, and the Android release signing files in
 * mobile/android/ (keystore.properties holds the keystore's passwords), which Vite's own list does not cover.
 *
 * Vite runs here for real, from the repo's vite.config.ts, on port 0 with nothing listening behind its proxy. The data
 * is planted in a scratch folder that stands in for the repo root (the config is evaluated there, as `npm run dev`
 * evaluates it in the repo root), so nothing is written into this checkout, whose data folders may be a live server's.
 * A spelling this disk opens as a planted file must get 403; one it does not open (a case-sensitive disk, or a
 * Unicode fold this disk does not make) must at least not return the file. The repo root itself is served once, to
 * show the list leaves the app's own files alone.
 *
 * Runs with `npm run test:wave` (the wp- prefix), or alone:
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/wp-vite-file-server.test.ts
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import type { AddressInfo } from 'node:net'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, loadConfigFromFile, preview, resolveConfig, type InlineConfig } from 'vite'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'vite-file-server-')))
after(() => rmSync(SCRATCH, { recursive: true, force: true }))

/** A port nothing listens on, so the proxy's requests to the API server are refused at once. */
function closedPort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createNetServer()
    probe.once('error', fail)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo
      probe.close(() => done(port))
    })
  })
}

// The config reads these when it is evaluated: a host name given, so no tailscale CLI is asked and no machine's own
// certificate is found, and an API server that is not there.
process.env.TAILSCALE_HOSTNAME = '127.0.0.1'
process.env.API_TARGET = `http://127.0.0.1:${await closedPort()}`

/** What every planted file holds, so a response that returns one is told apart from Vite's own pages. */
const PLANTED = `planted-${process.pid}-${Date.now()}`
const PLANTED_FILES = [
  'worlds/default.json',
  'worlds/page.html',
  'scans/scan-1/model.json',
  'summaries/summary.json',
  'projects.json',
  'projects.json.bak',
  '.test-run/scans/scan-1.json',
  '.mcp.local.json',
  '.claude/settings.local.json',
  // Android release signing, where mobile/README.md ("Publishing") and mobile/.gitignore put it.
  'mobile/android/keystore.properties',
  'mobile/android/upload.jks',
  'mobile/android/app/release.keystore',
  'box.key',
  '.env',
  '.git/config',
  // Windows short 8.3 aliases of summaries/, projects.json and .env. This disk makes none, so folders and files with
  // those names stand in for them.
  'SUMMAR~1/summary.json',
  'PROJEC~1.JSO',
  'ENV~1',
]

/** A scratch stand-in for the repo root: the planted files, a page and one source file. */
function standIn(name: string): string {
  const root = join(SCRATCH, name)
  for (const file of PLANTED_FILES) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), PLANTED)
  }
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>stand-in</title>\n')
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src/fine.ts'), "export const fine = 'served'\n")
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

/** The dev server, as `npm run dev` would start it in `root`, on a free port, without a file watcher or HMR. */
async function startVite(root: string) {
  const config = await repoConfigIn(root)
  const server = await createServer({
    ...config,
    configFile: false,
    root,
    cacheDir: join(SCRATCH, `cache-${Math.random().toString(36).slice(2)}`),
    logLevel: 'silent',
    clearScreen: false,
    optimizeDeps: { ...config.optimizeDeps, noDiscovery: true, include: [] },
    server: { ...config.server, host: '127.0.0.1', port: 0, strictPort: false, watch: null, hmr: false },
  })
  await server.listen()
  return { server, port: (server.httpServer!.address() as AddressInfo).port }
}

/** GET `path` exactly as written (no normalising), over HTTPS with the self-signed certificate. */
function get(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, rejectUnauthorized: false }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => done({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', fail)
    req.end()
  })
}

/** Whether this disk opens the file `path` asks for: the path decoded as Vite decodes it, under `root` or after /@fs. */
function opensHere(root: string, path: string): boolean {
  const pathname = new URL(path, 'https://stand-in.invalid').pathname
  const decoded = decodeURIComponent(pathname)
  return existsSync(decoded.startsWith('/@fs/') ? decoded.slice('/@fs'.length) : join(root, decoded))
}

async function assertRefused(port: number, root: string, paths: string[]): Promise<void> {
  for (const path of paths) {
    const { status, body } = await get(port, path)
    assert.ok(!body.includes(PLANTED), `${path} answered ${status} with a planted file`)
    if (opensHere(root, path)) assert.equal(status, 403, `${path}: this disk opens it as a planted file, so Vite must refuse it`)
  }
}

/** `root` as a /@fs/ address, each segment percent-encoded. */
const viaFs = (root: string) => `/@fs${root.split('/').map(encodeURIComponent).join('/')}`

test('every spelling of the data folders, projects.json and the secret files is refused, under a root with glob characters in its name', async () => {
  // The deny patterns hold the root's path, so its brackets, braces, commas and +@! must be read as themselves.
  const root = standIn('ks fi (x) [y] {a,b} +@!')
  const { server, port } = await startVite(root)
  try {
    await assertRefused(port, root, [
      // The review's two spellings: a capital letter, and a percent-encoded one, under a folder the proxy sends on.
      '/Worlds/default.json',
      '/%77orlds/default.json',
      '/WORLDS/default.json',
      '/wor%6Cds/default.json',
      '/x/../Worlds/default.json',
      // Vite's other ways to a file: as a module or as text, and as an HTML page.
      '/Worlds/default.json?raw',
      '/Worlds/default.json?import',
      '/Worlds/default.json?url',
      '/Worlds/page.html',
      '/Scans/scan-1/model.json',
      '/%73cans/scan-1/model.json',
      '/%C5%BFcans/scan-1/model.json', // ſ, which APFS opens as s
      // summaries/ was never proxied, so even its plain spelling reached the file server.
      '/summaries/summary.json',
      '/Summaries/summary.json',
      '/summarie%C5%BF/summary.json',
      // /projects is proxied, so projects.json and the copies beside it are reached by any other spelling.
      '/Projects.json',
      '/%70rojects.json',
      '/PROJECTS.JSON.bak',
      '/.test-run/scans/scan-1.json',
      '/.TEST-RUN/scans/scan-1.json',
      '/.te%EF%AC%86-run/scans/scan-1.json', // ﬆ, which APFS opens as st
      '/.mcp.local.json',
      '/.MCP.LOCAL.JSON',
      '/.claude/settings.local.json',
      '/.Claude/settings.local.json',
      // The signing passwords and keystores, in a folder below the root, under a case change, a percent-encoded letter
      // and the Kelvin sign.
      '/mobile/android/keystore.properties',
      '/mobile/android/KEYSTORE.PROPERTIES',
      '/mobile/android/%6Beystore.properties',
      '/mobile/android/keystore.properties?raw',
      '/mobile/android/upload.jks',
      '/mobile/android/upload.JKS',
      '/mobile/android/upload.j%6Bs',
      '/mobile/android/app/release.keystore',
      '/Mobile/Android/App/release.KeyStore',
      '/mobile/android/app/release.%6Beystore',
      '/mobile/android/app/release.%E2%84%AAeystore',
      // Vite's own list, kept: a key file (also with the Kelvin sign, which APFS opens as k), .env and .git.
      '/box.key',
      '/box.KEY',
      '/box.%E2%84%AAey',
      '/.env',
      '/.ENV',
      '/.git/config',
      '/.GIT/config',
      // Windows opens a name by its short 8.3 alias too, and Vite's list has none of them.
      '/SUMMAR~1/summary.json',
      '/summar~1/summary.json',
      '/PROJEC~1.JSO',
      '/ENV~1',
    ])
    assert.deepEqual(await get(port, '/src/fine.ts').then(({ status }) => status), 200, 'a source file next to them is served')
  } finally {
    await server.close()
  }
})

test('a /@fs/ address is refused too, including one that spells the root itself with a fold', async () => {
  const name = 'ks fi (x) [y]'
  const root = standIn(name)
  const respelled = (from: string, to: string) => `${root.slice(0, -name.length)}${name.replace(from, to)}`
  const { server, port } = await startVite(root)
  try {
    await assertRefused(port, root, [
      `${viaFs(root)}/worlds/default.json`,
      `${viaFs(root)}/Worlds/default.json`,
      `${viaFs(root)}/summaries/summary.json`,
      `${viaFs(root)}/.claude/settings.local.json`,
      `${viaFs(root)}/mobile/android/keystore.properties`,
      `${viaFs(root)}/mobile/android/Upload.Jks`,
      // Vite admits a /@fs/ path under its root by comparing lower case, and the Kelvin sign lowercases to k: without
      // the root spelled with folds in the patterns, this one passed both checks.
      `${viaFs(respelled('k', '\u212A'))}/worlds/default.json`,
      `${viaFs(respelled('s', '\u017F'))}/worlds/default.json`,
      `${viaFs(respelled('fi', '\uFB01'))}/worlds/default.json`,
    ])
    assert.equal((await get(port, `${viaFs(root)}/src/fine.ts`)).status, 200, 'a source file is still served through /@fs/')
  } finally {
    await server.close()
  }
})

test('the app itself is still served from the repo root: pages, source, public files, Vite\'s client and dependencies', async () => {
  const { server, port } = await startVite(ROOT)
  try {
    for (const path of ['/index.html', '/scanner.html', '/src/main.ts', '/manifest.json', '/@vite/client', '/node_modules/vite/package.json']) {
      assert.equal((await get(port, path)).status, 200, path)
    }
    // And Vite's own list still holds in the repo: its .env.example and .npmrc are refused, as before.
    for (const path of ['/.env.example', '/.npmrc']) assert.equal((await get(port, path)).status, 403, path)
  } finally {
    await server.close()
  }
})

test('Vite\'s own deny list is all there: setting server.fs.deny replaces it', async () => {
  const defaults = (await resolveConfig({ configFile: false, logLevel: 'silent', root: SCRATCH }, 'serve')).server.fs.deny
  assert.ok(defaults.length >= 6, `Vite's default list was read (${defaults.join(', ')})`)
  const ours = (await repoConfigIn(SCRATCH)).server?.fs?.deny ?? []
  for (const pattern of defaults) assert.ok(ours.includes(pattern), `vite.config.ts drops Vite's own ${pattern}`)
})

test('vite preview serves the build output alone, so the data beside it is out of reach there too', async () => {
  const root = standIn('preview-root')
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
    const paths = [
      '/Worlds/default.json',
      '/summaries/summary.json',
      '/.claude/settings.local.json',
      '/Projects.json',
      '/mobile/android/keystore.properties',
      `${viaFs(root)}/worlds/default.json`,
    ]
    for (const path of paths) {
      const { status, body } = await get(port, path)
      assert.ok(!body.includes(PLANTED), `${path} answered ${status} with a planted file`)
    }
    assert.equal((await get(port, '/index.html')).status, 200, 'the built page is served')
  } finally {
    await server.close()
  }
})
