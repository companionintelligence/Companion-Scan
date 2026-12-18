/**
 * Synthetic camera pan through a wall of tags. Measures the real overlay's
 * JavaScript and forced DOM layout, excluding camera, GPU and display latency.
 * Run from an installed checkout with Playwright Chromium and WebKit available:
 *
 *   node scripts/bench-scan-overlay.mjs
 *   node scripts/bench-scan-overlay.mjs ../baseline .
 *
 * Each argument is a trusted local Scan source tree. No live server or device.
 * Compare on the same machine. Timings are observations, not test thresholds.
 */
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { build } from 'vite'

const cases = [
  { width: 400, height: 880, cols: 10, rows: 8, gap: 31 },
  { width: 1400, height: 940, cols: 25, rows: 16, gap: 32 },
]

async function bundle(source) {
  const root = resolve(source)
  const result = await build({
    root, configFile: false, publicDir: false, envDir: false, logLevel: 'error',
    build: {
      write: false, target: 'es2022', minify: true,
      lib: { entry: join(root, 'src/ui/overlay.ts'), name: 'Scan', formats: ['iife'] },
    },
  })
  const chunk = (Array.isArray(result) ? result[0] : result).output.find(part => part.isEntry)
  const css = await readFile(join(root, 'public/styles/app.css'), 'utf8')
  return { source, css, code: chunk.code }
}

function measure({ height, cols, rows, gap }) {
  const pxPerMetre = 0.5 * height / Math.tan(Math.PI / 6) / 3
  const items = Array.from({ length: cols * rows }, (_, i) => ['tag' + i, {
    label: 'entry ' + i, confidence: 0.9, captureTimestamp: i,
    worldPos: {
      x: (i % cols - (cols - 1) / 2) * gap / pxPerMetre,
      y: (Math.floor(i / cols) - (rows - 1) / 2) * gap / pxPerMetre + 1.5,
      z: -3,
    },
  }])
  let x = 0, snapshots = 0
  const store = { currentRunDetections() { snapshots++; return new Map(items) } }
  const provider = {
    isTracking: () => true, trackingStatus: () => 'NORMAL',
    getCameraFovY: () => 60, getCameraAspect: () => innerWidth / height,
    getPose: () => ({ position: { x, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }),
  }
  const overlay = new window.Scan.AROverlay(store, false, provider)
  const marks = document.querySelector('.fp-cam-marks')
  const observer = new MutationObserver(() => {})
  observer.observe(marks, { subtree: true, attributes: true, childList: true })
  const samples = []
  const positions = new Set()
  for (let i = 0; i < 150; i++) {
    x = Math.cos(i / 30) * 0.025
    const start = performance.now()
    overlay.frame(i * 16)
    const pos = marks.lastElementChild.getBoundingClientRect().x
    const ms = performance.now() - start
    if (i >= 25) samples.push(ms)
    positions.add(pos)
    observer.takeRecords()
  }
  overlay.frame(150 * 16)
  const idleMutations = observer.takeRecords().length
  samples.sort((a, b) => a - b)
  const percentile = p => Number(samples[Math.ceil(p * samples.length) - 1].toFixed(2))
  return {
    marks: marks.querySelectorAll('.fp-ar').length, moving: positions.size > 1,
    samples: samples.length, medianMs: percentile(.5), p95Ms: percentile(.95), snapshots, idleMutations,
  }
}

const sources = []
for (const source of process.argv.length > 2 ? process.argv.slice(2) : ['.']) sources.push(await bundle(source))
for (const type of [chromium, webkit]) {
  const browser = await type.launch()
  try {
    for (const { source, css, code } of sources) for (const scene of cases) {
      const { width, height } = scene
      const page = await browser.newPage({ viewport: { width, height } })
      await page.route('**/*', route => route.abort())
      await page.setContent(`<!doctype html><body class="page-scan">
        <canvas id="camerafeed"></canvas>
        <div id="ar-overlay"><div id="camera-hud" class="fp-camera">
          <div class="fp-cam-marks"></div><header class="fp-cam-top"></header>
          <div class="fp-coach"></div><button id="capture-btn" hidden></button>
          <div class="fp-cam-well"></div>
        </div></div></body>`)
      await page.addStyleTag({ content: css + '\n.page-scan #camerafeed { position:fixed;inset:0;width:100vw;height:100vh }' })
      await page.addScriptTag({ content: code })
      const result = await page.evaluate(measure, scene)
      assert.equal(result.marks, scene.rows * scene.cols, 'the same number of marks must be visible')
      assert.equal(result.moving, true, 'the camera must move the marks')
      console.log(JSON.stringify({ source, browser: type.name(), width, height, ...result }))
      await page.close()
    }
  } finally {
    await browser.close()
  }
}
