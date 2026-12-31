/**
 * The cascade of the one stylesheet (public/styles/app.css), read as text. #371 moved every page's <style> blocks, inline styles and
 * style writes into it, and four things that had held by order, or by the weight of an inline style, stopped holding:
 *
 *  - a page's `*` reset reached the body, and `:where(.page-x) *` does not (the body is the page element, not inside it), so the
 *    scanner and the editor kept the browser's 8px body margin: the page was 16px more than the screen in both directions;
 *  - the pages' `button, a { font: inherit }` default and focus ring took a page class in front of them, which made them outweigh the
 *    components' own classes (.cs-btn, .cs-icon-btn, a map control) that they had always lost to, and overwrite their font and ring;
 *  - the native camera canvas, placed by inline style, is placed by a class and custom properties, which the scan page's rule for
 *    the same canvas by id (full screen) outranks, so every tap on it was read against the screen and not the camera picture;
 *  - three classes the code sets where it used to write an inline style had no rule at all.
 *
 * tests/mock-stylesheet-regressions.spec.ts, mock-native-ar.spec.ts and mock-mac-splat.spec.ts measure the results in a browser. This
 * holds the rules, where `npm run verify` reaches them without one.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-stylesheet-cascade.test.ts
 * Also run by npm run test:wave, which matches tests/unit/node/wp-*.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const css = readFileSync(join(ROOT, 'public/styles/app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

type Specificity = [ids: number, classes: number, types: number]
interface Rule { selectors: string[], body: string }

/** A selector list split at its top-level commas: the ones inside `:where(a, b)` or `:not(a, b)` stay in. */
const splitSelectors = (list: string): string[] => list.split(/,(?![^()]*\))/).map((selector) => selector.trim().replace(/\s+/g, ' ')).filter(Boolean)

/** Every flat rule of the stylesheet, the ones inside media blocks too. An at-rule that holds declarations (@font-face) is not one. */
const RULES: Rule[] = [...css.matchAll(/([^{}@][^{}]*)\{([^{}]*)\}/g)]
  .filter((match) => !match[1]!.trim().startsWith('@'))
  .map((match) => ({ selectors: splitSelectors(match[1]!), body: match[2]!.trim() }))

/** `selector` without its `:name(...)` groups, the arguments of each handed to `onArguments`. */
function withoutFunction(selector: string, name: string, onArguments: (args: string) => void): string {
  const open = `:${name}(`
  let kept = ''
  let at = 0
  while (at < selector.length) {
    if (!selector.startsWith(open, at)) {
      kept += selector[at]
      at += 1
      continue
    }
    let depth = 1
    let end = at + open.length
    while (end < selector.length && depth > 0) {
      if (selector[end] === '(') depth += 1
      else if (selector[end] === ')') depth -= 1
      end += 1
    }
    onArguments(selector.slice(at + open.length, end - 1))
    at = end
  }
  return kept
}

const compare = (a: Specificity, b: Specificity): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/** (ids, classes, types) of one selector, as a browser weighs it. `:where()` weighs nothing; `:is()`, `:not()` and `:has()` the heaviest of their arguments. */
function specificity(selector: string): Specificity {
  const total: Specificity = [0, 0, 0]
  let rest = withoutFunction(selector, 'where', () => {})
  for (const name of ['is', 'not', 'has']) {
    rest = withoutFunction(rest, name, (args) => {
      const heaviest = splitSelectors(args).map((argument) => specificity(argument)).sort(compare).pop()
      if (heaviest) for (const index of [0, 1, 2] as const) total[index] += heaviest[index]
    })
  }
  rest = rest.replace(/\[[^\]]*\]/g, () => { total[1] += 1; return '' })
  rest = rest.replace(/#[\w-]+/g, () => { total[0] += 1; return '' })
  rest = rest.replace(/\.[\w-]+/g, () => { total[1] += 1; return '' })
  rest = rest.replace(/::[\w-]+(?:\([^)]*\))?|:(?:before|after|first-line|first-letter)\b/g, () => { total[2] += 1; return '' })
  rest = rest.replace(/:[\w-]+(?:\([^)]*\))?/g, () => { total[1] += 1; return '' })
  rest = rest.replace(/(^|[\s>+~])([a-zA-Z][\w-]*)/g, (_match, before: string) => { total[2] += 1; return before })
  return total
}

/** The bodies of the rules that have exactly this selector among theirs, joined. */
const declarationsOf = (selector: string): string => RULES.filter((rule) => rule.selectors.includes(selector)).map((rule) => rule.body).join(' ')

test('the reader weighs a selector as a browser does, and finds every rule of the stylesheet', () => {
  // Every `{` opens a rule or an at-rule's block (@media and @keyframes hold rules). A rule nested in another, which this reader
  // would take for part of the outer one's body, or an at-rule that holds declarations which it took for a rule, makes the two
  // counts differ: teach the reader that before trusting it. It leaves out @font-face, the one such at-rule the stylesheet has.
  const opens = (css.match(/\{/g) ?? []).length
  const atBlocks = (css.match(/@[a-z-]+[^{}]*\{/g) ?? []).length
  assert.ok(RULES.length > 1000, `${RULES.length} rules read`)
  assert.equal(RULES.length, opens - atBlocks, 'a rule was read as part of another (CSS nesting), or an at-rule holding declarations was read as a rule')
  assert.deepEqual(specificity('.page-scan #camerafeed'), [1, 1, 0])
  assert.deepEqual(specificity('.page-scan #camerafeed.ar-native-canvas'), [1, 2, 0])
  assert.deepEqual(specificity('canvas.ar-native-canvas'), [0, 1, 1])
  assert.deepEqual(specificity(':where(.page-scan) button'), [0, 0, 1])
  assert.deepEqual(specificity(':where(.page-scan) button:focus-visible'), [0, 1, 1])
  assert.deepEqual(specificity('.page-scan button:focus-visible'), [0, 2, 1])
  assert.deepEqual(specificity('.cs-btn:focus-visible'), [0, 2, 0])
  assert.deepEqual(specificity('html:has(> body.page-scan)'), [0, 1, 2])
  assert.deepEqual(splitSelectors('.a:not([x="1"], [y]), :where(.b, .c) d'), ['.a:not([x="1"], [y])', ':where(.b, .c) d'])
})

test('a page\'s reset covers the page element, as the `*` it replaced covered the body', () => {
  // `:where(.page-x) *` is what is inside the page element. The body is the page element, so without it listed beside them the
  // body keeps the browser's 8px margin, and the page is 16px wider and taller than the screen.
  const pages = [...new Set(RULES.flatMap((rule) => rule.selectors.map((selector) => /^:where\(\.(page-[\w-]+)\) \*$/.exec(selector)?.[1])).filter((page): page is string => !!page))]
  assert.ok(pages.includes('page-scan') && pages.includes('page-viewer'), `the scanner and the editor have one: ${pages.join(', ')}`)
  for (const page of pages) {
    const reset = RULES.find((rule) => rule.selectors.includes(`:where(.${page}) *`) && /box-sizing:\s*border-box/.test(rule.body))
    assert.ok(reset, `${page} has a reset`)
    assert.match(reset.body, /margin:\s*0\b/, `${page}'s reset takes the margin away`)
    assert.ok(reset.selectors.includes(`:where(.${page})`), `${page}'s reset does not list the page element: its body keeps the browser's 8px margin`)
  }
})

test('the pages\' font default and focus ring weigh less than a component\'s own class, as the bare `button, a` rules they replaced did', () => {
  const component = specificity('.cs-btn')
  const componentRing = specificity('.cs-btn:focus-visible')
  for (const page of ['page-scan', 'page-viewer']) {
    const fonts = RULES.filter((rule) => rule.body === 'font: inherit;' && rule.selectors.some((selector) => selector.includes(page)))
    assert.ok(fonts.length > 0, `${page} has a font default for its buttons and links`)
    for (const selector of fonts.flatMap((rule) => rule.selectors)) {
      assert.ok(compare(specificity(selector), component) < 0, `${selector} outweighs .cs-btn: a dialog's buttons and a map's controls lose their own font`)
    }
    const rings = RULES.filter((rule) => rule.selectors.some((selector) => selector.includes(page) && /(?:^|[\s)])(?:button|a|:where\(button\b[^)]*\)):focus-visible$/.test(selector)))
    assert.ok(rings.length > 0, `${page} has a focus ring for its buttons and links`)
    for (const selector of rings.flatMap((rule) => rule.selectors)) {
      assert.ok(compare(specificity(selector), componentRing) < 0, `${selector} outweighs .cs-btn:focus-visible: a component's own ring loses to it`)
    }
  }
})

test('the native camera canvas is placed by a rule that outranks the scan page\'s rule for it, which sizes it to the screen by id', () => {
  const fullScreen = RULES.filter((rule) => rule.selectors.includes('.page-scan #camerafeed'))
  assert.equal(fullScreen.length, 1, 'the scan page sizes its camera canvas to the screen in one rule')
  const placement = RULES.filter((rule) => rule.body.includes('var(--ar-native-x)'))
  assert.equal(placement.length, 1, 'one rule places the canvas over the native camera rect')
  for (const property of ['left', 'top', 'width', 'height']) {
    assert.match(placement[0]!.body, new RegExp(`\\b${property}:\\s*var\\(--ar-native-`), `${property} comes from the rect`)
  }
  const scanPage = placement[0]!.selectors.filter((selector) => /#camerafeed\b.*\.ar-native-canvas|\.ar-native-canvas.*#camerafeed\b/.test(selector))
  assert.ok(scanPage.length > 0, 'the placement is not also written for the canvas by its id')
  for (const selector of scanPage) {
    assert.ok(compare(specificity(selector), specificity('.page-scan #camerafeed')) > 0, `${selector} does not outrank .page-scan #camerafeed: the canvas fills the screen over the picture`)
  }
})

test('the last camera picture keeps its shape when the canvas fills the screen again after the walk', () => {
  const canvas = RULES.filter((rule) => rule.selectors.includes('.page-scan #camerafeed'))
  assert.equal(canvas.length, 1)
  assert.match(canvas[0]!.body, /width:\s*100%/)
  assert.match(canvas[0]!.body, /object-fit:\s*cover/)
})

test('the classes the code sets where it used to write an inline style have the rules that style had', () => {
  // src/viewer/job-row.ts: min-width 0, so a long outcome is cut off in the row's column, not the row.
  assert.match(declarationsOf('.page-viewer .viewer-job-row-main'), /min-width:\s*0\b/)
  // src/viewer/mac-splat-panel.ts: flex 1, so Cancel fills the row when Solve is hidden.
  assert.match(declarationsOf('.page-viewer .is-grow'), /\bflex:\s*1\b/)
})
