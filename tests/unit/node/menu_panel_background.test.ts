/**
 * The panels of the editor's top-bar menus (Help, View, Share, Navigate) are opaque, and their words read on them.
 *
 * A panel on a phone lies over the 3D view. It used to be a colour with a little see-through in it, and what is drawn
 * behind a panel can be anything, a white scan included. The stylesheet is read, as tests/unit/node/menu_dismiss.test.ts
 * reads it for the popover rules; what a browser makes of it is in tests/mock-editor-panel-reach.spec.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/menu_panel_background.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../../../public/styles/app.css', import.meta.url), 'utf8')
const PANELS = ['help-menu-panel', 'view-menu-panel', 'share-menu-panel', 'workspace-menu-panel']

/** Every `background` or `background-color` a rule whose selector names `panel` gives it, in the order of the sheet. */
function backgroundsOf(panel: string): string[] {
  const found: string[] = []
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = rule[1]!
    if (!new RegExp(`\\.${panel}(?![\\w-])`).test(selector)) continue
    for (const declaration of rule[2]!.matchAll(/(?:^|[;\s])background(?:-color)?\s*:\s*([^;]+)/g)) found.push(declaration[1]!.trim())
  }
  return found
}

/** The editor's own token block, which is what the panels inherit: other pages of the sheet name some tokens differently. */
const tokens = css.slice(css.indexOf('/* ===== TOKENS: viewer ===== */'), css.indexOf('/* ===== BASE: viewer ===== */'))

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

test('every top-bar panel is painted with an opaque colour from the stylesheet\'s own tokens, wherever a rule sets it', () => {
  for (const panel of PANELS) {
    const backgrounds = backgroundsOf(panel)
    assert.ok(backgrounds.length > 0, `${panel} has a background`)
    for (const background of backgrounds) {
      assert.equal(background, 'var(--ci-deep)', `${panel}: ${background}`)
      assert.doesNotThrow(() => rgbOf(background), `${panel} is opaque`)
    }
  }
})

test('the panels\' words read on that colour: the paper, the muted headings and the mint labels', () => {
  const ground = rgbOf('var(--ci-deep)')
  assert.ok(contrast(rgbOf(token('--ci-paper')), ground) >= 7, 'body text')
  // The muted colour is paper at 58% alpha: what the eye gets is that over the panel.
  const muted = token('--ci-muted').match(/^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/)
  assert.ok(muted, '--ci-muted is paper with an alpha')
  const alpha = Number(muted[4])
  const blended = [1, 2, 3].map((i) => Math.round(Number(muted[i]) * alpha + ground[i - 1]! * (1 - alpha))) as Rgb
  assert.ok(contrast(blended, ground) >= 4.5, 'headings')
  assert.ok(contrast(rgbOf(token('--aqua-light')), ground) >= 4.5, 'mint labels')
})

test('the popover rules stay after the rules that place each panel, so that they win where both apply', () => {
  for (const panel of PANELS) {
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((rule) => new RegExp(`\\.${panel}(?![\\w-])`).test(rule[1]!))
    const place = rules.findIndex((rule) => /position\s*:\s*(absolute|fixed)/.test(rule[2]!) && !rule[1]!.includes(':popover-open'))
    const open = rules.findIndex((rule) => rule[1]!.includes(':popover-open'))
    assert.ok(place >= 0 && open > place, panel)
  }
})
