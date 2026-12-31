import test from 'node:test'
import assert from 'node:assert/strict'
import { sampleFaces, splatLimits } from '../../../src/viewer/proposal/surface-splats.ts'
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
