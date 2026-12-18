/**
 * The walk's More, the camera's buttons and the side-panel footer icons (publish-readiness fix wave 4, UI-2 to UI-5 and
 * UI-7, since redrawn by wave 29).
 *
 * The capture bar went in wave 29's 0007 and the rail's More sheet in 0008: Things, More, Finish and the shutter are the
 * camera's, built by src/ui/fp/camera.ts, and More is the design's A14 sheet (src/ui/fp/walk-sheets.ts), whose rows keep
 * the ids the headset panel and the specs press. Each footer action keeps its text and gains an icon from the icon set.
 * Clear resets the live scan right after its erase starts. panel.ts builds the footer at run time, so those checks read
 * its source and run the icon helper directly.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-ui-rail-and-footer.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { icon, iconLabel } from '../../../src/ui/icons.ts'
import type { IconName } from '../../../src/ui/icons.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const html = read('index.html')
/** The scan page's rules: the one stylesheet, up to the viewer's section. Every rule is scoped under .page-scan. */
const cssAll = read('public/styles/app.css')
const css = cssAll.slice(0, cssAll.indexOf(' * SHARED COMPONENTS'))
const panel = read('src/ui/panel.ts')

/** The camera's buttons, built at run time (src/ui/fp/camera.ts). */
const camera = read('src/ui/fp/camera.ts')

/** More during the walk, built at each opening (src/ui/fp/walk-sheets.ts). */
const sheets = read('src/ui/fp/walk-sheets.ts')

test('the rail is gone from the page and its stylesheet', () => {
  assert.doesNotMatch(html, /scanner-action-rail|rail-caption|rail-group/)
  assert.doesNotMatch(css, /#scanner-action-rail|\.rail-caption|\.rail-group/)
  for (const id of ['add-tag-btn', 'auto-capture-btn', 'xr-mode-link', 'viewer-link', 'gimbal-link', 'history-btn', 'finish-scan-btn', 'account-rail-btn', 'help-rail-btn']) {
    assert.doesNotMatch(html, new RegExp(`id="${id}"`), `#${id} went with it`)
  }
})

test('More holds the design\'s rows, in its order, each named by its own words, and keeps the ids the headset panel and the specs press', () => {
  const rows = sheets.slice(sheets.indexOf('const rows = (): HTMLElement[] => {'), sheets.indexOf('const open = (): SheetHandle => {'))
  const order = ['WALK_COPY.photos3d', 'WALK_COPY.pausePhotos', 'WALK_COPY.addThing', 'WALK_COPY.recordPerson', 'WALK_COPY.roomOutline', 'WALK_COPY.checkLinesUp', 'WALK_COPY.tips']
  const at = order.map((word) => rows.indexOf(`title: ${word}`))
  assert.ok(at.every((i) => i >= 0), 'every row is there')
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'in the design\'s order')
  for (const id of ['pause-photos-btn', 'add-thing-btn', 'person-capture-btn', 'room-model-btn', 'check-lines-up-btn']) {
    assert.match(rows, new RegExp(`\\.id = '${id}'`), `#${id}`)
  }
  // Photos for 3D's switch is #stream-btn, named by the row's words, and Discard scan sits apart in the actions.
  assert.match(sheets, /id: 'stream-btn', type: 'button', role: 'switch', 'aria-label': WALK_COPY\.photos3d/)
  assert.match(sheets, /discard\.id = 'discard-scan-btn'/)
  assert.match(sheets, /actions: \[discard\],/)
})

test('Things, More, Finish and the shutter are the camera\'s, not in the sheet or the drawer', () => {
  assert.match(camera, /id: 'things-btn', type: 'button', 'aria-haspopup': 'dialog', 'aria-label': thingsLabel\(0\)/)
  assert.match(camera, /id: 'scan-more-btn',\n\s+type: 'button',\n\s+'aria-haspopup': 'dialog',\n/, 'More says it opens a dialog')
  assert.match(camera, /id: 'stop-scan-btn', type: 'button' \}, \[\n\s+finishIcon,\n\s+h\(doc, 'span', 'fp-cam-finish-label', \{\}, \[CAMERA_COPY\.finish\]\)/, 'Finish is named by its word')
  assert.match(camera, /id: 'capture-btn', type: 'button', 'aria-label': 'Capture'/)
  assert.doesNotMatch(html, /id="(stop-scan-btn|capture-btn|things-btn|panel-toggle|scan-more-btn)"/, 'none is in the page\'s markup')
  assert.doesNotMatch(html + panel, /panel-end-scan-btn/, 'the drawer End button is gone')
})

test('the shutter is a thumb-sized circle', () => {
  const shutter = ruleBody('#capture-btn')
  assert.equal(declaration(shutter, 'width'), '74px')
  assert.equal(declaration(shutter, 'height'), '74px')
  assert.doesNotMatch(html + css, /scan-bar|bar-caption/, 'the capture bar is gone')
})

/** The declarations in the stylesheet rule whose selector is exactly `selector`. */
function ruleBody(selector: string): string {
  const start = css.indexOf('.page-scan ' + selector + ' {')
  assert.ok(start >= 0, selector + ' has its own rule in the scan page stylesheet')
  return css.slice(start, css.indexOf('}', start))
}

/** The value one rule body sets for `property`, or undefined when it does not set it. */
function declaration(body: string, property: string): string | undefined {
  return body.match(new RegExp('(?:^|[\\s{;])' + property + ':\\s*([^;]+);'))?.[1]?.trim()
}

test('each footer action keeps its text and gains an icon from the set', () => {
  const actions: Array<[name: IconName, text: string]> = [
    ['box', 'Export GLB'],
    ['text-lines', 'Export Summary'],
    ['trash', 'Clear session'],
    ['save', 'Download'],
    ['broadcast', 'Start Live Stream'],
  ]
  // iconLabel() draws its glyph with icon(), the one function that writes the set's markup.
  assert.match(read('src/ui/icons.ts'), /icon\(name, options\)\}<span>/, 'iconLabel draws its glyph with icon()')
  for (const [name, text] of actions) {
    assert.ok(panel.includes("iconLabel('" + name + "', '" + text + "'"), text + ' is built with its icon')
    const markup = iconLabel(name, text, { size: '15px' })
    assert.equal(markup.replace(/<[^>]+>/g, ''), text, text + ' keeps its visible text')
    // The glyph is the decorative 15 px svg with its paths, drawn ahead of the label.
    assert.match(markup, /^<span [^>]*><svg width="15px" height="15px" [^>]*aria-hidden="true"[^>]*>(?:<(?:path|circle|rect|line|polyline|polygon)\b[^>]*\/>)+<\/svg><span>/, text + ' draws its icon from the set, ahead of the label')
  }
})

test('the temporary export labels stay text only, and the timers put the icon back', () => {
  for (const label of ["exportBtn.textContent = 'Exporting...'", 'EXPORT_LABELS[outcome]', 'EXPORT_LABELS.failed']) {
    assert.ok(panel.includes(label), 'the temporary label is unchanged: ' + label)
  }
  // Creation plus the two timers that return from a temporary label.
  assert.equal(panel.split('innerHTML = exportGlbLabel').length - 1, 3, 'every return to the resting label restores the icon')
})

test('Clear resets the live scan right after its erase starts, not after the erase settles', () => {
  const start = panel.indexOf("clearBtn.addEventListener('click'")
  assert.ok(start > 0, 'the Clear handler exists')
  const handler = panel.slice(start, panel.indexOf('this.footer.appendChild(clearBtn)', start))
  const erasingAt = handler.indexOf('const erasing = this.store.clear()')
  const resetAt = handler.indexOf('this.onScanReset?.(erased)')
  const awaitAt = handler.indexOf('await erasing')
  assert.ok(erasingAt >= 0, 'the erase starts in the Clear handler')
  assert.ok(erasingAt < resetAt && resetAt < awaitAt, 'the reset runs after the synchronous start and before the await')
  const catchAt = handler.indexOf('erasing.catch(')
  assert.ok(catchAt > erasingAt && catchAt < resetAt, 'the erase has a handler before the reset, so a throwing reset cannot leave it unhandled')
  assert.equal(handler.indexOf('finally'), -1, 'the reset does not wait in a finally block')
  assert.match(handler, /Could not erase this scan from this phone\. Try again\./, 'a failed erase still says so')
})

test('the Download button shows the save icon for the download state', () => {
  assert.ok(panel.includes("modelBtn.innerHTML = iconLabel('save', 'Download'"), 'the model button starts with the icon')
  assert.ok(panel.includes("this._modelActionBtn.innerHTML = iconLabel('save', 'Download'"), 'the download state keeps it')
})
