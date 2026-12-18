import test from 'node:test'
import assert from 'node:assert/strict'
import { PhotoRecognition } from '../../../src/capture/photo-recognition.ts'
import { serverInferenceConcurrency, serverStages, forgetBuilds3d } from '../../../src/shared/server-capabilities.ts'

function gate() {
  let open = () => {}
  const held = new Promise<void>((resolve) => { open = resolve })
  return { held, open }
}

test('the per-server report is shared with Home and defaults to one slot when missing or inaccessible', async (t) => {
  t.after(forgetBuilds3d)
  const asked: string[] = []
  const send = async (url: RequestInfo | URL) => {
    asked.push(String(url))
    return Response.json({ pipelines: [], inferenceConcurrency: 3 })
  }
  const origin = 'https://pool.example'
  await serverStages(origin, send)
  assert.equal(await serverInferenceConcurrency(origin, send), 3)
  assert.deepEqual(asked, [origin + '/capabilities?versions=0'])
  assert.equal(await serverInferenceConcurrency('https://old.example', async () => Response.json({ pipelines: [] })), 1)
  assert.equal(await serverInferenceConcurrency('https://offline.example', async () => { throw new Error('offline') }), 1)
  assert.equal(await serverInferenceConcurrency('https://bad.example', async () => Response.json({ inferenceConcurrency: '4' })), 1)
})

test('start serially, then fill a bounded pool as workers answer', async () => {
  const queue = new PhotoRecognition()
  const gates = Array.from({ length: 7 }, gate)
  const started: number[] = []
  const placed: number[] = []
  const tasks = gates.map((g, i) => queue.run('server', async () => {
    started.push(i)
    await g.held
    return i
  }, async (index) => { placed.push(index) }))
  assert.deepEqual(started, [0])
  for (const malformed of [0, -1, 2.9, NaN, Infinity]) queue.serverSlots = malformed
  assert.deepEqual(started, [0])
  queue.serverSlots = 12
  assert.deepEqual(started, [0, 1, 2, 3])
  gates[1].open()
  await tasks[1]
  await Promise.resolve()
  assert.deepEqual(started, [0, 1, 2, 3, 4])
  assert.deepEqual(placed, [1], 'an older slow job does not hold back a newer result')
  queue.serverSlots = 1
  gates[2].open()
  await tasks[2]
  await Promise.resolve()
  assert.equal(started.length, 5, 'reducing capacity does not start another job')
  gates.forEach((g) => g.open())
  await Promise.all(tasks)
  assert.deepEqual(placed.sort(), [0, 1, 2, 3, 4, 5, 6])
})

test('placements never overlap and a failed write or model cannot poison the queue', async () => {
  const queue = new PhotoRecognition()
  queue.serverSlots = 3
  const first = gate()
  const writes: string[] = []
  const jobs = ['a', 'b', 'c', 'd'].map((label) => queue.run('server', async () => {
    if (label === 'c') throw new Error('timed out')
    return label
  }, async (key) => {
    writes.push(key)
    if (key === 'a') {
      await first.held
      throw new Error('write failed')
    }
  }))
  const finished = Promise.allSettled(jobs)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(writes, ['a'])
  first.open()
  assert.deepEqual((await finished).map((r) => r.status), ['rejected', 'fulfilled', 'rejected', 'fulfilled'])
  assert.deepEqual(writes, ['a', 'b', 'd'])
})

test('WebGPU remains exclusive even when switching between modes with pending jobs', async () => {
  const queue = new PhotoRecognition()
  queue.serverSlots = 4
  const gates = Array.from({ length: 4 }, gate)
  const started: number[] = []
  const tasks = (['server', 'webgpu', 'webgpu', 'server'] as const).map((engine, i) =>
    queue.run(engine, async () => { started.push(i); await gates[i].held }, async () => {}))
  for (let i = 0; i < tasks.length; i++) {
    assert.deepEqual(started, Array.from({ length: i + 1 }, (_, j) => j))
    gates[i].open()
    await tasks[i]
    await Promise.resolve()
  }
})
