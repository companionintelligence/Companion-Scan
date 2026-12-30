/**
 * What the server makes of a saved walk by itself, and when (server/auto_build.ts).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/auto_build.test.ts
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AutoBuild, autoBuildAfterMs, type AutoBuildType } from '../../../server/auto_build.ts'

const MIN = 60_000

/** A clock the test moves, with the jobs the builds queued. */
function world(options: { makes?: AutoBuildType[], has?: string[] } = {}) {
  let now = 1_000_000
  let due: Array<{ at: number, run: () => void }> = []
  const queued: string[] = []
  const state = { busy: false }
  const build = new AutoBuild({
    afterMs: 5 * MIN,
    busy: () => state.busy,
    makes: async () => options.makes ?? ['lingbot-map-reconstruct', 'splat-train'],
    queue: async (filename, type) => {
      if (options.has?.includes(`${filename} ${type}`)) return false
      queued.push(`${filename} ${type}`)
      return true
    },
    now: () => now,
    later: (run, ms) => {
      const entry = { at: now + ms, run }
      due.push(entry)
      return () => { due = due.filter((other) => other !== entry) }
    },
  })
  const pass = async (ms: number): Promise<void> => {
    const until = now + ms
    for (;;) {
      const next = due.filter((entry) => entry.at <= until).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      due = due.filter((entry) => entry !== next)
      now = next.at
      next.run()
      for (let i = 0; i < 10; i++) await Promise.resolve()
    }
    now = until
  }
  return { build, queued, state, pass, timers: () => due.length }
}

test('a saved walk gets its 3D model and then photo-real 3D, once scanning has stopped for a while', async () => {
  const { build, queued, pass, timers } = world()
  build.saved('living.glb')
  await pass(5 * MIN - 1)
  assert.deepEqual(queued, [])
  await pass(1)
  assert.deepEqual(queued, ['living.glb lingbot-map-reconstruct'])
  await pass(MIN)
  assert.deepEqual(queued, ['living.glb lingbot-map-reconstruct', 'living.glb splat-train'])
  await pass(60 * MIN)
  assert.equal(queued.length, 2)
  assert.equal(timers(), 0, 'nothing is left to look for')
})

test('someone still scanning puts the builds off, and every room gets its own', async () => {
  const { build, queued, pass } = world()
  build.saved('living.glb')
  await pass(4 * MIN)
  build.scanning()
  await pass(4 * MIN)
  build.saved('kitchen.glb')
  await pass(4 * MIN)
  assert.deepEqual(queued, [])
  await pass(10 * MIN)
  assert.deepEqual(queued, [
    'living.glb lingbot-map-reconstruct', 'living.glb splat-train', 'kitchen.glb lingbot-map-reconstruct', 'kitchen.glb splat-train',
  ])
})

test('builds go in one at a time, so a room saved meanwhile waits for one at most', async () => {
  const { build, queued, state, pass } = world()
  build.saved('living.glb')
  await pass(5 * MIN)
  state.busy = true
  await pass(30 * MIN)
  assert.equal(queued.length, 1, 'the next one is not queued behind the one that runs')
  build.saved('kitchen.glb')
  state.busy = false
  await pass(4 * MIN)
  assert.equal(queued.length, 1)
  await pass(2 * MIN)
  assert.equal(queued[1], 'living.glb splat-train')
})

test('only what the server can make is queued, and not what the scan has', async () => {
  const none = world({ makes: [] })
  none.build.saved('a.glb')
  await none.pass(60 * MIN)
  assert.deepEqual(none.queued, [])
  assert.equal(none.timers(), 0)
  const has = world({ has: ['a.glb lingbot-map-reconstruct'] })
  has.build.saved('a.glb')
  has.build.saved('a.glb')
  await has.pass(60 * MIN)
  assert.deepEqual(has.queued, ['a.glb splat-train'])
})

test('SCAN_BUILD_AFTER_MIN sets the wait, 0 turns the builds off and nonsense keeps the default', () => {
  assert.equal(autoBuildAfterMs(undefined), 5 * MIN)
  assert.equal(autoBuildAfterMs(''), 5 * MIN)
  assert.equal(autoBuildAfterMs('0'), null)
  assert.equal(autoBuildAfterMs('30'), 30 * MIN)
  assert.equal(autoBuildAfterMs('0.01'), 600)
  assert.equal(autoBuildAfterMs('soon'), 5 * MIN)
  assert.equal(autoBuildAfterMs('-3'), 5 * MIN)
})
