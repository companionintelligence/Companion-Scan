import test from 'node:test'
import assert from 'node:assert/strict'
import { RoomSweep } from '../../../src/capture/room-sweep.ts'

const tilt = (angle: number) => ({ x: Math.sin(angle*Math.PI/360), y: 0, z: 0, w: Math.cos(angle*Math.PI/360) })
const down = tilt(-45), up = tilt(45)

test('Finish remembers which directions are missing across a pause, and clears at a new walk', () => {
  const sweep = new RoomSweep()
  assert.equal(sweep.missing, null)
  sweep.observe('room', tilt(0), 0, 0)
  assert.equal(sweep.missing, 'both')
  sweep.observe('room', up, 0, 750)
  sweep.observe('room', up, 0, 1500)
  sweep.observe('room', null, 0, 2250)
  assert.equal(sweep.missing, 'floor')
  sweep.observe('room', down, 0, 3000)
  sweep.observe('room', down, 0, 3750)
  assert.equal(sweep.missing, null)
  sweep.observe('room', tilt(0), 1, 4500)
  assert.equal(sweep.missing, 'both')
  sweep.reset()
  assert.equal(sweep.missing, null)
})

test('a level pan, brief dip and shallow tilt do not count as a floor pass', () => {
  const sweep = new RoomSweep()
  for (const [i, q] of [tilt(0), down, tilt(-28), down, up, down].entries()) {
    assert.match(sweep.observe('room', q, 0, i*750), /Tilt down/)
  }
  assert.match(sweep.observe('room', down, 0, 4500), /Tilt up/)
  sweep.observe('room', up, 0, 5250)
  assert.match(sweep.observe('room', up, 0, 6000), /corner/)
})

test('accepts the ceiling first and sees the floor after a 180 degree turn', () => {
  const sweep = new RoomSweep()
  sweep.observe('place', up, 0, 0)
  assert.match(sweep.observe('place', up, 0, 750), /Tilt down/)
  const turned = { x: 0, y: down.w, z: -down.x, w: 0 }
  sweep.observe('place', turned, 0, 1500)
  assert.match(sweep.observe('place', turned, 0, 2250), /corner/)
  assert.match(sweep.observe('place', turned, 1, 3000), /Tilt down/)
  assert.match(sweep.observe('place', turned, 1, 3750), /Tilt up/)
  sweep.reset()
  assert.match(sweep.observe('place', down, 1, 4500), /Tilt down/)
})

test('tracking gaps and invalid poses interrupt the hold, and unrelated captures have no room guidance', () => {
  const sweep = new RoomSweep()
  for (const q of [null, tilt(NaN), { x: 0, y: 0, z: 0, w: 0 }]) {
    sweep.observe('room', down, 0, 0)
    assert.equal(sweep.observe('room', q, 0, 750), '')
    assert.match(sweep.observe('room', down, 0, 1500), /Tilt down/)
    assert.match(sweep.observe('room', down, 0, 4000), /Tilt down/)
  }
  assert.equal(sweep.observe('person', up, 0, 4850), '')
  assert.equal(sweep.observe('object', down, 0, 5600), '')
})
