import assert from 'node:assert/strict'
import test from 'node:test'
import { floorReturns, measureReturns, preferReturns, validRays } from '../../support/recover-floor-returns.mjs'
import { captureViews } from '../../support/geometry-views.mjs'

const intrinsics = { width: 480, height: 360, fx: 350, fy: 350, cx: 240.5, cy: 180.5 }

test('floor recovery repeats the inward oblique poses using only first-pass positions', () => {
  const cameras = Array.from({ length: 186 }, (_, i) => {
    const angle = (i - 6) * Math.PI / 90
    return { ...intrinsics, w: 480, h: 360, position: [Math.sin(angle), 1.5, Math.cos(angle)] }
  })
  const rows = Array.from({ length: 18 }, (_, i) => {
    const [x, y, z] = cameras[6 + i * 10].position
    return { pose: { position: { x, y, z } }, intrinsics }
  })
  const expected = captureViews(cameras, 0, '--floor-step').slice(42, 45)
  assert.deepEqual(floorReturns(rows, false).map(v => v.camera), captureViews(cameras, 0, '--return-support').slice(42, 45))
  const proposed = floorReturns(rows, true)
  assert.equal(proposed.length, 3)
  for (const [i, { camera, pose }] of proposed.entries()) {
    assert.deepEqual(camera, expected[i])
    assert.deepEqual(camera.position, pose.position.toArray())
    assert(Math.hypot(pose.position.x, pose.position.z) > .25)
  }
  assert.throws(() => floorReturns(rows.slice(1), true))
})

function surface(z: number, mm: number) {
  const depth = Buffer.alloc(480 * 360 * 2)
  depth.writeUInt16LE(mm, 2 * (180 * 480 + 240))
  const row = {
    pose: { position: { x: 0, y: 0, z }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    intrinsics,
    depth: { width: 480, height: 360, intrinsics, registration: 'color-frame', unit: 'millimetre', encoding: 'raw' },
  }
  return { row, depth }
}

test('floor support counts independent observations once, excluding existing cells and repeat poses', () => {
  const first = surface(0, 1010), second = surface(.2, 1210)
  const repeated = measureReturns([first, first, first], new Set())
  assert.deepEqual(repeated, { pixels: 518400, valid: 3, cells: 1, confirmed: 0 })
  const diverse = measureReturns([first, first, second], new Set())
  assert.deepEqual(diverse, { ...repeated, confirmed: 1 })
  const seen = new Set([-26 * 65536 ** 2])
  const redundant = measureReturns([first, second, first], seen)
  assert.deepEqual(redundant, { ...repeated, cells: 0 })
})

test('floor recovery requires more rays and corroboration without losing distinct cells', () => {
  const before = { valid: 10, pixels: 20, cells: 6, confirmed: 1 }
  const after = { valid: 18, pixels: 20, cells: 6, confirmed: 3 }
  assert.equal(validRays(Buffer.from(new Uint16Array([0, 100, 101, 5999, 6000, 6001]).buffer)), 3)
  assert(preferReturns(before, after))
  assert(!preferReturns(before, { ...after, cells: 5 }))
  assert(!preferReturns(before, { ...after, valid: 10 }))
  assert(!preferReturns(before, { ...after, cells: 10, confirmed: 1 }))
  assert(!preferReturns(before, { ...after, pixels: 40 }))
})
