import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { loadingNotice, sceneFailureNotice } from '../../../src/explore/view-notice.ts'

test('the loading notice keeps each view name as written', () => {
  assert.equal(loadingNotice('fusion'), 'Loading fused depth…')
  assert.equal(loadingNotice('room'), 'Loading 3D room…')
  assert.equal(loadingNotice('points'), 'Loading point cloud…')
  assert.equal(loadingNotice('bounds'), 'Loading measurements…')
  assert.equal(loadingNotice('video'), 'Loading NeRF tour…')
})

test('a 3D view that loaded its code but failed points at the floor plan', () => {
  assert.equal(sceneFailureNotice(true, false), '3D could not load. Try the floor plan.')
  assert.equal(sceneFailureNotice(true, true), '3D could not load. Try the floor plan.')
})

test('3D code that never downloaded asks for a reload', () => {
  assert.match(sceneFailureNotice(false, false), /Reload the page to try again/)
  assert.match(sceneFailureNotice(false, true), /Reload the page and open the file again/)
})

test('the Explore page offers a reload only when the 3D code failed to download', () => {
  const page = readFileSync(new URL('../../../src/explore/index.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(page, /toLowerCase\(\) \+ '…'/)
  const load = page.indexOf("await import('./scene')")
  const loaded = page.indexOf('codeLoaded = true', load)
  assert.ok(load > 0 && loaded > load, 'codeLoaded is set right after the 3D code arrives')
  assert.match(page, /if \(!codeLoaded\) controls\.prepend\(button\('Reload page', reloadPage\)\)/)
})

test('the reload stays on the page offline and keeps the library after a local file', () => {
  const page = readFileSync(new URL('../../../src/explore/index.ts', import.meta.url), 'utf8')
  const body = /function reloadPage\(\) \{([\s\S]*?)\n\}/.exec(page)?.[1] ?? ''
  const offline = body.indexOf('navigator.onLine === false')
  const address = body.indexOf("if (room?.file && !localOnly) history.replaceState(null, '', location.pathname)")
  const reload = body.indexOf('location.reload()')
  assert.ok(offline >= 0 && address > offline && reload > address, 'offline check, then the address, then the reload')
  assert.match(body.slice(offline, address), /return/)
})

test("the editor's walk review keeps each layer name as written in its loading line", () => {
  const review = readFileSync(new URL('../../../src/viewer/walk-review.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(review, /toLowerCase\(\) \+ '…'/)
  const names = /const inSentence: Record<Layer, string> = \{([^}]*)\}/.exec(review)?.[1] ?? ''
  assert.match(names, /room: '3D room'/)
  assert.match(names, /splat: 'Gaussian splat'/)
  assert.match(review, /message\('Loading ' \+ inSentence\[next\] \+ '…'\)/)
})
