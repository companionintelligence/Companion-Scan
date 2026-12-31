import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { Vector3 } from 'three'
import { floorPlan } from '../../support/supplemental-floor.mjs'

function fixture() {
  const intrinsics = { width: 480, height: 360, fx: 350, fy: 350, cx: 240, cy: 180 }
  const rows = Array.from({ length: 48 }, (_, index) => ({
    index, arRunId: 'virtual-sample-first', epoch: 0, scaleMode: 'webxr-metric', intrinsics,
    pose: { position: { x: index / 10, y: 1.5, z: 0 } },
    depth: { registration: 'color-frame', encoding: 'raw', unit: 'millimetre', intrinsics },
  }))
  const manifest = Buffer.from(rows.map(row => JSON.stringify(row)).join('\n'))
  const firstPassSha256 = createHash('sha256').update(manifest).digest('hex')
  return { manifest, guide: { target: [0, 0, -2], poses: [40, 0], firstPassSha256 } }
}

test('four floor exposures use the nearer support pose and point at the same target', () => {
  const { manifest, guide } = fixture()
  const { cameras } = floorPlan(manifest, guide, 'sample')
  const expected = [[-.14, 1.3, -.16], [-.14, 1.3, -.32], [-.65, 1.3, -.12], [-.74, 1.3, -.36]]
  assert.equal(cameras.length, 4)
  for (const [i, { position, transform, fx }] of cameras.entries()) {
    assert.deepEqual(position, expected[i])
    assert.equal(fx, 350)
    const forward = new Vector3(-transform[0][2], -transform[1][2], -transform[2][2])
    const aim = new Vector3(...guide.target).sub(new Vector3(...position)).normalize()
    assert(forward.distanceTo(aim) < 1e-12)
  }
})

test('a stale or malformed floor guide cannot select a viewpoint', () => {
  const { manifest, guide } = fixture()
  assert.throws(() => floorPlan(manifest, guide, 'different-room'))
  for (const patch of [
    { firstPassSha256: '0'.repeat(64) }, { poses: [0, 0] }, { poses: [1, 48] }, { poses: [1.1, 2] },
    { target: [0, 0, 0] }, { target: [0, 3, -2] }, { target: [0, 0, NaN] }, { target: [0, -60, 1] },
  ]) assert.throws(() => floorPlan(manifest, { ...guide, ...patch }, 'sample'))
})
