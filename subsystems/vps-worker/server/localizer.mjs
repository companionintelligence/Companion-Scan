/**
 * MapLocalizer, the service's child (wave 22 ticket 0001; ADR 0018 decision 7).
 *
 * OpenVPS's FastAPI app at the pin, patched, run as upstream's image runs it (`python3 -m fastapi run server/main.py`, from
 * the maplocalizer folder, which is where it reads `server/.env`), with three differences:
 *
 *  - it listens on the loopback address, on a port the container does not publish, so only this service reaches it. It
 *    has no auth, allows every CORS origin and has GET admin routes (`/load_map/{id}`, `/unload_map/{id}`);
 *  - `debug=False`: debug writes the query image to disk (`hloc_localizer.py`, lines 764-783);
 *  - `maxLoadedMaps=3` (ADR 0018's three-map candidate limit: adopted, not measured) and `uploadsDir` = MAPS_DIR.
 *
 * The three settings travel as environment variables, which pydantic-settings puts before `server/.env`, so they hold even
 * on an image whose `.env` says otherwise. Nothing of MapLocalizer is published: the service forwards a query to
 * `POST /localize/geopose` with `X-OpenVPS-Map-Id`, asks `/ready`, `/health` (a count of loaded maps, never their ids),
 * `/gpu_info`, and `/unload_map/{id}` when a map is deleted.
 *
 * A child that exits is started again, after 5 s and then longer, up to a minute. Its output goes to the log with every
 * path removed.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import path from 'node:path'
import { messageOf, scrubPaths } from './build.mjs'

export const LOCALIZER_HOST = '127.0.0.1'
/** Not published by the container, and not a setting: only this service talks to it. */
export const LOCALIZER_PORT = 9051
/** ADR 0018's three-map candidate limit. Adopted, not measured: the README's GPU memory note says how to check it. */
export const MAX_LOADED_MAPS = 3

/** A first query of a map loads it: its feature extractor, matcher, retrieval model and features. Untuned. */
const LOCALIZE_TIMEOUT_MS = 120_000
const PROBE_TIMEOUT_MS = 2_000
const UNLOAD_TIMEOUT_MS = 30_000
const MAX_RESTART_DELAY_MS = 60_000
const STOP_GRACE_MS = 10_000

/** How MapLocalizer is started: an argument array, the maplocalizer folder, and its three settings in the environment. */
export function mapLocalizerCommand({ python, openvpsDir, mapsDir, port = LOCALIZER_PORT, env = process.env }) {
  return {
    bin: python,
    args: ['-u', '-B', '-m', 'fastapi', 'run', 'server/main.py', '--host', LOCALIZER_HOST, '--port', String(port)],
    cwd: path.join(openvpsDir, 'maplocalizer'),
    env: {
      ...env,
      appName: 'OpenVPS-MapLocalizer',
      uploadsDir: mapsDir,
      debug: 'False',
      maxLoadedMaps: String(MAX_LOADED_MAPS),
      workerId: 'vps-worker',
    },
  }
}

/**
 * `/gpu_info`'s answer, which is `test_gpu.getGpuInfo()`: a JSON string when CUDA is available (FastAPI then encodes it
 * again), a plain object when it is not. `{ cuda, name }`, the device's name only when CUDA is available.
 */
export function parseGpuInfo(body) {
  let report = body
  if (typeof report === 'string') {
    try {
      report = JSON.parse(report)
    } catch {
      return { cuda: false, name: null }
    }
  }
  if (typeof report !== 'object' || report === null) return { cuda: false, name: null }
  const cuda = String(report['CUDA is available']).toLowerCase() === 'true'
  const device = /^\s*\d+\s*\((.+)\)\s*$/.exec(String(report['current device'] ?? ''))
  return { cuda, name: cuda && device ? device[1].trim() : null }
}

/**
 * The real localizer: starts MapLocalizer, follows it, and asks it. `start()` returns at once; the rest never throws but
 * `unload`, which throws when a running MapLocalizer did not unload the map, so a deletion is not reported done.
 */
export function createLocalizer({
  python,
  openvpsDir,
  mapsDir,
  env = process.env,
  port = LOCALIZER_PORT,
  spawnFn = nodeSpawn,
  fetchFn = fetch,
  log = console,
  restartDelayMs = 5_000,
  readyPollMs = 1_000,
}) {
  const base = `http://${LOCALIZER_HOST}:${port}`
  const scrub = (text) => scrubPaths(text, [openvpsDir, mapsDir])
  let child = null
  let ready = false
  let stopping = false
  let gpu = null
  let restartTimer = null
  let delay = restartDelayMs

  function start() {
    if (stopping || child) return
    const command = mapLocalizerCommand({ python, openvpsDir, mapsDir, port, env })
    let proc
    try {
      proc = spawnFn(command.bin, command.args, {
        cwd: command.cwd,
        env: command.env,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      log.error?.(`[vps-worker] MapLocalizer could not be started: ${scrub(messageOf(error))}`)
      scheduleRestart()
      return
    }
    child = proc
    ready = false
    gpu = null
    eachLine(proc.stdout, (line) => log.log?.(`[maplocalizer] ${scrub(line)}`))
    eachLine(proc.stderr, (line) => log.log?.(`[maplocalizer] ${scrub(line)}`))
    proc.on('error', (error) => {
      log.error?.(`[vps-worker] MapLocalizer could not be started: ${scrub(messageOf(error))}`)
      gone(proc)
    })
    proc.on('close', (code, signal) => {
      if (!stopping) log.warn?.(`[vps-worker] MapLocalizer exited (${code ?? signal}); it is started again`)
      gone(proc)
    })
    void waitReady(proc)
  }

  function gone(proc) {
    if (child !== proc) return
    child = null
    ready = false
    gpu = null
    if (!stopping) scheduleRestart()
  }

  function scheduleRestart() {
    if (stopping || restartTimer) return
    restartTimer = setTimeout(() => {
      restartTimer = null
      start()
    }, delay)
    restartTimer.unref?.()
    delay = Math.min(delay * 2, MAX_RESTART_DELAY_MS)
  }

  async function waitReady(proc) {
    while (child === proc && !ready && !stopping) {
      try {
        const res = await fetchFn(`${base}/ready`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
        const body = await res.json().catch(() => null)
        if (res.ok && body?.ready === true && child === proc) {
          ready = true
          delay = restartDelayMs
          log.log?.('[vps-worker] MapLocalizer is ready')
          // Asked now, so /health reads it kept and stays well inside the Scan server's probe budget.
          void gpuInfo()
          return
        }
      } catch {
        // not listening yet
      }
      await new Promise((resolve) => setTimeout(resolve, readyPollMs).unref?.())
    }
  }

  async function stop() {
    stopping = true
    if (restartTimer) clearTimeout(restartTimer)
    restartTimer = null
    const proc = child
    if (!proc) return
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL') } catch { /* gone */ }
        resolve()
      }, STOP_GRACE_MS)
      timer.unref?.()
      proc.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
      try { proc.kill('SIGTERM') } catch { /* gone */ }
    })
    child = null
    ready = false
  }

  /** `{ ready, loadedMaps, maxLoadedMaps }`: how many maps MapLocalizer holds, never which. */
  async function status() {
    const none = { ready: false, loadedMaps: 0, maxLoadedMaps: MAX_LOADED_MAPS }
    if (!child || !ready) return none
    try {
      const res = await fetchFn(`${base}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
      const body = await res.json()
      if (!res.ok) return none
      const loaded = Array.isArray(body?.loaded_map_ids) ? body.loaded_map_ids.length : 0
      return { ready: true, loadedMaps: loaded, maxLoadedMaps: MAX_LOADED_MAPS }
    } catch {
      return none
    }
  }

  /** `{ cuda, name }`, as the torch MapLocalizer runs on sees it. Asked once a process is ready, then kept for it. */
  async function gpuInfo() {
    if (gpu) return gpu
    if (!child || !ready) return { cuda: false, name: null }
    try {
      const res = await fetchFn(`${base}/gpu_info`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
      if (res.ok) {
        gpu = parseGpuInfo(await res.json())
        return gpu
      }
      await res.body?.cancel()
    } catch {
      // asked again next time
    }
    return { cuda: false, name: null }
  }

  /**
   * One OSCP query, its bytes unchanged, to the map `rev`: `{ status, json }` as MapLocalizer answered, or 503 while it is
   * not ready, 502 when it did not answer and 504 when it answered too late.
   */
  async function localize(rev, { body, accept, signal }) {
    if (!child || !ready) return { status: 503, json: { ERROR: 'MapLocalizer is not ready' } }
    const timeout = AbortSignal.timeout(LOCALIZE_TIMEOUT_MS)
    try {
      const res = await fetchFn(`${base}/localize/geopose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(accept ? { Accept: accept } : {}), 'X-OpenVPS-Map-Id': rev },
        body,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
      const text = await res.text()
      let json
      try {
        json = JSON.parse(text)
      } catch {
        json = { ERROR: `MapLocalizer answered HTTP ${res.status} without JSON` }
      }
      return { status: res.status, json }
    } catch (error) {
      if (timeout.aborted) return { status: 504, json: { ERROR: `MapLocalizer did not answer within ${LOCALIZE_TIMEOUT_MS / 1000} s` } }
      return { status: 502, json: { ERROR: 'MapLocalizer did not answer' } }
    }
  }

  /**
   * Unloads `rev`. A MapLocalizer that is not running, or not ready yet, holds no map: 'not-loaded'. A running one that
   * does not unload it throws.
   */
  async function unload(rev) {
    if (!child || !ready) return 'not-loaded'
    const res = await fetchFn(`${base}/unload_map/${encodeURIComponent(rev)}`, { signal: AbortSignal.timeout(UNLOAD_TIMEOUT_MS) })
    await res.body?.cancel()
    if (!res.ok) throw new Error(`MapLocalizer answered HTTP ${res.status} to the unload`)
    return 'unloaded'
  }

  return { start, stop, status, gpu: gpuInfo, localize, unload }
}

/** Calls `fn` with each line a stream prints. */
function eachLine(stream, fn) {
  if (!stream) return
  let pending = ''
  stream.on('data', (chunk) => {
    pending += String(chunk)
    const lines = pending.split(/\r\n|\r|\n/)
    pending = lines.pop() ?? ''
    for (const line of lines) if (line.trim()) fn(line)
  })
  stream.on('end', () => {
    if (pending.trim()) fn(pending)
    pending = ''
  })
}
