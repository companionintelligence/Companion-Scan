/**
 * The iOS app's on-device splat solve, as the web app sees it: the start screen's card (src/ar/splat-solve.ts), the
 * editor's view of a splat on the phone (src/viewer/solved-splat.ts), and the places where the page, the native plugin
 * and the Xcode project have to agree. The solve itself is Swift (mobile/ios/SplatKit, with its own tests).
 *
 * Run: npm run test:splat-solve
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { NativeSplat, ScanARPlugin } from '../../../src/ar/native-bridge.ts'
import { mountSplatSolveCard, SPLAT_CARD_ID, SPLAT_NOTE_ID } from '../../../src/ar/splat-solve.ts'
import {
  findSolvedSplat,
  readSolvedSplat,
  solvedSplatCamera,
  solvedSplatIdFrom,
  solvedSplatPage,
  solvedSplatSummary,
} from '../../../src/viewer/solved-splat.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const SPLAT: NativeSplat = {
  id: 'splat-20261129-081500',
  createdAt: '2026-11-29T16:15:00Z',
  spzPath: '/var/mobile/Containers/Data/Application/X/Documents/splats/splat-20261129-081500/splat-20261129-081500.spz',
  plyPath: '/var/mobile/Containers/Data/Application/X/Documents/splats/splat-20261129-081500/splat-20261129-081500.ply',
  gaussianCount: 250_000,
  backgroundSplatCount: 6000,
  frameCount: 300,
  iterations: 1450,
  durationSeconds: 120,
  sizeBytes: 84_000_000,
  center: [0, -0.8, -1],
  radius: 0.9,
  viewFrom: [0.2, -0.2, 0.6],
}

// ── The viewer's side ──────────────────────────────────────────────────────────

test('the editor page of a splat names it, and only a folder name is taken back', () => {
  assert.equal(solvedSplatPage(SPLAT.id), '/viewer.html?solvedSplat=splat-20261129-081500')
  assert.equal(solvedSplatIdFrom('?solvedSplat=splat-20261129-081500'), SPLAT.id)
  assert.equal(solvedSplatIdFrom('?project=p1'), null)
  for (const bad of ['', '..', '../../Library', 'a/b', '.hidden', 'x'.repeat(65), 'a%00']) {
    assert.equal(solvedSplatIdFrom(`?solvedSplat=${encodeURIComponent(bad)}`), null, JSON.stringify(bad))
  }
})

test('the camera starts where the capture saw the scene, and falls back to a view from above and in front', () => {
  assert.deepEqual(solvedSplatCamera(SPLAT), { position: [0.2, -0.2, 0.6], target: [0, -0.8, -1] })
  for (const viewFrom of [undefined, [Number.NaN, 0, 0], [0, -0.8, -1], [100, 0, 0], [1, 2]]) {
    const camera = solvedSplatCamera({ ...SPLAT, viewFrom })
    assert.deepEqual(camera.target, [0, -0.8, -1])
    assert.ok(camera.position.every(Number.isFinite), String(viewFrom))
    assert.ok(camera.position[1] > camera.target[1], 'above')
    assert.ok(camera.position[2] > camera.target[2], 'in front')
  }
  assert.deepEqual(solvedSplatCamera({ center: [], radius: Number.NaN }).target, [0, 0, 0])
})

test('the bar says how many Gaussians, frames and bytes', () => {
  assert.equal(solvedSplatSummary(SPLAT), '250,000 Gaussians from 300 frames · 84 MB on this iPhone')
  assert.match(solvedSplatSummary({ ...SPLAT, sizeBytes: 6_400_000 }), /6\.4 MB/)
})

test('the splat is found on the phone and read through the web view\'s file URL', async () => {
  const plugin = { listSplats: async () => ({ splats: [SPLAT] }) } as unknown as ScanARPlugin
  assert.equal((await findSolvedSplat(plugin, SPLAT.id)).spzPath, SPLAT.spzPath)
  await assert.rejects(findSolvedSplat(plugin, 'splat-gone'), /no longer on the phone/)
  await assert.rejects(findSolvedSplat(null, SPLAT.id), /Open it in the Scan app/)

  const asked: string[] = []
  const fetcher = (async (url: string) => {
    asked.push(url)
    return new Response(new Uint8Array([1, 2, 3]))
  }) as unknown as typeof fetch
  const file = await readSolvedSplat(SPLAT, (path) => `capacitor://localhost/_capacitor_file_${path}`, fetcher)
  assert.deepEqual(asked, [`capacitor://localhost/_capacitor_file_${SPLAT.spzPath}`])
  assert.equal(file.fileName, `${SPLAT.id}.spz`)
  assert.equal(file.fileBytes.byteLength, 3)
  const missing = (async () => new Response('', { status: 404 })) as unknown as typeof fetch
  await assert.rejects(readSolvedSplat(SPLAT, (path) => path, missing), /HTTP 404/)
  await assert.rejects(readSolvedSplat(SPLAT, undefined, fetcher), /cannot read files/)
})

// ── The start screen's card ────────────────────────────────────────────────────

/** The two elements the card module uses, and a document holding them. */
function fakePage() {
  const listeners: Array<() => void> = []
  const card = { hidden: true, disabled: false, addEventListener: (_: string, listener: () => void) => listeners.push(listener) }
  const note = { hidden: true, textContent: '' }
  const doc = { getElementById: (id: string) => (id === SPLAT_CARD_ID ? card : id === SPLAT_NOTE_ID ? note : null) }
  return { card, note, doc: doc as unknown as Document, tap: () => listeners.forEach((listener) => listener()) }
}

function fakePlugin(options: { splatSolve?: boolean, openError?: string, withMethod?: boolean } = {}) {
  let closed: ((e: { splatId?: string }) => void) | null = null
  let opened = 0
  const plugin = {
    capabilities: async () => ({ platform: 'ios', engine: 'arkit', supported: true, depth: false, splatSolve: options.splatSolve ?? true }),
    ...(options.withMethod === false ? {} : {
      openSplatSolve: async () => {
        opened += 1
        if (options.openError) throw new Error(options.openError)
      },
    }),
    addListener: async (event: string, listener: (e: { splatId?: string }) => void) => {
      if (event === 'splatSolveClosed') closed = listener
      return { remove: async () => {} }
    },
  } as unknown as ScanARPlugin
  return { plugin, opened: () => opened, close: (splatId?: string) => closed?.({ splatId }) }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

test('the card is shown only in the iOS app, on a phone whose plugin says it can train', async () => {
  for (const [why, options, plugin] of [
    ['not the iOS app', { iosShell: false }, fakePlugin().plugin],
    ['no plugin', { iosShell: true }, null],
    ['an older native layer', { iosShell: true }, fakePlugin({ withMethod: false }).plugin],
    ['a phone that cannot train', { iosShell: true }, fakePlugin({ splatSolve: false }).plugin],
  ] as const) {
    const page = fakePage()
    assert.equal(await mountSplatSolveCard({ doc: page.doc, plugin, ...options }), false, why)
    assert.equal(page.card.hidden, true, why)
  }
})

test('a tap opens the native solve, and a finished or picked splat opens in the editor', async () => {
  const page = fakePage()
  const native = fakePlugin()
  const navigated: string[] = []
  assert.equal(await mountSplatSolveCard({ doc: page.doc, plugin: native.plugin, iosShell: true, navigate: (url) => navigated.push(url) }), true)
  assert.equal(page.card.hidden, false)
  page.tap()
  await settle()
  assert.equal(native.opened(), 1)
  assert.equal(page.card.disabled, false)
  assert.equal(page.note.hidden, true)
  native.close()
  assert.deepEqual(navigated, [], 'closed without a splat')
  native.close(SPLAT.id)
  assert.deepEqual(navigated, [solvedSplatPage(SPLAT.id)])
})

test('a refusal from the native layer is said under the card', async () => {
  const page = fakePage()
  const native = fakePlugin({ openError: 'Stop the scan before making a splat: ARKit runs one session at a time.' })
  await mountSplatSolveCard({ doc: page.doc, plugin: native.plugin, iosShell: true, navigate: () => {} })
  page.tap()
  await settle()
  assert.equal(page.note.hidden, false)
  assert.match(page.note.textContent, /ARKit runs one session at a time/)
  assert.equal(page.card.disabled, false)
})

// ── The page, the plugin and the project agree ─────────────────────────────────

test('the card ships hidden, and the start screen mounts it', () => {
  assert.match(read('index.html'), new RegExp(`<button id="${SPLAT_CARD_ID}" class="start-path" type="button" hidden`))
  assert.match(read('index.html'), new RegExp(`id="${SPLAT_NOTE_ID}"[^>]*hidden`))
  assert.match(read('src/main.ts'), /void mountSplatSolveCard\(\)/)
  const viewer = read('viewer.html')
  for (const id of ['solved-splat-bar', 'solved-splat-back', 'solved-splat-status', 'solved-splat-share']) {
    assert.ok(viewer.includes(`id="${id}"`), id)
  }
})

test('the iOS plugin has the methods the bridge types name, and refuses while ARKit is busy', () => {
  const plugin = read('mobile/ios/App/App/ScanARPlugin.swift')
  const solve = read('mobile/ios/App/App/ScanARPlugin+SplatSolve.swift')
  for (const method of ['openSplatSolve', 'closeSplatSolve', 'listSplats', 'shareSplat']) {
    assert.ok(plugin.includes(`CAPPluginMethod(name: "${method}"`), `${method} is registered`)
    assert.match(solve, new RegExp(`@objc func ${method}\\(_ call: CAPPluginCall\\)`), `${method} is implemented`)
  }
  assert.match(solve, /guard !self\.isScanRunning else/, 'not while a scan runs')
  assert.match(solve, /guard !self\.isGeoViewOpen else/, 'not while the geo view runs')
  assert.match(plugin, /guard self\.splatSolve == nil else \{\s*call\.reject\("Close the splat capture before opening the geo view/)
  assert.match(solve, /notifyListeners\("splatSolveClosed", data: data, retainUntilConsumed: true\)/)
  for (const field of ['id', 'spzPath', 'plyPath', 'gaussianCount', 'backgroundSplatCount', 'frameCount', 'iterations',
    'durationSeconds', 'sizeBytes', 'center', 'radius', 'viewFrom', 'createdAt']) {
    assert.ok(solve.includes(`"${field}"`), `listSplats() sends ${field}, which NativeSplat names`)
  }
})

test('the Xcode project links SplatKit, targets iOS 18 and carries the increased memory limit', () => {
  const project = read('mobile/ios/App/App.xcodeproj/project.pbxproj')
  assert.match(project, /relativePath = \.\.\/SplatKit;/)
  assert.match(project, /SplatSolve in Frameworks/)
  const targets = [...project.matchAll(/IPHONEOS_DEPLOYMENT_TARGET = ([0-9.]+);/g)].map((m) => m[1])
  assert.deepEqual(targets, ['18.0', '18.0', '18.0', '18.0'])
  assert.equal([...project.matchAll(/CODE_SIGN_ENTITLEMENTS = App\/App\.entitlements;/g)].length, 2, 'Debug and Release')
  assert.match(read('mobile/ios/App/App/App.entitlements'), /<key>com\.apple\.developer\.kernel\.increased-memory-limit<\/key>\s*<true\/>/)
  // cap sync writes this manifest from the project; SwiftPM knows .iOS(.v18) only from tools 6.0.
  const capApp = read('mobile/ios/App/CapApp-SPM/Package.swift')
  assert.match(capApp, /^\/\/ swift-tools-version: 6\.0\n/)
  assert.match(capApp, /platforms: \[\.iOS\(\.v18\)\]/)
  assert.match(read('mobile/capacitor.config.ts'), /swiftToolsVersion: '6\.0'/)
})
