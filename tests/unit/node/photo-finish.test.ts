import test from 'node:test'
import assert from 'node:assert/strict'
import { finishAfterPhotos } from '../../../src/capture/photo-finish.ts'

test('a final shutter can join a four-photo queue and its labels precede export', async () => {
  let taking = true
  let tail = Promise.resolve()
  const done: number[] = []
  for (let i = 1; i <= 4; i++) tail = tail.then(() => { done.push(i) })
  const result = await finishAfterPhotos({
    taking: () => taking, tail: () => tail, current: () => true, cancelled: () => false, update: () => {},
    pause: async () => {
      if (taking) { taking = false; tail = tail.then(() => { done.push(5) }) }
    },
  })
  assert.equal(result, 'ready')
  assert.deepEqual(done, [1, 2, 3, 4, 5])
})

test('a scan change or cancellation never exports another scan or waits for an unreachable model', async () => {
  for (const cancel of [false, true]) {
    let active = true
    const result = await finishAfterPhotos({
      taking: () => false, tail: () => new Promise<void>(() => {}),
      current: () => active, cancelled: () => cancel && !active, update: () => {},
      pause: async () => { active = false },
    })
    assert.equal(result, cancel ? 'cancelled' : 'changed')
  }
})
