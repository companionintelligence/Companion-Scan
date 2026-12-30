import { wallElevation } from '../../../src/shared/wall-elevation.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reviewPlan, type ReviewPlan } from '../../../src/shared/floor-plan-review.ts'
import { preparePascalPlan, readPlanRevision } from '../../../src/shared/pascal-plan.ts'
import { floorPlanReview } from '../../../server/floor_plan_review.ts'

function fixture(): ReviewPlan {
  const polygon: [number,number][] = [[0,0],[4,0],[4,3],[0,3]]
  return { schemaVersion:1, frame:'scan', units:'m', upAxis:'y', floorZ:0, ceilingZ:3, ceilingHeightM:3,
    areaM2:12, perimeterM:14, tool:'scene-planes', disclaimer:'test', wallCount:4,
    rooms:[{polygon,areaM2:12,method:'scene-plane'}], walls:polygon.map(([x1,y1],i) => {
      const [x2,y2]=polygon[(i+1)%4]!
      return {planeId:'private-source-'+i,x1,y1,x2,y2,lengthM:Math.hypot(x2-x1,y2-y1),bottomZ:0,topZ:3}
    }), openings:[
      {kind:'window',wallIndex:0,planeId:'w',widthM:1,x1:1,y1:.128,x2:2,y2:.128,bottomZ:1,topZ:2.1},
      {kind:'door',wallIndex:1,planeId:'d',widthM:1,x1:4,y1:1,x2:4,y2:2,bottomZ:-.021,topZ:2.2},
    ] }
}
test('describe small host discrepancies, never silently move or enlarge a measured opening', () => {
  const p=fixture(), {draft,adjustments}=preparePascalPlan(p,true)
  assert.deepEqual(p,fixture())
  assert.deepEqual(preparePascalPlan(p,false).draft,p)
  assert.deepEqual(adjustments.map(a=>a.mm),[128,21])
  assert.equal(draft.openings![0]!.y1,0)
  assert.equal((draft.openings![1] as {bottomZ:number}).bottomZ,0)
  const [win,door]=p.openings!
  win!.y2=.3
  Object.assign(door!,{bottomZ:-.08})
  assert.equal(preparePascalPlan(p,true).adjustments.length,0)
  win!.y2=.125
  win!.x1=-.05
  assert.equal(preparePascalPlan(p,true).adjustments.length,0)
  assert.throws(()=>preparePascalPlan({...p,units:'world'} as unknown as ReviewPlan,true))
})
test('named revision belongs to one exact source, wall height edits respect hosted windows', () => {
  const edits=[{kind:'height' as const,wall:0,height:2.6}]
  const record={format:'companion-plan-revision-v1',name:'Proposal',revision:'a'.repeat(64),edits}
  assert.deepEqual(readPlanRevision(record,record.revision,fixture()).edits,edits)
  const extra={...record,edits:[{...edits[0],privateNote:'not part of the geometry'}]}
  assert.deepEqual(readPlanRevision(extra,record.revision,fixture()).edits,edits)
  assert.throws(()=>readPlanRevision(record,'b'.repeat(64),fixture()))
  assert.throws(()=>readPlanRevision({...record,revision:''},'',fixture()))
  const p=fixture()
  assert.equal(reviewPlan(p,edits).walls[0]!.topZ,2.6)
  assert.equal(p.walls[0]!.topZ,3)
  for(const height of [0,NaN,2,Infinity,1e9]) assert.throws(()=>reviewPlan(p,[{kind:'height',wall:0,height}]))
})
test('Pascal review checks stale source, exports geometry only and leaves both originals unchanged',async () => {
  const dir=await mkdtemp(join(tmpdir(),'scan-pascal-'))
  try {
    const base=join(dir,'scan'), data=JSON.stringify({...fixture(),objects:[{label:'omit-me'}]})
    await writeFile(base+'.glb','source')
    await writeFile(base+'.floor-plan.json',data)
    const revision=createHash('sha256').update(data).digest('hex')
    const body={format:'pascal',revision,edits:[],fit:true}
    assert.equal((await floorPlanReview(base,{...body,revision:'0'.repeat(64)})).status,409)
    assert.equal((await floorPlanReview(base,{...body,fit:'yes'})).status,400)
    const r=await floorPlanReview(base,body)
    if(!process.env.SCAN_PASCAL_BUN || !process.env.SCAN_TAGS_PYTHON) {
      assert.equal(r.status,503)
      return
    }
    const text=await r.text()
    assert.equal(r.status,200,text.slice(0,120))
    const graph=JSON.parse(text)
    assert.ok(!text.includes('omit-me'))
    assert.ok(!text.includes('private-source-'))
    const walls = (Object.values(graph.nodes) as {type:string,id:string,metadata:{pascalNodeId?:string}}[])
      .filter(n => n.type === 'wall')
    assert.equal(walls.length,4)
    for(const wall of walls) assert.equal(wall.metadata.pascalNodeId,wall.id)
    // The converter may reverse the wall. Test position along the original room axes.
    const nodes = Object.values(graph.nodes) as {name:string,wallId:string,position:number[]}[]
    for(const [name,axis,centre,up] of [['Window 1',0,1.5,1.55],['Door 2',1,-1.5,1.1]] as const){
      const item=nodes.find(n=>n.name===name)!
      const {start,end}=graph.nodes[item.wallId]
      const pos=start[axis]+(end[axis]-start[axis])*item.position[0]!/Math.hypot(end[0]-start[0],end[1]-start[1])
      assert.ok(Math.abs(pos-centre)<.001)
      assert.ok(Math.abs(item.position[1]!-up)<.001)
    }
    assert.equal(graph.nodes[graph.rootNodeIds[0]].metadata.companionScan.hosted,2)
    assert.equal(graph.nodes[graph.rootNodeIds[0]].metadata.companionScan.adjustments.length,2)
    assert.equal(await readFile(base+'.glb','utf8'),'source')
    assert.equal(await readFile(base+'.floor-plan.json','utf8'),data)
  } finally { await rm(dir,{recursive:true,force:true}) }
})

test('wall elevations compare the draft against the original and flag unsupported openings', () => {
  const p=fixture()
  assert.equal(wallElevation(p,p,0)?.count,1)
  assert.equal(wallElevation(p,p,1)?.omitted,1)
  assert.equal(wallElevation(p,p,10),null)
  const draft=reviewPlan(p,[{kind:'height',wall:0,height:2.6}])
  const view=wallElevation(p,draft,0)!
  assert.ok(view.changed)
  assert.match(view.svg,/4.000 × 2.600 m/)
  assert.match(view.svg,/stroke-dasharray/)
  assert.doesNotMatch(view.svg,/NaN|Infinity/)
})
