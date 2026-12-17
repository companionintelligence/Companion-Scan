/**
 * The numbers beside a thing being moved (src/viewer/move-numbers.ts), in scans that stand turned and off centre in the
 * place: what is read is what is written, and a turn or a size leaves the thing standing where it stood.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/move_numbers.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { readMoveNumbers, screenWay, stepInScan, writeMoveNumber, type MoveNumber } from '../../../src/viewer/move-numbers.ts'

const RAD = Math.PI / 180

/** A scan turned 90 degrees and moved in the place, with a thing in a group of its own in it. The thing's foot is its anchor. */
function rig() {
  const root = new THREE.Group()
  root.position.set(4, 0, -2)
  root.rotation.y = 90 * RAD
  const holder = new THREE.Group()
  holder.position.set(0.5, 0.2, 0)
  holder.rotation.y = -20 * RAD
  const node = new THREE.Object3D()
  node.position.set(1, 0.4, -1)
  node.scale.setScalar(0.5)
  root.add(holder)
  holder.add(node)
  root.updateMatrixWorld(true)
  /** Off its middle, as a box's foot is, so a turn about the middle would swing it. */
  const anchor = (): THREE.Vector3 => node.localToWorld(new THREE.Vector3(0.6, -0.8, 0.2))
  return { root, node, anchor, read: () => readMoveNumbers(root, node, anchor(), 0.5) }
}

const near = (a: number, b: number, what = ''): void => assert.ok(Math.abs(a - b) < 1e-6, `${what} ${a} is ${b}`)

test('each number is written where it is read, and the others stay as they were', () => {
  for (const [which, value] of [['right', 1.25], ['ahead', -0.75], ['up', 0.1], ['turn', 35], ['size', 120]] as Array<[MoveNumber, number]>) {
    const { root, node, anchor, read } = rig()
    const before = read()
    writeMoveNumber(root, node, anchor, 0.5, which, value)
    const after = read()
    for (const name of Object.keys(before) as MoveNumber[]) near(after[name], name === which ? value : before[name], `${which}: ${name}`)
  }
})

test('a size of nothing is not taken', () => {
  const { root, node, anchor, read } = rig()
  for (const value of [0, -20]) writeMoveNumber(root, node, anchor, 0.5, 'size', value)
  near(read().size, 100)
})

test('ahead is the way the walk started, whichever way the scan stands in the place', () => {
  const { root, node } = rig()
  const before = node.getWorldPosition(new THREE.Vector3())
  stepInScan(root, node, { ahead: 1 })
  const went = node.getWorldPosition(new THREE.Vector3()).sub(before)
  // The scan is turned 90 degrees to the left, so its ahead (-z) is the place's -x.
  near(went.x, -1)
  near(went.z, 0)
})

test('an arrow key goes the way the screen does, along the nearest side of the room', () => {
  const looking = (turn: number, down = 30): THREE.Quaternion => new THREE.Quaternion().setFromEuler(new THREE.Euler(-down * RAD, turn * RAD, 0, 'YXZ'))
  assert.deepEqual(screenWay(looking(0), null, 'right'), { right: 1, ahead: 0 })
  assert.deepEqual(screenWay(looking(0), null, 'up'), { right: 0, ahead: 1 })
  assert.deepEqual(screenWay(looking(0), null, 'down'), { right: 0, ahead: -1 })
  assert.deepEqual(screenWay(looking(30), null, 'left'), { right: -1, ahead: 0 })
  // From the other end of the room, right on the screen is the room's left.
  assert.deepEqual(screenWay(looking(180), null, 'right'), { right: -1, ahead: 0 })
  // Straight down: the top of the screen is still a way along the floor.
  assert.deepEqual(screenWay(looking(0, 90), null, 'up'), { right: 0, ahead: 1 })
  const turned = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 90 * RAD)
  assert.deepEqual(screenWay(looking(0), turned, 'right'), { right: 0, ahead: -1 }, 'in a scan that is turned, along its own sides')
})
