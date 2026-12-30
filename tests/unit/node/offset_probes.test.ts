import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3 } from 'three'
import { offsetProbes } from '../../support/offset-probes.mjs'
import { compareViews, regressed } from '../../support/compare-depth-coverage.mjs'

test('eight fixed off-centre views look inward across the same first-pass ring', () => {
  const centre = new Vector3(3, 1.6, -8)
  const ring = Array.from({ length: 18 }, (_, i) => {
    const angle = Math.PI * i / 9
    const position = centre.clone().add(new Vector3(Math.cos(angle), 0, Math.sin(angle)))
    return { pose: { position } }
  })
  const probes = offsetProbes(ring, centre)
  assert.equal(probes.length, 8)
  assert.equal(new Set(probes.map(([id]) => id)).size, 8)
  for (const [label, origin, rotation] of probes) {
    const direction = new Vector3(0, 0, -1).applyMatrix4(rotation)
    const inward = centre.clone().sub(origin)
    assert(Math.abs(inward.length() - .5) < 1e-7)
    assert(direction.dot(inward) > 0)
    assert.equal(Math.sign(direction.y), label.startsWith('down') ? -1 : 1)
  }
})

test('compare the same rays and expose a loss on one side despite overall gains', () => {
  const view = (missing: number, over10cm: number) => ({
    measured: 100, missing, over10cm, between: 0, within5cm: 100 - missing - over10cm,
  })
  const centre = [0, 1.6, 0]
  const before = { centre, up: view(10, 2), down: view(1, 4) }
  const after = { centre, up: view(3, 1), down: view(2, 1) }
  const delta = compareViews(before, after)
  assert.equal(regressed(delta), false)
  assert.equal(regressed(delta, true), true)
  assert.equal(regressed(compareViews(before, before), true), false)
  assert.equal(regressed(compareViews(after, before)), true)
  assert.deepEqual(delta, {
    addedHits: 6, addedAccurate: 10, fewerLargeErrors: 4,
    losses: [{ view: 'down', missingDelta: 1, largeErrorDelta: -3, accurateDelta: 2 }],
  })
  assert.throws(() => compareViews(before, { ...after, centre: [1, 1.6, 0] }))
  assert.throws(() => compareViews(before, { centre, up: view(1, 1) }))
  assert.throws(() => compareViews(before, { ...after, down: { ...view(2, 1), measured: 90, between: -10 } }))
})
