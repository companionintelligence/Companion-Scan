// node scripts/test-simulation.mjs [--server] [--out <directory>]
// No saved profile, XR runtime, simulator-specific API or real upload target.
import assert from 'node:assert/strict'
import { checkRooms, download } from './test-room-import.mjs'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { createServer as createViteServer } from 'vite'

const { values } = parseArgs({ options: { server: { type: 'boolean' }, out: { type: 'string' } } })
const catalog = JSON.parse(await readFile('public/simulation/environments.json', 'utf8'))
const recognized = process.env.SCAN_RECOGNITION_SCENES
const environments = recognized ? JSON.parse(await readFile(recognized, 'utf8')) : catalog
if (recognized) {
  assert.deepEqual(environments.map(e => e.name), catalog.map(e => e.name))
  const knownIds = new Set(catalog.flatMap(e => e.objects.map(o => o.objectId)))
  for (const [i, env] of environments.entries()) {
    assert.equal(env.gridSha256, catalog[i].gridSha256)
    assert.equal(env.yaw, catalog[i].yaw)
    assert.ok(!env.projection && env.objects.every(o => !knownIds.has(o.objectId)))
  }
}
assert.equal(environments.length, 15)
assert.equal(new Set(environments.map(env => env.name)).size, environments.length)
const html = await readFile('index.html', 'utf8')
assert.match(html, /src="\/src\/scan-entry.ts"/)
const link = await readFile('src/ui/fp/simulation-link.ts', 'utf8')
assert.ok(link.includes("href: '?simulation=1'"))
for (const [file, id] of [['first-run','onboard-simulation'], ['first-run','first-room-simulation'], ['home','start-simulation']]) {
  assert.ok((await readFile('src/ui/fp/' + file + '.ts', 'utf8')).includes("simulationLink(doc, '" + id + "')"))
}

function checkExport(env, glb, metadata, repaired = true) {
  assert.equal(glb.toString('ascii', 0, 4), 'glTF')
  assert.equal(glb.readUInt32LE(4), 2)
  assert.equal(glb.readUInt32LE(8), glb.length)
  assert.equal(glb.toString('ascii', 16, 20), 'JSON')
  const doc = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)))
  const scene = doc.scenes[doc.scene].extras
  for (const record of [scene, metadata]) {
    assert.equal(record.simulated, true)
    assert.equal(record.simulation.environment, env.name)
    assert.equal(record.simulation.depth, 'estimated')
    assert.equal(record.simulation.frameSha256, env.frameSha256)
    assert.equal(record.simulation.gridSha256, env.gridSha256)
    assert.equal(record.simulation.source, env.source)
    assert.deepEqual(record.simulation.origin, env.origin)
    assert.equal(record.calibration.status, 'uncalibrated')
    assert.equal(record.scaleKind, 'estimated-metric')
    assert.equal(record.sessionId, null)
    assert.equal(record.geoLat, null)
    assert.equal(record.geoLng, null)
    assert.equal(record.detectionCount, env.objects.length)
    assert.equal(record.poseCount, 61)
    assert.ok(record.pointCount > 0)
  }
  assert.deepEqual(scene.simulation, metadata.simulation)
  assert.equal(scene.capturedAt, metadata.capturedAt)
  assert.equal(metadata.sceneGraph.referenceSpace, 'simulation-hdri')
  const [mesh] = metadata.sceneGraph.meshes
  const repair = scene.simulation.surfaceRepair
  if (repaired) {
    assert.equal(repair?.version, 1)
    assert.equal(repair.method, 'radial-edge-split')
    assert.equal(repair.placement, 'original')
    assert.ok(repair.addedTriangles > 0 && repair.addedVertices > 0)
    assert.equal(repair.originalVertices + repair.addedVertices, mesh.vertexCount)
    assert.equal(repair.originalTriangles + repair.addedTriangles, mesh.triangleCount)
  } else {
    assert.equal(repair, undefined)
    assert.equal(mesh.vertexCount, 513 * 257)
  }
  const surface = doc.nodes.find(node => node.name === mesh.glbNode)
  const primitive = doc.meshes[surface.mesh].primitives[0]
  assert.equal(doc.accessors[primitive.attributes.POSITION].count, mesh.vertexCount)
  assert.equal(doc.accessors[primitive.indices].count, 3 * mesh.triangleCount)
  assert.equal(doc.accessors[primitive.attributes.TEXCOORD_0].count, mesh.vertexCount)
  const map = doc.materials[primitive.material].pbrMetallicRoughness.baseColorTexture
  const image = doc.images[doc.textures[map.index].source]
  assert.equal(image.mimeType, 'image/jpeg')
  assert.ok(doc.bufferViews[image.bufferView].byteLength > 0)
  const tags = doc.nodes.filter(node => node.extras?.objectType === 'detection')
  assert.equal(tags.length, env.objects.length)
  assert.equal(metadata.detections.length, tags.length)
  let worst = 0
  for (const obj of env.objects) {
    const node = tags.find(node => node.extras.objectId === obj.objectId)
    const sidecar = metadata.detections.find(det => det.objectId === obj.objectId)
    assert.ok(node && sidecar, 'Missing ' + obj.objectId)
    const tag = node.extras
    for (const record of [tag, sidecar]) {
      assert.equal(record.thingId, obj.id)
      assert.equal(record.label, obj.label)
      assert.equal(record.confidence, obj.confidence)
      assert.equal(record.placement, obj.placement)
      assert.equal(record.positionFrame, 'scan')
      assert.deepEqual(record.bbox, obj.bbox)
      assert.equal(record.mask.id, obj.maskId)
      assert.equal(record.mask.sha256, obj.maskSha256)
      assert.deepEqual(record.mask.pixel, obj.pixel)
      assert.deepEqual(record.mask.ray, obj.ray)
      assert.equal(record.mask.iou, obj.maskIoU)
      if (obj.recognition) assert.deepEqual(record.recognition, obj.recognition)
      if (obj.views) {
        assert.deepEqual(record.mask.views, obj.views)
        assert.equal(record.mask.iouBasis, 'projected-mask-consensus')
      }
      assert.ok(Math.abs(record.mask.rangeM - obj.rangeM) < .002)
      assert.deepEqual(record.worldPos, record.captureObservations[0].worldPos)
    }
    assert.equal(tag.dimensionsEstimated, true)
    assert.deepEqual(tag.worldPos, sidecar.worldPos)
    const vector = node.translation ?? node.matrix.slice(12, 15)
    const { x, y, z } = tag.worldPos
    assert.deepEqual(vector, [x, y, z])
    const error = Math.hypot(...vector.map((v, i) => v - obj.position[i]))
    assert.ok(error < .002, env.name + ': ' + obj.label + ' drift ' + error + ' m')
    worst = Math.max(error, worst)
  }
  return worst
}

async function run(output) {
  const cacheDir = await mkdtemp(join(tmpdir(), 'scan-simulation-'))
  let vite, http, browser
  try {
    http = createServer()
    vite = await createViteServer({
      configFile: false, envDir: false, cacheDir,
      server: { middlewareMode: true, hmr: { server: http }, watch: null },
      optimizeDeps: { entries: ['src/simulation/scan.ts'] },
    })
    http.on('request', vite.middlewares).listen(0, '127.0.0.1')
    await once(http, 'listening')
    const host = 'http://127.0.0.1:' + http.address().port
    browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
    // Limit the software rasterizer's work during CI. Reference screenshots
    // still use the desktop and phone sizes used in the design audit.
    const compact = { width: 960, height: 600 }
    const viewport = values.out ? { width: 1440, height: 900 } : compact
    const page = await browser.newPage({ acceptDownloads: true, serviceWorkers: 'block', viewport })
    page.setDefaultTimeout(process.env.CI ? 90_000 : 300_000)
    const issues = []
    page.on('pageerror', error => { issues.push(error.message); console.error(error.message) })
    page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text()) })
    await page.route('**/*', route => {
      const request = route.request()
      const url = new URL(request.url())
      if (request.method() !== 'GET' || url.origin !== host ||
          /^\/(src\/main\.ts|xr\.js|test-fixtures\/|sw\.js|api\/|auth\/)/.test(url.pathname)) {
        issues.push(request.method() + ' ' + url.pathname)
        console.error('Unexpected request', request.method(), url.pathname)
        return route.abort()
      }
      if (recognized && url.pathname === '/simulation/environments.json') return route.fulfill({ json: environments })
      return route.continue()
    })
    await page.addInitScript(() => {
      window.attempts = []
      for (const [owner, methods] of [
        [navigator.mediaDevices, ['getUserMedia', 'getDisplayMedia']],
        [navigator.geolocation, ['getCurrentPosition', 'watchPosition']],
        [navigator.xr, ['requestSession', 'isSessionSupported']],
        [navigator, ['sendBeacon']],
        [indexedDB, ['open', 'deleteDatabase']],
        [Storage.prototype, ['setItem', 'removeItem', 'clear']],
      ]) {
        if (owner) for (const key of methods) owner[key] = () => {
          window.attempts.push(key)
          throw new Error('Unexpected simulation call: ' + key)
        }
      }
    })
    const first = environments[0].name
    await page.goto(host + '/?simulation=1&mock=xr8&scene=' + first, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(name => document.body.dataset.simReady === name, first)
    const rooms = []
    await checkRooms(page, 'scan', async (room, glb, json) => {
      if (!output) return
      assert.match(room.name, /^(quest|pico)_[a-f0-9]{12}$/)
      const dest = join(output, room.name)
      await mkdir(dest, { recursive: true })
      await writeFile(join(dest, 'scan.glb'), glb)
      await writeFile(join(dest, 'metadata.json'), json)
      const { name, title, origin, objects } = room
      rooms.push({ name, title, origin, objects, room: room.room })
    })
    let count = 0, maxDrift = 0
    for (const env of environments) {
      assert.match(env.name, /^[a-z0-9_]+$/)
      if (env.name !== first) await page.selectOption('#sim-environment', env.name)
      await page.waitForFunction(name => document.body.dataset.simReady === name, env.name)
      assert.equal(await page.locator('#camerafeed, #onboarding-overlay').count(), 0)
      assert.equal(await page.locator('#sim-root').evaluate(root => getComputedStyle(root).display), 'grid')
      assert.ok(await page.locator('#sim-status').isHidden(), 'Expected rendered WebGL scene')
      const ids = await page.locator('[data-sim-thing]').evaluateAll(rows => rows.map(row => row.dataset.simThing))
      assert.deepEqual(ids, env.objects.map(obj => obj.id))
      if (env.name === first) {
        if (values.out) {
          await mkdir(values.out, { recursive: true })
          await page.screenshot({ path: join(values.out, 'scan-mode-wide.png') })
          await page.setViewportSize({ width: 390, height: 844 })
          await page.screenshot({ path: join(values.out, 'scan-mode.png') })
          await page.setViewportSize(compact)
        }
        await page.click('#sim-play')
        await page.waitForFunction(() => Number(document.querySelector('#sim-progress').value) > 0)
        await page.evaluate(() => document.querySelector('#sim-reset').click())
        assert.equal(await page.inputValue('#sim-progress'), '0')
      }
      const glb = await download(page, '#sim-export')
      const metadata = JSON.parse(await download(page, '#sim-metadata'))
      maxDrift = Math.max(maxDrift, checkExport(env, glb, metadata))
      const toggle = page.locator('#sim-repair')
      assert.equal(await toggle.getAttribute('aria-checked'), 'true')
      const undoDir = process.env.SCAN_REPAIR_UNDO_DIR
      if (env.name === first || undoDir) {
        await toggle.click()
        const original = await download(page, '#sim-export')
        const originalMeta = JSON.parse(await download(page, '#sim-metadata'))
        assert.equal(await toggle.getAttribute('aria-checked'), 'false')
        checkExport(env, original, originalMeta, false)
        assert.deepEqual(metadata.detections, originalMeta.detections)
        assert.equal(originalMeta.sceneGraph.meshes[0].triangleCount, metadata.simulation.surfaceRepair.originalTriangles)
        if (undoDir) {
          const dir = join(undoDir, env.name)
          await mkdir(dir, { recursive: true })
          await writeFile(join(dir, 'scan.glb'), original)
          await writeFile(join(dir, 'metadata.json'), JSON.stringify(originalMeta, null, 2))
        }
        await toggle.click()
        assert.equal(await toggle.getAttribute('aria-checked'), 'true')
        assert.ok(glb.equals(await download(page, '#sim-export')), 'Redo changed GLB')
        assert.deepEqual(metadata, JSON.parse(await download(page, '#sim-metadata')))
      }
      if (output) {
        const destination = join(output, env.name)
        await mkdir(destination, { recursive: true })
        await writeFile(join(destination, 'scan.glb'), glb)
        await writeFile(join(destination, 'metadata.json'), JSON.stringify(metadata, null, 2))
      }
      assert.deepEqual(issues, [])
      assert.deepEqual(await page.evaluate(() => window.attempts), [])
      count += env.objects.length
      console.log(env.name, env.objects.length, 'tags,', glb.length, 'bytes')
    }
    console.log(environments.length, 'environments,', count, 'tags. Max difference from reference:', (maxDrift * 1000).toFixed(3), 'mm')
    return rooms
  } finally {
    await browser?.close()
    http?.close()
    await vite?.close()
    await rm(cacheDir, { recursive: true, force: true })
  }
}

// Release Chromium and its graphics contexts before starting the server. Store
// only files generated by this run and check each pair again at the boundary.
const temporary = values.server && !values.out ? await mkdtemp(join(tmpdir(), 'scan-exports-')) : null
const output = values.out || temporary
try {
  const rooms = await run(output)
  if (values.server) {
    const { withServer } = await import('./simulation-server.mjs')
    const {publicationFixture} = await import('./simulation-memory.mjs')
    const memory = await publicationFixture()
    try {
      await withServer(async check => {
        for (const env of [...environments, ...rooms]) {
          const dir = join(output, env.name)
          const glb = await readFile(join(dir, 'scan.glb'))
          const metadata = JSON.parse(await readFile(join(dir, 'metadata.json'), 'utf8'))
          if (!env.room) checkExport(env, glb, metadata)
          await check({ env, glb, metadata })
        }
      }, environments.length + rooms.length, memory)
    } finally { memory.close() }
    console.log('Verified 15 Place exports, Memory publication contracts and Compass projections.')
    console.log('Verified simulator room exports:', rooms.length)
  }
} finally {
  if (temporary) await rm(temporary, { recursive: true, force: true })
}
