/**
 * The editor's scale bar says metres only for scans that record metres (src/viewer/scale-bar.ts).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/scale_bar.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { scaleBarLabel, scaleBarNote } from '../../../src/viewer/scale-bar.ts'
import type { PointScale } from '../../../src/viewer/measure-area.ts'
import { buildSchematicMap, schematicMapSvg } from '../../../src/viewer/schematic-map.ts'

test('a bar is in metres, as it always was, where every scan on screen records metres', () => {
  assert.equal(scaleBarLabel(1, ['metric']), '1 m')
  assert.equal(scaleBarLabel(50, ['metric', 'metric']), '50 m')
  assert.equal(scaleBarLabel(0.25, ['metric']), '25 cm')
  assert.equal(scaleBarLabel(0.1, ['metric']), '10 cm')
  assert.equal(scaleBarNote(['metric']), '')
})

test('where the AR runtime estimated metres the bar says approximately', () => {
  assert.equal(scaleBarLabel(2, ['estimated-metric']), '≈ 2 m')
  assert.equal(scaleBarLabel(2, ['metric', 'estimated-metric']), '≈ 2 m', 'the weakest scan decides')
  assert.equal(scaleBarLabel(0.5, ['estimated-metric']), '≈ 50 cm')
  assert.match(scaleBarNote(['estimated-metric']), /estimated/)
})

test('where a scan records no unit the bar says metres are likely and not confirmed', () => {
  assert.equal(scaleBarLabel(1, ['unrecorded']), '≈ 1 m · unit not confirmed')
  assert.equal(scaleBarLabel(5, ['metric', 'unrecorded']), '≈ 5 m · unit not confirmed')
  assert.equal(scaleBarLabel(5, ['no-scan']), '≈ 5 m · unit not confirmed')
  assert.equal(scaleBarLabel(0.25, ['unrecorded']), '≈ 25 cm · unit not confirmed')
  assert.match(scaleBarNote(['unrecorded']), /does not record its unit/)
})

test('a scan known not to be in metres makes the bar say units, whatever else is on screen', () => {
  for (const scale of ['arbitrary', 'reconstruction', 'resized', 'edited'] as const satisfies readonly PointScale[]) {
    assert.equal(scaleBarLabel(2, [scale]), '2 units', scale)
    assert.equal(scaleBarLabel(2, ['metric', scale]), '2 units', `${scale} beside a metric scan`)
    assert.equal(scaleBarLabel(2, ['unrecorded', scale]), '2 units', `${scale} beside an unrecorded one`)
    assert.notEqual(scaleBarNote([scale]), '', scale)
  }
  assert.equal(scaleBarLabel(1, ['arbitrary']), '1 unit')
  assert.equal(scaleBarLabel(0.25, ['arbitrary']), '0.25 units')
})

test('with no scan on screen nothing confirms a unit, and the bar says so', () => {
  assert.equal(scaleBarLabel(1, []), '≈ 1 m · unit not confirmed')
  assert.match(scaleBarNote([]), /no scan is on screen/)
})

test('a bar of a length that is a product of floats is spelled as a round one', () => {
  assert.equal(scaleBarLabel(5 * 0.1, ['metric']), '50 cm')
  assert.equal(scaleBarLabel(3 * 0.1 + 0.7, ['metric']), '1 m')
  assert.equal(scaleBarLabel(2 * 0.01, ['arbitrary']), '0.02 units')
})

// ── The Room map has a scale bar too ─────────────────────────────────────────

/** The label under the Room map's scale bar, for a map of scans that record these scales (`undefined`: none recorded). */
function mapBarLabel(scales: Array<PointScale | undefined>): string {
  const data = { planes: [], objects: [], estimatedFloor: null, floorY: null }
  const map = buildSchematicMap(scales.map((scale, i) => ({ scanId: `scan-${i}`, name: `Scan ${i}`, data, ...(scale ? { scale } : {}) })))
  const svg = schematicMapSvg(map, { widthPx: 300, heightPx: 200, centerU: 0, centerV: 0, metersPerPx: 0.02 })
  const label = svg.match(/<g class="map-scale">.*?<text[^>]*>([^<]*)<\/text>/s)
  assert.ok(label, 'the map draws a scale bar')
  return label[1]!
}

test('the Room map\'s scale bar says metres for scans that record metres, and what is known for the rest', () => {
  // 0.02 m a pixel: the bar is the 1 m that fits in 96 px.
  assert.equal(mapBarLabel(['metric']), '1 m')
  assert.equal(mapBarLabel(['metric', 'metric']), '1 m')
  assert.equal(mapBarLabel(['estimated-metric']), '≈ 1 m')
  assert.equal(mapBarLabel([undefined]), '≈ 1 m · unit not confirmed', 'a scan that records no unit')
  assert.equal(mapBarLabel(['unrecorded']), '≈ 1 m · unit not confirmed')
  assert.equal(mapBarLabel(['arbitrary']), '1 unit')
  assert.equal(mapBarLabel(['metric', 'resized']), '1 unit')
})

test('source shape: the bar reads the scans on screen, and the page does not start by claiming a metre', () => {
  const viewer = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  assert.match(viewer, /scaleLabel\.textContent = scaleBarLabel\(meters, scales\)/)
  assert.match(viewer, /scansOnScreen\(\)\.map\(\(loaded\) => classifyPointScale\(/)
  assert.match(viewer, /data: scanMapData\(loaded\.root\),\n +scale: classifyPointScale\(/, 'and so does the Room map')
  const html = readFileSync(new URL('../../../viewer.html', import.meta.url), 'utf8')
  assert.doesNotMatch(html, /<span id="scale-label">[^<]*\b1 m\b/)
})
