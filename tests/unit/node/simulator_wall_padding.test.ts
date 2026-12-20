import assert from 'node:assert/strict'
import test from 'node:test'
import { trimSimulatorPadding } from '../../../scripts/lib/simulator-wall-padding.mjs'

const wall = (bottom: number, top: number) => ({
  label: 'Wall', corners: [[0, bottom, 0], [1, bottom, 0], [1, top, 0], [0, top, 0]],
})
const actual = wall(.02, 3.98), padded = wall(-.3, 4.5)
const mesh = { epoch: 0, indices: [0, 1, 2], positions: [0, 0, 0, 0, 4, 0, 1, 4, 1, 3, 9, 2] }
const walls = [actual, actual, actual, padded, padded, padded]

test('a second simulator trial trims shared overhang to measured vertices, preserving horizontal endpoints and originals', () => {
  const candidate = trimSimulatorPadding(walls, mesh, 0)
  assert.ok(candidate)
  assert.deepEqual(candidate[0], actual)
  assert.deepEqual(candidate[3], wall(0, 4))
  assert.deepEqual(walls[3], wall(-.3, 4.5))
})

test('no backup from a conflicting epoch, missing agreement, short wall or one inconsistent height', () => {
  assert.equal(trimSimulatorPadding(walls, mesh, 1), null)
  assert.equal(trimSimulatorPadding([actual, actual, padded, padded], mesh, 0), null)
  assert.equal(trimSimulatorPadding([...walls.slice(0, 5), wall(.2, 4.5)], mesh, 0), null)
  assert.equal(trimSimulatorPadding([...walls.slice(0, 5), wall(-.3, 5)], mesh, 0), null)
  assert.equal(trimSimulatorPadding([actual, actual, actual, padded], mesh, 0), null)
  assert.equal(trimSimulatorPadding([actual, actual, actual], mesh, 0), null)
  assert.equal(trimSimulatorPadding([...walls, { ...padded, label:'Floor' }], mesh, 0), null)
})
