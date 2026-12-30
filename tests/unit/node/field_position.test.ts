import assert from 'node:assert/strict'
import test from 'node:test'
import { wallSource, wallPoint } from '../../../src/shared/field-position.ts'
import type { ReviewPlan } from '../../../src/shared/floor-plan-review.ts'

test('manual evidence point is tied to the file, geometry revision, measured base and direction of the wall', async () => {
  const source = await wallSource('a.glb', '0'.repeat(64))
  const plan = {
    units: 'm',
    frame: 'scan',
    upAxis: 'y',
    floorZ: -2,
    ceilingZ: 3,
    walls: [{ x1: 7, y1: 6, x2: 4, y2: 2, bottomZ: -1, topZ: 2 }],
  } as ReviewPlan
  const point = { source, wall: 0, along: 2.5, up: 1.1 }
  const xyz = wallPoint(plan, source, point)!
  assert.equal(xyz.x, 5.5)
  assert.equal(xyz.z, -4)
  assert.ok(Math.abs(xyz.y - 0.1) < 1e-6)
  assert.equal(wallPoint(plan, await wallSource('a.glb', '1'.repeat(64)), point), null)
  assert.equal(wallPoint(plan, await wallSource('b.glb', '0'.repeat(64)), point), null)
  for (const change of [{ wall: 1 }, { wall: 0.1 }, { along: 5.1 }, { along: -0.1 }, { up: 3.1 }, { up: NaN }]) {
    assert.equal(wallPoint(plan, source, { ...point, ...change }), null)
  }
  assert.equal(wallPoint({ ...plan, possibleMultipleLevels: true }, source, point), null)
})
