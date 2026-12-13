import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
const viewer = read('src/viewer/viewer.ts')
const html = read('viewer.html')
const css = read('public/styles/app.css')

/** The hex colour the 3D view draws something with, as the stylesheet writes it. */
function drawnColour(pattern: RegExp): string {
  const found = viewer.match(pattern)
  assert.ok(found, `viewer.ts no longer declares ${pattern}`)
  return `#${found[1]!.toLowerCase()}`
}

function swatchRule(name: string): string {
  const found = css.match(new RegExp(`\\.page-viewer \\.help-swatch\\.is-${name} \\{([^}]*)\\}`))
  assert.ok(found, `no swatch rule for ${name}`)
  return found[1]!.toLowerCase()
}

test('the colour key shows the colours the 3D view draws with', () => {
  assert.ok(swatchRule('bounds').includes(drawnColour(/boundEdgeMaterial = new THREE\.LineBasicMaterial\(\{\s*color: 0x([0-9a-f]{6})/)))
  assert.ok(swatchRule('photo').includes(drawnColour(/cameraFrustumMaterial = new THREE\.LineBasicMaterial\(\{\s*color: 0x([0-9a-f]{6})/)))
  assert.ok(swatchRule('path').includes(drawnColour(/cameraPathMaterial = new THREE\.LineBasicMaterial\(\{\s*color: 0x([0-9a-f]{6})/)))
  const pins = swatchRule('anchor')
  assert.ok(pins.includes(drawnColour(/const ANCHOR_ACTUAL_COLOR = 0x([0-9a-f]{6})/)))
  assert.ok(pins.includes(drawnColour(/const ANCHOR_EXPECTED_COLOR = 0x([0-9a-f]{6})/)))
})

test('every entry of the key has a swatch, and Help closes like the other menus', () => {
  const swatches = [...html.matchAll(/class="help-swatch is-([a-z]+)"/g)].map((match) => match[1]!)
  assert.deepEqual(swatches, ['bounds', 'unsure', 'photo', 'path', 'anchor'])
  for (const name of swatches) swatchRule(name)
  assert.match(read('src/viewer/editor-layout.ts'), /const MENUS = \[[^\]]*'help-menu'/)
})
