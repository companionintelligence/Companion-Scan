import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rehearsals } from '../../support/companion-cases.ts'
import { sceneSnapshot } from '../../support/bench-scene-pool.ts'
import { checkLiveAnswer, evidenceAnswer, liveClaimRisk } from '../../../server/scene_agent/evidence.ts'
import { liveFacts } from '../../../server/scene_agent/scene.ts'

test('a rejected garden verse still gives four lines from eligible tags without a made-up image', () => {
  const scene = rehearsals.find(s => s.title === 'Garden poem')!
  const facts = liveFacts(sceneSnapshot(scene, false).live, 'garden', scene.question)
  const result = checkLiveAnswer(facts, 'A fern stands firm with certainty clear', scene.question)
  assert.equal(result?.answer.split('\n').length, 4)
  assert.match(result!.answer, /fern/i)
  assert.doesNotMatch(result!.answer, /flower|sightings|certainty|photos/i)
})

test('avoid invented locations, comparisons and visual attributes on a live tag list', () => {
  const facts = liveFacts({ observations: [{kind:'chair',count:2,uncertain:1}], truncated:false,
    photos:6, tracking:true, planes:null }, 'overview')
  for (const [q, expected] of [
    ['Could the two chair tags be the same chair?', /repeat/],
    ['Can I stop looking for a third chair?', /absence/],
    ['Which one is the blue chair?', /color/],
    ['Give me a clue for finding my chair.', /location/],
    ['I want to combine them. What would change?', /undo/i],
    ['Is the oven running?', /operating/],
  ] as const) assert.match(evidenceAnswer(facts,q)?.answer ?? '', expected)
})

test('unflagged detections are provisional even in checklist shorthand', () => {
  for (const text of [
    'Bin (1 sighting): Confirmed.', 'Sofa: 1 (Confirmed)', 'One table and a chair are confirmed.',
    'There is zero coverage for the ceiling.', 'You cannot verify dimensions without visiting the space.',
    'The ceiling was not captured in the current photos.', 'The chair is verified.', 'There is no uncertainty in its count.',
    'Open a side-by-side comparison in Things.',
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
