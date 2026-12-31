import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { sharedDoor, cornerRooms, sectionSupport, reviewPlan, type ReviewPlan, type PlanEdit } from '../../../src/shared/floor-plan-review.ts'
import { floorPlanReview } from '../../../server/floor_plan_review.ts'

function room(): ReviewPlan {
  const polygon: [number,number][] = [[0,0],[4,0],[4,3],[0,3]]
  return {
    schemaVersion: 1, units: 'm', frame: 'scan', upAxis: 'y', tool: 'scene-planes',
    floorZ: 0, ceilingZ: 2.5, ceilingHeightM: 2.5, disclaimer: 'derived',
    rooms: [{polygon, areaM2: 12, method: 'scene-plane'}],
    areaM2: 12, perimeterM: 14, wallCount: 4,
    walls: polygon.map(([x1, y1], i) => {
      const [x2,y2] = polygon[(i+1)%4]!
      return { x1, x2, y1, y2, lengthM: Math.hypot(x2-x1, y2-y1) }
    }),
    openings: [{ kind: 'door', planeId: 'door-1', wallIndex: 0, widthM: 1, bottomZ: 0, topZ: 2, x1: 1, y1: 0, x2: 2, y2: 0 }],
  }
}
const corner: PlanEdit = { kind: 'corner', room: 0, vertex: 0, x: -0.5, y: 0 }
const door = { kind: 'opening', wall: 1, index: 0, offset: .75 } satisfies PlanEdit

test('corner, wall ends, floor area and hosted opening move together without changing the source', () => {
  const source = room(), adjusted = reviewPlan(source, [corner])
  assert.deepEqual(source, room())
  assert.equal(adjusted.areaM2, 12.75)
  assert.equal(adjusted.walls[0]!.lengthM, 4.5)
  assert.equal(adjusted.walls[3]!.x2, -.5)
  assert.equal(adjusted.openings![0]!.x1, .5)
  const again = reviewPlan(source, [corner, door])
  assert.deepEqual(again.openings![0], {...source.openings![0], wallIndex: 1, x1:4, x2:4, y1:.75, y2:1.75})
  assert.deepEqual(reviewPlan(source, [corner]), adjusted)
})

test('both sides of a joint follow, while a crossed room, stale opening, invalid edit and projection out of bounds fail', () => {
  const source = room()
  source.rooms.push({ polygon: [[0,0],[0,3],[-2,3],[-2,0]], areaM2: 6, method: 'scene-plane' })
  const draft = reviewPlan(source, [corner])
  assert.deepEqual(draft.rooms[1]!.polygon[0], [-.5, 0])
  assert.equal(draft.areaM2, 18)
  assert.throws(() => reviewPlan(source, [{...corner, x: 1.5, y: 3.5}]))
  assert.throws(() => reviewPlan(source, [{...door, offset: 2.9}]))
  assert.throws(() => reviewPlan(source, [{...door, index: 4}]))
  assert.throws(() => reviewPlan(source, [{...corner, x: NaN}]))
  assert.throws(() => reviewPlan(source, Array(129).fill(corner)))
  assert.throws(() => reviewPlan({...source, units:'cloud'}, [corner]))
})

test('review request detects a stale source, oversized revision and invalid edit before starting a worker', async () => {
  const dir = await mkdtemp(join(tmpdir(),'plan-review-'))
  try {
    const base = join(dir, 'test'), data = JSON.stringify(room())
    await writeFile(base + '.glb', 'fixture')
    await writeFile(base + '.floor-plan.json', data)
    const revision = createHash('sha256').update(data).digest('hex')
    assert.equal((await floorPlanReview(base, { format: 'svg', edits:[corner], revision:'stale' })).status,409)
    assert.equal((await floorPlanReview(base, { format: 'dxf', edits:[{...door, wall:99}], revision })).status,422)
    assert.equal((await floorPlanReview(base, { format: '../other', edits:[door], revision })).status,400)
    await writeFile(base + '.floor-plan.json', new Uint8Array((8 << 20) + 1))
    assert.equal((await floorPlanReview(base, { format: 'svg', edits:[corner], revision })).status,413)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

// Reopen all three files with the same correction. Enable where the IFC interpreter is installed.
test('reviewed dimensions, area and rehosted door survive SVG, DXF and IFC4', {skip: !process.env.SCAN_PLAN_REVIEW_E2E}, async () => {
  const dir = await mkdtemp(join(tmpdir(),'plan-roundtrip-'))
  try {
    const base = join(dir,'room'), data = JSON.stringify(room())
    await writeFile(base + '.glb','fixture')
    await writeFile(base + '.floor-plan.json',data)
    const revision = createHash('sha256').update(data).digest('hex')
    for (const format of ['svg','dxf','ifc']) {
      const result = await floorPlanReview(base, {format, edits:[corner, door], revision})
      assert.equal(result.status, 200, format)
      await writeFile(join(dir, 'room.'+format), new Uint8Array(await result.arrayBuffer()))
    }
    assert.equal(await readFile(base + '.floor-plan.json','utf8'),data)
    const check = `
from pathlib import Path
from xml.etree import ElementTree
import ifcopenshell
import ifcopenshell.util.element as util
from ifcopenshell.util.placement import get_local_placement
svg = ElementTree.parse('room.svg')
assert svg.find('.//{*}polygon').get('data-area') == '12.750'
assert '4.50 m' in [n.text for n in svg.findall('.//{*}text')]
o = svg.find('.//{*}line[@class="opening opening-door"]')
assert o.get('x1') == o.get('x2')
pairs = Path('room.dxf').read_text().splitlines()
entities = []
for key, value in zip(pairs[::2],pairs[1::2]):
    if int(key)==0:
        entities.append({})
    if entities: entities[-1][int(key)] = value
points = [(float(e[10]),float(e[20])) for e in entities if e.get(0)=='VERTEX']
assert points == [(-.5,0),(4,0),(4,3),(0,3)]
assert any(e.get(1)=='4.50 m' for e in entities)
door = next(e for e in entities if e.get(0)=='LINE' and e.get(8)=='OPENINGS')
assert float(door[10]) == float(door[11]) == 4 and float(door[20]) == .75
f = ifcopenshell.open('room.ifc')
assert util.get_psets(f.by_type('IfcSpace')[0])['Qto_SpaceBaseQuantities']['NetFloorArea'] == 12.75
assert max(util.get_psets(w)['Qto_WallBaseQuantities']['Length'] for w in f.by_type('IfcWall')) == 4.5
d = f.by_type('IfcDoor')[0]
assert d.OverallWidth == 1 and d.FillsVoids[0].RelatingOpeningElement.VoidsElements[0].RelatingBuildingElement.Tag == '1'
assert abs(get_local_placement(d.ObjectPlacement)[0,3]-4) < .05
`
    execFileSync(process.env.SCAN_TAGS_PYTHON!, ['-I','-c',check], {cwd: dir})
  } finally { await rm(dir, {recursive:true, force:true}) }
})

test('a blank slice prompts inspection without erasing a measured wall or inventing density', () => {
  const draft = room()
  assert.deepEqual(sectionSupport(draft), [])
  draft.section = { height: 1.2, thickness: 0, source: 'mesh', points: Array.from({length:40}, (_,i) => [i/10,.03]) }
  const scores = sectionSupport(draft)
  assert.equal(scores[0], 1)
  assert.equal(scores[2], 0)
  assert.equal(draft.wallCount, 4)
})

function neighboringRooms() {
  const source = room()
  source.rooms.push({polygon:[[4,0],[4,3],[7,3],[7,0]], areaM2:9, method:'scene-plane'})
  source.walls.push({x1:4,y1:0,x2:7,y2:0,lengthM:3},{x1:7,y1:0,x2:7,y2:3,lengthM:3},
    {x1:7,y1:3,x2:4,y2:3,lengthM:3})
  source.wallCount = 7
  source.areaM2 = 21
  source.perimeterM = 26
  return source
}

test('shared corners, opposite door boundaries and both room areas survive a move and undo', () => {
  const source = neighboringRooms()
  const divider: PlanEdit = { kind:'corner', room:0, vertex:1, x:4.5, y:0 }
  const draft = reviewPlan(source,[door,divider])
  assert.deepEqual(cornerRooms(draft,[4.5,0]),[0,1])
  assert.deepEqual(sharedDoor(draft,0),[0,1])
  assert.deepEqual(draft.rooms.map(r => r.areaM2),[12.75,8.25])
  assert.equal(draft.areaM2,21)
  assert.deepEqual(reviewPlan(source,[]),neighboringRooms())
  assert.deepEqual(sharedDoor(source,0),[])
  const moved = reviewPlan(draft,[{...door, wall:0}])
  assert.deepEqual(sharedDoor(moved,0),[])
  draft.openings![0]!.kind = 'window'
  assert.deepEqual(sharedDoor(draft,0),[])
})

function partialJunction() {
  const plan = neighboringRooms()
  plan.rooms[0]!.polygon = [[0,0],[4,0],[4,6],[0,6]]
  plan.rooms[0]!.areaM2 = 24
  plan.rooms[1]!.polygon = [[4,0],[7,0],[7,3],[4,3]]
  plan.areaM2 = 33
  plan.perimeterM = 32
  Object.assign(plan.walls[1]!, { y2:6, lengthM:6 })
  Object.assign(plan.walls[2]!, { y1:6, y2:6 })
  Object.assign(plan.walls[3]!, { y1:6, lengthM:6 })
  return reviewPlan(plan,[{...door,offset:1}])
}

test('partial room joins keep the short edge on the long wall even when there is no door', () => {
  const source = partialJunction()
  const tilt = {...corner, vertex:1, x:3.5}
  const detach = {...corner, room:1, vertex:3, x:4.5, y:3}
  assert.deepEqual(sharedDoor(source,0),[0,1])
  for (const edit of [tilt,detach]) {
    assert.throws(() => reviewPlan(source,[edit]),/junction/)
    assert.throws(() => reviewPlan({...source,openings:[]},[edit]),/junction/)
  }
  // The upper end is unique to the long room. Moving it would still open a gap down at the join.
  assert.throws(() => reviewPlan(source,[{...corner, vertex:2, x:3.5, y:6}]),/junction/)
  assert.deepEqual(source,partialJunction())
})

test('sliding the junction along its wall is allowed until the shared door would lose a room', () => {
  const source = partialJunction()
  const slide = {...corner,room:1,vertex:3,x:4,y:2.5}
  const draft = reviewPlan(source,[slide])
  assert.deepEqual(sharedDoor(draft,0),[0,1])
  assert.equal(draft.areaM2,32.25)
  assert.throws(() => reviewPlan(source,[slide,{...slide,y:1.5}]),/shared door/)
  // An explicit opening edit may move the door before the junction is shortened.
  const corrected = reviewPlan(source,[{...door,offset:.25},{...slide,y:1.5}])
  assert.deepEqual(sharedDoor(corrected,0),[0,1])
})

test('a simple polygon alone cannot validate overlap, a duplicate room or an unhosted door', () => {
  const source = neighboringRooms()
  source.rooms[1]!.polygon = [[5,0],[5,3],[7,3],[7,0]]
  assert.throws(() => reviewPlan(source,[{...corner,vertex:1,x:6,y:1}]),/overlap rooms/)
  source.rooms[1]!.polygon = [...source.rooms[0]!.polygon].reverse()
  assert.deepEqual(sharedDoor(source,0),[])
  const o = source.openings![0]!
  if ('wallIndex' in o) delete o.wallIndex
  assert.deepEqual(sharedDoor(source,0),[])
})

test('moving both doors from one wall end keeps their original offsets and still rejects a short wall', () => {
  const source = room(), first = source.openings![0]!
  source.openings!.push({...first,planeId:'second',x1:2.25,x2:3.25})
  const draft = reviewPlan(source,[{...corner,x:.4}])
  assert.deepEqual(draft.openings!.map(o => o.x1),[1.4,2.65])
  assert.throws(() => reviewPlan(source,[{...corner,x:1}]),/past the wall/)
})

function touchingDoors(start: number) {
  const source = neighboringRooms()
  source.openings = [
    { kind:'door', planeId:'first', wallIndex:1, widthM:1.2, bottomZ:0, topZ:2, x1:4, y1:start, x2:4, y2:start+1.2 },
    { kind:'door', planeId:'second', wallIndex:1, widthM:1, bottomZ:0, topZ:2, x1:4, y1:start+1.2, x2:4, y2:Number((start+2.2).toFixed(3)) },
  ]
  return source
}

test('touching shared doors stay linked without accepting real overlap', () => {
  const source = touchingDoors(.2)
  const draft = reviewPlan(source,[{...corner,vertex:1,x:4.1,y:.25}])
  for (const i of [0,1]) assert.deepEqual(sharedDoor(draft,i),[0,1])
  assert.throws(() => reviewPlan(source,[{...door,index:1,offset:1.3995}]),/overlaps/)
})

test('IFC preserves both touching shared doors through a diagonal move, including a flush jamb',
  { skip: !process.env.SCAN_PLAN_REVIEW_E2E }, async () => {
    const dir = await mkdtemp(join(tmpdir(),'shared-doors-'))
    try {
      for (const [name,start,y] of [['touching',.2,.25],['flush',0,.3]] as const) {
        const base = join(dir,name), data = JSON.stringify(touchingDoors(start))
        await writeFile(base+'.glb','fixture')
        await writeFile(base+'.floor-plan.json',data)
        const revision = createHash('sha256').update(data).digest('hex')
        const response = await floorPlanReview(base,{format:'ifc',revision,edits:[{...corner,vertex:1,x:4.1,y}]})
        assert.equal(response.status,200)
        await writeFile(base+'.ifc',new Uint8Array(await response.arrayBuffer()))
      }
      execFileSync(process.env.SCAN_TAGS_PYTHON!, ['-I','-c',`
import ifcopenshell, ifcopenshell.util.element as util
for name in ('touching', 'flush'):
    f = ifcopenshell.open(name+'.ifc')
    doors = f.by_type('IfcDoor')
    assert sorted(d.Tag for d in doors) == ['first', 'second'], name
    for d in doors:
        assert abs(d.OverallWidth - (1.2 if d.Tag == 'first' else 1)) < 1e-8
        wall = d.FillsVoids[0].RelatingOpeningElement.VoidsElements[0].RelatingBuildingElement
        assert wall.Tag == '1'
        quantities = util.get_psets(wall)['Qto_WallBaseQuantities']
        assert abs(quantities['GrossSideArea'] - quantities['NetSideArea'] - 4.4) < 1e-8
`], {cwd:dir})
    } finally { await rm(dir,{recursive:true,force:true}) }
  })

test('two reviewed rooms preserve both areas and the corrected shared door in all three drawing formats',
  { skip: !process.env.SCAN_PLAN_REVIEW_E2E }, async () => {
    const dir = await mkdtemp(join(tmpdir(),'adjacent-plan-'))
    try {
      const base = join(dir,'pair'), data = JSON.stringify(neighboringRooms())
      await writeFile(base+'.glb','fixture')
      await writeFile(base+'.floor-plan.json',data)
      const revision = createHash('sha256').update(data).digest('hex')
      for (const format of ['svg','dxf','ifc']) {
        const response = await floorPlanReview(base,{format,revision,edits:[door,{...corner,vertex:1,x:4.5}]})
        assert.equal(response.status,200,format)
        await writeFile(base+'.'+format,new Uint8Array(await response.arrayBuffer()))
      }
      execFileSync(process.env.SCAN_TAGS_PYTHON!, ['-I','-c',`
from pathlib import Path
from xml.etree import ElementTree
import ifcopenshell, ifcopenshell.util.element as util
svg = ElementTree.parse("pair.svg")
assert sorted(float(p.get("data-area")) for p in svg.findall(".//{*}polygon") if p.get("data-area")) == [8.25,12.75]
d = svg.find('.//{*}line[@class="opening opening-door"]')
assert d is not None and d.get("x1") != d.get("x2")
pairs = Path('pair.dxf').read_text().splitlines()
entities=[]
for code,v in zip(pairs[::2],pairs[1::2]):
    if int(code)==0: entities.append({})
    if entities: entities[-1][int(code)] = v
vertices = [(float(e[10]),float(e[20])) for e in entities if e.get(0)=='VERTEX']
assert vertices.count((4.5,0))==2 and (7,3) in vertices
door=next(e for e in entities if e.get(0)=='LINE' and e.get(8)=='OPENINGS')
assert 4 < float(door[11]) < float(door[10]) < 4.5
f=ifcopenshell.open("pair.ifc")
assert sorted(util.get_psets(space)['Qto_SpaceBaseQuantities']['NetFloorArea'] for space in f.by_type('IfcSpace')) == [8.25,12.75]
d=f.by_type('IfcDoor')[0]
assert abs(d.OverallWidth-1)<1e-8 and d.FillsVoids[0].RelatingOpeningElement.VoidsElements[0].RelatingBuildingElement.Tag=='1'
`], {cwd:dir})
    } finally { await rm(dir,{recursive:true,force:true}) }
  })

test('one shift moves both corners, keeps a hosted door attached and replays as one revision',async()=>{
  const {readPlanRevision}=await import('../../../src/shared/pascal-plan.ts')
  const source=room()
  const before=structuredClone(source)
  const edits:PlanEdit[]=[
    {kind:'wall',wall:0,shift:-.25,length:4},
    {kind:'opening',index:0,wall:0,offset:1.1,width:.86},
    {kind:'insert',feature:'window',wall:1,offset:.45,width:1.2}
  ]
  const next=reviewPlan(source,edits)
  assert.equal(next.areaM2,13)
  assert.equal(next.walls[1].lengthM,3.25)
  assert.equal(next.openings![0].y1,-.25)
  assert.equal(next.openings![0].x2,1.96)
  assert.equal(next.openings![1].x1,4)
  assert.ok('estimate' in next.openings![1])
  const revision='c'.repeat(64)
  const loaded=readPlanRevision({format:'companion-plan-revision-v1',name:'First',revision,edits},revision,source)
  assert.deepEqual(loaded.plan,next)
  assert.deepEqual(reviewPlan(next,[{kind:'remove',index:1}]),reviewPlan(source,edits.slice(0,2)))
  assert.deepEqual(source,before)
})

test('the editor refuses unsafe wall and opening operations without changing the source',()=>{
  const plan=room()
  for(const edit of [
    {kind:'insert',feature:'door',wall:0,offset:.75,width:.6},
    {kind:'insert',feature:'door',wall:0,offset:3.5,width:.9},
    {kind:'remove',index:-1},
    {kind:'opening',index:0,wall:1,offset:2,width:1.5},
    {kind:'wall',wall:0,shift:3,length:4},
    {kind:'wall',wall:0,shift:0,length:1.5},
    {kind:'wall',wall:1,shift:NaN,length:3},
  ] as PlanEdit[])assert.throws(()=>reviewPlan(plan,[edit]))
  assert.deepEqual(plan,room())
})
