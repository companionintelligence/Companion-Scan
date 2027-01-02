import { test } from 'node:test'
import assert from 'node:assert/strict'
import { depthInputs } from '../../../server/layers/open3d_surface.ts'
import { rayThreadLimit, surfaceRefiner } from '../../../server/register/open3d.ts'
import { guardRegistrationPatch } from '../../../server/register/place_register.ts'
import { yawTranslationMatrix } from '../../../server/register/scan_match.ts'
import { readSurfaceFit, readPlaceRegisterResult, buildRegisterPatch, PLACE_REGISTER_PROPOSAL_ARTIFACT } from '../../../src/world/register-proposal.ts'
import type { WorldJob, WorldProject } from '../../../src/world/types.ts'

test('bound ray threads to host capacity and operator limits on fusion only', () => {
  assert.equal(rayThreadLimit('fuse', 1), '1')
  assert.equal(rayThreadLimit('fuse', 7, '4'), '2')
  assert.equal(rayThreadLimit('fuse', 8), '4')
  assert.equal(rayThreadLimit('align', 16), '2')
  for (const n of ['1', '2', '4']) assert.equal(rayThreadLimit('fuse', 16, n), n)
  for (const invalid of ['', '64', '-1', 'auto']) assert.equal(rayThreadLimit('fuse', 16, invalid), '2')
})

const identity = yawTranslationMatrix(0, 0, 0, 0)
const fit = { delta: yawTranslationMatrix(.02,.01,0,.01), beforeM:.018, residualM:.006, overlap:.84, samples:514 }
test('reject tilt, scale, height, excessive corrections, missing seeds and worse fits', () => {
  assert.deepEqual(readSurfaceFit(fit, identity), fit)
  assert(!readSurfaceFit(fit, null))
  for (const bad of [{beforeM:.006}, {residualM:-.2}, {overlap:.1}, {samples:3},
    {delta: yawTranslationMatrix(0,0,.02,0)}, {delta:yawTranslationMatrix(.05,0,0,0)},
    {delta:identity.with(0,2)}, {delta:identity.with(1,.006)}, {delta:identity.with(14,.12)}]) {
    assert(!readSurfaceFit({...fit,...bad},identity))
  }
})

test('server checks the exact surface patch and keeps the credit tied to the matched pair', () => {
  const ref = (scanId:string) => ({ scanId, name:scanId, filename:scanId+'.glb', localToWorld:identity })
  const moving=ref('a'), reference=ref('b')
  const metadata={moving, reference, surfaceFit:fit, proposal:{ status:'proposed', transform: identity, inlierResidualM:.016, score:.93, overlapFraction:.92 }}
  const job={jobId:'j', type:'place-register',status:'completed',artifacts:[{ type:PLACE_REGISTER_PROPOSAL_ARTIFACT, metadata }]} as unknown as WorldJob
  const world={scans:[moving,reference],jobs:[job],editPatches:[]} as unknown as WorldProject
  const patch=buildRegisterPatch(readPlaceRegisterResult(job)!, 'j', 'open3d')!
  assert.equal(guardRegistrationPatch(world, patch).kind,'ok')
  assert.equal(guardRegistrationPatch(world, {...patch, provenance:{...patch.provenance, score:1}}).kind,'refused')
  assert.equal(guardRegistrationPatch(world, {...patch, transform:{...patch.transform, matrix:identity}}).kind,'refused')
  world.scans[0].localToWorld = fit.delta
  assert.equal(guardRegistrationPatch(world, patch).kind,'refused')
})

test('mixed runs, duplicate depth, mismatched names, unknown units or lost poses cannot enter TSDF', () => {
  const view = (index:number) => {
    const key='kf-'+String(index).padStart(5,'0')
    return {index, file:key+'.jpg', arRunId:'first', epoch:0, scaleMode:'native-metric',
      pose:{position:{x:0,y:0,z:0},rotation:{x:0,y:0,z:0,w:1}},
      depth:{file:key+'.depth', registration:'color-frame', unit:'millimetre', type:'uint16le'}}
  }
  assert.equal(depthInputs(Array.from({length:100},(_,i)=>view(i))).at(-1)?.index,99)
  assert.equal(depthInputs([view(0), view(0)]).length,0)
  for(const override of [{epoch:1},{arRunId:'second'},{scaleMode:'responsive-default'},{poseUnavailable:true},{file:'../kf-00001.jpg'}])
    assert.deepEqual(depthInputs([view(0),{...view(1),...override}]),[])
})

test('disabled, cancelled and undersized refinements spawn nothing',async () => {
  const points = new Float32Array(1800)
  assert.equal(await surfaceRefiner('/missing',AbortSignal.abort())(points,points,identity),undefined)
  assert.equal(await surfaceRefiner('relative')(points,points,identity),undefined)
  assert.equal(await surfaceRefiner('/missing')([],[],identity),undefined)
})
