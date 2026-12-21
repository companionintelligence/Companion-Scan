import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectPath } from '../../../scripts/replay-camera-path.mjs'

function fixture() {
  const room = {
    alignedToScan:true, units:'m', coordinates:'local-stage-right-handed-y-up', epoch:2,
    planes:[{label:'Wall',corners:[[-2,0,-4],[-2,2,-4],[2,2,-4],[2,0,-4]]}],
    mesh:{epoch:2,positions:[-.5,0,-2,.5,0,-2,0,2,-2],indices:[0,1,2]},
  }
  const report = {
    epoch:2, cameras:3, poseSource:'capture', scale:'estimated-metric', photo:.65, estimated:.25, missing:.10,
    photoGaps:{surfaces:[{id:'quest-plane-0',fraction:.75}],next:{id:'quest-plane-0',aim:[0,1,-4],from:[0,1,0]}},
  }
  const rows = [0,1.2,7].map((x,i)=>({
    epoch:2,file:'kf-'+i+'.jpg',timestamp:100*i,
    pose:{position:{x,y:1,z:0},rotation:{x:0,y:0,z:0,w:1}},
    intrinsics:{width:100,height:100,fx:100,fy:100,cx:50,cy:50},
  }))
  return {room,report,rows}
}

test('camera replay distinguishes a recorded return pose, a blocked projection and an unverified one',()=>{
  const { room,report,rows }=fixture()
  const data=inspectPath(room,report,rows)
  assert.equal(data.frames[0].blocked,true)
  assert.equal(data.frames[0].uv,undefined)
  assert.deepEqual(data.frames[1].uv,[.2,.5])
  assert.equal(data.frames[2].uv,undefined)
  assert.equal(data.frames[2].blocked,undefined)
  assert.equal(data.gap.suggested,0)
  assert.equal(data.gap.candidate,1)
  assert.equal(data.gap.blocked,1)
  assert.equal(data.gap.clear,1)
  assert.equal(data.photo,.65)
  assert.equal(data.gap.fraction,.75)
  assert.deepEqual(data.frames.map((f:{file:string})=>f.file),rows.map(r=>r.file))
})

test('camera replay never invents an unavailable view or allows a frame from another epoch',()=>{
  const {room,report,rows}=fixture()
  report.photoGaps.next.from=[99,1,0]
  rows[1]!.pose.position.x=10
  const data=inspectPath(room,report,rows)
  assert.equal(data.gap.suggested,null)
  assert.equal(data.gap.candidate,null)
  for(const change of [{epoch:1},{file:'../kf-2.jpg'},{poseUnavailable:true},{intrinsics:{fx:0}}])
    assert.throws(()=>inspectPath(room,report,[{...rows[0],...change},...rows.slice(1)]))
  assert.throws(()=>inspectPath({...room,alignedToScan:false},report,rows))
  assert.throws(()=>inspectPath(room,{...report,cameras:1},rows))
  assert.throws(()=>inspectPath(room,{...report,missing:1},rows))
  assert.throws(()=>inspectPath(room,{...report,poseSource:'solved'},rows))
  assert.equal(inspectPath(room,{...report,photoGaps:null},rows).gap,undefined)
})
