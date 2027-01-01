import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { decodeGrid, gridSize } from '../../../src/simulation/geometry.ts'
import { repairSurface, originalSurface } from '../../../src/simulation/surface-repair.ts'

const stride = 513
const vertices = stride * 257
const cell = 128 * 512 + 255
const index = 128 * stride + 255
// Delete two triangles where a two-metre surface ends and a six-metre surface begins.
function fixture(isolated = false) {
  const bytes = new ArrayBuffer(gridSize)
  const depth = new DataView(bytes)
  for (let i = 0; i < vertices; i++) depth.setUint16(i * 2, i % stride < 256 ? 4000 : 12000, true)
  const flags = new Uint8Array(bytes, vertices * 2)
  flags.fill(255)
  for (let j = isolated ? -1 : 0; j <= (isolated ? 1 : 0); j++) {
    for (let i = isolated ? -1 : 0; i <= (isolated ? 1 : 0); i++) {
      const c = cell + j * 512 + i
      flags[c >> 2] &= ~(3 << (2 * (c % 4)))
    }
  }
  return decodeGrid(bytes)
}

test('cut faces meet in the image without connecting near and far depth layers', () => {
  const grid = fixture()
  const output = repairSurface(grid)
  assert.equal(output.repair.addedTriangles, 6)
  const uv = new Map<string, Set<number>>()
  const radius = (i: number) => Math.round(Math.hypot(...output.positions.subarray(i * 3, i * 3 + 3)))
  for (let i = grid.indices.length; i < output.indices.length; i += 3) {
    const r = Array.from(output.indices.subarray(i, i + 3), radius)
    assert.ok(r.every((n) => n === r[0]))
  }
  for (let i = vertices; i < output.positions.length / 3; i++) {
    const key = output.uv.slice(i * 2, i * 2 + 2).join(',')
    if (!uv.has(key)) uv.set(key, new Set())
    uv.get(key)!.add(radius(i))
  }
  assert.equal(uv.size, 3)
  for (const depths of uv.values()) assert.deepEqual(depths, new Set([2, 6]))
  assert.throws(() => repairSurface(output))
  assert.throws(() => originalSurface(output, { ...output.repair, addedTriangles: 0 }))
})

test('a detached sample cannot seed a new face, and malformed topology fails closed', () => {
  const grid = fixture(true)
  const repaired = repairSurface(grid)
  for (const i of [index, index + 1, index + stride, index + stride + 1])
    assert.ok(!repaired.indices.includes(i))
  grid.indices[0] = grid.positions.length
  assert.throws(() => repairSurface(grid), /topology/)
})

test('all fifteen repairs preserve the original data and undo exactly', () => {
  const assets = new URL('../../../public/simulation/', import.meta.url)
  const catalog = JSON.parse(readFileSync(new URL('environments.json', assets), 'utf8'))
  assert.equal(catalog.length, 15)
  for (const env of catalog) {
    const bytes = readFileSync(new URL(env.name + '.bin', assets))
    const grid = decodeGrid(Uint8Array.from(bytes).buffer)
    const snapshot = structuredClone(grid)
    const output = repairSurface(grid)
    assert.ok(output.repair.addedTriangles > 0, env.name)
    assert.ok(output.positions.length / 3 <= 200000)
    assert.deepEqual(grid, snapshot)
    assert.deepEqual(originalSurface(output, output.repair), snapshot)
    const again = repairSurface(grid)
    assert.deepEqual(again, output)
  }
})
