import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { loadingNotice, sceneFailureNotice } from '../../../src/explore/view-notice.ts'

test('the loading notice keeps each view name as written', () => {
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
  assert.match(page, /if \(!codeLoaded\) controls\.prepend\(button\('Reload page', \(\) => location\.reload\(\)\)\)/)
})
