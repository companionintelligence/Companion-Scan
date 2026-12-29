/**
 * The Place location and heading panel's logic (src/viewer/georeference-form.ts): what a person's numbers become, what the record claims
 * about them, and the words that say so. The DOM half is src/viewer/georeference-panel.ts, which tests/mock-georef-hud.spec.ts runs in a
 * browser; every decision and sentence is here, where it can be reached without one.
 *
 * What is pinned:
 *
 *  - numbers: what is a number (a comma decimal, a unicode minus), and that a field that is empty or not a number is said to be, not
 *    guessed;
 *  - the confirmed and the approximate: Save makes a record with no `confirmedAt`, Confirm sets it, and a compass estimate is never
 *    a confirmed record by being an estimate or by filling the form;
 *  - the accuracy floors: typed numbers cannot claim better than a map click, a compass seed not better than a compass, and the form
 *    refuses under them in words before the server has to;
 *  - the source: `gps-compass` only for an unedited estimate, `typed` for anything the person changed, and the saved record's own
 *    source (with its declination and scans) for numbers saved again without a change: the buttons decide only confirmation;
 *  - the height: optional, never without its datum, a geoid one never without its model; the saved number is not relabelled to
 *    another datum or model, nor carried to another spot, unless typed again; a thousands comma is not guessed;
 *  - the frame: the record is made against the frame the Place holds (its id), and a record of an earlier frame says so;
 *  - the words never say verified, exact, accurate to or within, and a seed says approximate.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/georeference_form.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyEstimate,
  buildFromForm,
  claimText,
  CONFIRM_LABEL,
  CONFIRMED_MESSAGE,
  COMPASS_CAVEAT,
  EARLIER_FRAME_TEXT,
  editField,
  estimateText,
  type FormState,
  GEOID_MODEL_LABEL,
  HEADING_LABEL,
  HEIGHT_DATUM_LABEL,
  HEIGHT_DATUM_OPTIONS,
  HEIGHT_HELP,
  HEIGHT_LABEL,
  HEIGHT_LEFT_BEHIND_NOTE,
  HEIGHT_RELABELLED_NOTE,
  HEIGHT_REMOVED_NOTE,
  heightNote,
  isEarlierFrame,
  ORTHOMETRIC_NOTE,
  NO_ESTIMATE_LABEL,
  NO_LOCATION_TEXT,
  OLD_SCANS_TEXT,
  PANEL_HINT,
  PANEL_TITLE,
  parseNumber,
  REPLACES_CONFIRMED_TEXT,
  SAVE_APPROXIMATE_LABEL,
  SAVED_APPROXIMATE_MESSAGE,
  SAVED_APPROXIMATE_TEXT,
  savedStatusText,
  sourceOf,
  startingValues,
  TYPED_HEADING_ACCURACY_DEFAULT_DEG,
  useEstimateLabel,
  valuesFromRecord,
} from '../../../src/viewer/georeference-form.ts'
import type { GeoreferenceSeedReply } from '../../../src/world/georef-client.ts'
import { buildGeoreference } from '../../../src/world/georef.ts'
import type { Project, ProjectGeoreference } from '../../../src/world/types.ts'
import { readFileSync } from 'node:fs'

const NOW = new Date('2026-11-17T12:00:00.000Z')
const PROJECT = {
  spatialFrame: { version: 1, createdAt: '2026-11-16T08:00:00.000Z', method: 'two-point-ground', landmark: { x: 0, y: 0, z: 0 }, headingMarker: { x: 0, y: 0, z: 2 }, separationM: 2, toleranceM: 0.15, anchorBearingDeg: null, frameId: 'frame-a' },
} as unknown as Project

const SEED: GeoreferenceSeedReply = {
  bearing: { deg: 31.5, spreadDeg: 4.25, sigmaDeg: 15, scans: 3, lowConfidence: false },
  origin: { lat: 51.50071234, lng: -0.12461234, accuracyM: 10 },
  declination: { deg: 1.2, model: 'WMM2025', year: 2026.88 },
  considered: 5,
  used: 3,
}

function typed(extra: Partial<FormState['values']> = {}): FormState {
  return { values: { ...startingValues(), lat: '51.5007', lng: '-0.1246', heading: '30', ...extra }, seed: null }
}

test('what is a number: a comma decimal, a unicode minus and spaces are, text and half numbers are not', () => {
  assert.equal(parseNumber('51.5007'), 51.5007)
  assert.equal(parseNumber(' -0.1246 '), -0.1246)
  assert.equal(parseNumber('51,5007'), 51.5007, 'a comma as the decimal point')
  assert.equal(parseNumber('−0.1246'), -0.1246, 'a minus sign as a keyboard types it')
  assert.equal(parseNumber('.5'), 0.5)
  assert.equal(parseNumber('3.'), 3)
  assert.equal(parseNumber('1 000'), 1000)
  for (const bad of ['', '   ', 'abc', '51.5.7', '--3', '1e3', '1,234,5', '5 m', 'NaN', 'Infinity', '0x10', '+']) assert.equal(parseNumber(bad), null, JSON.stringify(bad))
})

test('typed numbers make a record that is approximate until Confirm, and the record says what it was made against', () => {
  const approximate = buildFromForm(typed(), PROJECT, NOW, false)
  assert.ok(approximate.ok)
  assert.equal(approximate.source, 'typed')
  assert.equal(approximate.georeference.confirmedAt, undefined, 'a save is not a confirmation')
  assert.equal(Object.hasOwn(approximate.georeference, 'confirmedAt'), false)
  assert.equal(approximate.georeference.source, 'typed')
  assert.deepEqual(approximate.georeference.origin, { lat: 51.5007, lng: -0.1246, altitudeM: null, accuracyM: 3.5 })
  assert.equal(approximate.georeference.heightDatum, 'unknown', 'a typed location has no height, and says so')
  assert.equal(approximate.georeference.bearingDeg, 30)
  assert.equal(approximate.georeference.bearingAccuracyDeg, TYPED_HEADING_ACCURACY_DEFAULT_DEG)
  assert.equal(approximate.georeference.anchorRef, 'frame-a', 'made against the frame the Place holds')
  assert.equal(approximate.georeference.registeredAt, '2026-11-17T12:00:00.000Z')

  const confirmed = buildFromForm(typed(), PROJECT, NOW, true)
  assert.ok(confirmed.ok)
  assert.equal(confirmed.georeference.confirmedAt, '2026-11-17T12:00:00.000Z')
  // Nothing else differs: confirming is saying so, not changing the numbers.
  assert.deepEqual({ ...confirmed.georeference, confirmedAt: undefined }, { ...approximate.georeference, confirmedAt: undefined })

  // A Place with no frame, or a frame with no id, binds to nothing.
  assert.equal((buildFromForm(typed(), null, NOW, false) as { georeference: ProjectGeoreference }).georeference.anchorRef, null)
  const legacyFrame = { spatialFrame: { ...PROJECT.spatialFrame, frameId: undefined } } as unknown as Project
  assert.equal((buildFromForm(typed(), legacyFrame, NOW, false) as { georeference: ProjectGeoreference }).georeference.anchorRef, null)
})

test('a field that is empty or not a number is said to be, in words, and nothing is guessed', () => {
  const empty = buildFromForm({ values: startingValues(), seed: null }, PROJECT, NOW, false)
  assert.ok(!empty.ok)
  assert.deepEqual(empty.reasons, ['Latitude is empty.', 'Longitude is empty.', 'Heading is empty.'])
  const wrong = buildFromForm(typed({ lat: 'north', heading: '', originAccuracyM: '3,5m' }), PROJECT, NOW, false)
  assert.ok(!wrong.ok)
  assert.ok(wrong.reasons.includes('Latitude is not a number.'))
  assert.ok(wrong.reasons.includes('Heading is empty.'))
  assert.ok(wrong.reasons.includes('Location accuracy is not a number.'))
  // Out of range.
  for (const [values, reason] of [
    [{ lat: '91' }, 'Latitude must be from -90 to 90.'],
    [{ lat: '-90' }, 'Latitude must be from -90 to 90.'],
    [{ lng: '181' }, 'Longitude must be from -180 to 180.'],
    [{ heading: '400' }, 'Heading must be from -360 to 360 degrees.'],
  ] as const) {
    const bad = buildFromForm(typed(values), PROJECT, NOW, false)
    assert.ok(!bad.ok)
    assert.ok(bad.reasons.includes(reason), `${JSON.stringify(values)}: ${bad.ok ? '' : bad.reasons.join(' | ')}`)
  }
  // The heading is folded into [0, 360): -10 is 350, and 360 is 0.
  assert.equal((buildFromForm(typed({ heading: '-10' }), PROJECT, NOW, false) as { georeference: ProjectGeoreference }).georeference.bearingDeg, 350)
  assert.equal((buildFromForm(typed({ heading: '360' }), PROJECT, NOW, false) as { georeference: ProjectGeoreference }).georeference.bearingDeg, 0)
  // The antimeridian, the equator and the prime meridian are places.
  assert.ok(buildFromForm(typed({ lat: '-16.5', lng: '180' }), PROJECT, NOW, false).ok)
  assert.ok(buildFromForm(typed({ lat: '0', lng: '36.8' }), PROJECT, NOW, false).ok)
  // And (0, 0) is how a missing location is written, so the server's own rule refuses it here too.
  const nowhere = buildFromForm(typed({ lat: '0', lng: '0' }), PROJECT, NOW, false)
  assert.ok(!nowhere.ok)
  assert.ok(nowhere.reasons.some((r) => r.includes('latitude 0 and longitude 0')))
})

test('typed numbers cannot claim better than a map click, in words, and at the edge they can', () => {
  const atFloor = buildFromForm(typed({ originAccuracyM: '3.5', headingAccuracyDeg: '1' }), PROJECT, NOW, false)
  assert.ok(atFloor.ok)
  const tighterLocation = buildFromForm(typed({ originAccuracyM: '3.4' }), PROJECT, NOW, false)
  assert.ok(!tighterLocation.ok)
  assert.deepEqual(tighterLocation.reasons, ['Location accuracy cannot be better than 3.5 m: a map click is no better than that.'])
  const tighterHeading = buildFromForm(typed({ headingAccuracyDeg: '0.5' }), PROJECT, NOW, false)
  assert.ok(!tighterHeading.ok)
  assert.deepEqual(tighterHeading.reasons, ['Heading accuracy cannot be better than 1 degrees: a long building edge gives about that.'])
  // A claim of any size above it is fine, and a larger number is simply a less sure one.
  assert.ok(buildFromForm(typed({ originAccuracyM: '40', headingAccuracyDeg: '90' }), PROJECT, NOW, false).ok)
  assert.ok(!buildFromForm(typed({ originAccuracyM: '0' }), PROJECT, NOW, false).ok)
})

test('the compass estimate fills the form and changes nothing else: it is a seed, approximate, and never confirmed by being one', () => {
  const filled = applyEstimate(startingValues(), SEED)!
  assert.equal(filled.values.heading, '31.5')
  assert.equal(filled.values.headingAccuracyDeg, '15')
  assert.equal(filled.values.lat, '51.50071234')
  assert.equal(filled.values.lng, '-0.12461234')
  assert.equal(filled.values.originAccuracyM, '10')
  assert.equal(sourceOf(filled), 'gps-compass')

  const approximate = buildFromForm(filled, PROJECT, NOW, false)
  assert.ok(approximate.ok)
  assert.equal(approximate.georeference.source, 'gps-compass')
  assert.equal(approximate.georeference.confirmedAt, undefined, 'an estimate is not confirmed by being one')
  assert.deepEqual(approximate.georeference.declination, { deg: 1.2, model: 'WMM2025', year: 2026.88 }, 'the declination the scans were corrected by is kept')
  assert.deepEqual(approximate.georeference.seed, { scans: 3, spreadDeg: 4.25, lowConfidence: false, fromSeed: true }, 'and what it rests on, for audit')
  // Only a person pressing Confirm confirms it.
  const confirmed = buildFromForm(filled, PROJECT, NOW, true)
  assert.ok(confirmed.ok)
  assert.equal(confirmed.georeference.confirmedAt, '2026-11-17T12:00:00.000Z')

  // A seed cannot claim better than a compass: 10 m and 15 degrees at the best.
  const tight = buildFromForm({ ...filled, values: { ...filled.values, headingAccuracyDeg: '14' } }, PROJECT, NOW, false)
  assert.ok(!tight.ok)
  assert.deepEqual(tight.reasons, ['Heading accuracy cannot be better than 15 degrees.'])
  const loose = buildFromForm({ ...filled, values: { ...filled.values, originAccuracyM: '9' } }, PROJECT, NOW, false)
  assert.ok(!loose.ok)
  assert.deepEqual(loose.reasons, ['Location accuracy cannot be better than 10 m.'])

  // An estimate with no bearing fills nothing, and one with no landmark fills the heading and leaves the location to the person.
  assert.equal(applyEstimate(startingValues(), { ...SEED, bearing: null }), null)
  const headingOnly = applyEstimate({ ...startingValues(), lat: '51.5', lng: '-0.12' }, { ...SEED, origin: null })!
  assert.equal(headingOnly.values.lat, '51.5')
  assert.equal(headingOnly.values.lng, '-0.12')
  assert.equal(headingOnly.values.heading, '31.5')
  assert.equal(sourceOf(headingOnly), 'typed', 'a heading from the compass and a location from the person is the person\'s record')
})

test('an estimate the person edits is their numbers: typed, claiming what typed numbers can', () => {
  const filled = applyEstimate(startingValues(), SEED)!
  for (const field of ['lat', 'lng', 'heading'] as const) {
    const edited: FormState = { ...filled, values: { ...filled.values, [field]: '12.3' } }
    assert.equal(sourceOf(edited), 'typed', field)
  }
  // Editing an accuracy does not change where the numbers came from.
  assert.equal(sourceOf({ ...filled, values: { ...filled.values, originAccuracyM: '50' } }), 'gps-compass')
  // An edited estimate may then claim what typed numbers can, and no more: 3.5 m, but its own 15 degrees stays as the person left it.
  const edited: FormState = { ...filled, values: { ...filled.values, lat: '51.5008', originAccuracyM: '3.5' } }
  const built = buildFromForm(edited, PROJECT, NOW, false)
  assert.ok(built.ok)
  assert.equal(built.georeference.source, 'typed')
  assert.equal(Object.hasOwn(built.georeference, 'declination'), false, 'it is not a compass seed any more, so it carries no declination of one')
  assert.equal(built.georeference.seed?.['fromSeed'], false, 'but the estimate it began as is recorded')
})

test('saving again keeps what the saved record knew: a seed confirmed unedited stays a seed, a map click stays one, and a height stays with its spot', () => {
  // A compass seed saved as approximate, from the estimate.
  const first = buildFromForm(applyEstimate(startingValues(), SEED)!, PROJECT, NOW, false)
  assert.ok(first.ok)
  const saved: ProjectGeoreference = first.georeference
  assert.equal(saved.source, 'gps-compass')
  assert.equal(saved.confirmedAt, undefined)

  // Opened again the form holds its numbers and no estimate, and Confirm confirms a seed: still from the compass, with the accuracy it claimed.
  const reopened: FormState = { values: valuesFromRecord(saved), seed: null }
  const holding = { ...PROJECT, georeference: saved } as Project
  const later = new Date('2026-11-18T09:00:00.000Z')
  const confirm = buildFromForm(reopened, holding, later, true)
  assert.ok(confirm.ok)
  assert.equal(confirm.source, 'gps-compass')
  assert.equal(confirm.georeference.source, 'gps-compass')
  assert.equal(confirm.georeference.confirmedAt, later.toISOString())
  assert.deepEqual(confirm.georeference.declination, saved.declination)
  assert.deepEqual(confirm.georeference.seed, saved.seed)
  assert.equal(confirm.georeference.bearingAccuracyDeg, saved.bearingAccuracyDeg, 'confirming does not improve the claim')
  assert.equal(confirm.georeference.origin.accuracyM, saved.origin.accuracyM)

  // A number the person changed is theirs: typed, with no seed provenance.
  const edited = buildFromForm({ values: { ...reopened.values, heading: '33' }, seed: null }, holding, later, true)
  assert.ok(edited.ok)
  assert.equal(edited.georeference.source, 'typed')
  assert.equal(Object.hasOwn(edited.georeference, 'declination'), false)
  assert.equal(Object.hasOwn(edited.georeference, 'seed'), false)

  // A fresh estimate is its own record: none of the saved one's provenance rides along.
  const fresh: GeoreferenceSeedReply = { ...SEED, bearing: { ...SEED.bearing!, deg: 77 }, declination: { deg: -2.5, model: 'WMM2025', year: 2026.99 } }
  const replaced = buildFromForm(applyEstimate(reopened.values, fresh)!, holding, later, false)
  assert.ok(replaced.ok)
  assert.deepEqual(replaced.georeference.declination, fresh.declination)
  assert.equal(replaced.georeference.bearingDeg, 77)

  // A record from the map keeps being one when saved as it stands, and the button alone decides whether it is confirmed.
  const plain: ProjectGeoreference = { ...saved }
  delete plain.declination
  delete plain.seed
  const clicked: ProjectGeoreference = { ...plain, source: 'map-click', origin: { ...saved.origin, accuracyM: 4, altitudeM: 41.25 }, heightDatum: 'ellipsoid', bearingAccuracyDeg: 2, confirmedAt: '2026-11-17T10:05:00.000Z' }
  const onTheMap = { ...PROJECT, georeference: clicked } as Project
  const demoted = buildFromForm({ values: valuesFromRecord(clicked), seed: null }, onTheMap, later, false)
  assert.ok(demoted.ok)
  assert.equal(demoted.georeference.source, 'map-click', 'saving a map click as approximate does not make it a typed number')
  assert.equal(demoted.georeference.confirmedAt, undefined, 'and the button said approximate')
  assert.equal(Object.hasOwn(demoted.georeference, 'declination'), false)
  assert.equal(Object.hasOwn(demoted.georeference, 'seed'), false)
  // A height the record holds stays while the spot does, and goes when the person moves the spot.
  assert.equal(demoted.georeference.origin.altitudeM, 41.25)
  assert.equal(demoted.georeference.heightDatum, 'ellipsoid')
  const moved = buildFromForm({ values: { ...valuesFromRecord(clicked), lat: '51.6' }, seed: null }, onTheMap, later, true)
  assert.ok(moved.ok)
  assert.equal(moved.georeference.source, 'typed', 'a changed number is the person\'s')
  assert.equal(moved.georeference.origin.altitudeM, null)
  assert.equal(moved.georeference.heightDatum, 'unknown')
  // And a Place with no record has nothing to keep: what is saved is what the fields hold, the height included.
  const none = buildFromForm({ values: valuesFromRecord(clicked), seed: null }, PROJECT, later, true)
  assert.ok(none.ok)
  assert.equal(none.georeference.source, 'typed')
  assert.equal(none.georeference.origin.altitudeM, 41.25)
  assert.equal(none.georeference.heightDatum, 'ellipsoid')
})

test('saving the record a Place holds as it stands sends that record back, its times included, so the server can say it is already saved', () => {
  const first = buildFromForm(typed(), PROJECT, NOW, false)
  assert.ok(first.ok)
  const saved = first.georeference
  const holding = { ...PROJECT, georeference: saved } as Project
  const later = new Date('2026-11-18T09:00:00.000Z')
  const again = buildFromForm({ values: valuesFromRecord(saved), seed: null }, holding, later, false)
  assert.ok(again.ok)
  assert.deepEqual(again.georeference, saved, 'the same record, saved at the same time')

  // Confirm is a change: the record is confirmed now. So is a number the person changed.
  const confirmed = buildFromForm({ values: valuesFromRecord(saved), seed: null }, holding, later, true)
  assert.ok(confirmed.ok)
  assert.equal(confirmed.georeference.registeredAt, later.toISOString())
  assert.equal(confirmed.georeference.confirmedAt, later.toISOString())
  const turned = buildFromForm({ values: { ...valuesFromRecord(saved), heading: '31' }, seed: null }, holding, later, false)
  assert.ok(turned.ok)
  assert.equal(turned.georeference.registeredAt, later.toISOString())

  // A confirmed record confirmed again is the same record. Saved as approximate it is not.
  const holdingConfirmed = { ...PROJECT, georeference: confirmed.georeference } as Project
  const reconfirmed = buildFromForm({ values: valuesFromRecord(confirmed.georeference), seed: null }, holdingConfirmed, new Date('2026-11-19T09:00:00.000Z'), true)
  assert.ok(reconfirmed.ok)
  assert.deepEqual(reconfirmed.georeference, confirmed.georeference)
  const demoted = buildFromForm({ values: valuesFromRecord(confirmed.georeference), seed: null }, holdingConfirmed, new Date('2026-11-19T09:00:00.000Z'), false)
  assert.ok(demoted.ok)
  assert.equal(demoted.georeference.confirmedAt, undefined)
})

test('a record Place on map saved, to the last digit, saved again in the form as it stands is the record the Place holds', () => {
  const held = buildGeoreference({
    lat: 51.50071234567891, lng: -0.12461234567891, altitudeM: null, orthometricHeight: null,
    originAccuracyM: 12.3456, bearingDeg: 192.34567889999994, bearingAccuracyDeg: 5.4321,
    source: 'map-click', anchorRef: 'frame-a', now: NOW, confirmed: false,
  })
  const holding = { ...PROJECT, georeference: held } as Project
  const again = buildFromForm({ values: valuesFromRecord(held), seed: null }, holding, new Date('2026-11-18T09:00:00.000Z'), false)
  assert.ok(again.ok)
  assert.deepEqual(again.georeference, held, 'neither the rounded numbers the fields show nor a new time')

  // A field the person changed is theirs, as typed; the others stay the saved numbers.
  const turned = buildFromForm({ values: { ...valuesFromRecord(held), heading: '31' }, seed: null }, holding, new Date('2026-11-18T09:00:00.000Z'), false)
  assert.ok(turned.ok)
  assert.equal(turned.georeference.bearingDeg, 31)
  assert.equal(turned.georeference.origin.lat, held.origin.lat)
  assert.equal(turned.georeference.origin.accuracyM, held.origin.accuracyM)
})

test('held times this client refuses do not stop a save: a confirmedAt ahead of this clock gives a record of now', () => {
  const first = buildFromForm(typed(), PROJECT, NOW, true)
  assert.ok(first.ok)
  // Confirmed on a device whose clock ran ten minutes ahead of this one.
  const ahead = new Date(NOW.getTime() + 10 * 60_000).toISOString()
  const held = { ...first.georeference, registeredAt: ahead, confirmedAt: ahead }
  const again = buildFromForm({ values: valuesFromRecord(held), seed: null }, { ...PROJECT, georeference: held } as Project, NOW, true)
  assert.ok(again.ok, 'not "georeference.confirmedAt is in the future"')
  assert.equal(again.georeference.confirmedAt, NOW.toISOString())

  const spoiled = { ...first.georeference } as Partial<ProjectGeoreference>
  delete spoiled.registeredAt
  delete spoiled.confirmedAt
  const repaired = buildFromForm({ values: valuesFromRecord(spoiled as ProjectGeoreference), seed: null }, { ...PROJECT, georeference: spoiled } as Project, NOW, false)
  assert.ok(repaired.ok, 'a held record with no time is saved again with one')
  assert.equal(repaired.georeference.registeredAt, NOW.toISOString())
})

test('the form starts from the record a Place holds, or from the accuracies typed numbers may claim', () => {
  const start = startingValues()
  assert.deepEqual(start, { lat: '', lng: '', heading: '', originAccuracyM: '3.5', headingAccuracyDeg: '5', height: '', heightDatum: '', geoidModel: '' })
  const record: ProjectGeoreference = {
    origin: { lat: 51.500712345, lng: -0.12461, altitudeM: null, accuracyM: 3.5 },
    heightDatum: 'unknown',
    bearingDeg: 30.25,
    bearingAccuracyDeg: 1.5,
    convention: 2,
    datum: 'WGS84',
    source: 'map-click',
    registeredAt: '2026-11-17T10:00:00.000Z',
    confirmedAt: '2026-11-17T10:00:00.000Z',
    anchorRef: null,
  }
  assert.deepEqual(valuesFromRecord(record), { lat: '51.500712345', lng: '-0.12461', heading: '30.25', originAccuracyM: '3.5', headingAccuracyDeg: '1.5', height: '', heightDatum: '', geoidModel: '' })
  assert.deepEqual(valuesFromRecord(null), { lat: '', lng: '', heading: '', originAccuracyM: '', headingAccuracyDeg: '', height: '', heightDatum: '', geoidModel: '' })
  // The record the form shows comes back out of it unchanged.
  const roundTrip = buildFromForm({ values: valuesFromRecord(record), seed: null }, null, NOW, true)
  assert.ok(roundTrip.ok)
  assert.deepEqual(roundTrip.georeference.origin, record.origin)
  assert.equal(roundTrip.georeference.bearingDeg, 30.25)
})

test('the words: what a saved record says about itself, what the form is about to claim, and what the estimate rests on', () => {
  assert.equal(savedStatusText(null), NO_LOCATION_TEXT)
  assert.equal(savedStatusText(undefined), NO_LOCATION_TEXT)
  const base = { origin: { lat: 1, lng: 2, altitudeM: null, accuracyM: 3.5 }, heightDatum: 'unknown', bearingDeg: 1, bearingAccuracyDeg: 1, convention: 2, datum: 'WGS84', source: 'map-click', registeredAt: '2026-11-17T10:00:00.000Z', anchorRef: null } as ProjectGeoreference
  assert.equal(savedStatusText(base), SAVED_APPROXIMATE_TEXT)
  assert.equal(savedStatusText({ ...base, confirmedAt: '2026-11-17T10:05:00.000Z' }), 'Saved and confirmed 2026-11-17 10:05 UTC.')
  assert.equal(savedStatusText({ ...base, confirmedAt: 'not a time' }), 'Saved and confirmed.')

  assert.equal(claimText(typed()), 'Location approximate to about 3.5 m · heading about 5 degrees')
  assert.equal(claimText(typed({ originAccuracyM: '25', headingAccuracyDeg: '12' })), 'Location approximate to about 25 m · heading about 12 degrees')
  assert.equal(claimText(typed({ originAccuracyM: '', headingAccuracyDeg: 'x' })), 'Location accuracy not set · heading accuracy not set')

  assert.equal(useEstimateLabel(1), 'Use compass estimate from 1 scan')
  assert.equal(useEstimateLabel(3), 'Use compass estimate from 3 scans')
  assert.deepEqual(estimateText(null), [])
  assert.deepEqual(estimateText({ ...SEED, bearing: null }), [])
  assert.deepEqual(estimateText(SEED), [COMPASS_CAVEAT, '3 scans agree to about 4 degrees.'])
  const rough = estimateText({ ...SEED, bearing: { ...SEED.bearing!, scans: 2, lowConfidence: true, spreadDeg: 41 }, origin: null })
  assert.deepEqual(rough, [COMPASS_CAVEAT, 'Only 2 scans, or readings that disagree by about 41 degrees: a rough guess.', 'No scan recorded where the camera was at its GPS fix, so type the location.'])
  assert.match(estimateText({ ...SEED, bearing: { ...SEED.bearing!, scans: 1, lowConfidence: true } })[1]!, /^Only 1 scan,/)
})

test('a record made for an earlier frame of the Place says so, and one that says nothing about it does not', () => {
  const georeference = (anchorRef: string | null) => ({ georeference: { anchorRef } as ProjectGeoreference, spatialFrame: PROJECT.spatialFrame })
  assert.equal(isEarlierFrame(georeference('frame-b')), true)
  assert.equal(isEarlierFrame(georeference('frame-a')), false)
  assert.equal(isEarlierFrame(georeference(null)), false)
  assert.equal(isEarlierFrame(null), false)
  assert.match(EARLIER_FRAME_TEXT, /earlier alignment/)
})

test('every word is plain, and none claims more than was measured', () => {
  const words = [
    PANEL_TITLE, PANEL_HINT, HEADING_LABEL, SAVE_APPROXIMATE_LABEL, CONFIRM_LABEL, NO_ESTIMATE_LABEL, NO_LOCATION_TEXT, SAVED_APPROXIMATE_TEXT,
    EARLIER_FRAME_TEXT, COMPASS_CAVEAT, REPLACES_CONFIRMED_TEXT, OLD_SCANS_TEXT, SAVED_APPROXIMATE_MESSAGE, CONFIRMED_MESSAGE, useEstimateLabel(3), claimText(typed()),
    HEIGHT_LABEL, HEIGHT_HELP, HEIGHT_DATUM_LABEL, ...HEIGHT_DATUM_OPTIONS.map((option) => option.label), GEOID_MODEL_LABEL, ORTHOMETRIC_NOTE, HEIGHT_LEFT_BEHIND_NOTE, HEIGHT_RELABELLED_NOTE, HEIGHT_REMOVED_NOTE,
    ...estimateText(SEED),
  ]
  for (const text of words) {
    assert.doesNotMatch(text, /verified|exact|precise|within|guarantee|accurate to|certain/i, text)
    assert.doesNotMatch(text, /!/, text)
  }
  // A seed is approximate in its own caveat, and an unconfirmed record says it is not confirmed.
  assert.match(COMPASS_CAVEAT, /^Approximate\./)
  assert.match(SAVED_APPROXIMATE_TEXT, /approximate, not confirmed/)
  assert.match(REPLACES_CONFIRMED_TEXT, /confirmed location with an estimate/)
  assert.match(OLD_SCANS_TEXT, /grid/)
  // A save does not say every scan was placed: the ones a person moved by hand stay where they are.
  assert.match(SAVED_APPROXIMATE_MESSAGE, /^Saved as approximate\./)
  assert.match(CONFIRMED_MESSAGE, /^Confirmed\./)
  for (const message of [SAVED_APPROXIMATE_MESSAGE, CONFIRMED_MESSAGE]) assert.match(message, /not moved by hand/, message)
})

test('lowering only the accuracy of a saved compass seed does not make it a typed number that claims what a map click can', () => {
  // A fresh estimate in the form: lowering only the accuracy is refused (it is the compass's number, and the floor is the compass's).
  const fresh = applyEstimate(startingValues(), SEED)!
  const refused = buildFromForm({ ...fresh, values: { ...fresh.values, originAccuracyM: '3.5', headingAccuracyDeg: '2' } }, PROJECT, NOW, true)
  assert.equal(refused.ok, false)

  // The seed saved as approximate, and the panel opened again (the form no longer holds the estimate it came from): the same edit.
  const saved = buildFromForm(fresh, PROJECT, NOW, false)
  assert.ok(saved.ok)
  const project = { ...PROJECT, georeference: saved.georeference } as Project
  const reopened: FormState = { values: valuesFromRecord(saved.georeference), seed: null }
  const again = buildFromForm({ ...reopened, values: { ...reopened.values, originAccuracyM: '3.5', headingAccuracyDeg: '2' } }, project, NOW, true)
  assert.equal(again.ok, false, 'the numbers are still the compass\'s, and a record of them claims what a compass can')
  assert.ok(!again.ok && again.reasons.some((reason) => /Location accuracy cannot be better than 10 m/.test(reason)), JSON.stringify(again))
  assert.ok(!again.ok && again.reasons.some((reason) => /Heading accuracy cannot be better than 15 degrees/.test(reason)), JSON.stringify(again))

  // Claiming less, which is always allowed, keeps it a compass seed with what it rested on.
  const more = buildFromForm({ ...reopened, values: { ...reopened.values, originAccuracyM: '40', headingAccuracyDeg: '30' } }, project, NOW, true)
  assert.ok(more.ok)
  assert.equal(more.georeference.source, 'gps-compass')
  assert.deepEqual(more.georeference.declination, saved.georeference.declination)
  assert.deepEqual(more.georeference.seed, saved.georeference.seed)
  assert.equal(more.georeference.origin.accuracyM, 40)
  assert.equal(more.georeference.bearingAccuracyDeg, 30)

  // Changing the heading is the person's own number, and claims what typed numbers can: that is the one way to a better claim.
  const theirs = buildFromForm({ ...reopened, values: { ...reopened.values, heading: '31.6', originAccuracyM: '3.5', headingAccuracyDeg: '2' } }, project, NOW, true)
  assert.ok(theirs.ok)
  assert.equal(theirs.georeference.source, 'typed')
})

test('a saved map click keeps its own floor when only its accuracy is edited: 1 degree, not the compass\'s 15, and not less than its own', () => {
  const click = buildGeoreference({ lat: 51.5, lng: -0.12, originAccuracyM: 3.5, bearingDeg: 40, bearingAccuracyDeg: 1, source: 'map-click', anchorRef: 'frame-a', now: NOW, confirmed: true })
  const project = { ...PROJECT, georeference: click } as Project
  const values = valuesFromRecord(click)
  assert.equal(buildFromForm({ seed: null, values: { ...values, headingAccuracyDeg: '0.5' } }, project, NOW, true).ok, false)
  const kept = buildFromForm({ seed: null, values: { ...values, headingAccuracyDeg: '2' } }, project, NOW, true)
  assert.ok(kept.ok)
  assert.equal(kept.georeference.source, 'map-click')
  assert.equal(kept.georeference.bearingAccuracyDeg, 2)
})

// ─── Height ──────────────────────────────────────────────────────────────────

const built = (state: FormState, project: Project | null = PROJECT) => {
  const result = buildFromForm(state, project, NOW, false)
  assert.ok(result.ok, result.ok ? '' : result.reasons.join(' | '))
  return result.georeference
}
const refusedWith = (state: FormState, project: Project | null = PROJECT) => {
  const result = buildFromForm(state, project, NOW, false)
  assert.ok(!result.ok, 'the form should have refused')
  return result.reasons
}

test('a height is optional, and one that is given says what it is measured from: no datum is assumed', () => {
  // Empty height and no datum: a record with no height, as every record before the field was.
  const none = built(typed())
  assert.equal(none.origin.altitudeM, null)
  assert.equal(none.heightDatum, 'unknown')
  assert.equal(Object.hasOwn(none, 'orthometricHeight'), false)

  const ellipsoidal = built(typed({ height: '-27,4', heightDatum: 'ellipsoid' }))
  assert.equal(ellipsoidal.heightDatum, 'ellipsoid')
  assert.equal(ellipsoidal.origin.altitudeM, -27.4)
  assert.equal(Object.hasOwn(ellipsoidal, 'orthometricHeight'), false)

  const geoid = built(typed({ height: '18.2', heightDatum: 'orthometric', geoidModel: ' EGM2008 ' }))
  assert.equal(geoid.heightDatum, 'orthometric')
  assert.equal(geoid.origin.altitudeM, null, 'a geoid height is never written as an ellipsoidal one')
  assert.deepEqual(geoid.orthometricHeight, { heightM: 18.2, geoidModel: 'EGM2008' })

  // A geoid name left in the hidden field is not read for an ellipsoidal height.
  assert.equal(Object.hasOwn(built(typed({ height: '5', heightDatum: 'ellipsoid', geoidModel: 'EGM2008' })), 'orthometricHeight'), false)
})

test('a height the form cannot read, or with no datum or no geoid model, is refused in words', () => {
  const choose = ['Choose what the height is measured from. To leave the height out, clear its field.']
  assert.deepEqual(refusedWith(typed({ height: '12' })), choose)
  assert.deepEqual(refusedWith(typed({ height: '12', heightDatum: 'msl' })), choose)
  assert.deepEqual(refusedWith(typed({ heightDatum: 'ellipsoid' })), ['Height is empty. Type it, or choose No height.'])
  assert.deepEqual(refusedWith(typed({ height: '12 m', heightDatum: 'ellipsoid' })), ['Height is not a number.'])
  assert.deepEqual(refusedWith(typed({ height: '-1001', heightDatum: 'ellipsoid' })), ['Height must be from -1000 to 850000 metres.'])
  assert.deepEqual(refusedWith(typed({ height: '850001', heightDatum: 'orthometric', geoidModel: 'EGM96' })), ['Height must be from -1000 to 850000 metres.'])
  assert.deepEqual(refusedWith(typed({ height: '12', heightDatum: 'orthometric' })), ['Geoid model is empty.'])
  for (const geoidModel of ['MSL', 'mean sea level', 'WGS84', 'unknown']) {
    assert.deepEqual(refusedWith(typed({ height: '12', heightDatum: 'orthometric', geoidModel })), ['Name the geoid model with its year or version, for example EGM2008.'], geoidModel)
  }
})

test('a saved height is shown, saved again exactly, can be removed, and is not carried to another spot unless the person types it', () => {
  for (const state of [
    typed({ height: '41.123456', heightDatum: 'ellipsoid' }),
    typed({ height: '18.5', heightDatum: 'orthometric', geoidModel: 'EGM2008' }),
  ]) {
    const saved = built(state)
    // A fourth decimal the form does not show is not lost by saving again.
    if (saved.orthometricHeight) saved.orthometricHeight.heightM = 18.500049
    const project = { ...PROJECT, georeference: saved } as Project
    const values = valuesFromRecord(saved)
    assert.equal(values.heightDatum, saved.heightDatum)
    assert.equal(values.height, saved.heightDatum === 'ellipsoid' ? '41.123' : '18.5')

    const again = built({ values, seed: null }, project)
    assert.equal(again.heightDatum, saved.heightDatum)
    assert.equal(again.origin.altitudeM, saved.origin.altitudeM)
    assert.deepEqual(again.orthometricHeight, saved.orthometricHeight)
    assert.equal(again.source, saved.source)

    // Choosing No height removes it, whether or not the field was cleared too, and the form says so while the number is there.
    const unchosen = editField({ values, seed: null }, 'heightDatum', '')
    assert.equal(heightNote(unchosen, saved), HEIGHT_REMOVED_NOTE)
    for (const state of [unchosen, editField(unchosen, 'height', '')]) {
      const removed = built(state, project)
      assert.equal(removed.heightDatum, 'unknown')
      assert.equal(removed.origin.altitudeM, null)
      assert.equal(removed.orthometricHeight, undefined)
    }

    // The spot moved and the height fields are as they were: not saved, and the form says so before the save.
    const moved: FormState = { values: { ...values, lat: '51.6' }, seed: null }
    assert.equal(heightNote(moved, saved), HEIGHT_LEFT_BEHIND_NOTE)
    const left = built(moved, project)
    assert.equal(left.heightDatum, 'unknown')
    assert.equal(left.origin.altitudeM, null)
    assert.equal(left.orthometricHeight, undefined)

    // Typed again, it is the person's height for the new spot; so is a different one.
    const retyped = editField(moved, 'height', values.height)
    assert.notEqual(heightNote(retyped, saved), HEIGHT_LEFT_BEHIND_NOTE)
    assert.equal(built(retyped, project).heightDatum, saved.heightDatum)
    const other = built(editField(moved, 'height', '7'), project)
    assert.equal(other.heightDatum, saved.heightDatum)
    assert.equal(saved.heightDatum === 'ellipsoid' ? other.origin.altitudeM : other.orthometricHeight?.heightM, 7)
  }
})

test('the saved number is not relabelled: under another datum or geoid model it is refused until it is typed again', () => {
  const geoid = built(typed({ height: '52.3', heightDatum: 'orthometric', geoidModel: 'EGM2008' }))
  const ellipsoidal = built(typed({ height: '100', heightDatum: 'ellipsoid' }))
  const opened = (saved: ProjectGeoreference) => ({
    project: { ...PROJECT, georeference: saved } as Project,
    state: { values: valuesFromRecord(saved), seed: null } as FormState,
  })
  const edits = (state: FormState, ...fields: Array<[keyof FormState['values'], string]>) =>
    fields.reduce((next, [key, value]) => editField(next, key, value), state)
  const refused = (saved: ProjectGeoreference, state: FormState) => {
    assert.equal(heightNote(state, saved), HEIGHT_RELABELLED_NOTE)
    assert.deepEqual(refusedWith(state, opened(saved).project), [HEIGHT_RELABELLED_NOTE])
  }

  // Both directions, another model, and a moved spot: only the select or the model changed, so the number is still the record's.
  refused(geoid, edits(opened(geoid).state, ['heightDatum', 'ellipsoid']))
  refused(ellipsoidal, edits(opened(ellipsoidal).state, ['heightDatum', 'orthometric'], ['geoidModel', 'EGM2008']))
  refused(geoid, edits(opened(geoid).state, ['geoidModel', 'EGM96']))
  refused(ellipsoidal, edits(opened(ellipsoidal).state, ['lat', '48'], ['heightDatum', 'orthometric'], ['geoidModel', 'EGM2008']))
  // Typing under the old datum, even back to the same text, is not typing it for the new one.
  refused(geoid, edits(opened(geoid).state, ['height', '52.'], ['height', '52.3'], ['heightDatum', 'ellipsoid']))
  // Back to the saved datum, the saved height is the record's again.
  const back = edits(opened(geoid).state, ['heightDatum', 'ellipsoid'], ['heightDatum', 'orthometric'])
  assert.deepEqual(built(back, opened(geoid).project).orthometricHeight, geoid.orthometricHeight)

  // Typed again for the datum now chosen, it is the person's: the same digits included.
  const retyped = edits(opened(geoid).state, ['heightDatum', 'ellipsoid'], ['height', '52.'], ['height', '52.3'])
  assert.equal(built(retyped, opened(geoid).project).origin.altitudeM, 52.3)
  // Typed before the datum or the model is chosen, it takes the one chosen afterwards.
  const early = edits(opened(ellipsoidal).state, ['heightDatum', ''], ['height', '10'], ['height', '100'], ['heightDatum', 'orthometric'], ['geoidModel', 'EGM96'])
  assert.deepEqual(built(early, opened(ellipsoidal).project).orthometricHeight, { heightM: 100, geoidModel: 'EGM96' })
})

test('an edit that was taken back does not carry the saved height to another spot', () => {
  const saved = built(typed({ height: '100', heightDatum: 'ellipsoid' }))
  const project = { ...PROJECT, georeference: saved } as Project
  let state: FormState = { values: valuesFromRecord(saved), seed: null }
  state = editField(state, 'height', '1000')
  state = editField(state, 'height', '100')
  state = editField(state, 'heightDatum', 'orthometric')
  state = editField(state, 'heightDatum', 'ellipsoid')
  state = editField(state, 'lat', '48')
  assert.equal(heightNote(state, saved), HEIGHT_LEFT_BEHIND_NOTE)
  assert.equal(built(state, project).origin.altitudeM, null)
  // The longitude moves it as the latitude does, and typing it at an earlier new spot does not carry it to a later one.
  const twice = editField(editField(editField({ values: valuesFromRecord(saved), seed: null }, 'lat', '48'), 'height', '100'), 'lng', '9')
  assert.equal(heightNote(twice, saved), HEIGHT_LEFT_BEHIND_NOTE)
  assert.equal(built(twice, project).origin.altitudeM, null)
})

test('a height with a comma before three digits is not guessed: it is thousands to one reader and a decimal to another', () => {
  for (const [height, whole, decimal] of [['1,609', '1609', '1.609'], ['-1,000', '-1000', '-1.000'], ['12,345', '12345', '12.345']] as const) {
    assert.deepEqual(refusedWith(typed({ height, heightDatum: 'ellipsoid' })), [`Height ${height} can be read two ways. Type ${whole} or ${decimal}.`])
  }
  for (const [height, metres] of [['1609', 1609], ['1 609', 1609], ['1.609', 1.609], ['1,6', 1.6], ['0,609', 0.609], ['1609,125', 1609.125]] as const) {
    assert.equal(built(typed({ height, heightDatum: 'ellipsoid' })).origin.altitudeM, metres, height)
  }
})

test('adding a height does not change where a location came from, and the compass estimate carries none', () => {
  const click = buildGeoreference({ lat: 51.5, lng: -0.12, originAccuracyM: 3.5, bearingDeg: 40, bearingAccuracyDeg: 1, source: 'map-click', anchorRef: 'frame-a', now: NOW, confirmed: true })
  const added = built({ values: { ...valuesFromRecord(click), height: '12', heightDatum: 'ellipsoid' }, seed: null }, { ...PROJECT, georeference: click } as Project)
  assert.equal(added.source, 'map-click')
  assert.equal(added.origin.altitudeM, 12)

  const estimate = applyEstimate(startingValues(), SEED)!
  assert.equal(estimate.values.height, '')
  assert.equal(built(estimate).heightDatum, 'unknown')
  // A height the person had typed stays in the form beside an estimate.
  const kept = applyEstimate({ ...startingValues(), height: '3', heightDatum: 'ellipsoid' }, SEED)!
  assert.equal(built(kept).origin.altitudeM, 3)
})

test('the line under the height says what a geoid height cannot give, and nothing for the others', () => {
  assert.equal(heightNote(typed(), null), '')
  assert.equal(heightNote(typed({ height: '3', heightDatum: 'ellipsoid' }), null), '')
  assert.equal(heightNote(typed({ heightDatum: 'orthometric' }), null), ORTHOMETRIC_NOTE)
})

test('the editor markup has the height fields, with the words and the choices this module states', () => {
  const html = readFileSync(new URL('../../../viewer.html', import.meta.url), 'utf8')
  for (const id of ['georef-height', 'georef-height-datum', 'georef-geoid-model', 'georef-geoid-field', 'georef-height-note']) {
    assert.ok(html.includes(`id="${id}"`), id)
  }
  for (const label of [HEIGHT_LABEL, HEIGHT_HELP, HEIGHT_DATUM_LABEL, GEOID_MODEL_LABEL]) assert.ok(html.includes(label), label)
  const options = HEIGHT_DATUM_OPTIONS.map((option) => `<option value="${option.value}">${option.label}</option>`).join('')
  assert.ok(html.includes(`id="georef-height-datum">${options}</select>`), 'the first choice is no height: no datum is preselected')
})
