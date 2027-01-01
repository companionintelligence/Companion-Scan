import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3 } from 'three'
import { extraProbes, offsetProbes, tiltedFloorProbes } from '../../support/offset-probes.mjs'
import { comparePixels, compareViews, regressed } from '../../support/compare-depth-coverage.mjs'

function cameraRing() {
  const centre = new Vector3(3, 1.6, -8)
  const ring = Array.from({ length: 18 }, (_, i) => {
    const angle = Math.PI * i / 9
    const position = centre.clone().add(new Vector3(Math.cos(angle), 0, Math.sin(angle)))
    return { pose: { position } }
  })
  return { ring, centre }
}

test('eight fixed off-centre views look inward across the same first-pass ring', () => {
  const { ring, centre } = cameraRing()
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

test('eight additional views use the original ring midpoints with 65 degree tilt and 7 degree yaw offset', () => {
  const { ring, centre } = cameraRing()
  const probes = extraProbes(ring, centre)
  const pairs = [2, 6, 11, 15]
  assert.deepEqual(probes.map(([id]) => id), pairs.flatMap(i => ['down-' + i + '-' + (i + 1), 'up-' + i + '-' + (i + 1)]))
  const standard = offsetProbes(ring, centre)
  for (const [index, [, origin, rotation]] of probes.entries()) {
    const i = pairs[Math.floor(index / 2)]!
    const angle = Math.PI * (i + .5) / 9
    const radius = .65 * Math.cos(Math.PI / 18)
    const expected = centre.clone().add(new Vector3(Math.cos(angle), 0, Math.sin(angle)).multiplyScalar(radius))
    assert(origin.distanceTo(expected) < 1e-7)
    assert(standard.every(([, p]) => origin.distanceTo(p) > .001))
    const direction = new Vector3(0, 0, -1).applyMatrix4(rotation)
    const inward = centre.clone().sub(expected).normalize()
    const pitch = (index % 2 ? 65 : -65) * Math.PI / 180
    const aim = inward.applyAxisAngle(new Vector3(0, 1, 0), 7 * Math.PI / 180).multiplyScalar(Math.cos(pitch))
    assert(direction.distanceTo(aim.setY(Math.sin(pitch))) < 1e-7)
  }
})

test('extra poses are fixed and reject collisions with any captured position or another probe', () => {
  const { ring, centre } = cameraRing()
  const probes = extraProbes(ring, centre)
  const other = { pose: { position: new Vector3(1, 2, 3) } }
  assert.deepEqual(extraProbes([...ring, other], centre), probes)
  assert.throws(() => extraProbes(ring.slice(0, 17), centre), /original camera ring/)
  assert.throws(() => extraProbes([...ring, { pose: { position: probes[0]![1] } }], centre), /coincides/)
  assert.throws(() => extraProbes([...ring, { pose: { position: new Vector3(NaN, 0, 0) } }], centre), /Invalid capture/)
  ring[6] = ring[2]!
  ring[7] = ring[3]!
  assert.throws(() => extraProbes(ring, centre), /coincides/)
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

test('tilted floor probes cover every sector once and reject a capture at a test pose', () => {
  const { ring, centre } = cameraRing()
  const probes = tiltedFloorProbes(ring, centre)
  assert.equal(probes.length, 18)
  assert.equal(new Set(probes.map(([name]) => name)).size, 18)
  for (const [i, [, origin, rotation]] of probes.entries()) {
    const expected = ring[i]!.pose.position.clone().lerp(ring[(i + 1) % 18]!.pose.position, .56)
    assert(origin.distanceTo(centre.clone().lerp(expected, .65)) < 1e-8)
    const forward = new Vector3(0, 0, -1).applyMatrix4(rotation)
    assert(Math.abs(forward.y + Math.sin(77 * Math.PI / 180)) < 1e-8)
    assert(forward.dot(centre.clone().sub(origin)) > 0)
  }
  assert.throws(() => tiltedFloorProbes([...ring, { pose: { position: probes[17]![1] } }], centre), /coincides/)
})

test('equal per-view totals can hide a lost ray and an inaccurate new hit', () => {
  const gap = 'f46457', close = '35b9a1', bad = 'c588ff', off = '16202b'
  const a = Buffer.from(gap + close + bad + bad + gap + off, 'hex')
  const b = Buffer.from(bad + bad + close + gap + gap + off, 'hex')
  const totals = { measured: 5, within5cm: 1, over10cm: 2, between: 0, missing: 2 }
  assert.deepEqual(comparePixels(a, b, totals, totals),
    { lost: 1, gained: 1, fixed: 1, hidden: 1, newFromGap: 1, newFromHit: 1 })
  assert.throws(() => comparePixels(a, Buffer.alloc(a.length), totals, totals), /Unknown depth class/)
  assert.throws(() => comparePixels(a, Buffer.from(off + close + bad + bad + gap + gap, 'hex'),
    totals, totals), /Reference mask changed/)
  assert.throws(() => comparePixels(a, b, totals, { ...totals, over10cm: 0 }), /does not match score/)
})
