import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { sectionSupport, reviewPlan, type ReviewPlan, type PlanEdit } from '../../../src/shared/floor-plan-review.ts'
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
const door: PlanEdit = { kind: 'opening', wall: 1, index: 0, offset: .75 }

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
