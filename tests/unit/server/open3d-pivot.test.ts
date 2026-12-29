import { test } from 'node:test'
import assert from 'node:assert/strict'
import { yawTranslationMatrix } from '../../../server/register/scan_match.ts'
import { readSurfaceFit } from '../../../src/world/register-proposal.ts'

const identity = yawTranslationMatrix(0, 0, 0, 0)
const fit = { beforeM: .025, residualM: .01, overlap: .8, samples: 520 }
function about(x: number, dx = 0) {
  const angle = Math.PI / 180
  const delta = yawTranslationMatrix(angle, dx + x * (1 - Math.cos(angle)), 0, x * Math.sin(angle))
  return { ...fit, delta, pivotXZ: [x, 0] }
}

test('validate local refinement at the seed-aligned centre and bound absolute motion', () => {
  const valid = about(16, .022)
  assert.deepEqual(readSurfaceFit(valid, identity), valid)
  assert(!readSurfaceFit(about(16, .081), identity))
  assert(!readSurfaceFit(about(100), identity))
  for (const pivotXZ of [null, [16], [16, 0, 0], [16, NaN], ['16', 0], [0, 0], undefined]) {
    assert(!readSurfaceFit({ ...valid, pivotXZ }, identity))
  }
})

test('reject a turn with small world translation but excessive displacement at the room', () => {
  const delta = yawTranslationMatrix(.01, 0, 0, 0)
  assert(!readSurfaceFit({ ...fit, delta, pivotXZ: [12, 0] }, identity))
  assert(!readSurfaceFit(about(16), yawTranslationMatrix(.08, 0, 0, 0)))
})
