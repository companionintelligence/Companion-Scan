import test from 'node:test'
import assert from 'node:assert/strict'
import { sampleFaces, splatLimits, surfaceGeometry, surfaceStream } from '../../../src/viewer/proposal/surface-splats.ts'
import type { Part } from '../../../src/viewer/proposal/model.ts'

function patch(n:number): Part {
  return { name: 'fixture', position:[0,0,0], editable:true,
    vertices: Float32Array.from(Array.from({length:n},(_,i)=>[i,0,0, i+1,0,0, i,1,0]).flat()),
    uv: Float32Array.from(Array.from({length:n},(_,i)=>[i/n,0, (i+1)/n,0, i/n,1]).flat()) }
}
test('progressive sampling distributes the budget over the whole part and preserves UV correspondence',()=>{
  const p=patch(8), before=p.vertices.slice()
  const first=sampleFaces(p,0,2,4), last=sampleFaces(p,2,2,4)
  assert.deepEqual([first.xyz[0],first.xyz[9],last.xyz[0],last.xyz[9]],[1,3,5,7])
  assert.deepEqual(first.uv.slice(0,6),p.uv.slice(6,12))
  assert.equal(last.uv[6],7/8)
  assert.deepEqual(p.vertices,before)
})
test('unusable faces, oversized batches and out-of-range requests cannot become tiles',()=>{
  const part=patch(2)
  part.vertices.fill(0,0,9)
  const a=sampleFaces(part,0,2,10)
  assert.equal(a.size,1)
  assert.equal(a.xyz[0],1)
  assert.throws(()=>sampleFaces(part,1,2,10))
  assert.throws(()=>sampleFaces(part,0,1,NaN))
  assert.throws(()=>sampleFaces(patch(4097),0,4097,5000))
  assert.ok(splatLimits(false,true)<splatLimits(true,false))
  assert.ok(splatLimits(true,false)<splatLimits(false,false))
})

test('one triangle per Gaussian keeps its centroid, winding and UV bounds, even after rejected faces', () => {
  const input = patch(3)
  input.vertices.fill(0, 9, 18)
  const batch = sampleFaces(input, 0, 3, 3)
  const tile = surfaceGeometry(batch)
  const p = tile.getAttribute('position')
  assert.equal(p.count, 6)
  assert.equal(tile.index, null)
  for (const face of [0, 1]) {
    const i = face * 3
    const x = 2 * face
    assert.ok(Math.abs(p.getX(i) - (x - .075)) < .00001)
    assert.ok(Math.abs(p.getX(i+1) - (x + 1.15)) < .00001)
    assert.ok(Math.abs(p.getY(i+2) - 1.15) < .00001)
    assert.ok(Math.abs((p.getX(i)+p.getX(i+1)+p.getX(i+2))/3 - (x+1/3)) < .00001)
    for (let v = i; v < i+3; v++) {
      assert.equal(tile.getAttribute('normal').getZ(v), 1)
      assert.equal(tile.getAttribute('texA').getX(v), Math.fround(x/3))
      assert.equal(tile.getAttribute('texB').getX(v), Math.fround((x+1)/3))
      assert.equal(tile.getAttribute('texC').getY(v), 1)
    }
  }
  assert.ok(tile.boundingSphere && Number.isFinite(tile.boundingSphere.radius))
  tile.dispose()
})

import * as T from 'three'

test('motion retains the mesh and restores detail without allocating new tiles or reviving disposed views', t => {
  const root = new T.Mesh(new T.BufferGeometry(), new T.MeshBasicMaterial())
  let frame = () => {}
  let later = () => {}
  let draws = 0
  const scope = globalThis as unknown as Record<string, unknown>
  for (const [key, value] of Object.entries({
    matchMedia: () => ({ matches: true }),
    window: { setTimeout: (fn: () => void) => { later = fn; return 99 } },
    clearTimeout: () => { later = () => {} },
    requestAnimationFrame: (fn: () => void) => { frame = fn; return 97 },
    cancelAnimationFrame: () => { frame = () => {} },
  })) {
    const saved = Object.getOwnPropertyDescriptor(scope, key)
    Object.defineProperty(scope, key, { value, configurable: true })
    t.after(() => { if (saved) Object.defineProperty(scope, key, saved); else delete scope[key] })
  }
  const view = surfaceStream([{ parts: [patch(3) as Part], meshes: [root], texture: new T.Texture() }], () => { draws++ }, () => {})
  view.set('hybrid', [0], false)
  frame()
  const tile = root.children[0]
  assert.ok(tile.visible)
  view.interact()
  assert.ok(root.visible && !tile.visible)
  later()
  assert.ok(tile.visible && tile === root.children[0])
  view.set('light', [0], true)
  frame()
  view.interact()
  assert.ok(root.children[0].visible)
  view.set('hybrid', [0], false)
  view.interact()
  frame()
  assert.equal(root.children[0].visible, false)
  const count = draws
  view.dispose()
  later()
  assert.equal(count, draws)
  assert.equal(root.children.length, 0)
})
