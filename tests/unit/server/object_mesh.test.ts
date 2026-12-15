import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseJobRequest } from '../../../server/world/job_request.ts'
import { meshInputs, meshEngines, runObjectMesh } from '../../../server/object_mesh.ts'
import type { ScanTags } from '../../../server/scan_tags.ts'
import { OBJECT_MESH_ENGINES } from '../../../src/shared/object-mesh.ts'

const objectId = 'rgbd-' + '4'.repeat(24)
const base = { type: 'object-mesh', scanId: 'scan-a' }
const valid = { engine: 'observed', objectId }

test('mesh requests can select only known engines and current object identifiers', () => {
  for (const engine of Object.keys(OBJECT_MESH_ENGINES)) {
    assert(parseJobRequest({...base, payload: {objectId, engine}}).ok)
  }
  for (const payload of [undefined, {}, {objectId}, {...valid, engine:'__proto__'}, {...valid, command:'sh'},
    {...valid, path:'frame.jpg'}, {...valid, objectId:'../frame.jpg'}, {...valid, objectId:'rgbd-ABC'}]) {
    assert.equal(parseJobRequest({...base, payload}).ok, false)
  }
})

function tags(): ScanTags {
  const view = {
    maskSha256:'1'.repeat(64), file:'kf-00000.jpg', index:0, width:100, height:100,
    areaPx:400, bboxPx:[8, 10, 28, 30], depthCoverage:0.96, predictedIoU:0.92, detectorScore:0.8,
  }
  const observations = [
    {...view, file:'kf-00001.jpg', bboxPx:[0, 0, 30, 30], areaPx:900},
    {...view, file:'kf-00002.jpg', maskSha256:undefined, areaPx:5000},
    {...view, file:'kf-00003.jpg', areaPx:500, depthCoverage:0.51},
    view,
  ]
  const candidate = {objectId, label:'cup', confidence:0.7, worldPos:{x:1,y:2,z:3},
    evidence:{meshInputId:objectId, basis:'visible-depth', source:'grounded-sam2', observations}}
  return {capture:[], candidates:[candidate, {...candidate, evidence:{basis:'panoptic-lift'}}], summary:{}, warnings:[]}
}

test('one backed view is preferred over clipped, unsupported or sparse masks', () => {
  const inputs = meshInputs(tags())
  assert.equal(inputs.length, 1)
  assert.equal(inputs[0]!.views, 3)
  assert.equal(inputs[0]!.view.file, 'kf-00000.jpg')
})

test('an unconfigured generator is hidden and cannot silently return the measured surface', async () => {
  const key = 'SCAN_MESH_SAM3D_ROOT'
  const origin = process.env[key]
  try {
    delete process.env[key]
    assert(!meshEngines().includes('sam-3d-objects'))
    await assert.rejects(runObjectMesh({tags:tags(), payload:{objectId, engine:'sam-3d-objects'},
      scanId:base.scanId, session:'unused', sessionId:'unused', jobId:'job-123-01234567',
      assetDir:'unused', maxBytes:100}), /SAM 3D Objects is not configured/)
  } finally {
    if (origin != null) process.env[key] = origin
  }
})
