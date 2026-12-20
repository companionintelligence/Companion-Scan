import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rehearsals } from '../../support/companion-cases.ts'
import { sceneSnapshot } from '../../support/bench-scene-pool.ts'

test('benchmark additions and removals rebuild the current turn without editing history', () => {
  for (const [name, kind, before, after] of [
    ['Moving day', 'box', [2, 1], [1, 0]],
    ['Library returns', 'book', [2, 1], [3, 1]],
  ] as const) {
    const scene = rehearsals.find(s => s.title === name)!
    const initial = sceneSnapshot(scene, false)
    const follow = sceneSnapshot(scene, true)
    for (const [snapshot, counts] of [[initial, before], [follow, after]] as const) {
      const item = snapshot.live.observations.find(v => v.kind === kind)!
      assert.deepEqual([item.count, item.uncertain], counts)
    }
  }
})
