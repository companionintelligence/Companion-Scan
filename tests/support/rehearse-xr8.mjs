/** Exercise the shipped XR8 engine without a webcam. Static motion fixtures
 * cannot establish depth or scale. Use Desktop for synchronized motion. */
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium, expect } from '@playwright/test'
import { startPreview } from '../../scripts/serve-8thwall.mjs'
import { KEYFRAME_CONSENT_COPY_VERSION } from '../../src/capture/keyframe-consent.ts'
import { KEYFRAME_CONSENT_KEY } from '../../src/shared/storage-keys.ts'
import { WALK_PERMISSIONS } from './walk-permissions.ts'

// A helper plane or an object marker is also a mesh. Count recorded samples
// separately and check the actual packed positions, even after many resets.
function samples(scene, bin, name, path) {
  const node = scene.nodes.find(n => n.name === name)
  if (!node) return 0
  const primitive = scene.meshes[node.mesh].primitives[0]
  if (name === 'point-cloud') assert.equal(primitive.mode, 0, 'expected a POINTS primitive')
  else assert.equal(primitive.mode, 3, 'expected a LINE_STRIP primitive')
  const accessor = scene.accessors[primitive.attributes.POSITION]
  const view = scene.bufferViews[accessor.bufferView]
  assert.equal(view.buffer, 0)
  assert.equal(accessor.type, 'VEC3')
  assert.equal(accessor.componentType, 5126)
  const stride = view.byteStride ?? 12
  const start = view.byteOffset ?? 0
  assert.ok(start + view.byteLength <= bin.length && stride >= 12)
  for (let i = 0; i < accessor.count; i++) {
    const offset = (accessor.byteOffset ?? 0) + i * stride
    assert.ok(offset + 12 <= view.byteLength)
    if (path) path.push([0, 4, 8].map(d => bin.readFloatLE(start + offset + d)))
    for (let axis = 0; axis < 3; axis++) {
      assert.ok(Number.isFinite(bin.readFloatLE(start + offset + 4 * axis)), name + ' has an invalid position')
    }
  }
  return accessor.count
}

function lateralError(path) {
  if (path.length < 3) return null
  // Fixed-height left/right motion. Report a dimensionless ratio, never guessed metres.
  const mean = i => path.reduce((n, p) => n + p[i], 0) / path.length
  const y = mean(1), z = mean(2)
  const rms = Math.sqrt(path.reduce((d, p) => d + (p[1] - y) ** 2 + (p[2] - z) ** 2, 0) / path.length)
  const x = path.map(p => p[0])
  const span = Math.max(...x) - Math.min(...x)
  return span > 0 ? rms / span : null
}

const { values } = parseArgs({ options: { upright: { type: 'boolean' }, lateral: { type: 'boolean' }, recovery: { type: 'boolean' }, video: { type: 'string' }, out: { type: 'string' } } })
const video = values.video && resolve(values.video)
if (video) await access(video)
assert.ok(!(values.recovery && values.lateral), 'Choose one of --lateral or --recovery')
const translated = values.lateral || values.recovery
if (translated) assert.ok(video && values.upright, 'Use --lateral or --recovery with --upright and a lateral video')
// Isolate each run, including failures. A previous saved GLB or JSON receipt
// in a reused folder must never count as evidence for a camera-only run.
const root = values.out ? dirname(resolve(values.out)) : resolve('test-results/xr8-sim')
await mkdir(root, { recursive: true })
const out = values.out ? resolve(values.out) : await mkdtemp(resolve(root, 'run-'))
if (values.out) await mkdir(out)
console.log('XR8 replay evidence', out)
const { app, close } = await startPreview(0)
let browser
try {
  const base = app.resolvedUrls.local[0]
  const html = await (await fetch(base)).text()
  assert.match(html, /@8thwall\/ecs@[^"]+\/dev8\/dev8\.js" integrity="sha384-/)
  const viewer = await fetch(new URL('/viewer.html', base))
  assert.ok(viewer.ok)
  assert.doesNotMatch(await viewer.text(), /dev8\/dev8\.js/)
  browser = await chromium.launch({ args: [
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio',
    '--enable-unsafe-swiftshader', ...(video ? ['--use-file-for-fake-video-capture=' + video] : []),
  ] })
  for (const phone of [false, true]) {
    const page = await browser.newPage({
      viewport: { width: 412, height: 892 }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block',
      permissions: WALK_PERMISSIONS,
      ...(phone ? { userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36' } : {}),
    })
    page.setDefaultTimeout(45_000)
    // Desktop is tested separately. No CDN, user account, or external inference here.
    await page.route('**/*', r => new URL(r.request().url()).origin === new URL(base).origin ? r.continue() : r.abort())
    const assets = new Set()
    const events = new Set()
    let saved
    let trackingResets = 0
    const errors = []
    const starts = []
    const questions = []
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/sessions') starts.push(request.url())
      if (new URL(request.url()).pathname === '/capture/ask') questions.push(request.url())
    })
    // Exercise the return visit in a disposable context. A viewer cannot
    // take photos even if the user agreed on a previous walk.
    if (!phone) await page.addInitScript(([key, copyVersion]) => {
      localStorage.setItem(key, JSON.stringify({ state: 'granted', at: new Date().toISOString(),
        copyVersion, server: location.origin }))
    }, [KEYFRAME_CONSENT_KEY, KEYFRAME_CONSENT_COPY_VERSION])
    page.on('pageerror', e => errors.push(e.message))
    page.on('response', r => { if (r.ok()) assets.add(new URL(r.url()).pathname) })
    page.on('console', m => {
      const match = m.text().match(/^\[8thwall\] (?:Camera status|trackingStatus): (\w+)/)
      if (match) events.add(match[1])
      if (m.text().startsWith('[8thwall] frame discontinuity ')) trackingResets++
      if (m.text().startsWith('[main] Captured blob:')) events.add('jpeg')
    })
    if (phone && values.upright) await page.addInitScript(() => {
      // A fixed, upright phone pitched down 8°. No poses, map points, camera
      // positions or labels enter XR8 here. This is an orientation control,
      // not synchronized motion capture or an accelerometer trajectory.
      const pitch = 8 * Math.PI / 180
      const gravity = { x: 0, y: 9.81 * Math.cos(pitch), z: 9.81 * Math.sin(pitch) }
      setInterval(() => {
        window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta: 82, gamma: 0 }))
        window.dispatchEvent(new DeviceMotionEvent('devicemotion', {
          acceleration: { x: 0, y: 0, z: 0 }, accelerationIncludingGravity: gravity,
          rotationRate: { alpha: 0, beta: 0, gamma: 0 }, interval: 16,
        }))
      }, 16)
    })
    if (phone) await page.addInitScript(() => {
      // Chromium's virtual camera has no front/back metadata. Keep XR8's
      // actual dimensions, constraints, frames and tracking computations.
      const acquire = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = c => {
        const copy = structuredClone(c)
        if (copy?.video?.facingMode?.exact === 'environment') delete copy.video.facingMode
        return acquire(copy)
      }
    })
    await page.goto(base + '?ar=8thwall&onboarding=0')
    if (!phone) {
      const handshake = await page.evaluate(() => new Promise(resolve => {
        const socket = new WebSocket('ws://' + location.host + '/events')
        const timer = setTimeout(() => { socket.close(); resolve('timeout') }, 10_000)
        socket.onmessage = event => { clearTimeout(timer); socket.close(); resolve(JSON.parse(event.data).type) }
        socket.onerror = () => { clearTimeout(timer); resolve('failed') }
      }))
      assert.equal(handshake, 'hello', 'preview cannot receive Scan API events')
    }
    await page.locator('#start-ar-btn').click()
    if (!phone) {
      await expect(page.locator('#cant-start')).toHaveAttribute('data-problem', 'no-live', { timeout: 30_000 })
      await expect(page.getByRole('button', { name: 'Choose photos', exact: true })).toBeVisible()
      assert.ok(events.has('hasDesktop3D'))
      await page.screenshot({ path: resolve(out, 'desktop.png') })
    } else {
      await expect.poll(() => events.has('hasVideo'), { timeout: 30_000 }).toBe(true)
      if (video) {
        await expect.poll(() => events.has('jpeg'), { timeout: 45_000 }).toBe(true)
        assert.ok(events.has('NORMAL'))
      }
      await page.screenshot({ path: resolve(out, 'camera.png') })
      await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
      const chat = page.getByRole('dialog', { name: 'Ask Companion' })
      await page.screenshot({ path: resolve(out, 'ask.png') })
      // Use the steady control for this turn. A moving crop can reset
      // between taps, which deliberately cancels pending answers.
      if (!video) {
        await chat.getByRole('button', { name: 'Check before saving' }).tap()
        await chat.getByRole('button', { name: 'Send question' }).tap()
        await expect(chat.getByRole('log')).toContainText('On this device')
        await expect(chat.getByRole('log')).toContainText('0 3D photos sent.')
        await page.screenshot({ path: resolve(out, 'check.png') })
      }
      try {
        await chat.getByRole('button', { name: 'Guide rescan' }).tap()
        await expect(chat).toBeHidden({ timeout: 15_000 })
        await expect(page.getByRole('button', { name: 'Dismiss guide' })).toBeVisible({ timeout: 15_000 })
      } catch (error) {
        await page.screenshot({ path: resolve(out, 'guide-failure.png') })
        throw error
      }
      await page.screenshot({ path: resolve(out, 'guide.png') })
      const dismiss = page.getByRole('button', { name: 'Dismiss guide' })
      await dismiss.tap()
      await expect(dismiss).toBeHidden()
      if (video) {
        await page.locator('#stop-scan-btn').tap()
        const sheet = page.locator('dialog.fp-finish-sheet[open]:not(.is-closing)')
        await expect(sheet).toBeVisible()
        await page.screenshot({ path: resolve(out, 'finish.png') })
        const roomName = translated ? 'Lateral replay' : 'Workshop replay'
        await sheet.getByLabel('Room name').fill(roomName)
        const [response] = await Promise.all([
          page.waitForResponse(r => new URL(r.url()).pathname === '/upload-scan' && r.request().method() === 'POST',
            { timeout: 90_000 }),
          sheet.getByRole('button', { name: 'Save room', exact: true }).tap(),
        ])
        assert.equal(response.ok(), true)
        const { filename } = await response.json()
        assert.match(filename, /\.glb$/)
        const res = await page.request.get(new URL('/scans/' + encodeURIComponent(filename), base).href)
        assert.equal(res.status(), 200)
        const bytes = await res.body()
        assert.equal(bytes.toString('ascii', 0, 4), 'glTF')
        assert.equal(bytes.readUInt32LE(4), 2)
        assert.equal(bytes.readUInt32LE(8), bytes.length)
        assert.equal(bytes.toString('ascii', 16, 20), 'JSON')
        const scene = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
        assert.ok(scene.scenes[scene.scene ?? 0].nodes.length)
        const offset = 20 + bytes.readUInt32LE(12)
        assert.equal(bytes.readUInt32LE(offset + 4), 0x004e4942, 'expected a BIN chunk')
        const bin = bytes.subarray(offset + 8)
        assert.equal(bytes.readUInt32LE(offset), bin.length)
        assert.ok(scene.buffers[0].byteLength <= bin.length)
        const points = samples(scene, bin, 'point-cloud')
        const meta = scene.scenes[scene.scene ?? 0].extras
        assert.equal(meta.pointCount, points)
        const ledger = meta.frameEpochs
        assert.ok(ledger?.epochs?.length)
        if (!ledger.epochsOmitted) assert.equal(ledger.epochs.reduce((n, row) => n + row.pointCount, 0), points)
        const paths = scene.nodes.filter(node => node.extras?.type === 'camera_trajectory')
        const segments = paths.map(({ name, extras }) => {
          const path = []
          const vertices = samples(scene, bin, name, path)
          assert.equal(vertices, extras.poseCount)
          const epoch = extras.frameEpoch
          assert.ok(Number.isSafeInteger(epoch) && epoch >= ledger.baseEpoch && epoch <= ledger.currentEpoch)
          const entry = ledger.epochs.find(item => item.epoch === epoch)
          if (!ledger.epochsOmitted) assert.ok(entry)
          return { name, epoch, vertices, points: entry?.pointCount ?? null,
            ...(translated ? { crossAxisRmsOverSpan: lateralError(path) } : {}) }
        })
        const pathVertices = segments.reduce((n, segment) => n + segment.vertices, 0)
        assert.ok(pathVertices <= meta.poseCount)
        // Keep failure evidence without passing a crossed-boundary trajectory.
        await writeFile(resolve(out, 'segments.json'), JSON.stringify({
          epochs: ledger.epochCount, poses: meta.poseCount, pathVertices, points,
          jumps: ledger.jumps.map(({ epoch, cause, degradedMs }) => ({ epoch, cause, degradedMs })), segments,
        }, null, 2))
        if (values.lateral && ledger.epochCount !== 1) await writeFile(resolve(out, 'segmented.glb'), bytes)
        const listing = await page.request.get(new URL('/scans', base).href)
        assert.ok((await listing.json()).some(row => row.filename === filename && row.size === bytes.length))
        const detections = scene.nodes.filter(node => node.extras?.objectId)
        const unplaced = detections.filter(node => node.extras.placement === 'fallback')
        saved = { bytes: bytes.length, nodes: scene.nodes.length, meshes: scene.meshes?.length ?? 0,
          points, pathVertices, epochs: ledger.epochCount, mixedEpochs: ledger.mixedEpochs,
          trackedSteps: ledger.motion.steps, tags: detections.length, photoOnly: unplaced.length }
        if (values.recovery) {
          // A recovery test never scores a line across the interruption.
          const resumed = segments.find(segment => segment.points > 0 &&
            Number.isFinite(segment.crossAxisRmsOverSpan) &&
            ledger.jumps.some(jump => jump.epoch === segment.epoch && jump.cause === 'recovered'))
          assert.ok(resumed, 'Expected map support and a new trajectory after recovery')
          assert.ok(segments.some(segment => segment.epoch < resumed.epoch), 'No earlier path to separate')
          saved.recoveredEpoch = resumed.epoch
        }
        if (values.lateral) {
          assert.equal(ledger.epochCount, 1, 'Do not score trajectory across resets')
          assert.equal(segments.length, 1, 'Expected one camera path')
          const ratio = segments[0].crossAxisRmsOverSpan
          assert.ok(points && Number.isFinite(ratio), 'Expected map features and camera motion')
          saved.crossAxisRmsOverSpan = ratio
        }
        await writeFile(resolve(out, 'replay.glb'), bytes)
        await expect(page.locator('#room-page-title')).toHaveText(roomName, { timeout: 45_000 })
        if (unplaced.length) {
          const place = page.locator('#room-page-check').getByRole('button', { name: 'Place it', exact: true })
          await expect(place).toHaveCount(unplaced.length, { timeout: 20_000 })
        }
        await page.screenshot({ path: resolve(out, 'saved.png') })
      }
    }
    assert.ok(assets.has('/xr.js') && assets.has('/xr-slam.js') && !assets.has('/test-fixtures/xr8-mock.js'))
    if (!phone) await expect(page.locator('#stream-btn')).not.toHaveClass(/\bactive\b/)
    assert.deepEqual(starts, [], 'No camera or no consent should open no 3D photo session')
    assert.deepEqual(questions, [], 'Local controls must not submit a Hub question')
    assert.deepEqual(errors, [])
    const record = { profile: phone ? 'synthetic Android camera' : 'desktop', video: !!video && phone,
      orientation: phone && values.upright ? 'fixed 82° synthetic' : 'browser default',
      events: [...events], trackingResets, saved }
    console.log(record)
    await writeFile(resolve(out, phone ? 'phone.json' : 'desktop.json'), JSON.stringify(record, null, 2))
    await page.close()
  }
} finally {
  try { await browser?.close() } finally { await close() }
}
