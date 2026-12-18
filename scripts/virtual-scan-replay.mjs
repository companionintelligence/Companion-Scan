// Capture the real simulation viewport without UI overlays or a saved browser profile.
// node scripts/virtual-scan-replay.mjs /new/output <catalog_scene|/path/to/apartment.room.json>
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { createServer as createViteServer } from 'vite'

const [out, source] = process.argv.slice(2)
const localRoom = source?.endsWith('.room.json')
assert(out && source && (localRoom || /^[a-z0-9_]+$/.test(source)),
  'Expected a new output directory and a catalog scene name or .room.json file')

async function openScene(page, host) {
  await page.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() !== 'GET' || url.origin !== host) return route.abort()
    if (url.pathname === '/replay') return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><style>#sim-stage{width:640px;height:480px}</style><body></body>',
    })
    return route.continue()
  })
  await page.goto(host + '/replay' + (localRoom ? '' : '?scene=' + source))
  await page.evaluate(async () => {
    const { mountStudio } = await import('/src/simulation/view.ts')
    await mountStudio({
      app: 'Scan',
      async mount({ env }) {
        window.scene = {
          name: env.name, kind: env.room ?? 'panorama', objects: env.objects.length, cameraOrigin: env.cameraOrigin,
          sourceSha256: env.sourceSha256, gridSha256: env.gridSha256, textureSha256: env.textureSha256,
        }
        return { objects: env.objects, render(frame) { window.view = frame }, dispose() {} }
      },
    })
  })
  if (localRoom) {
    await page.locator('#sim-file').setInputFiles(source)
    await page.waitForFunction(() => document.querySelector('#sim-import-error').textContent ||
      document.querySelector('#sim-status button') ||
      (window.scene && window.scene.kind !== 'panorama' && document.body.dataset.simReady === window.scene?.name))
  }
  const scene = await page.evaluate(() => {
    const error = document.querySelector('#sim-import-error').textContent
    const status = document.querySelector('#sim-status')
    if (error || !status.hidden) throw Error(error || status.textContent)
    return window.scene
  })
  // The studio normally falls back to the first panorama on a misspelled URL.
  if (!localRoom) assert.equal(scene.name, source, 'Unknown catalog scene')
  return scene
}

async function record(page, scene) {
  const rows = []
  const hashes = new Set()
  // One complete six-second walk. Exclude the duplicate end pose.
  for (let index = 0; index < 16; index++) {
    const capture = await page.evaluate(index => {
      const slider = document.querySelector('#sim-progress')
      slider.value = String(index * Number(slider.max) / 16)
      slider.dispatchEvent(new Event('input'))
      // Read pixels during the same task as the draw, before WebGL discards its buffer.
      const canvas = document.querySelector('#sim-camera')
      if (window.view.t !== index / 16) throw Error('Stale camera pose')
      return { ...window.view, data: canvas.toDataURL('image/jpeg', 0.96) }
    }, index)
    const { data, position, rotation, timestamp, fov, width, height } = capture
    const fx = height / (2 * Math.tan(fov * Math.PI / 360))
    assert([fx, position.x, position.y, position.z, rotation.x, rotation.y, rotation.z, rotation.w].every(Number.isFinite))
    assert(Math.abs(Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w) - 1) < 1e-6 && fx > 0)
    assert.equal(timestamp, index * 375)
    assert.match(data, /^data:image\/jpeg;base64,/)
    const bytes = Buffer.from(data.split(',')[1], 'base64')
    const hash = createHash('sha256').update(bytes).digest('hex')
    assert(!hashes.has(hash), 'Repeated camera image')
    hashes.add(hash)
    const image = sharp(bytes)
    const metadata = await image.metadata()
    assert.equal(metadata.width, width)
    assert.equal(metadata.height, height)
    assert((await image.stats()).channels.some(c => c.stdev > 1), 'Blank camera image')
    const file = 'kf-' + String(index).padStart(5, '0') + '.jpg'
    await writeFile(join(out, file), bytes)
    rows.push({
      index, file, timestamp, capturedAt: 1_700_000_000_000 + timestamp, bytes: bytes.length,
      pose: { position, rotation }, epoch: 0,
      intrinsics: { width, height, fx, fy: fx, cx: width/2, cy: height/2, aspect: width/height,
        sourceWidth: width, sourceHeight: height, fovYDeg: fov, perFrame: true },
    })
  }
  const positions = rows.map(r => r.pose.position)
  const baselineM = Math.max(...positions.flatMap(a => positions.map(b => Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z))))
  assert(baselineM > 0, 'No camera motion')
  const report = { simulated: true, renderer: 'Scan WebGL', scene, baselineM, frames: rows.length, jpegSha256: [...hashes] }
  await writeFile(join(out, 'manifest.json'), JSON.stringify(report, null, 2) + '\n')
  await writeFile(join(out, 'keyframes.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  console.log(scene.name, rows.length, 'frames, baseline', baselineM.toFixed(3), 'm')
}

async function run() {
  const cacheDir = await mkdtemp(join(tmpdir(), 'scan-replay-'))
  const http = createServer()
  let vite, browser
  try {
    vite = await createViteServer({
      configFile: false, envDir: false, cacheDir,
      server: { middlewareMode: true, hmr: { server: http }, watch: null },
      optimizeDeps: { entries: ['src/simulation/view.ts'] },
    })
    http.on('request', vite.middlewares).listen(0, '127.0.0.1')
    await once(http, 'listening')
    browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
    const page = await browser.newPage({ serviceWorkers: 'block', deviceScaleFactor: 1 })
    const scene = await openScene(page, 'http://127.0.0.1:' + http.address().port)
    await mkdir(out, { mode: 0o700 })
    await record(page, scene)
  } finally {
    await browser?.close()
    http.close()
    await vite?.close()
    await rm(cacheDir, { recursive: true, force: true })
  }
}

await run()
