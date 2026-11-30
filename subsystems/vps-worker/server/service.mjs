/**
 * The vps-worker service: the one listener of the private OpenVPS worker (wave 22 ticket 0001; ADR 0018 decisions 7 and 8).
 *
 *   GET    /health                                   VpsWorkerHealth: the pin, the profile, the licence, the localizer, the GPU
 *   PUT    /maps/:rev/inputs/:model                  cameras.bin | images.bin | points3D.bin, application/octet-stream, ≤ 64 MiB
 *   PUT    /maps/:rev/inputs/images/:session/:file   one keyframe, image/jpeg, kf-NNNNN.jpg, ≤ 16 MiB
 *   POST   /maps/:rev/build                          BuildRequest → 202 { attached: false } | 200 { attached: true }
 *   GET    /maps/:rev                                MapStatus
 *   GET    /maps/:rev/files                          MapFiles, once the build is ok
 *   GET    /maps/:rev/files/:name                    one MapFileName
 *   POST   /maps/:rev/localize                       an OSCP request, forwarded unchanged with X-OpenVPS-Map-Id: :rev
 *   DELETE /maps/:rev                                stop its build, unload it, remove its folder → { removed }
 *
 * **Who reaches it.** The Scan server alone, and the network is what makes it so: the service takes no credential (Q2). On
 * this PC both run in containers, and this one is on a private Docker network that only the Scan server's container joins,
 * with no published port (docker/compose.yaml). MapLocalizer, its child, listens on the container's loopback address.
 * A request with an `Origin` header comes from a browser: it is 403, and no CORS header is ever sent.
 *
 * **Rules.** `:rev` is MAP_ID_RE (no dot: MapLocalizer names a map by its folder's stem) and `:session` SESSION_ID_RE. A
 * POST that is not `application/json` is 415, and so is a PUT of the wrong type. A body over its limit is 413. A build
 * request whose digests do not match the uploaded bytes is 400, as is any other profile than the one (superglue included).
 * Errors are `{ error }`, with every path and keyframe name removed (`scrubPaths`).
 *
 * **Builds.** A second submit of a running or finished map re-attaches; one that ended `error` or `skipped` runs again,
 * after its inputs are uploaded again (a build, however it ends, keeps none of them). A map that is built does not change:
 * its inputs are 409. The records live in memory and are read back from the folders under MAPS_DIR at start, so a restart
 * keeps every finished map; a build cut short by the restart reads as `receiving`, and the next submit runs it again.
 *
 * No framework, and Node's built-ins only, as subsystems/4d-capture: nine routes are not worth a dependency tree on a GPU
 * worker that is never handed to anyone.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, createWriteStream, realpathSync } from 'node:fs'
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import {
  checkInputs,
  KEYFRAME_RE,
  listMapFiles,
  MAP_FILE_NAMES,
  MAP_ID_RE,
  mapFilePath,
  mapLayout,
  messageOf,
  MODEL_FILES,
  PIN,
  readStatus,
  runBuild,
  scrubPaths,
  SESSION_ID_RE,
  validateBuildRequest,
} from './build.mjs'
import { createLocalizer } from './localizer.mjs'
import { createStubLocalizer, stubSpawn } from './stub.mjs'

/** This subsystem's folder: /app/vps-worker in the image. */
export const SUBSYSTEM_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const MiB = 1024 * 1024

/** The largest bodies taken. A test passes smaller ones. */
export const LIMITS = Object.freeze({
  modelBytes: 64 * MiB,
  imageBytes: 16 * MiB,
  buildJsonBytes: 4 * MiB,
  /** An OSCP request carries one camera image in base64: a 16 MiB keyframe and its JSON. */
  localizeJsonBytes: 32 * MiB,
})

/**
 * The service's settings, its own and not the Scan server's (as 4d-capture has PORT and LISTEN_HOST). A relative path in
 * the environment is taken from the working folder; the defaults are under this subsystem's work/.
 */
export function configFromEnv(env = process.env, argv = process.argv) {
  const dir = (value, fallback) => (value ? path.resolve(value) : path.join(SUBSYSTEM_DIR, ...fallback))
  return {
    port: Number(env.PORT || 9050),
    host: env.LISTEN_HOST || '127.0.0.1',
    mapsDir: dir(env.MAPS_DIR, ['work', 'maps']),
    openvpsDir: dir(env.OPENVPS_DIR, ['work', 'openvps']),
    hlocDir: dir(env.HLOC_DIR, ['work', 'hloc']),
    python: env.PYTHON || 'python3',
    stub: argv.includes('--stub') || env.STUB_MODE === '1',
    env,
  }
}

/** The one profile, as `/health` lists it. */
const PROFILES = PIN.profiles.map(({ features, matcher, retrieval }) => ({ features, matcher, retrieval }))

/**
 * One service. Nothing listens until `listen()`, so a test makes one with its own port, MAPS_DIR, spawn and localizer.
 * `config.spawnFn` and `config.localizer` default to the real ones, or to stub mode's.
 */
export function createService(config = {}) {
  const cfg = { ...configFromEnv(), ...config }
  const limits = { ...LIMITS, ...(config.limits ?? {}) }
  const log = config.log ?? console
  const pyDir = config.pyDir ?? path.join(SUBSYSTEM_DIR, 'py')
  const spawnFn = config.spawnFn ?? (cfg.stub ? stubSpawn : nodeSpawn)
  const localizer = config.localizer ?? (cfg.stub
    ? createStubLocalizer()
    : createLocalizer({ python: cfg.python, openvpsDir: cfg.openvpsDir, mapsDir: cfg.mapsDir, env: cfg.env, log }))
  const scrub = (text) => scrubPaths(text, [cfg.mapsDir, cfg.openvpsDir, cfg.hlocDir, pyDir, SUBSYSTEM_DIR])

  /** rev → its record. `status`, `progress`, `stage`, `error`, `remediation` are MapStatus; the rest is the service's. */
  const maps = new Map()
  /** rev → the tail of its queue: a map's uploads, submits and deletion happen one at a time. */
  const queues = new Map()

  function newRecord(fields = {}) {
    return {
      status: 'receiving',
      progress: 0,
      stage: null,
      error: undefined,
      remediation: undefined,
      files: undefined,
      abort: undefined,
      done: undefined,
      deleting: false,
      inflight: new Set(),
      ...fields,
    }
  }

  function mapStatus(record) {
    return {
      status: record.status,
      progress: record.progress,
      stage: record.stage,
      ...(record.error ? { error: record.error } : {}),
      ...(record.remediation ? { remediation: record.remediation } : {}),
    }
  }

  function withMapLock(rev, fn) {
    const before = queues.get(rev) ?? Promise.resolve()
    const run = before.then(fn, fn)
    const tail = run.then(() => {}, () => {})
    queues.set(rev, tail)
    void tail.then(() => {
      if (queues.get(rev) === tail) queues.delete(rev)
    })
    return run
  }

  /** The folders under MAPS_DIR, as records: a status.json is how a build ended; a folder without one is receiving. */
  async function restoreRecords() {
    let names = []
    try {
      names = await readdir(cfg.mapsDir)
    } catch {
      return
    }
    for (const rev of names) {
      if (!MAP_ID_RE.test(rev) || maps.has(rev)) continue
      const layout = mapLayout(cfg.mapsDir, rev)
      try {
        if (!(await stat(layout.root)).isDirectory()) continue
      } catch {
        continue
      }
      const saved = await readStatus(layout)
      if (saved && ['ok', 'error', 'skipped'].includes(saved.status)) {
        maps.set(rev, newRecord({
          status: saved.status,
          progress: typeof saved.progress === 'number' ? saved.progress : (saved.status === 'ok' ? 1 : 0),
          error: typeof saved.error === 'string' ? saved.error : undefined,
          remediation: typeof saved.remediation === 'string' ? saved.remediation : undefined,
          files: Array.isArray(saved.files) ? saved.files : undefined,
        }))
      } else {
        maps.set(rev, newRecord())
      }
    }
  }

  async function health() {
    const [localizerStatus, gpu] = await Promise.all([localizer.status(), localizer.gpu()])
    return {
      status: 'ok',
      service: 'vps-worker',
      stub: cfg.stub,
      upstream: { openvps: PIN.upstream.openvps, hloc: PIN.upstream.hloc },
      patches: PIN.patches.map((patch) => patch.id),
      profiles: PROFILES,
      licence: { superpoint: PIN.licence.superpoint },
      localizer: localizerStatus,
      gpu,
    }
  }

  // ── Inputs ────────────────────────────────────────────────────────────────

  /** A PUT of one input: the map takes inputs while it is receiving, or after a build that did not succeed. */
  async function putInput(req, res, rev, file, { type, limit, jpeg }) {
    if (mediaType(req) !== type) return refuse(req, res, 415, `This upload is ${type}.`)
    const declared = Number(req.headers['content-length'])
    if (Number.isFinite(declared) && declared > limit) return refuse(req, res, 413, `An upload here is at most ${limit} bytes.`)
    return withMapLock(rev, async () => {
      let record = maps.get(rev)
      if (record?.deleting) return refuse(req, res, 409, 'This map is being removed.')
      if (record?.status === 'running') return refuse(req, res, 409, 'This map is being built; its inputs cannot change now.')
      if (record?.status === 'ok') return refuse(req, res, 409, 'This map is built, and a built map does not change.')
      const layout = mapLayout(cfg.mapsDir, rev)
      if (!record || record.status !== 'receiving') {
        // A new attempt: the last one's status goes, so neither this service nor MapLocalizer reads it again.
        await rm(layout.status, { force: true })
        record = newRecord()
        maps.set(rev, record)
      }
      const received = await receiveFile(req, path.join(layout.input, ...file), limit, jpeg)
      if (received.over) return json(res, 413, { error: `An upload here is at most ${limit} bytes.` })
      if (received.notJpeg) return json(res, 400, { error: 'A keyframe is a JPEG file.' })
      return json(res, 200, { bytes: received.bytes, sha256: received.sha256 })
    })
  }

  // ── Builds ────────────────────────────────────────────────────────────────

  async function submitBuild(req, res, rev) {
    if (mediaType(req) !== 'application/json') return refuse(req, res, 415, 'A build request is application/json.')
    const raw = await readCapped(req, limits.buildJsonBytes)
    if (raw === null) return json(res, 413, { error: `A build request is at most ${limits.buildJsonBytes} bytes.` })
    let body
    try {
      body = JSON.parse(raw.toString('utf8'))
    } catch {
      return json(res, 400, { error: 'The build request is not JSON.' })
    }
    const checked = validateBuildRequest(body)
    if (checked.error) return json(res, 400, { error: checked.error })

    return withMapLock(rev, async () => {
      const record = maps.get(rev)
      if (record?.deleting) return json(res, 409, { error: 'This map is being removed.' })
      if (record && (record.status === 'running' || record.status === 'ok')) {
        // Idempotent: the Scan server's job pump requeues in-flight jobs on boot, and a second GPU build is never started.
        return json(res, 200, { attached: true })
      }
      const layout = mapLayout(cfg.mapsDir, rev)
      const problem = await checkInputs(layout, checked.request)
      if (problem) return json(res, 400, { error: problem })
      startBuild(rev, record ?? newRecord(), checked.request)
      return json(res, 202, { attached: false })
    })
  }

  function startBuild(rev, record, request) {
    const controller = new AbortController()
    Object.assign(record, {
      status: 'running',
      progress: 0,
      stage: 'prior',
      error: undefined,
      remediation: undefined,
      files: undefined,
      abort: () => controller.abort(),
    })
    maps.set(rev, record)
    const began = Date.now()
    log.log?.(`[vps-worker] ${rev}: build started`)
    record.done = runBuild({
      rev,
      mapsDir: cfg.mapsDir,
      request,
      python: cfg.python,
      openvpsDir: cfg.openvpsDir,
      hlocDir: cfg.hlocDir,
      pyDir,
      env: cfg.env,
      spawnFn,
      signal: controller.signal,
      checkTools: !cfg.stub,
      onProgress: (progress, stage) => {
        if (stage !== record.stage) log.log?.(`[vps-worker] ${rev}: ${stage}`)
        record.progress = progress
        record.stage = stage
      },
    }).then((ended) => {
      Object.assign(record, {
        status: ended.status,
        progress: ended.progress,
        stage: null,
        error: ended.error,
        remediation: ended.remediation,
        files: ended.files,
      })
    }, (error) => {
      Object.assign(record, { status: 'error', stage: null, error: scrub(messageOf(error)) })
    }).finally(() => {
      record.abort = undefined
      log.log?.(`[vps-worker] ${rev}: build ${record.status} after ${Math.round((Date.now() - began) / 1000)} s`)
    })
  }

  // ── Files ─────────────────────────────────────────────────────────────────

  async function serveFile(req, res, rev, name) {
    const record = maps.get(rev)
    if (!MAP_FILE_NAMES.includes(name)) return json(res, 404, { error: 'Not a map file.' })
    if (!record || record.status !== 'ok' || record.deleting) return json(res, 404, { error: 'No built map with this id.' })
    const file = mapFilePath(mapLayout(cfg.mapsDir, rev), name)
    let size
    try {
      size = (await stat(file)).size
    } catch {
      return json(res, 404, { error: 'The map file is missing.' })
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size, 'Cache-Control': 'no-store' })
    try {
      await pipeline(createReadStream(file), res)
    } catch {
      res.destroy()
    }
  }

  // ── Localize ──────────────────────────────────────────────────────────────

  async function localize(req, res, rev) {
    if (mediaType(req) !== 'application/json') return refuse(req, res, 415, 'An OSCP request is application/json.')
    const record = maps.get(rev)
    // 409, not 404: the Scan server takes a 404 from MapLocalizer as "no answer", and a missing map is not that.
    if (!record || record.status !== 'ok' || record.deleting) return refuse(req, res, 409, 'No built map with this id here.')
    const body = await readCapped(req, limits.localizeJsonBytes)
    if (body === null) return json(res, 413, { error: `An OSCP request here is at most ${limits.localizeJsonBytes} bytes.` })
    const controller = new AbortController()
    res.once('close', () => {
      if (!res.writableEnded) controller.abort()
    })
    const began = Date.now()
    const asked = localizer.localize(rev, { body, accept: req.headers.accept, signal: controller.signal })
    record.inflight.add(asked)
    let answer
    try {
      answer = await asked
    } finally {
      record.inflight.delete(asked)
    }
    // The revision, the outcome and the latency: never the image, the pose or the request's id.
    log.log?.(`[vps-worker] ${rev}: localize ${answer.status} in ${Date.now() - began} ms`)
    if (answer.status >= 200 && answer.status < 300) return json(res, answer.status, answer.json)
    return json(res, answer.status, { error: scrub(errorText(answer)) })
  }

  // ── Delete ────────────────────────────────────────────────────────────────

  function removeMap(res, rev) {
    return withMapLock(rev, async () => {
      const record = maps.get(rev)
      const layout = mapLayout(cfg.mapsDir, rev)
      const held = Boolean(record) || (await exists(layout.root))
      if (record) record.deleting = true
      try {
        if (record?.status === 'running') {
          record.abort?.()
          await record.done
        }
        if (record && record.inflight.size > 0) await Promise.allSettled([...record.inflight])
        await localizer.unload(rev)
      } catch (error) {
        if (record) record.deleting = false
        log.error?.(`[vps-worker] ${rev}: the map could not be unloaded (${scrub(messageOf(error))})`)
        return json(res, 502, { error: 'MapLocalizer did not unload the map, so it was kept. Ask again.' })
      }
      await rm(layout.root, { recursive: true, force: true })
      maps.delete(rev)
      log.log?.(`[vps-worker] ${rev}: removed`)
      return json(res, 200, { removed: held })
    })
  }

  // ── Routing ───────────────────────────────────────────────────────────────

  async function handle(req, res) {
    if (req.headers.origin !== undefined) {
      return refuse(req, res, 403, 'This worker answers the Scan server alone, never a browser.')
    }
    const url = new URL(req.url ?? '/', 'http://vps-worker.invalid')
    let parts
    try {
      parts = url.pathname.split('/').slice(1).map((part) => decodeURIComponent(part))
    } catch {
      return refuse(req, res, 400, 'The path is not valid.')
    }
    const method = req.method ?? 'GET'

    if (parts.length === 1 && parts[0] === 'health' && method === 'GET') return json(res, 200, await health())
    if (parts[0] !== 'maps' || parts.length < 2) return refuse(req, res, 404, 'Not found.')

    const rev = parts[1]
    if (!MAP_ID_RE.test(rev)) return refuse(req, res, 400, 'A map id is letters, digits, - and _, at most 96, with no dot.')
    const rest = parts.slice(2)
    const route = `${method} ${rest.length === 0 ? '' : rest[0]}`

    if (rest.length === 0 && method === 'GET') {
      const record = maps.get(rev)
      return record ? json(res, 200, mapStatus(record)) : json(res, 404, { error: 'No map with this id.' })
    }
    if (rest.length === 0 && method === 'DELETE') return removeMap(res, rev)
    if (route === 'PUT inputs' && rest.length === 2) {
      if (!MODEL_FILES.includes(rest[1])) return refuse(req, res, 400, 'A model input is cameras.bin, images.bin or points3D.bin.')
      return putInput(req, res, rev, ['prior', rest[1]], { type: 'application/octet-stream', limit: limits.modelBytes, jpeg: false })
    }
    if (route === 'PUT inputs' && rest.length === 4 && rest[1] === 'images') {
      const [, , session, file] = rest
      if (!SESSION_ID_RE.test(session)) return refuse(req, res, 400, 'A session id is letters, digits, - and _, at most 128.')
      if (!KEYFRAME_RE.test(file)) return refuse(req, res, 400, 'A keyframe is named kf-<number>.jpg.')
      return putInput(req, res, rev, ['images', session, file], { type: 'image/jpeg', limit: limits.imageBytes, jpeg: true })
    }
    if (route === 'POST build' && rest.length === 1) return submitBuild(req, res, rev)
    if (route === 'GET files' && rest.length === 1) {
      const record = maps.get(rev)
      if (!record || record.status !== 'ok' || record.deleting) return json(res, 404, { error: 'No built map with this id.' })
      // A status.json written before `files` was kept in it: the list is made once, from the files.
      if (!record.files) record.files = await listMapFiles(mapLayout(cfg.mapsDir, rev))
      return json(res, 200, { files: record.files })
    }
    if (route === 'GET files' && rest.length === 2) return serveFile(req, res, rev, rest[1])
    if (route === 'POST localize' && rest.length === 1) return localize(req, res, rev)
    return refuse(req, res, 404, 'Not found.')
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      log.error?.(`[vps-worker] ${req.method} failed: ${scrub(messageOf(error))}`)
      if (!res.headersSent) json(res, 500, { error: scrub(messageOf(error)) })
      else res.destroy()
    })
  })

  async function listen() {
    await mkdir(cfg.mapsDir, { recursive: true })
    await restoreRecords()
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(cfg.port, cfg.host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    localizer.start()
    return server.address()
  }

  async function close() {
    for (const record of maps.values()) record.abort?.()
    await Promise.allSettled([...maps.values()].map((record) => record.done).filter(Boolean))
    await localizer.stop()
    await new Promise((resolve) => {
      if (!server.listening) return resolve()
      server.close(() => resolve())
      server.closeAllConnections?.()
    })
  }

  return { server, maps, listen, close, config: cfg, localizer }
}

// ── HTTP helpers ────────────────────────────────────────────────────────────

/** JSON, and never a CORS header. */
function json(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(text)
}

/** An answer before the body is read: the rest of the body is read and dropped, so the client gets the answer. */
function refuse(req, res, status, error) {
  req.resume()
  return json(res, status, { error })
}

function mediaType(req) {
  return String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
}

/** The whole body, or null when it is over `limit` (what is over is read and dropped). */
async function readCapped(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size <= limit) chunks.push(chunk)
  }
  return size > limit ? null : Buffer.concat(chunks)
}

/**
 * One upload, streamed to a temporary file beside its place and renamed into it once whole, so a cut upload never stands as
 * an input. `{ bytes, sha256 }`, or `{ over }` past the limit, or `{ notJpeg }` for a keyframe that does not open as one.
 */
async function receiveFile(req, dest, limit, jpeg) {
  await mkdir(path.dirname(dest), { recursive: true })
  const tmp = path.join(path.dirname(dest), `.upload-${randomUUID()}`)
  const hash = createHash('sha256')
  const out = createWriteStream(tmp, { flags: 'wx' })
  let bytes = 0
  let over = false
  let head = Buffer.alloc(0)
  try {
    for await (const chunk of req) {
      bytes += chunk.length
      if (over) continue
      if (bytes > limit) {
        over = true
        continue
      }
      if (head.length < 3) head = Buffer.concat([head, chunk.subarray(0, 3 - head.length)])
      hash.update(chunk)
      if (!out.write(chunk)) await once(out, 'drain')
    }
    await new Promise((resolve, reject) => out.end((error) => (error ? reject(error) : resolve())))
  } catch (error) {
    out.destroy()
    await rm(tmp, { force: true })
    throw error
  }
  if (over || (jpeg && !(head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff))) {
    await rm(tmp, { force: true })
    return over ? { over: true } : { notJpeg: true }
  }
  await rename(tmp, dest)
  return { bytes, sha256: hash.digest('hex') }
}

/** What an error answer of MapLocalizer says: `ERROR`, FastAPI's `detail`, or its status. */
function errorText(answer) {
  const body = answer.json
  if (typeof body?.ERROR === 'string') return body.ERROR
  if (typeof body?.error === 'string') return body.error
  if (typeof body?.detail === 'string') return body.detail
  return `MapLocalizer answered HTTP ${answer.status}`
}

async function exists(file) {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

function isLoopback(host) {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost'
}

/**
 * Whether this file is the program being run (`node server/service.mjs`), as opposed to a module someone imported.
 * Compared as real paths, as subsystems/4d-capture does: a checkout reached through a link spells argv[1] another way.
 */
export function isMainModule(argv1 = process.argv[1], moduleUrl = import.meta.url) {
  if (!argv1) return false
  try {
    return realpathSync(path.resolve(argv1)) === realpathSync(fileURLToPath(moduleUrl))
  } catch {
    return false
  }
}

if (isMainModule() && process.env.NODE_ENV !== 'test') {
  const service = createService()
  const cfg = service.config
  service.listen().then((address) => {
    console.log(`[vps-worker] listening on ${cfg.host}:${address.port}${cfg.stub ? ' (STUB MODE: no GPU, no Python, placeholder maps)' : ''}`)
    if (!isLoopback(cfg.host)) {
      console.warn(
        `[vps-worker] LISTEN_HOST ${cfg.host} is not the loopback address, and this service takes no credential: only a ` +
        'private network that the Scan server alone joins (docker/compose.yaml) may reach it',
      )
    }
  }, (error) => {
    console.error(`[vps-worker] could not listen: ${messageOf(error)}`)
    process.exit(1)
  })
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
      service.close().finally(() => process.exit(0))
    })
  }
}
