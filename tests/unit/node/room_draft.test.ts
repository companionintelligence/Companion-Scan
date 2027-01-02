import test from 'node:test'
import assert from 'node:assert/strict'
import { Matrix4, Vector2 } from 'three'
import { designNormal, designSurfaces, draftObj } from '../../../src/viewer/fit-design.ts'
import { moveRoom, roomDraft, roomSurfaces } from '../../../src/viewer/room-draft.ts'
import type { FitSurface } from '../../../src/shared/surface-fit.ts'

function shell(points:number[][]) {
  return {outline:points.map(p => new Vector2(p[0],p[1])), bottom:0,top:2.5}
}
const box = shell([[0,0],[4,0],[4,3],[0,3]])
function closed(surfaces:FitSurface[]) {
  const edges = new Map<string,number>()
  for (const s of surfaces) for (const t of s.triangles) for (const [i,a] of t.entries()) {
    const b = t[(i+1)%3]!
    const key = JSON.stringify([a,b])
    assert(!edges.has(key))
    edges.set(key,1)
  }
  for (const k of edges.keys()) assert(edges.has(JSON.stringify(JSON.parse(k).reverse())))
}
test('corner joins, floor and ceiling stay closed through offset and OBJ round trip', () => {
  const measured = roomSurfaces(box)
  const frozen = structuredClone(measured)
  const room = roomDraft(measured)
  for (let i=0;i<6;i++) for (const mm of [50,-100]) {
    const edited = roomSurfaces(moveRoom(room,i,mm))
    const axis = designNormal(edited[i]!)!
    const point = (group:FitSurface) => group.triangles[0]![0].reduce((s,x,k)=>s+x*axis.toArray()[k]!,0)
    assert(Math.abs(point(edited[i]!) - point(measured[i]!) - mm/1000)<1e-7)
    closed(designSurfaces(draftObj(edited,new Matrix4()),new Matrix4()))
    assert.deepEqual(measured,frozen)
  }
})
test('concave and oblique rooms retain all exact seams and adjacent wall planes',()=>{
  for (const raw of [shell([[0,0],[4,0],[4,1],[1,1],[1,3],[0,3]]),shell([[0,0],[3,.2],[4,3],[0,3]])]) {
    const start=roomSurfaces(raw)
    for (let i=0;i<raw.outline.length;i++) {
      const end=roomSurfaces(moveRoom(roomDraft(start),i,100))
      closed(end)
      for (const [k,s] of end.entries()) if(k!==i)
        assert(designNormal(s)!.dot(designNormal(start[k]!)!)>1-1e-8)
    }
  }
})
test('missing caps, duplicate faces, tilted ceilings, separated regions and crossing returns are refused',()=>{
  const surfaces=roomSurfaces(box)
  assert.throws(()=>roomDraft(surfaces.slice(0,-1)))
  const floor=surfaces[4]!, ceiling=surfaces[5]!
  assert.throws(()=>roomDraft([{...floor,triangles:[...floor.triangles,...floor.triangles]},ceiling]))
  assert.throws(()=>roomDraft([{...floor,triangles:[...floor.triangles,[[8,0,8],[9,0,8],[8,0,9]]]},ceiling]))
  const tilted=structuredClone(ceiling)
  tilted.triangles[0]![0][1]+=.02
  assert.throws(()=>roomDraft([floor,tilted]))
  const narrow=shell([[0,0],[4,0],[4,3],[3,3],[3,.6],[1,.6],[1,3],[0,3]])
  assert.throws(()=>moveRoom(narrow,0,-700))
  assert.throws(()=>moveRoom(narrow,4,-700))
  for (const mm of [1001,NaN,1.5]) assert.throws(()=>moveRoom(box,2,mm))
})
