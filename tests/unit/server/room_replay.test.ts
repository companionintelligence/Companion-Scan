import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareVisits } from '../../../server/agent_mcp/compare_visits.ts'
import { reviewedVisits, roomReviewRequest } from '../../../server/room_replay.ts'
import { dedupeKeyFor, parseJobRequest } from '../../../server/world/job_request.ts'
import { visitReceipt } from '../../../src/viewer/visit-receipt.ts'
import type { WorldJob } from '../../../src/world/types.ts'
import { kitchen } from './room_replay_fixture.ts'

const replay = ({world, inputs, area, selection}: ReturnType<typeof kitchen>) =>
  reviewedVisits(world, inputs, [area], selection)

test('review exports each measured observation in place metres with exact stable Thing ID and partial coverage', () => {
  const scene = kitchen()
  const pair = replay(scene)
  assert.ok(pair)
  const {earlier, later} = pair
  assert.equal(earlier.schema, 'companion.room-visit/1')
  assert.equal(earlier.frame, later.frame)
  assert.equal(earlier.axes, 'east-up-south')
  assert.equal(earlier.simulated, true)
  assert.equal(earlier.capturedAt, '2026-12-01T09:00:00.000Z')
  assert.equal(pair.shared, 2)
  const left = earlier.objects.find(o => o.label === 'chair')!
  const right = later.objects.find(o => o.label === 'chair')!
  assert.deepEqual(left.position, [1,0.45,1])
  assert.deepEqual(right.position, [1.4,0.45,1])
  assert.equal(left.thingId, right.thingId)
  assert.notEqual(left.observationId, right.observationId)
  assert.ok(earlier.objects.some(o => o.label === 'lamp'))
  assert.ok(!later.objects.some(o => o.label === 'lamp'))
  assert.doesNotMatch(JSON.stringify(pair), /private|address|filename|glb|token|notes|worldPos/i)
  assert.deepEqual(replay(scene), pair)
  scene.inputs[0]!.meta['notes'] = 'A new private note'
  assert.notEqual(replay(scene)?.review, pair.review)
  assert.equal(replay(scene)?.pairId, pair.pairId)
})

test('only linked observations count and an unresolved object cannot become a one-sided change', () => {
  const scene = kitchen()
  const chair = replay(scene)!.earlier.objects.find(o => o.label === 'chair')!
  const thing = scene.world.things.find(t => t.thingId === chair.thingId)!
  thing.observationIds = thing.observationIds.filter(o => o !== chair.observationId)
  const comparison = compareVisits(scene.world, scene.inputs, {...scene.selection, revision:undefined}, true)
  assert.ok('revision' in comparison)
  scene.selection.revision = comparison.revision
  const pair = replay(scene)
  assert.ok(pair)
  assert.equal(pair.shared, 1)
  assert.doesNotMatch(JSON.stringify(pair), /chair/)
})

test('stale, mixed, incomplete and unfiled pairs are never sent', () => {
  const invalid: Array<(s:ReturnType<typeof kitchen>) => void> = [
    s => {s.world.things = []},
    s => {s.selection.revision = 'a'.repeat(32)},
    s => {s.area.kind = 'site'},
    s => {s.area.name = ''},
    s => {s.inputs[0]!.registrationStale = true},
    s => {s.inputs[0]!.scan.areaId = 'other'},
    s => {s.inputs[0]!.scan.sessionId = 'walk-2'},
    s => {s.inputs[0]!.scan.placementStale = true},
    s => {s.inputs[0]!.scan.calibrationFrameId = 'old'},
    s => {s.inputs.forEach(i => {delete i.scan.calibrationFrameId})},
    s => {s.inputs[0]!.meta['simulated'] = false},
    s => {s.inputs[0]!.meta['sessionId'] = 'another'},
    s => {delete s.inputs[0]!.meta['capturedAt']},
    s => {s.inputs[0]!.scan.capturedAt = 'invalid'},
    s => {s.world.georefVersion = 3},
  ]
  for (const change of invalid) {
    const scene = kitchen()
    change(scene)
    assert.equal(replay(scene), null, String(change))
  }
})

test('the generic job route cannot grant consent or provide client geometry', () => {
  const {selection} = kitchen()
  const payload = {memoryMode:'room-visit', roomReview:'a'.repeat(64), ...selection}
  const request = {type:'memory-push' as const, scanId:'scan-1', payload}
  assert.equal(parseJobRequest(request).ok, false)
  assert.equal(parseJobRequest({...request,payload:{roomReview:payload.roomReview}}).ok, false)
  assert.equal(roomReviewRequest.safeParse({...selection, objects:[]}).success, false)
  assert.equal(roomReviewRequest.safeParse({...selection, revision:undefined}).success, false)
  assert.notEqual(dedupeKeyFor(request), dedupeKeyFor({...request,payload:{...payload, roomReview:'b'.repeat(64)}}))
  assert.notEqual(dedupeKeyFor(request), dedupeKeyFor({...request,payload:{}}))
})

test('receipt distinguishes pending, skipped, stale, failed, missing-file, acknowledged and duplicate deliveries', () => {
  const receipt = {jobId:'one', scanId:'scan-1', revision:'abc'}
  const read = (props:object={}, metadata:object={}) => visitReceipt(receipt, [{
    jobId:'one', scanId:'scan-1', type:'memory-push', status:'completed', ...props,
    artifacts:[{type:'memory-event',metadata:{roomVisitRevision:'abc',sourceId:'source', ...metadata}}],
  } as unknown as WorldJob])
  assert.equal(read({status:'queued'}), 'waiting')
  assert.equal(read({status:'failed'}), 'unconfirmed')
  assert.equal(read({outcome:'skipped'},{ingested:1}), 'unconfirmed')
  assert.equal(read({scanId:'other'},{ingested:1}), 'unconfirmed')
  assert.equal(read({}, {roomVisitRevision:'other',ingested:1}), 'unconfirmed')
  assert.equal(read(), 'unconfirmed')
  assert.equal(read({}, {ingested:1}), 'received without a 3D file')
  assert.equal(read({}, {duplicate:1,glbFileId:'file'}), 'already in Memory')
})
