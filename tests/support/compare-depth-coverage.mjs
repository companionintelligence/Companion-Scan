// Compare a pair of score-vertical-depth.mjs outputs. Keep individual view
// losses visible even when a room's combined coverage meets the threshold.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export function compareViews(before, after) {
  assert.deepEqual(before.centre, after.centre, 'Camera centre changed')
  const keys = obj => Object.keys(obj).filter(k => k !== 'centre').sort()
  const views = keys(before)
  assert(views.length && before.centre?.length === 3)
  assert.deepEqual(views, keys(after))
  const summary = { addedHits: 0, addedAccurate: 0, fewerLargeErrors: 0, losses: [] }
  for (const view of views) {
    const a = before[view], b = after[view]
    for (const row of [a, b]) {
      const counts = [row.missing, row.within5cm, row.between, row.over10cm]
      assert(counts.every(n => Number.isSafeInteger(n) && n >= 0))
      assert(row.measured > 0 && row.measured === counts.reduce((n, v) => n + v, 0))
    }
    assert.equal(a.measured, b.measured, 'Reference rays changed')
    summary.addedHits += a.missing - b.missing
    summary.addedAccurate += b.within5cm - a.within5cm
    summary.fewerLargeErrors += a.over10cm - b.over10cm
    if (b.missing > a.missing || b.over10cm > a.over10cm || b.within5cm < a.within5cm) {
      summary.losses.push({ view, missingDelta: b.missing - a.missing, largeErrorDelta: b.over10cm - a.over10cm,
        accurateDelta: b.within5cm - a.within5cm })
    }
  }
  return summary
}

export function regressed(result, requireViewCoverage = false) {
  return Math.min(result.addedHits, result.addedAccurate, result.fewerLargeErrors) < 0 ||
    (requireViewCoverage && result.losses.some(view => view.missingDelta > 0))
}

// The score images encode one class per reference ray. A gain elsewhere
// in the same image must never conceal the loss of an existing surface.
const palette = new Map([
  [0x16202b, 'outside'], [0xf46457, 'missing'], [0x35b9a1, 'within5cm'],
  [0xc588ff, 'over10cm'], [0xfdc959, 'between'],
])

export function comparePixels(before, after, a, b) {
  assert(before.length === after.length && before.length > 0 && before.length % 3 === 0)
  const stats = () => ({ measured: 0, missing: 0, within5cm: 0, between: 0, over10cm: 0 })
  const old = stats(), next = stats()
  const delta = { gained: 0, lost: 0, fixed: 0, hidden: 0, newFromGap: 0, newFromHit: 0 }
  for (let i = 0; i < before.length; i += 3) {
    const x = palette.get(before.readUIntBE(i, 3)), y = palette.get(after.readUIntBE(i, 3))
    assert(x && y, 'Unknown depth class')
    assert.equal(x === 'outside', y === 'outside', 'Reference mask changed')
    if (x === 'outside') continue
    old.measured++
    next.measured++
    old[x]++
    next[y]++
    if (x === y) continue
    if (x === 'missing') delta.gained++
    if (y === 'missing') delta.lost++
    if (x === 'over10cm') delta[y === 'missing' ? 'hidden' : 'fixed']++
    if (y === 'over10cm') delta[x === 'missing' ? 'newFromGap' : 'newFromHit']++
  }
  assert.deepEqual(old, a, 'Before map does not match score')
  assert.deepEqual(next, b, 'After map does not match score')
  return delta
}

async function compareMaps(a, b, room, before, after) {
  const { default: sharp } = await import('sharp')
  const rows = []
  for (const key of Object.keys(before)) {
    if (key === 'centre') continue
    assert(!/[\\/]/.test(room + key), 'Invalid map name')
    const load = path => sharp(join(dirname(path), room + '-' + key + '.png'), { limitInputPixels: 480 * 360 })
      .raw().toBuffer({ resolveWithObject: true })
    const [left, right] = await Promise.all([load(a), load(b)])
    for (const { info } of [left, right]) {
      assert(info.width === 480 && info.height === 360 && info.channels === 3, 'Unexpected depth map')
    }
    rows.push({ view: key, ...comparePixels(left.data, right.data, before[key], after[key]) })
  }
  return rows
}

if (import.meta.main) {
  const [a, b, flag] = process.argv.slice(2)
  assert(a && b && process.argv.length <= 5 && (flag === undefined || flag === '--require-view-coverage' || flag === '--require-ray-coverage'),
    'Expected BEFORE_JSON AFTER_JSON [--require-view-coverage|--require-ray-coverage]')
  const load = async path => JSON.parse(await readFile(path, 'utf8'))
  const before = await load(a), after = await load(b)
  assert(Object.keys(before).length > 0)
  assert.deepEqual(Object.keys(before).sort(), Object.keys(after).sort())
  for (const room of Object.keys(before)) {
    const result = compareViews(before[room], after[room])
    if (flag === '--require-ray-coverage') {
      result.pixels = await compareMaps(a, b, room, before[room], after[room])
      if (result.pixels.some(row => row.lost > 0)) process.exitCode = 1
    }
    console.log(JSON.stringify({ room, ...result }))
    if (regressed(result, flag === '--require-view-coverage')) process.exitCode = 1
  }
}
