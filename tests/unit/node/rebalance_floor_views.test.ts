import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3 } from 'three'
import { chooseObliqueViews, overheadDetailIndex, obliqueCameras, overheadSupport } from '../../support/rebalance-returns.mjs'

function range(start: number, count: number) {
  return new Set(Array.from({ length: count }, (_, i) => start + i))
}

function fixture() {
  const cells = Array.from({ length: 48 }, () => new Set<number>())
  for (let i = 30; i < 42; i++) cells[i] = range(0, 100)
  return cells
}

test('budget trades at most two separated upward tilts for new cells, keeping all three ceiling returns', () => {
  const candidates = [range(100, 30), range(120, 80), range(0, 10)]
  const cells = fixture()
  const swaps = chooseObliqueViews(cells, candidates)
  assert.deepEqual(swaps.map(({ slot, candidate }) => [slot, candidate]), [[30, 1], [32, 0]])
  assert.deepEqual(swaps[1].overhead, { original: 100, lost: 0, upwardOnly: 100 })
  assert.deepEqual(cells, fixture())
  assert.deepEqual(chooseObliqueViews(cells, [range(0, 100)]), [])
  assert.throws(() => chooseObliqueViews(cells.slice(1), candidates))
  assert.throws(() => chooseObliqueViews(cells, Array(7).fill(new Set())))
})

test('retention counts unique cells once and requires 99% support even without new views', () => {
  const cells = fixture()
  for (let i = 30; i < 42; i++) cells[i].add(i + 100)
  const options = [range(300, 50), range(500, 50)]
  const swaps = chooseObliqueViews(cells, options)
  assert.equal(swaps.length, 1)
  assert.deepEqual(swaps[0].overhead, { original: 112, lost: 1, upwardOnly: 111 })
  cells[0].add(130)
  assert.deepEqual(overheadSupport(cells, new Set([30])), { original: 112, lost: 0, upwardOnly: 111 })
  assert.equal(chooseObliqueViews(cells, options).length, 2)
  for (let i = 30; i < 42; i++) cells[i].add(i + 200)
  cells[0].clear()
  assert.deepEqual(chooseObliqueViews(cells, options), [])
})

test('a scarce ceiling angle stays in place even if the larger ceiling has ample support', () => {
  const cells = fixture()
  for (let i = 30; i < 42; i++) cells[i] = range(100 * i, 50)
  cells[45] = range(10000, 10000)
  assert.deepEqual(chooseObliqueViews(cells, [range(50000, 200)]), [])
})

test('all candidate poses stay on the first walk, pointed inward and down', () => {
  const ring = Array.from({ length: 18 }, (_, i) => {
    const angle = i * Math.PI / 9
    return { pose: { position: new Vector3(Math.cos(angle), 1.6, Math.sin(angle)) },
      intrinsics: { width: 480, height: 360, fx: 350, fy: 350, cx: 240, cy: 180 } }
  })
  const poses = obliqueCameras(ring)
  assert.equal(poses.length, 6)
  for (const [i, { camera, pose }] of poses.entries()) {
    assert.deepEqual(camera.position, ring[3 * i].pose.position.toArray())
    assert.deepEqual(camera.position, pose.position.toArray())
    const inward = new Vector3(0, 1.6, 0).sub(pose.position)
    const look = new Vector3(...camera.transform.slice(0, 3).map((r: number[]) => -r[2]))
    assert(look.y < 0 && look.dot(inward) > 0)
  }
  const sky = obliqueCameras(ring, true)
  assert.equal(sky.length, 3)
  for (const { camera, pose } of sky) {
    const inward = new Vector3(0, 1.6, 0).sub(pose.position)
    const look = new Vector3(...camera.transform.slice(0, 3).map((r: number[]) => -r[2]))
    assert(Math.abs(inward.length() - .65) < 1e-7)
    assert(look.y > 0 && look.dot(inward) > 0)
  }
  assert.throws(() => obliqueCameras(ring.slice(1)))
})

test('overhead candidates need repeated depth edges, ignoring holes and clipped rays', () => {
  function frame(depthMM: number) {
    const depth = Buffer.alloc(16 * 16 * 2)
    for (let i = 0; i < 256; i++) depth.writeUInt16LE(i < 128 ? 1000 : depthMM, 2 * i)
    return { row: { intrinsics: { width: 16, height: 16 } }, depth }
  }
  const other = Array.from({ length: 45 }, () => frame(1500))
  for (const d of [0, 100, 1080, 6001]) {
    assert.equal(overheadDetailIndex([...other, frame(d), frame(d), frame(1500)]), -1)
  }
  assert.equal(overheadDetailIndex([...other, frame(1250), frame(850), frame(0)]), 45)
  assert.throws(() => overheadDetailIndex(other))
})
