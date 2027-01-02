import assert from 'node:assert/strict'
import test from 'node:test'
import { baseline, infer, move } from '../../../src/viewer/twin/physics.ts'
import type { Observed, Vec } from '../../../src/viewer/twin/types.ts'

const recorded = (objectId:string,positionM:Vec) => ({objectId:objectId.repeat(32),positionM,accuracyM:.06})
const source: Observed = {
  sourceId:'0'.repeat(32), roomName:'Kitchen', observedAt:'2026-12-02T09:00:00.000Z', simulated:true,
  objects:{book:recorded('b',[2.11,.77,1.97]),table:recorded('a',[2,.375,2]),chair:recorded('c',[1.84,.45,3.02])},
}
const model = infer(source)
const placed = (r:ReturnType<typeof move>) => {
  assert.ok('value' in r,JSON.stringify(r))
  return r.value
}
const start = placed(baseline(source,model))
test('the support estimate is independent of the observations, including unknown support',()=>{
  assert.equal(model.floorY,0)
  assert.equal(model.bookSupport,'table')
  const high = structuredClone(source)
  high.objects.book.positionM[1] = 1.9
  const estimate = infer(high)
  assert.equal(estimate.bookSupport,'unknown')
  assert.equal(placed(baseline(high,estimate)).positionsM.book[1],.77)
  assert.equal(high.objects.book.positionM[1],1.9)
  high.objects.book.positionM = [1,.02,1]
  assert.equal(infer(high).bookSupport,'floor')
})
test('proposals carry a supported book and never rewrite the baseline or source',()=>{
  const before = structuredClone({source,model,start})
  const proposal = placed(move(source,model,start,'table',2.25,2))
  assert.deepEqual(proposal.positionsM.book,[2.36,.77,1.97])
  assert.deepEqual(proposal.positionsM.chair,start.positionsM.chair)
  assert.deepEqual({source,model,start},before)
  const reverse = placed(move(source,model,proposal,'table',2,2))
  assert.deepEqual(reverse,start)
})
test('floor contact, replacement on the tabletop, occlusion and overhang',()=>{
  const down = placed(move(source,model,start,'book',3.11,1.97))
  assert.equal(down.bookSupport,'floor')
  assert.deepEqual(down.positionsM.book,[3.11,.02,1.97])
  assert.deepEqual(placed(move(source,model,down,'table',1.75,2)).positionsM.book,down.positionsM.book)
  assert.deepEqual(placed(move(source,model,down,'book',2.11,1.97)),start)
  assert.ok('error' in move(source,model,down,'table',3.11,2))
  assert.ok('error' in move(source,model,start,'book',2.61,1.97))
  assert.equal(placed(move(source,model,start,'book',2.48,1.97)).bookSupport,'table')
})
test('reject overlap, out-of-range placements and invalid coordinates',()=>{
  assert.ok('error' in move(source,model,start,'chair',2,2))
  assert.ok('error' in move(source,model,start,'book',1.84,3.02))
  for (const x of [NaN,Infinity,-Infinity,4.6,-.6]) assert.ok('error' in move(source,model,start,'chair',x,3.02))
  const overlapping = structuredClone(source)
  overlapping.objects.chair.positionM = [2,.45,2]
  assert.ok('error' in baseline(overlapping,infer(overlapping)))
})
