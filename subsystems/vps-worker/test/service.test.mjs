/**
 * The service's routes in stub mode (wave 22 ticket 0001): each route's shape, the Origin refusal and no CORS header, the
 * 400s, 413s and 415s, re-attaching to a running or finished build, an idempotent DELETE, superglue refused, and the maps
 * read back after a restart. No GPU, no Python, no weights: stub mode stands in for the children and for MapLocalizer.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAP_FILE_NAMES, PIN } from '../server/build.mjs'
import { configFromEnv, createService, SUBSYSTEM_DIR } from '../server/service.mjs'
import { createStubLocalizer, stubCommand, stubSpawn } from '../server/stub.mjs'

const silent = { log() {}, warn() {}, error() {} }
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function colmapBin(count) {
  const bytes = Buffer.alloc(24, 3)
  bytes.writeBigUInt64LE(BigInt(count), 0)
  return bytes
}
const jpeg = (n) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n, 0xff, 0xd9])

function inputs() {
  return {
    model: { 'cameras.bin': colmapBin(1), 'images.bin': colmapBin(2), 'points3D.bin': colmapBin(40) },
    images: { 'sess-a/kf-00001.jpg': jpeg(1), 'sess-b/kf-00002.jpg': jpeg(2) },
  }
}

/** A service on a free port and its own MAPS_DIR; `call` fetches and reads the body, and keeps every answer's headers. */
async function withService(config, fn) {
  const mapsDir = config.mapsDir ?? await mkdtemp(path.join(tmpdir(), 'vps-service-'))
  const service = createService({ port: 0, host: '127.0.0.1', stub: true, env: {}, log: silent, ...config, mapsDir })
  const { port } = await service.listen()
  const base = `http://127.0.0.1:${port}`
  const answers = []
  const call = async (method, route, { body, type, headers = {} } = {}) => {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: { ...(type ? { 'Content-Type': type } : {}), ...headers },
      ...(body === undefined ? {} : { body }),
    })
    const bytes = Buffer.from(await res.arrayBuffer())
    let json = null
    try {
      json = JSON.parse(bytes.toString('utf8'))
    } catch {
      // a map file
    }
    answers.push(res.headers)
    return { status: res.status, headers: res.headers, bytes, json }
  }
  try {
    await fn({ base, call, service, mapsDir, answers })
  } finally {
    await service.close()
    if (!config.mapsDir) await rm(mapsDir, { recursive: true, force: true })
  }
}

/** Uploads a map's inputs and returns its BuildRequest. */
async function upload(call, rev, { model, images } = inputs()) {
  for (const [name, bytes] of Object.entries(model)) {
    const res = await call('PUT', `/maps/${rev}/inputs/${name}`, { body: bytes, type: 'application/octet-stream' })
    assert.equal(res.status, 200, JSON.stringify(res.json))
    assert.deepEqual(res.json, { bytes: bytes.length, sha256: sha(bytes) })
  }
  for (const [name, bytes] of Object.entries(images)) {
    const res = await call('PUT', `/maps/${rev}/inputs/images/${name}`, { body: bytes, type: 'image/jpeg' })
    assert.equal(res.status, 200, JSON.stringify(res.json))
  }
  return {
    images: Object.entries(images).map(([name, bytes]) => ({ name, sha256: sha(bytes) })),
    model: Object.entries(model).map(([name, bytes]) => ({ name, sha256: sha(bytes) })),
    features: 'superpoint_aachen',
    matcher: 'superpoint+lightglue',
    retrieval: 'netvlad',
    pairs: 'from_poses',
  }
}

const submit = (call, rev, request) => call('POST', `/maps/${rev}/build`, { body: JSON.stringify(request), type: 'application/json' })

async function untilSettled(call, rev) {
  for (let i = 0; i < 500; i++) {
    const res = await call('GET', `/maps/${rev}`)
    if (res.json?.status !== 'running') return res.json
    await sleep(10)
  }
  throw new Error('the build did not end')
}

/** An OSCP GeoPose request, as the Scan server sends one. */
function oscpRequest() {
  return JSON.stringify({
    type: 'geopose',
    id: 'req-1',
    timestamp: 1_764_500_000_123,
    sensors: [{ id: 'cam', type: 'camera' }],
    sensorReadings: {
      cameraReadings: [{ sensorId: 'cam', imageFormat: 'JPG', imageBytes: jpeg(5).toString('base64'), params: { model: 'PINHOLE', modelParams: [500, 500, 320, 240] } }],
    },
  })
}
const OSCP = { 'Content-Type': 'application/json', Accept: 'application/vnd.oscp+json;version=2.0' }

/**
 * Stub mode's spawn, but hloc_build_map.py fails for its first `failures` runs, and with `hold` prints its first line and
 * then waits for `release()` (or a kill) before it runs the stand-in. `state.builds` counts its runs, `state.killed` the
 * signal it was stopped with.
 */
function heldSpawn({ hold = false, failures = 0 } = {}) {
  let release
  const released = new Promise((resolve) => { release = resolve })
  const state = { builds: 0, killed: null }
  const spawnFn = (bin, args, opts) => {
    if (!args.some((arg) => arg.endsWith('hloc_build_map.py'))) return stubSpawn(bin, args, opts)
    state.builds += 1
    // A script with no stand-in exits 2, as a crashed build exits non-zero.
    if (state.builds <= failures) return stubSpawn(bin, ['-u', '-B', 'no-such-script.py'], opts)
    if (!hold) return stubSpawn(bin, args, opts)
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    let ended = false
    child.kill = (signal) => {
      state.killed = signal
      if (ended) return false
      ended = true
      setImmediate(() => child.emit('close', null, signal))
      return true
    }
    setImmediate(() => child.stdout.emit('data', Buffer.from('2 mapping images\n')))
    void released.then(async () => {
      if (ended) return
      const result = await stubCommand(bin, args)
      if (ended) return
      ended = true
      if (result.stdout) child.stdout.emit('data', Buffer.from(result.stdout))
      if (result.stderr) child.stderr.emit('data', Buffer.from(result.stderr))
      child.emit('close', result.code ?? 0, null)
    })
    return child
  }
  return { spawnFn, state, release: () => release() }
}

test('every route answers in its shape, with no GPU, Python or weights', async () => {
  await withService({}, async ({ call, mapsDir }) => {
    const health = (await call('GET', '/health')).json
    assert.deepEqual(health, {
      status: 'ok',
      service: 'vps-worker',
      stub: true,
      upstream: PIN.upstream,
      patches: ['inliers', 'no-anchor-no-geopose', 'reload-on-transform-change', 'retrieval-consistent', 'triangulate-from-prior'],
      profiles: [{ features: 'superpoint_aachen', matcher: 'superpoint+lightglue', retrieval: 'netvlad' }],
      licence: { superpoint: 'non-commercial-research' },
      localizer: { ready: true, loadedMaps: 0, maxLoadedMaps: 3 },
      gpu: { cuda: false, name: null },
    })

    const rev = 'vpsrev-shape-1'
    const request = await upload(call, rev)
    assert.deepEqual((await call('GET', `/maps/${rev}`)).json, { status: 'receiving', progress: 0, stage: null })
    const started = await submit(call, rev, request)
    assert.deepEqual([started.status, started.json], [202, { attached: false }])
    const ended = await untilSettled(call, rev)
    assert.deepEqual(ended, { status: 'ok', progress: 1, stage: null })

    const listing = await call('GET', `/maps/${rev}/files`)
    assert.equal(listing.status, 200)
    assert.deepEqual(listing.json.files.map((file) => file.name), MAP_FILE_NAMES)
    for (const file of listing.json.files) {
      const got = await call('GET', `/maps/${rev}/files/${file.name}`)
      assert.equal(got.status, 200, file.name)
      assert.equal(got.headers.get('content-type'), 'application/octet-stream')
      assert.deepEqual([got.bytes.length, sha(got.bytes)], [file.bytes, file.sha256], file.name)
    }
    const build = JSON.parse((await call('GET', `/maps/${rev}/files/build.json`)).bytes.toString('utf8'))
    assert.deepEqual(build.counts, { images: 2, registered: 2, points3D: 40 })
    assert.equal((await call('GET', `/maps/${rev}/files/matches.h5`)).status, 404)

    const answer = await call('POST', `/maps/${rev}/localize`, { body: oscpRequest(), headers: OSCP })
    assert.equal(answer.status, 200, JSON.stringify(answer.json))
    assert.equal(answer.json.geopose, null)
    assert.equal(answer.json.poses.length, answer.json.quality.length)
    assert.equal(answer.json.poses[0].frame_ref.uuid, rev)
    assert.deepEqual(Object.keys(answer.json.quality[0]).sort(), ['inliers', 'matches', 'reprojectionErrorPx'])
    assert.equal((await call('GET', '/health')).json.localizer.loadedMaps, 1)
    const noAccept = await call('POST', `/maps/${rev}/localize`, { body: oscpRequest(), type: 'application/json' })
    assert.equal(noAccept.status, 400)
    assert.match(noAccept.json.error, /Accept/)

    assert.deepEqual((await call('DELETE', `/maps/${rev}`)).json, { removed: true })
    assert.equal((await call('GET', `/maps/${rev}`)).status, 404)
    assert.equal((await call('GET', '/health')).json.localizer.loadedMaps, 0, 'the map is unloaded')
    assert.ok(!existsSync(path.join(mapsDir, rev)), 'the folder is gone')
    assert.deepEqual((await call('DELETE', `/maps/${rev}`)).json, { removed: false }, 'a second DELETE is no error')
  })
})

test('a request with an Origin header is 403, and no answer ever carries a CORS header', async () => {
  await withService({}, async ({ call, answers }) => {
    const browser = { Origin: 'https://scan.example' }
    assert.equal((await call('GET', '/health', { headers: browser })).status, 403)
    assert.equal((await call('OPTIONS', '/maps/vpsrev-1/build', { headers: { ...browser, 'Access-Control-Request-Method': 'POST' } })).status, 403)
    const put = await call('PUT', '/maps/vpsrev-1/inputs/cameras.bin', { body: colmapBin(1), type: 'application/octet-stream', headers: browser })
    assert.equal(put.status, 403)
    assert.equal((await call('GET', '/maps/vpsrev-1')).status, 404, 'the refused upload created nothing')
    await upload(call, 'vpsrev-2')
    for (const headers of answers) {
      for (const name of headers.keys()) assert.ok(!name.startsWith('access-control-'), `an answer carried ${name}`)
    }
  })
})

test('a bad map id, session, file name, type, size or digest is 400, 413 or 415, and starts no build', async () => {
  const children = heldSpawn()
  await withService({ limits: { modelBytes: 64, imageBytes: 32 }, spawnFn: children.spawnFn }, async ({ call }) => {
    const octet = (route, body = colmapBin(1)) => call('PUT', route, { body, type: 'application/octet-stream' })
    for (const rev of ['a.b', '-x', '_x', 'x'.repeat(97), 'a%20b']) {
      assert.equal((await octet(`/maps/${rev}/inputs/cameras.bin`)).status, 400, rev)
    }
    assert.equal((await octet('/maps/vpsrev-1/inputs/other.bin')).status, 400)
    assert.equal((await octet('/maps/vpsrev-1/inputs/cameras.bin', Buffer.alloc(65))).status, 413)
    assert.equal((await call('PUT', '/maps/vpsrev-1/inputs/cameras.bin', { body: colmapBin(1), type: 'text/plain' })).status, 415)
    const image = (route, body = jpeg(1), type = 'image/jpeg') => call('PUT', route, { body, type })
    assert.equal((await image('/maps/vpsrev-1/inputs/images/sess.a/kf-00001.jpg')).status, 400)
    assert.equal((await image(`/maps/vpsrev-1/inputs/images/${'s'.repeat(129)}/kf-00001.jpg`)).status, 400)
    for (const file of ['kf-1.png', 'kf-.jpg', 'frame-00001.jpg', 'kf-00001.jpeg']) {
      assert.equal((await image(`/maps/vpsrev-1/inputs/images/sess-a/${file}`)).status, 400, file)
    }
    assert.equal((await image('/maps/vpsrev-1/inputs/images/sess-a/kf-00001.jpg', Buffer.from('not a jpeg'))).status, 400)
    assert.equal((await image('/maps/vpsrev-1/inputs/images/sess-a/kf-00001.jpg', Buffer.concat([jpeg(1), Buffer.alloc(40)]))).status, 413)
    assert.equal((await image('/maps/vpsrev-1/inputs/images/sess-a/kf-00001.jpg', jpeg(1), 'application/octet-stream')).status, 415)

    const request = await upload(call, 'vpsrev-1', { model: { 'cameras.bin': colmapBin(1), 'images.bin': colmapBin(1), 'points3D.bin': colmapBin(1) }, images: { 'sess-a/kf-00001.jpg': jpeg(1) } })
    const wrongDigest = { ...request, images: [{ name: 'sess-a/kf-00001.jpg', sha256: sha(jpeg(2)) }] }
    const refused = await submit(call, 'vpsrev-1', wrongDigest)
    assert.equal(refused.status, 400)
    assert.match(refused.json.error, /do(es)? not match/)
    const unsent = { ...request, images: [...request.images, { name: 'sess-a/kf-00002.jpg', sha256: sha(jpeg(2)) }] }
    assert.match((await submit(call, 'vpsrev-1', unsent)).json.error, /not uploaded/)
    assert.equal((await call('POST', '/maps/vpsrev-1/build', { body: JSON.stringify(request), type: 'text/plain' })).status, 415)
    assert.equal((await call('POST', '/maps/vpsrev-1/build', { body: '{', type: 'application/json' })).status, 400)
    assert.equal((await call('POST', '/maps/vpsrev-1/localize', { body: oscpRequest(), type: 'text/plain' })).status, 415)
    assert.equal(children.state.builds, 0, 'no build started')
    assert.equal((await call('GET', '/maps/vpsrev-1')).json.status, 'receiving')
  })
})

test('superglue, and any other features, matcher, retrieval or pairs, is 400 naming the field', async () => {
  await withService({}, async ({ call }) => {
    const request = await upload(call, 'vpsrev-fence')
    const superglue = await submit(call, 'vpsrev-fence', { ...request, matcher: 'superglue' })
    assert.equal(superglue.status, 400)
    assert.match(superglue.json.error, /^matcher: superglue is refused/)
    for (const [field, value] of [['features', 'disk'], ['matcher', 'disk+lightglue'], ['retrieval', 'megaloc'], ['pairs', 'from_exhaustive']]) {
      const res = await submit(call, 'vpsrev-fence', { ...request, [field]: value })
      assert.equal(res.status, 400, field)
      assert.match(res.json.error, new RegExp(`^${field}: `))
    }
    assert.equal((await call('GET', '/maps/vpsrev-fence')).json.status, 'receiving')
  })
})

test('a second submit re-attaches to a running or finished build; one that ended in an error runs again', async () => {
  const children = heldSpawn({ hold: true })
  await withService({ spawnFn: children.spawnFn }, async ({ call }) => {
    const request = await upload(call, 'vpsrev-again')
    assert.deepEqual((await submit(call, 'vpsrev-again', request)).json, { attached: false })
    for (let i = 0; i < 100 && (await call('GET', '/maps/vpsrev-again')).json.stage !== 'features'; i++) await sleep(10)
    assert.equal((await call('GET', '/maps/vpsrev-again')).json.status, 'running')
    const attached = await submit(call, 'vpsrev-again', request)
    assert.deepEqual([attached.status, attached.json], [200, { attached: true }])
    const busy = await call('PUT', '/maps/vpsrev-again/inputs/cameras.bin', { body: colmapBin(1), type: 'application/octet-stream' })
    assert.equal(busy.status, 409, 'a building map takes no input')
    children.release()
    assert.equal((await untilSettled(call, 'vpsrev-again')).status, 'ok')
    assert.deepEqual((await submit(call, 'vpsrev-again', request)).json, { attached: true })
    assert.equal(children.state.builds, 1, 'one GPU build, whatever the submits')
    const built = await call('PUT', '/maps/vpsrev-again/inputs/cameras.bin', { body: colmapBin(1), type: 'application/octet-stream' })
    assert.equal(built.status, 409, 'a built map does not change')
  })

  const failing = heldSpawn({ failures: 1 })
  await withService({ spawnFn: failing.spawnFn }, async ({ call }) => {
    const request = await upload(call, 'vpsrev-retry')
    await submit(call, 'vpsrev-retry', request)
    const failed = await untilSettled(call, 'vpsrev-retry')
    assert.equal(failed.status, 'error')
    assert.match(failed.error, /^The HLOC build failed/)
    // A build keeps none of its inputs, however it ends: the retry sends them again.
    assert.match((await submit(call, 'vpsrev-retry', request)).json.error, /not uploaded/)
    await upload(call, 'vpsrev-retry')
    assert.deepEqual((await call('GET', '/maps/vpsrev-retry')).json, { status: 'receiving', progress: 0, stage: null })
    const retried = await submit(call, 'vpsrev-retry', request)
    assert.deepEqual([retried.status, retried.json], [202, { attached: false }])
    assert.equal((await untilSettled(call, 'vpsrev-retry')).status, 'ok')
    assert.equal(failing.state.builds, 2)
  })
})

test('DELETE stops a running build, unloads the map and removes its folder; a second DELETE is { removed: false }', async () => {
  const children = heldSpawn({ hold: true })
  const unloaded = []
  const localizer = createStubLocalizer()
  const unload = localizer.unload
  localizer.unload = async (rev) => {
    unloaded.push(rev)
    return unload(rev)
  }
  await withService({ spawnFn: children.spawnFn, localizer }, async ({ call, mapsDir }) => {
    const request = await upload(call, 'vpsrev-gone')
    await submit(call, 'vpsrev-gone', request)
    for (let i = 0; i < 100 && (await call('GET', '/maps/vpsrev-gone')).json.stage !== 'features'; i++) await sleep(10)
    const removed = await call('DELETE', '/maps/vpsrev-gone')
    assert.deepEqual([removed.status, removed.json], [200, { removed: true }])
    assert.equal(children.state.killed, 'SIGTERM', 'the build was stopped')
    assert.deepEqual(unloaded, ['vpsrev-gone'])
    assert.ok(!existsSync(path.join(mapsDir, 'vpsrev-gone')))
    assert.deepEqual((await call('DELETE', '/maps/vpsrev-gone')).json, { removed: false })
    assert.deepEqual((await call('DELETE', '/maps/vpsrev-never')).json, { removed: false })
  })
})

test('a localizer that does not unload keeps the map, and DELETE answers 502 so the Scan server asks again', async () => {
  const localizer = createStubLocalizer()
  let fail = true
  const unload = localizer.unload
  localizer.unload = async (rev) => {
    if (fail) throw new Error('MapLocalizer answered HTTP 500 to the unload')
    return unload(rev)
  }
  await withService({ localizer }, async ({ call, mapsDir }) => {
    await submit(call, 'vpsrev-kept', await upload(call, 'vpsrev-kept'))
    assert.equal((await untilSettled(call, 'vpsrev-kept')).status, 'ok')
    const refused = await call('DELETE', '/maps/vpsrev-kept')
    assert.equal(refused.status, 502)
    assert.ok(existsSync(path.join(mapsDir, 'vpsrev-kept')))
    assert.equal((await call('GET', '/maps/vpsrev-kept')).json.status, 'ok')
    fail = false
    assert.deepEqual((await call('DELETE', '/maps/vpsrev-kept')).json, { removed: true })
  })
})

test('a localize of a map that is not built here is 409, and an error from MapLocalizer reaches no path', async () => {
  const localizer = createStubLocalizer()
  let mapsDirSeen = ''
  localizer.localize = async (rev) => ({
    status: 500,
    json: { ERROR: `Failed to load map ${rev}: [Errno 2] No such file or directory: '${path.join(mapsDirSeen, rev, 'hlocMaps', rev, 'config.yaml')}'` },
  })
  await withService({ localizer }, async ({ call, mapsDir }) => {
    mapsDirSeen = mapsDir
    assert.equal((await call('POST', '/maps/vpsrev-none/localize', { body: oscpRequest(), headers: OSCP })).status, 409)
    await upload(call, 'vpsrev-loc')
    assert.equal((await call('POST', '/maps/vpsrev-loc/localize', { body: oscpRequest(), headers: OSCP })).status, 409, 'receiving is not built')
    await submit(call, 'vpsrev-loc', await upload(call, 'vpsrev-loc'))
    assert.equal((await untilSettled(call, 'vpsrev-loc')).status, 'ok')
    const failed = await call('POST', '/maps/vpsrev-loc/localize', { body: oscpRequest(), headers: OSCP })
    assert.equal(failed.status, 500)
    assert.match(failed.json.error, /^Failed to load map vpsrev-loc: \[Errno 2\] No such file or directory: '<path>'$/)
    assert.ok(!failed.json.error.includes(mapsDir))
  })
})

test('a restart reads the finished maps back from MAPS_DIR', async () => {
  const mapsDir = await mkdtemp(path.join(tmpdir(), 'vps-restart-'))
  try {
    let files
    await withService({ mapsDir }, async ({ call }) => {
      await submit(call, 'vpsrev-kept', await upload(call, 'vpsrev-kept'))
      assert.equal((await untilSettled(call, 'vpsrev-kept')).status, 'ok')
      files = (await call('GET', '/maps/vpsrev-kept/files')).json.files
      await upload(call, 'vpsrev-half', { model: { 'cameras.bin': colmapBin(1) }, images: {} })
    })
    assert.deepEqual(await readdir(path.join(mapsDir, 'vpsrev-kept')), ['hlocMaps', 'status.json'])
    await withService({ mapsDir }, async ({ call }) => {
      assert.deepEqual((await call('GET', '/maps/vpsrev-kept')).json, { status: 'ok', progress: 1, stage: null })
      assert.deepEqual((await call('GET', '/maps/vpsrev-kept/files')).json.files, files)
      assert.equal((await call('GET', '/maps/vpsrev-half')).json.status, 'receiving')
      assert.deepEqual((await call('DELETE', '/maps/vpsrev-kept')).json, { removed: true })
    })
  } finally {
    await rm(mapsDir, { recursive: true, force: true })
  }
})

test('configFromEnv: the loopback address, port 9050 and work/ under the subsystem, unless the environment says otherwise', () => {
  const unset = configFromEnv({}, ['node', 'service.mjs'])
  assert.deepEqual([unset.host, unset.port, unset.python, unset.stub], ['127.0.0.1', 9050, 'python3', false])
  assert.equal(unset.mapsDir, path.join(SUBSYSTEM_DIR, 'work', 'maps'))
  assert.equal(unset.openvpsDir, path.join(SUBSYSTEM_DIR, 'work', 'openvps'))
  assert.equal(unset.hlocDir, path.join(SUBSYSTEM_DIR, 'work', 'hloc'))
  const set = configFromEnv(
    { LISTEN_HOST: '0.0.0.0', PORT: '9060', MAPS_DIR: path.resolve('/maps'), PYTHON: '/opt/venv/bin/python3', STUB_MODE: '1' },
    ['node', 'service.mjs'],
  )
  assert.deepEqual([set.host, set.port, set.mapsDir, set.python, set.stub], ['0.0.0.0', 9060, path.resolve('/maps'), '/opt/venv/bin/python3', true])
  assert.equal(configFromEnv({}, ['node', 'service.mjs', '--stub']).stub, true)
})

test('the real entry point listens: `node server/service.mjs --stub` answers /health', async () => {
  const mapsDir = await mkdtemp(path.join(tmpdir(), 'vps-entry-'))
  const entry = fileURLToPath(new URL('../server/service.mjs', import.meta.url))
  // Port 0 is not reachable from outside the child, so pick a free one first.
  const port = await new Promise((resolve) => {
    const probe = createNetServer().listen(0, '127.0.0.1', () => {
      const free = probe.address().port
      probe.close(() => resolve(free))
    })
  })
  const child = spawn(process.execPath, [entry, '--stub'], {
    env: { ...process.env, NODE_ENV: '', PORT: String(port), LISTEN_HOST: '127.0.0.1', MAPS_DIR: mapsDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the service did not say it was listening')), 10_000)
      child.stdout.on('data', (data) => {
        if (String(data).includes('listening')) {
          clearTimeout(timer)
          resolve()
        }
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`the service exited ${code} before listening`))
      })
    })
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json()
    assert.deepEqual([health.service, health.stub, health.licence.superpoint], ['vps-worker', true, 'non-commercial-research'])
  } finally {
    child.kill()
    await rm(mapsDir, { recursive: true, force: true })
  }
})
