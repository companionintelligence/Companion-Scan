/**
 * The phone's history map (G28, G31): each scan from GET /scan-locations is drawn with an arrow along its heading, solid for a
 * heading from its placement in a world (true north, as corrected on the map), hollow for the phone's compass at capture, and a
 * dot when there is no heading. The map is drawn from true north, so a magnetic heading is turned by the declination at the
 * scan's place on the day it was captured (placeholder places only). The popup begins as it always did (the address, else the
 * file name), and under that gives the scan's name and the heading with its north and where it is from, all as text.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-geo-map-scan-markers.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { arrowTurnDeg, headingLine, popupFirstLine, scanLocationMarker, type ScanLocationEntry } from '../../../src/geo/scan-location-marker.ts'
import { declinationDeg } from '../../../src/world/declination.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

const PLACED: ScanLocationEntry = {
  filename: '1700000000_kitchen.glb', lat: 51.5007, lng: -0.1246, bearing: 75.04, bearingReference: 'true', source: 'world',
  placedBy: 'earth-anchor', address: '12 Example Road', scanName: 'Kitchen, east wall',
}

test('a scan placed in a world: a solid arrow turned to its true heading, and a popup that says true and where it is from', () => {
  const look = scanLocationMarker(PLACED)
  assert.match(look.html, /<g transform="rotate\(75 11 11\)">/)
  assert.doesNotMatch(look.html, /style=/, 'the page\'s styles are app.css\'s')
  assert.match(look.html, /fill="#ef7070"/, 'solid')
  assert.equal(look.size, 22)
  // The popup's first line is the address, as it always was; the name and the heading go under it.
  assert.equal(popupFirstLine(PLACED), '12 Example Road')
  assert.deepEqual(look.lines, ['Kitchen, east wall', 'Faces 75° true, as placed on the map'])
  assert.equal(look.title, 'Kitchen, east wall. Faces 75° true, as placed on the map')
  // A name that is the first line already is not said twice.
  assert.deepEqual(scanLocationMarker({ ...PLACED, scanName: '12 Example Road' }).lines, ['Faces 75° true, as placed on the map'])
  assert.equal(headingLine({ ...PLACED, placedBy: 'georeference', bearing: 359.7 }), 'Faces 0° true, from the Place\'s location')
})

/** The day the placeholder captures below were made: one WMM2025 covers. */
const CAPTURED = '2026-12-06T12:00:00.000Z'
/** The declination at a place on a day, east positive, as the model gives it. */
const declinationAt = (lat: number, lng: number, iso: string) => declinationDeg(lat, lng, 0, new Date(iso)).declinationDeg!

test('a capture fix: a hollow arrow along the phone\'s compass, labelled magnetic, or true when the sidecar said so', () => {
  const capture: ScanLocationEntry = {
    filename: 'b.glb', lat: 51.5, lng: -0.12, bearing: 77, bearingReference: 'magnetic', source: 'capture', address: null, capturedAt: CAPTURED,
  }
  const look = scanLocationMarker(capture)
  // Drawn from true north, as the map is: the magnetic 77 plus the declination there that day (the next test checks the sum).
  assert.match(look.html, new RegExp(`rotate\\(${Number((77 + declinationAt(51.5, -0.12, CAPTURED)).toFixed(1))} 11 11\\)`))
  assert.doesNotMatch(look.html, /fill="#ef7070"/, 'hollow')
  assert.equal(popupFirstLine(capture), 'b.glb', 'no address: the file name, as before')
  assert.deepEqual(look.lines, ['Compass when captured: 77° magnetic'], 'the popup gives the heading as the phone read it, with its north')
  // A server from before G28 sends neither field: its bearing is the phone's compass, which is magnetic.
  assert.equal(headingLine({ filename: 'c.glb', lat: 1, lng: 1, bearing: 10, address: 'Somewhere' }), 'Compass when captured: 10° magnetic')
  assert.equal(headingLine({ ...capture, bearingReference: 'true' }), 'Compass when captured: 77° true')
})

test('the map\'s north is true north: a magnetic heading is turned by the declination at the scan\'s place on the day it was captured, a true one is drawn as it is', () => {
  // A placeholder place the repo's tests use, where magnetic north lies about 15 degrees east of true north.
  const at = { lat: 47.6062, lng: -122.3321 }
  const declination = declinationAt(at.lat, at.lng, CAPTURED)
  assert.ok(declination > 14 && declination < 16, `the model's declination there: ${declination}`)
  const magnetic: ScanLocationEntry = { filename: 'm.glb', ...at, bearing: 77, bearingReference: 'magnetic', source: 'capture', address: null, capturedAt: CAPTURED }
  assert.ok(Math.abs(arrowTurnDeg(magnetic)! - (77 + declination)) < 1e-9, 'true = magnetic + declination, east positive')
  assert.match(scanLocationMarker(magnetic).html, /transform="rotate\(91\.9 11 11\)"/)
  // The same number from true north is not turned, whatever the place.
  assert.equal(arrowTurnDeg({ ...magnetic, bearingReference: 'true' }), 77)
  assert.match(scanLocationMarker({ ...magnetic, bearingReference: 'true' }).html, /transform="rotate\(77 11 11\)"/)
  assert.ok(Math.abs(arrowTurnDeg({ ...PLACED, ...at })! - 75.04) < 1e-9, 'a heading from a world row is from true north')
  assert.ok(Math.abs(arrowTurnDeg({ ...magnetic, bearing: 350 })! - (350 + declination - 360)) < 1e-9, 'folded into [0, 360)')

  // The day is the capture's: the declination drifts, and a scan from another year is turned by that year's.
  const earlier = { ...magnetic, capturedAt: '2025-02-01T00:00:00.000Z' }
  assert.ok(Math.abs(arrowTurnDeg(earlier)! - (77 + declinationAt(at.lat, at.lng, '2025-02-01T00:00:00.000Z'))) < 1e-9)
  assert.notEqual(arrowTurnDeg(earlier), arrowTurnDeg(magnetic))
  // With no capture time it is the day the map is drawn.
  const undated = { ...magnetic, capturedAt: null }
  assert.ok(Math.abs(arrowTurnDeg(undated, new Date(CAPTURED))! - (77 + declination)) < 1e-9)
  assert.ok(Math.abs(arrowTurnDeg({ ...magnetic, capturedAt: 'not a date' }, new Date(CAPTURED))! - (77 + declination)) < 1e-9)

  // Where the model has no declination the arrow is not drawn: the dot, and the popup still says the heading and its north.
  const expired = { ...magnetic, capturedAt: '2030-01-02T00:00:00.000Z' }
  assert.equal(arrowTurnDeg(expired), null)
  const dot = scanLocationMarker(expired)
  assert.equal(dot.size, 8)
  assert.match(dot.html, /class="scan-geo-marker-scan"/)
  assert.deepEqual(dot.lines, ['Compass when captured: 77° magnetic'])
  assert.equal(arrowTurnDeg({ ...magnetic, lat: 0, lng: 0 }), null, 'a place that is no place')
  // A true heading needs no declination, so it is drawn on any day.
  assert.equal(arrowTurnDeg({ ...expired, bearingReference: 'true' }), 77)
})

test('no heading: the dot the map always drew, and no heading line', () => {
  const look = scanLocationMarker({ filename: 'd.glb', lat: 1, lng: 2, bearing: null, address: 'Somewhere', scanName: null })
  assert.equal(look.size, 8)
  assert.match(look.html, /class="scan-geo-marker-scan"/)
  assert.equal(popupFirstLine({ filename: 'd.glb', address: 'Somewhere' }), 'Somewhere')
  assert.deepEqual(look.lines, [], 'nothing under the first line: no name and no heading')
  assert.equal(headingLine({ filename: 'e.glb', lat: 1, lng: 2, bearing: Number.NaN, address: null }), null)
})

test('the markup holds no text of the scan: a name is only ever text', () => {
  const look = scanLocationMarker({ ...PLACED, scanName: '<img src=x onerror=alert(1)>', address: '<b>bold</b>' })
  assert.doesNotMatch(look.html, /img|onerror|bold/)
  assert.equal(look.lines[0], '<img src=x onerror=alert(1)>')
})

test('the phone map draws every entry with the marker and puts its lines in text nodes, under the first line it always had', () => {
  const main = readFileSync(join(ROOT, 'src/main.ts'), 'utf8')
  const drawer = main.slice(main.indexOf("void fetch(apiUrl('/scan-locations')"), main.indexOf('}).catch(() => {/* server may be off */})'))
  assert.match(drawer, /const look = scanLocationMarker\(loc\)/)
  assert.match(drawer, /L\.marker\(\[loc\.lat, loc\.lng\], \{ icon: scanIcon, title: look\.title \}\)/)
  // The first line is popupFirstLine's (address, else file name), written before the marker's lines, so none is said twice.
  const first = drawer.indexOf('popupText.textContent = loc.address ?? loc.filename')
  const rest = drawer.indexOf('el.textContent = line')
  assert.ok(first > 0 && rest > first, 'the first line, then the lines under it')
  assert.doesNotMatch(drawer, /innerHTML/)
})
