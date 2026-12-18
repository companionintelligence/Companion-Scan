/**
 * The editor's text and touch-target floors (viewer.html and what script draws in it, styled by one block of
 * public/styles/app.css).
 *
 *  - Text: 13px at least with a mouse and 14px under `@media (pointer: coarse)`, where a phone or tablet is held at
 *    arm's length. The block sizes text with its own tokens (--ed-name to --ed-label) and only --ed-second and
 *    --ed-label are another size on a touch screen. Every `font` and `font-size` in the block is worked out at both
 *    here. A field (input, select, textarea) is 16px on a touch screen, which tests/unit/node/viewport_zoom.test.ts holds.
 *  - Targets: on a touch screen every .ed-btn is 48px tall. So is a scan layer's row. A field and what stands in a
 *    row are 44px.
 *
 * What the two map dialogs come to where they are drawn is read in a browser by tests/mock-editor-map-dialog-text.spec.ts
 * and tests/editor-map-dialog-text.spec.ts (the WebKit projects).
 *
 * What this leaves out: sizes script writes into the DOM and whether the layout fits, which needs a browser. A static
 * read of the CSS text, in the style of tests/unit/node/viewport_zoom.test.ts.
 */
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { assert, assertEquals, assertMatch } from './assert.ts'

const read = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
const html = read('viewer.html')
const sheet = read('public/styles/app.css')

const DESKTOP_MIN_PX = 13
const TOUCH_MIN_PX = 14
const TOUCH_TARGET_PX = 44
const TOUCH_BUTTON_PX = 48

/**
 * Rules under the floor, by selector, each with why. The test fails once one is fixed, so the entry goes with it.
 */
const KNOWN_UNDER_FLOOR = new Map<string, string>([
  ['#compass-widget::before', 'the N on the compass: one letter inside a 40px dial, whose button says which way it points'],
])

interface Rule {
  selector: string
  media: string[]
  body: string
  /** 1-based line of the rule's body in app.css. */
  line: number
}

/** The editor's block of the stylesheet, with comments blanked out, line breaks kept, and where it starts in the file. */
function styleText(css: string): { css: string; offset: number } {
  return sectionText(css, '/* ===== PAGE: viewer, the editor (wave 30) =====', ' * HEADSET ENTRY AND HELP')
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

/** A positive `(pointer: coarse)` query: the rules in it reach touch screens only. */
const isCoarse = (media: string): boolean => /^@media\s*\(\s*pointer\s*:\s*coarse\s*\)$/i.test(media.trim())
const touchOnly = (rule: Rule): boolean => rule.media.some(isCoarse)

/** The size in a `font` shorthand, the block's own type token as it stands, or undefined for one with none (`inherit`). */
function shorthandSize(value: string): string | undefined {
  return /^var\(--ed-[\w-]+\)$/.exec(value)?.[0] ?? /(?:^|\s)(\d*\.?\d+px)(?=\s*\/|\s+[^\s])/.exec(value)?.[1]
}

/** Every value a rule gives `property`, in order, `!important` kept. */
function declared(body: string, property: string): string[] {
  const pattern = new RegExp(`(?:^|[;{\\s])${property.replace(/[-]/g, '\\-')}\\s*:\\s*([^;}]+)`, 'gi')
  return [...body.matchAll(pattern)].map((match) => match[1].trim())
}

/** Commas outside brackets split a list: `:is(a, b), c` is two selectors. */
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

/** The block's type tokens, with a mouse and as a touch screen has them. */
const tokens = (touch: boolean): Map<string, string> => new Map(RULES
  .filter((rule) => rule.selector === ':root' && (touch ? rule.media.every(isCoarse) : rule.media.length === 0))
  .flatMap((rule) => [...rule.body.matchAll(/(--ed-[\w-]+)\s*:\s*([^;]+)/g)].map((m) => [m[1], m[2].trim()] as const)))
const MOUSE = tokens(false)
const TOUCH = tokens(true)

/** The size `value` comes to, in px: px, 0 or a type token. Undefined for anything else, which the floors cannot be checked against. */
export function sizeAt(value: string, type: ReadonlyMap<string, string>): number | undefined {
  const v = value.replace(/!important$/i, '').trim()
  if (/^0(?:px)?$/.test(v)) return 0
  const px = /^(\d*\.?\d+)px$/.exec(v)
  if (px) return Number(px[1])
  const token = /^var\((--ed-[\w-]+)\)$/.exec(v)
  const size = token ? shorthandSize(type.get(token[1]) ?? '') : undefined
  return size === undefined ? undefined : sizeAt(size, type)
}

/** The last compound of each selector is a field's: `.scan-details-form input` is, `.ci-select` is not. */
function selectsFieldsOnly(selector: string): boolean {
  return splitTopLevel(selector).every((one) => /^(?:input|select|textarea)(?![\w-])/i.test(one.split(/[\s>+~]+/).at(-1) ?? ''))
}

/** What is wrong with one `font-size`, or null. `0` hides a summary's words behind its icon, and is not text. */
function sizeProblem(value: string, field: boolean, touch: boolean): string | null {
  const desktop = sizeAt(value, MOUSE)
  const coarse = sizeAt(value, TOUCH)
  if (desktop === undefined || coarse === undefined) return `\`${value}\` is not px or one of the block's type tokens`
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

/** The last value a coarse pointer gives `property` of what matches `selector`, as written alone or in an `:is()`. */
function onTouch(selector: string, property: string): string | undefined {
  const names = (rule: Rule): string[] => splitTopLevel(rule.selector).flatMap((one) => {
    const list = /^:is\((.*)\)$/.exec(one)
    return list ? splitTopLevel(list[1]) : [one]
  })
  return RULES.filter((rule) => touchOnly(rule) && names(rule).includes(selector)).flatMap((rule) => declared(rule.body, property)).at(-1)
}

const px = (value: string | undefined, what: string): number => {
  const match = /^(\d*\.?\d+)px\b/.exec(value ?? '')
  assert(match, `${what} is in px (it is ${value})`)
  return Number(match[1])
}

test('G32: the second line and the label are 13px, and 14px under a coarse pointer, and nothing else sets a type token', () => {
  const sizes = (type: ReadonlyMap<string, string>): Array<number | undefined> =>
    ['--ed-name', '--ed-heading', '--ed-row', '--ed-body', '--ed-control', '--ed-second', '--ed-label'].map((name) => sizeAt(`var(${name})`, type))
  assertEquals(sizes(MOUSE), [20, 15, 14, 14, 14, 13, 13])
  assertEquals(sizes(TOUCH), [20, 15, 14, 14, 14, 14, 14])
  const elsewhere = RULES.filter((rule) => rule.selector !== ':root' && /--ed-(?:name|heading|row|body|control|second|label)\s*:/.test(rule.body))
  assertEquals(elsewhere.map((rule) => `${rule.line}: ${rule.selector}`), [], 'no rule sets one for part of the page')
  assertEquals(sheet.match(/--ed-second\s*:/g)?.length, 2, 'and nothing else in the stylesheet does')
  assertEquals(html.match(/--ed-second\s*:/g), null, 'nor the page')
})

test('G32: no text in the editor\'s rules is under 13px, nor under 14px on a touch screen, but for the ones listed', () => {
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
  assert(sizes > 60, `the rules were read (${sizes} font sizes)`)
  assertEquals(problems, [])
  assertEquals([...stillUnder].sort(), [...KNOWN_UNDER_FLOOR.keys()].sort(), 'each listed exception is still under the floor; remove the ones that are not')
  // A size in the page itself would be one this does not read: it has no style of its own.
  assert(!/<style\b|\sstyle="/.test(html), 'viewer.html has no <style> block and no style attribute')
})

test('the editor draws with the redesign\'s colours: none of the retired mint or of the old panel names is left in its rules', () => {
  const old = /#72ddd4|#00a9a7|rgba?\(\s*114[\s,]+221[\s,]+212|var\(--(?:aqua|ci-)/i
  assertEquals(RULES.filter((rule) => old.test(rule.body)).map((rule) => `${rule.line}: ${rule.selector}`), [])
  assertEquals(html.match(/\bclass="[^"]*\b(?:job-btn|layer-meta|layer-tool|edit-section|vu-[\w-]+)/g), null, 'nor in the page')
})

test('words in red are the lighter red, a filled button shows its ring outside it and each place keeps its pin colour', () => {
  // --destructive is 4:1 on a raised panel (#143e48); --ed-error, the same red lightened, is 5.5:1.
  // An icon needs 3:1, so an svg keeps the canon's red.
  const red = RULES.filter((rule) => !/\bsvg\b/.test(rule.selector) && /(?:^|[\s;{])color:\s*var\(--destructive\)/.test(rule.body)).map((rule) => `${rule.line}: ${rule.selector}`)
  assertEquals(red, [], 'words in red take --ed-error')
  assertMatch(sheet, /--ed-error: color-mix\(in srgb, var\(--destructive\) 70%, #fff\);/)
  const ring = RULES.find((rule) => rule.selector.includes('.ed-btn.is-fill') && rule.selector.includes(':focus-visible'))
  assert(ring && /outline-offset:\s*2px/.test(ring.body), 'a filled button is the ring\'s colour, so its ring is drawn outside it')
  const pins = /const PIN_COLORS = \[([^\]]*)\]/.exec(read('src/viewer/geomap.ts'))?.[1].match(/#[0-9a-f]{6}/gi) ?? []
  assertEquals(pins.length, 10)
  pins.forEach((colour, n) => assert(RULES.some((rule) => rule.selector === `.viewer-geomap-swatch-${n}` && rule.body.includes(colour)), `swatch ${n} is ${colour}`))
})

test('a crowd of dots shows how many in the editor too: the count bubble has a place and a size there', () => {
  assertMatch(read('src/viewer/viewer.ts'), /el\.className = 'room-view-bubble'/)
  const bubble = RULES.find((rule) => rule.selector === '.room-view-bubble')
  assert(bubble, 'the editor\'s block styles the bubble')
  for (const part of ['position: absolute', 'left: var(--label-x)', 'top: var(--label-y)', 'height: 24px']) assert(bubble.body.includes(part), part)
})

test('sizeAt works out px and the type tokens, and refuses what it cannot', () => {
  assertEquals(sizeAt('11px', TOUCH), 11)
  assertEquals(sizeAt('var(--ed-second)', MOUSE), 13)
  assertEquals(sizeAt('var(--ed-second)', TOUCH), 14)
  assertEquals(sizeAt('16px !important', MOUSE), 16)
  assertEquals(sizeAt('0', TOUCH), 0)
  assertEquals(sizeAt('0.8em', TOUCH), undefined)
  assertEquals(sizeAt('var(--other)', TOUCH), undefined)
  assertEquals(shorthandSize('600 10px/1.4 ui-monospace, monospace'), '10px')
  assertEquals(shorthandSize('var(--ed-label)'), 'var(--ed-label)')
  assertEquals(shorthandSize('inherit'), undefined)
  assertEquals(sizeProblem('11px', false, false), '11px with a mouse, under 13px')
  assertEquals(sizeProblem('13px', false, false), '13px on a touch screen, under 14px')
  assertEquals(sizeProblem('13px', true, false), null, 'a field is at 16px on a touch screen, by the field floor')
  assertEquals(sizeProblem('11px', true, false), '11px with a mouse, under 13px')
  assertEquals(sizeProblem('14px', false, true), null)
  assert(selectsFieldsOnly('.scan-details-form input, .scan-details-form textarea'))
  assert(!selectsFieldsOnly('.ci-select'))
  assert(!selectsFieldsOnly('input + span'))
})

test('G32: on a touch screen a button is a 48px target, a layer\'s row too, and a field 44px', () => {
  for (const button of ['.ed-btn', '.ed-btn.is-small']) assertEquals(px(onTouch(button, 'height'), button), TOUCH_BUTTON_PX)
  assert((html.match(/class="[^"]*\bed-btn\b/g) ?? []).length > 40, 'the page has its buttons')
  for (const id of ['splat-url-input', 'scan-layers-color']) {
    const classes = new RegExp(`<[^>]*\\sid="${id}"[^>]*>`).exec(html)?.[0] ?? ''
    const one = ['.ci-input', '.ci-select'].find((name) => new RegExp(`class="[^"]*${name.slice(1)}`).test(classes))
    assert(one, `#${id} is one of the page's fields`)
    assert(px(onTouch(one, 'min-height'), one) >= TOUCH_TARGET_PX, `#${id} is 44px tall`)
  }
  assert(px(onTouch('#scan-layers-point-size', 'min-height'), 'the size of points') >= TOUCH_TARGET_PX)
  assertMatch(html, /\sid="scan-layers-list"/)
  assertMatch(read('src/viewer/scan-layers-panel.ts'), /row\.className = 'layer-item'/, 'the panel\'s rows are .layer-item')
  assert(px(onTouch('.layer-item', 'min-height'), 'a layer row') >= TOUCH_BUTTON_PX, 'a scan layer\'s row is 48px')
  assertEquals(px(onTouch('.fp-toast .fp-btn', 'height'), 'the toast\'s Undo'), TOUCH_BUTTON_PX)
  assert(px(onTouch('button.ed-pill', 'min-height'), 'a pill that can be pressed') >= TOUCH_TARGET_PX)
})
