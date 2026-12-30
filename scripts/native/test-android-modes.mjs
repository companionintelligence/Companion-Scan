// Run the installed QA APK's actual ScanLocal plugin, with no camera, account, network server or Gemma download.
// Use only a development WebView belonging to this side-by-side package. Never open another app's page.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { once } from 'node:events'
import sharp from 'sharp'
import { detectHere } from '../../src/inference/android.ts'

const serial = process.env.ANDROID_SERIAL
assert.ok(serial, 'Provide ANDROID_SERIAL for the running QA build')
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8' }).trim()
const pid = adb('shell', 'pidof', 'com.companionintelligence.scan.modestest')
assert.match(pid, /^\d+$/)
const folder = new URL('../../public/simulation/', import.meta.url)
const environments = JSON.parse(readFileSync(new URL('environments.json', folder), 'utf8'))
assert.equal(environments.length, 15)

// Rectilinear view, 90 degrees horizontal field of view, at the first pose in the reviewed walk.
async function frame(env) {
  const { data, info } = await sharp(readFileSync(new URL(env.name + '.webp', folder)))
    .removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const { width: w, height: h } = info
  assert.equal(info.channels, 3)
  const pixels = Buffer.alloc(960 * 720 * 3)
  for (let y = 0; y < 720; y++) for (let x = 0; x < 960; x++) {
    const right = (x + .5 - 480) / 480
    const up = (360 - y - .5) / 480
    const u = ((1.5 + env.yaw / 360 + Math.atan(right) / (2 * Math.PI)) % 1) * w - .5
    const v = (.5 - Math.asin(up / Math.hypot(right, up, 1)) / Math.PI) * h - .5
    const left = Math.floor(u), top = Math.floor(v)
    const a = 3 * (top * w + (left + w) % w), b = 3 * (top * w + (left + 1) % w)
    const dx = u - left, dy = v - top
    for (let c = 0; c < 3; c++) {
      const first = data[a+c] + dx * (data[b+c] - data[a+c])
      const last = data[a+c+3*w] + dx * (data[b+c+3*w] - data[a+c+3*w])
      pixels[3 * (960 * y + x) + c] = Math.round((1-dy) * first + dy * last)
    }
  }
  return new Blob([await sharp(pixels, { raw: { width: 960, height: 720, channels: 3 } }).jpeg({ quality: 85 }).toBuffer()])
}

const port = adb('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + pid)
let socket
try {
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
  const target = pages.find(p => p.type === 'page' && new URL(p.url).origin === 'https://localhost')
  assert.ok(target, 'Launch the Scan QA build and wait for Home')
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await once(socket, 'open')
  let sequence = 0
  async function evaluate(fn, ...args) {
    const id = ++sequence
    const params = {
      expression: '(' + fn + ')(...' + JSON.stringify(args) + ')',
      returnByValue: true, awaitPromise: true,
    }
    const response = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Native detection timed out')), 90000)
      socket.onmessage = ({data}) => {
        const message = JSON.parse(data)
        if (message.id !== id) return
        clearTimeout(timeout)
        if (message.error || message.result.exceptionDetails) reject(new Error('Native detection failed'))
        else resolve(message.result.result.value)
      }
    })
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params }))
    return response
  }
  if (process.env.SCAN_RECOGNITION_MODEL) {
    await captureMasks(evaluate, process.env.SCAN_RECOGNITION_MODEL)
  } else if (process.env.SCAN_ANDROID_EXPORTS) {
    await exportWalks(evaluate, process.env.SCAN_ANDROID_EXPORTS)
  } else {
    const detect = input => evaluate(args => window.Capacitor.Plugins.ScanLocal.detect(args), input)
    globalThis.Capacitor = { Plugins: { ScanLocal: { detect } } }
    await detectViews()
  }
} finally {
  socket?.close()
  adb('forward', '--remove', 'tcp:' + port)
}

// Evaluate the QA-only ONNX profile through ScanLocal. No catalog hints reach the plugin.
async function captureMasks(evaluate, model) {
  const dir = process.env.SCAN_RECOGNITION_DIR
  assert.ok(dir)
  const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex')
  const digest = sha(model)
  for (const [name, expected] of [['detector.onnx', digest], ['labels.json', sha(new URL('../recognition/labels.json', import.meta.url))]]) {
    const actual = adb('shell', 'run-as', 'com.companionintelligence.scan.modestest', 'sha256sum', 'no_backup/' + name)
    assert.equal(actual.split(' ')[0], expected)
  }
  const out = join(dir, 'android-' + digest.slice(0, 12))
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'models.json'), JSON.stringify({ 'android-onnx': digest }))
  const start = Date.now()
  for (const { name } of environments) {
    const results = []
    for (let view = 0; view < 10; view++) {
      const jpeg = readFileSync(join(dir, 'frames', name, view + '.jpg')).toString('base64')
      const result = await evaluate(data => window.Capacitor.Plugins.ScanLocal.detect({ jpeg: data, masks: true }), jpeg)
      assert.equal(result.profile, 'seg640')
      for (const tag of result.detections) {
        assert.notEqual(tag.label, 'person')
        assert.equal(Buffer.from(tag.maskBits, 'base64').length, 3200)
        results.push({ ...tag, view })
      }
    }
    writeFileSync(join(out, name + '.json'), JSON.stringify(results))
    console.log(name, results.length, 'mask proposals', (Date.now() - start) / 1000, 'seconds')
  }
}

async function detectViews() {
  let nonempty = 0, total = 0
  for (const env of environments) {
    const detections = await detectHere(await frame(env), false)
    for (const { bbox, confidence, label, maskPoint } of detections) {
      if (process.env.SCAN_REQUIRE_MASK_POINT) {
        assert.ok(maskPoint && maskPoint.length === 2)
        assert.ok(maskPoint.every((p, i) => Number.isFinite(p) && p >= bbox[i] && p <= bbox[i + 2]))
      }
      assert.ok(label && label !== 'person' && confidence >= .45 && confidence <= 1)
      assert.ok(bbox.length === 4 && bbox.every(v => v >= 0 && v <= 1))
      assert.ok(bbox[0] < bbox[2] && bbox[1] < bbox[3])
    }
    console.log(env.name, detections.length, detections.map(d => d.label).join(', '))
    total += detections.length
    if (detections.length) nonempty++
  }
  console.log('Android ScanLocal:', total, 'candidates in', nonempty, 'of', environments.length, 'views')
  assert.ok(nonempty > 0, 'No detections across the entire pack')
}

// This independent regression uses the simulator's reviewed observations, not the detector's proposals.
// Export through the production plugin into private cache. Replace only the final share chooser for this run.
async function exportWalks(evaluate, output) {
  assert.ok(await evaluate(() => !!document.body.dataset.simReady), 'Open a simulated room in the QA app first')
  mkdirSync(output, { recursive: true })
  const intercept = await evaluate(() => {
    const plugins = window.Capacitor.Plugins
    const old = Object.getOwnPropertyDescriptor(plugins, 'Share')
    if (!old?.configurable || !plugins.ScanExport) return false
    window.restoreShare = () => {
      Object.defineProperty(plugins, 'Share', old)
      delete window.restoreShare
      delete window.stagedFile
    }
    const share = async ({ files }) => { window.stagedFile = files[0] }
    Object.defineProperty(plugins, 'Share', { value: { share }, configurable: true })
    return plugins.Share.share === share
  })
  assert.equal(intercept, true, 'Native share could not be isolated')
  try {
    for (const env of environments) {
      assert.match(env.name, /^[a-zA-Z0-9_-]+$/)
      const dir = join(output, env.name)
      mkdirSync(dir)
      const ready = await evaluate(async name => {
        const select = document.getElementById('sim-environment')
        if (document.body.dataset.simReady !== name) {
          select.value = name
          select.dispatchEvent(new Event('change'))
        }
        const limit = Date.now() + 60000
        while (document.body.dataset.simReady !== name && Date.now() < limit) {
          await new Promise(resolve => setTimeout(resolve, 200))
        }
        return document.body.dataset.simReady
      }, env.name)
      assert.equal(ready, env.name)
      for (const [button, file] of [['sim-export', 'scan.glb'], ['sim-metadata', 'metadata.json']]) {
        const uri = await evaluate(async id => {
          window.stagedFile = ''
          const btn = document.getElementById(id)
          btn.click()
          const end = Date.now() + 60000
          while (btn.disabled && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 200))
          return window.stagedFile
        }, button)
        assert.ok(uri, env.name + ' missing ' + file)
        const path = new URL(uri).pathname.split('/cache/')[1]
        assert.match(path, /^ScanSimulationExports\/[0-9a-f-]{36}\/[\w-]+\.(glb|json)$/)
        const bytes = execFileSync('adb', ['-s', serial, 'exec-out', 'run-as', 'com.companionintelligence.scan.modestest',
          'cat', 'cache/' + path], { maxBuffer: 33 * 1024 * 1024 })
        if (file === 'scan.glb') {
          assert.equal(bytes.toString('ascii', 0, 4), 'glTF')
          assert.equal(bytes.readUInt32LE(8), bytes.length)
          const doc = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
          assert.deepEqual(doc.nodes.flatMap(n => n.extras?.objectId ? [n.extras.objectId] : []).sort(),
            env.objects.map(o => o.objectId).sort())
        } else {
          assert.equal(JSON.parse(bytes).detections.length, env.objects.length)
        }
        writeFileSync(join(dir, file), bytes, { flag: 'wx', mode: 0o600 })
      }
      console.log('Android staged', env.name, env.objects.length, 'tags')
    }
  } finally {
    await evaluate(() => window.restoreShare())
  }
}
