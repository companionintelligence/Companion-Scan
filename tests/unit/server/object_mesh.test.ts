import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseJobRequest } from '../../../server/world/job_request.ts'
import { promises as fs } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Document, NodeIO } from '@gltf-transform/core'
import { locateTool, runnerToolLookup } from '../../../server/exec_probe.ts'
import { applyPlacement, meshInputs, meshEngines, placementEvidence, readPlacement, runObjectMesh } from '../../../server/object_mesh.ts'
import type { ScanTags } from '../../../server/scan_tags.ts'
import { OBJECT_MESH_ENGINES, placementText } from '../../../src/shared/object-mesh.ts'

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

test('the fit gets each frame once, the best first', () => {
  const input = tags()
  const observations = input.candidates[0]!.evidence.observations as {file: string, index: number}[]
  observations.push({...observations[3]!, index:1})
  assert.deepEqual(meshInputs(input)[0]!.fitViews.map(v => v.file), ['kf-00000.jpg','kf-00001.jpg','kf-00003.jpg'])
})

const fitted = {
  accepted:true, views:3, checkedOnUnseenView:true, facingUncertain:false, maskIoU:0.9, surfaceErrorM:0.006,
  scale:2, turnDeg:90, sizeM:[0.5,1,0.5], matrix:[0,0,-2,0, 0,2,0,0, 2,0,0,0, 1,0,-3,1],
}

test('a fitted object is an estimate in the scan frame, and a refused one keeps its own unit', () => {
  const found = readPlacement(JSON.stringify(fitted))
  assert(found.accepted)
  const evidence = placementEvidence(found)
  assert.deepEqual([evidence.frame, evidence.scaleKind], ['scan','estimated-metric'])
  assert(!('matrix' in evidence.placement))
  const refused = placementEvidence(readPlacement('{"accepted":false,"reason":"one-side"}'))
  assert.deepEqual(refused, {frame:'object', scaleKind:'unknown', placement:{accepted:false, reason:'one-side'}})
  for (const change of [{matrix:[1]}, {matrix:Array(16).fill(null)}, {scale:0}, {sizeM:[1,2,300]}, {accepted:'yes'}]) {
    assert.throws(() => readPlacement(JSON.stringify({...fitted, ...change})), /Invalid object placement/)
  }
  assert.throws(() => readPlacement('{"accepted":false,"reason":"<b>"}'))
})

test('the placement moves the whole object and leaves its mesh alone', () => {
  const doc = new Document()
  const scene = doc.createScene().addChild(doc.createNode('a').setTranslation([1,0,0])).addChild(doc.createNode('b'))
  const found = readPlacement(JSON.stringify(fitted))
  assert(found.accepted)
  applyPlacement(doc, scene, found.matrix)
  assert.equal(scene.listChildren().length, 1)
  const [a, b] = scene.listChildren()[0]!.listChildren()
  assert.deepEqual(a!.getTranslation(), [1,0,0])
  assert.deepEqual(a!.getWorldTranslation().map(n => Math.round(n*1e6)/1e6), [1,0,-5])
  assert.deepEqual(b!.getWorldTranslation(), [1,0,-3])
})

test('the review says what is known about the size in plain words', () => {
  assert.equal(placementText(fitted), 'Its size is estimated from 3 photos with depth: about 50 cm wide, 100 cm high and 50 cm deep.')
  assert.match(placementText({...fitted, facingUncertain:true}), /It may face another way\.$/)
  assert.match(placementText({accepted:false, reason:'one-side'}), /one side only/)
  for (const other of [undefined, null, {}, {accepted:false, reason:'poor-fit'}, {...fitted, sizeM:['<b>',1,1]}]) {
    assert.equal(placementText(other), 'Its size is unknown.')
  }
})

// Needs the Python of `npm run setup:grounded-sam2`. The generator is a stand-in that returns a chair in its own unit.
const python = await locateTool(runnerToolLookup('grounded-sam2-python'))
test('a generated chair comes back in the scan at its real size', {skip: !python.found && 'no mask Python'}, async () => {
  const temp = await fs.realpath(await fs.mkdtemp(join(tmpdir(),'object-place-')))
  const prefix = 'SCAN_MESH_TRELLIS2_'
  const before = [process.env[prefix+'ROOT'], process.env[prefix+'PYTHON']]
  try {
    const session = join(temp,'sess-a')
    await fs.mkdir(session)
    const tests = fileURLToPath(new URL('../python', import.meta.url))
    const views = JSON.parse(execFileSync(python.path!, ['-B','-c', `
import json, sys
sys.path.insert(0, sys.argv[1])
from pathlib import Path
import test_place_object_mesh as t
case = t.PlacementTests()
case.folder = Path(sys.argv[2])
case.capture(t.CHAIR, 2.2, .95, (.4, 0, -.6), [(1.6, 1.4, 1.2), (-1.2, 1.3, 1), (.2, 1.5, 1.6)])
vertices, faces = t.mesh(t.CHAIR)
(vertices/2.7).astype('<f4').tofile(sys.argv[3]+'/v')
faces.astype('<u4').tofile(sys.argv[3]+'/f')
print(json.dumps(case.views))`, tests, session, temp], {encoding:'utf8'})) as Record<string,unknown>[]
    const bytes = async (name: string) => new Uint8Array(await fs.readFile(join(temp,name))).buffer
    const doc = new Document()
    const buffer = doc.createBuffer()
    doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(await bytes('v'))).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(await bytes('f'))).setBuffer(buffer)))))
    await fs.writeFile(join(temp,'chair.glb'), await new NodeIO().writeBinary(doc))
    // Called as: python generate_object_mesh.py engine object.png generated.glb
    await fs.writeFile(join(temp,'generator'), `#!/bin/sh\ncp '${join(temp,'chair.glb')}' "$4"\n`, {mode:0o700})
    process.env[prefix+'ROOT'] = temp
    process.env[prefix+'PYTHON'] = join(temp,'generator')
    const input = tags()
    const shared = {width:320, height:240, areaPx:4000, bboxPx:[40,40,200,200], depthCoverage:1, predictedIoU:0.9, detectorScore:0.9}
    input.candidates[0]!.evidence.observations = views.map(v => ({...v, ...shared}))
    const run = async (jobId: string) => {
      await runObjectMesh({session, sessionId:'sess-a', scanId:'scan-a', tags:input, payload:{engine:'trellis2', objectId},
        jobId, assetDir:join(temp,'assets'), maxBytes:10_000_000})
      const root = (await new NodeIO().readBinary(await fs.readFile(join(temp,'assets',jobId+'.glb')))).getRoot()
      const scene = root.getDefaultScene() ?? root.listScenes()[0]!
      return {scene, evidence: scene.getExtras().companionScan as Record<string, unknown>}
    }
    const {scene, evidence} = await run('job-1-aaaaaaaa')
    const placement = evidence.placement as typeof fitted
    assert.deepEqual([evidence.basis, evidence.frame, evidence.scaleKind], ['generated','scan','estimated-metric'], JSON.stringify(evidence))
    assert(Math.abs(placement.sizeM[1]! - 1.09*0.95) < 0.04, String(placement.sizeM))
    const at = scene.listChildren()[0]!.getWorldTranslation()
    assert(Math.hypot(at[0]-0.4, at[1], at[2]+0.6) < 0.05, String(at))
    // One frame can't show the whole object. The file still opens, in its own unit.
    input.candidates[0]!.evidence.observations = [{...views[0], ...shared}]
    const alone = await run('job-2-bbbbbbbb')
    assert.deepEqual([alone.evidence.frame, alone.evidence.placement], ['object', {accepted:false, reason:'one-side'}])
    assert.deepEqual(await fs.readdir(join(temp,'assets')), ['job-1-aaaaaaaa.glb','job-2-bbbbbbbb.glb'])
  } finally {
    for (const [i, name] of ['ROOT','PYTHON'].entries()) {
      if (before[i] == null) delete process.env[prefix+name]
      else process.env[prefix+name] = before[i]
    }
    await fs.rm(temp, {recursive:true, force:true})
  }
})
