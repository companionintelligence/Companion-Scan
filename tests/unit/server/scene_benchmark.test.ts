import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rehearsals } from '../../support/companion-cases.ts'
import { sceneSnapshot } from '../../support/bench-scene-pool.ts'
import { liveClaimRisk } from '../../../server/scene_agent/evidence.ts'

test('unflagged detections are provisional even in checklist shorthand', () => {
  for (const text of [
    'Bin (1 sighting): Confirmed.', 'Sofa: 1 (Confirmed)', 'One table and a chair are confirmed.',
    'There is zero coverage for the ceiling.', 'You cannot verify dimensions without visiting the space.',
  ]) assert.ok(liveClaimRisk(text), text)
  for (const text of [
    'I could not confirm this item.', 'The chair is not confirmed.', 'Have you confirmed the size?',
    'You confirmed the tomato.', 'No ceiling planes were detected.', 'The scan cannot verify dimensions.',
  ]) assert.equal(liveClaimRisk(text), null, text)
})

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
