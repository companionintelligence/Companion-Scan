/**
 * Wave 32, ticket 0001: street addresses are OpenStreetMap data, and every place that shows one credits it, with the link
 * that makes the licence clear (src/geo/osm-credit.ts). Legal notices has its own test in legal_notices.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { OSM_CREDIT, osmCreditHtml, osmCreditMarkdown } from '../../../src/geo/osm-credit.ts'

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')

const located = (overrides: Record<string, unknown>) => ({
  projectId: 'proj-1700000000000',
  name: 'Home',
  lat: 51.5,
  lng: -0.12,
  address: null,
  capturedAt: null,
  scanCount: 1,
  ...overrides,
})

test('the credit is the one the OpenStreetMap Foundation asks for, linked to its copyright page', () => {
  assert.equal(OSM_CREDIT.text, '© OpenStreetMap contributors')
  assert.equal(OSM_CREDIT.href, 'https://www.openstreetmap.org/copyright')
  assert.equal(
    osmCreditHtml('c'),
    '<div class="c"><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a></div>',
  )
  assert.equal(osmCreditMarkdown(), 'Address data [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the Open Database License.')
})

test("the editor map's popup credits OpenStreetMap under an address, and shows no credit without one", async () => {
  const { buildPopupHtml } = await import('../../../src/viewer/geomap.ts')
  const withAddress = buildPopupHtml(located({ address: '12 Rue de la Paix, Paris' }))
  assert.match(withAddress, /popup-address">12 Rue de la Paix, Paris<\/div><div class="viewer-geomap-popup-credit"><a href="https:\/\/www\.openstreetmap\.org\/copyright"/)
  assert.doesNotMatch(buildPopupHtml(located({})), /OpenStreetMap/)
})

test("the phone's history map credits OpenStreetMap under a scan's address, and only when there is one", () => {
  const main = read('src/main.ts')
  assert.match(main, /popupText\.textContent = loc\.address \?\? loc\.filename\n\s+popup\.append\(popupText\)\n(?:\s*\/\/.*\n)*\s+if \(loc\.address\) popup\.append\(osmCreditElement\(document, 'geo-osm-credit'\)\)/)
})

test('the downloaded summary puts the credit under its address lines', () => {
  const summary = read('src/export/summary.ts')
  assert.match(summary, /\*\*Full address:\*\*[\s\S]{0,120}if \(geoFix\.address \|\| geoFix\.displayAddress\) \{\n\s+lines\.push\(osmCreditMarkdown\(\)\)/)
})

test('the credit files name the data and its licence', () => {
  assert.match(read('NOTICE.md'), /© OpenStreetMap contributors, available under the Open Database License/)
  assert.match(read('CREDITS.md'), /\[OpenStreetMap\]\(https:\/\/www\.openstreetmap\.org\/copyright\) data \| \[ODbL 1\.0\]/)
  assert.match(read('THIRD_PARTY.md'), /\| OpenStreetMap data \(© OpenStreetMap contributors\) \|/)
})
