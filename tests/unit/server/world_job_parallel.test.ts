/** ADR 0003, world-job-pump. A gate stands for a dispatch that still owns its output files. */
import { test, type TestContext } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { assert, assertEquals } from './assert.ts'
import { WorldJobPump, type ParallelWorldJob, type WorldJobPumpOptions } from '../../../server/world/world_job_pump.ts'

function assets(id: string): ParallelWorldJob {
  return {
    type: id === 'a' ? 'colmap-poses' : 'splat-train',
    scanId: 'scan-' + id,
    filename: id + '.glb',
    sessionId: 'sess-' + id,
  }
}

function harness(t: TestContext, options: WorldJobPumpOptions = {}) {
  const gates = new Map<string, PromiseWithResolvers<void>>()
  const signals = new Map<string, AbortSignal>()
  const started: string[] = []
  const ended: string[] = []
  let cleanup = false
  const pump = new WorldJobPump(async (_, id, signal) => {
    started.push(id)
    signals.set(id, signal!)
    const gate = Promise.withResolvers<void>()
    gates.set(id, gate)
    if (!cleanup) await gate.promise
  }, {
    parallelJob: (_, id) => assets(id),
    maxConcurrent: 2,
    afterDispatch: (_, id) => { ended.push(id) },
    ...options,
  })
  t.after(() => {
    cleanup = true
    for (const gate of gates.values()) gate.resolve()
  })
  const finish = async (id: string) => {
    assert(gates.has(id))
    gates.get(id)!.resolve()
    await turn()
  }
  return { pump, started, ended, signals, finish }
}

test('two slots refill in completion order, keep a third job held and check admission against the locked claim', async (t) => {
  const { pump, started, ended, finish } = harness(t)
  for (const id of ['a', 'b', 'c']) pump.enqueue(id, id)
  await turn()
  assertEquals(started, ['a', 'b'])
  assert(pump.isWorking && pump.holds('c') && !pump.isRunning('c'))
  const original = assets('a')
  assert(pump.matchesClaim('a', 'a', original.type, original))
  assert(!pump.matchesClaim('a', 'a', 'splat-train', original))
  assert(!pump.matchesClaim('b', 'a', original.type, original))
  for (const change of [{ scanId: 'scan-b' }, { sessionId: null }, { filename: 'b.glb' }]) {
    assert(!pump.matchesClaim('a', 'a', original.type, { ...original, ...change }))
  }
  await finish('b')
  assertEquals(started, ['a', 'b', 'c'])
  assert(pump.isRunning('a') && pump.isRunning('c'))
  await finish('a')
  await finish('c')
  assertEquals(ended, ['b', 'a', 'c'])
  assert(!pump.isWorking)
})

test('invalid limits and a missing resolver stay serial', async (t) => {
  for (const options of [{ maxConcurrent: 0 }, { maxConcurrent: 1.5 }, { maxConcurrent: 5 }, { parallelJob: undefined }]) {
    const { pump, started, finish } = harness(t, options)
    pump.enqueue('one', 'a')
    pump.enqueue('two', 'b')
    await turn()
    assertEquals(started, ['a'])
    await finish('a')
    await finish('b')
  }
})

test('a shared world, session, scan or filename serializes otherwise eligible jobs', async (t) => {
  for (const conflict of [{}, { scanId: 'scan-a' }, { sessionId: 'sess-a' }, { filename: 'A.GLB' }]) {
    const { pump, started, finish } = harness(t, {
      parallelJob: (_, id) => id === 'a' ? assets('a') : { ...assets(id), ...conflict },
    })
    pump.enqueue('one', 'a')
    pump.enqueue(Object.keys(conflict).length ? 'two' : 'one', 'b')
    await turn()
    assertEquals(started, ['a'])
    await finish('a')
    await finish('b')
  }
})

test('other job types, missing data and failed lookups are exclusive FIFO barriers', async (t) => {
  for (const barrier of [null, 'error', { type: 'optimize-scan' }, { sessionId: 'local-test' }, { filename: '../x.glb' }] as const) {
    const { pump, started, finish } = harness(t, {
      maxConcurrent: 4,
      parallelJob: (_, id) => {
        if (id !== 'b') return assets(id)
        if (barrier === 'error') throw new Error('world unavailable')
        return barrier && { ...assets(id), ...barrier }
      },
    })
    for (const id of ['a', 'b', 'c']) pump.enqueue(id, id)
    await turn()
    assertEquals(started, ['a'])
    await finish('a')
    assertEquals(started, ['a', 'b'])
    await finish('b')
    await finish('c')
  }
})

test('a stop aborts only its target and ready deletions drain alone before pending work', async (t) => {
  const { pump, started, signals, finish } = harness(t)
  for (const id of ['a', 'b', 'c']) pump.enqueue(id, id)
  await turn()
  pump.enqueueFirst('four', 'd', ['a'])
  pump.enqueueFirst('five', 'e', ['a'])
  const stopped = pump.stop('a', 'deleted')
  assertEquals(signals.get('a')!.reason, 'deleted')
  assert(!signals.get('b')!.aborted)
  await finish('a')
  await stopped
  assertEquals(started, ['a', 'b'])
  await finish('b')
  assertEquals(started, ['a', 'b', 'd'])
  await finish('d')
  assertEquals(started, ['a', 'b', 'd', 'e'])
  await finish('e')
  await finish('c')
})

test('priority work arriving while admission reads the world preempts the lookup', async (t) => {
  const lookup = Promise.withResolvers<ParallelWorldJob>()
  const { pump, started, finish } = harness(t, { parallelJob: () => lookup.promise })
  pump.enqueue('one', 'a')
  await turn()
  assert(pump.holds('a') && !pump.isRunning('a'))
  pump.enqueueFirst('two', 'b')
  lookup.resolve(assets('a'))
  await turn()
  assertEquals(started, ['b'])
  await finish('b')
  await finish('a')
})

test('afterDispatch sees an ended job while its slot stays reserved until the hook settles', async (t) => {
  const hook = Promise.withResolvers<void>()
  t.after(() => hook.resolve())
  const held: boolean[] = []
  const { pump, started, finish } = harness(t, {
    afterDispatch: async (_, id) => {
      held.push(pump.holds(id))
      await hook.promise
    },
  })
  for (const id of ['a', 'b', 'c']) pump.enqueue(id, id)
  await turn()
  await finish('a')
  assertEquals(held, [false])
  assertEquals(started, ['a', 'b'])
  hook.resolve()
  await turn()
  await finish('b')
  await finish('c')
})

test('a runner ignoring abort past grace retains its files while another slot serves independent work', async (t) => {
  const deadline = Promise.withResolvers<void>()
  const { pump, started, signals, ended, finish } = harness(t, {
    deadlineMs: 25,
    graceMs: 20,
    onDeadline: () => deadline.resolve(),
  })
  pump.enqueue('one', 'a')
  await deadline.promise
  assert(signals.get('a')!.aborted)
  pump.enqueue('two', 'b')
  pump.enqueue('one', 'c')
  await turn()
  await finish('b')
  assertEquals(started, ['a', 'b'])
  await finish('a')
  await finish('c')
  assertEquals(ended, ['b', 'a', 'c'])
})
