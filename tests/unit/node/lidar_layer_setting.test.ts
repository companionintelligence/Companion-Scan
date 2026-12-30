/**
 * The LiDAR layer's setting: on unless the person turned it off, offered only where the plugin says the device has a LiDAR
 * scanner, asked for on the start screen inside the screen's word budget, and wired into the scan so that, with it off, nothing
 * about the scan changes.
 *
 * What runs here: the setting (src/ar/lidar-layer.ts), the words the Stop question carries, and Home's budget with the switch
 * showing (one of the start screen's controls Home keeps until More has it, 0008). What is read as text: index.html's row
 * and src/main.ts's wiring, because the page is for a device run (the layer needs a LiDAR iPhone or iPad, which nothing
 * here has). The provider's half is native_ar_provider.test.ts's, the
 * accumulator's is lidar_cloud.test.ts's, and the file's is lidar_layer_glb.test.ts's.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/lidar_layer_setting.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LIDAR_TRACKING_STATUS, lidarLayerOffered, lidarLayerWanted, lidarStopLine, rememberLidarLayer } from '../../../src/ar/lidar-layer.ts'
import { LIDAR_LAYER_KEY } from '../../../src/shared/storage-keys.ts'
import { WORDS_BEFORE_CAMERA_MAX, countWords, homeCases, homeExtrasCopy, staticVisibleText } from '../../support/startup-budget.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** A localStorage stand-in: holds what is set, or throws as storage turned off does. */
function storage(initial: Record<string, string> = {}, throws = false) {
  const kept = new Map(Object.entries(initial))
  return {
    kept,
    getItem(key: string) {
      if (throws) throw new Error('storage is off')
      return kept.has(key) ? kept.get(key)! : null
    },
    setItem(key: string, value: string) {
      if (throws) throw new Error('storage is off')
      kept.set(key, value)
    },
  }
}

// ─── The setting ───────────────────────────────────────────────────────────

test('the layer is offered where the native plugin says there is a LiDAR scanner, and nowhere else', () => {
  const lidarIphone = { supported: true, lidar: true }
  assert.equal(lidarLayerOffered(lidarIphone, true), true)
  assert.equal(lidarLayerOffered(lidarIphone, false), false, 'a scan on a web runtime')
  assert.equal(lidarLayerOffered({ supported: true, lidar: false }, true), false, 'an iPhone without LiDAR')
  assert.equal(lidarLayerOffered({ supported: true }, true), false, 'Android, whose plugin does not say lidar')
  assert.equal(lidarLayerOffered({ supported: false, lidar: true }, true), false, 'a native layer that cannot start a session')
  assert.equal(lidarLayerOffered(null, true), false, 'no native layer')
})

test('the layer is on until the person turns it off, and where the choice cannot be read it is off', () => {
  assert.equal(LIDAR_LAYER_KEY, 'companion-scan-lidar-layer', 'a name that is kept on people\'s phones')
  assert.equal(lidarLayerWanted(storage()), true, 'on by default')
  assert.equal(lidarLayerWanted(storage({ [LIDAR_LAYER_KEY]: 'on' })), true)
  assert.equal(lidarLayerWanted(storage({ [LIDAR_LAYER_KEY]: 'off' })), false)
  assert.equal(lidarLayerWanted(storage({ [LIDAR_LAYER_KEY]: 'yes' })), false)
  assert.equal(lidarLayerWanted(storage({ [LIDAR_LAYER_KEY]: 'true' })), false)
  assert.equal(lidarLayerWanted(storage({}, true)), false, 'storage that throws')
  assert.equal(lidarLayerWanted(null), false, 'no storage')
})

test('the choice is kept as on or off, and storage that refuses it leaves the layer off', () => {
  const kept = storage()
  rememberLidarLayer(true, kept)
  assert.equal(kept.kept.get(LIDAR_LAYER_KEY), 'on')
  assert.equal(lidarLayerWanted(kept), true)
  rememberLidarLayer(false, kept)
  assert.equal(kept.kept.get(LIDAR_LAYER_KEY), 'off')
  assert.equal(lidarLayerWanted(kept), false)
  const { warn } = console
  console.warn = () => undefined
  try {
    assert.doesNotThrow(() => rememberLidarLayer(true, storage({}, true)))
    assert.doesNotThrow(() => rememberLidarLayer(true, null))
  } finally {
    console.warn = warn
  }
})

test('the key is not the Room setting\'s, so turning one on turns on only that one', () => {
  const kept = storage()
  rememberLidarLayer(true, kept)
  assert.deepEqual([...kept.kept.keys()], [LIDAR_LAYER_KEY])
})

// ─── What Stop says ────────────────────────────────────────────────────────

test('Stop says what the layer kept, that it is in the 3D model and where that goes, and that sharing the model shares it', () => {
  assert.equal(lidarStopLine(214_000, 'server'), 'LiDAR depth: 214,000 points, saved in the 3D model on your server. Sharing the model shares them.')
  assert.equal(lidarStopLine(1_250, 'phone'), 'LiDAR depth: 1,250 points, saved in the 3D model on this phone. Sharing the model shares them.')
  assert.equal(lidarStopLine(1, 'phone'), 'LiDAR depth: 1 point, saved in the 3D model on this phone. Sharing the model shares them.')
})

test('Stop says nothing of a layer that kept nothing', () => {
  for (const points of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(lidarStopLine(points, 'server'), null, String(points))
})

test('the status line with the layer on is the Tracking line with a second line, and the plain Tracking line is untouched', () => {
  assert.equal(LIDAR_TRACKING_STATUS, 'Tracking\n• LiDAR depth on')
  assert.match(read('src/main.ts'), /overlay\.setStatus\(provider instanceof NativeARProvider && provider\.lidarActive\(\) \? LIDAR_TRACKING_STATUS : 'Tracking'\)/)
})

// ─── The start screen ──────────────────────────────────────────────────────

const html = read('index.html')
const rowMarkup = html.match(/<div id="lidar-layer-row"[\s\S]*?<\/div>\s*<\/div>/)?.[0] ?? ''

test('the switch ships hidden, on and described, so it is nobody\'s screen until main.ts offers it', () => {
  assert.match(rowMarkup, /^<div id="lidar-layer-row" class="start-lidar" hidden>/, 'the row ships hidden')
  const button = rowMarkup.match(/<button[^>]*\bid="lidar-layer-btn"[^>]*>/)?.[0] ?? ''
  assert.match(button, /type="button"/)
  assert.match(button, /role="switch"/)
  assert.match(button, /aria-checked="true"/, 'on in the markup')
  assert.match(button, /aria-describedby="lidar-layer-note"/)
  assert.match(rowMarkup, /<div id="lidar-layer-note"/)
  assert.doesNotMatch(rowMarkup, /<div id="lidar-layer-note"[^>]*\bhidden\b[^>]*>/, 'the switch is on, so the note shows with it')
  assert.match(rowMarkup, /<span class="start-lidar-state"[^>]*>On<\/span>/)
})

test('the start screen\'s own count of words leaves the hidden switch out, as it leaves out every hidden card', () => {
  assert.equal(staticVisibleText(html, 'start-screen').includes('LiDAR'), false)
})

test('a LiDAR phone\'s Home, with the switch showing and on, stays within the words-before-camera ceiling', () => {
  const label = rowMarkup.match(/class="start-lidar-label">([^<]*)</)![1]!
  const note = rowMarkup.match(/id="lidar-layer-note"[^>]*>([^<]*)</)![1]!
  const row = countWords(`${label} On ${note}`)
  // The budget reads the same row out of the same markup, so the switch is counted as this file describes it.
  const extras = homeExtrasCopy(html)
  assert.equal(countWords(`${extras.lidarLabel} On ${extras.lidarNote}`), row)
  // A LiDAR phone is the iOS app: every Home it can draw with the switch on, with the boot line counted.
  const lidar = homeCases().filter((c) => c.shell && c.state.lidar === 'on')
  assert.ok(lidar.length > 0, 'the switch is among the app\'s states')
  for (const c of lidar) {
    assert.ok(
      c.words.withBootHelp <= WORDS_BEFORE_CAMERA_MAX,
      `${c.deviceName}: ${c.words.withBootHelp} words with the switch on is over ${WORDS_BEFORE_CAMERA_MAX}`,
    )
  }
})

// ─── The wiring in main.ts ─────────────────────────────────────────────────

const main = read('src/main.ts')

test('the switch is unhidden in one place, and only where the plugin says there is a LiDAR scanner', () => {
  assert.equal(main.split('lidarRow.hidden = false').length - 1, 1, 'nowhere else')
  const check = 'if (lidarRow && lidarBtn && lidarLayerOffered(nativeProbe, nativeActive)) {'
  const offered = main.indexOf(check)
  const unhidden = main.indexOf('lidarRow.hidden = false')
  assert.ok(offered > 0 && unhidden > offered, 'unhidden under the check')
  assert.ok(unhidden - (offered + check.length) < 20, 'on the line directly under it')
})

test('the native provider is told the person\'s choice when a session starts, and nothing asks for depth on any other runtime', () => {
  assert.match(main, /createNativeARProvider\(\{[\s\S]{0,700}?\blidar: \(\) => lidarLayerWanted\(\),\n\s*\}\)/)
  assert.equal(main.split('lidarLayerWanted()').length - 1 >= 3, true, 'read for the provider, and by the switch to show and to flip it')
})

test('every export carries the LiDAR cloud, and a reset empties it with the rest of the scan', () => {
  const calls = [...main.matchAll(/exportToGLB\(\s*\n?\s*\{[^\n]*\},?\n/g)].map((m) => m[0])
  assert.equal(calls.length, 3, 'the three exports: Stop\'s, Export\'s and the autosave')
  for (const call of calls) assert.match(call, /\blidarCloud\b/, call.slice(0, 120))
  const reset = main.slice(main.indexOf('function resetScanner('), main.indexOf('const history = new SessionHistory'))
  assert.match(reset, /pointCloud\.clear\(\)\n\s*lidarCloud\.clear\(\)/)
})

test('the scanner keeps a batch only while tracking is usable and the scan\'s frame is not in question, and takes every batch out', () => {
  const drain = main.slice(main.indexOf('if (provider instanceof NativeARProvider) {\n      for (const lidar of provider.lidarPoints())'))
  assert.match(drain, /^if \(provider instanceof NativeARProvider\) \{\n\s+for \(const lidar of provider\.lidarPoints\(\)\) \{\n\s+if \(trackingUsable && !held\) lidarCloud\.add\(lidar\.batch, lidar\.epoch\)\n\s+\}\n\s+\}/)
  // `held` and `trackingUsable` are the two the feature cloud's own line is under.
  assert.match(main, /const inserted = trackingUsable && !held \? pointCloud\.add\(frame\.points, frame\.epoch\) : \[\]/)
})

test('the Finish sheet carries the layer\'s line only when there are points, and not on a tab that only shows the scan', () => {
  assert.match(main, /lidarLine: readOnlyScanner \? null : lidarStopLine\(lidarCloud\.count, server === null \? 'phone' : 'server'\)/)
  // The sheet says it under the 3D line, only when there is one to say (src/ui/fp/finish-sheet.ts).
  assert.match(read('src/ui/fp/finish-sheet.ts'), /if \(facts\.lidarLine\) body\.push\(note\(doc, facts\.lidarLine, 'fp-finish-3d fp-finish-lidar'\)\)/)
})
