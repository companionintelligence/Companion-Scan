/**
 * How the editor's left panel is wired into src/viewer/viewer.ts (docs/factory/30-editor-redesign/0004): what a pick, a
 * switch of place and a refused change do to it. viewer.ts touches the DOM when it loads, so, like tag_crud_wiring.test.ts,
 * this reads the source for the lines a regression would break. What the panel lists is home_panel.test.ts, and the panel's
 * sizes and keys are editor_panels.test.ts.
 *
 * Run: node --no-warnings --test tests/unit/node/home_panel_wiring.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { panelTabs } from '../../../src/viewer/home-panel.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')
const viewer = read('src/viewer/viewer.ts')
const html = read('viewer.html')

/** The body of the function declared by `head`, up to the first line that closes it. */
function functionBody(source: string, head: string): string {
  const start = source.indexOf(head)
  assert.ok(start >= 0, `${head} is in the source`)
  const end = source.indexOf('\n}\n', start)
  assert.ok(end > start, `${head} ends`)
  return source.slice(start, end)
}

test('a thing pressed in Things stays framed: the glide to its room is stopped before the view goes to the thing', () => {
  const focus = functionBody(viewer, '\nfunction focusItem(')
  const stop = focus.indexOf('glide.stop()')
  assert.ok(stop >= 0, 'the glide is stopped')
  assert.ok(stop < focus.indexOf('camera.position.copy(target)'), 'before the camera is put on the thing')
})

test('a thing picked in the view marks its row in Things', () => {
  assert.match(functionBody(viewer, '\nfunction selectEditableObject('), /\n {2}refreshPanel\(\)\n?$/)
})

test('a place opened from inside a room shows one of the place\'s lists, not the room\'s Scans', () => {
  assert.ok(!panelTabs(null).includes('scans') && panelTabs('kitchen').includes('scans'))
  const load = functionBody(viewer, '\nasync function loadWorldProject(')
  assert.match(load, /if \(DESK_ON && !panelTabs\(homePicked\)\.includes\(panelTab\)\) switchSidebarTab\(panelTab, false\)\n\s*else refreshPanel\(\)/)
  // switchSidebarTab falls back to the first list the place has.
  assert.match(functionBody(viewer, '\nfunction switchSidebarTab('), /panelTab = tabs\.find\(\(tab\) => tab === name\) \?\? tabs\[0\]!/)
})

test('a change the server refuses takes up the place it sends, so the next try is made on its revision', () => {
  const save = functionBody(viewer, '\nasync function savePlace(')
  // Read from a copy, as readCreatedPlace reads the answer itself.
  assert.match(save, /response\?\.status === 409\s*\?\s*\(await response\.clone\(\)\.json\(\)[^\n]*\)\?\.current \?\? null/)
  const refused = save.slice(save.indexOf('if (!saved?.ok) {'))
  assert.match(refused.slice(0, refused.indexOf('return ROOM_COPY.notSaved')), /changed\?\.projectId === place\.projectId && currentProject\?\.projectId === place\.projectId\) showSavedPlace\(changed, access\)/)
  // What a saved place does is the same function, so the two cannot drift.
  assert.match(save, /showSavedPlace\(saved\.place, access\)/)
  assert.match(functionBody(viewer, '\nfunction showSavedPlace('), /currentProject = shown[\s\S]*refreshPanel\(\)/)
})

test('Add in Notes adds the note without sending the form, which reloaded the page', () => {
  assert.match(html, /<form class="ed-compose" id="review-comment-form">[\s\S]*?<button id="review-comment-submit"[^>]*type="submit"/)
  assert.match(viewer, /getElementById\('review-comment-form'\)\?\.addEventListener\('submit', \(event\) => \{\s*event\.preventDefault\(\)\s*void addReviewComment\(\)/)
  assert.doesNotMatch(viewer, /getElementById\('review-comment-submit'\)\?\.addEventListener\('click'/, 'one handler, so a note is not added twice')
})
