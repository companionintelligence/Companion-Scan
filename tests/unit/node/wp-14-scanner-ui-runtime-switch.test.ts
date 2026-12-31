/**
 * Wave 14, ticket 0003 (scanner-ui):
 *  - F-18 and FN-013: a switch to the other runtime keeps the page's other query parameters
 *    (runtimeSwitchHref in src/ar/runtime-select.ts). Native still wins over both web runtimes. The scanner's own
 *    switch went with the rail in wave 29's 0008.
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
import { isAndroidXrBrowser, isPicoHeadset } from '../../../src/ui/platform-advice.ts'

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

/** webxr.html's own script, run for a browser that reports no immersive AR. Returns the page's buttons, first to last, and its text. */
async function entryWithoutAr(userAgent: string): Promise<{ buttons: string[]; status: string }> {
  const script = /<script type="module">([\s\S]*?)<\/script>/.exec(read('webxr.html'))![1]!.replace(/^\s*import .*$/gm, '')
  let buttons = ['btn-start', 'btn-browser-scan']
  const element = (id: string) => ({
    id, textContent: '', innerHTML: '', href: '',
    classList: { add() {}, remove() {} },
    remove() { buttons = buttons.filter((other) => other !== id) },
    parentNode: { prepend(first: { id: string }) { buttons = [first.id, ...buttons.filter((other) => other !== first.id)] } },
  })
  const elements = new Map(['xr-status', 'btn-helloxr', ...buttons].map((id) => [id, element(id)]))
  await new Function('navigator', 'document', 'location', 'isAndroidXrBrowser', 'isPicoHeadset', 'offersSignIn', script.replace(/detect\(\)\s*$/, 'return detect()'))(
    { userAgent, platform: '', maxTouchPoints: 5, xr: { isSessionSupported: async () => false } },
    { getElementById: (id: string) => elements.get(id), querySelectorAll: () => [] }, { search: '' }, isAndroidXrBrowser, isPicoHeadset, Promise.resolve(false))
  const status = elements.get('xr-status')!
  return { buttons, status: status.textContent + status.innerHTML }
}

test('webxr.html offers a PICO without WebXR AR no 8th Wall scanner, and still offers it to a phone and a Quest', async () => {
  const pico = await entryWithoutAr('Mozilla/5.0 (Linux; Android 10; Pico Neo 3) PicoBrowser/3.3 VR Safari/537.36')
  assert.deepEqual(pico.buttons, ['btn-start'])
  assert.match(pico.status, /did not report WebXR AR/)
  assert.doesNotMatch(pico.status, /8th Wall|Android XR/)
  for (const other of ['Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0 Mobile Safari/537.36', 'Mozilla/5.0 (Linux; Android 14; Quest 3) OculusBrowser/34.0 Mobile VR']) {
    const page = await entryWithoutAr(other)
    assert.deepEqual(page.buttons, ['btn-browser-scan', 'btn-start'], other)
    assert.match(page.status, /This browser scans with the camera only/)
  }
})

test('F-18: native stays the default — only a URL or a build picks WebXR or 8th Wall over it', () => {
  assert.equal(preferNativeRuntime({ forced: null, nativeSupported: true }), true)
  assert.equal(preferNativeRuntime({ forced: 'webxr', nativeSupported: true }), false)
  assert.equal(buildForcedRuntime(undefined), null, 'a web build forces nothing, so the browser decides (webRuntimeOrder)')
})

test('the scanner has no runtime switch since the rail went (wave 29, 0008): webxr.html is the way to WebXR', () => {
  const main = read('src/main.ts')
  assert.doesNotMatch(main, /xr-mode-link/)
  assert.doesNotMatch(main, /function updateXrModeLink\(/)
  assert.doesNotMatch(read('index.html'), /id="xr-mode-link"/)
})

test('FN-007: each debug flag is a token, so ?debug=probe,pose arms both', () => {
  assert.equal(hasDebugFlag('probe', '?debug=probe,pose'), true)
  assert.equal(hasDebugFlag('pose', '?debug=probe,pose'), true)
  assert.equal(hasDebugFlag('probe', '?debug=PROBE'), true)
  assert.equal(hasDebugFlag('probe', '?debug=pose'), false)
  const main = read('src/main.ts')
  assert.doesNotMatch(main, /get\('debug'\) === /, 'no exact match on the whole value is left')
})
