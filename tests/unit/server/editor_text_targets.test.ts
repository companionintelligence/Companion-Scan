/**
 * The desktop editor's text and touch-target floors (viewer.html, styled by public/styles/app.css).
 *
 *  - Text: 12px at least, and 14px under `@media (pointer: coarse)`, where a phone or tablet is held at arm's length.
 *    The page keeps both in one token, `--ci-text-min` (12px on the page, 14px on a touch screen), and a rule that
 *    sized its text under 14px reads it, alone or as `max(13px, var(--ci-text-min))`. Every `font-size` of the
 *    editor's rules in the stylesheet, the size in a `font` shorthand too, is worked out at both values here. A field
 *    (input, select, textarea) is held to the desktop floor only: under a coarse pointer the page's field floor sets
 *    fields to 16px, which tests/unit/node/viewport_zoom.test.ts holds.
 *  - Targets: under a coarse pointer every .job-btn, and the controls of the Scan layers panel and of the external
 *    splat loader, are at least 44px tall, and a scan layer's row 48px.
 *  - Layout the larger text needs: the line above the sidebar's title clears it, and on a phone the toolbar's mark
 *    keeps to the width it had.
 *
 * The two map dialogs (Place on map for a scan and for a Place, the `geo-placement` and `place-georef` sections) are held
 * to the same floor, and so are the basemap's question and Leaflet's scale and credit on their map, which keep the size
 * they have with a mouse and read the token on a touch screen. What they come to where they are drawn is read in a
 * browser by tests/mock-editor-map-dialog-text.spec.ts and tests/editor-map-dialog-text.spec.ts (the WebKit projects).
 *
 * What this leaves out: the stylesheet's rules for the rest of what script draws (the Projects drawer's geo map, the
 * live feed, the measure labels, the inspector's notes and the map plane's panel, which has its own touch rule, are still
 * under the floor), sizes script writes into the DOM, and whether the layout fits, which needs a browser. A static read
 * of the CSS text, in the style of tests/unit/node/viewport_zoom.test.ts.
 */
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { assert, assertEquals, assertMatch } from './assert.ts'

const read = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
const html = read('viewer.html')
const sheet = read('public/styles/app.css')

const DESKTOP_MIN_PX = 12
const TOUCH_MIN_PX = 14
const TOUCH_TARGET_PX = 44

/**
 * Rules still under the floor, by selector, each with why. The test fails once one is fixed, so the entry goes with it.
 */
const KNOWN_UNDER_FLOOR = new Map<string, string>([])

interface Rule {
  selector: string
  media: string[]
  body: string
  /** 1-based line of the rule's body in app.css. */
  line: number
}

/**
 * The editor's part of the stylesheet, from its tokens to the first component section (its tokens, its base rules, its
 * page rules and the classes that stand where its style attributes were), with comments blanked out, line breaks kept,
 * and where it starts in the file.
 */
function styleText(css: string): { css: string; offset: number } {
  return sectionText(css, '/* ===== TOKENS: viewer =====', '/* ===== COMPONENT: viewer-')
}

/** The stretch of the stylesheet from the comment that starts with `from` to the one that starts with `to`, comments blanked as above. */
function sectionText(css: string, from: string, to: string): { css: string; offset: number } {
  const open = css.indexOf(from)
  const close = css.indexOf(to, open)
  assert(open !== -1 && close !== -1, `app.css has the sections ${from} to ${to}`)
  const raw = css.slice(open, close)
  return { css: raw.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' ')), offset: open }
}

/** A selector without the page class every rule of the editor is scoped under, its token rule as the `:root` it was. */
const unscoped = (selector: string): string =>
  selector.replace(/html:has\(> body\.page-viewer\)/g, ':root').replace(/\.page-viewer /g, '')

/** The top-level blocks of a stretch of CSS: each prelude, its body, and where the body starts. */
function blocks(css: string, offset: number): Array<{ prelude: string; body: string; at: number }> {
  const out: Array<{ prelude: string; body: string; at: number }> = []
  let depth = 0
  let preludeStart = 0
  let bodyStart = 0
  let prelude = ''
  for (let i = 0; i < css.length; i++) {
    const char = css[i]
    if (char === '{') {
      if (depth === 0) {
        prelude = css.slice(preludeStart, i).trim()
        bodyStart = i + 1
      }
      depth++
    } else if (char === '}') {
      depth--
      if (depth === 0) {
        out.push({ prelude, body: css.slice(bodyStart, i), at: offset + bodyStart })
        preludeStart = i + 1
      }
    } else if (char === ';' && depth === 0) {
      preludeStart = i + 1
    }
  }
  assertEquals(depth, 0, 'the braces of the editor\'s part of app.css balance')
  return out
}

function rulesIn(css: string, offset: number, media: string[] = []): Rule[] {
  const rules: Rule[] = []
  for (const block of blocks(css, offset)) {
    if (/^@media\b/i.test(block.prelude)) rules.push(...rulesIn(block.body, block.at, [...media, block.prelude]))
    else if (!block.prelude.startsWith('@')) {
      rules.push({
        selector: unscoped(block.prelude.replace(/\s+/g, ' ')),
        media,
        body: block.body,
        line: sheet.slice(0, block.at).split('\n').length,
      })
    }
  }
  return rules
}

const style = styleText(sheet)
const RULES = rulesIn(style.css, style.offset)
/** The map dialogs' part of the stylesheet: the shared `geo-placement` rules and the `place-georef` ones, up to the map plane's panel. */
const dialogStyle = sectionText(sheet, '/* ===== COMPONENT: geo-placement', '/* ===== COMPONENT: map-plane')
const DIALOG_RULES = rulesIn(dialogStyle.css, dialogStyle.offset)

/** A positive `(pointer: coarse)` query: the rules in it reach touch screens only. */
const isCoarse = (media: string): boolean => /^@media\s*\(\s*pointer\s*:\s*coarse\s*\)$/i.test(media.trim())
const touchOnly = (rule: Rule): boolean => rule.media.some(isCoarse)

/** The size in a `font` shorthand, or undefined for one with none (`inherit`). */
function shorthandSize(value: string): string | undefined {
  return /(?:^|\s)(max\([^()]*var\([^()]*\)\)|var\(--ci-text-min\)|\d*\.?\d+px)(?=\s*\/|\s+[^\s])/.exec(value)?.[1]
}

/** Every value a rule gives `property`, in order, `!important` kept. */
function declared(body: string, property: string): string[] {
  const pattern = new RegExp(`(?:^|[;{\\s])${property.replace(/[-]/g, '\\-')}\\s*:\\s*([^;}]+)`, 'gi')
  return [...body.matchAll(pattern)].map((match) => match[1].trim())
}

/** Commas outside brackets split a list: `max(13px, var(--a))` is one item of `a, max(13px, var(--a))`. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(' || text[i] === '[') depth++
    else if (text[i] === ')' || text[i] === ']') depth--
    else if (text[i] === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(text.slice(start).trim())
  return parts
}

/**
 * The size `value` comes to, in px, when `--ci-text-min` is `textMin`: px, `var(--ci-text-min)`, `max()` of those,
 * or 0. Undefined for anything else, which the floors cannot be checked against.
 */
export function sizeAt(value: string, textMin: number): number | undefined {
  const v = value.replace(/!important$/i, '').trim()
  if (/^0(?:px)?$/.test(v)) return 0
  const px = /^(\d*\.?\d+)px$/.exec(v)
  if (px) return Number(px[1])
  if (/^var\(\s*--ci-text-min\s*\)$/.test(v)) return textMin
  const max = /^max\((.*)\)$/s.exec(v)
  if (max) {
    const sizes = splitTopLevel(max[1]).map((part) => sizeAt(part, textMin))
    return sizes.every((size) => size !== undefined) ? Math.max(...(sizes as number[])) : undefined
  }
  return undefined
}

/** The last compound of each selector is a field's: `.scan-details-form input` is, `.ci-select` is not. */
function selectsFieldsOnly(selector: string): boolean {
  return splitTopLevel(selector).every((one) => /^(?:input|select|textarea)(?![\w-])/i.test(one.split(/[\s>+~]+/).at(-1) ?? ''))
}

/** What is wrong with one `font-size`, or null. `0` hides a summary's words behind its icon, and is not text. */
function sizeProblem(value: string, field: boolean, touch: boolean): string | null {
  const desktop = sizeAt(value, DESKTOP_MIN_PX)
  const coarse = sizeAt(value, TOUCH_MIN_PX)
  if (desktop === undefined || coarse === undefined) return `\`${value}\` is not px, var(--ci-text-min) or max() of them`
  if (desktop === 0 && coarse === 0) return null
  if (!touch && desktop < DESKTOP_MIN_PX) return `${desktop}px with a mouse, under ${DESKTOP_MIN_PX}px`
  if (!field && coarse < TOUCH_MIN_PX) return `${coarse}px on a touch screen, under ${TOUCH_MIN_PX}px`
  return null
}

/** Every size a rule gives its text: each `font-size`, and the size in each `font` shorthand. */
function declaredSizes(rule: Rule): string[] {
  const shorthands = declared(rule.body, 'font').map(shorthandSize).filter((size): size is string => size !== undefined)
  return [...declared(rule.body, 'font-size'), ...shorthands]
}

/** The rules a coarse pointer adds, by selector, with their declarations together. */
function coarseRule(selector: string): string {
  const bodies = RULES.filter((rule) => touchOnly(rule) && splitTopLevel(rule.selector).includes(selector)).map((rule) => rule.body)
  assert(bodies.length > 0, `a (pointer: coarse) rule names ${selector}`)
  return bodies.join(';')
}

/** The last value a rule with exactly `selector` gives `property`, at the top level or in `media` alone. */
function lastValue(selector: string, property: string, media: string[] = []): string | undefined {
  const values = RULES
    .filter((rule) => rule.selector === selector && rule.media.length === media.length && rule.media.every((m, i) => m === media[i]))
    .flatMap((rule) => declared(rule.body, property))
  return values.at(-1)
}

const px = (value: string | undefined, what: string): number => {
  const match = /^(\d*\.?\d+)px\b/.exec(value ?? '')
  assert(match, `${what} is in px (it is ${value})`)
  return Number(match[1])
}

test('G32: --ci-text-min is 12px, and 14px under a coarse pointer, and nothing else sets it', () => {
  const top = RULES.filter((rule) => rule.selector === ':root' && rule.media.length === 0).flatMap((rule) => declared(rule.body, '--ci-text-min'))
  assertEquals(top, ['12px'], 'the page\'s :root')
  const touch = RULES.filter((rule) => rule.selector === ':root' && rule.media.length === 1 && isCoarse(rule.media[0])).flatMap((rule) => declared(rule.body, '--ci-text-min'))
  assertEquals(touch, ['14px'], 'a :root in @media (pointer: coarse)')
  const elsewhere = RULES.filter((rule) => rule.selector !== ':root' && declared(rule.body, '--ci-text-min').length > 0)
  assertEquals(elsewhere.map((rule) => `${rule.line}: ${rule.selector}`), [], 'no rule sets it for part of the page')
  assertEquals(sheet.match(/--ci-text-min\s*:/g)?.length, 2, 'and nothing else in the stylesheet does')
  assertEquals(html.match(/--ci-text-min\s*:/g), null, 'nor the page')
})

test('G32: no text in the editor\'s rules is under 12px, nor under 14px on a touch screen, but for the ones listed', () => {
  const problems: string[] = []
  const stillUnder = new Set<string>()
  let sizes = 0
  for (const rule of RULES) {
    for (const value of declaredSizes(rule)) {
      sizes++
      const problem = sizeProblem(value, selectsFieldsOnly(rule.selector), touchOnly(rule))
      if (!problem) continue
      if (KNOWN_UNDER_FLOOR.has(rule.selector)) stillUnder.add(rule.selector)
      else problems.push(`app.css:${rule.line} ${rule.selector}: ${problem}`)
    }
  }
  assert(sizes > 150, `the rules were read (${sizes} font sizes)`)
  assertEquals(problems, [])
  assertEquals([...stillUnder].sort(), [...KNOWN_UNDER_FLOOR.keys()].sort(), 'each listed exception is still under the floor; remove the ones that are not')
  // A size in the page itself would be one this does not read: it has no style of its own.
  assert(!/<style\b|\sstyle="/.test(html), 'viewer.html has no <style> block and no style attribute')
})

test('G32: no text in the map dialogs\' rules is under 12px, nor under 14px on a touch screen', () => {
  const problems: string[] = []
  let sizes = 0
  for (const rule of DIALOG_RULES) {
    for (const value of declaredSizes(rule)) {
      sizes++
      const problem = sizeProblem(value, selectsFieldsOnly(rule.selector), touchOnly(rule))
      if (problem) problems.push(`app.css:${rule.line} ${rule.selector}: ${problem}`)
    }
  }
  assert(sizes >= 8, `the dialogs' rules were read (${sizes} font sizes)`)
  assertEquals(problems, [])
})

test('G32: the map dialogs keep the sizes they have with a mouse', () => {
  // The words of the form and the legend and History are 12px, the card and so its buttons 13px, and a title 15px.
  const withAMouse = new Map<string, number>([
    ['.geo-placement-card', 13],
    ['.geo-placement-head h2', 15],
    ['.geo-placement-form label', 12],
    ['.geo-placement-note', 12],
    ['.geo-placement-status', 12],
    ['.place-georef-legend', 12],
    ['.place-georef details summary', 12],
    ['.place-georef .georef-history-row', 12],
  ])
  for (const [selector, expected] of withAMouse) {
    const rules = DIALOG_RULES.filter((rule) => rule.selector === selector && !touchOnly(rule))
    const given = rules.flatMap(declaredSizes)
    assertEquals(given.length, 1, `${selector} has one size`)
    assertEquals(sizeAt(given[0], DESKTOP_MIN_PX), expected, `${selector} with a mouse`)
    assertEquals(sizeAt(given[0], TOUCH_MIN_PX), Math.max(expected, TOUCH_MIN_PX), `${selector} on a touch screen`)
  }
  // The basemap's question (11px) and Leaflet's scale and credit (12px) are not sized here with a mouse: they keep what
  // their own stylesheets give them, and a touch screen reads the token for each.
  const mapFurniture = ['.geo-placement .cs-basemap-status', '.geo-placement .leaflet-container']
  assertEquals(DIALOG_RULES.filter((rule) => !touchOnly(rule) && splitTopLevel(rule.selector).some((one) => mapFurniture.includes(one))).map((rule) => rule.selector), [])
  for (const selector of mapFurniture) {
    const rules = DIALOG_RULES.filter((rule) => touchOnly(rule) && splitTopLevel(rule.selector).includes(selector))
    assertEquals(rules.length, 1, `one (pointer: coarse) rule names ${selector}`)
    assertEquals(declared(rules[0].body, 'font-size'), ['var(--ci-text-min)'], `${selector} on a touch screen`)
  }
})

test('sizeAt works out px, the token and max(), and refuses what it cannot', () => {
  assertEquals(sizeAt('11px', 14), 11)
  assertEquals(sizeAt('var(--ci-text-min)', 14), 14)
  assertEquals(sizeAt('max(13px, var(--ci-text-min))', 12), 13)
  assertEquals(sizeAt('max(13px, var(--ci-text-min))', 14), 14)
  assertEquals(sizeAt('16px !important', 12), 16)
  assertEquals(sizeAt('0', 14), 0)
  assertEquals(sizeAt('0.8em', 14), undefined)
  assertEquals(sizeAt('var(--other)', 14), undefined)
  assertEquals(sizeAt('max(1em, var(--ci-text-min))', 14), undefined)
  assertEquals(shorthandSize('600 10px/1.4 ui-monospace, monospace'), '10px')
  assertEquals(shorthandSize('600 var(--ci-text-min)/1.4 ui-monospace'), 'var(--ci-text-min)')
  assertEquals(shorthandSize('inherit'), undefined)
  assertEquals(sizeProblem('11px', false, false), '11px with a mouse, under 12px')
  assertEquals(sizeProblem('12px', false, false), '12px on a touch screen, under 14px')
  assertEquals(sizeProblem('12px', true, false), null, 'a field is at 16px on a touch screen, by the field floor')
  assertEquals(sizeProblem('11px', true, false), '11px with a mouse, under 12px')
  assertEquals(sizeProblem('14px', false, true), null)
  assert(selectsFieldsOnly('.scan-details-form input, .scan-details-form textarea'))
  assert(!selectsFieldsOnly('.ci-select'))
  assert(!selectsFieldsOnly('input + span'))
})

test('G32: on a touch screen a job button and the Scan layers and external splat controls are 44px targets', () => {
  const jobButton = coarseRule('.job-btn')
  // !important: .register-actions .job-btn and #sensenova-section .job-btn set their own heights.
  assert(px(declared(jobButton, 'min-height').at(-1), '.job-btn min-height') >= TOUCH_TARGET_PX, '.job-btn is 44px tall')
  assertMatch(declared(jobButton, 'min-height').at(-1) ?? '', /!important$/)
  assert(px(declared(jobButton, 'min-width').at(-1), '.job-btn min-width') >= TOUCH_TARGET_PX, 'and 44px wide, an icon one too')
  // Links and labels are job buttons as well, and only padding centres their text in a taller box.
  for (const side of ['padding-top', 'padding-bottom']) {
    assert(px(declared(jobButton, side).at(-1), `.job-btn ${side}`) >= 12, `.job-btn ${side} is 12px`)
    assertMatch(declared(jobButton, side).at(-1) ?? '', /!important$/)
  }
  // A display there would show the job buttons that carry `hidden` (the download links do until there is a file).
  assertEquals(declared(jobButton, 'display'), [], 'the floor leaves display alone')
  assert((html.match(/class="[^"]*\bjob-btn\b/g) ?? []).length > 40, 'the page has its job buttons')
  for (const id of ['splat-url-input', 'scan-layers-color', 'scan-layers-point-size']) {
    assertMatch(html, new RegExp(`\\sid="${id}"`), `the page has #${id}`)
    assert(px(declared(coarseRule(`#${id}`), 'min-height').at(-1), `#${id} min-height`) >= TOUCH_TARGET_PX, `#${id} is 44px tall`)
  }
  assertMatch(html, /\sid="scan-layers-list"/)
  assertMatch(read('src/viewer/scan-layers-panel.ts'), /row\.className = 'layer-item'/, 'the panel\'s rows are .layer-item')
  assert(px(declared(coarseRule('#scan-layers-list .layer-item'), 'min-height').at(-1), 'a layer row') >= 48, 'a scan layer\'s row is 48px')
})

test('G32: the "Current project" line above the sidebar\'s title clears it at both text sizes', () => {
  // The line is placed absolutely at the header's top padding, so the title's own top padding has to hold its line box.
  const eyebrow = '#sidebar-header::before'
  const lineHeight = Number(lastValue(eyebrow, 'line-height'))
  assert(lineHeight > 0, `${eyebrow} has a unitless line-height`)
  const phone = ['@media (max-width: 720px)']
  for (const media of [[], phone]) {
    const where = media.length ? 'on a phone' : 'on a desktop'
    const top = px(lastValue(eyebrow, 'top', media), `${eyebrow} top ${where}`)
    const padding = px(lastValue('#sidebar-header', 'padding', media), `#sidebar-header padding ${where}`)
    assertEquals(top, padding, `${where}, the line starts where the header's padding does`)
    const titlePadding = lastValue('#sidebar-title', 'padding-top', media) ?? ''
    const calc = /^calc\(\s*var\(--ci-text-min\)\s*\*\s*(\d*\.?\d+)\s*\+\s*(\d*\.?\d+)px\s*\)$/.exec(titlePadding)
    assert(calc, `#sidebar-title's padding-top ${where} grows with the text (it is ${titlePadding})`)
    for (const textMin of [DESKTOP_MIN_PX, TOUCH_MIN_PX]) {
      const room = Number(calc[1]) * textMin + Number(calc[2])
      assert(room >= lineHeight * textMin, `${where} at ${textMin}px: ${room}px of padding holds a ${lineHeight * textMin}px line`)
    }
  }
})

test('G32: on a phone the toolbar\'s mark shows "Scan" alone, and is still labelled Companion Scan', () => {
  assertMatch(html, /<span id="top-toolbar-title" aria-label="Companion Scan"><span>Companion<\/span><span>Scan<\/span><\/span>/)
  assertEquals(lastValue('#top-toolbar-title > span:first-child', 'display', ['@media (max-width: 720px)']), 'none')
  assertEquals(lastValue('#top-toolbar-title', 'min-width', ['@media (max-width: 720px)']), '54px', 'in the width it had')
})
