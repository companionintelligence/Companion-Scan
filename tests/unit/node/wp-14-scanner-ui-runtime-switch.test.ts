/**
 * Wave 14, ticket 0003 (scanner-ui):
 *  - F-18 and FN-013: the scanner's runtime switch keeps the page's other query parameters
 *    (runtimeSwitchHref in src/ar/runtime-select.ts). Native still wins over both web runtimes.
 *  - FN-007: every debug flag is a token (src/shared/debug-flags.ts), so they combine. `?debug=geo` armed the camera's
 *    geo chip, which went with the compass in wave 29 (docs/factory/29-footprint-redesign/0007).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-14-scanner-ui-runtime-switch.test.ts
 * Also run by npm run test:wave.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildForcedRuntime, preferNativeRuntime, runtimeSwitchHref } from '../../../src/ar/runtime-select.ts'
import { hasDebugFlag } from '../../../src/shared/debug-flags.ts'

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')

test('switching to WebXR keeps every other parameter and sets ar=webxr last', () => {
  assert.equal(runtimeSwitchHref('?debug=pose&project=p-1', 'webxr'), '/?debug=pose&project=p-1&ar=webxr')
  assert.equal(runtimeSwitchHref('', 'webxr'), '/?ar=webxr')
  assert.equal(runtimeSwitchHref('?ar=8thwall&world=w', 'webxr'), '/?world=w&ar=webxr', 'the switch wins over an ar the page had')
})

test('switching to 8th Wall names it, because the page would choose WebXR again by itself', () => {
  assert.equal(runtimeSwitchHref('?debug=pose&ar=webxr', '8thwall'), '/?debug=pose&ar=8thwall')
  assert.equal(runtimeSwitchHref('', '8thwall'), '/?ar=8thwall')
})

test('switching back drops ar, which is the default runtime, and keeps the rest', () => {
  assert.equal(runtimeSwitchHref('?ar=webxr&debug=pose%2Cremote', 'default'), '/?debug=pose%2Cremote')
  assert.equal(runtimeSwitchHref('?ar=webxr', 'default'), '/', 'what the switch always pointed at')
  assert.equal(runtimeSwitchHref('', 'default'), '/')
})

test('the switch carries the parameters as webxr.html does, so the two entries to WebXR agree', () => {
  const html = read('webxr.html')
  assert.match(html, /const params = new URLSearchParams\(location\.search\)\n\s+params\.set\('ar', 'webxr'\)\n\s+return '\/\?' \+ params\.toString\(\)/)
  const search = '?debug=pose&mock=webxr'
  const viaPage = (() => { const p = new URLSearchParams(search); p.set('ar', 'webxr'); return `/?${p}` })()
  assert.equal(runtimeSwitchHref(search, 'webxr'), viaPage)
})

test('F-18: native stays the default — only a URL or a build picks WebXR or 8th Wall over it', () => {
  assert.equal(preferNativeRuntime({ forced: null, nativeSupported: true }), true)
  assert.equal(preferNativeRuntime({ forced: 'webxr', nativeSupported: true }), false)
  assert.equal(buildForcedRuntime(undefined), null, 'a web build forces nothing, so the browser decides (webRuntimeOrder)')
})

test('source shape: the scanner points the switch through runtimeSwitchHref in both directions', () => {
  const main = read('src/main.ts')
  const start = main.indexOf('function updateXrModeLink(')
  const body = main.slice(start, main.indexOf('\n}\n', start))
  assert.match(body, /link\.href = runtimeSwitchHref\(location\.search, 'webxr'\)/)
  assert.match(body, /link\.href = runtimeSwitchHref\(location\.search, '8thwall'\)/)
  assert.doesNotMatch(body, /link\.href = '\//, 'no fixed href is left')
})

test('a build that forces WebXR (the WebXR-only APK) hides the switch: its bundle has no 8th Wall to switch to', () => {
  const main = read('src/main.ts')
  assert.match(main, /const buildRuntime = buildForcedRuntime\(import\.meta\.env\.VITE_AR_RUNTIME\)\n\s+const forcedMode = pageForcedRuntime\(searchParams\.get\('ar'\), import\.meta\.env\.VITE_AR_RUNTIME\)\n\s+if \(buildRuntime === 'webxr'\) \{\n\s+const modeLink = document\.getElementById\('xr-mode-link'\)\n\s+if \(modeLink\) modeLink\.classList\.add\('is-hidden'\)\n\s+\}/,
    'hidden before the runtime is chosen, so a device with no WebXR, which returns early, never shows it either')
  assert.match(main, /if \(nativeActive \|\| buildRuntime === 'webxr'\) \{\n(?:\s+\/\/[^\n]*\n)*\s+const modeLink = document\.getElementById\('xr-mode-link'\)\n\s+if \(modeLink\) modeLink\.classList\.add\('is-hidden'\)\n\s+\} else \{\n\s+updateXrModeLink\(use8thWall, use8thWall \? immersiveArAdvertised : engineInBundle\(desktopApp, buildRuntime\)\)/,
    'and kept hidden once WebXR has started, where updateXrModeLink would offer the way back to 8th Wall')
})

test('FN-007: each debug flag is a token, so ?debug=probe,pose arms both', () => {
  assert.equal(hasDebugFlag('probe', '?debug=probe,pose'), true)
  assert.equal(hasDebugFlag('pose', '?debug=probe,pose'), true)
  assert.equal(hasDebugFlag('probe', '?debug=PROBE'), true)
  assert.equal(hasDebugFlag('probe', '?debug=pose'), false)
  const main = read('src/main.ts')
  assert.doesNotMatch(main, /get\('debug'\) === /, 'no exact match on the whole value is left')
})
