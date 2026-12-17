/**
 * The panels of the editor's menus are opaque and their words read on them.
 *
 * A panel on a phone lies over the 3D view. It used to be a colour with a little see-through in it, and what is drawn
 * behind a panel can be anything, a white scan included. The stylesheet is read; what a browser makes of it is in
 * tests/mock-editor-panel-reach.spec.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/menu_panel_background.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../../../public/styles/app.css', import.meta.url), 'utf8')

/** Every `background` or `background-color` a rule gives the panel itself, in the order of the sheet. */
function panelBackgrounds(): string[] {
  const found: string[] = []
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/\.ed-menu(?![\w-])[^\s>+~]*\s*$/.test(rule[1]!)) continue
    for (const declaration of rule[2]!.matchAll(/(?:^|[;\s])background(?:-color)?\s*:\s*([^;]+)/g)) found.push(declaration[1]!.trim())
  }
  return found
}

/** The editor's colour roles, which are what the panels inherit: other pages of the sheet name some tokens differently. */
const tokens = css.slice(css.indexOf('html:has(> body:is(.page-scan, .page-viewer)) {'), css.indexOf('\n      }', css.indexOf('html:has(> body:is(.page-scan, .page-viewer)) {')))

function token(name: string): string {
  const found = tokens.match(new RegExp(`${name}:\\s*([^;]+);`))
  assert.ok(found, `${name} is defined for the editor`)
  return found[1]!.trim()
}

type Rgb = [number, number, number]

function rgbOf(value: string): Rgb {
  const hex = value.match(/^#([0-9a-f]{6})$/i)
  if (hex) return [0, 2, 4].map((at) => parseInt(hex[1]!.slice(at, at + 2), 16)) as Rgb
  const reference = value.match(/^var\((--[\w-]+)\)$/)
  if (reference) return rgbOf(token(reference[1]!))
  throw new Error(`not an opaque colour: ${value}`)
}

const luminance = ([r, g, b]: Rgb): number => {
  const channel = (value: number): number => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

const contrast = (a: Rgb, b: Rgb): number => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (light + 0.05) / (dark + 0.05)
}

test('every menu is drawn by the one rule, with an opaque colour from the stylesheet\'s own tokens', () => {
  const html = readFileSync(new URL('../../../viewer.html', import.meta.url), 'utf8')
  const menus = [...html.matchAll(/<details id="([a-z]+-menu)"/g)].length
  assert.ok(menus > 4)
  assert.equal(html.match(/<\/summary>\s*<div class="ed-menu"/g)?.length, menus, 'each menu has one panel')
  assert.deepEqual(panelBackgrounds(), ['var(--popover)'])
  assert.doesNotThrow(() => rgbOf('var(--popover)'))
})

test('the panels\' words read on that colour, the second lines too', () => {
  const ground = rgbOf('var(--popover)')
  assert.ok(contrast(rgbOf('var(--foreground)'), ground) >= 7, 'body text')
  assert.ok(contrast(rgbOf('var(--muted-foreground)'), ground) >= 4.5, 'second lines')
})
