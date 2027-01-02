import {test} from 'node:test'
import assert from 'node:assert/strict'
import {designCommand,compareDesign} from '../../../src/viewer/design-command.ts'
import {evaluateFit} from '../../../src/shared/surface-fit.ts'

test('draft commands use local millimetres with unambiguous vertical and wall directions',()=>{
  assert.deepEqual(designCommand('Please make a connected room draft.',false),{kind:'start'})
  for(const [s,part,number,mm] of [
    ['Move wall 2 in by 5 cm','wall',2,-50],['offset the draft wall 1 0.05 m outward','wall',1,50],
    ['Move the ceiling up 0.05 metres','ceiling',1,50],['Move floor up 100 mm','floor',1,-100],
    ['Offset design group 3 by -50 millimeters','group',3,-50],
  ] as const) assert.deepEqual(designCommand(s,true),{kind:'offset',part,number,mm})
  for(const s of ['move wall 2 in by -4 cm','move wall 3 2 m','move wall 0 1 m','move group 3 out 9 mm',
    'move ceiling 12 cm','move wall 2 out .03 cm','move wall 2 0.1 mm','move wall 2 -8 mm then save the draft',
    'move wall 2 up 5 mm','move wall 2 outward 5 mm inward'])
    assert.deepEqual(designCommand(s,true),{kind:'help'})
  assert.equal(designCommand('What changed?',false),null)
  assert.equal(designCommand('Where is my chair?',true),null)
  assert.deepEqual(designCommand('Did that help?',true),{kind:'verify'})
})
test('comparison reclassifies the baseline under the same tolerance',()=>{
  const at=(height:number,toleranceM:number)=>evaluateFit({surfaces:[{id:'floor',label:'floor',
    triangles:[[[0,height,0],[1,height,0],[0,height,1]]]}],points:[[0,.05,0]],toleranceM})
  assert.match(compareDesign(at(0,.1),at(.05,.03)),/points 0.0% → 100.0%/)
})
