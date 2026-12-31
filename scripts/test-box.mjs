#!/usr/bin/env node
/**
 * test-box.mjs — self-contained automated test loop for a single box.
 *
 *   npm run test:box
 *   # Linux with unprivileged user namespaces, iproute2 and local dependencies:
 *   TEST_BOX_PROJECTS=chromium-mock sh scripts/test-box-loopback.sh --workers=2 --retries=0 tests/mock-editor-tools.spec.ts
 *   TEST_BOX_METAL=1 TEST_BOX_PROJECTS=chromium-mock npm run test:box -- tests/mock-splat-toolbox.spec.ts
 *   VITE_ENABLE_WEBRTC_LIVE=true TEST_BOX_PROJECTS=webkit-iphone15,webkit-desktop,chromium-mock npm run test:box -- tests/ar-scan.spec.ts tests/mock-rtc-*.spec.ts
 *
 * Boots an isolated API server (node server/main.ts: mock inference, :8100, data under .test-run/)
 * plus a Vite dev server (:5273) proxying to it, generates the test corpus if
 * missing, seeds the world, runs the `api` + `chromium-mock` Playwright
 * projects against them, and tears everything down. Never touches the
 * long-lived :8000/:5173 servers or the real scans/ and worlds/ dirs.
 *
 * Env knobs: TEST_BOX_API_PORT (8100), TEST_BOX_VITE_PORT (5273),
 * TEST_BOX_PROJECTS (the Playwright projects, comma-separated; `api,chromium-mock`
 * unless set, scripts/lib/test-box-projects.mjs), CHROMIUM_EXECUTABLE_PATH
 * (forwarded to Playwright). The two Safari profiles, which no workflow runs:
 *   TEST_BOX_PROJECTS=webkit-iphone15,webkit-desktop npm run test:box
 *
 * Extra command-line arguments are forwarded to Playwright, so a single spec can be run
 * on its own ports: npm run test:box -- tests/mock-offline-queue.spec.ts --repeat-each=3
 */
import { createHash } from 'node:crypto'
import { spawn, execSync, execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { boxProjects } from './lib/test-box-projects.mjs'

const isWindows = process.platform === 'win32'

/**
 * spawn() that also works on Windows.
 *
 * Node >= 18.20 refuses to launch .cmd/.bat shims (which is what `npx` and
 * `npm` are on Windows) unless a shell is used — it throws EINVAL. Shell mode
 * re-joins argv into one command string, so any argument containing spaces
 * has to be quoted here or it would split apart.
 */
function spawnCompat(cmd, args, opts = {}) {
  if (!isWindows) return spawn(cmd, args, opts)
  const quoted = args.map((a) => (/[\s"]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : a))
  return spawn(cmd, quoted, { ...opts, shell: true })
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const API_PORT = Number(process.env.TEST_BOX_API_PORT ?? 8100)
const VITE_PORT = Number(process.env.TEST_BOX_VITE_PORT ?? 5273)
const API_URL = `http://localhost:${API_PORT}`
const VITE_URL = `https://localhost:${VITE_PORT}`
const RUN_DIR = join(root, '.test-run')

const children = []
function shutdown(code) {
  for (const child of children) {
    try {
      if (isWindows) {
        // No POSIX process groups here, so a negative pid is meaningless
        // (it throws EINVAL). taskkill /T walks the tree instead, which is
        // what `detached` + negative-pid buys us on POSIX.
        execSync(`taskkill /pid ${child.pid} /T /F`, { stdio: 'ignore' })
      } else {
        process.kill(-child.pid, 'SIGTERM')
      }
    } catch { /* already gone */ }
  }
  process.exit(code)
}
process.on('SIGINT', () => shutdown(130))
process.on('SIGTERM', () => shutdown(143))

function launch(name, cmd, args, env) {
  // Redirect stdout+stderr to a log file rather than a pipe: draining a child's
  // stdout through the parent event loop stalls under the chromium-mock request
  // burst, and once the pipe buffer fills the server's console.log (a blocking
  // write to a pipe on Linux) wedges it mid-request. A file fd never backpressures the child.
  const logPath = join(RUN_DIR, `${name}.log`)
  const logFd = openSync(logPath, 'a')
  console.log(`[test-box] ${name} logs → ${logPath}`)
  const child = spawnCompat(cmd, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ['ignore', logFd, logFd],
    // POSIX: own process group so shutdown kills grandchildren too. Windows
    // has no equivalent — shutdown() uses taskkill /T there instead, and
    // combining detached with shell mode just orphans the cmd.exe wrapper.
    detached: !isWindows,
  })
  child.on('exit', (code) => {
    if (!finished) {
      console.error(`[test-box] ${name} exited early (code ${code})`)
      shutdown(1)
    }
  })
  children.push(child)
  return child
}

async function waitFor(url, label, timeoutMs = 60_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(2000) })
      if (resp.ok) { console.log(`[test-box] ${label} up (${Date.now() - started}ms)`); return }
    } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500))
  }
  console.error(`[test-box] timeout waiting for ${label} at ${url}`)
  shutdown(1)
}

let finished = false

// Fresh isolated data dirs each run
rmSync(RUN_DIR, { recursive: true, force: true })
for (const d of ['scans', 'worlds', 'summaries']) mkdirSync(join(RUN_DIR, d), { recursive: true })

// Both fixtures are served from the box, even with a developer's SESSIONS_DIR set.
const sessionDir = join(RUN_DIR, 'scans', 'sessions')
const fixtureEnv = { ...process.env, SCANS_DIR: join(RUN_DIR, 'scans'), SESSIONS_DIR: sessionDir }
try {
  execFileSync(process.execPath, ['scripts/make-splat-fixture.mjs'], { cwd: root, stdio: 'inherit', env: fixtureEnv })
  console.log('[test-box] generated splat-train fixture')
} catch (e) {
  console.warn('[test-box] splat fixture generation failed (spec will skip):', e.message)
}

// Prefer an existing LingBot-Map video session. Otherwise use the synthetic fixture's
// frames so the seven server and viewer checks run on a fresh checkout without a download.
const lingbotFixture = join(root, 'scans', 'sessions', 'sess-fixture-lingbot')
const splatFrames = join(sessionDir, 'sess-fixture-splat')
if (existsSync(join(lingbotFixture, 'lingbot-map.manifest.json'))) {
  cpSync(lingbotFixture, join(sessionDir, 'sess-fixture-lingbot'), { recursive: true })
  console.log('[test-box] mirrored lingbot-map fixture session')
} else if (existsSync(splatFrames)) {
  execFileSync(process.execPath, ['scripts/make-lingbot-fixture.mjs', '--frames-from', splatFrames],
    { cwd: root, stdio: 'inherit', env: fixtureEnv })
  console.log('[test-box] generated lingbot-map fixture')
}

// 1. Corpus (idempotent, ~seconds)
if (!existsSync(join(root, 'test-data', 'cv', 'expected.json'))) {
  console.log('[test-box] generating test corpus…')
  execSync('npm run gen:test-data', { cwd: root, stdio: 'inherit' })
}

// 2. Servers
// The same Node that runs this script: the repo's engines field already holds it to Node 26.
launch('server', process.execPath, ['server/main.ts'], {
  INFERENCE_MODE: 'mock',
  LISTEN_HOST: '127.0.0.1',
  PORT: String(API_PORT),
  SCANS_DIR: join(RUN_DIR, 'scans'),
  SESSIONS_DIR: sessionDir,
  WORLDS_DIR: join(RUN_DIR, 'worlds'),
  SUMMARIES_DIR: join(RUN_DIR, 'summaries'),
  // Without this, the isolated server's viteBaseUrlFromEnv() defaults to 5173 even
  // though this run's real Vite is on TEST_BOX_VITE_PORT — its share links/QR
  // output would then leak the wrong port instead of this instance's own.
  VITE_PORT: String(VITE_PORT),
  // The pages under test are served by this run's own Vite on https://localhost:<port>, and the
  // server admits localhost and LAN origins only behind this flag (server/origin.ts). Without it
  // the viewer's /events WebSocket is refused and every spec that waits for a live job update
  // (mock-optimize-scan-job-update) times out. This box is localhost-only and isolated, which is
  // exactly what the flag is for.
  ALLOW_DEV_ORIGINS: '1',
  // No street map: a test run asks nobody for tiles. A spec about the map answers /capabilities and /map-tiles itself.
  MAP_TILE_SOURCE: 'none',
})
// Vite's default recursive file watcher watches every GLB the seed dumps into
// .test-run/scans (plus node_modules) — on this shared box that exhausts the
// system inotify watch limit and crashes vite with ENOSPC mid-seed. This is a
// headless test run, so HMR/watch buys us nothing; disable it via a throwaway
// no-watch config that extends the real vite.config.ts. Cleaned up on exit.
// A second Vite process replacing a running dev server's optimized dependencies can
// load two copies of Three.js into LocAR. Keep this cache separate. Vite serves its
// modules to the browser, so the private .test-run directory cannot hold the cache.
// Parallel worktrees can share node_modules, but have different optimizer inputs.
const cacheKey = createHash('sha256').update(root).digest('hex').slice(0, 16)
const NOWATCH_CONFIG = join(RUN_DIR, '.vite.nowatch.mjs')
writeFileSync(
  NOWATCH_CONFIG,
  // pathToFileURL, not a raw path: on Windows the raw form is
  // C:\devel\...\vite.config.ts, whose backslashes are escape sequences inside
  // this string literal and which isn't a valid module specifier anyway.
  `import base from '${pathToFileURL(join(root, 'vite.config.ts')).href}'\n` +
    `export default { ...base, cacheDir: 'node_modules/.vite-test-box-${cacheKey}', server: { ...(base.server || {}), watch: null } }\n`,
)
launch('vite', 'npx', ['vite', '--config', NOWATCH_CONFIG, '--host', '127.0.0.1', '--port', String(VITE_PORT), '--strictPort'], {
  API_TARGET: API_URL,
  // The box is reached at https://localhost only, so Vite is named localhost, as scripts/video-stage.mjs names its own.
  // Named for this machine's Tailscale host instead, it would serve that host's certificate, and refuse to start
  // when that one has expired (vite.config.ts): a run that needs no trusted certificate would end "vite exited early".
  // With no pair for localhost, Vite serves its self-signed certificate, which the probes below accept.
  TAILSCALE_HOSTNAME: 'localhost',
})

// TLS probe against the dev cert (hostname mismatch on localhost is expected)
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
await waitFor(`${API_URL}/health`, 'api server')
await waitFor(`${VITE_URL}/health`, 'vite proxy')

try {
  // 3. Seed the world (api specs also upload their own; editor specs want a populated world).
  // Async spawn, not execSync: a blocked parent loop stops draining the servers'
  // stdout pipes, and once the 64KB pipe buffer fills, the server's blocking console.log
  // wedges it mid-request.
  await new Promise((resolve, reject) => {
    const seed = spawnCompat('node', ['scripts/seed-test-homes.mjs'], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, SERVER_URL: API_URL },
    })
    seed.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`seed-test-homes exited ${code}`)))
    seed.on('error', reject)
  })

  // 4. Test suites
  const projects = boxProjects(process.env)
  console.log(`[test-box] running playwright: ${projects.join(' + ')}`)
  const pw = spawnCompat('npx', ['playwright', 'test', ...projects.map((name) => `--project=${name}`), ...process.argv.slice(2)], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      API_URL,
      VITE_URL,
    },
  })
  pw.on('exit', (code) => {
    finished = true
    console.log(`[test-box] playwright exited ${code}`)
    shutdown(code ?? 1)
  })
} catch (err) {
  // A failed step must not leak the detached servers
  console.error(`[test-box] ${err.message}`)
  shutdown(1)
}
