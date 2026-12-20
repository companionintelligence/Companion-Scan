#!/usr/bin/env node
/**
 * ios-sim-smoke.mjs — optional: do the editor's More menu and its Share sheet draw in Safari on an iPhone Simulator?
 *
 *   npm run test:ios-sim
 *   npm run test:ios-sim -- --device "iPhone 17 Pro" --out /tmp/ios-sim-shots
 *
 * Needs a Mac with Xcode, and AXe (`brew install cameroncooke/axe/axe`). It is not part of `npm run verify` and runs
 * nothing in CI. What it starts, it stops: a mock API server and the editor over plain HTTP (vite.http.config.ts) on free
 * ports, seeded with eight test homes; and the simulator, only when it was not already booted. Other simulators and
 * other processes are never touched.
 *
 *   --device <name|udid>   The simulator. Default: the booted iPhone, else "iPhone 17 Pro".
 *   --out <dir>            Where the screenshots go. Default: .test-run/ios-sim-smoke (git ignores .test-run).
 *   --keep                 Leave the servers, and a simulator this script booted, running, and print how to stop them.
 *   --vite-port <n>        Start looking for a free port for the editor at n (default: any free port).
 *   --api-port <n>         The same for the API server.
 *
 * For each menu it taps the button, takes a screenshot, and decides two things:
 *
 *   opened  the page answers for the panel's own text. `axe describe-ui --point` asks the accessibility tree what is at
 *           a point, and the web page's elements answer with their labels and frames. A label under the bar that was
 *           not there with every menu closed means the page opened the menu. Drawn counts as opened too.
 *   drawn   pixels. The region under the bar, where a phone shows every panel, is compared with a screenshot taken just
 *           before the tap. A panel that is drawn changes a sixth to two fifths of it (17 to 41% on an iPhone 17 Pro); one
 *           that is not changes none. At least 5% counts as drawn.
 *
 * Why pixels decide "drawn" and the accessibility tree does not: the fault this exists for left the panel open in the
 * page and invisible on screen (iOS Safari clipped a fixed panel to the scrolling top bar, wireMenuPanels in
 * src/viewer/editor-layout.ts). With the fix removed, the accessibility tree still named every panel's text at the right
 * place and no pixel changed. Only the screenshot shows what a person sees. A screenshot of the closed editor taken
 * twice must agree, or the scene is moving and the script says so instead of guessing.
 *
 * What it does not show: anything about a physical phone. The Simulator runs the Mac's graphics, not an iPhone's.
 *
 * Exit 0: every menu drew. 1: a menu did not draw, or the page never came up. 2: a tool or simulator is missing.
 */
import { execFile, spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  MENUS, STILL_MAX_FRACTION, changedFraction, decodePng, findMenuButtons, menuVerdict, panelContentSeen,
  panelProbePoints, panelRegion, parseProbe, pickSimulator,
} from './lib/ios-sim-check.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const AXE_HINT = 'Install it with: brew install cameroncooke/axe/axe'
const XCODE_HINT = 'Install Xcode from the App Store, open it once, and run: sudo xcode-select -s /Applications/Xcode.app'

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const log = (message) => console.log(`[ios-sim] ${message}`)

class Missing extends Error {}

function run(command, args, { timeout = 60_000, env } = {}) {
  return new Promise((done, fail) => {
    execFile(command, args, { timeout, env, cwd: root, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout
        error.stderr = stderr
        fail(error)
      } else {
        done(stdout)
      }
    })
  })
}

/** A tap through AXe. A simulator that has just booted refuses input for a while, and says so before sending anything. */
async function tap(udid, point) {
  const args = ['tap', '-x', String(Math.round(point.x)), '-y', String(Math.round(point.y)), '--udid', udid]
  let reason = ''
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      await run('axe', args)
      return
    } catch (error) {
      reason = (error.stderr || error.message || '').trim().split('\n')[0]
      if (!/refused|no input was sent/i.test(`${error.stderr}${error.message}`)) break
      await sleep(4000)
    }
  }
  throw new Error(`AXe could not tap at ${Math.round(point.x)},${Math.round(point.y)}: ${reason}`)
}

async function mapLimit(items, limit, work) {
  const results = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await work(items[index])
    }
  }))
  return results
}

// What this script started, stopped in reverse order on the way out. Nothing else is ever stopped.
const cleanups = []
let cleaned = false
async function cleanUp() {
  if (cleaned) return
  cleaned = true
  for (const stop of cleanups.reverse()) {
    try { await stop() } catch (error) { console.error(`[ios-sim] cleanup: ${error.message}`) }
  }
}
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(signal, () => { cleanUp().finally(() => process.exit(code)) })
}

function usageError(message) {
  console.error(`[ios-sim] ${message}`)
  process.exit(2)
}

let options
try {
  options = parseArgs({
    options: {
      device: { type: 'string' },
      out: { type: 'string' },
      keep: { type: 'boolean', default: false },
      'vite-port': { type: 'string' },
      'api-port': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  }).values
} catch (error) {
  usageError(error.message)
}
if (options.help) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*\n/, '').replace(/^ \* ?/gm, ''))
  process.exit(0)
}

async function freePort(first) {
  const candidates = first ? Array.from({ length: 10 }, (_, index) => Number(first) + index) : [0]
  for (const port of candidates) {
    try {
      return await new Promise((done, fail) => {
        const server = net.createServer()
        server.once('error', fail)
        server.listen(port, () => {
          const bound = server.address().port
          server.close(() => done(bound))
        })
      })
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error
    }
  }
  throw new Error(`no free port from ${first} to ${Number(first) + 9}`)
}

function tail(file, lines = 12) {
  try { return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-lines).join('\n') } catch { return '' }
}

/** Starts a child in its own process group, its output in a file (a pipe the parent does not drain stalls it). */
function launch(name, command, args, env, runDir) {
  const logPath = join(runDir, `${name}.log`)
  const fd = openSync(logPath, 'a')
  const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', fd, fd], detached: true })
  closeSync(fd)
  const handle = { name, child, logPath, exited: false }
  child.on('exit', () => { handle.exited = true })
  child.unref()
  cleanups.push(async () => {
    if (options.keep || handle.exited) return
    try { process.kill(-child.pid, 'SIGTERM') } catch { return }
    for (let waited = 0; waited < 5000 && !handle.exited; waited += 100) await sleep(100)
    if (!handle.exited) { try { process.kill(-child.pid, 'SIGKILL') } catch { /* gone */ } }
  })
  return handle
}

async function waitForUrl(url, label, handle, timeoutMs = 90_000, requestMs = 5000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (handle.exited) throw new Error(`${label} exited early:\n${tail(handle.logPath)}`)
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(requestMs) })
      if (response.ok) return
    } catch { /* not yet */ }
    await sleep(500)
  }
  throw new Error(`${label} did not answer at ${url} in ${timeoutMs / 1000} s:\n${tail(handle.logPath)}`)
}

/**
 * Asks for the editor's first script, which Vite answers only once it has bundled the dependencies. Without this the first
 * page load waits for that, a minute or more on a busy Mac, and a tap sent meanwhile acts on the page's plain HTML.
 */
async function warmUp(origin, handle) {
  log('warming up the editor (Vite bundles its dependencies on the first request)')
  const html = await (await fetch(`${origin}/viewer.html`)).text()
  const entries = [...html.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g)].map((match) => match[1]).filter((src) => src.startsWith('/'))
  for (const src of entries) await waitForUrl(`${origin}${src}`, `the editor's script ${src}`, handle, 240_000, 120_000)
}

async function preflight() {
  if (process.platform !== 'darwin') throw new Missing('this needs a Mac: the iOS Simulator only runs on macOS')
  try {
    await run('axe', ['--version'], { timeout: 20_000 })
  } catch (error) {
    if (error.code === 'ENOENT') throw new Missing(`axe is not installed. ${AXE_HINT}`)
    throw new Missing(`axe did not run (${error.message.split('\n')[0]}). ${AXE_HINT}`)
  }
  let list
  try {
    list = JSON.parse(await run('xcrun', ['simctl', 'list', 'devices', '--json'], { timeout: 60_000 }))
  } catch (error) {
    throw new Missing(`xcrun simctl is not available (${(error.stderr || error.message).split('\n')[0]}). ${XCODE_HINT}`)
  }
  const picked = pickSimulator(list, options.device)
  if (picked.error) throw new Missing(`${picked.error}. --device takes the name or UDID of an iPhone from: xcrun simctl list devices`)
  return picked.device
}

async function simulatorState(udid) {
  const list = JSON.parse(await run('xcrun', ['simctl', 'list', 'devices', '--json']))
  for (const devices of Object.values(list.devices)) {
    const found = devices.find((device) => device.udid === udid)
    if (found) return found.state
  }
  return 'Unknown'
}

/** Boots the simulator unless somebody has, and says whether this script did, which decides who shuts it down. */
async function bootIfNeeded(device) {
  let state = await simulatorState(device.udid)
  if (state === 'Shutting Down') throw new Error(`${device.name} is shutting down; run this again in a moment`)
  let bootedHere = false
  if (state === 'Shutdown') {
    log(`booting ${device.name} (${device.udid})`)
    try {
      await run('xcrun', ['simctl', 'boot', device.udid])
      bootedHere = true
    } catch (error) {
      state = await simulatorState(device.udid)
      if (state !== 'Booted' && state !== 'Booting') throw new Error(`could not boot ${device.name}: ${(error.stderr || error.message).trim()}`)
    }
  } else {
    log(`${device.name} is already ${state.toLowerCase()}: leaving it running afterwards`)
  }
  if (bootedHere && !options.keep) {
    cleanups.push(async () => {
      log(`shutting down ${device.name}`)
      await run('xcrun', ['simctl', 'shutdown', device.udid], { timeout: 120_000 })
    })
  }
  await run('xcrun', ['simctl', 'bootstatus', device.udid], { timeout: 180_000 }).catch(() => {})
  return bootedHere
}

const SETTLE_MS = 60_000

async function main() {
  const device = await preflight()
  const udid = device.udid
  const outDir = resolve(options.out ?? join(root, '.test-run', 'ios-sim-smoke'))
  mkdirSync(outDir, { recursive: true })
  const runDir = mkdtempSync(join(os.tmpdir(), 'ios-sim-smoke-'))
  for (const name of ['scans', 'worlds', 'summaries']) mkdirSync(join(runDir, name))
  if (!options.keep) cleanups.push(async () => rmSync(runDir, { recursive: true, force: true }))

  const apiPort = await freePort(options['api-port'])
  const vitePort = await freePort(options['vite-port'])
  const apiUrl = `http://127.0.0.1:${apiPort}`
  const pageUrl = `http://localhost:${vitePort}/viewer.html?world=default`

  log(`API server on :${apiPort}, editor on :${vitePort}, data in ${runDir}`)
  const api = launch('server', process.execPath, ['server/main.ts'], {
    INFERENCE_MODE: 'mock',
    PORT: String(apiPort),
    SCANS_DIR: join(runDir, 'scans'),
    WORLDS_DIR: join(runDir, 'worlds'),
    SUMMARIES_DIR: join(runDir, 'summaries'),
    VITE_PORT: String(vitePort),
    ALLOW_DEV_ORIGINS: '1',
  }, runDir)
  await waitForUrl(`${apiUrl}/health`, 'the API server', api)

  if (!existsSync(join(root, 'test-data', 'homes', 'index.json'))) {
    log('generating the test homes')
    await run(process.execPath, ['scripts/generate-test-homes.mjs'], { timeout: 120_000 })
  }
  await run(process.execPath, ['scripts/seed-test-homes.mjs'], { timeout: 180_000, env: { ...process.env, SERVER_URL: apiUrl, COUNT: '8' } })
    .catch((error) => { throw new Error(`seeding the test homes failed:\n${(error.stdout || '') + (error.stderr || '')}`.trimEnd()) })
  log('seeded 8 test homes')

  // The same plain-HTTP front end the hand run used. localhost, so a page is a secure context and the server admits it.
  // Its dependency cache is this run's own: node_modules/.vite is shared with every other Vite in the checkout, and
  // two of them rewriting it under a page that is loading leave that page half started.
  const viteConfig = join(runDir, 'vite.config.mjs')
  writeFileSync(
    viteConfig,
    `import base from '${pathToFileURL(join(root, 'vite.http.config.ts')).href}'\n` +
      `export default { ...base, cacheDir: ${JSON.stringify(join(runDir, 'vite-cache'))} }\n`,
  )
  const vite = launch('vite', 'npx', ['vite', '--config', viteConfig, '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], {
    API_TARGET: apiUrl,
    TAILSCALE_HOSTNAME: 'localhost',
  }, runDir)
  await waitForUrl(`http://127.0.0.1:${vitePort}/viewer.html`, 'the editor', vite)
  await warmUp(`http://127.0.0.1:${vitePort}`, vite)

  await bootIfNeeded(device)
  const screen = await settle(udid)

  const shots = new Map()
  const shoot = async (name) => {
    const path = join(outDir, `${name}.png`)
    await run('xcrun', ['simctl', 'io', udid, 'screenshot', path])
    const png = decodePng(readFileSync(path))
    shots.set(path, png)
    return { path, png }
  }
  const probe = async (x, y) => {
    try {
      return parseProbe(await run('axe', ['describe-ui', '--minimal-keys', '--point', `${Math.round(x)},${Math.round(y)}`, '--udid', udid], { timeout: 60_000 }))
    } catch {
      return null
    }
  }

  log(`opening ${pageUrl}`)
  await run('xcrun', ['simctl', 'openurl', udid, pageUrl])
  const ready = await waitUntilDrawn({ udid, screen, probe, shoot, outDir })
  const { bar, region } = ready
  const closedLabels = ready.closedLabels
  const points = panelProbePoints(bar.bottom, screen.width)

  const rows = []
  let step = 0
  for (const menu of MENUS) {
    step++
    const row = { menu: menu.name, opened: false, drawn: false, changed: 0, path: '-', note: '' }
    rows.push(row)
    let target = bar.buttons[menu.name]
    const check = await probe(target.x, target.y)
    if (check?.label !== menu.name) {
      const again = findMenuButtons(await locateRow(probe, screen.width, Math.round(target.y)))
      if (!again.buttons[menu.name]) { row.note = 'button not found'; continue }
      target = again.buttons[menu.name]
    }
    const before = await shoot(`${String(step).padStart(2, '0')}-${menu.name.toLowerCase()}-closed`)
    await tap(udid, target)
    await sleep(1500)
    const after = await shoot(`${String(step).padStart(2, '0')}-${menu.name.toLowerCase()}-open`)
    row.path = after.path
    row.changed = changedFraction(before.png, after.png, region)
    const seen = await mapLimit(points, 5, (point) => probe(point.x, point.y).then((hit) => hit?.label ?? null))
    const verdict = menuVerdict({ changed: row.changed, noise: ready.noise })
    row.drawn = verdict.drawn
    row.opened = row.drawn || panelContentSeen(closedLabels, seen)
    if (verdict.unsound) row.note = 'scene was moving'

    // Close it again, and check the screen is back to how it was, so the next menu starts from the same place.
    for (let attempt = 0; attempt < 2; attempt++) {
      await tap(udid, target)
      await sleep(1000)
      const closed = await shoot(`${String(step).padStart(2, '0')}-${menu.name.toLowerCase()}-after`)
      if (changedFraction(ready.baseline.png, closed.png, region) <= STILL_MAX_FRACTION) break
      if (attempt === 1) row.note = [row.note, 'did not close'].filter(Boolean).join('; ')
    }
  }

  report(rows, device)
  if (options.keep) keepNote({ api, vite, apiPort, vitePort, pageUrl, device, runDir })
  return rows.every((row) => row.drawn) ? 0 : 1
}

/** Waits for the simulator to answer the accessibility service, up to a minute after the boot. */
async function settle(udid) {
  const started = Date.now()
  let last = ''
  while (Date.now() - started < SETTLE_MS) {
    try {
      // A point in the rounded status-bar corner may have no accessible element
      // even when Safari is ready. Require the actual window frame we use below.
      return await screenSize(udid)
    } catch (error) {
      last = (error.stderr || error.message || '').trim().split('\n')[0]
    }
    await sleep(2000)
  }
  throw new Error(`the simulator did not answer AXe within ${SETTLE_MS / 1000} s after booting${last ? `: ${last}` : ''}`)
}

async function screenSize(udid) {
  const tree = JSON.parse(await run('axe', ['describe-ui', '--minimal-keys', '--udid', udid], { timeout: 20_000 }))
  const frame = tree?.[0]?.frame
  if (!(frame?.width > 0 && frame.height > 0)) throw new Error('AXe did not report the screen size')
  return { width: frame.width, height: frame.height }
}

/** Probes along one row of the screen, left to right, for the menu buttons. */
async function locateRow(probe, width, y) {
  const xs = []
  for (let x = 4; x < width - 2; x += 14) xs.push(x)
  return (await mapLimit(xs, 5, (x) => probe(x, y))).filter(Boolean)
}

/**
 * Opens the editor's page and waits until it is drawn: its menu buttons answer at one row under the status bar, the project
 * button no longer says it is loading (the page's scripts have run), and two screenshots a second apart agree.
 * Returns where the buttons are, the region to compare, the closed screen, and how much two shots of it differ.
 */
async function waitUntilDrawn({ udid, screen, probe, shoot, outDir }) {
  const started = Date.now()
  const limit = 150_000
  let lastSeen = 'nothing yet'
  while (Date.now() - started < limit) {
    for (const y of [96, 88, 104, 80, 112, 72, 120]) {
      const found = findMenuButtons(await locateRow(probe, screen.width, y))
      if (found.loading) { lastSeen = 'the page is still loading its project'; break }
      if (!found.complete) { lastSeen = `the menu buttons were not found on the row at ${y} pt`; continue }
      await sleep(2000)
      const first = await shoot('00-editor')
      const factor = first.png.width / screen.width
      const region = panelRegion(found.bottom, screen.width, factor)
      await sleep(1000)
      const second = await shoot('00-editor-again')
      const noise = changedFraction(first.png, second.png, region)
      if (noise > 0.005 && Date.now() - started < limit - 10_000) { lastSeen = `the screen was still changing (${(noise * 100).toFixed(1)}%)`; break }
      const points = panelProbePoints(found.bottom, screen.width)
      const closedLabels = await mapLimit(points, 5, (point) => probe(point.x, point.y).then((hit) => hit?.label ?? null))
      log(`the editor is drawn after ${Math.round((Date.now() - started) / 1000)} s`)
      return { bar: found, region, baseline: second, noise, closedLabels }
    }
    await sleep(2000)
  }
  await shoot('00-not-drawn').catch(() => {})
  throw new Error(
    `the editor was not drawn in ${limit / 1000} s (${lastSeen}); see ${join(outDir, '00-not-drawn.png')}.\n` +
    'The simulator\'s Safari keeps files from earlier pages on the same port, and a stale one can stop the page starting: ' +
    'run again without --vite-port, or with another.',
  )
}

function report(rows, device) {
  const yes = (value) => (value ? 'yes' : 'NO')
  const lines = [['Menu', 'Opened', 'Drawn', 'Changed', 'Screenshot']]
  for (const row of rows) {
    lines.push([row.menu, yes(row.opened), yes(row.drawn), `${(row.changed * 100).toFixed(1)}%`, row.path + (row.note ? `  (${row.note})` : '')])
  }
  const widths = lines[0].map((_, column) => Math.max(...lines.map((line) => line[column].length)))
  console.log(`\n${device.name} (${device.udid}), ${device.runtime.replace(/^.*SimRuntime\./, '')}`)
  for (const line of lines) console.log(line.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd())
  const failed = rows.filter((row) => !row.drawn).map((row) => row.menu)
  console.log(failed.length === 0 ? '\nBoth draw.' : `\nNot drawn: ${failed.join(', ')}.`)
}

function keepNote({ api, vite, apiPort, vitePort, pageUrl, device, runDir }) {
  console.log(`\n--keep: left running. The editor is ${pageUrl}`)
  console.log(`  stop the servers: kill -- -${api.child.pid} -${vite.child.pid}   (API :${apiPort}, editor :${vitePort}); then rm -r ${runDir}`)
  console.log(`  the simulator, if this run booted it: xcrun simctl shutdown ${device.udid}`)
}

let code = 1
try {
  code = await main()
} catch (error) {
  if (error instanceof Missing) {
    console.error(`[ios-sim] ${error.message}`)
    code = 2
  } else {
    console.error(`[ios-sim] ${error.message}`)
    code = 1
  }
} finally {
  await cleanUp()
}
process.exit(code)
