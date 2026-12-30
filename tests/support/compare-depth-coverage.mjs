// Compare a pair of score-vertical-depth.mjs outputs. Keep individual view
// losses visible even when a room's combined coverage meets the threshold.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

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

if (import.meta.main) {
  const [a, b] = process.argv.slice(2)
  assert(a && b, 'Expected BEFORE_JSON AFTER_JSON')
  const load = async path => JSON.parse(await readFile(path, 'utf8'))
  const before = await load(a), after = await load(b)
  assert(Object.keys(before).length > 0)
  assert.deepEqual(Object.keys(before).sort(), Object.keys(after).sort())
  for (const room of Object.keys(before)) {
    const result = compareViews(before[room], after[room])
    console.log(JSON.stringify({ room, ...result }))
    if (Math.min(result.addedHits, result.addedAccurate, result.fewerLargeErrors) < 0) process.exitCode = 1
  }
}
