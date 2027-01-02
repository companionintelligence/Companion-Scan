import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Matrix4,Vector2} from 'three'
import {DraftHistory} from '../../../src/viewer/draft-history.ts'
import {draftObj,designNormal} from '../../../src/viewer/fit-design.ts'
import {roomSurfaces} from '../../../src/viewer/room-draft.ts'
import {evaluateFit,recheckFit} from '../../../src/shared/surface-fit.ts'
import {designCommand,designEvidence} from '../../../src/viewer/design-command.ts'

const room = {outline:[[0,0],[4,.2],[4,3],[0,3]].map(p=>new Vector2(p[0],p[1])),bottom:0,top:2.5}

test('preview keeps adjacent planes and applied caps, review and history preserve exact snapshots',()=>{
  const edits = new DraftHistory(room)
  const original = draftObj(roomSurfaces(room),new Matrix4())
  const one = edits.preview(0,50)
  const two = edits.preview(1,-20)
  edits.preview(4,20)
  const four = edits.preview(5,-40)
  const five = edits.preview(0,100)
  assert.equal(edits.changed,4)
  assert.equal(five.room.top - five.room.bottom,2.48)
  for(const [k,surface] of roomSurfaces(room).entries()) {
    const normal = designNormal(surface)!
    const distance = (s:typeof surface) => s.triangles[0]![0].reduce((d,x,i)=>d+x*normal.toArray()[i]!,0)
    assert(Math.abs(distance(five.surfaces[k]!) - distance(surface) - five.offsets[k]!/1000)<1e-9)
  }
  const staged = edits.propose(2,-40)
  assert.equal(staged.offsets[2],-40)
  assert.equal(edits.current,five)
  assert.equal(edits.undo(),four)
  edits.undo()
  assert.equal(edits.undo(),two)
  assert.equal(edits.undo(),one)
  assert.equal(draftObj(edits.undo().surfaces,new Matrix4()),original)
  assert.equal(edits.canUndo,false)
  assert.equal(edits.redo(),one)
  edits.preview(3,20)
  assert.equal(edits.canRedo,false)
  edits.reset()
  assert.equal(edits.changed,0)
  assert.equal(draftObj(edits.current.surfaces,new Matrix4()),original)
  edits.undo()
  assert.equal(edits.changed,2)
})

test('invalid history changes do not invalidate redo, retained work is bounded',()=>{
  const edits = new DraftHistory(room)
  for(let j=1;j<50;j++) edits.preview(1,j)
  for(let j=0;j<32;j++) edits.undo()
  assert.equal(edits.current.offsets[1],17)
  assert.equal(edits.canUndo,false)
  assert.equal(edits.canRedo,true)
  for(const v of [0.5,Infinity,NaN,-1001,1001]) assert.throws(()=>edits.preview(1,v))
  for(const i of [-1,NaN,6,3.5]) assert.throws(()=>edits.preview(i,5))
  assert.equal(edits.canRedo,true)
  assert.equal(edits.redo().offsets[1],18)
  const narrow = new DraftHistory({...room,top:1.2})
  narrow.preview(4,-600)
  assert.throws(()=>narrow.preview(5,-600))
  assert.equal(narrow.changed,1)
  assert.equal(narrow.current.room.top,1.2)
  assert.equal(narrow.preview(4,1000).room.bottom,-1)
})

test('undo and redo belong only to an active draft, verification shows counts at one tolerance',()=>{
  for(const kind of ['undo','redo']) {
    for(const text of [kind,kind+' draft change',kind+' the last design change',kind+' my draft']) {
      assert.equal(designCommand(text,true)?.kind,kind)
      assert.equal(designCommand(text,false),null)
    }
  }
  assert.equal(designCommand('undo the draft then save it',true)?.kind,'help')
  const at = (toleranceM:number) => evaluateFit({surfaces:[{id:'floor',label:'floor',
    triangles:[[[0,0,0],[1,0,0],[0,0,1]]]}],points:[[0,.05,0]],toleranceM})
  const evidence=designEvidence(at(.10),at(.03))
  assert.match(evidence[0]!,/0 of 1 originally, 0 of 1 now/)
  assert.match(evidence[2]!,/30 mm/)
})

test('changing tolerance keeps the original geometry and matches a fresh baseline check',()=>{
  const surfaces = roomSurfaces(room)
  const evaluate = (toleranceM:number) => evaluateFit({surfaces,points:[[1,.055,1],[1,2.41,1]],toleranceM})
  const baseline = evaluate(.03)
  assert.equal(recheckFit(baseline,surfaces,.03),baseline)
  const changed = recheckFit(baseline,surfaces,.1)
  assert.deepEqual(changed,evaluate(.1))
  assert.equal(changed.observation.within,2)
  assert.equal(baseline.observation.within,0)
  assert.deepEqual(recheckFit(changed,surfaces,.03),baseline)
  assert.throws(()=>recheckFit(baseline,surfaces,-.05))
})
