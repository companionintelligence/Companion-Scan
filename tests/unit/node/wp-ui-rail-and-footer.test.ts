/**
 * The capture bar, the More sheet and the side-panel footer icons (publish-readiness fix wave 4,
 * UI-2 to UI-5 and UI-7; the bar and sheet replaced the vertical rail and the Details button).
 *
 * Objects, Tag, the shutter, More and Stop sit in one row on the capture screen. The other scanner
 * actions are in the More sheet. Every control but the shutter carries one visible caption, and its
 * accessible name contains that word. Each footer action keeps its text and gains an icon from the
 * icon set. Clear resets the live scan right after its erase starts. panel.ts builds the footer at
 * run time, so those checks read its source and run the icon helper directly. The DOM itself is for a
 * browser spec, which this package does not run.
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
const css = cssAll.slice(0, cssAll.indexOf(' * VIEWER PAGE'))
const panel = read('src/ui/panel.ts')

/** The capture bar's markup, from its opening tag up to the More sheet that follows it. */
const bar = html.slice(html.indexOf('<div id="scan-bar"'), html.indexOf('<div id="scanner-action-rail"'))

/** The More sheet's markup (it keeps the rail's id), up to the side panel that follows it. */
const rail = html.slice(html.indexOf('<div id="scanner-action-rail"'), html.indexOf('<div id="side-panel">'))

/** A control's opening tag in `markup`, and everything inside it up to its closing tag. */
function controlIn(markup: string, where: string, id: string): { open: string, inner: string } {
  const found = markup.match(new RegExp('<(a|button)\\b([^>]*\\sid="' + id + '"[^>]*)>([\\s\\S]*?)</\\1>'))
  assert.ok(found, '#' + id + ' is in ' + where)
  return { open: found[2] ?? '', inner: found[3] ?? '' }
}
const railControl = (id: string) => controlIn(rail, 'the More sheet', id)
const barControl = (id: string) => controlIn(bar, 'the capture bar', id)

/** Every More-sheet control, with the one-word caption it must show. */
const RAIL: Array<[id: string, caption: string]> = [
  ['xr-mode-link', 'Switch'],
  ['viewer-link', '3D'],
  ['gimbal-link', 'Gimbal'],
  ['stream-btn', 'Stream'],
  ['auto-capture-btn', 'Auto'],
  ['person-capture-btn', 'Person'],
  // Shown only on an iPhone with LiDAR (R-18, tests/unit/node/native_ar_room_plan.test.ts), and held to the same rules.
  ['room-model-btn', 'Room'],
  ['history-btn', 'History'],
  ['finish-scan-btn', 'Export'],
  // Shown once the account is read, hidden where there is nothing to sign in to (tests/unit/node/account_chip.test.ts).
  ['account-rail-btn', 'Account'],
  ['help-rail-btn', 'Help'],
]

/** Every captioned capture-bar control. The shutter is the one without a word. */
const BAR: Array<[id: string, caption: string]> = [
  ['panel-toggle', 'Objects'],
  ['add-tag-btn', 'Tag'],
  ['scan-more-btn', 'More'],
  ['stop-scan-btn', 'Stop'],
]

const CAPTIONED = [
  ...RAIL.map(([id, caption]) => ({ control: () => railControl(id), id, caption, captionClass: 'rail-caption' })),
  ...BAR.map(([id, caption]) => ({ control: () => barControl(id), id, caption, captionClass: 'bar-caption' })),
]

test('every bar and sheet control has an aria-label and one visible caption', () => {
  for (const { control, id, caption, captionClass } of CAPTIONED) {
    const { open, inner } = control()
    assert.match(open, /\saria-label="[^"]+"/, '#' + id + ' keeps its aria-label')
    const captions = inner.match(new RegExp('<span class="' + captionClass + '"[^>]*>[^<]*</span>', 'g')) ?? []
    assert.equal(captions.length, 1, '#' + id + ' has exactly one caption')
    assert.equal(captions[0]?.replace(/<[^>]+>/g, ''), caption, '#' + id + ' is captioned ' + caption)
    assert.doesNotMatch(captions[0] ?? '', /\shidden\b|display:\s*none/, 'the caption on #' + id + ' is not hidden')
  }
})

test('each bar and sheet control name contains its visible caption word (WCAG 2.5.3)', () => {
  for (const { control, id, caption } of CAPTIONED) {
    const name = control().open.match(/\saria-label="([^"]+)"/)?.[1] ?? ''
    assert.ok(name.includes(caption), '#' + id + ' is named "' + name + '", which has its caption ' + caption)
  }
})

test('Stop and the shutter are on the capture screen, not in the sheet or the drawer', () => {
  assert.match(barControl('stop-scan-btn').open, /\saria-label="Stop and save the scan"/)
  assert.match(barControl('capture-btn').open, /\saria-label="Capture"/)
  assert.doesNotMatch(rail, /id="(stop-scan-btn|capture-btn)"/)
  assert.doesNotMatch(html + panel, /panel-end-scan-btn/, 'the drawer End button is gone')
})

test('the rail names and tooltips keep their wording, with the caption words added', () => {
  // src/main.ts sets the xr-mode-link name to the runtime it switches to; both names contain Switch.
  assert.match(railControl('xr-mode-link').open, /aria-label="Switch AR runtime" title="Switch to WebXR scanner/)
  assert.match(railControl('viewer-link').open, /aria-label="Open 3D Viewer" title="Desktop 3D Viewer"/)
  assert.match(railControl('gimbal-link').open, /aria-label="Open Gimbal Control"/)
  assert.match(barControl('panel-toggle').open, /aria-label="Objects: detections" data-count=""/)
  assert.match(railControl('stream-btn').open, /aria-label="Stream: keyframes to server" title="Stream keyframes to server"/)
  assert.match(railControl('auto-capture-btn').open, /aria-label="Auto: auto-capture" title="Enable auto-capture"/)
  assert.match(railControl('person-capture-btn').open, /aria-label="Person: record a person" title="Record a person \(4D capture\)"/)
  assert.match(railControl('history-btn').open, /aria-label="History: session history"/)
  assert.match(barControl('scan-more-btn').open, /aria-expanded="false" aria-controls="scanner-action-rail"/, 'More says what it opens')
})

test('the captions are styled once, at 12 px on one line, inside controls a thumb can hit', () => {
  assert.doesNotMatch(bar + rail, /-caption"[^>]*style=/, 'no caption carries its own inline style')
  for (const selector of ['#scanner-action-rail \\.rail-caption', '#scan-bar \\.bar-caption']) {
    const caption = css.match(new RegExp('\\.page-scan ' + selector + ' \\{([^}]*)\\}'))
    assert.ok(caption, selector + ' has its rule in the stylesheet block')
    assert.match(caption[1] ?? '', /font-size:\s*12px;/)
    assert.match(caption[1] ?? '', /white-space:\s*nowrap;/, 'one line, no wrapping')
  }
  const sheetControls = css.match(/\.page-scan #scanner-action-rail > button,\s*\.page-scan #scanner-action-rail > a \{([^}]*)\}/)
  assert.ok(sheetControls, 'the sheet controls have their own rule')
  assert.equal(declaration(sheetControls[1] ?? '', 'height'), '68px')
  const barControls = ruleBody('#scan-bar > :not(#capture-btn)')
  assert.equal(declaration(barControls, 'height'), '60px')
  const shutter = ruleBody('#capture-btn')
  assert.equal(declaration(shutter, 'width'), '74px')
  assert.equal(declaration(shutter, 'height'), '74px')
})

test('the More sheet is closed until asked for, and the bar keeps five columns', () => {
  const sheet = ruleBody('#scanner-action-rail')
  assert.equal(declaration(sheet, 'display'), 'none')
  assert.match(css, /\.page-scan #scanner-action-rail\.open \{ display: grid; \}/)
  assert.equal(declaration(ruleBody('#scan-bar'), 'grid-template-columns'), '1fr 1fr auto 1fr 1fr')
  assert.doesNotMatch(css, /@media \(max-width: 380px\) \{[\s\S]{0,200}-caption/, 'narrow phones keep every word')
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

test('the Person control is the same glass circle as its rail siblings, and its count sits where theirs does', () => {
  const sibling = ruleBody('#auto-capture-btn')
  const person = ruleBody('#person-capture-btn')
  for (const property of ['background', 'border', 'color', 'width', 'height', 'border-radius', 'font-size', 'display', 'backdrop-filter', 'box-shadow']) {
    assert.ok(declaration(sibling, property), '#auto-capture-btn sets ' + property)
    assert.equal(declaration(person, property), declaration(sibling, property), '#person-capture-btn keeps the ' + property + ' of its siblings')
  }
  const count = ruleBody('#person-capture-count')
  assert.equal(declaration(count, 'position'), 'absolute')
  assert.equal(declaration(count, 'top'), '-4px')
  assert.equal(declaration(count, 'right'), '-4px')
  assert.equal(declaration(count, 'display'), 'none', 'the count stays hidden until the control is recording')
  assert.ok(css.includes('.page-scan #person-capture-btn.active #person-capture-count {'), 'the count shows while the control is recording')
  assert.match(rail, /<span id="person-capture-count"><\/span>/, 'the count hook is kept')
})

test('Export in the sheet opens scan details, with its own icon rather than Objects\'', () => {
  const { open, inner } = railControl('finish-scan-btn')
  assert.match(open, /\saria-label="Export: scan details"/, 'the name says what the button opens')
  assert.ok(inner.includes(icon('box', { size: '22px' })), 'the icon is the box glyph the footer uses for Export GLB')
  assert.ok(barControl('panel-toggle').inner.includes(icon('layers', { size: '22px' })), 'Objects keeps the layers glyph')
})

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
